# B&B QuartierTeam – V2: angepasste Architektur, finalisiertes Schema, Schritt 3 (Backend/API)

Stand: 22.11.2026 · Status: Entwurf (kein Code, keine Rechtsberatung)
Kennzeichnung: **[A]** Annahme · **[O]** offene Entscheidung · **[V]** vor Produktivbetrieb zu verifizieren

---

## A. Was sich durch Ihre Antworten ändert

| Antwort | Folge |
|---|---|
| IONOS-Produkt egal | Hosting-Einschränkungen von V1 entfallen. Stack wird frei nach Eignung gewählt. |
| Mengengerüst (50–150 Objekte, 10–25 Mitarbeiter, 50–200 externe Nutzer, 300–600 Meldungen, 1.000–2.500 Fotos/Monat) | Sehr kleine Last. Ein einzelner Server genügt. Engpass ist Foto-Speicher, nicht Rechenleistung. |
| Externe Freelancer, minimaler DevOps | Wenige Bausteine, verbreitete Technologien, Managed-Dienste dort, wo sie Betrieb sparen. |
| B&B ist Auftragsverarbeiter | Jede Hausverwaltung ist ein eigener **Mandant (Verantwortlicher)**. Löschfristen, Rückgabe der Daten und Zugriff sind pro Mandant steuerbar. Strengere Mandantentrennung im Schema (Row-Level Security). |
| Online reicht, App-Shell-Cache | Keine Offline-Synchronisation. Idempotenz bleibt für Netzabbrüche (Mobilfunk) wichtig. |
| E-Mail plus Web-Push | E-Mail ist Pflichtkanal, Web-Push optional (iOS nur bei installierter App [V]). |
| Subdomain `app.quartierteam.de`, WordPress getrennt | Keine gemeinsame Anmeldung. Eigene Cookies nur für die Subdomain, kein Code-Austausch mit WordPress. |

**Datenschutzrolle (Auftragsverarbeitung), Konsequenzen [V durch Datenschutzbeauftragte/Rechtsberatung]:**

- B&B verarbeitet Meldungs- und Bewohnerdaten **nur auf Weisung** der jeweiligen Verwaltung. Mit jeder Verwaltung ist ein AV-Vertrag nötig. Die eingesetzten Unterauftragnehmer (Hoster, E-Mail-Dienst, Backup) müssen benannt werden.
- Anfragen Betroffener (Auskunft, Löschung) werden an die Verwaltung weitergeleitet bzw. nach deren Weisung bearbeitet. Das System muss dafür pro Mandant suchen, exportieren und löschen können.
- Aufbewahrungs- und Löschfristen sind **pro Mandant einstellbar**.
- Bei Vertragsende: Export und Löschung aller Daten des Mandanten.
- **Mitarbeiterdaten** (Zeiten, Konten) verarbeitet B&B für eigene Zwecke als Verantwortlicher. Die Doppelrolle ist rechtlich zu bestätigen. Technisch bleiben beide Datenarten getrennt auswertbar.
- Das Hinweisfeld im Meldeformular nennt die Verwaltung als Verantwortlichen und B&B als Dienstleister.

---

## B. Angepasste Architekturempfehlung

### B.1 Stack

| Baustein | Empfehlung | Begründung |
|---|---|---|
| Sprache | **TypeScript** durchgängig (Backend und Frontend) | Viele Freelancer verfügbar, gemeinsame Typen und Validierung, eine Sprache für das ganze Team |
| Backend | **Node.js (LTS) mit Fastify**, modularer Monolith | Schlank, schnell, geringer Speicherbedarf, weniger Gerüst als große Frameworks |
| Validierung | **Zod**-Schemas, daraus **OpenAPI** generiert | Eine Quelle für Validierung, Doku und Frontend-Typen |
| Datenbank | **PostgreSQL** | Row-Level Security für Mandantentrennung, JSONB, robuste Transaktionen |
| Datenzugriff | **Kysely oder Drizzle** (SQL-nah) mit versionierten Migrationen | Nachvollziehbare Abfragen, wenig Magie |
| Hintergrundjobs | **pg-boss** (Warteschlange in PostgreSQL) | Kein Redis, ein Dienst weniger |
| Bildverarbeitung | **sharp** | Schnell, speicherschonend, Re-Encoding und Metadaten-Entfernung |
| Frontend | **React + Vite** als PWA (Manifest, Service Worker mit App-Shell-Cache) | Statisch auslieferbar, große Entwicklerbasis |
| Foto-Ablage | **S3-kompatibler Objektspeicher in der EU** (privater Bucket) | Wächst ohne Serverumbau, getrennt vom Server, einfache Backups [V Anbieter] |
| Reverse Proxy | **Caddy** | Automatisches HTTPS, kleine Konfiguration |
| E-Mail | EU-Anbieter mit AV-Vertrag, SMTP oder API [O] | Zustellbarkeit, Unterauftragnehmer dokumentieren |
| Spam-Schutz | Honeypot, Zeitprüfung, Rate-Limits, **Proof-of-Work-Captcha (z. B. ALTCHA)** [V] | Kein Drittland-Tracking wie bei gängigen Captcha-Diensten |

