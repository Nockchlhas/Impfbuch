import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { emptyState, normalizeInvoice, migrate } from '../rechnungen/js/model.js';
import { makeSnapshot, stamp, merge, canon, parseCode, makeCode, isScriptUrl, makeKey } from '../rechnungen/js/sync.js';

const require = createRequire(import.meta.url);
const { createGas } = require('./helpers/gas-mock.cjs');

const KEY = 'K'.repeat(43);
const URL = 'https://script.google.com/macros/s/AKfycbx1234567890abcdefghijklmnop/exec';
const inv = (id, extra = {}) => normalizeInvoice({ id, provider: 'Hausarzt', date: '2026-12-01', amount: 1000, paid: true, ...extra });

// ------------------------------------------------------------ Google-Skript

test('Skript: erstes Verbinden merkt sich den Schlüssel, fremde Schlüssel werden abgewiesen', () => {
  const g = createGas();
  assert.equal(JSON.parse(g.get()).ok, true);
  assert.equal(g.call({ k: KEY, op: 'get' }).error, 'not-initialized');
  const init = g.call({ k: KEY, op: 'init' });
  assert.equal(init.ok, true);
  assert.match(init.folderUrl, /drive\.google\.com/);
  assert.equal(g.call({ k: 'X'.repeat(43), op: 'get' }).error, 'auth');
  assert.equal(g.call({ k: 'X'.repeat(43), op: 'init' }).error, 'auth'); // zweites „erstes Gerät“ kann nicht übernehmen
  assert.equal(g.call({ k: 'kurz', op: 'get' }).error, 'auth');
  assert.equal(JSON.parse(g.post('kein json')).error, 'format');
});

test('Skript: Daten speichern mit Versionszähler und Konflikterkennung', () => {
  const g = createGas();
  g.call({ k: KEY, op: 'init' });
  assert.deepEqual(g.call({ k: KEY, op: 'get' }), { ok: true, rev: 0, state: null });
  assert.equal(g.call({ k: KEY, op: 'put', baseRev: 0, state: { invoices: [{ id: 'a', note: 'Ärztin – 25,64 €' }] } }).rev, 1);
  const r = g.call({ k: KEY, op: 'get' });
  assert.equal(r.rev, 1);
  assert.equal(r.state.invoices[0].note, 'Ärztin – 25,64 €');
  assert.equal(g.call({ k: KEY, op: 'put', baseRev: 0, state: {} }).error, 'conflict');
  const data = g.files().find((f) => f.name === 'arztrechnungen-daten.json');
  assert.equal(g.pathOf(data), 'Arztrechnungen');
});

test('Skript: Belege landen als Datei in Belege/<Jahr>, lassen sich laden und löschen', () => {
  const g = createGas();
  g.call({ k: KEY, op: 'init' });
  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0x80, 0x7f]);
  const put = g.call({ k: KEY, op: 'putFile', id: 'f1', name: '2026-12-02 Hausarzt 25,64 €.pdf', year: '2026', type: 'application/pdf', data: bytes.toString('base64') });
  assert.equal(put.ok, true);
  assert.equal(g.call({ k: KEY, op: 'putFile', id: 'f1', name: 'x', data: 'AA==' }).existed, true);
  assert.deepEqual(g.call({ k: KEY, op: 'files' }).ids, ['f1']);
  const f = g.files().find((x) => x.name.startsWith('2026-12-02'));
  assert.equal(g.pathOf(f), 'Arztrechnungen/Belege/2026');
  const got = g.call({ k: KEY, op: 'getFile', id: 'f1' });
  assert.equal(got.type, 'application/pdf');
  assert.deepEqual(Buffer.from(got.data, 'base64'), bytes);
  assert.equal(g.call({ k: KEY, op: 'delFile', id: 'f1' }).ok, true);
  assert.equal(f.isTrashed(), true);
  assert.deepEqual(g.call({ k: KEY, op: 'files' }).ids, []);
  assert.equal(g.call({ k: KEY, op: 'getFile', id: 'f1' }).error, 'missing');
});

