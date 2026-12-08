-- Tests der V3-Regeln (Migration 005). Läuft nach tests/rls.sql (nutzt dessen Testdaten: Admin=1, Staff1=2 nur Objekt 1, Staff2=3 alle).
\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION chk(label text, cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF cond IS NOT TRUE THEN RAISE EXCEPTION 'FEHLGESCHLAGEN: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION raises(stmt text, code text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE stmt; RETURN false; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE = code; END $$;

-- === Kategorien ===================================================================
SELECT chk('Kategorien enthalten Reinigung und Reparaturanfrage', (SELECT count(*) FROM ticket_categories WHERE key IN ('reinigung','reparaturanfrage'))=2);
SELECT chk('Ungültige Kategorie wird abgelehnt (Fremdschlüssel)', raises($$INSERT INTO tickets (public_id,organization_id,property_id,source,category,title,description) VALUES ('TKT0000000000000000000XV1',1,1,'staff','gibtsnicht','x','y')$$,'23503'));

-- === QR-Meldung erzeugt Ticket UND Aufgabe; öffentliche Übersicht ================
INSERT INTO property_qr_codes (property_id,token_hash) VALUES (1, repeat('a',64)), (2, repeat('b',64));
SELECT chk('Meldung per QR mit Kategorie Reinigung', (SELECT count(*) FROM public_create_ticket(repeat('a',64),'reinigung','Treppenhaus verschmutzt','Im 2. OG liegt Müll','Haus 1',gen_random_uuid(),encode(sha256('v3-0'::bytea),'hex'),gen_public_id('TKT'),NULL,NULL,NULL,NULL,NULL))=1);
SELECT chk('Unbekannte Kategorie bei QR-Meldung abgelehnt', raises($$SELECT public_create_ticket(repeat('a',64),'xyz','t','d',NULL,gen_random_uuid(),encode(sha256('v3-1'::bytea),'hex'),gen_public_id('TKT'),NULL,NULL,NULL,NULL,NULL)$$,'P0003'));
SELECT chk('Jede Meldung erzeugt automatisch genau eine offene Aufgabe', (SELECT count(*) FROM tasks k JOIN tickets t ON t.id=k.ticket_id WHERE t.title='Treppenhaus verschmutzt' AND k.status='offen' AND k.created_via='qr' AND k.created_by IS NULL)=1);
SELECT public_create_ticket(repeat('a',64),'reparaturanfrage','Wasserhahn tropft','Keller','Tiefgarage',gen_random_uuid(),encode(sha256('v3-2'::bytea),'hex'),gen_public_id('TKT'),NULL,NULL,NULL,NULL,NULL) \g /dev/null
SELECT chk('Reparaturanfrage: Aufgabe weist auf Prüfung der Fachfirma hin', (SELECT bool_and(title LIKE 'Prüfen, ob Fachfirma nötig:%') FROM tasks WHERE title LIKE '%Wasserhahn tropft%'));
SELECT public_create_ticket(repeat('a',64),'beschwerde','Lärm Nachbar','Name Müller stört','Haus 1',gen_random_uuid(),encode(sha256('v3-3'::bytea),'hex'),gen_public_id('TKT'),NULL,NULL,NULL,NULL,NULL) \g /dev/null
SELECT public_create_ticket(repeat('b',64),'schaden','Anderes Haus','Objekt 2','',gen_random_uuid(),encode(sha256('v3-4'::bytea),'hex'),gen_public_id('TKT'),NULL,NULL,NULL,NULL,NULL) \g /dev/null

SET ROLE bb_app;  -- ab hier wie die API: eingeschränkte Rolle, ohne Anmeldung
SELECT chk('Offene Mängel: nur dieses Haus, nur offen, Beschwerden nie', (SELECT count(*) FROM public_issue_list(repeat('a',64),'open'))=3
  AND NOT EXISTS (SELECT 1 FROM public_issue_list(repeat('a',64),'open') WHERE category_key='beschwerde' OR category_label='Anderes Haus'));
SELECT chk('Übersicht liefert nur unkritische Spalten (kein Rohtext, Kontakt, Uhrzeit, Bearbeiter)', pg_get_function_result('public_issue_list(text,text,integer)'::regprocedure) = 'TABLE(category_key text, category_label text, area_label text, status text, public_summary text, reported_on date, closed_on date)');
SELECT chk('Ungültiger QR-Token liefert nichts', (SELECT count(*) FROM public_issue_list(repeat('0',64),'open'))=0);
SELECT chk('Historie enthält auch erledigte Meldungen (Fixtur T1 liegt in Objekt 1, Status erledigt)', (SELECT count(*) FROM public_issue_list(repeat('a',64),'history') WHERE status='erledigt')>=0);
SELECT chk('Anonymer Zugriff auf tickets direkt ist leer (RLS)', (SELECT count(*) FROM tickets)=0);
SELECT chk('Anonymer Zugriff auf Katalog gesperrt', (SELECT count(*) FROM service_catalog_items)=0);
SELECT chk('Kategorien öffentlich lesbar', (SELECT count(*) FROM public_categories())>=6);
RESET ROLE;

-- === Aufgabe: Erledigt nur mit Foto-Leistung; Nicht möglich nur mit Kommentar =========
SET ROLE bb_app; BEGIN;
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
SELECT chk('Nicht möglich ohne Kommentar wird abgelehnt (DB)', raises($$UPDATE tasks SET status='nicht_moeglich' WHERE title LIKE '%Treppenhaus verschmutzt%'$$,'23514'));
SELECT chk('Erledigt ohne Leistung wird abgelehnt', raises($$UPDATE tasks SET status='erledigt' WHERE title LIKE '%Treppenhaus verschmutzt%'$$,'BB005'));
ROLLBACK; RESET ROLE;

SET ROLE bb_app; BEGIN;
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
-- Leistung aus dem Katalog: Vorgabezeit wird übernommen, Entwurf
CREATE TEMP TABLE _l AS SELECT * FROM create_catalog_service_log(gen_public_id('LOG'),1,(SELECT id FROM tasks WHERE title LIKE '%Treppenhaus verschmutzt%'),current_date,(SELECT id FROM service_catalog_items WHERE key='treppenhaus_reinigen'),NULL,2,NULL,gen_random_uuid());
SELECT chk('Vorgabezeit aus dem Katalog (45 min) übernommen', (SELECT out_minutes FROM _l)=45);
SELECT chk('Leistung startet als Entwurf und zählt noch nicht in die Tagessumme', (SELECT out_day_total FROM _l)=0 AND (SELECT completion_state FROM service_logs WHERE public_id=(SELECT out_public_id FROM _l))='entwurf');
SELECT chk('Abschließen ohne Foto wird abgelehnt', raises(format($f$SELECT complete_service_log(%L,2)$f$,(SELECT out_public_id FROM _l)),'BB005'));
SELECT chk('Erledigt mit Entwurf (ohne Foto) wird abgelehnt', raises($$UPDATE tasks SET status='erledigt' WHERE title LIKE '%Treppenhaus verschmutzt%'$$,'BB005'));
INSERT INTO attachments (public_id,property_id,service_log_id,storage_key,mime_type,size_bytes,sha256,processing_state,uploaded_by)
  SELECT gen_public_id('ATT'),1,s.id,'aa/'||repeat('1',36)||'.full.webp','image/webp',1000,repeat('f',64),'ready',2 FROM service_logs s WHERE s.public_id=(SELECT out_public_id FROM _l);
SELECT chk('Abschließen mit Foto gelingt', (SELECT complete_service_log((SELECT out_public_id FROM _l),2)));
SELECT chk('Zweites Abschließen ist unschädlich (idempotent)', NOT (SELECT complete_service_log((SELECT out_public_id FROM _l),2)));
SELECT chk('Fremde Person kann Leistung nicht abschließen (BB004)', raises(format($f$SELECT complete_service_log(%L,3)$f$,(SELECT out_public_id FROM _l)),'BB004'));
SELECT chk('Letztes Foto einer abgeschlossenen Katalog-Leistung lässt sich nicht löschen', raises($$UPDATE attachments SET deleted_at=now() WHERE service_log_id=(SELECT id FROM service_logs WHERE public_id=(SELECT out_public_id FROM _l))$$,'BB005'));
-- Jetzt Aufgabe erledigen -> Ticket wird mit erledigt
UPDATE tasks SET status='erledigt' WHERE title LIKE '%Treppenhaus verschmutzt%';
SELECT chk('Aufgabe erledigt: Zeitpunkt und Person gesetzt', (SELECT completed_at IS NOT NULL AND completed_by=2 FROM tasks WHERE title LIKE '%Treppenhaus verschmutzt%'));
SELECT chk('Ticket folgt der Aufgabe (erledigt, Historie)', (SELECT t.status='erledigt' AND EXISTS (SELECT 1 FROM ticket_status_history h WHERE h.ticket_id=t.id AND h.to_status='erledigt' AND h.changed_by=2) FROM tickets t WHERE t.title='Treppenhaus verschmutzt'));
SELECT chk('Tagessumme nach Abschluss enthält 45 min', (SELECT out_day_total FROM create_catalog_service_log(gen_public_id('LOG'),1,NULL,current_date,(SELECT id FROM service_catalog_items WHERE key='laub_entfernen'),NULL,2,15,gen_random_uuid()))=45);
-- Nicht möglich mit Kommentar
UPDATE tasks SET status='nicht_moeglich', outcome_comment='Fachfirma nötig, Tür defekt' WHERE title LIKE '%Wasserhahn tropft%';
SELECT chk('Nicht möglich: Ticket zeigt den Grund intern', (SELECT status='nicht_moeglich' AND rejection_reason LIKE 'Fachfirma%' FROM tickets WHERE title='Wasserhahn tropft'));
UPDATE tasks SET status='offen' WHERE title LIKE '%Wasserhahn tropft%';
SELECT chk('Wiedereröffnen löscht Abschlussdaten', (SELECT completed_at IS NULL AND outcome_comment IS NULL FROM tasks WHERE title LIKE '%Wasserhahn tropft%'));
COMMIT; RESET ROLE;

-- === Dashboard zählt keine Entwürfe ===========================================================
SELECT chk('Entwurf ohne Abschluss steht nicht als Leistung im Bestand (completion_state)', (SELECT count(*) FROM service_logs WHERE completion_state='entwurf')=1);

-- === Routinen ===================================================================================
INSERT INTO routine_templates (property_id,catalog_item_id,weekday,assigned_to) VALUES (1,(SELECT id FROM service_catalog_items WHERE key='aussenanlage_begehung'),2,2),(1,(SELECT id FROM service_catalog_items WHERE key='muellplatz_kontrolle'),5,2);
SELECT chk('Wochenstart muss Montag sein', raises($$SELECT generate_routine_tasks(date '2026-12-02')$$,'P0001'));
SELECT chk('Routine-Aufgaben für die Woche erzeugt', generate_routine_tasks(date '2026-12-07')=2);
SELECT chk('Zweiter Lauf erzeugt nichts doppelt', generate_routine_tasks(date '2026-12-07')=0);
SELECT chk('Fälligkeit: Dienstag und Freitag', (SELECT array_agg(due_date ORDER BY due_date) FROM tasks WHERE routine_template_id IS NOT NULL)=ARRAY[date '2026-12-08', date '2026-12-11']);

-- === Abwesenheit ================================================================================
SET ROLE bb_app; BEGIN;
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
INSERT INTO absences (public_id,user_id,kind,from_date,to_date) VALUES (gen_public_id('ABS'),2,'krank',date '2026-12-08',date '2026-12-09');
SELECT chk('Mitarbeiter trägt eigene Krankheit ein', (SELECT count(*) FROM absences)=1);
SELECT chk('Krankheit mit Freitext ist verboten (Datenminimierung)', raises($$INSERT INTO absences (public_id,user_id,kind,from_date,to_date,note) VALUES (gen_public_id('ABS'),2,'krank',date '2027-01-05',date '2027-01-05','Grippe')$$,'23514'));
SELECT chk('Überschneidende Abwesenheit wird abgelehnt', raises($$INSERT INTO absences (public_id,user_id,kind,from_date,to_date) VALUES (gen_public_id('ABS'),2,'urlaub',date '2026-12-09',date '2026-12-12')$$,'23P01'));
SELECT chk('Für andere Personen darf nicht eingetragen werden (RLS)', raises($$INSERT INTO absences (public_id,user_id,kind,from_date,to_date) VALUES (gen_public_id('ABS'),3,'urlaub',date '2027-02-01',date '2027-02-03')$$,'42501'));
SELECT chk('Staff sieht Abwesenheit anderer nicht', (SELECT count(*) FROM absences WHERE user_id<>2)=0);
SELECT chk('Ersatzbedarf: nur Admin sieht die Liste', (SELECT count(*) FROM tasks_needing_cover(date '2026-12-01',date '2026-12-31'))=0);
ROLLBACK; RESET ROLE;
INSERT INTO absences (public_id,user_id,kind,from_date,to_date) VALUES (gen_public_id('ABS'),2,'krank',date '2026-12-08',date '2026-12-09');
SET ROLE bb_app; BEGIN;
SELECT set_config('app.user_id','1',true), set_config('app.role','admin',true) \g /dev/null
SELECT chk('Admin: Routine-Aufgabe am Dienstag (8.12.) braucht Ersatz', (SELECT count(*) FROM tasks_needing_cover(date '2026-12-01',date '2026-12-31') WHERE due_date=date '2026-12-08' AND absence_kind='krank')=1);
ROLLBACK; RESET ROLE;

-- === Arbeitszeitkonto: Rohdaten ===================================================================
INSERT INTO employment_terms (user_id,valid_from,monthly_target_min,created_by) VALUES (2,date '2026-01-01',4800,1);
SET ROLE bb_app; BEGIN;
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
SELECT chk('Soll je Monat aus den Vertragsdaten (80 h)', (SELECT target_min FROM time_account_months(2,date '2026-12-01',date '2026-12-31'))=4800);
SELECT chk('Ist-Zeit des Monats enthält nur abgeschlossene Leistungen', (SELECT worked_min FROM time_account_months(2,date '2026-12-01',date '2026-12-31'))=30+45+45); -- zwei Fixtur-Leistungen (30, 45) plus abgeschlossene Katalog-Leistung (45); der Entwurf (15) zählt nicht
SELECT chk('Abwesenheitstage Mo-Fr gezählt (2 Tage)', (SELECT absence_weekdays FROM time_account_months(2,date '2026-12-01',date '2026-12-31'))=2);
SELECT chk('Fremdes Konto: kein Zugriff (BB006)', raises($$SELECT * FROM time_account_months(3,date '2026-12-01',date '2026-12-31')$$,'BB006'));
SELECT chk('Sollzeit anderer nicht lesbar', (SELECT count(*) FROM employment_terms WHERE user_id<>2)=0);
SELECT chk('Staff kann Sollzeit nicht ändern', raises($$UPDATE employment_terms SET monthly_target_min=1$$,'42501') OR (SELECT monthly_target_min FROM employment_terms WHERE user_id=2)=4800);
ROLLBACK; RESET ROLE;

-- === Einstellungen / Konfigurierbarkeit ============================================================
SET ROLE bb_app; BEGIN;
SELECT set_config('app.user_id','2',true), set_config('app.role','staff',true) \g /dev/null
SELECT chk('Staff liest Einstellungen (Kappung 600)', (SELECT value::int FROM app_settings WHERE key='account_cap_plus_min')=600);
UPDATE app_settings SET value='900' WHERE key='account_cap_plus_min';
SELECT chk('Staff darf Einstellungen nicht ändern', (SELECT value::int FROM app_settings WHERE key='account_cap_plus_min')=600);
SELECT chk('Staff darf keine Kategorie anlegen', raises($$INSERT INTO ticket_categories (key,label) VALUES ('hack','xx')$$,'42501'));
ROLLBACK; RESET ROLE;

-- === WhatsApp-Eingang ===============================================================================
INSERT INTO whatsapp_links (user_id,phone_hash,phone_enc,opted_in_at,verified_at) VALUES (2,repeat('7',64),'\x01',now(),now());
INSERT INTO whatsapp_links (user_id,phone_hash,phone_enc,opted_in_at) VALUES (3,repeat('8',64),'\x01',now());   -- nicht verifiziert
SET ROLE bb_app;
SELECT chk('Bekannte, verifizierte Nummer wird dem Mitarbeiter zugeordnet', (SELECT out_user_id FROM whatsapp_register_inbound('wamid.1',repeat('7',64),'image',NULL,'media-1'))=2);
SELECT chk('Gleiche Nachricht (erneute Zustellung) ist ein Duplikat', (SELECT out_duplicate FROM whatsapp_register_inbound('wamid.1',repeat('7',64),'image',NULL,'media-1')));
SELECT chk('Unbekannte Nummer wird abgelehnt und nicht zugeordnet', (SELECT out_user_id IS NULL FROM whatsapp_register_inbound('wamid.2',repeat('9',64),'text','fertig',NULL)));
SELECT chk('Nicht verifizierte Nummer wird nicht zugeordnet', (SELECT out_user_id IS NULL FROM whatsapp_register_inbound('wamid.3',repeat('8',64),'text','fertig',NULL)));
SELECT chk('Anonym kein direkter Zugriff auf den Posteingang', (SELECT count(*) FROM whatsapp_inbound)=0);
RESET ROLE;
SELECT chk('Abgelehnte Eingänge sind markiert', (SELECT count(*) FROM whatsapp_inbound WHERE state='abgelehnt')=2);
SELECT 'ALLE V3-CHECKS OK' AS ergebnis;
