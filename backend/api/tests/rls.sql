-- Integrationstest der Datenbankschicht (Row-Level Security, Constraints, öffentliche Funktionen).
-- Ausführung: psql -v ON_ERROR_STOP=1 -f tests/rls.sql  (nach der Migration, als Owner)
-- Jeder Check wirft bei Abweichung eine Exception. Am Ende steht "ALLE CHECKS OK".

\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION chk(label text, cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF cond IS NOT TRUE THEN RAISE EXCEPTION 'FEHLGESCHLAGEN: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;

-- Testdaten: 2 Mandanten, 3 Objekte, Nutzer aller Rollen -----------------------------------------
INSERT INTO organizations (public_id, name, kind) VALUES ('ORG00000000000000000000A1','Verwaltung A','hausverwaltung'),('ORG00000000000000000000B1','Verwaltung B','hausverwaltung');
INSERT INTO properties (public_id, organization_id, name, street, postal_code, city) VALUES
 ('PRP00000000000000000000A1',1,'Objekt A1','Musterstr. 1','10115','Berlin'),
 ('PRP00000000000000000000A2',1,'Objekt A2','Musterstr. 2','10115','Berlin'),
 ('PRP00000000000000000000B1',2,'Objekt B1','Probeweg 7','20095','Hamburg');
INSERT INTO property_areas (property_id,label) VALUES (1,'Haus 1'),(1,'Tiefgarage');
INSERT INTO users (public_id,email,display_name,password_hash,system_role,sees_all_properties,mfa_enabled,mfa_secret_enc,organization_id) VALUES
 ('USR00000000000000000000AD','admin@x.de','Admin','h','admin',false,true,'\x01',NULL),
 ('USR00000000000000000000S1','staff1@x.de','Staff1','h','staff',false,false,NULL,NULL),   -- id 2: nur Objekt 1
 ('USR00000000000000000000S2','staff2@x.de','Staff2','h','staff',true,false,NULL,NULL),    -- id 3: alle Objekte
 ('USR00000000000000000000V1','verw@x.de','Verwalter','h','external',false,false,NULL,1),  -- id 4: Objekt 1, Fotos ja, Zeiten ja
 ('USR00000000000000000000R1','beirat@x.de','Beirat','h','external',false,false,NULL,1);   -- id 5: Objekt 1, Fotos nein, Zeiten nein
INSERT INTO staff_property_assignments (user_id, property_id) VALUES (2,1);
INSERT INTO user_property_roles (user_id,property_id,role,can_see_photos,can_see_times,granted_by) VALUES
 (4,1,'verwalter',true,true,1),(5,1,'beirat',false,false,1);
-- Abgelaufene und widerrufene Rechte dürfen nichts öffnen
INSERT INTO users (public_id,email,display_name,password_hash,system_role,organization_id) VALUES
 ('USR00000000000000000000V2','abgelaufen@x.de','Abgelaufen','h','external',1),            -- id 6
 ('USR00000000000000000000V3','widerrufen@x.de','Widerrufen','h','external',1);            -- id 7
INSERT INTO user_property_roles (user_id,property_id,role,granted_by,valid_until) VALUES (6,1,'verwalter',1,current_date - 1);
INSERT INTO user_property_roles (user_id,property_id,role,granted_by,revoked_at) VALUES (7,1,'verwalter',1,now());

INSERT INTO reporter_contacts (organization_id,name_enc,consent_text_version,delete_after) VALUES (1,'\x0102','v1',current_date+30);
INSERT INTO tickets (public_id,organization_id,property_id,reporter_contact_id,source,category,title,description,public_summary,status,external_visible) VALUES
 ('TKT00000000000000000000T1',1,1,1,'qr','schaden','Licht defekt','Rohtext mit Name Müller',  'Beleuchtung im Treppenhaus defekt','erledigt',true),
 ('TKT00000000000000000000T2',1,1,NULL,'qr','beschwerde','Lärm','Rohtext intern',NULL,'offen',false),
 ('TKT00000000000000000000T3',1,2,NULL,'staff','wunsch','Fahrradständer','Rohtext A2','Wunsch Fahrradständer','offen',true),
 ('TKT00000000000000000000T4',2,3,NULL,'staff','schaden','Fremdes Objekt B','Rohtext B','Zusammenfassung B','offen',true);

INSERT INTO tasks (public_id,property_id,ticket_id,title,status,external_visible,created_by) VALUES
 ('TSK00000000000000000000K1',1,1,'Leuchte tauschen','erledigt',true,2),
 ('TSK00000000000000000000K2',1,NULL,'Interne Aufgabe','offen',false,2);
INSERT INTO service_logs (public_id,property_id,task_id,performed_on,activity,internal_note,release_state,released_by,released_at,recorded_by) VALUES
 ('LOG00000000000000000000L1',1,1,current_date-1,'Leuchte getauscht','intern','released',1,now(),2),
 ('LOG00000000000000000000L2',1,NULL,current_date-1,'Interne Notiz-Leistung','intern','internal',NULL,NULL,2),
 ('LOG00000000000000000000L3',3,NULL,current_date-1,'Leistung Objekt B','x','released',1,now(),3);
INSERT INTO time_entries (property_id,service_log_id,worker_id,duration_min) VALUES (1,1,2,30),(1,2,2,45);
INSERT INTO attachments (public_id,property_id,service_log_id,storage_key,mime_type,size_bytes,sha256,processing_state,release_state) VALUES
 ('ATT00000000000000000000F1',1,1,'k1','image/jpeg',1000,repeat('a',64),'ready','released'),
 ('ATT00000000000000000000F2',1,1,'k2','image/jpeg',1000,repeat('b',64),'ready','internal'),
 ('ATT00000000000000000000F3',1,1,'k3','image/jpeg',1000,repeat('c',64),'processing','released');

-- Als eingeschränkte App-Rolle weiterarbeiten ---------------------------------------------------
SET ROLE bb_app;

-- Hilfsfunktion: Kontext setzen wie withActor() in der API
CREATE TEMP TABLE _r(label text, n bigint);
GRANT ALL ON _r TO PUBLIC;

\echo === Staff1 (nur Objekt 1) ===
BEGIN; SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true);
SELECT chk('Staff1 sieht Tickets nur von Objekt 1 (T1,T2)', (SELECT count(*) FROM tickets)=2);
SELECT chk('Staff1 sieht kein Ticket fremder Objekte', (SELECT count(*) FROM tickets WHERE property_id<>1)=0);
SELECT chk('Staff1 sieht Kontakt (zu sichtbarem Ticket)', (SELECT count(*) FROM reporter_contacts)=1);
SELECT chk('Staff1 sieht interne Leistungen und Zeiten', (SELECT count(*) FROM service_logs)=2 AND (SELECT count(*) FROM time_entries)=2);
SELECT chk('Staff1 sieht alle Anhänge seines Objekts (auch intern, auch in Verarbeitung)', (SELECT count(*) FROM attachments)=3);
DO $$ BEGIN
  BEGIN INSERT INTO tickets (public_id,organization_id,property_id,source,category,title,description) VALUES ('TKT0000000000000000000XX1',2,3,'staff','schaden','x','y');
    RAISE EXCEPTION 'FEHLGESCHLAGEN: Staff1 durfte auf fremdem Objekt schreiben';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  Staff1 darf nicht auf fremdem Objekt anlegen'; END; END $$;