Python (z. B. FastAPI) wäre gleichwertig. TypeScript wird empfohlen, weil Frontend und Backend dieselbe Sprache und dieselben Schemas nutzen und das den Pflegeaufwand für Freelancer senkt.

### B.2 Zwei Betriebsvarianten

| | **A: Ein VPS, alles selbst (Docker Compose: Caddy, App, PostgreSQL)** | **B: VPS für die App, Managed PostgreSQL und Objektspeicher als Dienst** |
|---|---|---|
| Betriebssystem/Docker-Updates | B&B/Freelancer | B&B/Freelancer (nur App-Server) |
| Datenbank-Updates, Backups, Wiederherstellung | selbst, Restore-Test nötig | durch Anbieter, Wiederherstellung dokumentiert [V Funktionsumfang] |
| Fotos | Plattenplatz am VPS, selbst gesichert | Objektspeicher, Haltbarkeit durch Anbieter |
| DevOps-Aufwand | **mittel** | **niedrig bis mittel** |
| Monatliche Kosten | niedrig | etwas höher, dafür weniger Betreuungsstunden |
| Datenverlust-Risiko bei Fehlbedienung | höher | geringer |

**Empfehlung: Variante B.** Bei externen Freelancern nach Bedarf spart die Auslagerung von Datenbankbetrieb und Foto-Haltbarkeit mehr Betreuungsaufwand, als sie Miete kostet. Der günstigste Mietpreis ist nicht die günstigste Gesamtlösung. Ob IONOS dafür passende Produkte in der gewünschten Region anbietet, ist zu prüfen [V]. Sonst ist ein anderer EU-Anbieter mit AV-Vertrag zu bewerten.

### B.3 Betrieb mit minimalem DevOps

- **Deployment:** Container-Image über CI (z. B. GitHub Actions), Aktualisierung per Befehl, Migration automatisch, Rollback über das vorherige Image.
- **Updates:** Automatische Sicherheitsupdates für das Betriebssystem, monatlicher Abhängigkeits-Check (Dependabot/Renovate).
- **Backups:** Datenbank täglich verschlüsselt (Schlüssel getrennt vom Backup), Objektspeicher mit Versionierung. **Restore-Test pro Quartal** dokumentieren.
- **Monitoring:** Externer Uptime-Check, Fehlermeldungen per E-Mail, Speicherplatz-Warnung. Mehr ist für das MVP nicht nötig.
- **Dokumentation:** Ein README mit Betriebsanleitung für Freelancer (Deployment, Restore, Schlüsselablage, Notfallkontakt).

### B.4 Kapazitätsschätzung (Annahmen: 2.500 Fotos/Monat, nach Kompression ca. 350 KB plus 30 KB Vorschau)

- Fotos: 2.500 × 0,38 MB ≈ **0,95 GB/Monat**, ca. **11,4 GB/Jahr** (bei oberem Mengengerüst).
- Datenbank: weit unter 1 GB im ersten Jahr.
- Server: 2 vCPU und 4 GB RAM genügen für diese Last [A, durch Lasttest bestätigen].
- Kompression: Clientseitig vor dem Upload (max. ca. 1.920 px, Qualität ca. 75 %), serverseitig erneut (Re-Encoding, Metadaten raus). Upload-Limit 10 MB als Obergrenze.
- Ändern sich die Annahmen stark (z. B. 10-fache Fotozahl), werden Speicherkosten und Lösch-/Archivregeln neu bewertet.

---

## C. Finalisiertes Datenbankschema (V2, PostgreSQL)

### C.1 Überblick

Die Tabellen aus V1 bleiben inhaltlich gültig. Übersetzung nach PostgreSQL: `BIGINT GENERATED ALWAYS AS IDENTITY`, `timestamptz` statt `DATETIME`, `jsonb` statt `JSON`, `text` mit `CHECK` oder native Enums.

