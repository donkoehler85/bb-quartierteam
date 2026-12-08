# B&B QuartierTeam – Ticketsystem und Leistungsdokumentation
## Schritt 1: Anforderungen und Architekturentscheidung · Schritt 2: Datenbankschema

Stand: 22.11.2026 · Status: Entwurf zur Abstimmung (kein Code, keine Rechtsberatung)

Kennzeichnung: **[A]** = Annahme, **[O]** = offene Entscheidung, **[V]** = vor Produktivbetrieb zu verifizieren.

---

## 1. Fehlende Informationen und Rückfragen (max. 5)

1. **IONOS-Produkt:** Welcher Tarif ist vorhanden (Web Hosting, Deploy Now, VPS, Cloud)? Gibt es SSH, Cron-Jobs, Datenbankzugang, und welche PHP-Version? Der Tarif entscheidet über den Stack.
2. **Mengengerüst:** Wie viele Objekte, Mitarbeiter, externe Nutzer, Meldungen pro Monat und Fotos pro Tag?
3. **Betreuung und Budget:** Wer kümmert sich technisch (intern, extern, niemand) und welches Monatsbudget gilt?
4. **Datenschutzrolle:** Ist B&B für die Meldungsdaten selbst verantwortlich oder arbeitet B&B im Auftrag der Verwaltungen (Auftragsverarbeitung)? Das beeinflusst Verträge, Löschfristen und Mandantentrennung.
5. **Außendienst und Website:** Wird im Außendienst oft ohne Netz gearbeitet (Keller, Tiefgarage)? Ist Push auf dem iPhone Pflicht? Welche Website und Domain gibt es bereits?

**Arbeitsannahmen bis zur Klärung**

- [A] 5–30 Objekte, 3–10 Mitarbeiter, 10–40 externe Nutzer, ca. 300 Meldungen/Monat, ca. 30 Fotos/Tag.
- [A] B&B ist für die Meldungsdaten Verantwortlicher oder gemeinsam Verantwortlicher; Verwaltungen erhalten nur Einsicht. Das ist rechtlich zu prüfen.
- [A] Ein IONOS-Webhosting-Tarif oder Deploy Now (PHP/MariaDB) ist vorhanden, kein VPS.
- [A] Offline-Bedarf gilt nur für das Erfassen von Leistungen und Fotos. Ticketbearbeitung ist online.
- [A] Mitarbeiter sehen die ihnen zugewiesenen Objekte. Die Leitung kann einzelne Mitarbeiter auf „alle Objekte“ setzen.

---

## 2. MVP und Ausbaustufen

**MVP (notwendig)**

- QR-Meldeformular für Bewohner ohne Konto, mit Foto-Upload, Spam-Schutz und optionalem Statusschlüssel.
- Staff-Bereich: Tickets, Aufgaben, Leistungsprotokoll mit Datum und Dauer, Fotos, Korrekturen.
- Externer Bereich für Verwalter, Eigentümer und Beiräte: freigegebene Meldungen, erledigte Aufgaben, Leistungszeiten, freigegebene Fotos.
- Admin: Benutzer, Rollen, Objekte, Zuordnungen, Freigaben, Audit-Log. MFA für Admins.
- Installierbare PWA, E-Mail-Benachrichtigungen, Backups, Lösch-Job.

**Später (Stufe 2/3)**

- Web-Push, Offline-Warteschlange für Fotos, wiederkehrende Routineaufgaben, PDF-/CSV-Export, MFA für alle externen Rollen, Unkenntlichmachung von Fotos im Tool, Abrechnungsvorbereitung.
- Nur bei konkretem Bedarf: native App (siehe 3.4), Echtzeit-Updates.

**Nicht Teil des MVP:** vollständige Abrechnung, Personalzeiterfassung, Echtzeit-Chat, Mehrsprachigkeit.

---

## 3. PWA oder native App

### 3.1 Vergleich

| Kriterium | 1. Responsive Web + PWA | 2. Web + Cross-Platform-App (Flutter/React Native) | 3. Native iOS + Android + Web |
|---|---|---|---|
| Codebasen | 1 | 2 (Web und App) | 3 |
| Entwicklungsaufwand | niedrig | mittel bis hoch | hoch |
| Wartung und Betrieb | niedrig, Updates sofort ohne Store | mittel, Store-Releases | hoch, drei Releases |
| Desktop-Browser | voll | separate Web-App nötig | separate Web-App nötig |
| QR-Meldung ohne Installation | ja, ideal | ja (über die Web-Version) | ja (über die Web-Version) |
| Kamera, Foto-Upload | gut (`<input capture>` und `getUserMedia`) | sehr gut | sehr gut |
| Push | Android gut, iOS nur mit Einschränkungen [V] | gut | sehr gut |
| Offline und Sync | begrenzt, eigenes Bauen nötig | besser | am besten |
| App-Store | nicht nötig (optional über Wrapper) | Pflicht, Developer-Konten | Pflicht |
| Sichere lokale Speicherung | begrenzt (Browser-Speicher) | Keystore/Keychain möglich | am besten |

### 3.2 Plattformgrenzen (recherchiert, mit Vorbehalt)

