// Mis aperturas: errores que repites en tus primeras jugadas, sacados de tus partidas analizadas.
// Solo lógica (sin pantalla): agrupa, ordena por lo que te costaron y entrega las posiciones para practicarlas.
import { Chess } from '../vendor/chess.js';
import { winPct } from './analysis.js';

export const OPFIX_PLIES = 24;      // primeras 12 jugadas de cada lado
const MIN_LOSS = 10;                // puntos de probabilidad de ganar que cuesta la jugada
const GRAVE = 20;                   // sin repetirse, solo entra si costó esto o más
const IDEA_LOSS = 15;               // la misma idea en posiciones distintas: se pide más, para no juntar casualidades
const clamp = (cp) => Math.max(-1500, Math.min(1500, cp));
const posKey = (fen) => fen.split(' ').slice(0, 4).join(' ');
const bare = (san) => san.replace(/[+#!?]/g, '');

// Un error por cada jugada tuya de la apertura que costó MIN_LOSS o más.
function slips(g) {
  const an = g.analysis, out = [];
  if (!an?.evals || g.startFen || g.variant || !g.myColor || !g.sans) return out;
  const me = g.myColor === 'w' ? 0 : 1;
  const win = (e) => { const w = winPct(clamp(e.cpW)); return me ? 100 - w : w; };
  const bad = new Map();   // primero con las evaluaciones, que es barato; solo se reproduce la partida si hay algo
  for (let i = me || 2; i < Math.min(g.sans.length, OPFIX_PLIES); i += 2) {
    const e0 = an.evals[i], e1 = an.evals[i + 1];
    if (!e0?.best || !e1) continue;
    const before = win(e0), loss = before - win(e1);
    if (loss >= MIN_LOSS && before >= 25) bad.set(i, loss);   // si ya estaba perdida, no es un error de apertura que valga la pena
  }
  if (!bad.size) return out;
  const c = new Chess(), last = Math.max(...bad.keys());
  for (let i = 0; i <= last; i++) {
    if (bad.has(i)) {
      const fen = c.fen(), u = an.evals[i].best;
      let best = null; try { best = new Chess(fen).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch {}
      if (best && best.san !== g.sans[i]) out.push({ key: posKey(fen), fen, ply: i, path: g.sans.slice(0, i), played: g.sans[i], bestUci: u, best: best.san, loss: bad.get(i), game: g });
    }
    try { c.move(g.sans[i]); } catch { break; }
  }
  return out;
}

// Devuelve [{ id, kind, color, items, n, cost, pct, … }], lo que más te cuesta primero.
// kind 'pos': la misma posición; 'idea': posiciones distintas con la misma respuesta buena a la misma jugada rival
// (por ejemplo, te juegan e5 y la buena era d5); 'one': una sola vez, pero grave.
export function openingMistakes(games, color, max = 12) {
  const all = games.filter((g) => g.myColor === color).flatMap(slips);
  const byPos = new Map();
  for (const s of all) (byPos.get(s.key) || byPos.set(s.key, []).get(s.key)).push(s);
  const uniq = (xs) => new Set(xs.map((x) => x.game.id)).size;
  const used = new Set(), out = [];
  const add = (kind, id, xs) => {
    xs.forEach((x) => used.add(x));
    xs.sort((a, b) => b.game.date - a.game.date);
    const gs = [...new Map(xs.map((x) => [x.game.id, x.game])).values()];
    out.push({ id: `${color}:${id}`, kind, color, items: xs, n: gs.length, last: xs[0].game.date,
      loss: xs.reduce((s, x) => s + x.loss, 0) / xs.length, cost: xs.reduce((s, x) => s + x.loss, 0),
      pct: Math.round(gs.reduce((s, g) => s + (g.myScore ?? 0.5), 0) / gs.length * 100) });
  };
  for (const [k, xs] of byPos) if (uniq(xs) >= 2) add('pos', k, xs);
  const byIdea = new Map();
  for (const s of all) {
    if (used.has(s)) continue;
    const k = `${bare(s.path.at(-1))}>${bare(s.best)}`;
    (byIdea.get(k) || byIdea.set(k, []).get(k)).push(s);
  }
  for (const [k, xs] of byIdea) if (uniq(xs) >= 2 && xs.reduce((t, x) => t + x.loss, 0) / xs.length >= IDEA_LOSS) add('idea', k, xs);
  for (const s of all) if (!used.has(s) && s.loss >= GRAVE) add('one', s.key, [s]);
  const rank = (x) => x.cost * (x.n >= 2 ? 1.5 : 1);
  return out.sort((a, b) => rank(b) - rank(a) || b.last - a.last).slice(0, max);
}
