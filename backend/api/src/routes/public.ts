import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CURRENT_KEY_ID } from '../deps.ts';
import type { Deps } from '../deps.ts';
import { deriveKey, encryptField, sha256Hex } from '../crypto.ts';
import { withPublic } from '../db.ts';
import { AppError, notFound } from '../errors.ts';
import { ticketRef, ulid } from '../ids.ts';
import { createWindowLimiter } from '../limiter.ts';

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const CONSENT_VERSION = '2026-11-v1'; // Version des Datenschutzhinweises im Formular

const Contact = z
  .object({
    name: z.string().trim().max(120).optional(),
    email: z.string().trim().email().max(190).optional(),
    phone: z.string().trim().max(40).optional(),
    unit: z.string().trim().max(80).optional(), // Wohnung/Etage, nur wenn nötig
  })
  .strict();

const CreateTicket = z
  .object({
    qrToken: z.string().regex(TOKEN),
    category: z.string().regex(/^[a-z][a-z_]{1,39}$/), // gültige Kategorien stehen in der Datenbank (Admin-Bereich), die Prüfung erfolgt dort
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(5).max(4000),
    areaLabel: z.string().trim().max(80).optional(),
    contact: Contact.optional(),
    wantStatusKey: z.boolean().default(true), // V3: Statusschlüssel wird immer angezeigt
    clientRequestId: z.string().uuid(),
    consentVersion: z.string().max(20),
    // Spam-Schutz
    website: z.string().max(0).optional(), // Honeypot: echte Nutzer lassen das Feld leer
    startedAt: z.number().int(), // Zeitpunkt (ms), an dem das Formular geöffnet wurde
    captcha: z.string().max(4096).optional(),
  })
  .strict();

const IssueQuery = z.object({ scope: z.enum(['open', 'history']).default('open') }).strict();
const StatusQuery = z.object({ key: z.string().min(20).max(64) }).strict();

/** Fail-closed: Ohne echte Prüfung wird nichts akzeptiert, sobald CAPTCHA_MODE nicht "off" ist. */
async function verifyCaptcha(mode: string, _proof: string | undefined): Promise<boolean> {
  if (mode === 'off') return true;
  // TODO: ALTCHA-Nachweis (HMAC-signierte Challenge) serverseitig prüfen. Bis dahin: ablehnen.
  return false;
}

