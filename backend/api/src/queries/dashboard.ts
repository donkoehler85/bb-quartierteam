// SQL für die Dashboard-Endpunkte (V2-Dokument D.3). Reine Funktionen ohne Datenbankzugriff, daher testbar.
//
// Sichtbarkeit steckt NICHT in diesen Abfragen, sondern in der Row-Level Security (Leistungen: extern nur freigegeben,
// Zeiten: nur mit can_see_times, Fotos: nur freigegeben und mit can_see_photos). Die Abfragen filtern zusätzlich auf
// zugängliche Objekte. Spalten, die extern nie erscheinen dürfen (Namen, Abrechnung), werden von der Route nur für
// interne Rollen überhaupt ausgegeben.

export interface DashFilters {
  property?: string; // public_id des Objekts
  from?: string; // YYYY-MM-DD
  to?: string;
  status?: string; // abgeleiteter Status
}

export interface Built {
  sql: string;
  args: unknown[];
}

const FROM = `
  FROM service_logs s
  JOIN properties p ON p.id = s.property_id
  LEFT JOIN tasks tk ON tk.property_id = s.property_id AND tk.id = s.task_id`;

function where(f: DashFilters, args: unknown[]): string[] {
  const w = ['s.is_current', "s.completion_state = 'abgeschlossen'", 's.property_id IN (SELECT app_accessible_properties())'];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    w.push(sql.replace('?', `$${args.length}`));
  };
  if (f.property) add('p.public_id = ?', f.property);
  if (f.from) add('s.performed_on >= ?::date', f.from);
  if (f.to) add('s.performed_on <= ?::date', f.to);
  // Eine Leistung ohne Aufgabe ist eine ausgeführte Tätigkeit: Status "erledigt"
  if (f.status) add("COALESCE(tk.status, 'erledigt') = ?", f.status);
  return w;
}

export function listQuery(f: DashFilters, internal: boolean, cursor: { date: string; id: number } | null, limit: number): Built {
  const args: unknown[] = [];
  const w = where(f, args);
  if (cursor) {
    args.push(cursor.date, cursor.id);
    w.push(`(s.performed_on, s.id) < ($${args.length - 1}::date, $${args.length}::bigint)`);
  }
  args.push(limit + 1);

  const internalCols = internal
    ? `,
       x.billing_state,
       x.worker_names`
    : '';
  const internalLateral = internal
    ? `,
         CASE WHEN count(DISTINCT te.billing_status) = 1 THEN min(te.billing_status) ELSE 'nicht_bewertet' END AS billing_state,
         -- Mitarbeiter sehen nur eigene Namen, Admins alle
         string_agg(DISTINCT u.display_name, ', ') FILTER (WHERE app_role() = 'admin' OR te.worker_id = app_user_id()) AS worker_names`
    : '';
  const userJoin = internal ? 'LEFT JOIN users u ON u.id = te.worker_id' : '';

  const sql = `
  SELECT s.id, s.public_id, p.public_id AS property_pid, p.name AS property_name,
         s.performed_on::text AS performed_on, s.activity,
         COALESCE(tk.status, 'erledigt') AS status,
         x.minutes, ph.photos${internalCols}
  ${FROM}
  LEFT JOIN LATERAL (
    SELECT sum(te.duration_min)::int AS minutes${internalLateral}
      FROM time_entries te ${userJoin}
     WHERE te.service_log_id = s.id AND te.property_id = s.property_id AND te.is_current
  ) x ON true
  LEFT JOIN LATERAL (
    SELECT COALESCE(json_agg(a.public_id ORDER BY a.id), '[]'::json) AS photos
      FROM (SELECT a2.public_id, a2.id FROM attachments a2
             WHERE a2.service_log_id = s.id AND a2.property_id = s.property_id
               AND a2.processing_state = 'ready' AND a2.deleted_at IS NULL
             ORDER BY a2.id LIMIT 6) a
  ) ph ON true
  WHERE ${w.join(' AND ')}
  ORDER BY s.performed_on DESC, s.id DESC
  LIMIT $${args.length}`;
  return { sql, args };
}

export function summaryQuery(f: DashFilters, internal: boolean): Built {
  const args: unknown[] = [];
  const w = where(f, args);
  const sql = `
  SELECT count(*)::int AS cnt,
         COALESCE(sum(x.minutes), 0)::int AS recorded${internal ? ',\n         COALESCE(sum(x.billable), 0)::int AS billable' : ''}
  ${FROM}
  LEFT JOIN LATERAL (
    SELECT sum(te.duration_min)::int AS minutes,
           sum(te.duration_min) FILTER (WHERE te.billing_status = 'abrechenbar')::int AS billable
      FROM time_entries te
     WHERE te.service_log_id = s.id AND te.property_id = s.property_id AND te.is_current
  ) x ON true
  WHERE ${w.join(' AND ')}`;
  return { sql, args };
}

export const propertiesQuery = `
  SELECT public_id, name FROM properties
   WHERE is_active AND id IN (SELECT app_accessible_properties())
   ORDER BY name`;
