# B&B QuartierTeam – Backend-Grundgerüst (Prototyp)

Fastify (TypeScript, Node ≥ 22.18) + PostgreSQL. Stand V3 (vereinfachte Bedienung). Konzept: `../docs/01_KONZEPT_V3.md`.
Alle Testdaten sind erfunden.

## Was gebaut und wie geprüft ist

| Bereich | Stand | Prüfung |
|---|---|---|
| `migrations/001_init.sql` Schema, Constraints, RLS, öffentliche Funktionen | gebaut | **gegen echtes PostgreSQL 16 ausgeführt**, 47 Checks in `tests/rls.sql` grün |
| `policies.ts` Rechtematrix | gebaut | 10 Unit-Tests grün |
| `transitions.ts` Statusablauf | gebaut | alle 64 Statuspaare getestet |
| `totp.ts`, `crypto.ts`, `ids.ts`, `limiter.ts`, `ip.ts` | gebaut | Unit-Tests grün (TOTP gegen RFC-6238-Vektoren) |
| SQL der Ticket-Routen (Suche, Cursor, `FOR UPDATE`, Versionssperre) | gebaut | gegen PostgreSQL ausgeführt |
| HTTP-Schicht (alle Routen unter `src/routes/`) | gebaut | **nur Syntaxprüfung**, nie gestartet oder typgeprüft |
| Aufgaben, Leistungen, Zeiten, Fotos, Dashboard, Katalog, Abwesenheit, Zeitkonto, Admin, WhatsApp-Eingang | gebaut | Datenbankteil gegen PostgreSQL getestet, Fachregeln mit Unit-Tests, HTTP nicht |

Die HTTP-Schicht ist also ungetestet. Erster Schritt lokal: `npm install`, `npm run typecheck`, dann Routen-Tests mit `fastify.inject()` ergänzen.

## Starten

```bash
npm install
npm run typecheck
npm test                                   # Unit-Tests (ohne Datenbank)

# Datenbank (einmalig, als Admin):
#   CREATE ROLE bb_app LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS;
MIGRATION_DATABASE_URL=postgres://owner@localhost/bb npm run migrate
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/rls.sql   # nur in einer LEEREN Testdatenbank

# Server
export NODE_ENV=development DATABASE_URL=postgres://bb_app:…@localhost/bb PUBLIC_ORIGIN=http://localhost:5173
export FIELD_ENC_KEY=$(openssl rand -base64 32) STATUS_KEY_SECRET=$(openssl rand -base64 48)
npm run dev
```

Die erste Admin-Person muss per SQL angelegt werden (`argon2`-Hash, `mfa_enabled`, verschlüsseltes TOTP-Secret). Ein Einrichtungsskript fehlt noch.

## Sicherheitsentscheidungen

- **Zwei Sicherungsschichten für die Objekttrennung:** Policy-Schicht im Code (`policies.ts`, 404 bei fremdem Objekt, 403 bei fehlender Aktion) und Row-Level Security in der Datenbank. Die API verbindet sich als `bb_app` (kein Owner, kein `BYPASSRLS`).
- **Abweichung vom V2-Dokument:** RLS ist mit `ENABLE` statt `FORCE` aktiviert, damit die `SECURITY DEFINER`-Funktionen der öffentlichen Meldung (Owner) Tickets anlegen können. `bb_app` unterliegt der RLS immer.
- **Die RLS vertraut `app.role` und `app.user_id`.** Diese setzt nur `withActor()` aus der Sitzung. Wer die Zugangsdaten von `bb_app` hat, könnte sie selbst setzen. Datenbank daher nur aus dem privaten Netz erreichbar machen.
- **Externe Antworten** enthalten Titel, Rohtext, Priorität und interne Flags nie. Die Spalten werden gar nicht gelesen. Die Volltextsuche ist intern-only.
- **Statusschlüssel** wird aus der Anfrage-ID per HMAC abgeleitet. Eine Wiederholung nach Netzabbruch liefert denselben Schlüssel, in der Datenbank liegt nur der Hash.
- **Bewohnerkontakte** sind AES-256-GCM-verschlüsselt (Schlüssel-ID für Rotation), jeder Abruf wird im Audit-Log protokolliert.
- **Logs** enthalten keine Bodys, keine Query-Werte, gekürzte IPs. Audit-Einträge enthalten keine Ticketinhalte oder Begründungstexte.
- **Anmeldung:** Argon2id, Sperre nach 5 Fehlversuchen, einheitliche Fehlermeldung, Scheinprüfung gegen Zeitunterschiede, Sitzungs-Token nur als Hash gespeichert, Cookie `__Host-`, `HttpOnly`, `SameSite=Lax`, CSRF per Double-Submit plus Origin-Prüfung.

## Bekannte Lücken (vor Produktivbetrieb schließen)

1. **Captcha:** `verifyCaptcha` lehnt alles ab, sobald `CAPTCHA_MODE` nicht `off` ist (fail-closed). In Produktion ist `off` verboten. Die ALTCHA-Prüfung muss noch implementiert werden, sonst ist die öffentliche Meldung dort gesperrt.
2. **TOTP-Wiederverwendung:** Ein Code bleibt im Zeitfenster mehrfach gültig. Zuletzt verwendeten Zeitschritt je Nutzer speichern.
3. **MFA-Einrichtung, Passwort-Reset, Einladungen** fehlen. Admin-Konten brauchen per Constraint MFA, ohne Einrichtungsweg lassen sie sich nur per SQL anlegen.
4. **Foto-Upload** für Bewohner und Mitarbeiter, Bildverarbeitung (sharp), Hintergrundjobs (pg-boss), Löschjob für Fristen, Benachrichtigungs-Outbox sind noch nicht umgesetzt.
5. **`trustProxy: true`** ist nur hinter dem eigenen Proxy korrekt. In Produktion auf dessen Adresse einschränken, sonst lassen sich IP-Limits per `X-Forwarded-For` umgehen.
6. **Rate-Limits** liegen im Arbeitsspeicher (ein Server). Bei mehreren Instanzen gemeinsame Ablage nötig.
7. Das Passwort wird per Mindestlänge (12) geprüft, aber nicht gegen Listen bekannter Passwörter.
8. Keine Routen-/Integrationstests der HTTP-Schicht (siehe oben).

## Stand: Migrationen 002–004, weitere Routen, Fotos

Neu: `migrations/002–004` (Freigabe „proposed“, Leistungs- und Zeitkorrektur als DB-Funktionen), Routen `dashboard`, `service-logs`, `tasks`, `attachments` (alle in `app.ts` je in eigenem Kontext registriert), `images.ts` (sharp), `storage.ts`.

**Wirklich ausgeführt und bestanden:** Richtlinien, Statusautomat, TOTP, Dashboard-Abfragen und RLS/Leistungs-/Zeit-Funktionen gegen echtes PostgreSQL, Bildpipeline (EXIF/GPS entfernt, Typ am Inhalt erkannt, Größen-/Pixelgrenzen), Speicher-Pfadschutz.
**Nur Syntax geprüft, nie gestartet:** alle Fastify-Routen (Pakete ließen sich hier nicht installieren). Vor Produktivbetrieb: `npm i`, HTTP-Tests ergänzen.
**Offen:** Foto-Upload für Bewohner (Einmal-Token), Captcha-Prüfung, MFA-Einrichtung, Einladungen/Passwort-Reset, Admin-Routen, Benachrichtigungen, S3-Speicher, Aufbewahrungsjob.
Foto-Upload nimmt rohe Bilddaten (kein multipart) und verarbeitet sofort statt per Job-Queue; für den MVP bewusst einfacher.
