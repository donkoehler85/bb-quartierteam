import type { FastifyInstance } from 'fastify';
import type { Deps } from '../deps.ts';
import { withPublic } from '../db.ts';
import { AppError, notFound } from '../errors.ts';
import { parseWebhook, phoneHash, verifySignature } from '../whatsapp.ts';

/**
 * WhatsApp-Webhook (Meta Cloud API). Nimmt Nachrichten nur an, speichert sie als Eingang und antwortet sofort mit 200.
 * Die Fachverarbeitung (Foto laden, Aufgabe zuordnen, Leistung abschließen) macht ein Worker (docs/03_WHATSAPP.md),
 * weil Meta schnelle Antworten erwartet und fehlgeschlagene Auslieferungen wiederholt.
 */
export async function whatsappRoutes(app: FastifyInstance, deps: Deps): Promise<void> {
  const { pool, config } = deps;
  const on = Boolean(config.WHATSAPP_APP_SECRET && config.WHATSAPP_VERIFY_TOKEN && config.WHATSAPP_PHONE_PEPPER);

  // Rohen Body behalten: die Signatur gilt für die exakten Bytes, nicht für erneut serialisiertes JSON.
  app.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 1_000_000 }, (_req, body, done) => done(null, body));

  // Einrichtung bei Meta: einmaliger Abgleich des Prüfwerts
  app.get<{ Querystring: Record<string, string> }>('/webhooks/whatsapp', async (req, reply) => {
    if (!on) throw notFound();
    const q = req.query;
    if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === config.WHATSAPP_VERIFY_TOKEN && typeof q['hub.challenge'] === 'string')
      return reply.type('text/plain').send(q['hub.challenge'].slice(0, 100));
    throw new AppError(403, 'forbidden', 'Nicht erlaubt');
  });

  app.post('/webhooks/whatsapp', async (req, reply) => {
    if (!on) throw notFound();
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || !verifySignature(raw, req.headers['x-hub-signature-256'] as string | undefined, config.WHATSAPP_APP_SECRET!))
      throw new AppError(401, 'unauthorized', 'Ungültige Signatur');
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new AppError(400, 'validation_failed', 'Kein gültiges JSON');
    }
    for (const m of parseWebhook(json)) {
      await withPublic(pool, (c) =>
        c.query('SELECT * FROM whatsapp_register_inbound($1,$2,$3,$4,$5)', [m.id, phoneHash(m.from, config.WHATSAPP_PHONE_PEPPER!), m.type, m.text, m.mediaId]),
      );
    }
    return reply.code(200).send({ ok: true }); // immer 200, sonst wiederholt Meta die Zustellung
  });
}