Die Quellen der Recherche waren überwiegend Drittanbieter-Artikel und Entwicklerforen, **keine** Apple-Primärdokumentation. Alle Punkte mit [V] müssen vor der Entscheidung gegen die offizielle Dokumentation von Apple (WebKit/Safari) und Google (web.dev, Chrome) geprüft werden.

- **iOS-Installation:** Es gibt keinen automatischen Installationsdialog. Nutzer müssen über „Teilen → Zum Home-Bildschirm“ installieren. Dafür braucht die App eine Anleitung im UI. [V]
- **iOS-Push:** Web-Push funktioniert nur für installierte Home-Bildschirm-Apps (ab iOS 16.4). Die Lage in der EU ist laut den gefundenen Quellen uneinheitlich bzw. eingeschränkt. [V] Ich habe sie nicht anhand von Apple-Dokumentation bestätigt. **Konsequenz:** E-Mail ist der verlässliche Benachrichtigungskanal, Push ist Zusatz.
- **iOS-Speicher:** Berichte nennen strengere Speicherquoten und Löschung nach längerer Nichtnutzung, besonders bei Nutzung im Safari-Tab statt als installierte App. [V] **Konsequenz:** Nichts Wichtiges nur lokal halten. Offline-Daten sind Warteschlange, nicht Archiv.
- **Hintergrund-Sync (Background Sync):** Auf Android/Chrome verfügbar, auf iOS nicht. [V] Die Warteschlange synchronisiert beim App-Start oder bei Wiederverbindung.
- **Kamera und Fotos:** Auf beiden Plattformen nutzbar. Im Browser zuverlässigster Weg ist das Datei-Eingabefeld mit Kameraoption. Clientseitiges Verkleinern per Canvas ist möglich.
- **Allgemein:** Eine PWA ist keine native App. Sie hat kleinere Rechte, weniger Systemintegration und hängt vom Browser ab. Auf iOS laufen alle Browser auf WebKit.

### 3.3 Empfehlung

**Option 1: responsive Web-App als PWA, eine Codebasis.** Sie deckt Desktop-Browser, QR-Meldung ohne Installation und installierte App ab, bei den niedrigsten Kosten. Die Bewohner-Meldung ist ohnehin ein Browser-Anwendungsfall, bei dem eine native App nichts bringt.

Die Einschränkungen (iOS-Push, Offline) werden durch Design abgefedert: E-Mail als Hauptkanal, schlanke Offline-Warteschlange nur für Leistungseinträge.

### 3.4 Was die Entscheidung später ändern würde

Eine Cross-Platform-App (Option 2) wird sinnvoll, wenn:

- Push auf dem iPhone zwingend und zuverlässig sein muss und E-Mail nicht reicht,
- Mitarbeiter häufig ohne Netz arbeiten und viele Fotos zwischenspeichern müssen,
- die Zielgruppe zwingend Store-Präsenz erwartet,
- lokale Verschlüsselung sensibler Daten auf dem Gerät gefordert wird.

Ein Zwischenweg ist ein Store-Wrapper (z. B. Capacitor) um dieselbe Web-App, ohne neue Codebasis. Das ist nur nötig, wenn Store-Präsenz oder zuverlässiger Push gefordert werden. Native Apps (Option 3) sind für diesen Umfang nicht wirtschaftlich.

---

## 4. Betrieb auf IONOS

### 4.1 Faktenlage (laut IONOS-Seiten, [V] gegen aktuelle Tarifdetails)

- IONOS Web Hosting und **Deploy Now** laufen auf Shared-Hosting-Infrastruktur mit PHP, Apache und MariaDB. Deploy Now erkennt Laravel und Symfony.
- Laut IONOS-Dokumentation gibt es dort **keine Node.js-Laufzeit** auf dem Server. Node läuft nur beim Build. Serverseitiges Rendering mit Node ist nicht möglich.
- **VPS** bietet Root-Zugriff, Plesk-Option und freie Wahl der Laufzeit. Updates und Absicherung liegen dann bei B&B bzw. dem Dienstleister.

**Folge:** Ein Stack, der eine Node-Serverlaufzeit braucht, scheidet auf Shared Hosting aus. PHP/MariaDB passt.

### 4.2 Zwei Betriebsvarianten

| | **A: IONOS Web Hosting / Deploy Now (PHP + MariaDB)** | **B: IONOS VPS (Linux, Docker oder Plesk)** |
|---|---|---|
| Betriebssystem-Updates | durch IONOS | durch B&B/Dienstleister |
| Anwendungs-Updates | durch B&B (Composer/Deploy) | durch B&B |
| Hintergrundprozesse | nur Cron-Jobs, falls im Tarif [V] | frei |
| Bildverarbeitung | PHP-GD/Imagick, falls verfügbar [V] | frei |
| Speicherplatz | tarifabhängig, Fotos wachsen [V] | frei wählbar |
| Backups | IONOS-Backup plus eigener DB-/Foto-Export [V] | selbst einzurichten und zu testen |
| Verschlüsselung at rest | begrenzt, deshalb Anwendungsverschlüsselung für sensible Felder | Plattenverschlüsselung möglich |
| Monitoring | extern (Uptime-Dienst) | selbst aufzubauen |
| Laufender Aufwand | niedrig | **spürbar** (Patches, Härtung, Restore-Tests) |
| Kosten | niedrig | Miete niedrig, **Gesamtkosten durch Betreuung nicht niedrig** |

