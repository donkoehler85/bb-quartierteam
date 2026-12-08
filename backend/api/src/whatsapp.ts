// WhatsApp-Eingang (Meta Cloud API / WhatsApp Business Platform). Reine Funktionen: Signaturprüfung, Nachrichten aus dem Webhook lesen, Rufnummer normalisieren.
// Netzwerkzugriffe (Medien laden, Antworten senden) gehören in einen Worker und sind hier bewusst nicht enthalten.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Meta signiert den ROHEN Body mit dem App-Secret (HMAC-SHA256) und sendet "sha256=<hex>" im Header X-Hub-Signature-256. */
export function verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=') || appSecret.length === 0) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Rufnummer in E.164 ohne Plus und Leerzeichen, wie Meta sie liefert ("491701234567"). Gibt null bei Unsinn zurück. */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, '').replace(/^\+/, '').replace(/^00/, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** Zuordnungswert der Nummer: HMAC mit geheimem Pepper, damit die Hash-Spalte allein keine Nummern verrät. */
export function phoneHash(phone: string, pepper: string): string {
  return createHmac('sha256', pepper).update(phone).digest('hex');
}

export interface InboundMessage {
  id: string;
  from: string; // normalisiert
  type: 'text' | 'image' | 'other';
  text: string | null;
  mediaId: string | null;
}

/** Liest Nachrichten aus dem Webhook-JSON. Unbekannte Strukturen führen zu einer leeren Liste, nie zu einer Exception. */
export function parseWebhook(body: unknown): InboundMessage[] {
  const out: InboundMessage[] = [];
  const entries = (body as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) {
    const changes = (e as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const ch of changes) {
      const msgs = (ch as { value?: { messages?: unknown } })?.value?.messages;
      if (!Array.isArray(msgs)) continue;
      for (const m of msgs) {
        const mm = m as { id?: unknown; from?: unknown; type?: unknown; text?: { body?: unknown }; image?: { id?: unknown; caption?: unknown } };
        if (typeof mm.id !== 'string' || typeof mm.from !== 'string') continue;
        const from = normalizePhone(mm.from);
        if (!from) continue;
        if (mm.type === 'text' && typeof mm.text?.body === 'string') out.push({ id: mm.id, from, type: 'text', text: mm.text.body.slice(0, 1000), mediaId: null });
        else if (mm.type === 'image' && typeof mm.image?.id === 'string')
          out.push({ id: mm.id, from, type: 'image', text: typeof mm.image.caption === 'string' ? mm.image.caption.slice(0, 1000) : null, mediaId: mm.image.id });
        else out.push({ id: mm.id, from, type: 'other', text: null, mediaId: null });
      }
    }
  }
  return out;
}

/** Erkennt "erledigt", "fertig", "done" usw. am Textanfang; optional gefolgt von einer Aufgabennummer (z. B. "erledigt A-211"). */
export function parseCommand(text: string | null): { kind: 'erledigt' | 'nicht_moeglich' | 'unklar'; taskRef: string | null; comment: string | null } {
  const t = (text ?? '').trim();
  const m = /^(erledigt|fertig|done|✅)(?:\s|$)[\s:,-]*((?:[A-Za-z]{1,3}-?)?\d{1,10}\b)?\s*(.*)$/isu.exec(t);
  if (m) return { kind: 'erledigt', taskRef: m[2] ? m[2].toUpperCase() : null, comment: m[3] ? m[3].trim() || null : null };
  const n = /^(nicht m(ö|oe)glich|geht nicht)\b[\s:,-]*(.*)$/isu.exec(t);
  if (n) return { kind: 'nicht_moeglich', taskRef: null, comment: n[3]?.trim() || null };
  return { kind: 'unklar', taskRef: null, comment: t || null };
}
