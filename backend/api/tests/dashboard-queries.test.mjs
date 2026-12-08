// Integrationstest der Dashboard-Abfragen gegen echtes PostgreSQL (nach migrations/001+002 und tests/rls.sql).
// Ausführung: PGHOST=… PGPORT=… PGUSER=… PGDATABASE=… node --experimental-strip-types tests/dashboard-queries.test.mjs
// Läuft als eingeschränkte Rolle bb_app mit gesetztem Kontext, genau wie withActor() in der API.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { listQuery, summaryQuery, propertiesQuery } from '../src/queries/dashboard.ts';

const ACTORS = {
  admin: { id: 1, role: 'admin', internal: true },
  staff1: { id: 2, role: 'staff', internal: true }, // nur Objekt 1
  staff2: { id: 3, role: 'staff', internal: true }, // alle Objekte
  verwalter: { id: 4, role: 'external', internal: false }, // Fotos ja, Zeiten ja
  beirat: { id: 5, role: 'external', internal: false }, // Fotos nein, Zeiten nein
  abgelaufen: { id: 6, role: 'external', internal: false },
};
const P1 = 'PRP00000000000000000000A1';

function run(actor, built, bindArgs = built.args) {
  const wrapped = `SELECT coalesce(json_agg(t), '[]'::json) FROM (${built.sql}) t`;
  const script = [
    'SET ROLE bb_app;',
    'BEGIN;',
    `SELECT set_config('app.user_id','${actor.id}',true), set_config('app.role','${actor.role}',true) \\g /dev/null`,
    `${wrapped}\n\\bind ${bindArgs.map((a) => `'${String(a).replaceAll("'", "''")}'`).join(' ')} \\g`,
    'COMMIT;',
  ].join('\n');
  const r = spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: script, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}\n${script}`);
  return JSON.parse(r.stdout.trim());
}
const list = (a, f = {}, internal = a.internal, cursor = null, limit = 10) => run(a, listQuery(f, internal, cursor, limit));
const sum = (a, f = {}) => run(a, summaryQuery(f, a.internal))[0];
let n = 0;
const ok = (m) => console.log(`ok  ${++n} ${m}`);
const pids = (rows) => rows.map((r) => r.public_id.trim()).sort();

// ---- Admin -------------------------------------------------------------------------
let r = list(ACTORS.admin);
assert.deepEqual(pids(r), ['LOG00000000000000000000L1', 'LOG00000000000000000000L2', 'LOG00000000000000000000L3']);
ok('Admin sieht alle 3 Leistungen');
const l1 = r.find((x) => x.public_id.trim().endsWith('L1'));
const l3 = r.find((x) => x.public_id.trim().endsWith('L3'));
assert.equal(l1.minutes, 30);
assert.equal(l1.status, 'erledigt'); // Aufgabe 1 ist erledigt
assert.equal(l1.billing_state, 'nicht_bewertet');
assert.equal(l1.worker_names, 'Staff1');
ok('Admin: Dauer, Status der Aufgabe, Abrechnungsstatus und Mitarbeitername');
assert.deepEqual(l1.photos.map((p) => p.trim()).sort(), ['ATT00000000000000000000F1', 'ATT00000000000000000000F2']);
ok('Admin: Fotos F1 und F2, aber nicht F3 (in Verarbeitung)');
assert.equal(l3.minutes, null);
ok('Leistung ohne Zeiteintrag liefert Dauer null, nicht 0');
assert.equal(r.find((x) => x.public_id.trim().endsWith('L2')).status, 'erledigt');
ok('Leistung ohne Aufgabe gilt als "erledigt"');

// ---- Mitarbeiter -------------------------------------------------------------------
r = list(ACTORS.staff1);
assert.deepEqual(pids(r), ['LOG00000000000000000000L1', 'LOG00000000000000000000L2']);
ok('Staff1 (nur Objekt 1) sieht L3 von Objekt 3 nicht');
assert.equal(r.find((x) => x.public_id.trim().endsWith('L1')).worker_names, 'Staff1');
ok('Staff1 sieht den eigenen Namen bei den eigenen Zeiteinträgen');
r = list(ACTORS.staff2);
assert.equal(r.length, 3);
assert.ok(r.every((x) => x.worker_names === null));
ok('Staff2 sieht fremde Mitarbeiternamen nicht (Namen nur für eigene Einträge)');
assert.equal(r.find((x) => x.public_id.trim().endsWith('L1')).minutes, 30);
ok('Staff2 sieht die Dauer fremder Einträge, aber nicht den Namen');

// ---- Extern ------------------------------------------------------------------------
r = list(ACTORS.verwalter);
assert.deepEqual(pids(r), ['LOG00000000000000000000L1']);
ok('Verwalter sieht nur die freigegebene Leistung seines Objekts');
assert.equal(r[0].minutes, 30);
assert.deepEqual(r[0].photos.map((p) => p.trim()), ['ATT00000000000000000000F1']);
ok('Verwalter: Dauer sichtbar, nur das freigegebene Foto (nicht F2 intern, nicht F3 in Verarbeitung)');
assert.ok(!('billing_state' in r[0]) && !('worker_names' in r[0]));
ok('Externe Abfrage enthält die Spalten Abrechnung und Mitarbeiter gar nicht');
r = list(ACTORS.beirat);
assert.equal(r.length, 1);
assert.equal(r[0].minutes, null);
assert.deepEqual(r[0].photos, []);
ok('Beirat: Leistung sichtbar, Dauer null (keine Zeitfreigabe), keine Fotos (keine Fotofreigabe)');
assert.equal(list(ACTORS.abgelaufen).length, 0);
ok('Abgelaufenes Recht: leere Liste');

// ---- Filter, Paginierung, Summen -------------------------------------------------------
assert.equal(list(ACTORS.admin, { property: P1 }).length, 2);
ok('Filter nach Objekt');
assert.equal(list(ACTORS.admin, { status: 'erledigt' }).length, 3);
assert.equal(list(ACTORS.admin, { status: 'offen' }).length, 0);
ok('Filter nach abgeleitetem Status');
const today = new Date().toLocaleDateString('sv-SE'); // lokales Datum wie current_date der Datenbank (nicht UTC)
assert.equal(list(ACTORS.admin, { from: today }).length, 0);
assert.equal(list(ACTORS.admin, { to: today }).length, 3);
ok('Filter nach Zeitraum');
assert.equal(list(ACTORS.admin, { property: "x' OR '1'='1" }).length, 0);
ok('Eingeschleuste SQL-Zeichen im Filter bleiben wirkungslos (parametrisiert)');

const seen = [];
let cursor = null;
for (let i = 0; i < 5; i++) {
  const page = list(ACTORS.admin, {}, true, cursor, 1); // limit 1 => liefert bis zu 2 Zeilen (eine Zeile Vorschau)
  seen.push(page[0].id);
  if (page.length < 2) break;
  cursor = { date: page[0].performed_on, id: page[0].id };
}
assert.equal(new Set(seen).size, 3);
ok('Cursor-Paginierung: drei Seiten, keine doppelten und keine fehlenden Einträge');

let s = sum(ACTORS.admin);
assert.deepEqual([s.cnt, s.recorded, s.billable], [3, 75, 0]);
ok('Summe Admin: 3 Leistungen, 75 min erfasst, 0 min abrechenbar (erfasst ≠ abrechenbar)');
s = sum(ACTORS.verwalter);
assert.deepEqual([s.cnt, s.recorded], [1, 30]);
assert.ok(!('billable' in s));
ok('Summe Verwalter: nur freigegebene, ohne abrechenbare Zeit');
s = sum(ACTORS.beirat);
assert.deepEqual([s.cnt, s.recorded], [1, 0]);
ok('Summe Beirat: Anzahl ja, erfasste Zeit 0 (Zeiten nicht freigegeben)');

const props = run(ACTORS.verwalter, { sql: propertiesQuery, args: [] });
assert.deepEqual(props.map((p) => p.public_id.trim()), [P1]);
assert.equal(run(ACTORS.admin, { sql: propertiesQuery, args: [] }).length, 3);
ok('Objektliste: Verwalter nur sein Objekt, Admin alle');

console.log(`\nDASHBOARD-ABFRAGEN OK (${n} Prüfgruppen)`);