Ein VPS ist nicht automatisch die günstigste Lösung: Miete ist nur ein Teil, Wartung und Verantwortung für Sicherheitsupdates kommen dazu.

**Empfehlung:** **Variante A**, sofern die Prüfung ergibt, dass Cron, Bildbibliothek, Speicherplatz und ein ausreichendes Backup vorhanden sind. Wenn nicht, ist B nur mit klar benannter technischer Betreuung sinnvoll (oder ein anderes verwaltetes Angebot, das separat zu prüfen wäre).

### 4.3 Empfohlener Stack (nach der Betriebsprüfung)

- **Laravel (PHP)** als modularer Monolith, **MariaDB**, serverseitig gerenderte Seiten mit **Alpine.js/Livewire** und **Tailwind CSS**. Wenig Abhängigkeiten, eine Codebasis für Web und PWA.
- **PWA:** Manifest, Service Worker für App-Shell-Cache und Offline-Warteschlange (IndexedDB) nur für Leistungseinträge. Neue Version beim nächsten Start.
- **Auth:** Laravel-Standardverfahren (Sessions, Argon2id/Bcrypt), TOTP-MFA für Admins.
- **Fotos:** privates Verzeichnis außerhalb des Webroots, Auslieferung nur über eine Route mit Rechteprüfung; Verkleinerung und Entfernen von EXIF/GPS beim Upload.
- **E-Mail:** über IONOS-SMTP oder einen EU-Anbieter [O].
- **Aktualisierung:** Polling alle 30–60 s auf Listen statt Echtzeit.
- **Warum nicht Node/React/Next:** Laufzeit auf Variante A nicht verfügbar, mehr Abhängigkeiten, höherer Wartungsaufwand ohne Mehrwert für diesen Umfang.

### 4.4 Kapazitätsschätzung (nur mit den Annahmen aus Abschnitt 1)

- 300 Meldungen/Monat, ca. 30 Fotos/Tag, Foto nach Verkleinerung ca. 400 KB plus Vorschau ca. 40 KB.
- Fotos: ca. 660 Fotos/Monat (22 Arbeitstage) × ca. 0,44 MB ≈ **0,3 GB/Monat**, ca. **3,5 GB/Jahr**.
- Datenbank: Text- und Protokolldaten bleiben im niedrigen zweistelligen MB-Bereich pro Jahr.
- Diese Last ist für einen einfachen Shared-Tarif unkritisch, **der Speicherplatz für Fotos ist der erste Engpass** [V]. Ändern sich die Annahmen (z. B. 10-fach mehr Fotos), ist Objektspeicher oder VPS neu zu bewerten.

---

## 5. Datenschutz- und Sicherheitskonzept (Kurzfassung für Schritt 1)

**Keine abschließende Rechtsprüfung.** Folgendes ist ein technisch-organisatorischer Rahmen, der mit Datenschutzbeauftragten bzw. Rechtsberatung zu bestätigen ist.

| Thema | Vorgehen |
|---|---|
| Verantwortlichkeit | Rolle von B&B, Verwaltungen und Eigentümern klären (Verantwortlicher, gemeinsame Verantwortung, Auftragsverarbeitung) [O] |
| Verträge | AV-Vertrag mit IONOS und weiteren Dienstleistern (E-Mail, Backup, Monitoring), ggf. AV-Verträge mit Verwaltungen [V] |
| Hosting | Rechenzentrum in Deutschland/EU bestätigen, keine Drittland-Dienste ohne Prüfung (kein US-CDN, keine Fremd-Fonts, keine Analytics) |
| Datenminimierung | Name/Kontakt optional, Hausnummer/Etage nur wenn nötig, Kontaktdaten getrennt gespeichert |
| Transparenz | Datenschutzhinweis direkt im Meldeformular, Hinweis „ohne Namen ist nicht automatisch anonym“ (IP, Fotos, Text können identifizieren) |
| Fotos | Hinweis „Keine Personen/Kennzeichen/Innenräume fotografieren“; Freigabeprozess vor externer Anzeige; Unkenntlichmachung bei Bedarf |
| Mitarbeiterzeiten | personenbezogen; extern nur aggregiert pro Objekt/Aufgabe, ohne Namen; intern nur für Berechtigte |
| Datenschutz-Folgenabschätzung | Prüfung erforderlich? Voraussichtlich eher nicht, aber dokumentieren (Fotos, Beschäftigtendaten) [V] |
| Betroffenenrechte | Auskunft, Berichtigung, Löschung: Prozess und Suche über `reporter_contacts` und Statusschlüssel |
| Sicherheitsvorfälle | dokumentierter Ablauf, 72-Stunden-Meldefrist beachten |
| Technik | HTTPS/HSTS, sichere Cookies, CSRF-Schutz, Rate-Limits, Captcha-Alternative (Honeypot, Zeitprüfung, Proof-of-Work), Upload-Prüfung (MIME, Größe, Re-Encoding), datensparsame Logs ohne Ticketinhalt und Schlüssel, Updates, Restore-Test |
| Verschlüsselung | Passwörter gehasht, sensible Felder (Kontaktdaten) anwendungsseitig verschlüsselt, Backups verschlüsselt, Schlüssel getrennt vom Backup |

