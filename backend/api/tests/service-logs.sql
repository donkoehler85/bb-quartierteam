-- Test der Schreiblogik für Leistungen (migrations/003) unter Row-Level Security.
-- Voraussetzung: Migrationen 001-003 und tests/rls.sql wurden ausgeführt (Testdaten). Läuft in einer Transaktion und rollt zurück.
\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION chk(label text, cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF cond IS NOT TRUE THEN RAISE EXCEPTION 'FEHLGESCHLAGEN: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;

BEGIN;
SET LOCAL ROLE bb_app;

-- ---------------------------------------------------------------- Anlegen (Staff1, nur Objekt 1)
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
CREATE TEMP TABLE r1 AS SELECT * FROM create_service_log('LOG0000000000000000000N001'::char(26), 1, NULL, current_date, 'Treppenhaus gereinigt', 'intern', 2, 90, '22222222-2222-4222-8222-222222222222');
CREATE TEMP TABLE r2 AS SELECT * FROM create_service_log('LOG0000000000000000000N002'::char(26), 1, NULL, current_date, 'Treppenhaus gereinigt', 'intern', 2, 90, '22222222-2222-4222-8222-222222222222');
GRANT ALL ON r1, r2 TO PUBLIC;
SELECT chk('Leistung angelegt, nicht als Duplikat', (SELECT NOT out_duplicate FROM r1) AND (SELECT trim(out_public_id) FROM r1)='LOG0000000000000000000N001');
SELECT chk('Wiederholung mit gleicher Anfrage-ID liefert dieselbe Leistung (Idempotenz)', (SELECT out_duplicate FROM r2) AND (SELECT trim(out_public_id) FROM r2)='LOG0000000000000000000N001');
SELECT chk('Genau eine Leistung und ein Zeiteintrag entstanden', (SELECT count(*) FROM service_logs WHERE client_request_id='22222222-2222-4222-8222-222222222222')=1
  AND (SELECT count(*) FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.client_request_id='22222222-2222-4222-8222-222222222222')=1);
SELECT chk('Tagessumme enthält 90 Minuten', (SELECT out_day_total FROM r1)>=90);
SELECT chk('Neue Leistung ist intern und nicht freigegeben', (SELECT release_state FROM service_logs WHERE public_id='LOG0000000000000000000N001')='internal');

DO $$ BEGIN BEGIN PERFORM create_service_log('LOG0000000000000000000N003'::char(26),1,NULL,current_date+1,'Zukunft',NULL,2,10,gen_random_uuid());
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Zukunftsdatum akzeptiert'; EXCEPTION WHEN SQLSTATE 'BB003' THEN RAISE NOTICE 'ok  Ausführungsdatum in der Zukunft wird abgelehnt (BB003)'; END; END $$;
DO $$ BEGIN BEGIN PERFORM create_service_log('LOG0000000000000000000N004'::char(26),3,NULL,current_date,'Fremdes Objekt',NULL,2,10,gen_random_uuid());
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Staff1 durfte auf Objekt 3 schreiben'; EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  Staff1 darf auf fremdem Objekt keine Leistung anlegen (RLS)'; END; END $$;
DO $$ BEGIN BEGIN PERFORM create_service_log('LOG0000000000000000000N005'::char(26),1,NULL,current_date,'Dauer null',NULL,2,0,gen_random_uuid());
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Dauer 0 akzeptiert'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Dauer 0 wird abgelehnt'; END; END $$;

-- ---------------------------------------------------------------- Korrektur (Staff1 korrigiert eigene Erfassung)
-- Foto an die Leistung hängen, um die Mitnahme zur neuen Fassung zu prüfen
SELECT set_config('app.user_id','1',true), set_config('app.role','admin',true) \g /dev/null
INSERT INTO attachments (public_id,property_id,service_log_id,storage_key,mime_type,size_bytes,sha256,processing_state,release_state)
 VALUES ('ATT0000000000000000000N001',1,(SELECT id FROM service_logs WHERE public_id='LOG0000000000000000000N001'),'kx','image/jpeg',1,repeat('9',64),'ready','internal');
-- Admin bewertet die Zeit als abrechenbar
UPDATE time_entries SET billing_status='abrechenbar', billing_set_by=1, billing_set_at=now()
 WHERE service_log_id=(SELECT id FROM service_logs WHERE public_id='LOG0000000000000000000N001');

SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
-- 1) Nur Text korrigieren: Bewertung bleibt
SELECT correct_service_log('LOG0000000000000000000N001'::char(26), 'LOG0000000000000000000N010'::char(26), 2, 'Treppenhaus und Aufzug gereinigt', NULL, NULL, NULL, 'Aufzug vergessen anzugeben') \g /dev/null
SELECT chk('Alte Fassung ist nicht mehr aktuell, neue ist aktuell und verweist auf die alte',
  NOT (SELECT is_current FROM service_logs WHERE public_id='LOG0000000000000000000N001')
  AND (SELECT is_current FROM service_logs WHERE public_id='LOG0000000000000000000N010')
  AND (SELECT supersedes_id FROM service_logs WHERE public_id='LOG0000000000000000000N010') = (SELECT id FROM service_logs WHERE public_id='LOG0000000000000000000N001'));
