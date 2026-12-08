import { z } from 'zod';

const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.string().min(1), // Rolle bb_app (kein Owner, kein BYPASSRLS)
    PUBLIC_ORIGIN: z.string().url(), // z. B. https://app.quartierteam.de, für Origin-Prüfung
    FIELD_ENC_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'Muss 32 Bytes sein, base64-kodiert'),
    STATUS_KEY_SECRET: z.string().min(32),
    /** 'off' nur für Entwicklung. Produktion verlangt eine echte Prüfung (siehe routes/public.ts). */
    /** Privates Verzeichnis für Fotos (außerhalb des Web-Roots). Später austauschbar gegen S3-kompatiblen EU-Speicher. */
    /** WhatsApp Business Platform (Meta). Ohne alle drei Werte ist der Webhook abgeschaltet (404). */
    WHATSAPP_APP_SECRET: z.string().min(16).optional(),
    WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional(),
    WHATSAPP_PHONE_PEPPER: z.string().min(32).optional(),
    STORAGE_DIR: z.string().default('./data/uploads'),
    CAPTCHA_MODE: z.enum(['off', 'altcha']).default('off'),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV === 'production') {
      if (v.CAPTCHA_MODE === 'off')
        ctx.addIssue({ code: 'custom', path: ['CAPTCHA_MODE'], message: 'In Produktion nicht erlaubt: CAPTCHA_MODE=off' });
      if (!v.PUBLIC_ORIGIN.startsWith('https://'))
        ctx.addIssue({ code: 'custom', path: ['PUBLIC_ORIGIN'], message: 'In Produktion nur https' });
    }
  });

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}

export function cookieNames(config: Pick<Config, 'NODE_ENV'>) {
  const prod = config.NODE_ENV === 'production';
  // __Host- erzwingt Secure, Pfad "/" und kein Domain-Attribut (nur diese Subdomain)
  return { session: prod ? '__Host-bb_session' : 'bb_session', csrf: prod ? '__Host-bb_csrf' : 'bb_csrf' };
}