COMMIT;

\echo === Staff2 (alle Objekte) ===
BEGIN; SELECT set_config('app.user_id','3',true), set_config('app.role','staff',true);
SELECT chk('Staff2 sieht alle 4 Tickets', (SELECT count(*) FROM tickets)=4);
COMMIT;

\echo === Admin ===
BEGIN; SELECT set_config('app.user_id','1',true), set_config('app.role','admin',true);
SELECT chk('Admin sieht alle 4 Tickets', (SELECT count(*) FROM tickets)=4);
COMMIT;

\echo === Verwalter (Objekt 1, Fotos ja, Zeiten ja) ===
BEGIN; SELECT set_config('app.user_id','4',true), set_config('app.role','external',true);
SELECT chk('Verwalter sieht nur freigegebenes Ticket von Objekt 1 (T1)', (SELECT count(*) FROM tickets)=1 AND (SELECT public_id FROM tickets)='TKT00000000000000000000T1');
SELECT chk('Verwalter sieht Ticket von Objekt 2 nicht (T3, freigegeben, aber nicht berechtigt)', (SELECT count(*) FROM tickets WHERE public_id='TKT00000000000000000000T3')=0);
SELECT chk('Verwalter sieht fremden Mandanten nicht (T4)', (SELECT count(*) FROM tickets WHERE public_id='TKT00000000000000000000T4')=0);
SELECT chk('Verwalter sieht keine Bewohnerkontakte', (SELECT count(*) FROM reporter_contacts)=0);
SELECT chk('Verwalter sieht nur freigegebene Aufgabe', (SELECT count(*) FROM tasks)=1);
SELECT chk('Verwalter sieht nur freigegebene Leistung (L1)', (SELECT count(*) FROM service_logs)=1);
SELECT chk('Verwalter sieht Zeit der freigegebenen Leistung, nicht der internen', (SELECT count(*) FROM time_entries)=1);
SELECT chk('Verwalter sieht nur freigegebene, fertig verarbeitete Fotos (F1)', (SELECT count(*) FROM attachments)=1 AND (SELECT public_id FROM attachments)='ATT00000000000000000000F1');
DO $$ BEGIN
  BEGIN UPDATE tickets SET priority='hoch'; IF FOUND THEN RAISE EXCEPTION 'FEHLGESCHLAGEN: Verwalter konnte Ticket ändern'; END IF; RAISE NOTICE 'ok  Verwalter kann keine Tickets ändern (0 Zeilen)';
  END; END $$;
