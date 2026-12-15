import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyState, normalizeInvoice, parseEuro, euro, expected, remaining, openItems, yearSummary, breSummary,
  applyNotice, removeNotice, taxYear, invoiceStatus, migrate, noticeCandidates, closeInsurer,
} from '../rechnungen/js/model.js';
import { amountsIn, extractInvoice, extractNotice, matchNotice, detectKind, datesIn, findDate } from '../rechnungen/js/parse.js';
import { parseImport } from '../rechnungen/js/importer.js';
import { buildCSV, buildReportHTML } from '../rechnungen/js/report.js';

const today = '2026-12-13';
let n = 0;
const makeId = () => `id${++n}`;

function inv(extra) {
  return normalizeInvoice({ id: makeId(), provider: 'Hausarzt', number: '', date: '2026-03-01', amount: 10000, paid: true, ...extra });
}
function stateWith(invoices) {
  const s = emptyState();
  s.invoices = invoices;
  return s;
}

// ------------------------------------------------------------ Geld

test('Euro-Eingaben werden in Cent umgerechnet', () => {
  assert.equal(parseEuro('37,53'), 3753);
  assert.equal(parseEuro('1.234,56 €'), 123456);
  assert.equal(parseEuro('1234.56'), 123456);
  assert.equal(parseEuro('12'), 1200);
  assert.equal(parseEuro('12,5'), 1250);
  assert.equal(parseEuro('1.234'), 123400);
  assert.equal(parseEuro(''), 0);
  assert.equal(parseEuro('abc'), null);
  assert.equal(euro(123456).replace(/\s/g, ' '), '1.234,56 €');
});

// ------------------------------------------------------------ Erstattungen

test('Teilerstattung: Eigenanteil = Betrag minus Erstattungen', () => {
  const i = inv({ amount: 32580, refunds: [{ ins: 'bh', amount: 15000 }, { ins: 'pkv', amount: 16290 }] });
  assert.equal(remaining(i), 1290);
  assert.deepEqual(expected(i, { bhRate: 50 }), { bh: 16290, pkv: 16290 });
  assert.deepEqual(expected(i, { bhRate: 70 }), { bh: 22806, pkv: 9774 });
});

test('Offene Posten: einreichen mit Beihilfe-Frist, warten, bezahlen', () => {
  const a = inv({ date: '2026-01-10' });
  const b = inv({ date: '2026-09-01', bh: { status: 'submitted', submitted: '2026-09-02' }, pkv: { status: 'done' }, paid: false });
  const c = inv({ date: '2026-11-01', bh: { status: 'done' }, pkv: { status: 'skip', reason: 'bre' } });
  const o = openItems(stateWith([a, b, c]), today);
  assert.equal(o.toSubmit.length, 2); // a: Beihilfe + PKV
  const bh = o.toSubmit.find((x) => x.ins === 'bh');
  assert.equal(bh.deadline, '2027-01-10');
  assert.equal(bh.daysLeft, 28);
  assert.equal(o.waiting.length, 1);
  assert.equal(o.waiting[0].days, 102);
  assert.equal(o.waiting[0].late, true);
  assert.equal(o.toPay.length, 1);
  assert.equal(invoiceStatus(b).key, 'unpaid');
  assert.equal(invoiceStatus(c).key, 'done');
});

test('Steuerjahr richtet sich nach dem Zahlungsdatum', () => {
  assert.equal(taxYear(inv({ date: '2025-12-20', paidDate: '2026-01-05' })), '2026');
  assert.equal(taxYear(inv({ date: '2025-12-20' })), '2025');
});