| Tabelle | Status | Änderung |
|---|---|---|
| `organizations` | **geändert** | Mandant = Verantwortlicher; Aufbewahrungsfristen pro Mandant; AVV-Status |
| `properties`, `property_areas`, `property_qr_codes` | unverändert | |
| `users` | **geändert** | `row_version`, Sperrzähler, Pflicht-MFA für Admin per Constraint |
| `user_sessions` | **neu** | Serverseitige Sitzungen |
| `user_property_roles`, `staff_property_assignments` | unverändert | |
| `reporter_contacts` | **geändert** | `organization_id`, Verschlüsselung dokumentiert |
| `tickets` | **geändert** | `row_version`, `organization_id` (für RLS und Mandantenexport) |
| `ticket_status_history`, `tasks` | unverändert (`row_version` bei Aufgaben ergänzt) | |
| `service_logs`, `time_entries` | **geändert** | `row_version`, Idempotenz je Erfasser |
| `attachments` | **geändert** | Verarbeitungsstatus (`processing`, `ready`, `failed`), Bildmaße |
| `idempotency_keys` | **neu** | Wiederholungsschutz für schreibende Aufrufe |
| `push_subscriptions` | **neu** | Web-Push-Endpunkte je Nutzer |
| `notification_outbox` | **neu** | E-Mail/Push-Versand mit Wiederholung (Outbox-Muster) |
| `data_subject_requests` | **neu** | Betroffenenanfragen je Mandant nachverfolgen |
| `audit_log` | unverändert (um `organization_id` ergänzt) | |

### C.2 Neue und geänderte Tabellen (Auszug, PostgreSQL)

```sql
-- Mandant = Verantwortlicher (Hausverwaltung o. ä.)
ALTER TABLE organizations
  ADD COLUMN avv_status        text NOT NULL DEFAULT 'offen'
        CHECK (avv_status IN ('offen','abgeschlossen','beendet')),
  ADD COLUMN avv_signed_at     date,
  ADD COLUMN retention_contacts_days  integer NOT NULL DEFAULT 180,
  ADD COLUMN retention_tickets_days   integer NOT NULL DEFAULT 1095,
  ADD COLUMN retention_photos_days    integer NOT NULL DEFAULT 365,
  ADD COLUMN retention_logs_days      integer NOT NULL DEFAULT 1095,
  ADD COLUMN offboarded_at     timestamptz;     -- Export und Löschung abgeschlossen

-- Nutzer: Admin muss MFA haben, Sperre bei Fehlversuchen
ALTER TABLE users
  ADD COLUMN failed_logins  smallint NOT NULL DEFAULT 0,
  ADD COLUMN locked_until   timestamptz,
  ADD COLUMN row_version    integer  NOT NULL DEFAULT 1,
  ADD CONSTRAINT admin_requires_mfa CHECK (system_role <> 'admin' OR mfa_enabled);

CREATE TABLE user_sessions (
  id            uuid PRIMARY KEY,                 -- zufällig, nur als Hash im Cookie-Lookup
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  mfa_passed    boolean NOT NULL DEFAULT false,
  ip_truncated  text,
  user_agent_class text
);
CREATE INDEX ON user_sessions (user_id, expires_at);

-- Kontaktdaten gehören dem Mandanten, anwendungsseitig verschlüsselt
ALTER TABLE reporter_contacts
  ADD COLUMN organization_id bigint NOT NULL REFERENCES organizations(id),
  ADD COLUMN key_id smallint NOT NULL DEFAULT 1;  -- Schlüsselrotation

ALTER TABLE tickets
  ADD COLUMN organization_id bigint NOT NULL REFERENCES organizations(id),
  ADD COLUMN row_version integer NOT NULL DEFAULT 1;

ALTER TABLE attachments
  ADD COLUMN processing_state text NOT NULL DEFAULT 'processing'
        CHECK (processing_state IN ('processing','ready','failed')),
  ADD COLUMN width_px integer,
  ADD COLUMN height_px integer;

-- Wiederholungsschutz für POST/PATCH
CREATE TABLE idempotency_keys (
  user_scope    text NOT NULL,                   -- user_id oder 'public:<ip-hash>'
  key           uuid NOT NULL,
  request_hash  bytea NOT NULL,                  -- Hash des Requests, erkennt Missbrauch des Schlüssels
  response_code smallint,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_scope, key)
);                                               -- Aufräum-Job: älter als 48 h löschen

CREATE TABLE push_subscriptions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz
);

CREATE TABLE notification_outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel      text NOT NULL CHECK (channel IN ('email','push')),
  recipient_user_id bigint REFERENCES users(id),
  recipient_contact_id bigint REFERENCES reporter_contacts(id),
  template     text NOT NULL,                    -- Vorlagenname, keine Ticketinhalte im Log
  payload      jsonb NOT NULL,                   -- minimal: IDs und Status, keine Personendaten
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts     smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notification_outbox (status, next_attempt_at);

CREATE TABLE data_subject_requests (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations(id),
  kind            text NOT NULL CHECK (kind IN ('auskunft','berichtigung','loeschung')),
  received_at     timestamptz NOT NULL DEFAULT now(),
  forwarded_to_controller_at timestamptz,
  completed_at    timestamptz,
  note            text                              -- keine Inhalte der Anfrage
);
```