### Löschkonzept (Vorschlag, Fristen mit Datenschutzbeauftragten abstimmen) [O]

| Datenkategorie | Vorschlag |
|---|---|
| Bewohner-Kontaktdaten | 6 Monate nach Abschluss des Tickets |
| Tickets (ohne Kontaktdaten) | 3 Jahre nach Abschluss, dann löschen oder anonymisieren |
| Fotos | 12 Monate nach Abschluss, Leistungsfotos nach Vertragsvorgabe |
| Leistungsprotokolle/Zeiteinträge | nach Vertrags-/Nachweisbedarf, voraussichtlich 3–10 Jahre [V] |
| Audit-Log | 12–24 Monate |
| Zugriffsprotokolle | 7–30 Tage |
| Backups | feste Rotation (z. B. 30 Tage), Löschungen wirken verzögert, das ist zu dokumentieren |

---

## 6. Schritt 2: Datenbankschema (MariaDB)

### 6.1 Leitprinzipien

1. **Objektbezug in jeder Fachtabelle:** `property_id` steht in Tickets, Aufgaben, Leistungsprotokollen, Zeiteinträgen und Anhängen. Jede Abfrage filtert darauf. Zusammengesetzte Fremdschlüssel `(property_id, id)` verhindern, dass ein Kindeintrag zu einem anderen Objekt als sein Elternteil gehört.
2. **Zugriffsprüfung zentral im Backend** (Policy-Schicht), nie nur in der Oberfläche. Das gilt auch für Foto-Abrufe und Exporte.
3. **Freigabe als eigener Zustand** (`internal` / `released`) auf Leistungsprotokollen und Anhängen. Externe Rollen sehen nur `released`.
4. **Externer Text getrennt vom Rohtext:** Tickets haben `description` (intern, kann Personenbezug enthalten) und `public_summary` (von Mitarbeitern formuliert, extern sichtbar). Externe sehen nie `description`.
5. **Kontaktdaten getrennt:** Tabelle `reporter_contacts` nur für Staff/Admin mit Zweck, verschlüsselt, mit Löschdatum.
6. **Korrekturen als Historie:** Einträge werden nicht überschrieben, sondern durch Korrektureintrag mit Urheber, Zeit und Grund ersetzt (`supersedes_id`).
7. **Externe IDs:** nicht fortlaufende `public_id` (ULID) in URLs und API, interne `BIGINT`-IDs bleiben intern.

### 6.2 Tabellen

