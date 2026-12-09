// Libro de aperturas del bot: hace que juegue una apertura elegida (base lichess chess-openings, CC0).
let DATA = null;
export async function loadBook() {
  if (!DATA) DATA = fetch('vendor/opening-lines.json').then((r) => r.json()).then((d) => {
    d.lines = d.lines.map(([eco, name, s]) => ({ eco, name, fam: name.split(':')[0], sans: s.split(' ') }));
    const fams = {};
    for (const l of d.lines) (fams[l.fam] ||= { fam: l.fam, n: 0, vars: [] }).n++;
    for (const l of d.lines) if (l.name !== l.fam) fams[l.fam].vars.push(l.name);
    d.fams = Object.values(fams).sort((a, b) => b.n - a.n);
    return d;
  });
  return DATA;
}

// Nombre en español de la familia (cuando existe); las variantes quedan con su nombre original.
const KIND = { Variation: 'Variante', Variations: 'Variantes', Attack: 'Ataque', Gambit: 'Gambito', Countergambit: 'Contragambito',
  Defense: 'Defensa', Line: 'Línea', System: 'Sistema', Opening: 'Apertura', Accepted: 'aceptado', Declined: 'rehusado', Deferred: 'diferida' };
function partEs(p) {
  const w = p.trim().split(' ');
  const last = w[w.length - 1];
  if (w.length > 1 && KIND[last] && !['Accepted', 'Declined', 'Deferred'].includes(last)) return KIND[last] + ' ' + w.slice(0, -1).join(' ');
  return w.map((x) => (['Accepted', 'Declined'].includes(x) ? KIND[x] : x)).join(' ');
}
export function esName(d, name) {
  if (!name) return name;
  const i = name.indexOf(':');
  const fam = i < 0 ? name : name.slice(0, i);
  const es = (d && d.es[fam]) || fam;
  return i < 0 ? es : es + ': ' + name.slice(i + 1).split(',').map(partEs).join(', ');
}

// sel = { fam, name? }  → líneas de la selección (una variante incluye sus subvariantes)
export function linesFor(d, sel) {
  if (!sel) return [];
  return d.lines.filter((l) => l.fam === sel.fam && (!sel.name || l.name === sel.name || l.name.startsWith(sel.name + ',')));
}

// Próxima jugada del libro para la historia actual (al azar entre las líneas que siguen), o null.
export function bookMove(lines, history) {
  const n = history.length;
  const next = {};
  for (const l of lines) {
    if (l.sans.length <= n) continue;
    let ok = true;
    for (let i = 0; i < n; i++) if (l.sans[i] !== history[i]) { ok = false; break; }
    if (ok) next[l.sans[n]] = (next[l.sans[n]] || 0) + 1;
  }
  const opts = Object.entries(next);
  if (!opts.length) return null;
  let r = Math.random() * opts.reduce((s, [, w]) => s + w, 0);
  for (const [san, w] of opts) { r -= w; if (r <= 0) return san; }
  return opts[0][0];
}

// Línea más larga de la selección (para mostrar "Entras por …")
export function mainLine(lines, exact) {
  if (!lines.length) return [];
  const base = exact && lines.find((l) => l.name === exact);
  if (base) return base.sans;
  // prefijo común de todas las líneas
  const first = lines[0].sans;
  let k = first.length;
  for (const l of lines) { let i = 0; while (i < k && l.sans[i] === first[i]) i++; k = i; }
  return first.slice(0, k);
}