### C.3 Mandantentrennung mit Row-Level Security (Absicherung zusätzlich zur Anwendung)

Die Anwendung prüft Rechte weiterhin selbst. PostgreSQL erzwingt zusätzlich, dass eine Abfrage nie Zeilen außerhalb der erlaubten Objekte liefert, auch wenn im Code ein Filter vergessen wurde.

```sql
-- Pro Transaktion setzt die API Nutzer und Rolle (SET LOCAL), z. B.:
--   SET LOCAL app.user_id = '42'; SET LOCAL app.role = 'external';

CREATE FUNCTION app_accessible_properties() RETURNS SETOF bigint
LANGUAGE sql STABLE AS $$
  SELECT p.id FROM properties p
   WHERE current_setting('app.role') = 'admin'
  UNION
  SELECT p.id FROM properties p JOIN users u ON u.id = current_setting('app.user_id')::bigint
   WHERE u.system_role = 'staff' AND u.sees_all_properties
  UNION
  SELECT spa.property_id FROM staff_property_assignments spa
   WHERE spa.user_id = current_setting('app.user_id')::bigint
  UNION
  SELECT upr.property_id FROM user_property_roles upr
   WHERE upr.user_id = current_setting('app.user_id')::bigint
     AND upr.revoked_at IS NULL AND (upr.valid_until IS NULL OR upr.valid_until >= current_date);
$$;

ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tickets FORCE ROW LEVEL SECURITY;

CREATE POLICY tickets_scope ON tickets FOR SELECT
  USING (property_id IN (SELECT app_accessible_properties())
         AND (current_setting('app.role') <> 'external' OR external_visible));
-- Gleiches Muster für tasks, service_logs (release_state = 'released' für external),
-- time_entries, attachments, reporter_contacts (nie für external).
```

- Die API verbindet sich mit einer DB-Rolle **ohne** Superuser-Rechte und ohne `BYPASSRLS`.
- Öffentliche Meldungen laufen über eine eng begrenzte DB-Funktion (`SECURITY DEFINER`), die nur ein Ticket anlegen darf und das Objekt aus dem QR-Token auflöst.
- Wartungsjobs (Löschung, Export pro Mandant) nutzen eine eigene Rolle mit klar begrenzten Rechten, jede Nutzung wird protokolliert.
- Automatisierte Tests: je Rolle ein Zugriffsversuch auf fremdes Objekt muss leer bzw. 404 liefern.

### C.4 Berechtigungsmatrix

Unverändert gegenüber V1 mit einer Ergänzung: Löschung und Export auf Mandantenebene (Offboarding) sind **nur Admin**, Auslöser ist die schriftliche Weisung der Verwaltung.

---

## D. Schritt 3: Backend/API

### D.1 Grundsätze

- **REST/JSON**, versioniert unter `/api/v1`, Spezifikation als **OpenAPI** aus den Zod-Schemas.
- Das Frontend (PWA) und die öffentliche Meldeseite nutzen **dieselbe API**.
- **Alle** Rechteprüfungen im Backend: (1) Authentifizierung, (2) Rolle, (3) Objektzugehörigkeit, (4) Freigabestatus, (5) zusätzlich RLS in der Datenbank.
- IDs in URLs sind `public_id` (ULID), nie fortlaufende Zahlen.
- Fehlerformat **RFC 9457** (`application/problem+json`) mit stabilem `code`-Feld.
- **Keine Ticketinhalte, Statusschlüssel oder Tokens in URLs und Logs** (nur im Request-Body bzw. Header).

### D.2 Authentifizierung und Sitzungen

| Aspekt | Festlegung |
|---|---|
| Verfahren | E-Mail und Passwort, Passwort mit **Argon2id** gehasht |
| Sitzung | Serverseitig in `user_sessions`, Cookie `HttpOnly; Secure; SameSite=Lax`, Lebensdauer 12 h inaktiv / 7 Tage absolut |
| CSRF | Pflicht-Header `X-CSRF-Token` (Double-Submit) bei schreibenden Aufrufen; `Origin`-Prüfung |
| MFA | TOTP, **Pflicht für Admin**, optional für andere; Wiederherstellungscodes einmalig anzeigen |
| Passwort-Reset | Einmal-Token (nur Hash gespeichert), 30 min gültig, generische Antwort ohne Kontoerkennung |
| Fehlversuche | Sperre nach 5 Fehlversuchen für 15 min, Rate-Limit pro IP und pro Konto |
| Abmelden | Sitzung serverseitig löschen, „überall abmelden“ möglich |
| Einladungen | Admin lädt Nutzer ein, Link mit Einmal-Token zur Passwortvergabe |

