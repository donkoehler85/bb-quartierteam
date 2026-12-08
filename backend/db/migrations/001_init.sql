-- B&B QuartierTeam – Schema V2 (PostgreSQL 15+). Prototyp-Stand.
-- Ausführung als Owner-Rolle (z. B. bb_owner). Die API verbindet sich als bb_app (NOSUPERUSER, NOBYPASSRLS).
--
-- Abweichung von V2-Dokument C.3: RLS wird mit ENABLE, nicht FORCE, aktiviert. Die Owner-Rolle ist damit von RLS
-- ausgenommen, und die SECURITY-DEFINER-Funktionen für öffentliche Meldungen (Owner bb_owner) können
-- Tickets anlegen. bb_app ist NICHT Owner und unterliegt der RLS immer.

CREATE TABLE organizations (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id     char(26) NOT NULL UNIQUE,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('hausverwaltung','weg','eigentuemer','sonstige')),
  is_active     boolean NOT NULL DEFAULT true,
  avv_status    text NOT NULL DEFAULT 'offen' CHECK (avv_status IN ('offen','abgeschlossen','beendet')),
  avv_signed_at date,
  retention_contacts_days integer NOT NULL DEFAULT 180  CHECK (retention_contacts_days > 0),
  retention_tickets_days  integer NOT NULL DEFAULT 1095 CHECK (retention_tickets_days > 0),
  retention_photos_days   integer NOT NULL DEFAULT 365  CHECK (retention_photos_days > 0),
  retention_logs_days     integer NOT NULL DEFAULT 1095 CHECK (retention_logs_days > 0),
  offboarded_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE properties (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       char(26) NOT NULL UNIQUE,
  organization_id bigint NOT NULL REFERENCES organizations(id),
  name            text NOT NULL,
  street          text NOT NULL,
  postal_code     text NOT NULL,
  city            text NOT NULL,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX properties_org_idx ON properties (organization_id, is_active);

CREATE TABLE property_areas (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id bigint NOT NULL REFERENCES properties(id),
  label       text NOT NULL,
  sort_order  smallint NOT NULL DEFAULT 0,
  UNIQUE (property_id, label)
);

CREATE TABLE property_qr_codes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id bigint NOT NULL REFERENCES properties(id),
  token_hash  text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64), -- SHA-256 hex des Tokens im QR
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

