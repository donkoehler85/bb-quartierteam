-- Zeiteinträge werden einzeln angesprochen (Abrechnungsstatus, Korrektur). Keine fortlaufenden Nummern in URLs.
ALTER TABLE time_entries ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX time_entries_public_id_uq ON time_entries (public_id);

-- Einzelnen Zeiteintrag korrigieren (z. B. wenn eine Leistung mehrere Einträge hat). Alte Fassung bleibt als Historie.
CREATE FUNCTION correct_time_entry(p_public uuid, p_actor bigint, p_duration integer, p_reason text)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE o time_entries%ROWTYPE; v_new uuid;
BEGIN
  SELECT * INTO o FROM time_entries WHERE public_id = p_public FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Zeiteintrag nicht gefunden' USING ERRCODE = 'BB004'; END IF;
  IF NOT o.is_current THEN RAISE EXCEPTION 'Nur die aktuelle Fassung lässt sich korrigieren' USING ERRCODE = 'BB001'; END IF;

  UPDATE time_entries SET is_current = false WHERE id = o.id;
  INSERT INTO time_entries (property_id, service_log_id, worker_id, duration_min, billing_status, billing_set_by, billing_set_at,
                            supersedes_id, correction_reason)
  VALUES (o.property_id, o.service_log_id, o.worker_id, p_duration,
          CASE WHEN p_duration = o.duration_min THEN o.billing_status ELSE 'nicht_bewertet' END,
          CASE WHEN p_duration = o.duration_min THEN o.billing_set_by END,
          CASE WHEN p_duration = o.duration_min THEN o.billing_set_at END,
          o.id, p_reason)
  RETURNING public_id INTO v_new;
  RETURN v_new;
END $$;
GRANT EXECUTE ON FUNCTION correct_time_entry(uuid,bigint,integer,text) TO bb_app;