### D.3 Endpunkte

Rollen: **B** Bewohner (öffentlich), **E** extern (Verwalter, Eigentümer, Beirat), **S** Mitarbeiter, **A** Admin. „Objekt“ = nur berechtigte Objekte.

#### Authentifizierung

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `POST /auth/login` | Anmeldung, liefert Sitzung, bei Bedarf MFA-Schritt | öffentlich |
| `POST /auth/mfa/verify` | TOTP bestätigen | angemeldet |
| `POST /auth/logout` | Abmelden | angemeldet |
| `POST /auth/password/forgot`, `POST /auth/password/reset` | Passwort zurücksetzen | öffentlich |
| `POST /auth/invitations/accept` | Einladung annehmen | Einladungs-Token |
| `GET /me` | Profil, Rollen, erlaubte Objekte | angemeldet |

#### Öffentlich (QR, ohne Konto)

| Methode und Pfad | Zweck | Schutz |
|---|---|---|
| `GET /public/qr/{token}` | Objektname und Bereiche für das Formular | Rate-Limit je IP und Token; Token ungültig = einheitliche 404 |
| `POST /public/tickets` | Meldung anlegen (JSON mit Kategorie, Text, optional Kontakt, optional Bereich, `client_request_id`, Captcha-Beweis, Einwilligungs-Version) | Honeypot, Mindestzeit, PoW-Captcha, Rate-Limits je IP/Token/Objekt, Größenlimit |
| `POST /public/tickets/{pid}/attachments` | Foto zur eigenen neuen Meldung (nur mit Einmal-Upload-Token aus der Antwort der Meldung, 15 min gültig) | Typ-/Größenprüfung, max. 3 Fotos je Meldung |
| `POST /public/status` | Status abfragen. **Schlüssel im Body**, nicht in der URL | Rate-Limit, einheitliche Antwort bei falschem Schlüssel |

Die Antwort von `POST /public/tickets` enthält: Ticketnummer (kurz, nicht erratbar), optional den **einmal angezeigten** Statusschlüssel und das Upload-Token. Gespeichert wird nur der Hash des Schlüssels.

Die Statusabfrage liefert nur Status, `public_summary` und Zeitstempel, nie Rohtext, Kontaktdaten oder interne Daten.

#### Tickets (Staff, Admin; extern nur lesend)

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `GET /tickets` | Liste, Filter: `property`, `status`, `category`, `from`, `to`, `q`; Cursor-Paginierung | S, A (alle Felder), E (nur freigegebene, ohne Rohtext) |
| `GET /tickets/{id}` | Detail | wie oben |
| `POST /tickets` | Meldung manuell anlegen (Anruf, Begehung) | S, A |
| `PATCH /tickets/{id}` | Felder ändern (Priorität, Bereich, `public_summary`, `external_visible`) mit `If-Match` | S, A |
| `POST /tickets/{id}/transitions` | Statuswechsel mit `to_status` und `reason` | S, A |
| `GET /tickets/{id}/history` | Statushistorie | S, A (E: nur freigegebene Schritte) |
| `GET /tickets/{id}/contact` | Bewohnerkontakt entschlüsselt für Rückfrage, **jeder Abruf wird protokolliert** | S, A |
| `POST /tickets/{id}/tasks` | Aufgabe aus Ticket ableiten | S, A |

**Erlaubte Statusübergänge** (Backend erzwingt, sonst 409 `invalid_transition`):

| Von | Nach | Pflichtgrund |
|---|---|---|
| neu | in_pruefung, abgelehnt | bei abgelehnt |
| in_pruefung | rueckfrage, geplant, abgelehnt | bei abgelehnt |
| rueckfrage | in_pruefung | |
| geplant | in_bearbeitung | |
| in_bearbeitung | erledigt, geplant | |
| erledigt | geschlossen, in_pruefung (Wiedereröffnung) | bei Wiedereröffnung |
| abgelehnt | in_pruefung (Wiedereröffnung), geschlossen | bei Wiedereröffnung |

Statuswechsel erzeugen eine Zeile in `ticket_status_history` und ggf. einen Eintrag in `notification_outbox`.

#### Aufgaben

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `GET /tasks` | Liste, Filter `property`, `status`, `assignee`, `due_before` | S, A; E nur `external_visible` |
| `POST /tasks` | Aufgabe anlegen (auch ohne Ticket) | S, A |
| `GET /tasks/{id}` / `PATCH /tasks/{id}` | Detail / ändern (`If-Match`) | S, A |
| `POST /tasks/{id}/transitions` | Status ändern | S, A |