CREATE TABLE users (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id      char(26) NOT NULL UNIQUE,
  email          text NOT NULL,
  display_name   text NOT NULL,
  password_hash  text NOT NULL,
  system_role    text NOT NULL CHECK (system_role IN ('admin','staff','external')),
  sees_all_properties boolean NOT NULL DEFAULT false,
  organization_id bigint REFERENCES organizations(id),
  mfa_secret_enc bytea,
  mfa_enabled    boolean NOT NULL DEFAULT false,
  is_active      boolean NOT NULL DEFAULT true,
  failed_logins  smallint NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  last_login_at  timestamptz,
  row_version    integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_requires_mfa CHECK (system_role <> 'admin' OR mfa_enabled),
  CONSTRAINT mfa_needs_secret   CHECK (NOT mfa_enabled OR mfa_secret_enc IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE user_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  mfa_passed   boolean NOT NULL DEFAULT false,
  ip_truncated text,
  user_agent_class text
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id, expires_at);

CREATE TABLE user_property_roles (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users(id),
  property_id    bigint NOT NULL REFERENCES properties(id),
  role           text NOT NULL CHECK (role IN ('verwalter','eigentuemer','beirat')),
  can_see_photos boolean NOT NULL DEFAULT false,
  can_see_times  boolean NOT NULL DEFAULT true,
  granted_by     bigint NOT NULL REFERENCES users(id),
  granted_at     timestamptz NOT NULL DEFAULT now(),
  valid_until    date,
  revoked_at     timestamptz,
  UNIQUE (user_id, property_id, role)
);
CREATE INDEX upr_prop_idx ON user_property_roles (property_id, role);

CREATE TABLE staff_property_assignments (
  user_id     bigint NOT NULL REFERENCES users(id),
  property_id bigint NOT NULL REFERENCES properties(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, property_id)
);

CREATE TABLE reporter_contacts (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations(id),
  name_enc        bytea,
  email_enc       bytea,
  phone_enc       bytea,
  unit_hint_enc   bytea,
  key_id          smallint NOT NULL DEFAULT 1,
  purpose         text NOT NULL DEFAULT 'rueckfrage_zur_meldung',
  consent_text_version text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  delete_after    date NOT NULL
);

CREATE TABLE tickets (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       char(26) NOT NULL UNIQUE,
  organization_id bigint NOT NULL REFERENCES organizations(id),
  property_id     bigint NOT NULL REFERENCES properties(id),
  area_id         bigint REFERENCES property_areas(id),
  reporter_contact_id bigint REFERENCES reporter_contacts(id),
  source          text NOT NULL CHECK (source IN ('qr','staff','verwaltung')),
  category        text NOT NULL CHECK (category IN ('schaden','beschwerde','anregung','wunsch','sonstiges')),
  priority        text NOT NULL DEFAULT 'normal' CHECK (priority IN ('niedrig','normal','hoch','dringend')),
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  description     text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 4000),
  public_summary  text CHECK (public_summary IS NULL OR char_length(public_summary) <= 500),
  status          text NOT NULL DEFAULT 'neu' CHECK (status IN
                    ('neu','in_pruefung','rueckfrage','geplant','in_bearbeitung','erledigt','abgelehnt','geschlossen')),
  rejection_reason text,
  external_visible boolean NOT NULL DEFAULT false,
  status_key_hash text UNIQUE,
  client_request_id uuid,
  row_version     integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  UNIQUE (property_id, id),
  UNIQUE (property_id, client_request_id),
  -- Externe Freigabe nur mit formulierter Zusammenfassung, nie der Rohtext
  CONSTRAINT release_needs_summary CHECK (NOT external_visible OR (public_summary IS NOT NULL AND char_length(btrim(public_summary)) > 0))
);
CREATE INDEX tickets_list_idx ON tickets (property_id, status, created_at DESC, id DESC);
CREATE INDEX tickets_page_idx ON tickets (created_at DESC, id DESC);
CREATE INDEX tickets_ext_idx  ON tickets (property_id, external_visible, status);

CREATE TABLE ticket_status_history (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id   bigint NOT NULL,
  property_id bigint NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  reason      text,
  changed_by  bigint REFERENCES users(id),
  changed_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, ticket_id) REFERENCES tickets (property_id, id)
);
CREATE INDEX tsh_ticket_idx ON ticket_status_history (ticket_id, changed_at);

CREATE TABLE tasks (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id     char(26) NOT NULL UNIQUE,
  property_id   bigint NOT NULL REFERENCES properties(id),
  ticket_id     bigint,
  title         text NOT NULL,
  description   text,
  task_type     text NOT NULL DEFAULT 'einmalig' CHECK (task_type IN ('einmalig','routine')),
  recurrence_rule text,
  status        text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen','geplant','in_bearbeitung','erledigt','abgebrochen')),
  assigned_to   bigint REFERENCES users(id),
  due_date      date,
  external_visible boolean NOT NULL DEFAULT false,
  created_by    bigint NOT NULL REFERENCES users(id),
  row_version   integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, id),
  FOREIGN KEY (property_id, ticket_id) REFERENCES tickets (property_id, id)
);
CREATE INDEX tasks_list_idx ON tasks (property_id, status, due_date);

CREATE TABLE service_logs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id     char(26) NOT NULL UNIQUE,
  property_id   bigint NOT NULL REFERENCES properties(id),
  task_id       bigint,
  performed_on  date NOT NULL,
  activity      text NOT NULL CHECK (char_length(activity) <= 255),
  internal_note text,
  release_state text NOT NULL DEFAULT 'internal' CHECK (release_state IN ('internal','released')),
  released_by   bigint REFERENCES users(id),
  released_at   timestamptz,
  supersedes_id bigint REFERENCES service_logs(id),
  correction_reason text,
  is_current    boolean NOT NULL DEFAULT true,
  recorded_by   bigint NOT NULL REFERENCES users(id),
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid,
  row_version   integer NOT NULL DEFAULT 1,
  UNIQUE (property_id, id),
  UNIQUE (recorded_by, client_request_id),
  FOREIGN KEY (property_id, task_id) REFERENCES tasks (property_id, id),
  CONSTRAINT correction_needs_reason CHECK (supersedes_id IS NULL OR correction_reason IS NOT NULL)
);
CREATE INDEX service_logs_dash_idx ON service_logs (property_id, is_current, release_state, performed_on DESC);