test('Jahressumme trennt normale Kosten, Beitragsrückerstattung und ohne Verordnung', () => {
  const s = stateWith([
    inv({ amount: 10000, bh: { status: 'done' }, pkv: { status: 'done' }, refunds: [{ ins: 'bh', amount: 4500 }, { ins: 'pkv', amount: 5000 }] }),
    inv({ amount: 4000, bh: { status: 'done' }, pkv: { status: 'skip', reason: 'bre' }, refunds: [{ ins: 'bh', amount: 2000 }] }),
    inv({ amount: 1258, bh: { status: 'skip', reason: 'nopresc' }, pkv: { status: 'skip', reason: 'nopresc' } }),
    inv({ amount: 9999, date: '2025-05-05' }),
    inv({ amount: 5000, bh: { status: 'done' }, pkv: { status: 'done' }, refunds: [{ ins: 'bh', amount: 2500 }, { ins: 'pkv', amount: 2500 }] }),
  ]);
  const y = yearSummary(s, 2026);
  assert.equal(y.count, 4);
  assert.equal(y.amount, 20258);
  assert.equal(y.remaining, 500 + 2000 + 1258);
  assert.equal(y.groupSums.normal, 500);
  assert.equal(y.groupSums.bre, 2000);
  assert.equal(y.groupSums.nopresc, 1258);
  assert.equal(y.groups.normal.length, 1); // voll erstattete Rechnung taucht nicht auf
  const csv = buildCSV(s, 2026);
  assert.match(csv, /Krankheitskosten \(selbst getragen\);01\.03\.2026/);
  assert.match(buildReportHTML(s, 2026, { today }), /Krankheitskosten 2026/);
});

test('Beitragsrückerstattung: lohnt sich, solange zurückgehaltene PKV-Anteile kleiner sind', () => {
  const s = stateWith([
    inv({ amount: 20000, pkv: { status: 'skip', reason: 'bre' } }),
    inv({ amount: 10000, pkv: { status: 'skip', reason: 'bre' } }),
  ]);
  s.settings.bre['2026'] = { monthly: 30000, months: 2.5 };
  const b = breSummary(s, 2026);
  assert.equal(b.refund, 75000);
  assert.equal(b.heldSum, 30000);
  assert.equal(b.pkvShare, 15000);
  assert.equal(b.saldo, 60000);
  assert.equal(b.worth, true);
});

// ------------------------------------------------------------ Bescheide

test('Bescheid verteilt Erstattungen und schließt Rechnungen ab', () => {
  const a = inv({ amount: 12000, bh: { status: 'submitted', submitted: '2026-04-30' } });
  const b = inv({ amount: 10000, bh: { status: 'submitted', submitted: '2026-05-25' } });
  const s = stateWith([a, b]);
  const notice = { id: 'n1', ins: 'bh', date: '2026-06-01', number: 'B-1', fileIds: [] };
  applyNotice(s, notice, [{ invoiceId: a.id, amount: 6000, done: true }, { invoiceId: b.id, amount: 5000, done: false }], makeId);
  assert.equal(a.bh.status, 'done');
  assert.equal(b.bh.status, 'submitted');
  assert.equal(remaining(a), 6000);
  // Erneut speichern ersetzt statt zu verdoppeln
  applyNotice(s, notice, [{ invoiceId: a.id, amount: 6000, done: true }], makeId);
  assert.equal(a.refunds.length, 1);
  assert.equal(a.refunds[0].amount, 6000);
  assert.equal(b.refunds.length, 0);
  assert.equal(s.notices.length, 1);
  removeNotice(s, 'n1');
  assert.equal(a.refunds.length, 0);
  assert.equal(a.bh.status, 'submitted');
  assert.equal(s.notices.length, 0);
});

// ------------------------------------------------------------ Texterkennung

const RECHNUNG = `Dr. med. Anna Beispiel
Fachärztin für Allgemeinmedizin
Hauptstraße 1, 12345 Musterstadt

Privatliquidation
Rechnungsnummer: 555123/001612
Rechnungsdatum: 02.12.2026

Datum      GOÄ   Leistung                         Faktor   Betrag
14.11.2026 1     Beratung                         2,3      10,72 €
14.11.2026 5     Symptombezogene Untersuchung     2,3      10,72 €
14.11.2026 250   Blutentnahme                     1,8       4,20 €

Zwischensumme                                              25,64 €
Rechnungsbetrag                                            25,64 €
Bitte überweisen Sie den Betrag bis zum 02.01.2027.`;

test('Rechnung: Betrag, Datum, Nummer und Arzt werden erkannt', () => {
  const r = extractInvoice(RECHNUNG, { today, providers: ['Hausarzt', 'Zahnarzt'], invoices: [] });
  assert.equal(r.kind, 'invoice');
  assert.equal(r.amount, 2564);
  assert.equal(r.date, '2026-12-02');
  assert.equal(r.number, '555123/001612');
  assert.equal(r.provider, 'Hausarzt');
});

