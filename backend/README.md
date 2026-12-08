# B&B QuartierTeam Service-App: Entwicklerpaket (V3)

Ticket- und Leistungsdokumentation für Bewohner, Quartiermeister, Verwaltungen und Beiräte. Eine Codebasis (PWA), installierbar und im Browser nutzbar. Blau-Weiß, Schrift Barlow. Alle Beispieldaten sind erfunden.

## Ordner
| Ordner | Inhalt |
|---|---|
| `docs/01_KONZEPT_V3.md` | Konzept mit allen Änderungen (Bewohner, Quartiermeister, Zeitkonto, Admin) |
| `docs/02_WHATSAPP_UND_DATENSCHUTZ.md` | WhatsApp-Architektur, Sicherheit, Datenschutz-Hinweise |
| `docs/archiv/` | Frühere Architektur- und Schemadokumente (V1, V2), nur als Hintergrund |
| `db/migrations/` | Datenbankschema 001–006 (PostgreSQL 16, Row-Level Security). `db/schema_komplett.sql` ist nur eine zusammengefügte Leseansicht |
| `openapi/openapi.yaml` (+ `.json`) | API-Spezifikation |
| `types/api-types.ts` | TypeScript-Typen für das Frontend |
| `api/` | Backend (Fastify, TypeScript, Node ≥ 22.18) samt Tests |
| `web/preview/index.html` | Klickbare Vorschau mit Beispieldaten, ohne Server (Datei im Browser öffnen) |
| `web/pwa-dashboard/` | Frühes React/Vite-Dashboard mit Service Worker und Manifest (Stand V2, noch nicht auf V3 umgebaut) |
| `scripts/pack.sh` | Packt den Ordner wieder als ZIP |

## Stand
**Geprüft (ausgeführt):**
- Datenbank gegen echtes PostgreSQL 16: Zugriffsregeln, Leistungs- und Zeitfunktionen, Pflichtfoto, Katalog, öffentliche Mängelliste, Abwesenheit, Zeitkonto, WhatsApp-Eingang (`api/tests/*.sql`, Aufruf `npm run test:db`).
- Fachregeln ohne Datenbank (`npm test`): Zeitkonto (Ampel, Kappung ±10 h, 12-Monats-Frist), WhatsApp (Signatur, Befehle), Richtlinien, Statusautomat, Bildverarbeitung, Speicher.
- Vorschau: alle Rollen und Reiter im Browser durchgeklickt, keine Skriptfehler, kein seitliches Scrollen auf dem Handy.

**Nicht geprüft:** Die Fastify-Routen wurden nur auf Syntax geprüft. Pakete ließen sich in der Entwicklungsumgebung nicht installieren, deshalb gab es weder `npm run typecheck` noch einen Serverstart. Erster Schritt: `cd api && npm install && npm run typecheck`, dann HTTP-Tests mit `fastify.inject()` ergänzen.

**Offen:** Captcha-Prüfung, öffentlicher Foto-Upload für Bewohner, WhatsApp-Worker, MFA-Einrichtung, Passwort-Reset, Einladungen, Benachrichtigungen, Aufbewahrungsjob, Frontend auf V3 umbauen (Vorlage ist die Vorschau). Details in `docs/01_KONZEPT_V3.md`, Abschnitt 8.

## Schnellstart Backend
Siehe `api/README.md`. Kurz: `cd api && npm install && npm run typecheck && npm test`.