```sql
-- Mandanten: Hausverwaltungen / Eigentümergemeinschaften / Kunden
CREATE TABLE organizations (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id     CHAR(26) NOT NULL UNIQUE,
  name          VARCHAR(160) NOT NULL,
  kind          ENUM('hausverwaltung','weg','eigentuemer','sonstige') NOT NULL,
  is_active     TINYINT(1) NOT NULL DEFAULT 1,
  created_at    DATETIME NOT NULL,
  updated_at    DATETIME NOT NULL
);

CREATE TABLE properties (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id       CHAR(26) NOT NULL UNIQUE,
  organization_id BIGINT UNSIGNED NOT NULL,
  name            VARCHAR(160) NOT NULL,
  street          VARCHAR(160) NOT NULL,
  postal_code     VARCHAR(10)  NOT NULL,
  city            VARCHAR(80)  NOT NULL,
  is_active       TINYINT(1) NOT NULL DEFAULT 1,
  created_at      DATETIME NOT NULL,
  updated_at      DATETIME NOT NULL,
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  INDEX idx_prop_org (organization_id, is_active)
);

-- Bereiche/Etagen/Hausnummern je Objekt (nur wenn erforderlich)
CREATE TABLE property_areas (
  id          BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  property_id BIGINT UNSIGNED NOT NULL,
  label       VARCHAR(80) NOT NULL,       -- z. B. "Haus 12", "Tiefgarage"
  sort_order  SMALLINT NOT NULL DEFAULT 0,
  FOREIGN KEY (property_id) REFERENCES properties(id),
  UNIQUE KEY uq_area (property_id, label)
);

-- QR-Codes: nur Hash gespeichert, rotierbar, Zugang nur zum Melden
CREATE TABLE property_qr_codes (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  property_id   BIGINT UNSIGNED NOT NULL,
  token_hash    CHAR(64) NOT NULL UNIQUE,   -- SHA-256 des Tokens im QR
  is_active     TINYINT(1) NOT NULL DEFAULT 1,
  created_at    DATETIME NOT NULL,
  revoked_at    DATETIME NULL,
  FOREIGN KEY (property_id) REFERENCES properties(id)
);

CREATE TABLE users (
  id             BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id      CHAR(26) NOT NULL UNIQUE,
  email          VARCHAR(190) NOT NULL UNIQUE,
  display_name   VARCHAR(120) NOT NULL,
  password_hash  VARCHAR(255) NOT NULL,
  system_role    ENUM('admin','staff','external') NOT NULL,
  sees_all_properties TINYINT(1) NOT NULL DEFAULT 0,  -- nur sinnvoll für staff
  organization_id BIGINT UNSIGNED NULL,               -- Zugehörigkeit externer Nutzer
  mfa_secret_enc VARBINARY(255) NULL,
  mfa_enabled    TINYINT(1) NOT NULL DEFAULT 0,
  is_active      TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at  DATETIME NULL,
  created_at     DATETIME NOT NULL,
  updated_at     DATETIME NOT NULL,
  FOREIGN KEY (organization_id) REFERENCES organizations(id)
);
-- Regel (Anwendung): admin => mfa_enabled = 1 erzwingen.

-- Objektbezogene Rollen externer Nutzer (Verwalter, Eigentümer, Beirat)
CREATE TABLE user_property_roles (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  user_id       BIGINT UNSIGNED NOT NULL,
  property_id   BIGINT UNSIGNED NOT NULL,
  role          ENUM('verwalter','eigentuemer','beirat') NOT NULL,
  can_see_photos TINYINT(1) NOT NULL DEFAULT 0,
  can_see_times  TINYINT(1) NOT NULL DEFAULT 1,
  granted_by    BIGINT UNSIGNED NOT NULL,
  granted_at    DATETIME NOT NULL,
  valid_until   DATE NULL,
  revoked_at    DATETIME NULL,
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (property_id) REFERENCES properties(id),
  FOREIGN KEY (granted_by) REFERENCES users(id),
  UNIQUE KEY uq_upr (user_id, property_id, role),
  INDEX idx_upr_prop (property_id, role)
);

-- Zuweisung Mitarbeiter -> Objekt (wenn sees_all_properties = 0)
CREATE TABLE staff_property_assignments (
  user_id     BIGINT UNSIGNED NOT NULL,
  property_id BIGINT UNSIGNED NOT NULL,
  assigned_at DATETIME NOT NULL,
  PRIMARY KEY (user_id, property_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (property_id) REFERENCES properties(id)
);

-- Optionale Bewohner-Kontaktdaten, getrennt von der Meldung
CREATE TABLE reporter_contacts (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  name_enc        VARBINARY(512) NULL,
  email_enc       VARBINARY(512) NULL,
  phone_enc       VARBINARY(512) NULL,
  unit_hint_enc   VARBINARY(512) NULL,      -- Wohnung/Etage, nur wenn nötig
  purpose         VARCHAR(80) NOT NULL DEFAULT 'rueckfrage_zur_meldung',
  consent_text_version VARCHAR(20) NOT NULL,
  created_at      DATETIME NOT NULL,
  delete_after    DATE NOT NULL
);

CREATE TABLE tickets (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id       CHAR(26) NOT NULL UNIQUE,
  property_id     BIGINT UNSIGNED NOT NULL,
  area_id         BIGINT UNSIGNED NULL,
  reporter_contact_id BIGINT UNSIGNED NULL,
  source          ENUM('qr','staff','verwaltung') NOT NULL,
  category        ENUM('schaden','beschwerde','anregung','wunsch','sonstiges') NOT NULL,
  priority        ENUM('niedrig','normal','hoch','dringend') NOT NULL DEFAULT 'normal',
  title           VARCHAR(160) NOT NULL,
  description     TEXT NOT NULL,                -- intern, kann Personenbezug enthalten
  public_summary  VARCHAR(500) NULL,            -- extern sichtbar, von Staff formuliert
  status          ENUM('neu','in_pruefung','rueckfrage','geplant','in_bearbeitung',
                       'erledigt','abgelehnt','geschlossen') NOT NULL DEFAULT 'neu',
  rejection_reason VARCHAR(500) NULL,
  external_visible TINYINT(1) NOT NULL DEFAULT 0,  -- Freigabe an externe Rollen
  status_key_hash CHAR(64) NULL UNIQUE,            -- Statusabfrage durch Bewohner
  client_request_id CHAR(36) NULL,                 -- Schutz vor Doppelmeldung
  created_at      DATETIME NOT NULL,
  updated_at      DATETIME NOT NULL,
  closed_at       DATETIME NULL,
  FOREIGN KEY (property_id) REFERENCES properties(id),
  FOREIGN KEY (area_id) REFERENCES property_areas(id),
  FOREIGN KEY (reporter_contact_id) REFERENCES reporter_contacts(id),
  UNIQUE KEY uq_ticket_prop (property_id, id),
  UNIQUE KEY uq_ticket_client (property_id, client_request_id),
  INDEX idx_ticket_list (property_id, status, created_at),
  INDEX idx_ticket_ext (property_id, external_visible, status)
);

CREATE TABLE ticket_status_history (
  id          BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  ticket_id   BIGINT UNSIGNED NOT NULL,
  property_id BIGINT UNSIGNED NOT NULL,
  from_status VARCHAR(20) NULL,
  to_status   VARCHAR(20) NOT NULL,
  reason      VARCHAR(500) NULL,                    -- Pflicht bei Ablehnung/Wiedereröffnung
  changed_by  BIGINT UNSIGNED NULL,                 -- NULL = System/Bewohner
  changed_at  DATETIME NOT NULL,
  FOREIGN KEY (property_id, ticket_id) REFERENCES tickets(property_id, id),
  INDEX idx_tsh (ticket_id, changed_at)
);

CREATE TABLE tasks (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id     CHAR(26) NOT NULL UNIQUE,
  property_id   BIGINT UNSIGNED NOT NULL,
  ticket_id     BIGINT UNSIGNED NULL,               -- Aufgabe auch ohne Ticket
  title         VARCHAR(160) NOT NULL,
  description   TEXT NULL,
  task_type     ENUM('einmalig','routine') NOT NULL DEFAULT 'einmalig',
  recurrence_rule VARCHAR(120) NULL,                -- Stufe 2
  status        ENUM('offen','geplant','in_bearbeitung','erledigt','abgebrochen') NOT NULL DEFAULT 'offen',
  assigned_to   BIGINT UNSIGNED NULL,
  due_date      DATE NULL,
  external_visible TINYINT(1) NOT NULL DEFAULT 0,
  created_by    BIGINT UNSIGNED NOT NULL,
  created_at    DATETIME NOT NULL,
  updated_at    DATETIME NOT NULL,
  FOREIGN KEY (property_id) REFERENCES properties(id),
  FOREIGN KEY (property_id, ticket_id) REFERENCES tickets(property_id, id),
  FOREIGN KEY (assigned_to) REFERENCES users(id),
  UNIQUE KEY uq_task_prop (property_id, id),
  INDEX idx_task_list (property_id, status, due_date)
);

-- Leistungsprotokoll: tatsächlich ausgeführte Tätigkeit
CREATE TABLE service_logs (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id     CHAR(26) NOT NULL UNIQUE,
  property_id   BIGINT UNSIGNED NOT NULL,
  task_id       BIGINT UNSIGNED NULL,
  performed_on  DATE NOT NULL,                      -- Ausführungsdatum
  activity      VARCHAR(255) NOT NULL,              -- Tätigkeit (extern sichtbar, keine Personendaten!)
  internal_note TEXT NULL,                          -- nie extern
  release_state ENUM('internal','released') NOT NULL DEFAULT 'internal',
  released_by   BIGINT UNSIGNED NULL,
  released_at   DATETIME NULL,
  supersedes_id BIGINT UNSIGNED NULL,               -- Korrekturkette
  correction_reason VARCHAR(500) NULL,
  is_current    TINYINT(1) NOT NULL DEFAULT 1,
  recorded_by   BIGINT UNSIGNED NOT NULL,           -- Erfassender
  recorded_at   DATETIME NOT NULL,                  -- Erfassungszeitpunkt
  client_request_id CHAR(36) NULL,
  FOREIGN KEY (property_id) REFERENCES properties(id),
  FOREIGN KEY (property_id, task_id) REFERENCES tasks(property_id, id),
  FOREIGN KEY (supersedes_id) REFERENCES service_logs(id),
  FOREIGN KEY (recorded_by) REFERENCES users(id),
  UNIQUE KEY uq_log_prop (property_id, id),
  UNIQUE KEY uq_log_client (recorded_by, client_request_id),
  INDEX idx_log_dash (property_id, is_current, release_state, performed_on)
);

-- Zeiteintrag: Zeitaufwand zur Leistung
CREATE TABLE time_entries (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  property_id     BIGINT UNSIGNED NOT NULL,
  service_log_id  BIGINT UNSIGNED NOT NULL,
  worker_id       BIGINT UNSIGNED NOT NULL,         -- personenbezogen: extern nie anzeigen
  duration_min    SMALLINT UNSIGNED NOT NULL,
  billing_status  ENUM('nicht_bewertet','abrechenbar','nicht_abrechenbar','pauschal') NOT NULL DEFAULT 'nicht_bewertet',
  billing_set_by  BIGINT UNSIGNED NULL,
  billing_set_at  DATETIME NULL,
  supersedes_id   BIGINT UNSIGNED NULL,
  correction_reason VARCHAR(500) NULL,
  is_current      TINYINT(1) NOT NULL DEFAULT 1,
  recorded_at     DATETIME NOT NULL,
  CHECK (duration_min BETWEEN 1 AND 1440),
  FOREIGN KEY (property_id, service_log_id) REFERENCES service_logs(property_id, id),
  FOREIGN KEY (worker_id) REFERENCES users(id),
  FOREIGN KEY (supersedes_id) REFERENCES time_entries(id),
  INDEX idx_time_log (service_log_id, is_current),
  INDEX idx_time_prop (property_id, is_current)
);

-- Anhänge (Fotos/Dokumente) an Ticket, Aufgabe oder Leistungsprotokoll
CREATE TABLE attachments (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  public_id     CHAR(26) NOT NULL UNIQUE,
  property_id   BIGINT UNSIGNED NOT NULL,
  ticket_id     BIGINT UNSIGNED NULL,
  task_id       BIGINT UNSIGNED NULL,
  service_log_id BIGINT UNSIGNED NULL,
  storage_key   VARCHAR(255) NOT NULL,              -- Pfad in privater Ablage
  thumb_key     VARCHAR(255) NULL,
  mime_type     VARCHAR(80) NOT NULL,
  size_bytes    INT UNSIGNED NOT NULL,
  sha256        CHAR(64) NOT NULL,
  exif_stripped TINYINT(1) NOT NULL DEFAULT 1,
  release_state ENUM('internal','review','released','blocked') NOT NULL DEFAULT 'internal',
  contains_persons_flag TINYINT(1) NOT NULL DEFAULT 0,
  released_by   BIGINT UNSIGNED NULL,
  released_at   DATETIME NULL,
  uploaded_by   BIGINT UNSIGNED NULL,               -- NULL bei Bewohner-Upload
  uploaded_at   DATETIME NOT NULL,
  delete_after  DATE NULL,
  deleted_at    DATETIME NULL,
  CHECK ((ticket_id IS NOT NULL) + (task_id IS NOT NULL) + (service_log_id IS NOT NULL) >= 1),
  FOREIGN KEY (property_id) REFERENCES properties(id),
  FOREIGN KEY (property_id, ticket_id) REFERENCES tickets(property_id, id),
  FOREIGN KEY (property_id, task_id) REFERENCES tasks(property_id, id),
  FOREIGN KEY (property_id, service_log_id) REFERENCES service_logs(property_id, id),
  INDEX idx_att_prop (property_id, release_state),
  INDEX idx_att_del (delete_after, deleted_at)
);

-- Änderungs- und Sicherheitsprotokoll (nur anhängen, nie ändern)
CREATE TABLE audit_log (
  id            BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  occurred_at   DATETIME NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  action        VARCHAR(60) NOT NULL,               -- z. B. role.grant, release.photo, export.create
  entity_type   VARCHAR(40) NOT NULL,
  entity_id     BIGINT UNSIGNED NULL,
  property_id   BIGINT UNSIGNED NULL,
  details_json  JSON NULL,                          -- ohne Ticketinhalte und Schlüssel
  ip_truncated  VARCHAR(45) NULL,                   -- gekürzte IP
  INDEX idx_audit_time (occurred_at),
  INDEX idx_audit_entity (entity_type, entity_id),
  INDEX idx_audit_prop (property_id, occurred_at)
);
```