test('Rechnung: gleicher Nummernkreis wie früher → gleicher Leistungserbringer', () => {
  const old = [inv({ provider: 'Rückenzentrum', number: '17000010' }), inv({ provider: 'Labor', number: 'gp-X100000001' })];
  const r = extractInvoice('Rechnung Nr. 17000999\nDatum 01.12.2026\nGesamt 40,00 EUR', { today, providers: ['Hausarzt'], invoices: old });
  assert.equal(r.provider, 'Rückenzentrum');
  assert.equal(r.amount, 4000);
  const l = extractInvoice('Labor Dr. X\nRe-Nr: gp-X100000377\nzu zahlen 66,37', { today, providers: ['Labor'], invoices: old });
  assert.equal(l.number, 'gp-X100000377');
  assert.equal(l.provider, 'Labor');
});

test('Beträge: Datumsteile werden nicht für Geld gehalten', () => {
  assert.deepEqual(amountsIn('14.11.2026 Beratung 10,72 €'), [1072]);
  assert.deepEqual(amountsIn('Summe 1.234,56'), [123456]);
  assert.deepEqual(amountsIn('am 12.03 um 10:00'), []);
  assert.deepEqual(amountsIn('Total 12.50 EUR'), [1250]);
  assert.deepEqual(datesIn('vom 3. Dezember 2026', today), ['2026-12-03']);
});

const BESCHEID = `Landesamt für Besoldung und Versorgung
Beihilfebescheid
Bescheid-Nr.: 2026-0815
Datum: 10.12.2026

Belegdatum  Leistungserbringer   Rechnungsbetrag  beihilfefähig  Satz  Beihilfe
02.12.2026  Hausarzt             25,64            25,64          50 %  12,82
18.11.2026  Zahnarzt             170,40           160,00         50 %  80,00

Festgesetzte Beihilfe gesamt:                                         92,82 €`;

test('Bescheid: Art, Datum, Nummer, Summe und Zuordnung der Rechnungen', () => {
  assert.equal(detectKind(BESCHEID), 'bh');
  const meta = extractNotice(BESCHEID, { today });
  assert.equal(meta.date, '2026-12-10');
  assert.equal(meta.number, '2026-0815');
  assert.equal(meta.total, 9282);
  const a = inv({ amount: 2564, date: '2026-12-02', number: '555123/001612' });
  const b = inv({ amount: 17040, date: '2026-11-18' });
  const c = inv({ amount: 5000, date: '2026-10-01' });
  const m = matchNotice(BESCHEID, [a, b, c], (i) => Math.round(i.amount / 2));
  assert.deepEqual(m.map((x) => [x.found, x.suggested, x.via]), [[true, 1282, 'Bescheid'], [true, 8000, 'Bescheid'], [false, 2500, 'Erwartung']]);
});

// ------------------------------------------------------------ Import

test('Import-Code aus dem Chat: Rechnungen, Duplikate und Bescheid-Zuordnung', () => {
  const existing = inv({ provider: 'Hausarzt', number: '555123/001534', date: '2026-10-12', amount: 3000, bh: { status: 'submitted' } });
  const s = stateWith([existing]);
  const code = '```json\n' + JSON.stringify({
    arztrechnungen: 'import',
    invoices: [
      { provider: 'Zahnarzt', number: '44999', date: '01.12.2026', amount: '250,00' },
      { provider: 'Hausarzt', number: '555123/001534', date: '12.10.2026', amount: '30,00' },
      { provider: 'Labor', date: '', amount: '12,00' },
    ],
    notices: [{ type: 'bh', date: '10.12.2026', number: 'X-1', items: [{ invoice: '555123/001534', refund: '15,00' }, { invoice: '44999', refund: '125,00', done: false }, { invoice: 'gibtsnicht', refund: '1,00' }] }],
  }) + '\n```';
  const r = parseImport(code, s, { today, makeId });
  assert.equal(r.error, undefined);
  assert.equal(r.invoices.length, 3);
  assert.equal(r.invoices[0].ok, true);
  assert.equal(r.invoices[0].inv.amount, 25000);
  assert.equal(r.invoices[1].duplicate, true);
  assert.equal(r.invoices[2].ok, false);
  const nn = r.notices[0];
  assert.equal(nn.notice.ins, 'bh');
  assert.equal(nn.allocations.length, 2);
  assert.equal(nn.allocations[0].invoiceId, existing.id);
  assert.equal(nn.allocations[1].done, false);
  assert.deepEqual(nn.missing, ['gibtsnicht']);
});

