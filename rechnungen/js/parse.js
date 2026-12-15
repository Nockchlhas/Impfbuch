// Liest aus dem erkannten Text (PDF-Text oder Texterkennung) die wichtigsten Angaben heraus.
// Alles hier sind Vorschläge – der Nutzer prüft sie im Formular.

import { parseDateInput } from './dates.js';

const MONTHS = { januar: 1, jan: 1, februar: 2, feb: 2, märz: 3, maerz: 3, mär: 3, mrz: 3, april: 4, apr: 4, mai: 5, juni: 6, jun: 6, juli: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, oktober: 10, okt: 10, november: 11, nov: 11, dezember: 12, dez: 12 };

// Typische Fehler der Texterkennung glätten
export function cleanText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/[   ]/g, ' ')
    .replace(/[‚‘’`´]/g, "'")
    .replace(/(\d) ?, ?(\d{2})(?!\d)/g, '$1,$2') // "37 ,53" → "37,53"
    .replace(/(\d)\s?[.](\s)(\d{2})\b/g, '$1.$3')
    .replace(/[ \t]+/g, ' ');
}

export function lines(text) {
  return cleanText(text).split('\n').map((l) => l.trim()).filter(Boolean);
}

// ------------------------------------------------------------ Beträge

// Findet Geldbeträge in einer Zeile. Liefert Cent-Werte in Reihenfolge des Auftretens.
const AMOUNT_RE = /(?<![\d.,])(-?\d{1,3}(?:\.\d{3})+|-?\d{1,6}),(\d{2})(?![\d,]|\.\d)|(?<![\d.,])(-?\d{1,6})\.(\d{2})(?![\d.,])/g;

export function amountsIn(line) {
  const out = [];
  for (const m of String(line).matchAll(AMOUNT_RE)) {
    const intPart = (m[1] ?? m[3]).replace(/\./g, '');
    const dec = m[2] ?? m[4];
    // "12.03" kann ein Datumsteil sein – mit Punkt nur akzeptieren, wenn € / EUR in der Nähe steht
    if (m[3] !== undefined) {
      const after = line.slice(m.index + m[0].length, m.index + m[0].length + 5);
      const before = line.slice(Math.max(0, m.index - 5), m.index);
      if (!/€|eur/i.test(after + before)) continue;
    }
    const v = Number(intPart) * 100 + Number(dec) * (intPart.startsWith('-') ? -1 : 1);
    out.push(v);
  }
  return out;
}

const TOTAL_KEYS = [
  [/(zu zahlen|zahlbetrag|rechnungsbetrag|gesamtbetrag|endbetrag|rechnungssumme|zahlbar|gesamtsumme|zu überweisen|forderung)/i, 3],
  [/(gesamt|summe|total|betrag)/i, 2],
  [/(honorar|brutto)/i, 1],
];
const NOT_TOTAL = /(zwischensumme|netto|mwst|ust|steuer|bereits|erstattet|beihilfefähig|abschlag|anzahlung|kontostand|stammkapital)/i;

export function findTotal(ls) {
  let best = null;
  ls.forEach((l, i) => {
    const am = amountsIn(l).filter((v) => v > 0);
    for (const [re, score] of TOTAL_KEYS) {
      if (!re.test(l) || NOT_TOTAL.test(l)) continue;
      // Betrag in derselben Zeile oder (bei Tabellen) in der nächsten Zeile
      const vals = am.length ? am : amountsIn(ls[i + 1] || '').filter((v) => v > 0);
      if (!vals.length) continue;
      const v = vals[vals.length - 1];
      const s = score * 1000 + i; // spätere Zeilen gewinnen (Endsumme steht unten)
      if (!best || s > best.s) best = { v, s };
      break;
    }
  });
  if (best) return best.v;
  // Ohne Schlüsselwort: größter Betrag
  const all = ls.flatMap((l) => amountsIn(l)).filter((v) => v > 0 && v < 10000000);
  return all.length ? Math.max(...all) : 0;
}

// ------------------------------------------------------------ Datum

export function datesIn(line, today) {
  const out = [];
  const s = String(line);
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})\s?[./]\s?(\d{1,2})\s?[./]\s?(\d{4}|\d{2})(?!\d)/g)) {
    const iso = parseDateInput(`${m[1]}.${m[2]}.${m[3]}`, today);
    if (iso) out.push(iso);
  }
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})\.?\s+([A-Za-zäÄ]{3,9})\.?\s+(\d{4})/g)) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (!mon) continue;
    const iso = parseDateInput(`${m[1]}.${mon}.${m[3]}`, today);
    if (iso) out.push(iso);
  }
  return out;
}

const DATE_KEYS = /(rechnungsdatum|rechnungs-datum|rg\.?-?datum|re\.?-?datum|datum der rechnung|belegdatum|ausstellungsdatum|bescheiddatum|datum)/i;

// Zeilen mit Geburts-, Leistungs-, Behandlungs- oder Fälligkeitsdatum sind nie das Rechnungsdatum
const NOT_INVOICE_DATE = /geburt|geb\.|leistungs|behandlungs|fälligkeit|faelligkeit|zahlungs|valuta/i;
const SURE_KEYS = /(rechnungsdatum|rechnungs-datum|rg\.?-?datum|re\.?-?datum|datum der rechnung|belegdatum|ausstellungsdatum|bescheiddatum)/i;

export function findDate(ls, today, { keys = DATE_KEYS } = {}) {
  const valid = (d) => d <= today && d >= '1990-01-01';
  const scan = (re) => {
    for (let i = 0; i < ls.length; i++) {
      if (!re.test(ls[i]) || NOT_INVOICE_DATE.test(ls[i])) continue;
      const next = NOT_INVOICE_DATE.test(ls[i + 1] || '') ? '' : ls[i + 1] || '';
      const d = [...datesIn(ls[i], today), ...datesIn(next, today)].filter(valid);
      if (d.length) return d[0];
    }
    return '';
  };
  // Erst eindeutige Schlüsselwörter im ganzen Text, "datum" allein nur als Rückfall
  const sure = keys === DATE_KEYS ? scan(SURE_KEYS) : '';
  if (sure) return sure;
  const found = scan(keys);
  if (found) return found;
  // Sonst: das späteste Datum (Behandlungsdaten liegen vor dem Rechnungsdatum)
  const all = ls.filter((l) => !NOT_INVOICE_DATE.test(l)).flatMap((l) => datesIn(l, today)).filter(valid);
  return all.length ? all.sort().pop() : '';
}

// ------------------------------------------------------------ Rechnungsnummer

const NUMBER_RE = /(rechnungs?\s?-?\s?(?:nummer|nr)\.?|rechnung\s?nr\.?|rg\.?\s?-?\s?nr\.?|re\.?\s?-?\s?nr\.?|beleg\s?-?\s?nr\.?|belegnummer|rechnung\s?#|invoice\s?(?:no|number)\.?)\s*[:.#]?\s*([A-Z0-9][A-Z0-9\-/._]{1,30})/i;

export function findNumber(ls) {
  for (let i = 0; i < ls.length; i++) {
    const m = ls[i].match(NUMBER_RE);
    if (m && /\d/.test(m[2])) return m[2].replace(/[._-]+$/, '');
    // Schlüsselwort allein in der Zeile, Nummer darunter
    if (/^(rechnungs?\s?-?\s?(nummer|nr)\.?|rg\.?\s?-?\s?nr\.?|re\.?\s?-?\s?nr\.?)\s*:?$/i.test(ls[i])) {
      const next = (ls[i + 1] || '').match(/^([A-Z0-9][A-Z0-9\-/._]{1,30})/i);
      if (next && /\d/.test(next[1])) return next[1];
    }
  }
  return '';
}

// ------------------------------------------------------------ Leistungserbringer

const PROVIDER_HINTS = [
  [/kiefer\s?orthop/i, ['Kieferorthopäde', 'Kiefernorthopäde']],
  [/zahn|dental|zahnärzt/i, ['Zahnarzt']],
  [/labor|laboratori|labormedizin|mikrobiolog/i, ['Labor']],
  [/apothek|pharma/i, ['Medikamente', 'Medikamente etc.']],
  [/physiotherap|krankengymnast/i, ['Krankengymnastik']],
  [/massage|masseur/i, ['Massage']],
  [/sanitätshaus|orthopädietechnik|sanitaetshaus/i, ['Sanitätshaus']],
  [/rücken|wirbelsäul/i, ['Rückenzentrum']],
  [/orthopäd|orthopaed|unfallchirurg/i, ['Orthopäde']],
  [/augen|ophthalm/i, ['Augenarzt']],
  [/haut|dermatolog/i, ['Hautarzt']],
  [/kardiolog|herz/i, ['Kardiologe']],
  [/pneumolog|lungen/i, ['Lungenarzt']],
  [/gastroenterolog|magen|darm/i, ['Magenarzt']],
  [/radiolog|kernspin|mrt\b|nuklearmedizin/i, ['Kernspinzentrum', 'Radiologie']],
  [/krankenhaus|klinikum|klinik/i, ['Krankenhaus']],
  [/allgemeinmedizin|hausarzt|hausärzt|innere medizin|internist|praktische[rn]? ärzt/i, ['Hausarzt']],
];

function numberStem(n) {
  const s = String(n || '').toUpperCase();
  const m = s.match(/^(.*?)(\d{3,})$/);
  return m && m[1].length >= 2 ? m[1] : s.length >= 8 ? s.slice(0, s.length - 4) : '';
}

// Reine Zahlen-Nummern (fortlaufend hochgezählt): nächstliegende frühere Nummer gleicher Länge
function nearestNumeric(number, invoices) {
  const s = String(number || '');
  if (!/^\d{5,}$/.test(s)) return '';
  const v = Number(s);
  let best = null;
  for (const i of invoices) {
    const o = String(i.number || '');
    if (!i.provider || !/^\d+$/.test(o) || o.length !== s.length) continue;
    const d = Math.abs(Number(o) - v);
    if (!best || d < best.d) best = { d, p: i.provider };
  }
  return best && best.d / v < 0.1 ? best.p : '';
}

export function findProvider(ls, providers = [], invoices = [], number = '') {
  // 1. Gleicher Nummernkreis wie eine frühere Rechnung → gleicher Leistungserbringer
  const stem = /^\d+$/.test(String(number)) ? '' : numberStem(number);
  if (stem) {
    const hit = invoices.filter((i) => i.provider && numberStem(i.number) === stem);
    if (hit.length) return hit[hit.length - 1].provider;
  }
  const near = nearestNumeric(number, invoices);
  if (near) return near;
  const text = ls.slice(0, 25).join('\n');
  // 2. Schon bekannter Name kommt wörtlich vor (z. B. „Rückenzentrum“)
  const exact = providers.filter((p) => p.length >= 4 && new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text));
  if (exact.length) return exact.sort((a, b) => b.length - a.length)[0];
  // 3. Fachrichtung aus Stichworten
  for (const [re, names] of PROVIDER_HINTS) {
    if (!re.test(text)) continue;
    const known = names.find((n) => providers.includes(n));
    return known || names[0];
  }
  return '';
}

// ------------------------------------------------------------ Art des Dokuments

export function detectKind(text) {
  const t = cleanText(text).toLowerCase();
  if (/beihilfe/.test(t) && /(bescheid|festsetzung|festgesetzt|bemessungssatz|beihilfefähig)/.test(t)) return 'bh';
  if (/(leistungsabrechnung|erstattungsabrechnung|abrechnung ihrer|versicherungsnummer|versicherungsschein|tarif)/.test(t) && /(versicherung|erstattung)/.test(t)) return 'pkv';
  return 'invoice';
}

// ------------------------------------------------------------ Rechnung

export function extractInvoice(text, { today, providers = [], invoices = [] } = {}) {
  const ls = lines(text);
  const number = findNumber(ls);
  return {
    kind: detectKind(text),
    amount: findTotal(ls),
    date: findDate(ls, today),
    number,
    provider: findProvider(ls, providers, invoices, number),
    textLength: cleanText(text).replace(/\s/g, '').length,
  };
}

// ------------------------------------------------------------ Bescheid

const NOTICE_NUMBER_RE = /(bescheid\s?-?\s?(?:nr|nummer)\.?|aktenzeichen|az\.?|geschäftszeichen|vorgangs\s?-?\s?(?:nr|nummer)\.?|abrechnungs\s?-?\s?(?:nr|nummer)\.?|antrags\s?-?\s?(?:nr|nummer)\.?|personalnummer|beihilfenummer)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-/._ ]{2,30})/i;
const NOTICE_TOTAL_RE = /(auszahlungsbetrag|erstattungsbetrag|gesamterstattung|beihilfe\s?betrag|festgesetzte beihilfe|beihilfe insgesamt|gesamtbetrag der beihilfe|überweisungsbetrag|wird überwiesen|erstattung gesamt|summe erstattung|auszahlung)/i;

export function extractNotice(text, { today } = {}) {
  const ls = lines(text);
  let number = '';
  for (const l of ls) { const m = l.match(NOTICE_NUMBER_RE); if (m && /\d/.test(m[2])) { number = m[2].trim().replace(/\s+\D*$/, ''); break; } }
  let total = 0;
  for (let i = ls.length - 1; i >= 0; i--) {
    if (!NOTICE_TOTAL_RE.test(ls[i])) continue;
    const vals = amountsIn(ls[i]).filter((v) => v > 0);
    const v = vals.length ? vals[vals.length - 1] : amountsIn(ls[i + 1] || '').filter((x) => x > 0).pop();
    if (v) { total = v; break; }
  }
  return {
    kind: detectKind(text),
    date: findDate(ls, today, { keys: /(bescheiddatum|datum|vom)/i }),
    number,
    total,
  };
}

function normNum(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

// Sucht die Rechnungen im Bescheid-Text und schlägt die Erstattung je Rechnung vor.
// Rückgabe je Kandidat: { invoiceId, found, suggested, via }
export function matchNotice(text, candidates, expectedFor) {
  const ls = lines(text);
  const plain = normNum(text);
  const used = new Set();
  return candidates.map((inv) => {
    const exp = expectedFor(inv);
    let found = false, suggested = exp, via = 'Erwartung';
    const num = normNum(inv.number);
    const byNumber = num.length >= 4 && plain.includes(num);
    // Zeile mit dem Rechnungsbetrag suchen
    let lineIdx = -1;
    for (let i = 0; i < ls.length; i++) {
      if (used.has(i)) continue;
      if (amountsIn(ls[i]).includes(inv.amount)) {
        // Gleiches Datum oder Nummer in der Nähe macht den Treffer sicherer
        const near = ls.slice(Math.max(0, i - 1), i + 2).join(' ');
        const dateHit = inv.date && datesIn(near).includes(inv.date);
        if (lineIdx < 0 || dateHit) lineIdx = i;
        if (dateHit) break;
      }
    }
    if (lineIdx >= 0) {
      found = true;
      used.add(lineIdx);
      const vals = amountsIn(ls[lineIdx]).filter((v) => v >= 0);
      const after = vals.slice(vals.indexOf(inv.amount) + 1).filter((v) => v <= inv.amount);
      if (after.length) {
        suggested = after[after.length - 1];
        via = 'Bescheid';
      }
    } else if (byNumber) {
      found = true;
    }
    return { invoiceId: inv.id, found, suggested, via };
  });
}