DO $$ BEGIN
  BEGIN INSERT INTO service_logs (public_id,property_id,performed_on,activity,recorded_by) VALUES ('LOG0000000000000000000XX1',1,current_date,'x',4);
    RAISE EXCEPTION 'FEHLGESCHLAGEN: Verwalter durfte Leistung anlegen';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  Verwalter darf keine Leistung anlegen'; END; END $$;
COMMIT;

\echo === Beirat (Objekt 1, Fotos nein, Zeiten nein) ===
BEGIN; SELECT set_config('app.user_id','5',true), set_config('app.role','external',true);
SELECT chk('Beirat sieht freigegebenes Ticket und Leistung', (SELECT count(*) FROM tickets)=1 AND (SELECT count(*) FROM service_logs)=1);
SELECT chk('Beirat sieht keine Zeiteinträge (can_see_times=false)', (SELECT count(*) FROM time_entries)=0);
SELECT chk('Beirat sieht keine Fotos (can_see_photos=false)', (SELECT count(*) FROM attachments)=0);
COMMIT;

\echo === Abgelaufene und widerrufene Rechte ===
BEGIN; SELECT set_config('app.user_id','6',true), set_config('app.role','external',true);
SELECT chk('Abgelaufenes Recht öffnet nichts', (SELECT count(*) FROM tickets)=0 AND (SELECT count(*) FROM service_logs)=0);
COMMIT;
BEGIN; SELECT set_config('app.user_id','7',true), set_config('app.role','external',true);
SELECT chk('Widerrufenes Recht öffnet nichts', (SELECT count(*) FROM tickets)=0 AND (SELECT count(*) FROM service_logs)=0);
COMMIT;

\echo === Kein Kontext / Rolle public ===
BEGIN; SELECT set_config('app.user_id','0',true), set_config('app.role','public',true);
SELECT chk('Rolle public sieht keine Tickets', (SELECT count(*) FROM tickets)=0);
SELECT chk('Rolle public sieht keine Kontakte', (SELECT count(*) FROM reporter_contacts)=0);
COMMIT;
SELECT chk('Ohne gesetzten Kontext: nichts sichtbar', (SELECT count(*) FROM tickets)=0 AND (SELECT count(*) FROM attachments)=0);

