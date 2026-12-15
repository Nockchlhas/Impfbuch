// Tests zu den gemeldeten Fehlern (GitHub-Issues #3–#7)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeContext, evaluateAll, evaluateTrip, buildReminders } from '../js/rules.js';
import { buildICS } from '../js/ics.js';
import { emptyState, load, loadChecked, save, unblockSaving } from '../js/store.js';
import { parseImport } from '../js/importer.js';

const v = (date, productId, diseases) => ({ id: date + productId, date, productId, diseases });
function state(profile = {}, vaccinations = []) {
  const s = emptyState();
  s.profile = { ...s.profile, birthdate: '1990-05-10', ...profile };
  s.vaccinations = vaccinations;
  return s;
}
const run = (s, today) => evaluateAll(makeContext(s, today));

// ---------------------------------------------------------------- #7 / #4: Import

test('#7 Import: leerer oder unlesbarer Eintrag stürzt nicht ab', () => {
  const res = parseImport('{"impfbuch":"import","vaccinations":[null,"Text",[],{"date":"05.12.2016","name":"Boostrix Polio"}]}', [], '2026-12-15');
  assert.equal(res.error, null);
  assert.equal(res.items.length, 4);
  assert.deepEqual(res.items.map((i) => i.ok), [false, false, false, true]);
  assert.ok(res.items[0].issues.includes('Eintrag unlesbar'));
});

test('#4 Import: unsichere Namen werden nicht geraten', () => {
  const one = (name) => parseImport(JSON.stringify({ vaccinations: [{ date: '01.01.2020', name }] }), [], '2026-12-15').items[0];
  for (const name of ['Hep A', 'Hepatitis', 'Meningokokken']) {
    const i = one(name);
    assert.equal(i.ok, false, name);
    assert.equal(i.productId, null, name);
    assert.match(i.issues[0], /nicht eindeutig|nicht erkannt/);
  }
  // Sichere Namen funktionieren weiter
  assert.equal(one('Boostrix Polio').productId, 'tdap-ipv');
  assert.equal(one('Comirnaty').ok, true);
  // Mit angegebenen Krankheiten bleibt der Eintrag importierbar
  const d = parseImport(JSON.stringify({ vaccinations: [{ date: '01.01.2020', name: 'Hep A', diseases: ['hepa'] }] }), [], '2026-12-15').items[0];
  assert.equal(d.ok, true);
  assert.deepEqual(d.diseases, ['hepa']);
});

// ---------------------------------------------------------------- #5: Mindestabstände

test('#5 HPV: 2 Dosen nur mit 5 Monaten Abstand', () => {
  const today = '2026-12-15';
  const p = { birthdate: '2014-03-01' };
  const kurz = run(state(p, [v('2026-06-01', 'hpv', ['hpv']), v('2026-06-08', 'hpv', ['hpv'])]), today).hpv;
  assert.equal(kurz.status, 'incomplete');
  assert.match(kurz.headline, /^2 von 3 Dosen/);
  assert.ok(kurz.nextDue);
  const ok = run(state(p, [v('2026-01-01', 'hpv', ['hpv']), v('2026-07-01', 'hpv', ['hpv'])]), today).hpv;
  assert.equal(ok.status, 'ok');
  const drei = run(state(p, [v('2026-06-01', 'hpv', ['hpv']), v('2026-06-08', 'hpv', ['hpv']), v('2026-12-01', 'hpv', ['hpv'])]), today).hpv;
  assert.equal(drei.status, 'ok');
});

test('#5 Hepatitis A: Mindestabstand, auch im Reise-Check', () => {
  const today = '2026-12-15';
  const trip = { id: 't', countries: ['TH'], start: '2027-09-01', end: '2027-09-20' };
  const hepa = (s) => evaluateTrip(trip, makeContext(s, today)).items.find((i) => i.id === 'hepa');

  const gleicherTag = state({}, [v('2026-12-01', 'havrix', ['hepa']), v('2026-12-01', 'havrix', ['hepa'])]);
  assert.equal(run(gleicherTag, today).hepa.status, 'incomplete');
  assert.ok(run(gleicherTag, today).hepa.nextDue >= '2027-06-01', 'weitere Dosis erst nach 6 Monaten');
  // Reise-Check: nur Schutz durch 1 Dosis mit Hinweis auf die Folgedosis, nicht „vollständig“
  assert.match(hepa(gleicherTag).text, /Geschützt durch 1\. Dosis – Folgedosis ab/);
  assert.ok(!/Vollständig|Grundimmunisierung/.test(hepa(gleicherTag).text));
  assert.ok(!/Vollständig/.test(run(gleicherTag, today).hepa.headline));

  const normal = state({}, [v('2026-01-01', 'havrix', ['hepa']), v('2026-08-01', 'havrix', ['hepa'])]);
  assert.equal(run(normal, today).hepa.status, 'ok');
  assert.match(run(normal, today).hepa.headline, /Vollständig/);
  assert.equal(hepa(normal).state, 'ok');

  // Twinrix im Schema 0-1-6 Monate ist vollständig
  const twin = state({}, [v('2026-01-01', 'twinrix', ['hepa', 'hepb']), v('2026-02-01', 'twinrix', ['hepa', 'hepb']), v('2026-07-01', 'twinrix', ['hepa', 'hepb'])]);
  assert.equal(run(twin, today).hepa.status, 'ok');
});