#### Leistungsprotokolle und Zeiteinträge

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `POST /service-logs` | Leistung erfassen (Objekt, Aufgabe optional, Datum, Tätigkeit, Dauer in Minuten, Notiz, `Idempotency-Key`) | S, A |
| `GET /service-logs` | Liste mit Filter und Summen | S, A; E nur freigegebene und aggregiert |
| `GET /service-logs/{id}` | Detail | wie oben |
| `POST /service-logs/{id}/corrections` | Korrektur mit Pflichtgrund; erzeugt neue Version, alte bleibt als nicht aktuell | S (eigene, innerhalb Frist [O]), A (alle) |
| `POST /service-logs/{id}/release` | Für externe Ansicht freigeben oder zurückziehen | A (S: Vorschlag [O]) |
| `POST /service-logs/{id}/time-entries` | Zeiteintrag ergänzen | S, A |
| `POST /time-entries/{id}/corrections` | Zeiteintrag korrigieren | wie oben |
| `PATCH /time-entries/{id}/billing` | Abrechnungsstatus setzen | A |

Validierung: Datum nicht in der Zukunft und nicht älter als konfigurierbare Frist [O]; Dauer 1–1.440 Minuten; Summe je Mitarbeiter und Tag über 16 Stunden führt zu Warnung (nicht Blockade); Tätigkeitstext maximal 255 Zeichen.

#### Fotos und Anhänge

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `POST /attachments` | Foto hochladen (`multipart/form-data`, Zielobjekt und Bezug in Feldern) | S, A (B über Upload-Token) |
| `GET /attachments/{id}` | Metadaten und Status (`processing`, `ready`, `failed`) | je nach Rolle |
| `GET /attachments/{id}/file?variant=thumb\|full` | Bild ausliefern **nach Rechteprüfung** (Streaming oder kurzlebige signierte URL, max. 60 s) | S, A; E nur `released` und `can_see_photos` |
| `POST /attachments/{id}/review` | Freigeben, sperren, „enthält Personen“ markieren | A (S: Vorschlag) |
| `DELETE /attachments/{id}` | Löschen (Datei und Zeile), protokolliert | A |

**Upload-Ablauf:**

1. Client verkleinert das Foto (max. ca. 1.920 px, Qualität ca. 75 %) und lädt es hoch.
2. API prüft Größe (max. 10 MB), erlaubte Typen (JPEG, PNG, WebP, HEIC nur mit Umwandlung) anhand der Dateikopfzeilen statt der Dateiendung, und Anzahl.
3. Datei geht in einen privaten Zwischenspeicher, Antwort `202 Accepted` mit Status `processing`.
4. Hintergrundjob (pg-boss): erneutes Kodieren mit sharp, **Entfernen aller Metadaten inklusive GPS**, Vorschaubild (ca. 320 px), Hash, Ablage im privaten Objektspeicher, Status `ready`.
5. Fehlerfälle: nicht lesbares oder zu großes Bild gibt `failed` mit `code`, Nutzer kann erneut hochladen.
6. Auslieferung nie als öffentliche URL, immer über Rechteprüfung. `Cache-Control: private, no-store` für extern.

#### Dashboards

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `GET /dashboard/service-logs` | Tabelle: Datum, Objekt, Tätigkeit, Status, Dauer, optional freigegebene Fotos; Filter `property`, `from`, `to`, `status`; Cursor-Paginierung | S, A (intern), E (freigegeben) |
| `GET /dashboard/summary` | Summen: **erfasste Zeit** und **abrechenbare Zeit** getrennt, Anzahl Meldungen/Aufgaben je Status; Gruppierung nach Objekt/Monat | S, A; E nur erfasste Zeit freigegebener Leistungen, **ohne Mitarbeiternamen** |
| `GET /dashboard/properties` | Objektübersicht mit Kennzahlen | S, A, E (nur berechtigte) |

Externe Antworten werden von eigenen Abfrageklassen erzeugt, die `worker_id`, `recorded_by`, `internal_note` und Rohtext technisch nicht enthalten. Das ist sicherer als das nachträgliche Ausblenden von Feldern.

