-- Schreiblogik für Leistungsprotokolle als Datenbankfunktionen (SECURITY INVOKER: Row-Level Security gilt weiter).
-- Vorteil: jede Operation ist atomar und ohne Webserver testbar. Berechtigungen (Eigenerfassung, Fristen) prüft die API vorher.
--
-- Fehlercodes (SQLSTATE) für die API:
--   BB001 Leistung ist nicht (mehr) die aktuelle Fassung
--   BB002 Dauer lässt sich nicht ändern, weil mehrere Zeiteinträge existieren (stattdessen Zeiteinträge einzeln korrigieren)
--   BB003 Ausführungsdatum liegt in der Zukunft
--   BB004 Leistung nicht gefunden / nicht sichtbar

CREATE FUNCTION create_service_log(
  p_public_id char(26), p_property bigint, p_task bigint, p_performed_on date, p_activity text,
  p_note text, p_actor bigint, p_duration integer, p_client uuid)
RETURNS TABLE (out_public_id char(26), out_duplicate boolean, out_day_total integer)
LANGUAGE plpgsql AS $$
DECLARE v_id bigint; v_pub char(26);
BEGIN
  IF p_performed_on > current_date THEN
    RAISE EXCEPTION 'Ausführungsdatum liegt in der Zukunft' USING ERRCODE = 'BB003';
  END IF;

  INSERT INTO service_logs (public_id, property_id, task_id, performed_on, activity, internal_note, recorded_by, client_request_id)
  VALUES (p_public_id, p_property, p_task, p_performed_on, p_activity, p_note, p_actor, p_client)
  ON CONFLICT (recorded_by, client_request_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN -- Wiederholung desselben Absendens (z. B. nach Netzabbruch)
    SELECT s.public_id INTO v_pub FROM service_logs s WHERE s.recorded_by = p_actor AND s.client_request_id = p_client;
    out_public_id := v_pub; out_duplicate := true;
  ELSE
    INSERT INTO time_entries (property_id, service_log_id, worker_id, duration_min)
    VALUES (p_property, v_id, p_actor, p_duration);
    out_public_id := p_public_id; out_duplicate := false;
  END IF;

  -- Tagessumme der aktuellen Einträge dieser Person (die API warnt ab 16 Stunden, blockiert aber nicht)
  SELECT COALESCE(sum(te.duration_min), 0)::integer INTO out_day_total
    FROM time_entries te JOIN service_logs s ON s.id = te.service_log_id AND s.property_id = te.property_id
   WHERE te.worker_id = p_actor AND te.is_current AND s.is_current AND s.performed_on = p_performed_on;
  RETURN NEXT;
END $$;

CREATE FUNCTION correct_service_log(
  p_old_public char(26), p_new_public char(26), p_actor bigint,
  p_activity text, p_performed_on date, p_note text, p_duration integer, p_reason text)
RETURNS char(26)
LANGUAGE plpgsql AS $$
DECLARE o service_logs%ROWTYPE; v_new bigint; te RECORD; v_entries integer; v_dur integer; v_on date;
BEGIN
  SELECT * INTO o FROM service_logs WHERE public_id = p_old_public FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Leistung nicht gefunden' USING ERRCODE = 'BB004'; END IF;
  IF NOT o.is_current THEN RAISE EXCEPTION 'Nur die aktuelle Fassung lässt sich korrigieren' USING ERRCODE = 'BB001'; END IF;

  v_on := COALESCE(p_performed_on, o.performed_on);
  IF v_on > current_date THEN RAISE EXCEPTION 'Ausführungsdatum liegt in der Zukunft' USING ERRCODE = 'BB003'; END IF;

  SELECT count(*) INTO v_entries FROM time_entries WHERE service_log_id = o.id AND property_id = o.property_id AND is_current;
  IF p_duration IS NOT NULL AND v_entries > 1 THEN
    RAISE EXCEPTION 'Mehrere Zeiteinträge: Dauer je Eintrag korrigieren' USING ERRCODE = 'BB002';
  END IF;

  UPDATE service_logs SET is_current = false, row_version = row_version + 1 WHERE id = o.id;

  -- Neue Fassung: bewusst wieder intern. Eine Korrektur muss neu freigegeben werden, damit extern nie ungeprüfte Änderungen erscheinen.
  INSERT INTO service_logs (public_id, property_id, task_id, performed_on, activity, internal_note, release_state,
                            supersedes_id, correction_reason, recorded_by)
  VALUES (p_new_public, o.property_id, o.task_id, v_on, COALESCE(p_activity, o.activity), COALESCE(p_note, o.internal_note),
          'internal', o.id, p_reason, p_actor)
  RETURNING id INTO v_new;

  FOR te IN SELECT * FROM time_entries WHERE service_log_id = o.id AND property_id = o.property_id AND is_current LOOP
    v_dur := COALESCE(p_duration, te.duration_min);
    UPDATE time_entries SET is_current = false WHERE id = te.id;
    INSERT INTO time_entries (property_id, service_log_id, worker_id, duration_min, billing_status, billing_set_by, billing_set_at,
                              supersedes_id, correction_reason)
    VALUES (o.property_id, v_new, te.worker_id, v_dur,
            -- Geänderte Dauer muss neu bewertet werden, unveränderte behält ihre Bewertung
            CASE WHEN v_dur = te.duration_min THEN te.billing_status ELSE 'nicht_bewertet' END,
            CASE WHEN v_dur = te.duration_min THEN te.billing_set_by END,
            CASE WHEN v_dur = te.duration_min THEN te.billing_set_at END,
            te.id, p_reason);
  END LOOP;

  -- Fotos gehören zur aktuellen Fassung
  UPDATE attachments SET service_log_id = v_new WHERE service_log_id = o.id AND property_id = o.property_id;

  RETURN p_new_public;
END $$;

GRANT EXECUTE ON FUNCTION create_service_log(char,bigint,bigint,date,text,text,bigint,integer,uuid) TO bb_app;
GRANT EXECUTE ON FUNCTION correct_service_log(char,char,bigint,text,date,text,integer,text) TO bb_app;