test('Import der alten Excel-Liste mit Status, Erstattungen und Bescheiden', () => {
  const s = emptyState();
  const code = JSON.stringify({
    arztrechnungen: 'import',
    settings: { bhRate: 50, bre: { 2023: { monthly: '300,00', months: '2,5' } } },
    invoices: [{
      provider: 'Zahnarzt', number: '47011', date: '2026-08-20', amount: '250,00', paid: true,
      bh: { status: 'done', submitted: '2026-09-01' }, pkv: { status: 'done', submitted: '2026-09-01' },
      refunds: [{ ins: 'bh', amount: '125,00', date: '2026-09-10', notice: 'Bescheid_1', est: true }, { ins: 'pkv', amount: '125,00', date: '2026-09-15', est: true }],
    }],
  });
  const r = parseImport(code, s, { today, makeId });
  const i = r.invoices[0].inv;
  assert.equal(i.bh.status, 'done');
  assert.equal(i.refunds.length, 2);
  assert.equal(i.refunds[0].est, true);
  assert.equal(r.newNotices.length, 1);
  assert.equal(i.refunds[0].noticeId, r.newNotices[0].id);
  assert.equal(r.settings.bre['2023'].monthly, 30000);
  assert.equal(r.settings.bre['2023'].months, 2.5);
  assert.equal(parseImport('Hallo', s, { today, makeId }).error.startsWith('Kein'), true);
});

test('Gespeicherte Daten werden beim Laden vervollständigt', () => {
  const m = migrate({ invoices: [{ id: 'x', amount: '100', bh: { status: 'quatsch' } }] });
  assert.equal(m.invoices[0].bh.status, 'open');
  assert.equal(m.invoices[0].pkv.status, 'open');
  assert.equal(m.settings.bhRate, 50);
  assert.ok(m.settings.providers.includes('Hausarzt'));
});

test('Steuer: Rechnungen mit ausstehender Erstattung zählen noch nicht als selbst getragen', () => {
  const s = stateWith([
    inv({ amount: 3000, bh: { status: 'submitted' }, pkv: { status: 'submitted' } }),
    inv({ amount: 17040, bh: { status: 'done' }, pkv: { status: 'submitted' }, refunds: [{ ins: 'bh', amount: 8000 }] }),
    inv({ amount: 5000, paid: false, bh: { status: 'done' }, pkv: { status: 'done' }, refunds: [{ ins: 'bh', amount: 2000 }, { ins: 'pkv', amount: 2500 }] }),
    inv({ amount: 3000, bh: { status: 'done' }, pkv: { status: 'done' }, refunds: [{ ins: 'bh', amount: 1500 }, { ins: 'pkv', amount: 1000 }] }),
  ]);
  const y = yearSummary(s, 2026);
  assert.equal(y.remaining, 500);
  assert.equal(y.pending.length, 3);
  assert.equal(y.pendingSum, 3000 + 9040 + 500);
  assert.match(buildReportHTML(s, 2026, { today }), /Noch nicht abgeschlossen/);
});

test('Bescheid legt fehlende Rechnungen selbst an (und findet sie beim zweiten Bescheid wieder)', () => {
  const s = emptyState();
  const code = JSON.stringify({
    arztrechnungen: 'import',
    notices: [
      { type: 'bh', date: '2026-10-10', number: 'B-1', items: [{ invoiceDate: '2026-09-01', invoiceAmount: '80,00', provider: 'Hausarzt', refund: '40,00' }, { invoice: 'X1', refund: '5,00' }] },
      { type: 'pkv', date: '2026-10-20', number: 'P-1', items: [{ invoiceDate: '2026-09-01', invoiceAmount: '80,00', refund: '40,00' }] },
    ],
  });
  const r = parseImport(code, s, { today, makeId });
  const made = r.invoices.filter((i) => i.fromNotice);
  assert.equal(made.length, 1, 'nur eine Rechnung, obwohl zwei Bescheide darauf verweisen');
  assert.equal(made[0].inv.provider, 'Hausarzt');
  assert.equal(made[0].inv.amount, 8000);
  assert.equal(r.notices[0].allocations.length, 1);
  assert.deepEqual(r.notices[0].missing, ['X1'], 'ohne Datum und Betrag wird nichts angelegt');
  assert.equal(r.notices[1].allocations[0].invoiceId, made[0].inv.id);
});