### 6.3 Ergänzende Regeln

- **Statusablauf:** `neu → in_pruefung → (rueckfrage ↔ in_pruefung) → geplant → in_bearbeitung → erledigt → geschlossen`. Seitenwege: `abgelehnt` (Begründung Pflicht), Wiedereröffnung `erledigt/geschlossen → in_pruefung` (Grund Pflicht). Erlaubte Übergänge stehen in der Anwendung, jede Änderung erzeugt eine Zeile in `ticket_status_history`.
- **Dashboard-Kennzahlen** nutzen nur `is_current = 1`. „Erfasste Zeit“ und „abrechenbare Zeit“ sind getrennte Summen (`billing_status`). Das MVP rechnet nicht ab.
- **Statusschlüssel:** zufällig, mindestens 128 Bit, nur als Hash gespeichert und einmalig angezeigt. Abfrage zeigt Status und `public_summary`, keine internen Daten.
- **Doppelbuchung:** `client_request_id` (vom Client erzeugt, pro Versuch gleich) mit Unique-Index macht Wiederholungen idempotent. Das ist wichtig für die Offline-Warteschlange.

### 6.4 Wie die Anforderungen im Schema umgesetzt sind

| Anforderung | Umsetzung |
|---|---|
| **Strikte Objekttrennung** | `property_id` überall, zusammengesetzte Fremdschlüssel, zentrale Policy-Schicht. Externe Rolle nur über `user_property_roles`, Staff über Zuweisung oder `sees_all_properties`, Admin global. Tests: je Rolle ein Zugriffsversuch auf fremdes Objekt muss 404 liefern. |
| **Freigaben** | `release_state` bei Leistungen und Fotos, `external_visible` bei Tickets und Aufgaben, `public_summary` statt Rohtext. Freigabe wird im Audit-Log festgehalten. |
| **Kontaktdaten getrennt** | `reporter_contacts`, verschlüsselt, mit `delete_after`. Externe Rollen erhalten diese Tabelle nie. |
| **Löschung** | Job löscht fällige Kontakte und Anhänge (Datei und Datenbankzeile), anonymisiert Tickets nach Frist. Rechtliche Aufbewahrung geht vor. Backups verfallen nach Rotation. |
| **Nachvollziehbare Korrekturen** | `supersedes_id`, `correction_reason`, `is_current`, Urheber und Zeitpunkt. Original bleibt lesbar für Berechtigte. |
| **Mitarbeiterdaten extern geschützt** | Externe Abfragen laufen über Sichten bzw. Query-Klassen, die `worker_id`, `recorded_by` und `internal_note` nie ausgeben. |
| **Admin-Aktionen protokolliert** | Rollenvergabe, Freigaben, Exporte, Löschungen, Objektzuordnung gehen in `audit_log`. |

