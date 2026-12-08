# B&B QuartierTeam – Kombinations-Portal

Kombiniert **quartierteam-website V4** (öffentliche Website) mit dem **bb-quartierteam-entwicklerpaket V3** (Verwaltungsportal).

## Ordnerstruktur

```
quartierteam-portal/
├── index.html              ← Startseite (V4-Website, unverändert + "Verwaltung"-Button)
├── fuer-wen.html
├── leistungen.html
├── qualitaet.html
├── ueber-uns.html
├── faq.html
├── kontakt.html
├── impressum.html
├── datenschutz.html
├── robots.txt
├── sitemap.xml
├── css/style.css           ← V4-Styles + Verwaltung-Button-Erweiterung
├── fonts/                  ← Barlow-Schriften
├── img/                    ← Alle Bilder der V4-Website
├── js/site.js              ← V4-JavaScript
│
├── portal/
│   └── index.html          ← Das vollständige Verwaltungsportal (alle 3 Rollen, selbstenthalten)
│
└── backend/                ← Backend-Paket (für Entwickler / Deployment)
    ├── README.md
    ├── db/                 ← PostgreSQL-Migrationen 001–006
    ├── api/                ← Fastify-Backend (TypeScript, Node ≥ 22)
    ├── types/api-types.ts
    ├── openapi/
    └── docs/               ← Konzept V3, Datenschutz, Archiv
```

## Schnellstart (statisches Deployment / Demo)

Einfach den gesamten Ordner `quartierteam-portal/` auf einen Webserver oder Static Hoster (z.B. Netlify, Vercel, GitHub Pages) hochladen. Keine Build-Tools nötig.

- **Startseite:** `index.html`
- **Verwaltungsportal:** `portal/index.html` (direkt via "Verwaltung"-Button in der Nav)

> **Demo-Zugänge (nur für Frontend-Vorschau, kein echter Server):**
> - Mitarbeiter: `mitarbeiter@demo.de` / `Start123`
> - Mitarbeiter (Erstlogin): `neu@demo.de` / `TempPass1`
> - Verwaltung: `verwaltung@demo.de` / `Admin123`
> - Verwaltung (Erstlogin): `neu-admin@demo.de` / `TempAdmin1`

## Produktiv-Deployment (mit Backend)

1. **Datenbank:** `cd backend && psql -U bb_owner -d bb < db/schema_komplett.sql`
2. **Backend:** `cd backend/api && npm install && npm run typecheck && npm start`
3. **Frontend:** Portal-HTML-Datei mit der echten API verbinden (Base-URL in `portal/index.html` anpassen, Demo-Daten durch echte API-Calls ersetzen)

## Rollen & Login-Konzept

| Rolle | Zugang | Registrierung |
|---|---|---|
| Bewohner | Kein Login nötig – Meldung direkt per QR-Code oder Portal-Link | Frei |
| Mitarbeiter | Tab „Mitarbeiter" → E-Mail + Passwort | Nur durch Admin einladbar |
| Verwaltung/Admin | Tab „Verwaltung" → E-Mail + Passwort | Nur durch Admin einladbar |

**Erstes Login / Passwort-Zwang:**  
Neue Mitarbeiter/Admins erhalten ein temporäres Initialpasswort per E-Mail (`password_must_change = true` in DB). Beim ersten Login zeigt das Portal zwingend die Passwort-Änderungs-Maske. Erst nach erfolgreichem Setzen eines persönlichen Passworts (≥8 Zeichen, Groß-/Kleinbuchstaben, Zahl) wird der reguläre Bereich freigegeben.

## Arbeitszeitkonto (technisch)

- Jede abgeschlossene Aufgabe bucht eine Zeit (Timer oder manuelle Eingabe)
- Monatliche Ist-Zeit = Summe aller Zeitbuchungen + Urlaubsgutschriften
- Konto = Ist − Soll (monatliche Differenz, kumuliert über abgeschlossene Monate)
- Ampel: Grün < 8 h, Gelb 8–10 h, Rot ≥ 10 h (Kappungsgrenze)
- FIFO-Ausgleich: älteste offene Differenz wird zuerst ausgeglichen, Frist 12 Monate
- Details: `backend/docs/01_KONZEPT_V3.md`, Abschnitt 4

## Leistungsnachweis (Pflichtfoto)

Die Bestätigung „Erledigt" ist nur möglich wenn mindestens ein Foto hochgeladen wurde. Die Prüfung erfolgt im Frontend (UX) **und** im Backend (`BB005`-Constraint in PostgreSQL). Fotos werden serverseitig auf Dateityp geprüft, GPS-Metadaten entfernt und komprimiert.