// ---------------------------------------------------------------- #6: Kalender-Kennung

test('#6 Kalender: Termin-Kennung bleibt gleich, wenn sich der Inhalt am selben Tag ändert', () => {
  const today = '2026-11-20';
  const base = [v('2016-12-01', 'tdap', ['tetanus', 'diphtherie', 'pertussis'])];
  const before = buildReminders(state({}, base), today);
  const tdBefore = before.find((r) => r.date === '2026-12-01' && r.ids.includes('tetanus'));
  assert.ok(tdBefore, 'Td-Termin vorhanden');
  // Zusätzliche Impfung erledigt (z. B. Grippe): anderer Inhalt, Termin am selben Tag
  const flu = state({}, [...base, v('2026-11-01', 'flu', ['influenza'])]);
  const after = buildReminders(flu, today);
  const tdAfter = after.find((r) => r.date === '2026-12-01' && r.ids.includes('tetanus'));
  assert.equal(tdAfter.uid, tdBefore.uid);
  // Keine Kennung doppelt, keine zusammengesetzten Kennungen
  const uids = after.map((r) => r.uid);
  assert.equal(new Set(uids).size, uids.length);
  // ICS: eine Fassung (SEQUENCE) pro Termin, gleiche UID wie zuvor
  const ics = buildICS(after, { leadDays: 30, today });
  assert.ok(tdAfter.uid.includes('2026-12-01'));
  assert.match(ics, new RegExp(`UID:${tdBefore.uid}@impfbuch\\.app`));
  const uidsInIcs = ics.match(/^UID:.*$/gm);
  assert.equal(new Set(uidsInIcs).size, uidsInIcs.length, 'keine doppelte UID im Kalender');
  assert.match(ics, /SEQUENCE:\d+/);
});

// ---------------------------------------------------------------- #3: Beschädigte Daten

function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, val) => { m.set(k, String(val)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const copies = () => [...globalThis.localStorage.m.entries()].filter(([k]) => k.startsWith('impfbuch.v1.corrupt')).map(([, val]) => val);

test('#3 Beschädigte Daten: Rohstand gesichert, Speichern gesperrt', () => {
  const good = JSON.stringify({ ...emptyState(), vaccinations: [v('2016-12-01', 'td', ['tetanus'])] });
  for (const broken of [good.slice(0, 40), 'null', '"text"', '[1,2]']) {
    globalThis.localStorage = fakeStorage({ 'impfbuch.v1': broken });
    const r = loadChecked();
    assert.ok(r.problem, broken);
    assert.equal(r.state.vaccinations.length, 0);
    assert.equal(save(r.state), false, 'Speichern muss gesperrt sein');
    assert.equal(localStorage.getItem('impfbuch.v1'), broken, 'Original bleibt unangetastet');
    assert.deepEqual(copies(), [broken], 'Kopie der Rohdaten vorhanden');
    unblockSaving();
    assert.equal(save(r.state), true);
  }
});

test('#3 Lesefehler des Browsers: App startet gesperrt statt leer', () => {
  const st = fakeStorage({ 'impfbuch.v1': '{}' });
  st.getItem = () => { throw new Error('Connection to Indexed Database server lost'); };
  globalThis.localStorage = st;
  assert.equal(loadChecked().problem, 'read');
  assert.equal(save(emptyState()), false);
  assert.equal(st.m.get('impfbuch.v1'), '{}', 'nichts überschrieben');
  unblockSaving();
});

test('#3 Gesunde und leere Daten laden wie bisher', () => {
  globalThis.localStorage = fakeStorage();
  assert.equal(loadChecked().problem, null);
  assert.equal(load().vaccinations.length, 0);
  globalThis.localStorage = fakeStorage({ 'impfbuch.v1': JSON.stringify({ vaccinations: [v('2016-12-01', 'td', ['tetanus'])] }) });
  const r = loadChecked();
  assert.equal(r.problem, null);
  assert.equal(r.state.vaccinations.length, 1);
});
