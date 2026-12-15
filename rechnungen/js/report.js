// Jahresliste für die Steuer: druckbares HTML und CSV-Tabelle.

import { yearSummary, refundSum, remaining, taxDate, euro, INS_LABEL } from './model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const de = (iso) => (iso ? iso.split('-').reverse().join('.') : '');

export const GROUPS = {
  normal: {
    title: 'Krankheitskosten (selbst getragen)',
    text: 'Eintragen in der Steuererklärung unter „Außergewöhnliche Belastungen – Krankheitskosten“. Das Finanzamt zieht davon noch die zumutbare Belastung ab (abhängig von Einkommen und Familienstand).',
  },
  bre: {
    title: 'Wegen Beitragsrückerstattung nicht bei der PKV eingereicht',
    text: 'Diese Kosten hast du bewusst selbst getragen, um die Beitragsrückerstattung zu bekommen. Ob das Finanzamt sie anerkennt, ist fraglich – deshalb getrennt aufgeführt. Im Zweifel Steuerberater fragen.',
  },
  nopresc: {
    title: 'Ohne ärztliche Verordnung',
    text: 'Medikamente und Hilfsmittel ohne ärztliche Verordnung erkennt das Finanzamt in der Regel nicht an.',
  },
};

export function buildReportHTML(state, year, { today } = {}) {
  const y = yearSummary(state, year);
  const table = (list) => `<table><thead><tr><th>Bezahlt</th><th>Rechnung</th><th>Leistungserbringer</th><th>Nr.</th>
    <th class="n">Betrag</th><th class="n">${INS_LABEL.bh}</th><th class="n">${INS_LABEL.pkv}</th><th class="n">Eigenanteil</th></tr></thead><tbody>
    ${list.map((i) => `<tr><td>${de(taxDate(i))}</td><td>${de(i.date)}</td><td>${esc(i.provider)}</td><td>${esc(i.number)}</td>
      <td class="n">${euro(i.amount)}</td><td class="n">${euro(refundSum(i, 'bh'))}</td><td class="n">${euro(refundSum(i, 'pkv'))}</td><td class="n"><b>${euro(remaining(i))}</b></td></tr>`).join('')}
    </tbody><tfoot><tr><td colspan="7">Summe</td><td class="n"><b>${euro(list.reduce((s, i) => s + remaining(i), 0))}</b></td></tr></tfoot></table>`;
  const sections = Object.entries(GROUPS)
    .filter(([k]) => y.groups[k].length)
    .map(([k, g]) => `<section><h2>${esc(g.title)}</h2><p class="note">${esc(g.text)}</p>${table(y.groups[k])}</section>`)
    .join('');
  const warn = y.pending.length
    ? `<p class="warn">Hinweis: ${y.pending.length} Rechnung${y.pending.length === 1 ? ' ist' : 'en sind'} noch nicht abgeschlossen (Erstattung steht aus oder noch nicht bezahlt) und ${y.pending.length === 1 ? 'ist' : 'sind'} oben nicht enthalten: ${euro(y.pendingSum)} – Liste am Ende.</p>` : '';
  const pendingSection = y.pending.length
    ? `<section><h2>Noch nicht abgeschlossen (nicht in der Summe)</h2><p class="note">Hier steht die Erstattung noch aus. „Eigenanteil“ ist der Stand von heute.</p>${table(y.pending)}</section>` : '';
  const est = y.estimated.length
    ? `<p class="warn">Hinweis: Bei ${y.estimated.length} Rechnung${y.estimated.length === 1 ? '' : 'en'} ist die Erstattung nur geschätzt (aus der alten Excel-Liste).</p>` : '';
  return `<div class="report">
    <h1>Krankheitskosten ${esc(y.year)}</h1>
    <p class="note">Zuordnung zum Jahr nach Zahlungsdatum (ohne Zahlungsdatum: Rechnungsdatum). Erstellt am ${de(today)}.</p>
    <table class="sum"><tbody>
      <tr><td>Rechnungen gesamt (${y.count})</td><td class="n">${euro(y.amount)}</td></tr>
      <tr><td>Erstattung ${INS_LABEL.bh}</td><td class="n">− ${euro(y.bh)}</td></tr>
      <tr><td>Erstattung ${INS_LABEL.pkv}</td><td class="n">− ${euro(y.pkv)}</td></tr>
      ${y.pending.length ? `<tr><td>davon noch nicht abgeschlossen (${y.pending.length})</td><td class="n">− ${euro(y.amount - y.bh - y.pkv - y.remaining)}</td></tr>` : ''}
      <tr class="total"><td>Selbst getragen (abgeschlossen)</td><td class="n">${euro(y.remaining)}</td></tr>
      ${Object.entries(GROUPS).map(([k, g]) => (y.groups[k].length ? `<tr class="sub"><td>davon ${esc(g.title)}</td><td class="n">${euro(y.groupSums[k])}</td></tr>` : '')).join('')}
    </tbody></table>
    ${warn}${est}
    ${sections || '<p>Keine selbst getragenen Kosten in diesem Jahr.</p>'}
    ${pendingSection}
  </div>`;
}

export function buildCSV(state, year) {
  const y = yearSummary(state, year);
  // Zellen, die Excel sonst umdeutet: "=", "+", "-", "@" am Anfang (Formel) – mit ' davor entschärfen
  const safe = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
  const cell = (v) => {
    const s = String(v ?? '');
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Rechnungsnummern als Text ausgeben (="0001534"), damit Excel sie nicht in Zahlen oder Datumswerte verwandelt
  const text = (v) => (v ? `="${String(v).replace(/"/g, '""')}"` : '');
  const num = (c) => ((c || 0) / 100).toFixed(2).replace('.', ',');
  const rows = [['Gruppe', 'Bezahlt am', 'Rechnungsdatum', 'Leistungserbringer', 'Rechnungsnummer', 'Betrag', 'Erstattung Beihilfe', 'Erstattung PKV', 'Eigenanteil', 'Notiz']];
  const line = (title, i, open) => {
    rows.push([title, de(taxDate(i)), de(i.date), i.provider, text(i.number), num(i.amount), num(refundSum(i, 'bh')), num(refundSum(i, 'pkv')), open ? '' : num(remaining(i)), safe(i.note)]);
  };
  for (const [k, g] of Object.entries(GROUPS)) {
    const list = y.groups[k];
    if (!list.length) continue;
    for (const i of list) line(g.title, i, false);
    const sum = (f) => list.reduce((t, i) => t + f(i), 0);
    rows.push([`Summe: ${g.title}`, '', '', '', '', num(sum((i) => i.amount)), num(sum((i) => refundSum(i, 'bh'))), num(sum((i) => refundSum(i, 'pkv'))), num(sum(remaining)), '']);
  }
  if (y.pending.length) {
    rows.push([]);
    for (const i of y.pending) line('Noch nicht abgeschlossen (Erstattung steht aus)', i, true);
    rows.push(['Noch nicht abgeschlossen – Eigenanteil bisher', '', '', '', '', '', '', '', num(y.pendingSum), '']);
  }
  return '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n');
}