SELECT chk('Korrektur speichert Grund, Urheber und Erfassungszeitpunkt',
  (SELECT correction_reason FROM service_logs WHERE public_id='LOG0000000000000000000N010')='Aufzug vergessen anzugeben'
  AND (SELECT recorded_by FROM service_logs WHERE public_id='LOG0000000000000000000N010')=2
  AND (SELECT recorded_at FROM service_logs WHERE public_id='LOG0000000000000000000N010') IS NOT NULL);
SELECT chk('Ausführungsdatum und Dauer bleiben bei Textkorrektur unverändert',
  (SELECT performed_on FROM service_logs WHERE public_id='LOG0000000000000000000N010')=current_date
  AND (SELECT te.duration_min FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.public_id='LOG0000000000000000000N010' AND te.is_current)=90);
SELECT chk('Unveränderte Dauer behält ihre Abrechnungsbewertung',
  (SELECT te.billing_status FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.public_id='LOG0000000000000000000N010' AND te.is_current)='abrechenbar');
SELECT chk('Altes Zeitobjekt bleibt als Historie erhalten (nicht aktuell)',
  (SELECT count(*) FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.public_id='LOG0000000000000000000N001' AND NOT te.is_current)=1);
SELECT chk('Foto wanderte zur aktuellen Fassung', (SELECT service_log_id FROM attachments WHERE public_id='ATT0000000000000000000N001')=(SELECT id FROM service_logs WHERE public_id='LOG0000000000000000000N010'));
SELECT chk('Korrektur setzt die Freigabe zurück (intern)', (SELECT release_state FROM service_logs WHERE public_id='LOG0000000000000000000N010')='internal');

-- 2) Dauer korrigieren: Bewertung wird zurückgesetzt
SELECT correct_service_log('LOG0000000000000000000N010'::char(26), 'LOG0000000000000000000N011'::char(26), 2, NULL, NULL, NULL, 60, 'Zeit zu hoch erfasst') \g /dev/null
SELECT chk('Geänderte Dauer: neue Dauer 60 und Bewertung zurück auf "nicht bewertet"',
  (SELECT te.duration_min FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.public_id='LOG0000000000000000000N011' AND te.is_current)=60
  AND (SELECT te.billing_status FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.public_id='LOG0000000000000000000N011' AND te.is_current)='nicht_bewertet');
SELECT chk('Mitarbeiter der Zeit bleibt die ausführende Person (Staff1), Erfasser der Korrektur ist ebenfalls Staff1',
  (SELECT te.worker_id FROM time_entries te JOIN service_logs s ON s.id=te.service_log_id WHERE s.public_id='LOG0000000000000000000N011' AND te.is_current)=2);
SELECT chk('Es gibt genau eine aktuelle Fassung der Kette', (SELECT count(*) FROM service_logs WHERE public_id IN ('LOG0000000000000000000N001','LOG0000000000000000000N010','LOG0000000000000000000N011') AND is_current)=1);

DO $$ BEGIN BEGIN PERFORM correct_service_log('LOG0000000000000000000N001'::char(26),'LOG0000000000000000000N012'::char(26),2,'x',NULL,NULL,NULL,'Grund');
  RAISE EXCEPTION 'FEHLGESCHLAGEN: veraltete Fassung korrigiert'; EXCEPTION WHEN SQLSTATE 'BB001' THEN RAISE NOTICE 'ok  Korrektur einer veralteten Fassung wird abgelehnt (BB001)'; END; END $$;