test('Echter Bescheid ersetzt die geschätzte Erstattung statt sie zu verdoppeln', () => {
  const s = emptyState();
  const inv = { ...normalizeInvoice({ id: 'a', provider: 'Zahnarzt', number: '1', date: '2026-01-10', amount: 10000, paid: true }),
    refunds: [{ id: 'r1', ins: 'pkv', amount: 5000, date: '', noticeId: '', est: true }, { id: 'r2', ins: 'bh', amount: 5000, date: '', noticeId: 'nA', est: true }] };
  s.invoices.push(inv);
  applyNotice(s, { id: 'nP', ins: 'pkv', date: '2026-02-01', number: 'P' }, [{ invoiceId: 'a', amount: 4000, done: true }], () => 'x1');
  assert.deepEqual(inv.refunds.filter((r) => r.ins === 'pkv').map((r) => [r.amount, r.est]), [[4000, false]]);
  assert.equal(inv.refunds.filter((r) => r.ins === 'bh').length, 1, 'Schätzung des anderen Kostenträgers bleibt unberührt');
  applyNotice(s, { id: 'nB', ins: 'bh', date: '2026-02-05', number: 'B' }, [{ invoiceId: 'a', amount: 5000, done: true }], () => 'x2');
  assert.deepEqual(inv.refunds.filter((r) => r.ins === 'bh').map((r) => [r.noticeId, r.est]), [['nB', false]], 'echte Erstattung ersetzt auch die Schätzung eines anderen Bescheids');
});

test('Bescheid-Eintrag kann eine Rechnung über ihre interne ID treffen', () => {
  const s = emptyState();
  s.invoices.push(inv({ id: 'A1', date: '2026-03-01', amount: 4000 }), inv({ id: 'A2', date: '2026-03-01', amount: 4000 }));
  const code = JSON.stringify({ arztrechnungen: 'import', notices: [{ type: 'pkv', date: '2026-04-01', number: 'P', items: [{ invoiceId: 'A2', invoiceDate: '2026-03-01', invoiceAmount: '40,00', refund: '20,00' }] }] });
  const r = parseImport(code, s, { today, makeId });
  assert.equal(r.notices[0].allocations[0].invoiceId, 'A2');
});

test('Import-Code kann vorhandene Rechnungen korrigieren', () => {
  const s = emptyState();
  s.invoices.push(inv({ id: 'K1', date: '2022-02-04', amount: 83660 }), inv({ id: 'K2' }));
  const r = parseImport(JSON.stringify({ arztrechnungen: 'import', corrections: [
    { invoiceId: 'K1', date: '04.02.2021', amount: '836,30', note: 'Tippfehler' }, { invoiceId: 'K2', delete: true }, { invoiceId: 'gibtsnicht', delete: true }] }), s, { today, makeId });
  assert.equal(r.corrections.length, 2);
  assert.equal(r.corrections[0].date, '2021-02-04');
  assert.equal(r.corrections[0].amount, 83630);
  assert.equal(r.corrections[1].delete, true);
});

test('Betrag mit drei Nachkommastellen wird abgelehnt, Zahlen im Import runden korrekt', () => {
  assert.equal(parseEuro('12,345'), null);
  assert.equal(parseEuro('0,125'), null);
  assert.equal(parseEuro('1.234'), 123400);
  assert.equal(parseEuro('1.234,56'), 123456);
  assert.equal(parseEuro('25,64'), 2564);
  const s = emptyState();
  const r = parseImport(JSON.stringify({ arztrechnungen: 'import', invoices: [{ provider: 'Hausarzt', date: '2026-03-01', amount: 8.325 }, { provider: 'Hausarzt', date: '2026-03-02', amount: '12,345' }] }), s, { today, makeId });
  assert.equal(r.invoices[0].inv.amount, 833);
  assert.equal(r.invoices[1].ok, false);
});