export async function publicRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config } = deps;
  const infoByIp = createWindowLimiter(60, 60 * 60_000);
  const createByIp = createWindowLimiter(5, 60 * 60_000); // 5 Meldungen/Stunde je IP
  const createByToken = createWindowLimiter(30, 60 * 60_000); // 30/Stunde je QR-Code
  const statusByIp = createWindowLimiter(10, 60 * 60_000);
  setInterval(() => [infoByIp, createByIp, createByToken, statusByIp].forEach((l) => l.sweep()), 10 * 60_000).unref();

  app.get<{ Params: { token: string } }>('/public/qr/:token', async (req, reply) => {
    if (!infoByIp.hit(req.ip)) throw new AppError(429, 'rate_limited', 'Zu viele Anfragen');
    if (!TOKEN.test(req.params.token)) throw notFound();
    const h = sha256Hex(req.params.token);
    const r = await withPublic(pool, (c) => c.query('SELECT * FROM public_qr_info($1)', [h]));
    if (r.rowCount === 0) throw notFound();
    const cats = await withPublic(pool, (c) => c.query('SELECT * FROM public_categories()'));
    reply.header('Cache-Control', 'no-store');
    // Das Objekt steht allein durch den QR-Code fest. Es gibt keine Objektauswahl und keinen Parameter, der es ändern könnte.
    return {
      propertyName: r.rows[0].property_name,
      areas: r.rows[0].areas,
      categories: cats.rows.map((c) => ({ key: c.key, label: c.label, hint: c.hint, needsExpertCheck: c.needs_expert_check })),
    };
  });

  // Anonyme Übersicht für alle, die den QR-Code scannen: offene Mängel bzw. Historie (12 Monate). Keine Rohtexte, Kontakte, Uhrzeiten.
  app.get<{ Params: { token: string } }>('/public/qr/:token/issues', async (req, reply) => {
    if (!infoByIp.hit(req.ip)) throw new AppError(429, 'rate_limited', 'Zu viele Anfragen');
    if (!TOKEN.test(req.params.token)) throw notFound();
    const q = IssueQuery.parse(req.query);
    const r = await withPublic(pool, (c) => c.query('SELECT * FROM public_issue_list($1,$2,100)', [sha256Hex(req.params.token), q.scope]));
    reply.header('Cache-Control', 'no-store');
    return {
      scope: q.scope,
      items: r.rows.map((i) => ({
        category: i.category_label,
        area: i.area_label,
        status: i.status, // offen | erledigt | nicht_moeglich
        summary: i.public_summary,
        reportedOn: i.reported_on,
        closedOn: i.closed_on,
      })),
    };
  });

  app.post('/public/tickets', async (req, reply) => {
    if (!createByIp.hit(req.ip)) {
      reply.header('Retry-After', '3600');
      throw new AppError(429, 'rate_limited', 'Zu viele Meldungen von diesem Anschluss. Bitte später erneut versuchen.');
    }
    const b = CreateTicket.parse(req.body);

    // Spam-Schutz. Gleiche Antwort wie bei Erfolg wäre für Bots günstig, aber echte Nutzer brauchen eine klare Meldung.
    const age = Date.now() - b.startedAt;
    if (age < 3000 || age > 24 * 3_600_000) throw new AppError(422, 'business_rule', 'Bitte Formular erneut öffnen und absenden.');
    if (!(await verifyCaptcha(config.CAPTCHA_MODE, b.captcha))) throw new AppError(422, 'business_rule', 'Sicherheitsprüfung fehlgeschlagen.');
    if (!createByToken.hit(b.qrToken)) throw new AppError(429, 'rate_limited', 'Für dieses Objekt gehen zu viele Meldungen ein.');
    if (b.consentVersion !== CONSENT_VERSION) throw new AppError(422, 'business_rule', 'Datenschutzhinweis veraltet. Bitte Seite neu laden.');

    const enc = (v?: string) => (v ? encryptField(deps.fieldKeys[CURRENT_KEY_ID], v, CURRENT_KEY_ID) : null);
    const statusKey = b.wantStatusKey ? deriveKey(config.STATUS_KEY_SECRET, 'status:' + b.clientRequestId, 32) : null;

    let res;
    try {
      res = await withPublic(pool, (c) =>
        c.query('SELECT * FROM public_create_ticket($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [
          sha256Hex(b.qrToken),
          b.category,
          b.title,
          b.description,
          b.areaLabel ?? null,
          b.clientRequestId,
          statusKey ? sha256Hex(statusKey) : null,
          ulid(),
          enc(b.contact?.name),
          enc(b.contact?.email),
          enc(b.contact?.phone),
          enc(b.contact?.unit),
          CONSENT_VERSION,
        ]),
      );
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'P0002') throw notFound(); // ungültiger QR-Code
      if (code === 'P0003') throw new AppError(422, 'validation_failed', 'Diese Kategorie gibt es nicht (mehr). Bitte Seite neu laden.');
      throw e;
    }

    const row = res.rows[0];
    reply.code(row.out_duplicate ? 200 : 201).header('Cache-Control', 'no-store');
    return {
      ticketRef: ticketRef((row.out_ticket_public_id as string).trim()),
      // Bei Wiederholung derselbe Schlüssel, da aus der Anfrage-ID abgeleitet. Er wird nirgends im Klartext gespeichert.
      statusKey,
      notice: 'Ohne Namensangabe ist die Meldung nicht automatisch anonym (z. B. können Text und Fotos Rückschlüsse zulassen).',
    };
  });

  // Schlüssel im Body, nicht in der URL (keine Aufnahme in Logs und Browserverlauf)
  app.post('/public/status', async (req, reply) => {
    if (!statusByIp.hit(req.ip)) throw new AppError(429, 'rate_limited', 'Zu viele Anfragen');
    const b = StatusQuery.parse(req.body);
    const r = await withPublic(pool, (c) => c.query('SELECT * FROM public_ticket_status($1)', [sha256Hex(b.key)]));
    reply.header('Cache-Control', 'no-store');
    if (r.rowCount === 0) throw notFound(); // einheitlich, egal ob Format oder Schlüssel falsch
    const t = r.rows[0];
    return { status: t.status, summary: t.public_summary, category: t.category, createdAt: t.created_at, updatedAt: t.updated_at };
  });
}
