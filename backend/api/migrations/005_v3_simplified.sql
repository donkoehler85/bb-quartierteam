-- V3: Vereinfachung für Bewohner und Quartiermeister, Konfigurierbarkeit, Abwesenheit, Arbeitszeitkonto, WhatsApp-Eingang.
-- Alle fachlichen Parameter (Kategorien, Leistungskatalog, Grenzen) liegen in Tabellen und sind im Admin-Bereich änderbar.
--
-- Zusätzliche Fehlercodes (SQLSTATE):
--   BB005 Leistung lässt sich nicht abschließen / Aufgabe nicht erledigen: Pflichtfoto bzw. abgeschlossene Leistung fehlt
--   BB006 Zugriff auf fremdes Arbeitszeitkonto

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Öffentliche Kennungen, die die Datenbank selbst erzeugt (Meldungen per QR, Routinen). 26 Zeichen, nur Zeichen aus dem ID-Alphabet.
CREATE FUNCTION gen_public_id(p_prefix text) RETURNS char(26) LANGUAGE sql VOLATILE AS $$
  SELECT (upper(p_prefix) || substr(upper(md5(random()::text || clock_timestamp()::text) || md5(random()::text || pg_backend_pid()::text)), 1, 26 - length(p_prefix)))::char(26)
$$;

-- ---------------------------------------------------------------------------
-- 1. Kategorien (vorher fest im Code): im Admin-Bereich pflegbar
-- ---------------------------------------------------------------------------
CREATE TABLE ticket_categories (
  key               text PRIMARY KEY CHECK (key ~ '^[a-z][a-z_]{1,39}$'),
  label             text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 80),
  hint              text,                                  -- Hilfetext unter der Auswahl
  needs_expert_check boolean NOT NULL DEFAULT false,       -- Reparaturanfrage: Prüfung, ob Fachfirma nötig ist
  public_listed     boolean NOT NULL DEFAULT true,         -- false: nie in der öffentlichen Mängelübersicht (z. B. Beschwerden)
  sort_order        smallint NOT NULL DEFAULT 0,
  is_active         boolean NOT NULL DEFAULT true
);
INSERT INTO ticket_categories (key, label, hint, needs_expert_check, public_listed, sort_order) VALUES
  ('schaden',        'Mangel / Schaden',            'z. B. defekte Beleuchtung, kaputte Tür, Wasserschaden', false, true, 10),
  ('reinigung',      'Reinigung',                   'z. B. Treppenhaus, Müllstandplatz, Außenanlage',         false, true, 20),
  ('reparaturanfrage','Reparaturanfrage',           'Wir prüfen, ob eine Fachfirma benötigt wird',            true,  true, 30),
  ('anregung',       'Anregung',                    NULL,                                                     false, true, 40),
  ('wunsch',         'Wunsch',                      NULL,                                                     false, true, 50),
  ('beschwerde',     'Beschwerde',                  'Wird nicht öffentlich angezeigt',                        false, false, 60),
  ('sonstiges',      'Sonstiges',                   NULL,                                                     false, true, 90);
ALTER TABLE tickets DROP CONSTRAINT tickets_category_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_category_fk FOREIGN KEY (category) REFERENCES ticket_categories (key);

-- ---------------------------------------------------------------------------
-- 2. Vereinfachter Ablauf: offen -> erledigt | nicht_moeglich. Jede Meldung erzeugt automatisch eine Aufgabe.
-- ---------------------------------------------------------------------------
ALTER TABLE tickets DROP CONSTRAINT tickets_status_check;
UPDATE tickets SET status = CASE status
  WHEN 'erledigt' THEN 'erledigt' WHEN 'geschlossen' THEN 'erledigt' WHEN 'abgelehnt' THEN 'nicht_moeglich' ELSE 'offen' END;