#### Administration

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `GET/POST/PATCH /admin/organizations` | Mandanten, AVV-Status, Fristen | A |
| `GET/POST/PATCH /admin/properties` | Objekte, Bereiche | A |
| `POST /admin/properties/{id}/qr-codes`, `DELETE .../{qid}` | QR-Code erzeugen / sperren (Rotation) | A |
| `GET/POST/PATCH /admin/users` | Nutzer, Einladung, Sperre | A |
| `PUT /admin/users/{id}/property-roles` | Objektrollen und Freigaben vergeben/entziehen | A |
| `PUT /admin/users/{id}/assignments` | Mitarbeiter-Objektzuweisung | A |
| `GET /admin/audit-log` | Protokoll mit Filtern | A |
| `POST /admin/organizations/{id}/export` | Mandantenexport (asynchron, verschlüsseltes Archiv) | A |
| `POST /admin/organizations/{id}/offboard` | Löschung nach Export, Zweistufige Bestätigung | A |
| `GET/POST /admin/data-subject-requests` | Betroffenenanfragen verwalten | A |

#### Benachrichtigungen

| Methode und Pfad | Zweck | Rolle |
|---|---|---|
| `POST /push/subscriptions`, `DELETE /push/subscriptions/{id}` | Web-Push an- und abmelden | angemeldet |
| `GET/PATCH /me/notification-settings` | Ereignisse wählen | angemeldet |

Push-Inhalt ist neutral („Neue Meldung für Objekt X“), ohne Personen- oder Ticketinhalte. E-Mails an Bewohner nennen nur die Ticketnummer und den Status, nicht den Meldungstext.

### D.4 Validierung und Rate-Limits

| Bereich | Regel |
|---|---|
| Alle Eingaben | Zod-Schema, Unbekannte Felder werden abgelehnt, Texte getrimmt, Längen begrenzt, Ausgabe wird kontextgerecht kodiert (XSS) |
| Datenbank | Nur parametrisierte Abfragen |
| `POST /public/tickets` | 5 Meldungen/Stunde je IP, 30/Stunde je Objekt-Token, Text max. 4.000 Zeichen |
| `POST /public/status` | 10 Versuche/Stunde je IP, zusätzlich je Ticketnummer |
| `POST /auth/login` | 10/15 min je IP, Sperre je Konto |
| Uploads | 10 MB je Datei, 3 Fotos je Bewohnermeldung, 30 Fotos/Stunde je Mitarbeiter |
| Alle angemeldeten Aufrufe | 300/min je Nutzer als Grundlimit |
| Header | HSTS, strenge Content-Security-Policy, `X-Content-Type-Options`, kein Drittanbieter-Code im Frontend |

Rate-Limits liegen zunächst im Speicher der App (ein Server). Bei mehreren Instanzen wird eine gemeinsame Ablage nötig [O].

### D.5 Fehlerfälle

| HTTP | `code` | Bedeutung |
|---|---|---|
| 400 | `validation_failed` | Eingabe ungültig, Feldliste in `errors[]` |
| 401 | `unauthenticated` | Keine oder abgelaufene Sitzung |
| 401 | `mfa_required` | Zweiter Faktor fehlt |
| 403 | `forbidden` | Rolle erlaubt Aktion nicht |
| 404 | `not_found` | Nicht vorhanden **oder** außerhalb der Berechtigung (kein Unterschied, um Objekte nicht zu verraten) |
| 409 | `invalid_transition` | Statuswechsel nicht erlaubt |
| 409 | `version_conflict` | `If-Match` passt nicht (parallele Änderung) |
| 409 | `duplicate_request` | Idempotenzschlüssel mit anderem Inhalt wiederverwendet |
| 413 | `file_too_large` | Upload über Limit |
| 415 | `unsupported_media_type` | Dateityp nicht erlaubt |
| 422 | `business_rule` | z. B. Datum außerhalb der Frist, Grund fehlt |
| 429 | `rate_limited` | Mit `Retry-After` |
| 503 | `processing_unavailable` | Bildverarbeitung vorübergehend gestört |

### D.6 Schutz vor Doppelbuchungen

- **Idempotenzschlüssel:** Der Client erzeugt vor dem Absenden eine UUID und sendet sie im Header `Idempotency-Key` (öffentliche Meldungen: Feld `client_request_id`). Wiederholt der Client wegen Netzabbruch, liefert die API **dieselbe Antwort** erneut, ohne neuen Datensatz.
- Technisch: eindeutiger Index (`idempotency_keys` und die `client_request_id`-Indizes in `tickets` und `service_logs`), Prüfung und Anlage in **einer Transaktion**.
- Wird derselbe Schlüssel mit anderem Inhalt gesendet, antwortet die API mit 409 `duplicate_request`.
- **Parallele Bearbeitung:** `row_version` und `If-Match`/`ETag` bei `PATCH`.
- **Fachliche Doppelerkennung:** Zeiteinträge mit gleichem Erfasser, Objekt, Datum und Tätigkeit werden mit Warnung markiert, nicht blockiert.
- UI-Seite: Absende-Schaltfläche sperren, Wiederholen mit gleichem Schlüssel.

