import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate, emptyDrive } from '../js/store.js';
import {
  snapshot, stamp, touchAll, payloadOf, applyPayload, mergePayloads, runSync, SyncError,
  appsScript, validUrl, makeKey, httpTransport,
} from '../js/sync.js';
import { makeGoogle, loadScript, scriptTransport } from './gas-mock.js';

const KEY = 'K7Q2M-9XTRV-4HPNC-WD3FA';

function setup() {
  const g = makeGoogle();
  const script = loadScript(appsScript(KEY), g.env);
  return { g, script, call: scriptTransport(script, KEY) };
}

// Ein Gerät, das sich verhält wie die App (persist + syncDrive)
function device(data = {}) {
  const dev = { state: migrate(data) };
  touchAll(dev.state, 1);
  dev.state.settings.drive = { ...emptyDrive(), url: 'x', key: KEY, dirty: true };
  dev.snap = snapshot(dev.state);
  return dev;
}
function edit(dev, fn, now) {
  fn(dev.state);
  if (stamp(dev.state, dev.snap, now)) { dev.snap = snapshot(dev.state); dev.state.settings.drive.dirty = true; }
}
async function sync(dev, call) {
  const d = dev.state.settings.drive;
  const res = await runSync({ local: payloadOf(dev.state), rev: d.rev, dirty: d.dirty }, call);
  if (res.payload) { dev.state = applyPayload(dev.state, res.payload); dev.snap = snapshot(dev.state); }
  Object.assign(dev.state.settings.drive, { rev: res.rev, dirty: false });
  return res;
}
const v = (id, date, diseases = ['tetanus']) => ({ id, date, productId: 'td', diseases });
const ids = (dev) => dev.state.vaccinations.map((x) => x.id).sort();
const storedFile = (g) => g.root.folders.find((f) => f.name === 'Impfbuch').files.find((f) => f.name === 'Impfbuch-Daten.json');

test('Drive: Änderungen, Bearbeitungen und Löschungen werden erkannt', () => {
  const s = migrate({ vaccinations: [v('a', '2020-01-01'), v('b', '2021-01-01')] });
  const snap = snapshot(s);
  assert.equal(stamp(s, snap, 5), false, 'nichts geändert');
  s.vaccinations = [{ ...v('a', '2020-01-02') }];
  s.profile.name = 'Test';
  assert.equal(stamp(s, snap, 7), true);
  assert.equal(s.vaccinations[0].u, 7);
  assert.equal(s.deleted.b, 7);
  assert.equal(s.metaAt, 7);
});

test('Drive: Zusammenführen – Neueres gewinnt, Gelöschtes bleibt gelöscht', () => {
  const a = { metaAt: 10, profile: { name: 'A' }, overrides: {}, leadDays: 30, vaccinations: [{ ...v('x', '2020-01-01'), u: 5 }, { ...v('y', '2020-01-01'), u: 5 }], trips: [], deleted: {} };
  const b = { metaAt: 20, profile: { name: 'B' }, overrides: {}, leadDays: 14, vaccinations: [{ ...v('x', '2020-02-02'), u: 9 }, { ...v('z', '2020-01-01'), u: 3 }], trips: [], deleted: { y: 8 } };
  const m = mergePayloads(a, b);
  assert.equal(m.profile.name, 'B');
  assert.equal(m.leadDays, 14);
  assert.deepEqual(m.vaccinations.map((x) => x.id).sort(), ['x', 'z']);
  assert.equal(m.vaccinations.find((x) => x.id === 'x').date, '2020-02-02');
});

