import test from 'node:test';
import assert from 'node:assert/strict';
import { can, canAccessProperty } from '../src/policies.ts';
import type { Actor, Action } from '../src/policies.ts';

const P1 = 1; // eigenes/berechtigtes Objekt
const P2 = 2; // fremdes Objekt

const admin: Actor = { userId: 1, role: 'admin', staffAllProperties: false, staffProperties: new Set(), grants: new Map() };
const staff: Actor = { userId: 2, role: 'staff', staffAllProperties: false, staffProperties: new Set([P1]), grants: new Map() };
const staffAll: Actor = { ...staff, userId: 3, staffAllProperties: true };
const verwalter: Actor = {
  userId: 4,
  role: 'external',
  staffAllProperties: false,
  staffProperties: new Set(),
  grants: new Map([[P1, { role: 'verwalter', canSeePhotos: true, canSeeTimes: true }]]),
};
const beirat: Actor = {
  userId: 5,
  role: 'external',
  staffAllProperties: false,
  staffProperties: new Set(),
  grants: new Map([[P1, { role: 'beirat', canSeePhotos: false, canSeeTimes: false }]]),
};

test('Objektzugriff: Admin alles, Staff nur zugewiesen oder alle, extern nur freigeschaltet', () => {
  assert.equal(canAccessProperty(admin, P2), true);
  assert.equal(canAccessProperty(staff, P1), true);
  assert.equal(canAccessProperty(staff, P2), false);
  assert.equal(canAccessProperty(staffAll, P2), true);
  assert.equal(canAccessProperty(verwalter, P1), true);
  assert.equal(canAccessProperty(verwalter, P2), false);
  assert.equal(canAccessProperty(verwalter, undefined), false);
});

test('Fremdes Objekt: keine einzige objektbezogene Aktion für Staff und extern', () => {
  const actions: Action[] = ['ticket:read', 'ticket:read-raw', 'ticket:update', 'servicelog:create', 'attachment:read', 'time:read'];
  for (const a of [staff, verwalter, beirat]) {
    for (const action of actions) {
      assert.equal(
        can(a, action, { propertyId: P2, externalVisible: true, releaseState: 'released' }),
        false,
        `${a.userId} darf ${action} nicht auf Objekt 2`,
      );
    }
  }
});

test('Extern sieht Tickets nur freigegeben, nie Rohtext oder Kontakt', () => {
  assert.equal(can(verwalter, 'ticket:read', { propertyId: P1, externalVisible: true }), true);
  assert.equal(can(verwalter, 'ticket:read', { propertyId: P1, externalVisible: false }), false);
  assert.equal(can(verwalter, 'ticket:read', { propertyId: P1 }), false);
  assert.equal(can(verwalter, 'ticket:read-raw', { propertyId: P1, externalVisible: true }), false);
  assert.equal(can(verwalter, 'ticket:read-contact', { propertyId: P1 }), false);
  assert.equal(can(beirat, 'ticket:read-contact', { propertyId: P1 }), false);
});

test('Extern: keine Schreibrechte', () => {
  for (const a of [verwalter, beirat]) {
    for (const action of ['ticket:create', 'ticket:update', 'ticket:transition', 'task:write', 'servicelog:create'] as Action[]) {
      assert.equal(can(a, action, { propertyId: P1 }), false, action);
    }
  }
});

test('Leistungen, Zeiten und Fotos: nur freigegeben und je nach Grant', () => {
  assert.equal(can(verwalter, 'servicelog:read', { propertyId: P1, releaseState: 'released' }), true);
  assert.equal(can(verwalter, 'servicelog:read', { propertyId: P1, releaseState: 'internal' }), false);
  assert.equal(can(verwalter, 'time:read', { propertyId: P1, releaseState: 'released' }), true);
  assert.equal(can(beirat, 'time:read', { propertyId: P1, releaseState: 'released' }), false);
  assert.equal(can(verwalter, 'attachment:read', { propertyId: P1, releaseState: 'released' }), true);
  assert.equal(can(verwalter, 'attachment:read', { propertyId: P1, releaseState: 'review' }), false);
  assert.equal(can(beirat, 'attachment:read', { propertyId: P1, releaseState: 'released' }), false);
});

test('Mitarbeiternamen bei Zeiten: extern nie, Staff nur eigene, Admin immer', () => {
  assert.equal(can(verwalter, 'time:read-worker-names', { propertyId: P1, ownRecord: false }), false);
  assert.equal(can(staff, 'time:read-worker-names', { propertyId: P1, ownRecord: false }), false);
  assert.equal(can(staff, 'time:read-worker-names', { propertyId: P1, ownRecord: true }), true);
  assert.equal(can(admin, 'time:read-worker-names', { propertyId: P1 }), true);
});

test('Staff: bearbeiten auf zugewiesenem Objekt, aber keine Admin-Aktionen', () => {
  for (const action of ['ticket:read', 'ticket:update', 'ticket:transition', 'ticket:read-contact', 'servicelog:create'] as Action[]) {
    assert.equal(can(staff, action, { propertyId: P1 }), true, action);
  }
  for (const action of ['servicelog:release', 'attachment:release', 'billing:set', 'export:tenant', 'admin:manage', 'audit:read'] as Action[]) {
    assert.equal(can(staff, action, { propertyId: P1 }), false, action);
  }
  assert.equal(can(staff, 'servicelog:propose-release', { propertyId: P1 }), true);
});

test('Korrektur: Staff nur eigene Erfassung, Admin alle', () => {
  assert.equal(can(staff, 'servicelog:correct', { propertyId: P1, ownRecord: true }), true);
  assert.equal(can(staff, 'servicelog:correct', { propertyId: P1, ownRecord: false }), false);
  assert.equal(can(admin, 'servicelog:correct', { propertyId: P1, ownRecord: false }), true);
});

test('Admin-Aktionen sind ausschließlich Admin, auch ohne Objektbezug', () => {
  for (const action of ['admin:manage', 'audit:read', 'billing:set', 'export:tenant'] as Action[]) {
    assert.equal(can(admin, action), true, action);
    assert.equal(can(staffAll, action), false, action);
    assert.equal(can(verwalter, action), false, action);
  }
});

test('Export pro Objekt: Verwalter ja (nur freigegebene Daten), Beirat nein', () => {
  assert.equal(can(verwalter, 'export:property', { propertyId: P1 }), true);
  assert.equal(can(verwalter, 'export:property', { propertyId: P2 }), false);
  assert.equal(can(beirat, 'export:property', { propertyId: P1 }), false);
});