test('Skript: gelöschter Ordner wird neu angelegt', () => {
  const g = createGas();
  g.call({ k: KEY, op: 'init' });
  const folder = [...g.items.values()].find((x) => x.name === 'Arztrechnungen');
  folder.trashed = true;
  assert.equal(g.call({ k: KEY, op: 'ping' }).ok, true);
  assert.equal([...g.items.values()].filter((x) => x.name === 'Arztrechnungen' && !x.trashed).length, 1);
});

// ------------------------------------------------------------ Zusammenführen

test('Änderungen bekommen Zeitstempel, Löschungen Grabsteine', () => {
  const s = emptyState();
  s.invoices = [inv('a'), inv('b')];
  let snap = makeSnapshot(s);
  s.invoices[0].note = 'geändert';
  s.invoices = s.invoices.filter((i) => i.id !== 'b');
  s.settings.bhRate = 70;
  stamp(s, snap, 1000);
  assert.equal(s.invoices[0].updatedAt, 1000);
  assert.equal(s.deleted.b, 1000);
  assert.equal(s.settings.updatedAt, 1000);
  snap = makeSnapshot(s);
  stamp(s, snap, 2000); // nichts geändert
  assert.equal(s.invoices[0].updatedAt, 1000);
});

test('Zwei Geräte: neuere Änderung je Rechnung gewinnt, Löschen kommt überall an', () => {
  const a = emptyState(), b = emptyState();
  a.invoices = [inv('x', { note: 'alt', updatedAt: 100 }), inv('y', { updatedAt: 100 }), inv('z', { updatedAt: 100 })];
  b.invoices = [inv('x', { note: 'neu', updatedAt: 200 }), inv('y', { updatedAt: 100 }), inv('w', { updatedAt: 150 })];
  b.deleted = { z: 180 };
  a.settings.updatedAt = 300; a.settings.bhRate = 70;
  b.settings.updatedAt = 250; b.settings.bhRate = 50;
  const m = merge(a, b);
  assert.deepEqual(m.invoices.map((i) => i.id), ['w', 'x', 'y']);
  assert.equal(m.invoices.find((i) => i.id === 'x').note, 'neu');
  assert.equal(m.settings.bhRate, 70);
  // Reihenfolge egal: beide Richtungen ergeben dasselbe
  assert.equal(canon(merge(a, b)), canon(merge(b, a)));
  // Nach dem Löschen neu angelegte (z. B. wiederhergestellte) Rechnung bleibt
  const c = emptyState();
  c.invoices = [inv('z', { updatedAt: 500 })];
  assert.ok(merge(c, b).invoices.some((i) => i.id === 'z'));
});

test('Gespeicherter Stand aus Drive übersteht migrate und vergleicht gleich', () => {
  const s = emptyState();
  s.invoices = [inv('a', { updatedAt: 5 })];
  s.deleted = { q: 3 };
  const roundtrip = migrate(JSON.parse(JSON.stringify(s)));
  assert.equal(canon(roundtrip), canon(s));
  assert.equal(canon(merge(s, roundtrip)), canon(s));
});

test('Verbindungscode und Web-App-URL werden geprüft', () => {
  assert.equal(isScriptUrl(URL), true);
  assert.equal(isScriptUrl('https://example.com/macros/s/abc/exec'), false);
  assert.equal(isScriptUrl(URL.replace('/exec', '/dev')), false);
  const code = makeCode({ url: URL, key: KEY });
  assert.deepEqual(parseCode(` ${code}\n`), { url: URL, key: KEY });
  assert.equal(parseCode(URL), null);
  assert.equal(parseCode(`${URL}#kurz`), null);
  const k = makeKey(new Uint8Array(32).map((_, i) => i * 37));
  assert.match(k, /^[A-Za-z0-9_-]{32}$/);
});