ALTER TABLE tickets ADD CONSTRAINT tickets_status_check CHECK (status IN ('offen','erledigt','nicht_moeglich'));
ALTER TABLE tickets ALTER COLUMN status SET DEFAULT 'offen';
ALTER TABLE tickets ADD COLUMN hide_from_public boolean NOT NULL DEFAULT false;   -- Notbremse gegen ungeeignete Texte in der Übersicht

ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
UPDATE tasks SET status = CASE status WHEN 'erledigt' THEN 'erledigt' WHEN 'abgebrochen' THEN 'nicht_moeglich' ELSE 'offen' END;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (status IN ('offen','erledigt','nicht_moeglich'));
ALTER TABLE tasks ADD COLUMN completed_at timestamptz;
ALTER TABLE tasks ADD COLUMN completed_by bigint REFERENCES users(id);
ALTER TABLE tasks ADD COLUMN outcome_comment text;
ALTER TABLE tasks ADD COLUMN created_via text NOT NULL DEFAULT 'staff' CHECK (created_via IN ('staff','qr','routine','whatsapp','admin'));
ALTER TABLE tasks ALTER COLUMN created_by DROP NOT NULL;   -- QR-Meldungen und Routinen haben keinen anlegenden Nutzer
ALTER TABLE tasks ADD CONSTRAINT not_possible_needs_comment
  CHECK (status <> 'nicht_moeglich' OR (outcome_comment IS NOT NULL AND char_length(btrim(outcome_comment)) >= 3));

-- Statuswechsel einer Aufgabe: Erledigt nur mit abgeschlossener Leistung (und damit Pflichtfoto); Ticket wird mitgeführt.
CREATE FUNCTION tasks_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'erledigt' THEN
      IF NOT EXISTS (SELECT 1 FROM service_logs s WHERE s.task_id = NEW.id AND s.property_id = NEW.property_id
                        AND s.is_current AND s.completion_state = 'abgeschlossen') THEN
        RAISE EXCEPTION 'Erledigt braucht eine abgeschlossene Leistung mit Foto' USING ERRCODE = 'BB005';
      END IF;
    END IF;
    IF NEW.status = 'offen' THEN
      NEW.completed_at := NULL; NEW.completed_by := NULL; NEW.outcome_comment := NULL;
    ELSE
      NEW.completed_at := COALESCE(NEW.completed_at, now());
      NEW.completed_by := COALESCE(NEW.completed_by, app_user_id());
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION tasks_sync_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_from text;
BEGIN
  IF NEW.ticket_id IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    SELECT status INTO v_from FROM tickets WHERE id = NEW.ticket_id AND property_id = NEW.property_id;
    IF v_from IS DISTINCT FROM NEW.status THEN
      UPDATE tickets SET status = NEW.status,
             rejection_reason = CASE WHEN NEW.status = 'nicht_moeglich' THEN NEW.outcome_comment END,
             closed_at = CASE WHEN NEW.status = 'offen' THEN NULL ELSE now() END,
             updated_at = now(), row_version = row_version + 1
       WHERE id = NEW.ticket_id AND property_id = NEW.property_id;
      INSERT INTO ticket_status_history (ticket_id, property_id, from_status, to_status, reason, changed_by)
      VALUES (NEW.ticket_id, NEW.property_id, v_from, NEW.status, NEW.outcome_comment, app_user_id());
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_status_guard_t BEFORE UPDATE OF status ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_status_guard();
CREATE TRIGGER tasks_sync_ticket_t AFTER UPDATE OF status ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_sync_ticket();

-- ---------------------------------------------------------------------------
-- 3. Leistungskatalog mit Vorgabezeiten; Leistung mit Pflichtfoto (Entwurf -> abgeschlossen)
-- ---------------------------------------------------------------------------
CREATE TABLE service_catalog_items (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key             text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9_]{2,60}$'),
  label           text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 120),
  default_minutes smallint NOT NULL CHECK (default_minutes BETWEEN 1 AND 720),
  is_routine      boolean NOT NULL DEFAULT false,
  sort_order      smallint NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true
);
INSERT INTO service_catalog_items (key, label, default_minutes, is_routine, sort_order) VALUES
  ('treppenhaus_reinigen','Treppenhaus reinigen',45,true,10),
  ('muellplatz_kontrolle','Müllstandplatz kontrollieren und reinigen',30,true,20),
  ('aussenanlage_begehung','Außenanlage begehen',30,true,30),
  ('laub_entfernen','Laub entfernen',60,false,40),
  ('winterdienst','Winterdienst (räumen / streuen)',45,false,50),
  ('leuchtmittel_tauschen','Leuchtmittel tauschen',20,false,60),
  ('kleinreparatur','Kleinreparatur',45,false,70),
  ('sperrmuell','Sperrmüll entfernen',40,false,80);

