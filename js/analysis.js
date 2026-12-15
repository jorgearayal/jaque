// Análisis post-partida con Stockfish: evaluación por jugada, clasificación y precisión.
import { Chess } from '../vendor/chess.js';

export function winPct(cpWhite) {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cpWhite)) - 1);
}

// Convierte score (desde el lado que mueve) a centipeones desde blancas.
export function toWhiteCp(score, turn) {
  let cp = score.mate != null ? (score.mate > 0 ? 10000 - score.mate * 10 : -10000 - score.mate * 10) : score.cp;
  if (score.mate === 0) cp = -10000; // mate recibido
  return turn === 'w' ? cp : -cp;
}

export function fmtEval(cpW, mateInfo) {
  if (mateInfo != null) return (mateInfo > 0 ? '#' : '#-') + Math.abs(mateInfo);
  const v = cpW / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}

const CLS = [
  { min: 30, key: 'blunder', label: 'Error grave', sym: '??' },
  { min: 20, key: 'mistake', label: 'Error', sym: '?' },
  { min: 10, key: 'inaccuracy', label: 'Imprecisión', sym: '?!' },
];

export async function analyzeGame(engine, sanMoves, onProgress, startFen, goCmd = 'go depth 13 movetime 1500') {
  const chess = new Chess(startFen);
  const fens = [chess.fen()];
  const uci = [];
  for (const san of sanMoves) {
    const m = chess.move(san);
    uci.push(m.from + m.to + (m.promotion || ''));
    fens.push(chess.fen());
  }
  await engine.configure({ UCI_LimitStrength: false, 'Skill Level': 20 });
  await engine.newGame();
  const evals = [];
  for (let i = 0; i < fens.length; i++) {
    const c = new Chess(fens[i]);
    if (c.isGameOver()) {
      let cpW = 0, mate = null;
      if (c.isCheckmate()) { cpW = c.turn() === 'w' ? -10000 : 10000; mate = 0; }
      evals.push({ cpW, mate, best: null, pv: [] });
    } else {
      const r = await engine.search(fens[i], goCmd);
      const cpW = toWhiteCp(r.score, c.turn());
      const mate = r.score.mate != null ? (c.turn() === 'w' ? r.score.mate : -r.score.mate) : null;
      evals.push({ cpW, mate, best: r.best, pv: r.pv });
    }
    onProgress && onProgress((i + 1) / fens.length);
  }
  // clasificación de cada jugada
  const moves = sanMoves.map((san, i) => {
    const turn = new Chess(fens[i]).turn();
    const before = winPct(clampCp(evals[i].cpW));
    const after = winPct(clampCp(evals[i + 1].cpW));
    const loss = Math.max(0, turn === 'w' ? before - after : after - before);
    const isBest = evals[i].best === uci[i];
    let cls = null;
    if (!isBest) for (const c of CLS) if (loss >= c.min) { cls = c; break; }
    const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
    return { san, uci: uci[i], turn, loss, cls, isBest, acc, bestUci: evals[i].best };
  });
  const sum = { w: { acc: [], blunder: 0, mistake: 0, inaccuracy: 0 }, b: { acc: [], blunder: 0, mistake: 0, inaccuracy: 0 } };
  for (const m of moves) {
    sum[m.turn].acc.push(m.acc);
    if (m.cls) sum[m.turn][m.cls.key]++;
  }
  for (const s of Object.values(sum)) {
    s.accuracy = s.acc.length ? Math.round(harmonicish(s.acc)) : null;
    delete s.acc;
  }
  return { fens, evals, moves, summary: sum };
}

function clampCp(cp) { return Math.max(-1500, Math.min(1500, cp)); }

// mezcla de media aritmética y armónica (penaliza los errores grandes, como lichess)
function harmonicish(arr) {
  const a = arr.reduce((s, x) => s + x, 0) / arr.length;
  const h = arr.length / arr.reduce((s, x) => s + 1 / Math.max(1, x), 0);
  return (a + h) / 2;
}

// Convierte una jugada UCI a SAN en una posición.
export function uciToSan(fen, u) {
  if (!u) return '';
  try {
    const c = new Chess(fen);
    return c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san;
  } catch { return u; }
}

// ---------- formato compacto para la nube (v2) ----------
// Por cada posición: evaluación desde blancas en centipeones (int16) y mejor jugada (16 bits: origen, destino, coronación),
// en base64. Los mates van aparte. La clasificación de cada jugada no se guarda: se recalcula igual que en analyzeGame.
// Unos 0,5 KB por partida en vez de unos 7 KB.
const PROMO = ['', 'q', 'r', 'b', 'n'];
const sqIdx = (s) => (s.charCodeAt(0) - 97) + (s.charCodeAt(1) - 49) * 8;
const sqName = (i) => String.fromCharCode(97 + (i & 7)) + String.fromCharCode(49 + (i >> 3));
function encUci(u) {
  if (!u || u.length < 4) return 0xffff;
  return sqIdx(u.slice(0, 2)) | (sqIdx(u.slice(2, 4)) << 6) | (Math.max(0, PROMO.indexOf(u[4] || '')) << 12);
}
function decUci(x) {
  if (x === 0xffff) return null;
  return sqName(x & 63) + sqName((x >> 6) & 63) + PROMO[(x >> 12) & 7];
}
export function packAnalysis(a) {
  if (!a || a.v === 2 || !Array.isArray(a.evals)) return a;
  const n = a.evals.length, dv = new DataView(new ArrayBuffer(n * 4)), m = [];
  a.evals.forEach((e, i) => {
    dv.setInt16(i * 4, Math.max(-32767, Math.min(32767, Math.round(e.cpW || 0))));
    dv.setUint16(i * 4 + 2, encUci(e.best));
    if (e.mate != null) m.push([i, e.mate]);
  });
  let s = ''; const u8 = new Uint8Array(dv.buffer);
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return { v: 2, ...(a.quick ? { quick: 1 } : {}), e: btoa(s), ...(m.length ? { m } : {}), summary: a.summary };
}
export function unpackAnalysis(p, sans, startFen) {
  if (!p || p.v !== 2) return p;
  try {
    const bin = atob(p.e || ''), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dv = new DataView(u8.buffer), n = u8.length >> 2, mates = new Map(p.m || []);
    const evals = [];
    for (let i = 0; i < n; i++) evals.push({ cpW: dv.getInt16(i * 4), mate: mates.has(i) ? mates.get(i) : null, best: decUci(dv.getUint16(i * 4 + 2)) });
    const chess = new Chess(startFen), moves = [];
    for (let i = 0; i < sans.length && i + 1 < evals.length; i++) {
      const turn = chess.turn(), mv = chess.move(sans[i]);
      const uci = mv.from + mv.to + (mv.promotion || '');
      const before = winPct(clampCp(evals[i].cpW)), after = winPct(clampCp(evals[i + 1].cpW));
      const loss = Math.max(0, turn === 'w' ? before - after : after - before);
      const isBest = evals[i].best === uci;
      let cls = null;
      if (!isBest) for (const c of CLS) if (loss >= c.min) { cls = c.key; break; }
      moves.push({ cls, isBest, best: evals[i].best });
    }
    return { ...(p.quick ? { quick: 1 } : {}), evals, moves, summary: p.summary };
  } catch (e) { console.warn('análisis comprimido inválido', e); return null; }
}
