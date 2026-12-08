-- Test: Zeiteintrag korrigieren, Abrechnungsstatus (nach Migration 001-004 und tests/rls.sql). Rollt zurück.
\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION chk(label text, cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF cond IS NOT TRUE THEN RAISE EXCEPTION 'FEHLGESCHLAGEN: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
BEGIN; SET LOCAL ROLE bb_app;
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
CREATE TEMP TABLE t AS SELECT public_id AS pid FROM time_entries WHERE service_log_id=(SELECT id FROM service_logs WHERE public_id='LOG00000000000000000000L2') AND is_current;
GRANT ALL ON t TO PUBLIC;
SELECT chk('Zeiteintrag hat öffentliche ID', (SELECT pid FROM t) IS NOT NULL);
SELECT correct_time_entry((SELECT pid FROM t), 2, 50, 'Pause nicht abgezogen') \g /dev/null
SELECT chk('Alter Eintrag nicht mehr aktuell, neuer mit 50 min aktuell, Grund gespeichert',
  (SELECT count(*) FROM time_entries WHERE service_log_id=(SELECT id FROM service_logs WHERE public_id='LOG00000000000000000000L2') AND is_current AND duration_min=50 AND correction_reason='Pause nicht abgezogen')=1
  AND (SELECT is_current FROM time_entries WHERE public_id=(SELECT pid FROM t))=false);
DO $$ BEGIN BEGIN PERFORM correct_time_entry((SELECT pid FROM t), 2, 40, 'nochmal'); RAISE EXCEPTION 'FEHLGESCHLAGEN: veralteten Eintrag korrigiert';
  EXCEPTION WHEN SQLSTATE 'BB001' THEN RAISE NOTICE 'ok  veralteter Zeiteintrag lässt sich nicht erneut korrigieren (BB001)'; END; END $$;
DO $$ BEGIN BEGIN PERFORM correct_time_entry(gen_random_uuid(), 2, 40, 'x'); RAISE EXCEPTION 'FEHLGESCHLAGEN: unbekannter Eintrag';
  EXCEPTION WHEN SQLSTATE 'BB004' THEN RAISE NOTICE 'ok  unbekannter Zeiteintrag (BB004)'; END; END $$;
SELECT set_config('app.user_id','4',true), set_config('app.role','external',true) \g /dev/null
SELECT chk('Verwalter sieht Zeiteintrag der internen Leistung L2 nicht', (SELECT count(*) FROM time_entries WHERE service_log_id=(SELECT id FROM service_logs WHERE public_id='LOG00000000000000000000L2'))=0);
ROLLBACK;
\echo ALLE ZEIT-CHECKS OK