CREATE TABLE time_entries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id     bigint NOT NULL REFERENCES properties(id),
  service_log_id  bigint NOT NULL,
  worker_id       bigint NOT NULL REFERENCES users(id),
  duration_min    smallint NOT NULL CHECK (duration_min BETWEEN 1 AND 1440),
  billing_status  text NOT NULL DEFAULT 'nicht_bewertet' CHECK (billing_status IN ('nicht_bewertet','abrechenbar','nicht_abrechenbar','pauschal')),
  billing_set_by  bigint REFERENCES users(id),
  billing_set_at  timestamptz,
  supersedes_id   bigint REFERENCES time_entries(id),
  correction_reason text,
  is_current      boolean NOT NULL DEFAULT true,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, service_log_id) REFERENCES service_logs (property_id, id),
  CONSTRAINT te_correction_needs_reason CHECK (supersedes_id IS NULL OR correction_reason IS NOT NULL)
);
CREATE INDEX time_entries_log_idx ON time_entries (service_log_id, is_current);
CREATE INDEX time_entries_prop_idx ON time_entries (property_id, is_current);

CREATE TABLE attachments (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id     char(26) NOT NULL UNIQUE,
  property_id   bigint NOT NULL REFERENCES properties(id),
  ticket_id     bigint,
  task_id       bigint,
  service_log_id bigint,
  storage_key   text NOT NULL,
  thumb_key     text,
  mime_type     text NOT NULL,
  size_bytes    integer NOT NULL,
  sha256        char(64) NOT NULL,
  exif_stripped boolean NOT NULL DEFAULT true,
  processing_state text NOT NULL DEFAULT 'processing' CHECK (processing_state IN ('processing','ready','failed')),
  width_px      integer,
  height_px     integer,
  release_state text NOT NULL DEFAULT 'internal' CHECK (release_state IN ('internal','review','released','blocked')),
  contains_persons_flag boolean NOT NULL DEFAULT false,
  released_by   bigint REFERENCES users(id),
  released_at   timestamptz,
  uploaded_by   bigint REFERENCES users(id),
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  delete_after  date,
  deleted_at    timestamptz,
  CONSTRAINT att_has_parent CHECK (ticket_id IS NOT NULL OR task_id IS NOT NULL OR service_log_id IS NOT NULL),
  FOREIGN KEY (property_id, ticket_id) REFERENCES tickets (property_id, id),
  FOREIGN KEY (property_id, task_id) REFERENCES tasks (property_id, id),
  FOREIGN KEY (property_id, service_log_id) REFERENCES service_logs (property_id, id)
);
CREATE INDEX attachments_prop_idx ON attachments (property_id, release_state);
CREATE INDEX attachments_del_idx ON attachments (delete_after) WHERE deleted_at IS NULL;

CREATE TABLE idempotency_keys (
  user_scope    text NOT NULL,
  key           uuid NOT NULL,
  request_hash  bytea NOT NULL,
  response_code smallint,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_scope, key)
);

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
  template     text NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts     smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_due_idx ON notification_outbox (status, next_attempt_at);

CREATE TABLE data_subject_requests (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations(id),
  kind            text NOT NULL CHECK (kind IN ('auskunft','berichtigung','loeschung')),
  received_at     timestamptz NOT NULL DEFAULT now(),
  forwarded_to_controller_at timestamptz,
  completed_at    timestamptz,
  note            text
);

CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_user_id bigint,
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     bigint,
  property_id   bigint,
  organization_id bigint,
  details       jsonb,
  ip_truncated  text
);
CREATE INDEX audit_time_idx ON audit_log (occurred_at);
CREATE INDEX audit_entity_idx ON audit_log (entity_type, entity_id);
CREATE INDEX audit_prop_idx ON audit_log (property_id, occurred_at);

-- ---------------------------------------------------------------------------
-- Kontext-Funktionen. Die API setzt pro Transaktion app.user_id und app.role
-- (set_config(..., true)), und zwar aus der Datenbank, nie aus Client-Eingaben.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.role', true) $$;
CREATE FUNCTION app_user_id() RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::bigint $$;
CREATE FUNCTION app_is_internal() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(app_role() IN ('admin','staff'), false) $$;