### 6.5 Berechtigungsmatrix

Legende: ● = ja, ◐ = eingeschränkt, ○ = nein. „Objekt“ = nur zugeordnete/berechtigte Objekte.

| Funktion | Bewohner (QR) | Beirat | Eigentümer | Verwalter | Mitarbeiter | Admin |
|---|---|---|---|---|---|---|
| Meldung erstellen | ● (nur über QR-Objekt) | ○ | ○ | ◐ (optional) | ● | ● |
| Eigene Meldung per Statusschlüssel sehen | ● | ○ | ○ | ○ | ○ | ○ |
| Freigegebene Meldungen (`public_summary`) | ○ | ◐ Objekt | ◐ Objekt | ● Objekt | ● | ● |
| Rohtext und interne Notizen | ○ | ○ | ○ | ○ | ● Objekt | ● |
| Bewohner-Kontaktdaten | ○ | ○ | ○ | ○ | ◐ Objekt, nur zur Rückfrage | ● |
| Ticket bearbeiten, Status ändern | ○ | ○ | ○ | ○ | ● Objekt | ● |
| Aufgaben anlegen/bearbeiten | ○ | ○ | ○ | ○ | ● Objekt | ● |
| Leistung und Zeit erfassen | ○ | ○ | ○ | ○ | ● Objekt | ● |
| Eigene Erfassung korrigieren | ○ | ○ | ○ | ○ | ● (mit Grund) | ● |
| Fremde Erfassung korrigieren | ○ | ○ | ○ | ○ | ○ | ● |
| Leistungen/Zeiten sehen (freigegeben, aggregiert, ohne Namen) | ○ | ◐ | ◐ | ● | ● | ● |
| Mitarbeiternamen bei Zeiten sehen | ○ | ○ | ○ | ○ | ◐ nur eigene | ● |
| Abrechnungsstatus setzen | ○ | ○ | ○ | ○ | ○ | ● |
| Fotos freigegeben sehen | ○ | ◐ (`can_see_photos`) | ◐ (`can_see_photos`) | ● Objekt | ● Objekt | ● |
| Fotos freigeben/sperren | ○ | ○ | ○ | ○ | ◐ Vorschlag | ● |
| Export | ○ | ○ | ○ | ◐ Objekt, freigegebene Daten | ○ | ● |
| Benutzer, Rollen, Objekte verwalten | ○ | ○ | ○ | ○ | ○ | ● |
| Audit-Log einsehen | ○ | ○ | ○ | ○ | ○ | ● |