-- Hinweis: Die RLS vertraut app.role/app.user_id. Die API setzt sie ausschließlich aus der Sitzung (withActor).
-- Wer die Datenbankzugangsdaten von bb_app besitzt, könnte sie selbst setzen. Darum: bb_app nie an Clients weitergeben,
-- Datenbank nur aus dem privaten Netz des App-Servers erreichbar machen.

\echo === Audit-Log und Historie nur anhängen ===
BEGIN; SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true);
INSERT INTO audit_log (actor_user_id,action,entity_type) VALUES (2,'test','test');
DO $$ BEGIN BEGIN UPDATE audit_log SET action='x'; RAISE EXCEPTION 'FEHLGESCHLAGEN: audit_log änderbar';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  audit_log nicht änderbar'; END; END $$;
DO $$ BEGIN BEGIN DELETE FROM ticket_status_history; RAISE EXCEPTION 'FEHLGESCHLAGEN: Historie löschbar';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  Statushistorie nicht löschbar'; END; END $$;
COMMIT;

\echo === Öffentliche Funktionen (QR-Meldung) ===
RESET ROLE;
INSERT INTO property_qr_codes (property_id,token_hash) VALUES (1, repeat('1',64)),(2, repeat('2',64));
UPDATE property_qr_codes SET is_active=false WHERE property_id=2;
SET ROLE bb_app;
BEGIN; SELECT set_config('app.user_id','0',true), set_config('app.role','public',true);
SELECT chk('QR-Info liefert Objektname und Bereiche', (SELECT property_name FROM public_qr_info(repeat('1',64)))='Objekt A1' AND (SELECT jsonb_array_length(areas) FROM public_qr_info(repeat('1',64)))=2);
SELECT chk('Gesperrter/unbekannter QR-Code liefert nichts', (SELECT count(*) FROM public_qr_info(repeat('2',64)))=0 AND (SELECT count(*) FROM public_qr_info(repeat('9',64)))=0);

CREATE TEMP TABLE _ids(k text, v text); GRANT ALL ON _ids TO PUBLIC;
INSERT INTO _ids SELECT 'first', out_ticket_public_id FROM public_create_ticket(repeat('1',64),'schaden','Tür klemmt','Haustür klemmt seit Montag','Tiefgarage',
  '11111111-1111-4111-8111-111111111111', repeat('e',64), 'TKT00000000000000000000N1', '\x0a0b', NULL, NULL, NULL, 'v1');
SELECT chk('QR-Meldung angelegt (Duplikat-Flag false)', (SELECT count(*) FROM _ids)=1);
INSERT INTO _ids SELECT 'second', out_ticket_public_id FROM public_create_ticket(repeat('1',64),'schaden','Tür klemmt','Haustür klemmt seit Montag','Tiefgarage',
  '11111111-1111-4111-8111-111111111111', repeat('e',64), 'TKT00000000000000000000N2', '\x0a0b', NULL, NULL, NULL, 'v1');
SELECT chk('Wiederholung mit gleicher Anfrage-ID liefert dasselbe Ticket', (SELECT count(DISTINCT v) FROM _ids)=1);
DO $$ BEGIN BEGIN PERFORM * FROM public_create_ticket(repeat('2',64),'schaden','x y z','abcdef',NULL,gen_random_uuid(),NULL,'TKT00000000000000000000N3',NULL,NULL,NULL,NULL,'v1');
  RAISE EXCEPTION 'FEHLGESCHLAGEN: gesperrter QR-Code akzeptiert';
  EXCEPTION WHEN no_data_found THEN RAISE NOTICE 'ok  gesperrter QR-Code wird abgelehnt (P0002)'; END; END $$;