ALTER TABLE service_logs ADD COLUMN catalog_item_id bigint REFERENCES service_catalog_items(id);
ALTER TABLE service_logs ADD COLUMN catalog_default_min smallint;           -- Vorgabe zum Zeitpunkt der Erfassung (Abweichung bleibt sichtbar)
ALTER TABLE service_logs ADD COLUMN completion_state text NOT NULL DEFAULT 'abgeschlossen' CHECK (completion_state IN ('entwurf','abgeschlossen'));
ALTER TABLE tasks ADD COLUMN catalog_item_id bigint REFERENCES service_catalog_items(id);   -- Vorschlag beim Erledigen

CREATE FUNCTION service_logs_photo_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.completion_state = 'entwurf' AND NEW.completion_state = 'abgeschlossen' THEN
    IF NOT EXISTS (SELECT 1 FROM attachments a WHERE a.service_log_id = OLD.id AND a.property_id = OLD.property_id
                      AND a.deleted_at IS NULL AND a.processing_state = 'ready') THEN
      RAISE EXCEPTION 'Mindestens ein Foto ist Pflicht' USING ERRCODE = 'BB005';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_logs_photo_guard_t BEFORE UPDATE OF completion_state ON service_logs FOR EACH ROW EXECUTE FUNCTION service_logs_photo_guard();