Alle Prüfungen laufen im Backend bei jedem Zugriff, auch bei Fotoabruf und Export.

---

## 7. Offene Entscheidungen

| # | Entscheidung | Einfluss |
|---|---|---|
| O1 | Konkretes IONOS-Produkt, Cron, Bildbibliothek, Speicherplatz, Backups | Betriebsvariante A oder B |
| O2 | Verantwortlichkeit / AV-Verträge zwischen B&B, Verwaltungen, IONOS | Löschfristen, Verträge, Mandantenmodell |
| O3 | Löschfristen je Datenkategorie | Lösch-Job, Schema-Felder |
| O4 | Push auf iOS Pflicht? Offline-Umfang? | PWA reicht oder Wrapper/Cross-Platform |
| O5 | E-Mail-Versand (IONOS-SMTP oder EU-Anbieter) | Zustellbarkeit, Auftragsverarbeitung |
| O6 | Mitarbeiter: zugewiesene Objekte oder alle? | `sees_all_properties` Standardwert |
| O7 | Freigabeprozess Fotos: je Foto oder je Leistung? | Aufwand der Mitarbeiter, Freigabe-UI |
| O8 | Beirat: dürfen Leistungszeiten gesehen werden? | `can_see_times` Standard |
| O9 | Vorhandene Website: nur Link oder gemeinsames Login/Design? | Domainstruktur, Cookies |
| O10 | Datenschutz-Folgenabschätzung nötig? | Dokumentation vor Go-live |

---

## 8. Prototyp versus produktionsreife Lösung

**Prototyp (lokal oder Testumgebung):** Beispieldaten (klar gekennzeichnet), Schema, Rollen, Meldeformular, Dashboard. Keine echten Personendaten, keine echten Fotos, keine Zusagen zur Rechtskonformität.

**Vor Produktivbetrieb zusätzlich nötig:**

- Betriebsprüfung (O1), AV-Verträge, Datenschutzhinweise, Verzeichnis der Verarbeitungstätigkeiten, ggf. DSFA.
- MFA für Admins, Rate-Limits und Spam-Schutz getestet, Upload-Härtung, EXIF-Entfernung getestet.
- Zugriffstests je Rolle und Objekt (automatisiert), Pentest-light oder externer Review.
- Backup mit **getesteter Wiederherstellung**, Monitoring, Update-Verantwortung benannt.
- Löschjob, Auskunfts-/Löschprozess, Vorfallsprozess.
- Browser-/Gerätetests (iOS Safari installiert und im Tab, Android Chrome, Desktop) und Prüfung der [V]-Punkte gegen Primärdokumentation.

---

## 9. Nächster Schritt

Nach Klärung der Rückfragen (mindestens 1, 2 und 4) und Bestätigung von Stack und Schema folgt auf Anweisung Schritt 3 (Backend/API) und Schritt 4 (Dashboard-Komponente).

**Quellen der Recherche** (Hinweis: überwiegend sekundär, deshalb [V]):
- MagicBell, „PWA iOS Limitations and Safari Support“: https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide
- Apple Developer Forums, „Safari iOS PWA Data Persistence Beyond 7 Days“: https://developer.apple.com/forums/thread/710157
- web.dev, „PWA capabilities“: https://web.dev/learn/pwa/capabilities
- IONOS Hosting-Übersicht: https://www.ionos.ca/hosting/web-hosting-solutions
- IONOS Deploy Now, FAQ und unterstützte Technologien: https://github.com/ionos-deploy-now/documentation und https://ionos.com/help/hosting/deploy-now/deploy-now-supported-technologies-and-scope-of-customer-service