CREATE FUNCTION app_accessible_properties() RETURNS SETOF bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id FROM properties p WHERE app_role() = 'admin'
  UNION
  SELECT p.id FROM properties p
   WHERE app_role() = 'staff'
     AND EXISTS (SELECT 1 FROM users u WHERE u.id = app_user_id() AND u.is_active AND u.sees_all_properties)
  UNION
  SELECT spa.property_id FROM staff_property_assignments spa
   WHERE app_role() = 'staff' AND spa.user_id = app_user_id()
  UNION
  SELECT upr.property_id FROM user_property_roles upr
   WHERE app_role() = 'external' AND upr.user_id = app_user_id()
     AND upr.revoked_at IS NULL AND (upr.valid_until IS NULL OR upr.valid_until >= current_date)
$$;

CREATE FUNCTION app_can_see_photos(p_property bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_is_internal() OR EXISTS (
    SELECT 1 FROM user_property_roles upr
     WHERE upr.user_id = app_user_id() AND upr.property_id = p_property AND upr.can_see_photos
       AND upr.revoked_at IS NULL AND (upr.valid_until IS NULL OR upr.valid_until >= current_date))
$$;

CREATE FUNCTION app_can_see_times(p_property bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_is_internal() OR EXISTS (
    SELECT 1 FROM user_property_roles upr
     WHERE upr.user_id = app_user_id() AND upr.property_id = p_property AND upr.can_see_times
       AND upr.revoked_at IS NULL AND (upr.valid_until IS NULL OR upr.valid_until >= current_date))
$$;

-- ---------------------------------------------------------------------------
-- Row-Level Security: lesend für berechtigte Rollen (extern nur freigegeben),
-- schreibend nur intern und nur auf zugeordneten Objekten.
-- ---------------------------------------------------------------------------
ALTER TABLE tickets                ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_status_history  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_logs           ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_entries           ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachments            ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporter_contacts      ENABLE ROW LEVEL SECURITY;

CREATE POLICY tickets_read ON tickets FOR SELECT
  USING (property_id IN (SELECT app_accessible_properties()) AND (app_is_internal() OR external_visible));
CREATE POLICY tickets_write ON tickets FOR ALL
  USING (app_is_internal() AND property_id IN (SELECT app_accessible_properties()))
  WITH CHECK (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));

-- Historie ist sichtbar, wenn das Ticket sichtbar ist (die Unterabfrage unterliegt selbst der RLS)
CREATE POLICY tsh_read ON ticket_status_history FOR SELECT
  USING (EXISTS (SELECT 1 FROM tickets t WHERE t.id = ticket_id));
CREATE POLICY tsh_insert ON ticket_status_history FOR INSERT
  WITH CHECK (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));

CREATE POLICY tasks_read ON tasks FOR SELECT
  USING (property_id IN (SELECT app_accessible_properties()) AND (app_is_internal() OR external_visible));
CREATE POLICY tasks_write ON tasks FOR ALL
  USING (app_is_internal() AND property_id IN (SELECT app_accessible_properties()))
  WITH CHECK (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));

CREATE POLICY service_logs_read ON service_logs FOR SELECT
  USING (property_id IN (SELECT app_accessible_properties())
         AND (app_is_internal() OR (release_state = 'released' AND is_current)));
CREATE POLICY service_logs_write ON service_logs FOR ALL
  USING (app_is_internal() AND property_id IN (SELECT app_accessible_properties()))
  WITH CHECK (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));

CREATE POLICY time_entries_read ON time_entries FOR SELECT
  USING (property_id IN (SELECT app_accessible_properties())
         AND (app_is_internal()
              OR (is_current AND app_can_see_times(property_id)
                  AND EXISTS (SELECT 1 FROM service_logs s WHERE s.id = service_log_id))));
CREATE POLICY time_entries_write ON time_entries FOR ALL
  USING (app_is_internal() AND property_id IN (SELECT app_accessible_properties()))
  WITH CHECK (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));

CREATE POLICY attachments_read ON attachments FOR SELECT
  USING (property_id IN (SELECT app_accessible_properties()) AND deleted_at IS NULL
         AND (app_is_internal()
              OR (release_state = 'released' AND processing_state = 'ready' AND app_can_see_photos(property_id))));
