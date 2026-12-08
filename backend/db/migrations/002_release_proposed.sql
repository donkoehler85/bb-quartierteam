-- Mitarbeiter dürfen eine Freigabe nur VORSCHLAGEN (Berechtigungsmatrix, offene Entscheidung O5/O7).
-- Freigeben (released) darf ausschließlich ein Admin. Extern sichtbar ist weiterhin nur 'released'.
ALTER TABLE service_logs DROP CONSTRAINT service_logs_release_state_check;
ALTER TABLE service_logs ADD CONSTRAINT service_logs_release_state_check
  CHECK (release_state IN ('internal','proposed','released'));

-- Eine freigegebene Leistung braucht Freigeber und Zeitpunkt (nachvollziehbar, auch bei Direktzugriff auf die Datenbank)
ALTER TABLE service_logs ADD CONSTRAINT released_needs_actor
  CHECK (release_state <> 'released' OR (released_by IS NOT NULL AND released_at IS NOT NULL));

-- Pro Leistung höchstens eine aktuelle Fassung je Korrekturkette
CREATE UNIQUE INDEX service_logs_one_current_per_chain ON service_logs (supersedes_id) WHERE is_current AND supersedes_id IS NOT NULL;

-- Dashboard: Suche über (Datum, id) für Cursor-Paginierung
CREATE INDEX service_logs_cursor_idx ON service_logs (performed_on DESC, id DESC) WHERE is_current;