SELECT chk('Statusabfrage mit richtigem Schlüssel', (SELECT status FROM public_ticket_status(repeat('e',64)))='offen');
SELECT chk('Statusabfrage mit falschem Schlüssel liefert nichts', (SELECT count(*) FROM public_ticket_status(repeat('f',64)))=0);
SELECT chk('Statusabfrage liefert nur Status, Zusammenfassung, Kategorie, Zeiten (kein Titel, kein Rohtext, keine IDs)',
  pg_get_function_result('public_ticket_status(text)'::regprocedure)
    = 'TABLE(status text, public_summary text, category text, created_at timestamp with time zone, updated_at timestamp with time zone)');
SELECT chk('Anonymer Aufrufer sieht Tickets weiterhin nicht', (SELECT count(*) FROM tickets)=0);
COMMIT;

RESET ROLE;
SELECT chk('Meldung hat Verlauf "neu" und gehört zu Mandant 1', (SELECT count(*) FROM ticket_status_history h JOIN tickets t ON t.id=h.ticket_id WHERE t.public_id='TKT00000000000000000000N1' AND h.to_status='offen' AND t.organization_id=1)=1);
SELECT chk('Genau ein Kontakt zur Meldung, Löschdatum gesetzt', (SELECT count(*) FROM reporter_contacts rc JOIN tickets t ON t.reporter_contact_id=rc.id WHERE t.public_id='TKT00000000000000000000N1' AND rc.delete_after > current_date)=1);

\echo === Constraints ===
DO $$ BEGIN BEGIN INSERT INTO users (public_id,email,display_name,password_hash,system_role,mfa_enabled) VALUES ('USR0000000000000000000XA1','a2@x.de','A','h','admin',false);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Admin ohne MFA angelegt'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Admin ohne MFA nicht möglich'; END; END $$;
DO $$ BEGIN BEGIN UPDATE tickets SET external_visible=true, public_summary=NULL WHERE public_id='TKT00000000000000000000T2';
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Freigabe ohne Zusammenfassung'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Freigabe ohne öffentliche Zusammenfassung nicht möglich'; END; END $$;
DO $$ BEGIN BEGIN INSERT INTO time_entries (property_id,service_log_id,worker_id,duration_min) VALUES (1,1,2,0);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Dauer 0'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Dauer 0 nicht möglich'; END; END $$;
DO $$ BEGIN BEGIN INSERT INTO time_entries (property_id,service_log_id,worker_id,duration_min) VALUES (1,1,2,1441);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Dauer 1441'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Dauer über 24 h nicht möglich'; END; END $$;
DO $$ BEGIN BEGIN INSERT INTO service_logs (public_id,property_id,performed_on,activity,supersedes_id,recorded_by) VALUES ('LOG0000000000000000000XX2',1,current_date,'Korrektur',1,2);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Korrektur ohne Grund'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Korrektur ohne Begründung nicht möglich'; END; END $$;
DO $$ BEGIN BEGIN INSERT INTO tasks (public_id,property_id,ticket_id,title,created_by) VALUES ('TSK0000000000000000000XX1',2,1,'Falsches Objekt',2);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Aufgabe mit Ticket eines anderen Objekts'; EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok  Aufgabe kann nicht an Ticket eines anderen Objekts hängen (zusammengesetzter FK)'; END; END $$;
DO $$ BEGIN BEGIN INSERT INTO attachments (public_id,property_id,storage_key,mime_type,size_bytes,sha256) VALUES ('ATT0000000000000000000XX1',1,'k','image/jpeg',1,repeat('d',64));
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Anhang ohne Bezug'; EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok  Anhang ohne Ticket/Aufgabe/Leistung nicht möglich'; END; END $$;
DO $$ BEGIN BEGIN INSERT INTO service_logs (public_id,property_id,task_id,performed_on,activity,recorded_by) VALUES ('LOG0000000000000000000XX3',2,1,current_date,'x',2);
  RAISE EXCEPTION 'FEHLGESCHLAGEN: Leistung mit Aufgabe eines anderen Objekts'; EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok  Leistung kann nicht an Aufgabe eines anderen Objekts hängen'; END; END $$;

\echo ALLE CHECKS OK