### D.7 Protokollierung und Audit

- **Audit-Log (Datenbank):** Anmeldungen (Erfolg/Fehler gezählt), Rollenvergaben, Freigaben und Sperren, Kontaktabrufe, Exporte, Löschungen, Korrekturen. Ohne Ticketinhalte und Schlüssel.
- **Anwendungs-Logs:** Methode, Pfad ohne Query-Werte, Statuscode, Dauer, gekürzte IP, Request-ID. Aufbewahrung 14 Tage [O].
- **Datenschutz:** Es werden keine Request-Bodys geloggt.

### D.8 Modulstruktur des Monolithen (Vorschlag)

```
/apps/api        Fastify-App, Routen je Modul
  /modules
    auth/  tenants/  properties/  tickets/  tasks/
    service-logs/  attachments/  dashboard/  admin/  notifications/
  /policies      zentrale Rechteprüfung can(user, action, resource)
  /jobs          Bildverarbeitung, Outbox, Löschfristen, Aufräumen
/apps/web        React-PWA
/packages/shared Zod-Schemas, Typen, OpenAPI
/db/migrations   versionierte SQL-Migrationen
```

Jedes Modul besitzt Routen, Service, Datenzugriff und Tests. Rechteprüfung läuft ausschließlich über `/policies`, damit sie an einer Stelle prüfbar bleibt.

### D.9 Tests für das MVP (Mindestumfang)

- Rechtematrix-Test: jede Rolle × jedes Objekt (eigenes/fremdes) × jeder Endpunkt, inklusive Foto-Auslieferung und Export.
- RLS-Test: Abfrage mit manipulierter Objekt-ID liefert keine Fremddaten.
- Idempotenztest: doppelter Request erzeugt einen Datensatz.
- Upload-Test: manipulierte Dateien, falscher Typ, GPS-Daten werden entfernt.
- Status-Übergangstest: alle verbotenen Übergänge liefern 409.
- Rate-Limit- und Spam-Test auf den öffentlichen Endpunkten.

---

## E. Offene Entscheidungen (aktualisiert)

| # | Entscheidung | Einfluss |
|---|---|---|
| O1 | Verfügbarkeit von Managed PostgreSQL und Objektspeicher beim gewählten EU-Anbieter (IONOS oder anderer) | Variante A oder B |
| O2 | AV-Vertragsvorlage, Unterauftragnehmerliste, Rollenklärung für Mitarbeiterdaten | Rechtliche Grundlage, Meldeformular-Text |
| O3 | Löschfristen je Mandant (Standardwerte im Schema sind Vorschläge) | Lösch-Job, Vertragstext |
| O4 | E-Mail-Dienst (EU, AV-Vertrag) | Zustellbarkeit, Unterauftragnehmer |
| O5 | Darf ein Mitarbeiter eigene Leistungen selbst korrigieren, bis wann? Darf er Freigaben vorschlagen? | Aufwand der Leitung |
| O6 | Beirat: Leistungszeiten und Fotos sichtbar? (Standard in Schema: Zeiten ja, Fotos nein) | `user_property_roles` |
| O7 | Spam-Schutz: Proof-of-Work-Captcha ausreichend oder zusätzlich Prüfung durch Moderation? | Missbrauchsrate |
| O8 | Gemeinsame Rate-Limit-Ablage bei mehr als einer App-Instanz | Betrieb |
| O9 | DSFA erforderlich? | Dokumentation vor Go-live |

## F. Prototyp versus produktionsreife Lösung

**Prototyp:** Schema, Auth, Meldung per QR, Tickets, Leistungen, Foto-Upload, Dashboard mit **gekennzeichneten Beispieldaten**, keine echten Personendaten.

**Vor Produktivbetrieb zusätzlich:** AV-Verträge, Datenschutzhinweise, Verarbeitungsverzeichnis, ggf. DSFA, MFA-Pflicht für Admin aktiv, RLS-Tests und Rechtematrix-Tests grün, Upload-Härtung geprüft, Backup mit getestetem Restore, Monitoring, benannte Update-Verantwortung, Offboarding-Prozess getestet, Gerätetests (iOS Safari installiert und im Tab, Android Chrome, Desktop) sowie Prüfung der [V]-Punkte gegen Primärdokumentation.

## G. Nächster Schritt

Schritt 4: funktionale Dashboard-Komponente (React, Blau-Weiß, responsive für Touch und Maus/Tastatur) mit gekennzeichneten Beispieldaten, passend zu `GET /dashboard/service-logs` und `GET /dashboard/summary`. Start auf Ihre Anweisung.