CREATE POLICY attachments_write ON attachments FOR ALL
  USING (app_is_internal() AND property_id IN (SELECT app_accessible_properties()))
  WITH CHECK (app_is_internal() AND property_id IN (SELECT app_accessible_properties()));

-- Bewohnerkontakte: nur intern, nur für Tickets sichtbarer Objekte (Zugriff wird zusätzlich protokolliert)
CREATE POLICY reporter_contacts_read ON reporter_contacts FOR SELECT
  USING (app_is_internal() AND EXISTS (SELECT 1 FROM tickets t WHERE t.reporter_contact_id = reporter_contacts.id));

-- ---------------------------------------------------------------------------
-- Öffentliche Funktionen (QR-Meldung ohne Konto). SECURITY DEFINER, eng begrenzt.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public_qr_info(p_token_hash text)
RETURNS TABLE (property_name text, areas jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.name,
         COALESCE((SELECT jsonb_agg(a.label ORDER BY a.sort_order, a.label)
                     FROM property_areas a WHERE a.property_id = p.id), '[]'::jsonb)
    FROM property_qr_codes q JOIN properties p ON p.id = q.property_id
   WHERE q.token_hash = p_token_hash AND q.is_active AND q.revoked_at IS NULL AND p.is_active
$$;

CREATE FUNCTION public_create_ticket(
  p_token_hash text, p_category text, p_title text, p_description text, p_area_label text,
  p_client_request_id uuid, p_status_key_hash text, p_public_id char(26),
  p_name_enc bytea, p_email_enc bytea, p_phone_enc bytea, p_unit_enc bytea, p_consent_version text)
RETURNS TABLE (out_ticket_public_id char(26), out_duplicate boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prop bigint; v_org bigint; v_area bigint; v_contact bigint; v_id bigint; v_pub char(26); v_days integer;
BEGIN
  SELECT p.id, p.organization_id INTO v_prop, v_org
    FROM property_qr_codes q JOIN properties p ON p.id = q.property_id
   WHERE q.token_hash = p_token_hash AND q.is_active AND q.revoked_at IS NULL AND p.is_active;
  IF v_prop IS NULL THEN RAISE EXCEPTION 'invalid_qr' USING ERRCODE = 'P0002'; END IF;

  SELECT t.public_id INTO v_pub FROM tickets t
   WHERE t.property_id = v_prop AND t.client_request_id = p_client_request_id;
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

  IF v_id IS NULL THEN -- parallele Wiederholung war schneller
    IF v_contact IS NOT NULL THEN DELETE FROM reporter_contacts WHERE id = v_contact; END IF;
    SELECT t.public_id INTO v_pub FROM tickets t WHERE t.property_id = v_prop AND t.client_request_id = p_client_request_id;
    out_ticket_public_id := v_pub; out_duplicate := true; RETURN NEXT; RETURN;
  END IF;

  INSERT INTO ticket_status_history (ticket_id, property_id, from_status, to_status, changed_by)
  VALUES (v_id, v_prop, NULL, 'neu', NULL);

  out_ticket_public_id := p_public_id; out_duplicate := false; RETURN NEXT;
END $$;

CREATE FUNCTION public_ticket_status(p_key_hash text)
RETURNS TABLE (status text, public_summary text, category text, created_at timestamptz, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.status, t.public_summary, t.category, t.created_at, t.updated_at
    FROM tickets t WHERE t.status_key_hash = p_key_hash
$$;

-- ---------------------------------------------------------------------------
-- Rechte für die App-Rolle (Rolle wird einmalig vom Betreiber angelegt:
--   CREATE ROLE bb_app LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS;)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bb_app') THEN
    GRANT USAGE ON SCHEMA public TO bb_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO bb_app;
    REVOKE UPDATE, DELETE ON audit_log, ticket_status_history FROM bb_app;   -- nur anhängen
    GRANT EXECUTE ON FUNCTION public_qr_info(text), public_ticket_status(text) TO bb_app;
    GRANT EXECUTE ON FUNCTION public_create_ticket(text,text,text,text,text,uuid,text,char,bytea,bytea,bytea,bytea,text) TO bb_app;
  END IF;
END $$;