test('Rechnungsdatum: Geburtsdatum und Leistungsdatum werden nicht verwechselt', () => {
  const ls = ['Geburtsdatum: 12.05.1995', 'Leistungsdatum: 03.09.2026', 'Rechnungsdatum: 20.09.2026'];
  assert.equal(findDate(ls, '2026-12-15'), '2026-09-20');
  assert.equal(findDate(['Patient', 'Geburtsdatum', '12.05.1995', 'Datum: 21.09.2026'], '2026-12-15'), '2026-09-21');
});

test('CSV: offene Rechnungen, Text für Nummern, Formeln entschärft, Summen', () => {
  const s = emptyState();
  s.invoices.push(inv({ id: 'c1', number: '0001534', date: '2026-02-01', amount: 10000, note: '=1+1', bh: { status: 'done' }, pkv: { status: 'done' }, refunds: [{ id: 'x', ins: 'bh', amount: 3000, date: '2026-03-01', noticeId: '', est: false }, { id: 'y', ins: 'pkv', amount: 3000, date: '2026-03-01', noticeId: '', est: false }] }));
  s.invoices.push(inv({ id: 'c2', number: '12/2026', date: '2026-04-01', amount: 5000, bh: { status: 'submitted' }, pkv: { status: 'open' } }));
  const csv = buildCSV(s, 2026);
  assert.ok(csv.includes(String.raw`"=""0001534"""`));
  assert.match(csv, /'=1\+1/);
  assert.match(csv, /Summe: Krankheitskosten/);
  assert.match(csv, /Noch nicht abgeschlossen/);
  assert.ok(csv.includes(String.raw`"=""12/2026"""`));
});

test('Nachbescheid: erledigte Rechnungen lassen sich auf Wunsch zuordnen', () => {
  const s = emptyState();
  const done = inv({ id: 'd1', bh: { status: 'done' } });
  const open = inv({ id: 'o1', bh: { status: 'submitted' } });
  s.invoices.push(done, open);
  assert.deepEqual(noticeCandidates(s, 'bh', 'n1').map((i) => i.id), ['o1']);
  assert.deepEqual(noticeCandidates(s, 'bh', 'n1', { includeDone: true }).map((i) => i.id).sort(), ['d1', 'o1']);
});

test('Weglegen: keine Erstattung mehr möglich – Rechnung gilt als erledigt, Rest ist selbst getragen', () => {
  const o = { iso: '2026-12-15' };
  // ohne Erstattung (Beihilfe-Frist abgelaufen): wird als „nicht mehr erstattbar“ abgelegt
  const a = inv({ id: 'a', amount: 10000, date: '2025-01-10', bh: { status: 'open' }, pkv: { status: 'done' } });
  a.refunds.push({ id: 'r1', ins: 'pkv', amount: 5000, date: '2025-02-01' });
  assert.equal(openItems(stateWith([a]), o.iso).toSubmit.length, 1);
  assert.equal(closeInsurer(a, 'bh'), 'skip');
  assert.equal(a.bh.reason, 'expired');
  const s = stateWith([a]);
  assert.equal(openItems(s, o.iso).toSubmit.length, 0);
  const y = yearSummary(s, '2026').pending.length + yearSummary(s, '2025').pending.length;
  assert.equal(y, 0, 'nicht mehr „noch nicht abgeschlossen“');
  assert.equal(yearSummary(s, '2025').remaining, 5000);
  // mit echter Teilerstattung und einer Schätzung des anderen Trägers
  const b = inv({ id: 'b', amount: 10000, bh: { status: 'submitted' }, pkv: { status: 'submitted' } });
  b.refunds.push({ id: 'r2', ins: 'bh', amount: 3000, date: '2026-04-01' }, { id: 'r3', ins: 'bh', amount: 2000, date: '2026-04-01', est: true });
  assert.equal(closeInsurer(b, 'bh'), 'done');
  assert.deepEqual(b.refunds.map((r) => r.id), ['r2'], 'Schätzung entfällt, echte Erstattung bleibt');
});