DO $$ BEGIN BEGIN PERFORM correct_service_log('LOG0000000000000000000N011'::char(26),'LOG0000000000000000000N013'::char(26),2,'x',NULL,NULL,NULL,NULL);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Korrektur ohne Grund'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Korrektur ohne Begründung wird abgelehnt'; END; END $$;
DO $$ BEGIN BEGIN PERFORM correct_service_log('LOG0000000000000000000N011'::char(26),'LOG0000000000000000000N014'::char(26),2,'x',current_date+2,NULL,NULL,'Grund');
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Zukunftsdatum in Korrektur'; EXCEPTION WHEN SQLSTATE 'BB003' THEN RAISE NOTICE 'ok  Korrektur mit Datum in der Zukunft wird abgelehnt (BB003)'; END; END $$;
DO $$ BEGIN BEGIN PERFORM correct_service_log('LOG00000000000000000000L3'::char(26),'LOG0000000000000000000N015'::char(26),2,'x',NULL,NULL,NULL,'Grund');
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Staff1 korrigierte Leistung auf fremdem Objekt'; EXCEPTION WHEN SQLSTATE 'BB004' THEN RAISE NOTICE 'ok  Leistung auf nicht zugänglichem Objekt ist für Staff1 unsichtbar (BB004)'; END; END $$;

-- ---------------------------------------------------------------- Freigabe und Sichtbarkeit nach Korrektur
SELECT set_config('app.user_id','4',true), set_config('app.role','external',true) \g /dev/null
SELECT chk('Verwalter sieht die freigegebene Leistung L1 vor der Korrektur', (SELECT count(*) FROM service_logs WHERE public_id='LOG00000000000000000000L1')=1);

SELECT set_config('app.user_id','1',true), set_config('app.role','admin',true) \g /dev/null
SELECT correct_service_log('LOG00000000000000000000L1'::char(26), 'LOG0000000000000000000N020'::char(26), 1, 'Leuchte getauscht (LED)', NULL, NULL, NULL, 'Leuchtmittel präzisiert') \g /dev/null
SELECT set_config('app.user_id','4',true), set_config('app.role','external',true) \g /dev/null
SELECT chk('Nach der Korrektur sieht der Verwalter die Leistung NICHT mehr, bis sie neu freigegeben ist',
  (SELECT count(*) FROM service_logs WHERE public_id IN ('LOG00000000000000000000L1','LOG0000000000000000000N020'))=0);

SELECT set_config('app.user_id','1',true), set_config('app.role','admin',true) \g /dev/null
UPDATE service_logs SET release_state='released', released_by=1, released_at=now() WHERE public_id='LOG0000000000000000000N020';
SELECT set_config('app.user_id','4',true), set_config('app.role','external',true) \g /dev/null
SELECT chk('Nach erneuter Freigabe sieht der Verwalter nur die neue Fassung',
  (SELECT count(*) FROM service_logs WHERE public_id='LOG0000000000000000000N020')=1
  AND (SELECT count(*) FROM service_logs WHERE public_id='LOG00000000000000000000L1')=0);

-- ---------------------------------------------------------------- Rechte auf Freigabe und Abrechnung
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
UPDATE service_logs SET release_state='proposed' WHERE public_id='LOG0000000000000000000N011';
SELECT chk('Staff kann eine Freigabe vorschlagen', (SELECT release_state FROM service_logs WHERE public_id='LOG0000000000000000000N011')='proposed');
DO $$ BEGIN BEGIN UPDATE service_logs SET release_state='released' WHERE public_id='LOG0000000000000000000N011';
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Freigabe ohne Freigeber möglich'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Datenbank verweigert Freigabe ohne Freigeber und Zeitpunkt'; END; END $$;
SELECT set_config('app.user_id','4',true), set_config('app.role','external',true) \g /dev/null
SELECT chk('Vorgeschlagene (noch nicht freigegebene) Leistung bleibt extern unsichtbar', (SELECT count(*) FROM service_logs WHERE public_id='LOG0000000000000000000N011')=0);
DO $$ BEGIN
  UPDATE time_entries SET billing_status='abrechenbar';
  IF FOUND THEN RAISE EXCEPTION 'FEHLGESCHLAGEN: Verwalter änderte Abrechnungsstatus'; END IF;
  RAISE NOTICE 'ok  Verwalter kann Abrechnungsstatus nicht ändern (0 Zeilen)'; END $$;

ROLLBACK;
\echo ALLE LEISTUNGS-CHECKS OK