test('Drive: zwei Geräte gleichen über das Google-Skript ab', async () => {
  const { g, call } = setup();
  const iphone = device({ profile: { birthdate: '1990-05-01' }, vaccinations: [v('a', '2016-12-05'), v('b', '2020-01-01', ['fsme'])] });
  await sync(iphone, call);
  const saved = JSON.parse(storedFile(g).content);
  assert.equal(saved.data.vaccinations.length, 2);
  assert.equal(JSON.stringify(saved).includes(KEY), false, 'Schlüssel wird nicht in Drive gespeichert');
  assert.equal('drive' in saved.data, false);

  // Neues, leeres Gerät verbindet sich
  const ipad = { state: migrate({}) };
  ipad.state.settings.drive = { ...emptyDrive(), url: 'x', key: KEY, dirty: false };
  ipad.snap = snapshot(ipad.state);
  const r = await sync(ipad, call);
  assert.ok(r.payload);
  assert.deepEqual(ids(ipad), ['a', 'b']);
  assert.equal(ipad.state.profile.birthdate, '1990-05-01');

  // Gleichzeitig: iPad löscht b und fügt c hinzu, iPhone ändert das Profil
  edit(ipad, (s) => { s.vaccinations = s.vaccinations.filter((x) => x.id !== 'b'); s.vaccinations.push(v('c', '2026-12-01', ['flu'])); }, 100);
  edit(iphone, (s) => { s.profile.healthcare = true; }, 101);
  await sync(ipad, call);
  await sync(iphone, call); // muss zusammenführen
  await sync(ipad, call);
  for (const dev of [iphone, ipad]) {
    assert.deepEqual(ids(dev), ['a', 'c']);
    assert.equal(dev.state.profile.healthcare, true);
  }
});

test('Drive: falscher Schlüssel wird abgewiesen', async () => {
  const { script } = setup();
  await assert.rejects(
    runSync({ local: payloadOf(migrate({})), rev: null, dirty: true }, scriptTransport(script, 'FALSCH')),
    (e) => e instanceof SyncError && e.code === 'key',
  );
});

test('Drive: Konflikt (anderes Gerät war schneller) wird gelöst', async () => {
  const { call } = setup();
  const a = device({ vaccinations: [v('a', '2016-12-05')] });
  await sync(a, call);
  const b = device({});
  b.state.settings.drive.dirty = false;
  await sync(b, call);
  edit(a, (s) => s.vaccinations.push(v('x', '2025-01-01')), 50);
  edit(b, (s) => s.vaccinations.push(v('y', '2025-02-02')), 51);
  // Gerät b schreibt genau zwischen Laden und Speichern von a
  let injected = false;
  const racing = async (body) => {
    if (body.action === 'put' && !injected) { injected = true; await sync(b, call); }
    return call(body);
  };
  await sync(a, racing);
  await sync(b, call);
  assert.deepEqual(ids(a), ['a', 'x', 'y']);
  assert.deepEqual(ids(b), ['a', 'x', 'y']);
});

test('Drive: tägliche Backups, höchstens 30', async () => {
  let day = 1;
  const g = makeGoogle({ today: () => `2026-01-${String(day).padStart(2, '0')}` });
  const call = scriptTransport(loadScript(appsScript(KEY), g.env), KEY);
  const dev = device({ vaccinations: [v('a', '2016-12-05')] });
  for (day = 1; day <= 31; day++) {
    edit(dev, (s) => { s.vaccinations[0].note = `Tag ${day}`; }, day * 10);
    await sync(dev, call);
    await sync(dev, call); // zweimal am selben Tag → eine Datei
  }
  const backups = g.root.folders[0].folders.find((f) => f.name === 'Backups').files.filter((f) => !f.trashed);
  assert.equal(backups.length, 30);
  assert.equal(backups.some((f) => f.name === 'Impfbuch-Backup-2026-01-01.json'), false);
  assert.match(JSON.parse(backups.find((f) => f.name.endsWith('01-31.json')).content).data.vaccinations[0].note, /Tag 31/);
});

test('Drive: Adresse, Schlüssel und Fehlermeldungen', async () => {
  assert.ok(validUrl('https://script.google.com/macros/s/AKfycbx1234567890abcdefghijklmnop/exec'));
  assert.ok(validUrl('https://script.google.com/a/macros/firma.de/s/AKfycbx1234567890abcdefghijklmnop/exec'));
  assert.ok(!validUrl('https://script.google.com/macros/s/AKfycbx1234567890abcdefghijklmnop/dev'));
  assert.ok(!validUrl('https://example.com/macros/s/AKfycbx1234567890abcdefghijklmnop/exec'));
  assert.match(makeKey(), /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  const html = httpTransport('u', KEY, async () => ({ ok: true, text: async () => '<html>Anmelden</html>' }));
  await assert.rejects(html({ action: 'get' }), (e) => e.code === 'answer');
  const down = httpTransport('u', KEY, async () => { throw new TypeError('Load failed'); });
  await assert.rejects(down({ action: 'get' }), (e) => e.code === 'network');
});