-- Einmal angelegtes Foto darf bei einer abgeschlossenen Leistung nicht das letzte sein, das gelöscht wird
CREATE FUNCTION attachments_keep_one_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND OLD.service_log_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM service_logs s WHERE s.id = OLD.service_log_id AND s.completion_state = 'abgeschlossen' AND s.is_current)
     AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.service_log_id = OLD.service_log_id AND a.id <> OLD.id AND a.deleted_at IS NULL AND a.processing_state = 'ready')
     AND EXISTS (SELECT 1 FROM service_logs s WHERE s.id = OLD.service_log_id AND s.catalog_item_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Das letzte Foto einer abgeschlossenen Leistung lässt sich nicht löschen' USING ERRCODE = 'BB005';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attachments_keep_one_t BEFORE UPDATE OF deleted_at ON attachments FOR EACH ROW EXECUTE FUNCTION attachments_keep_one_guard();

-- Leistung aus dem Katalog anlegen (zunächst als Entwurf). Dauer: eigene Angabe oder Vorgabezeit.
CREATE FUNCTION create_catalog_service_log(
  p_public_id char(26), p_property bigint, p_task bigint, p_performed_on date, p_catalog bigint,
  p_note text, p_actor bigint, p_duration integer, p_client uuid)
RETURNS TABLE (out_public_id char(26), out_duplicate boolean, out_minutes integer, out_day_total integer)
LANGUAGE plpgsql AS $$
DECLARE c service_catalog_items%ROWTYPE; v_id bigint; v_pub char(26); v_min integer;
BEGIN
  IF p_performed_on > current_date THEN RAISE EXCEPTION 'Ausführungsdatum liegt in der Zukunft' USING ERRCODE = 'BB003'; END IF;
  SELECT * INTO c FROM service_catalog_items WHERE id = p_catalog AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Leistung nicht im Katalog' USING ERRCODE = 'BB004'; END IF;
  v_min := COALESCE(p_duration, c.default_minutes);

  INSERT INTO service_logs (public_id, property_id, task_id, performed_on, activity, internal_note, recorded_by, client_request_id,
                            catalog_item_id, catalog_default_min, completion_state)
  VALUES (p_public_id, p_property, p_task, p_performed_on, c.label, p_note, p_actor, p_client, c.id, c.default_minutes, 'entwurf')
  ON CONFLICT (recorded_by, client_request_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT s.public_id INTO v_pub FROM service_logs s WHERE s.recorded_by = p_actor AND s.client_request_id = p_client;
    out_public_id := v_pub; out_duplicate := true;
  ELSE
    INSERT INTO time_entries (property_id, service_log_id, worker_id, duration_min) VALUES (p_property, v_id, p_actor, v_min);
    out_public_id := p_public_id; out_duplicate := false;
  END IF;
  out_minutes := v_min;
  SELECT COALESCE(sum(te.duration_min), 0)::integer INTO out_day_total
    FROM time_entries te JOIN service_logs s ON s.id = te.service_log_id AND s.property_id = te.property_id
   WHERE te.worker_id = p_actor AND te.is_current AND s.is_current AND s.completion_state = 'abgeschlossen' AND s.performed_on = p_performed_on;
  RETURN NEXT;
END $$;

-- Abschließen: erst jetzt zählt die Leistung (Foto-Pflicht wird vom Trigger erzwungen)
CREATE FUNCTION complete_service_log(p_public_id char(26), p_actor bigint) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE o service_logs%ROWTYPE;
BEGIN
  SELECT * INTO o FROM service_logs WHERE public_id = p_public_id AND recorded_by = p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Leistung nicht gefunden' USING ERRCODE = 'BB004'; END IF;
  IF o.completion_state = 'abgeschlossen' THEN RETURN false; END IF;   -- idempotent
  UPDATE service_logs SET completion_state = 'abgeschlossen', row_version = row_version + 1 WHERE id = o.id;
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Wiederkehrende Routinen (wöchentlich), je Objekt und Quartiermeister
-- ---------------------------------------------------------------------------
CREATE TABLE routine_templates (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id     bigint NOT NULL REFERENCES properties(id),
  catalog_item_id bigint NOT NULL REFERENCES service_catalog_items(id),
  weekday         smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- 1 = Montag
  assigned_to     bigint REFERENCES users(id),
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tasks ADD COLUMN routine_template_id bigint REFERENCES routine_templates(id);
CREATE UNIQUE INDEX tasks_routine_once ON tasks (routine_template_id, due_date) WHERE routine_template_id IS NOT NULL;

-- Wird wöchentlich (z. B. Sonntagabend) vom Job aufgerufen; mehrfaches Ausführen ist unschädlich.
CREATE FUNCTION generate_routine_tasks(p_week_start date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF extract(isodow FROM p_week_start) <> 1 THEN RAISE EXCEPTION 'Wochenstart muss ein Montag sein'; END IF;
  WITH ins AS (
    INSERT INTO tasks (public_id, property_id, title, task_type, assigned_to, due_date, created_via, routine_template_id, catalog_item_id)
    SELECT gen_public_id('TSK'), r.property_id, c.label, 'routine', r.assigned_to, p_week_start + (r.weekday - 1), 'routine', r.id, c.id
      FROM routine_templates r JOIN service_catalog_items c ON c.id = r.catalog_item_id
      JOIN properties p ON p.id = r.property_id
     WHERE r.is_active AND c.is_active AND p.is_active
    ON CONFLICT DO NOTHING RETURNING 1)
  SELECT count(*) INTO n FROM ins;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Öffentliche, anonyme Mängelübersicht und Kategorien (nur über den QR-Token des Hauses)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public_categories() RETURNS TABLE (key text, label text, hint text, needs_expert_check boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.key, c.label, c.hint, c.needs_expert_check FROM ticket_categories c WHERE c.is_active ORDER BY c.sort_order, c.label
$$;

-- scope 'open' = nur offene Mängel; 'history' = alle der letzten 12 Monate. Ohne Rohtext, Kontakt, Uhrzeit, Bearbeiter.
CREATE FUNCTION public_issue_list(p_token_hash text, p_scope text, p_limit integer DEFAULT 100)
RETURNS TABLE (category_key text, category_label text, area_label text, status text, public_summary text, reported_on date, closed_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.category, c.label, a.label, t.status, t.public_summary, t.created_at::date, t.closed_at::date
    FROM property_qr_codes q
    JOIN properties p ON p.id = q.property_id AND p.is_active
    JOIN tickets t ON t.property_id = p.id
    JOIN ticket_categories c ON c.key = t.category AND c.public_listed
    LEFT JOIN property_areas a ON a.id = t.area_id
   WHERE q.token_hash = p_token_hash AND q.is_active AND q.revoked_at IS NULL
     AND NOT t.hide_from_public
     AND ((p_scope = 'open' AND t.status = 'offen')
          OR (p_scope = 'history' AND t.created_at >= now() - interval '12 months'))
   ORDER BY (t.status = 'offen') DESC, t.created_at DESC
   LIMIT LEAST(GREATEST(p_limit, 1), 200)
$$;

-- Meldung per QR: Objekt kommt ausschließlich aus dem Token. Neu: Aufgabe wird automatisch angelegt, Kategorie wird geprüft.
CREATE OR REPLACE FUNCTION public_create_ticket(
  p_token_hash text, p_category text, p_title text, p_description text, p_area_label text,
  p_client_request_id uuid, p_status_key_hash text, p_public_id char(26),
  p_name_enc bytea, p_email_enc bytea, p_phone_enc bytea, p_unit_enc bytea, p_consent_version text)
RETURNS TABLE (out_ticket_public_id char(26), out_duplicate boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prop bigint; v_org bigint; v_area bigint; v_contact bigint; v_id bigint; v_pub char(26); v_days integer; v_label text; v_exp boolean;
BEGIN
  SELECT p.id, p.organization_id INTO v_prop, v_org
    FROM property_qr_codes q JOIN properties p ON p.id = q.property_id
   WHERE q.token_hash = p_token_hash AND q.is_active AND q.revoked_at IS NULL AND p.is_active;
  IF v_prop IS NULL THEN RAISE EXCEPTION 'invalid_qr' USING ERRCODE = 'P0002'; END IF;

  SELECT c.label, c.needs_expert_check INTO v_label, v_exp FROM ticket_categories c WHERE c.key = p_category AND c.is_active;
  IF v_label IS NULL THEN RAISE EXCEPTION 'invalid_category' USING ERRCODE = 'P0003'; END IF;

  SELECT t.public_id INTO v_pub FROM tickets t WHERE t.property_id = v_prop AND t.client_request_id = p_client_request_id;
  IF v_pub IS NOT NULL THEN out_ticket_public_id := v_pub; out_duplicate := true; RETURN NEXT; RETURN; END IF;

  IF p_area_label IS NOT NULL THEN
    SELECT a.id INTO v_area FROM property_areas a WHERE a.property_id = v_prop AND a.label = p_area_label;
  END IF;

  IF p_name_enc IS NOT NULL OR p_email_enc IS NOT NULL OR p_phone_enc IS NOT NULL OR p_unit_enc IS NOT NULL THEN
    SELECT o.retention_contacts_days INTO v_days FROM organizations o WHERE o.id = v_org;
    INSERT INTO reporter_contacts (organization_id, name_enc, email_enc, phone_enc, unit_hint_enc, consent_text_version, delete_after)
    VALUES (v_org, p_name_enc, p_email_enc, p_phone_enc, p_unit_enc, p_consent_version, current_date + v_days)
    RETURNING id INTO v_contact;
  END IF;

  INSERT INTO tickets (public_id, organization_id, property_id, area_id, reporter_contact_id, source, category,
                       title, description, status_key_hash, client_request_id)
  VALUES (p_public_id, v_org, v_prop, v_area, v_contact, 'qr', p_category,
          p_title, p_description, p_status_key_hash, p_client_request_id)
  ON CONFLICT (property_id, client_request_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    IF v_contact IS NOT NULL THEN DELETE FROM reporter_contacts WHERE id = v_contact; END IF;
    SELECT t.public_id INTO v_pub FROM tickets t WHERE t.property_id = v_prop AND t.client_request_id = p_client_request_id;
    out_ticket_public_id := v_pub; out_duplicate := true; RETURN NEXT; RETURN;
  END IF;

  INSERT INTO ticket_status_history (ticket_id, property_id, from_status, to_status, changed_by)
  VALUES (v_id, v_prop, NULL, 'offen', NULL);

  -- Jede Meldung wird sofort eine Aufgabe in der Aufgabenansicht (Reparaturanfrage mit Hinweis auf die Fachfirma-Prüfung)
  INSERT INTO tasks (public_id, property_id, ticket_id, title, description, created_via)
  VALUES (gen_public_id('TSK'), v_prop, v_id, left(CASE WHEN v_exp THEN 'Prüfen, ob Fachfirma nötig: ' ELSE '' END || v_label || ': ' || p_title, 160),
          p_description, 'qr');

  out_ticket_public_id := p_public_id; out_duplicate := false; RETURN NEXT;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Abwesenheit (Urlaub / Krank). Bei Krankheit wird bewusst kein Text gespeichert (Gesundheitsdaten).
-- ---------------------------------------------------------------------------
CREATE TABLE absences (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id  char(26) NOT NULL UNIQUE,
  user_id    bigint NOT NULL REFERENCES users(id),
  kind       text NOT NULL CHECK (kind IN ('urlaub','krank')),
  from_date  date NOT NULL,
  to_date    date NOT NULL,
  note       text CHECK (note IS NULL OR char_length(note) <= 200),
  status     text NOT NULL DEFAULT 'eingetragen' CHECK (status IN ('eingetragen','storniert')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT absence_dates CHECK (to_date >= from_date AND to_date - from_date <= 60),
  CONSTRAINT absence_sick_no_note CHECK (kind <> 'krank' OR note IS NULL),
  CONSTRAINT absence_no_overlap EXCLUDE USING gist (user_id WITH =, daterange(from_date, to_date, '[]') WITH &&) WHERE (status = 'eingetragen')
);
CREATE INDEX absences_range_idx ON absences (from_date, to_date) WHERE status = 'eingetragen';

-- Für die Einsatzleitung: Aufgaben, die in einer Abwesenheit fällig sind, samt Person. Gilt nur für Admin.
CREATE FUNCTION tasks_needing_cover(p_from date, p_to date)
RETURNS TABLE (task_public_id char(26), title text, due_date date, property_id bigint, absent_user_id bigint, absence_kind text)
LANGUAGE sql STABLE AS $$
  SELECT k.public_id, k.title, k.due_date, k.property_id, a.user_id, a.kind
    FROM tasks k JOIN absences a ON a.user_id = k.assigned_to AND a.status = 'eingetragen'
                                AND k.due_date BETWEEN a.from_date AND a.to_date
   WHERE k.status = 'offen' AND k.due_date BETWEEN p_from AND p_to AND app_role() = 'admin'
   ORDER BY k.due_date, k.id
$$;

-- ---------------------------------------------------------------------------
-- 7. Sollarbeitszeit, Arbeitszeitkonto (Auswertung), Einstellungen
-- ---------------------------------------------------------------------------
CREATE TABLE employment_terms (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id           bigint NOT NULL REFERENCES users(id),
  valid_from        date NOT NULL,
  monthly_target_min integer NOT NULL CHECK (monthly_target_min BETWEEN 0 AND 13200),   -- bis 220 Stunden
  created_by        bigint REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, valid_from)
);

-- Manuelle Buchungen der Administration (Auszahlung, Freizeitausgleich, Korrektur), immer mit Begründung
CREATE TABLE time_account_adjustments (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  month      date NOT NULL CHECK (month = date_trunc('month', month)::date),
  minutes    integer NOT NULL CHECK (minutes <> 0),
  reason     text NOT NULL CHECK (char_length(btrim(reason)) >= 5),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_settings (
  key        text PRIMARY KEY CHECK (key ~ '^[a-z_]{3,60}$'),
  value      jsonb NOT NULL,
  note       text,
  updated_by bigint REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_settings (key, value, note) VALUES
  ('account_cap_plus_min',   '600',  'Höchstes Guthaben im Arbeitszeitkonto (Minuten): +10 Stunden'),
  ('account_cap_minus_min',  '600',  'Höchste Schuld im Arbeitszeitkonto (Minuten): -10 Stunden'),
  ('account_warn_ratio',     '0.8',  'Gelb ab diesem Anteil der Grenze'),
  ('account_balance_months', '12',   'Ausgleichszeitraum in Monaten'),
  ('account_deadline_warn_days', '60', 'Frist-Hinweis, wenn weniger Tage verbleiben'),
  ('absence_credits_target', 'true', 'Urlaub und Krankheit gelten als geleistete Sollzeit (Mo-Fr, ohne Feiertage)'),
  ('staff_backdate_days',    '31',   'Rückdatieren von Leistungen durch Mitarbeiter (Tage)'),
  ('staff_correction_days',  '14',   'Korrekturfrist für Mitarbeiter (Tage)');

-- Rohdaten je Monat für das Arbeitszeitkonto. Die Regeln (Saldo, Ampel, Frist) stehen getestet in src/timeAccount.ts.
CREATE FUNCTION time_account_months(p_user bigint, p_from date, p_to date)
RETURNS TABLE (month date, worked_min integer, absence_weekdays integer, weekdays_in_month integer, target_min integer, adjustment_min integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (app_role() = 'admin' OR (app_role() = 'staff' AND app_user_id() = p_user)) THEN
    RAISE EXCEPTION 'Kein Zugriff auf dieses Arbeitszeitkonto' USING ERRCODE = 'BB006';
  END IF;
  RETURN QUERY
  SELECT m.d::date,
         COALESCE((SELECT sum(te.duration_min) FROM time_entries te JOIN service_logs s ON s.id = te.service_log_id AND s.property_id = te.property_id
                    WHERE te.worker_id = p_user AND te.is_current AND s.is_current AND s.completion_state = 'abgeschlossen'
                      AND s.performed_on >= m.d AND s.performed_on < m.d + interval '1 month'), 0)::integer,
         (SELECT count(*) FROM absences a, generate_series(GREATEST(a.from_date, m.d::date), LEAST(a.to_date, (m.d + interval '1 month - 1 day')::date), interval '1 day') g
           WHERE a.user_id = p_user AND a.status = 'eingetragen' AND extract(isodow FROM g) < 6)::integer,
         (SELECT count(*) FROM generate_series(m.d::date, (m.d + interval '1 month - 1 day')::date, interval '1 day') g WHERE extract(isodow FROM g) < 6)::integer,
         COALESCE((SELECT e.monthly_target_min FROM employment_terms e WHERE e.user_id = p_user AND e.valid_from <= (m.d + interval '1 month - 1 day')::date
                    ORDER BY e.valid_from DESC LIMIT 1), 0),
         COALESCE((SELECT sum(x.minutes) FROM time_account_adjustments x WHERE x.user_id = p_user AND x.month = m.d::date), 0)::integer
    FROM generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month') AS m(d)
   ORDER BY m.d;
END $$;

-- ---------------------------------------------------------------------------
-- 8. WhatsApp-Eingang: Quartiermeister melden "erledigt" (mit Foto). Nur Zuordnung und Eingangsprotokoll, Fachlogik in der API.
-- ---------------------------------------------------------------------------
CREATE TABLE whatsapp_links (
  user_id     bigint PRIMARY KEY REFERENCES users(id),
  phone_hash  text NOT NULL UNIQUE CHECK (char_length(phone_hash) = 64),   -- HMAC der E.164-Nummer, zum Zuordnen
  phone_enc   bytea NOT NULL,                                             -- Nummer verschlüsselt (für Antworten)
  opted_in_at timestamptz NOT NULL,
  verified_at timestamptz,
  revoked_at  timestamptz
);
CREATE TABLE whatsapp_inbound (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_message_id text NOT NULL UNIQUE,                               -- Idempotenz: Meta liefert Nachrichten mehrfach
  user_id             bigint REFERENCES users(id),
  received_at         timestamptz NOT NULL DEFAULT now(),
  message_type        text NOT NULL CHECK (message_type IN ('text','image','other')),
  body_text           text CHECK (body_text IS NULL OR char_length(body_text) <= 1000),
  media_ref           text,
  state               text NOT NULL DEFAULT 'neu' CHECK (state IN ('neu','zugeordnet','unklar','abgelehnt','fehler')),
  task_id             bigint REFERENCES tasks(id),
  service_log_id      bigint REFERENCES service_logs(id),
  note                text,
  delete_after        date NOT NULL DEFAULT (current_date + 30)
);
CREATE INDEX whatsapp_inbound_state_idx ON whatsapp_inbound (state, received_at);

CREATE FUNCTION whatsapp_register_inbound(p_msg_id text, p_phone_hash text, p_type text, p_body text, p_media_ref text)
RETURNS TABLE (out_inbound_id bigint, out_user_id bigint, out_duplicate boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user bigint; v_id bigint;
BEGIN
  SELECT w.user_id INTO v_user FROM whatsapp_links w JOIN users u ON u.id = w.user_id
   WHERE w.phone_hash = p_phone_hash AND w.verified_at IS NOT NULL AND w.revoked_at IS NULL AND u.is_active AND u.system_role = 'staff';
  INSERT INTO whatsapp_inbound (provider_message_id, user_id, message_type, body_text, media_ref, state, note)
  VALUES (p_msg_id, v_user, p_type, p_body, p_media_ref, CASE WHEN v_user IS NULL THEN 'abgelehnt' ELSE 'neu' END,
          CASE WHEN v_user IS NULL THEN 'Unbekannte oder nicht freigeschaltete Nummer' END)
  ON CONFLICT (provider_message_id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT i.id, i.user_id INTO v_id, v_user FROM whatsapp_inbound i WHERE i.provider_message_id = p_msg_id;
    out_inbound_id := v_id; out_user_id := v_user; out_duplicate := true;
  ELSE
    out_inbound_id := v_id; out_user_id := v_user; out_duplicate := false;
  END IF;
  RETURN NEXT;
END $$;

-- ---------------------------------------------------------------------------
-- 9. Zugriffsschutz (Row-Level Security) und Rechte für die App-Rolle
-- ---------------------------------------------------------------------------
ALTER TABLE ticket_categories       ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_catalog_items   ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine_templates       ENABLE ROW LEVEL SECURITY;
ALTER TABLE absences                ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_terms        ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_account_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_settings            ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_links          ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_inbound        ENABLE ROW LEVEL SECURITY;

CREATE POLICY cat_read  ON ticket_categories FOR SELECT USING (true);
CREATE POLICY cat_write ON ticket_categories FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');
CREATE POLICY catalog_read  ON service_catalog_items FOR SELECT USING (app_is_internal());
CREATE POLICY catalog_write ON service_catalog_items FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');
CREATE POLICY routine_read  ON routine_templates FOR SELECT USING (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));
CREATE POLICY routine_write ON routine_templates FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');
CREATE POLICY settings_read  ON app_settings FOR SELECT USING (app_is_internal());
CREATE POLICY settings_write ON app_settings FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');

-- Abwesenheit: Admin sieht alle, Mitarbeiter nur eigene und trägt nur für sich ein
CREATE POLICY absences_read   ON absences FOR SELECT USING (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));
CREATE POLICY absences_insert ON absences FOR INSERT WITH CHECK (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));
CREATE POLICY absences_update ON absences FOR UPDATE USING (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()))
                                                    WITH CHECK (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));

-- Sollzeit und Konto: nur Admin schreibt; Mitarbeiter lesen nur ihre eigenen Zeilen
CREATE POLICY terms_read  ON employment_terms FOR SELECT USING (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));
CREATE POLICY terms_write ON employment_terms FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');
CREATE POLICY adj_read  ON time_account_adjustments FOR SELECT USING (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));
CREATE POLICY adj_write ON time_account_adjustments FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');

CREATE POLICY wl_read  ON whatsapp_links FOR SELECT USING (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));
CREATE POLICY wl_write ON whatsapp_links FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');
CREATE POLICY wi_read  ON whatsapp_inbound FOR SELECT USING (app_role() = 'admin' OR (app_role() = 'staff' AND user_id = app_user_id()));
CREATE POLICY wi_write ON whatsapp_inbound FOR ALL USING (app_role() = 'admin') WITH CHECK (app_role() = 'admin');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bb_app;
    REVOKE UPDATE, DELETE ON audit_log, ticket_status_history FROM bb_app;
    GRANT EXECUTE ON FUNCTION public_categories(), public_issue_list(text,text,integer), gen_public_id(text) TO bb_app;
    GRANT EXECUTE ON FUNCTION create_catalog_service_log(char,bigint,bigint,date,bigint,text,bigint,integer,uuid) TO bb_app;
    GRANT EXECUTE ON FUNCTION complete_service_log(char,bigint) TO bb_app;
    GRANT EXECUTE ON FUNCTION generate_routine_tasks(date), tasks_needing_cover(date,date), time_account_months(bigint,date,date) TO bb_app;
    GRANT EXECUTE ON FUNCTION whatsapp_register_inbound(text,text,text,text,text) TO bb_app;
  END IF;
END $$;
