// Las ideas detrás de tus partidas. Solo lógica (sin pantalla) y sin IA generativa: todo sale de las reglas y de Stockfish.
// - pickMoments: las 2 o 3 jugadas tuyas donde la posición empeoró mucho (ahí se pregunta «¿qué buscabas?»).
// - buildStory: la partida contada por tramos, con el plan que mostró cada bando y lo que pedía la posición.
// - goalsFor: las intenciones posibles de una jugada, según lo que la jugada hace en el tablero.
// - studyMoment / verdict: contrasta la idea del jugador con lo que pasaba, y nombra la causa del error.
// - causesSummary: qué causas se repiten.
import { Chess } from '../vendor/chess.js';
import { winPct } from './analysis.js';
import { passFen, describeMove, material } from './teach.js';

const NAME = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const PLUR = { p: 'peones', n: 'caballos', b: 'alfiles', r: 'torres', q: 'damas' };
const ART = { p: 'el', n: 'el', b: 'el', r: 'la', q: 'la', k: 'el' };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = 'abcdefgh';
const clamp = (cp) => Math.max(-1500, Math.min(1500, cp));
const opp = (s) => (s === 'w' ? 'b' : 'w');
const the = (t, sq) => `${ART[t]} ${NAME[t]}${sq ? ` de ${sq}` : ''}`;
const de = (x) => `de ${x}`.replace(/^de el /, 'del ');
const a_ = (x) => `a ${x}`.replace(/^a el /, 'al ');
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const rel = (sq, s) => (s === 'w' ? +sq[1] : 9 - +sq[1]);     // fila vista desde el bando s
const fi = (sq) => FILES.indexOf(sq[0]);
const uciMove = (c, u) => c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
const tryUci = (fen, u) => { if (!u) return null; try { return uciMove(new Chess(fen), u); } catch { return null; } };
const winOf = (ev, s) => { const w = winPct(clamp(ev.cpW)); return s === 'w' ? w : 100 - w; };
export const moveNo = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '...' : '.'}`;

function pieces(c, side) {
  const out = [];
  for (const row of c.board()) for (const x of row) if (x && x.color === side) out.push({ sq: x.square, type: x.type });
  return out;
}
const kingSq = (c, s) => pieces(c, s).find((p) => p.type === 'k').sq;
function ring(sq) {
  const f = fi(sq), r = +sq[1], out = [];
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (f + i >= 0 && f + i < 8 && r + j >= 1 && r + j <= 8) out.push(FILES[f + i] + (r + j));
  return out;
}
const pawnsOn = (c, s) => { const m = Array.from({ length: 8 }, () => []); for (const p of pieces(c, s)) if (p.type === 'p') m[fi(p.sq)].push(+p.sq[1]); return m; };
function isPassed(c, sq, s) {
  const e = pawnsOn(c, opp(s)), f = fi(sq), r = +sq[1];
  for (const k of [f - 1, f, f + 1]) if (e[k] && e[k].some((x) => (s === 'w' ? x > r : x < r))) return false;
  return true;
}
const bal = (fen, s) => { const m = material(fen); return m[s] - m[opp(s)]; };
const castledSide = (c, s) => { const k = kingSq(c, s); if (rel(k, s) > 2) return null; return 'gh'.includes(k[0]) ? 'k' : 'abc'.includes(k[0]) ? 'q' : null; };

function replay(rec) {
  const c = new Chess(rec.startFen || undefined), fens = [c.fen()], played = [];
  for (const s of rec.sans) { played.push(c.move(s)); fens.push(c.fen()); }
  return { fens, played };
}
const stateWords = (p) => (p >= 90 ? 'con ventaja decisiva' : p >= 70 ? 'claramente mejor' : p >= 58 ? 'un poco mejor' : p > 42 ? 'en igualdad' : p > 30 ? 'un poco peor' : p > 10 ? 'claramente peor' : 'casi perdido');
const nonPawn = (fen) => { let s = 0; for (const ch of fen.split(' ')[0]) { const k = ch.toLowerCase(); if ('nbrq'.includes(k)) s += VAL[k]; } return s; };

// ================================================================ momentos para preguntar
// Las jugadas tuyas que más empeoraron la posición: desde una posición que aún se podía jugar, y separadas entre sí.
export function pickMoments(rec, data, max = 3) {
  const me = rec.myColor, ev = data && data.evals;
  if (!me || !ev || ev.length < rec.sans.length + 1) return [];
  const all = [];
  for (let i = me === 'w' ? 0 : 1; i < rec.sans.length; i += 2) {
    const before = winOf(ev[i], me), after = winOf(ev[i + 1], me), loss = before - after;
    if (loss < 15 || before < 25 || !ev[i].best) continue;
    all.push({ ply: i, loss, before, after });
  }
  const out = [];
  for (const m of all.sort((a, b) => b.loss - a.loss)) {
    if (out.some((x) => Math.abs(x.ply - m.ply) < 4)) continue;
    out.push(m);
    if (out.length >= max) break;
  }
  return out.sort((a, b) => a.ply - b.ply);
}

// ================================================================ el relato
// Qué plan mostró `s` entre las jugadas a y b (b sin incluir), según lo que jugó. Devuelve los temas, el más claro primero.
function themes(R, a, b, s, fmt) {
  const { fens, played } = R, out = [];
  const mv = [];
  for (let i = a; i < b; i++) if (played[i].color === s) mv.push({ i, m: played[i], after: new Chess(fens[i + 1]) });
  if (!mv.length) return out;
  const names = (xs, n = 3) => list([...new Set(xs.map((x) => fmt(x.m.san.replace(/[+#]/g, ''))))].slice(0, n));
  const end = new Chess(fens[b]), ek = kingSq(end, opp(s)), wing = 'abc'.includes(ek[0]) ? 'q' : 'fgh'.includes(ek[0]) ? 'k' : null;
  // piezas que se acercan al rey rival
  const near = mv.filter(({ i, m, after }) => i >= 8 && m.piece !== 'p' && m.piece !== 'k' &&
    (!m.captured || /[+#]/.test(m.san)) && ring(kingSq(after, opp(s))).some((q) => after.attackers(q, s).includes(m.to)));
  const checks = mv.filter(({ m }) => /[+#]/.test(m.san));
  if (near.length >= 3 || (near.length >= 2 && checks.length >= 1)) out.push({ id: 'king', score: 2 + near.length * 0.7 + checks.length * 0.5, noun: 'el ataque al rey',
    tu: `fuiste por el rey (${names(near)})`, el: `fue por tu rey (${names(near)})` });
  // peones
  const pawns = mv.filter(({ m }) => m.piece === 'p');
  const passed = pawns.filter(({ m, after }) => rel(m.to, s) >= 4 && after.get(m.to)?.type === 'p' && isPassed(after, m.to, s));
  const prom = mv.filter(({ m }) => m.promotion);
  if (prom.length) out.push({ id: 'promo', score: 7, noun: 'la coronación', tu: `coronaste un peón (${names(prom)})`, el: `coronó un peón (${names(prom)})` });
  else if (passed.length >= 2 && a >= 16) out.push({ id: 'passed', score: 2.5 + passed.length * 0.6, noun: 'el peón pasado', tu: `empujaste tu peón pasado (${names(passed)})`, el: `empujó su peón pasado (${names(passed)})` });
  const storm = wing ? pawns.filter(({ m }) => rel(m.to, s) >= 4 && (wing === 'k' ? 'fgh' : 'abc').includes(m.to[0]) && Math.abs(fi(m.to) - fi(ek)) <= 2) : [];
  if (storm.length >= 2 && castledSide(end, opp(s)) && !passed.length) out.push({ id: 'storm', score: 3 + storm.length * 0.6, noun: 'el avance de peones contra el rey',
    tu: `lanzaste los peones contra su rey (${names(storm)})`, el: `lanzó los peones contra tu rey (${names(storm)})` });
  for (const [w, fs, txt] of [['q', 'abc', 'en el flanco de dama'], ['k', 'fgh', 'en el flanco de rey']]) {
    if (w === wing) continue;
    const ex = pawns.filter(({ m, i }) => i >= 8 && fs.includes(m.to[0]) && rel(m.to, s) >= 4);
    if (ex.length >= 2 && passed.length < 2) out.push({ id: 'space' + w, score: 1.8 + ex.length * 0.4, noun: `el espacio ${txt}`, tu: `ganaste espacio ${txt} (${names(ex)})`, el: `ganó espacio ${txt} (${names(ex)})` });
  }
  const brk = pawns.filter(({ m, i, after }) => i >= 8 && !m.captured && 'cdef'.includes(m.to[0]) && rel(m.to, s) >= 4 && rel(m.to, s) <= 5 &&
    pieces(after, opp(s)).some((p) => p.type === 'p' && 'cdef'.includes(p.sq[0]) && after.attackers(p.sq, s).includes(m.to)));
  if (brk.length) out.push({ id: 'break', score: 2.2, noun: 'la ruptura en el centro', tu: `rompiste en el centro con ${names(brk, 2)}`, el: `rompió en el centro con ${names(brk, 2)}` });
  // torres en columnas sin peones propios
  const rooks = mv.filter(({ i, m, after }) => i >= 12 && m.piece === 'r' && !m.captured && !pawnsOn(after, s)[fi(m.to)].length && !(rel(m.to, s) > 1 && +m.from[0] === +m.to[0]));
  const col = [...new Set(rooks.map(({ m }) => m.to[0]))];
  if (rooks.length && col.length <= 2 && nonPawn(fens[b]) > 10) out.push({ id: 'file', score: 1.4 + rooks.length * 0.4, noun: `la columna ${col[0]}`, tu: `llevaste ${rooks.length > 1 ? 'las torres' : 'la torre'} a ${col.length > 1 ? `las columnas ${list(col)}` : `la columna ${col[0]}`}`, el: `llevó ${rooks.length > 1 ? 'las torres' : 'la torre'} a ${col.length > 1 ? `las columnas ${list(col)}` : `la columna ${col[0]}`}` });
  // presión: dos o más piezas que se suman contra el mismo peón
  let best = null;
  for (const p of pieces(end, opp(s))) {
    if (p.type !== 'p') continue;
    const at = end.attackers(p.sq, s);
    const adds = mv.filter(({ i, m }) => i >= 10 && m.piece !== 'k' && m.piece !== 'p' && at.includes(m.to) && end.get(m.to)?.type === m.piece);
    if (adds.length >= 2 && at.length >= end.attackers(p.sq, opp(s)).length && (!best || adds.length > best.n)) best = { n: adds.length, sq: p.sq, adds };
  }
  if (best) out.push({ id: 'press', score: 2 + best.n * 0.4, noun: `la presión sobre ${best.sq}`, tu: `sumaste piezas contra el peón de ${best.sq} (${names(best.adds)})`, el: `sumó piezas contra tu peón de ${best.sq} (${names(best.adds)})` });
  // rey activo en el final
  const km = mv.filter(({ m }) => m.piece === 'k' && !/O-O/.test(m.san));
  if (km.length >= 3 && nonPawn(fens[a]) <= 26 && rel(kingSq(end, s), s) >= 4) out.push({ id: 'kingact', score: 1.6, noun: 'el rey activo', tu: 'llevaste tu rey al centro de la lucha', el: 'llevó su rey al centro de la lucha' });
  // desarrollo
  const home = s === 'w' ? '1' : '8';
  const dev = mv.filter(({ i, m }) => i < 24 && 'nb'.includes(m.piece) && m.from[1] === home);
  const cas = mv.find(({ m }) => /O-O/.test(m.san));
  if (dev.length >= 2 || cas) {
    const n = dev.length;
    const t = (sac, enr) => [n ? `${sac} ${n > 1 ? `${n} piezas` : 'una pieza'}` : '', cas ? `${enr} ${/O-O-O/.test(cas.m.san) ? 'largo' : 'corto'}` : ''].filter(Boolean);
    out.push({ id: 'dev', score: 1.2 + n * 0.25 + (cas ? 0.4 : 0), noun: 'el desarrollo', tu: t('desarrollaste', 'enrocaste'), el: t('desarrolló', 'enrocó') });
  }
  return out.sort((x, y) => y.score - x.score);
}

// Lo que la estructura le pide a cada bando. Cada idea se cuenta una sola vez por partida.
function structure(fen, me, ply) {
  const c = new Chess(fen), you = opp(me), out = [];
  const a = castledSide(c, me), b = castledSide(c, you), np = nonPawn(fen);
  const queens = pieces(c, 'w').concat(pieces(c, 'b')).filter((p) => p.type === 'q').length === 2;
  if (a && b && a !== b && queens && np > 40) out.push({ id: 'opp', t: 'Enroques opuestos: los dos pueden avanzar peones contra el rey rival sin debilitar el propio, así que manda quien llegue primero. Cada jugada que no ataca ni frena el ataque del otro cuesta mucho.' });
  const pw = { [me]: pawnsOn(c, me), [you]: pawnsOn(c, you) };
  const has = (s, f, r) => pw[s][FILES.indexOf(f)].includes(s === 'w' ? r : 9 - r);
  for (const s of [me, you]) {
    if (np > 30 && pw[s][3].length === 1 && !pw[s][2].length && !pw[s][4].length && has(s, 'd', 4) && !pw[opp(s)][3].length) {
      const front = `d${s === 'w' ? 5 : 4}`;
      out.push(s === me
        ? { id: 'iqp', t: `Tienes el peón de d${s === 'w' ? 4 : 5} aislado. Pide piezas activas y ataque: cada cambio de piezas lo vuelve más débil.` }
        : { id: 'iqpR', t: `Tu rival tiene aislado el peón de d${s === 'w' ? 4 : 5}. El plan es bloquearlo en ${front}, cambiar piezas menores y después presionarlo.` });
    }
  }
  const wChain = has2(pw, me, 'w'), bChain = has2(pw, me, 'b');
  function has2(p, _, s) { const o = opp(s), v = (x, f, r) => p[x][FILES.indexOf(f)].includes(r); return s === 'w' ? v('w', 'd', 4) && v('w', 'e', 5) && v('b', 'd', 5) && v('b', 'e', 6) : v('w', 'e', 4) && v('w', 'd', 5) && v('b', 'e', 5) && v('b', 'd', 6) && !!o; }
  if (wChain) out.push({ id: 'chain', t: `Centro cerrado con e5 y d4 contra d5 y e6. ${me === 'w' ? 'Tú tienes espacio en el flanco de rey y tu rival busca romper con c5 o f6.' : 'Tu rival tiene espacio en el flanco de rey; tu plan es romper con c5 o f6.'}` });
  if (bChain) out.push({ id: 'chain', t: `Centro cerrado con e4 y d5 contra e5 y d6. ${me === 'b' ? 'Tu ruptura es f5 y la de tu rival, c5.' : 'Tu ruptura es c5 y la de tu rival, f5.'}` });
  const openC = ['d', 'e'].filter((f) => !pw.w[FILES.indexOf(f)].length && !pw.b[FILES.indexOf(f)].length);
  if (ply >= 14 && np > 34 && openC.length) {
    for (const s of [me, you]) {
      const k = kingSq(c, s);
      if ('de'.includes(k[0]) && rel(k, s) <= 2) out.push(s === me
        ? { id: 'kc', t: `Tu rey sigue en el centro con la columna ${openC[0]} abierta: ponerlo a salvo es lo primero.` }
        : { id: 'kcR', t: `El rey rival sigue en el centro con la columna ${openC[0]} abierta: es el momento de abrir líneas, antes de que enroque.` });
    }
    if (openC.length === 2 && !out.length) out.push({ id: 'open', t: 'Centro abierto: pesan más las piezas activas y las amenazas que los planes lentos de peones.' });
  }
  return out;
}

// Qué se ganó o perdió entre dos posiciones, visto por `s`: «la dama a cambio de un alfil». { net, text }
const count = (fen, s) => { const o = { q: 0, r: 0, b: 0, n: 0, p: 0 }; for (const p of pieces(new Chess(fen), s)) if (p.type in o) o[p.type]++; return o; };
function exchange(from, to, s) {
  const net = bal(to, s) - bal(from, s), d = Math.abs(net);
  const a = count(from, s), b = count(to, s), x = count(from, opp(s)), y = count(to, opp(s)), mine = {}, his = {};
  let odd = false;
  for (const t of 'qrbnp') { const l = a[t] - b[t], w = x[t] - y[t]; if ((l < 0 || w < 0) && t !== 'p') odd = true; const c = Math.min(l, w); mine[t] = l - c; his[t] = w - c; }
  // alfil y caballo valen lo mismo: se cancelan entre sí
  for (const [t, u] of [['b', 'n'], ['n', 'b']]) { const c = Math.max(0, Math.min(mine[t], his[u])); mine[t] -= c; his[u] -= c; }
  const say = (o) => [...'qrbnp'].filter((t) => o[t] > 0).map((t) => (t === 'q' ? 'la dama' : o[t] > 1 ? `${['', '', 'dos', 'tres', 'cuatro', 'cinco'][o[t]] || o[t]} ${PLUR[t]}` : t === 'r' ? 'una torre' : `un ${NAME[t]}`));
  const [got, gave] = net > 0 ? [say(his), say(mine)] : [say(mine), say(his)];
  const text = !d ? '' : odd || !got.length || got.length + gave.length > 3 ? (d > 9 ? 'mucho material' : d === 1 ? 'un peón' : `${d} puntos de material`) : list(got) + (gave.length ? ` a cambio de ${list(gave)}` : '');
  return { net, text };
}
const mvTag = (i, san, fmt) => `<b class="mv" data-ply="${i + 1}">${moveNo(i)} ${fmt(san)}</b>`;

// Devuelve { headline, parts: [{ kind: 'text', title, from, to, lines } | { kind: 'moment', ply, … }], close }.
export function buildStory(rec, data, moments = pickMoments(rec, data), fmt = (s) => s) {
  const R = replay(rec), { fens, played } = R, me = rec.myColor, you = opp(me), ev = data.evals, n = played.length;
  const wp = ev.map((e) => winOf(e, me));
  let endAt = fens.findIndex((f, i) => i >= 10 && nonPawn(f) <= 26);
  if (endAt < 0) endAt = n;
  const opEnd = Math.min(20, endAt, n);
  // cortes: fases y momentos. Un tramo muy corto se une al siguiente.
  const cuts = new Set([0, n]);
  for (const x of [opEnd, endAt]) if (x > 5 && x < n - 3 && !moments.some((m) => Math.abs(m.ply - x) < 6)) cuts.add(x);
  for (const m of moments) { cuts.add(m.ply); cuts.add(m.ply + 1); }
  const C = [...cuts].sort((a, b) => a - b), parts = [], told = new Set(), used = new Set();
  const safe = (t) => String(t).replace(/[&<>"]/g, ''), opening = rec.opening ? safe(rec.opening).split(':')[0].trim() : null;
  const momAt = new Map(moments.map((m) => [m.ply, m]));
  let balAt = 0;
  for (let k = 0; k + 1 < C.length; k++) {
    const a = C[k], b = C[k + 1];
    if (momAt.has(a)) { parts.push({ kind: 'moment', ...momAt.get(a), san: rec.sans[a], gift: a && wp[a] - wp[a - 1] >= 20 ? a - 1 : null }); continue; }
    if (a >= b) continue;
    const lines = [];
    const phase = a < 8 ? 'op' : a >= endAt ? 'end' : 'mid';
    if (a === 0 && opening) lines.push(`Se jugó <b>${opening}</b>${rec.opening.includes(':') ? `, ${safe(rec.opening).split(':')[1].trim()}` : ''}, con ${me === 'w' ? 'blancas' : 'negras'} para ti.`);
    const T = themes(R, a, b, me, fmt).slice(0, 2), Y = themes(R, a, b, you, fmt).slice(0, 2);
    if (T.length) lines.push(`${cap(list(T.flatMap((t) => t.tu)))}.`);
    if (Y.length) lines.push(`Tu rival ${list(Y.flatMap((t) => t.el))}.`);
    // cambios y balance de material (si el tramo termina a mitad de un cambio, se cuenta en el siguiente)
    const open = b < n && played[b - 1].captured;
    if (!open) {
      const x = [count(fens[balAt], me), count(fens[balAt], you)], y = [count(fens[b], me), count(fens[b], you)];
      const swap = [...'qrbn'].filter((t) => x[0][t] > y[0][t] && x[1][t] > y[1][t]).map((t) => PLUR[t]);
      const ex = exchange(fens[balAt], fens[b], me);
      if (swap.length) lines.push(`Se cambiaron ${list(swap.map((t) => (t === 'damas' ? 'las damas' : t)))}${swap[0] === 'damas' && !told.has('noq') && Math.abs(ex.net) < 3 ? '. Sin damas pesan más los peones y la actividad de las piezas que el ataque directo' : ''}.`);
      if (swap[0] === 'damas') told.add('noq');
      if (ex.net) lines.push(ex.net > 0 ? `En el camino ganaste ${ex.text}.` : `En el camino perdiste ${ex.text}.`);
      balAt = b;
    }
    // lo que pedía la estructura
    for (const st of structure(fens[b], me, b)) if (!told.has(st.id)) { told.add(st.id); lines.push(`<span class="rl-plan">${st.t}</span>`); break; }
    // vaivenes dentro del tramo: regalos del rival y errores tuyos menores
    let g = null, s2 = null;
    for (let i = a; i < b; i++) {
      const d = wp[i + 1] - wp[i];
      if (played[i].color === you && d >= 20 && (!g || d > g.d)) g = { i, d };
      if (played[i].color === me && -d >= 12 && (!s2 || -d > s2.d)) s2 = { i, d: -d };
    }
    if (g) {
      const j = g.i + 1, kept = j < n && wp[j] - wp[j + 1] < 8, forced = new Chess(fens[j]).inCheck();
      // si la oportunidad es justo el momento que viene, no se adelanta: se cuenta después de responder
      if (!momAt.has(j)) lines.push(`Con ${mvTag(g.i, rec.sans[g.i], fmt)} tu rival se equivocó${forced || j >= n ? '' : kept ? ` y lo aprovechaste con ${mvTag(j, rec.sans[j], fmt)}` : ', pero la oportunidad pasó de largo'}.`);
    }
    if (s2) lines.push(`También cediste terreno con ${mvTag(s2.i, rec.sans[s2.i], fmt)}.`);
    // en qué queda: solo si cambió de estado o cierra el tramo antes de un momento
    const sa = stateWords(wp[a]), sb = stateWords(wp[b]);
    const mate = played[n - 1].san.includes('#');
    if (b === n) {
      const sc = rec.result === '1/2-1/2' ? 0.5 : rec.result === (me === 'w' ? '1-0' : '0-1') ? 1 : 0;
      const how = mate ? 'por jaque mate' : /tiempo/i.test(rec.reason || '') ? 'por tiempo' : /abandon/i.test(rec.reason || '') ? 'por abandono' : '';
      lines.push(sc === 0.5 ? 'La partida terminó en tablas.' : `${sc ? 'Ganaste' : 'Perdiste'}${how ? ` ${how}` : ''}${!mate && how === 'por tiempo' ? `, en una posición donde estabas ${sb}` : ''}.`);
    } else lines.push(sa === sb || a === 0 ? `Llegas a la jugada ${Math.floor(b / 2) + 1} ${sb}.` : `Pasaste de estar ${sa} a estar ${sb}.`);
    const lead = T.find((t) => t.id !== 'dev' && !used.has(t.id)) || Y.find((t) => t.id !== 'dev' && !used.has('r' + t.id));
    let title = phase === 'op' ? 'La apertura' : b === n ? 'El desenlace' : null;
    if (!title) {
      if (lead && T.includes(lead)) { used.add(lead.id); title = cap(lead.noun); }
      else if (lead) { used.add('r' + lead.id); title = `Tu rival: ${lead.noun}`; }
      else title = phase === 'end' ? 'El final' : 'El medio juego';
    }
    parts.push({ kind: 'text', title, from: a, to: b, lines });
  }
  // titular: el giro de la partida
  const sc = rec.result === '1/2-1/2' ? 0.5 : rec.result === (me === 'w' ? '1-0' : '0-1') ? 1 : 0;
  const top = [...moments].sort((x, y) => y.loss - x.loss)[0];
  const peak = Math.max(...wp.slice(8)), low = Math.min(...wp.slice(8));
  const headline = !moments.length ? (sc === 1 ? 'Una victoria sin sobresaltos: tu posición nunca se cayó' : sc ? 'Unas tablas parejas de principio a fin' : 'Tu rival fue sumando de a poco, sin un error tuyo que lo explique')
    : sc === 0 ? (peak >= 70 ? `Estuviste claramente mejor, y la partida se fue en la jugada ${Math.floor(top.ply / 2) + 1}` : `La historia cambió en la jugada ${Math.floor(top.ply / 2) + 1}`)
      : sc === 1 ? (low <= 30 ? 'Ganaste una partida que estuviste cerca de perder' : `Ganaste, aunque la jugada ${Math.floor(top.ply / 2) + 1} pudo costarte caro`)
        : `Tablas, con un vuelco en la jugada ${Math.floor(top.ply / 2) + 1}`;
  return { headline, parts };
}

// ================================================================ qué buscabas
// Qué cosas hace una jugada, como intenciones posibles. Las cinco últimas sirven para cualquier jugada.
function purposes(fen, m) {
  const side = m.color, them = opp(side), b = new Chess(fen), x = new Chess(fen); x.move(m.san);
  const out = [], add = (id, t, extra = {}) => { if (!out.some((o) => o.id === id)) out.push({ id, t, ...extra }); };
  if (/O-O/.test(m.san)) add('safe', 'Poner el rey a salvo');
  else if (m.piece === 'k') { if (b.inCheck()) add('safe', 'Salir del jaque'); else if (nonPawn(fen) > 26) add('safe', 'Poner el rey en una casilla más segura'); else add('kingact', 'Activar el rey'); }
  if (m.captured) {
    const back = x.attackers(m.to, them).length > 0;
    if (back && Math.abs(VAL[m.captured] - VAL[m.piece]) <= 1) add('trade', m.piece === 'q' ? 'Cambiar las damas' : 'Cambiar piezas');
    else add('win', `Ganar ${the(m.captured, m.to)}`, { sq: m.to });
  }
  const k = kingSq(x, them), zone = ring(k), traded = out.some((o) => o.id === 'trade');
  if (!traded && (/[+#]/.test(m.san) || (!m.captured && m.piece !== 'k' && (!'de'.includes(k[0]) || +fen.split(' ')[5] > 14) && zone.some((q) => x.attackers(q, side).includes(m.to) && !b.attackers(q, side).includes(m.from))) ||
    (m.piece === 'p' && rel(m.to, side) >= 4 && Math.abs(fi(m.to) - fi(k)) <= 1 && !'de'.includes(k[0])))) add('king', 'Atacar al rey rival', { sq: k });
  const hit = pieces(x, them).filter((p) => p.type !== 'k' && x.attackers(p.sq, side).includes(m.to) && !b.attackers(p.sq, side).includes(m.from))
    .sort((p, q) => (VAL[q.type] - VAL[p.type]))[0];
  if (hit && !traded && (hit.type !== 'p' || (!m.captured && !x.attackers(hit.sq, them).length))) add('threat', `Amenazar ${the(hit.type, hit.sq)}`, { sq: hit.sq, type: hit.type });
  if (b.attackers(m.from, them).length && m.piece !== 'p') add('escape', `Mover ${the(m.piece)} porque estaba ${ART[m.piece] === 'la' ? 'atacada' : 'atacado'}`, { sq: m.to });
  const shut = pieces(b, side).filter((p) => 'qr'.includes(p.type) && p.sq !== m.from && b.attackers(p.sq, them).length > x.attackers(p.sq, them).length)[0];
  if (shut) add('block', m.captured ? `Quitar de encima al que atacaba ${the(shut.type, shut.sq)}` : `Tapar el ataque ${a_(the(shut.type, shut.sq))}`, { sq: shut.sq });
  const saved = pieces(b, side).filter((p) => p.sq !== m.from && !'kq'.includes(p.type) && b.attackers(p.sq, them).length && x.get(p.sq)?.color === side &&
    x.attackers(p.sq, side).includes(m.to) && !b.attackers(p.sq, side).includes(m.from)).sort((p, q) => VAL[q.type] - VAL[p.type])[0];
  if (saved) add('defend', `Defender ${the(saved.type, saved.sq)}`, { sq: saved.sq });
  if (m.piece === 'p' && !m.captured) add('space', 'Ganar espacio o abrir líneas');
  if ('nb'.includes(m.piece) && m.from[1] === (side === 'w' ? '1' : '8')) add('develop', `Desarrollar ${the(m.piece)}`);
  if (m.piece === 'r' && !pawnsOn(x, side)[fi(m.to)].length) add('file', `Ocupar la columna ${m.to[0]}`);
  return out;
}
export function goalsFor(fen, san) {
  const m = new Chess(fen).move(san), p = purposes(fen, m).slice(0, 4);
  if (m.piece !== 'p' && m.piece !== 'k' && !p.some((x) => ['develop', 'file', 'escape', 'safe'].includes(x.id)) && !m.captured) p.push({ id: 'improve', t: `Llevar ${the(m.piece)} a una casilla mejor` });
  return [...p, { id: 'stop', t: 'Frenar una idea de mi rival' }, { id: 'none', t: 'No tenía un plan claro' }];
}

// ================================================================ estudiar un momento
// Sigue una línea del motor hasta que se calman las capturas. { sans, fens, end, mat } (mat: material ganado por `s`)
function follow(fen, line, s, max = 8) {
  const c = new Chess(fen), sans = [], fens = [fen], ms = [], b0 = bal(fen, s);
  for (const u of line.slice(0, max)) { try { const m = uciMove(c, u); sans.push(m.san); ms.push(m); fens.push(c.fen()); } catch { break; } }
  // posiciones tranquilas: ni terminan en una captura que se pueda responder ni en jaque
  const calm = (q) => !(ms[q - 1].captured && new Chess(fens[q]).attackers(ms[q - 1].to, opp(ms[q - 1].color)).length) && !/\+/.test(sans[q - 1]);
  let q = ms.length;
  while (q > 1 && !calm(q)) q--;
  const mat = bal(fens[q], s) - b0;
  for (let k = 1; k < q; k++) if (calm(k) && bal(fens[k], s) - b0 === mat && (mat || k >= 4)) { q = k; break; }
  return { sans, fens, moves: ms, quiet: q, mat };
}
function features(fen, s) {
  const c = new Chess(fen), p = pawnsOn(c, s), np = nonPawn(fen);
  let iso = 0, dbl = 0; p.forEach((x, i) => { if (!x.length) return; if (!(p[i - 1] || []).length && !(p[i + 1] || []).length) iso += x.length; dbl += x.length - 1; });
  const passed = pieces(c, s).filter((q) => q.type === 'p' && isPassed(c, q.sq, s)).length;
  const k = kingSq(c, s), shield = pieces(c, s).filter((q) => q.type === 'p' && Math.abs(fi(q.sq) - fi(k)) <= 1 && (s === 'w' ? +q.sq[1] > +k[1] : +q.sq[1] < +k[1]) && Math.abs(+q.sq[1] - +k[1]) <= 2).length;
  const near = ring(k).reduce((t, q) => t + c.attackers(q, opp(s)).filter((a) => c.get(a).type !== 'p' && c.get(a).type !== 'k').length, 0);
  const active = pieces(c, s).filter((q) => 'nbrq'.includes(q.type)).reduce((t, q) => t + allReach(c, q.sq, s), 0);
  return { iso, dbl, passed, shield, near, active, np };
}
// casillas que controla la pieza de `sq`
const SQS = [...FILES].flatMap((f) => [1, 2, 3, 4, 5, 6, 7, 8].map((r) => f + r));
const allReach = (c, sq, s) => SQS.filter((q) => c.attackers(q, s).includes(sq)).length;

// evalAt(fen) → { cpW, mate, best, pv } (evaluación desde las blancas). Junta todo lo que hace falta para explicar el momento.
export async function studyMoment(rec, data, ply, evalAt) {
  const { fens, played } = replay({ ...rec, sans: rec.sans.slice(0, ply + 1) });
  const fen = fens[ply], after = fens[ply + 1], pass = passFen(fen);
  const [evB, evA, evT] = [await evalAt(fen), await evalAt(after), pass ? await evalAt(pass) : null];
  return packMoment(rec, ply, fen, after, played[ply], evB, evA, evT);
}
export function packMoment(rec, ply, fen, after, mine, evB, evA, evT) {
  const me = mine.color, best = tryUci(fen, evB.best), reply = tryUci(after, evA.best);
  const good = follow(fen, evB.pv?.length ? evB.pv : [evB.best], me), bad = follow(after, evA.pv?.length ? evA.pv : evA.best ? [evA.best] : [], me);
  bad.mat += bal(after, me) - bal(fen, me);
  const wB = winOf(evB, me), wA = winOf(evA, me);
  const mateFor = (e, s) => e.mate != null && e.mate !== 0 && (s === 'w' ? e.mate > 0 : e.mate < 0);
  // ¿la respuesta del rival ya era una amenaza antes de tu jugada?
  let threat = null, calm = !!evT && wB - winOf(evT, me) < 8;   // calm: pasar no costaba nada, el rival no tenía nada urgente
  if (evT && evT.best && reply) {
    const t = tryUci(passFen(fen), evT.best);
    const tl = follow(passFen(fen), evT.pv?.length ? evT.pv : [evT.best], opp(me)), real = wB - winOf(evT, me) >= 8 && (tl.mat >= 1 || mateFor(evT, opp(me)) || (t && t.captured && t.from === reply.from && t.to === reply.to));
    if (t && real) threat = { san: t.san, uci: evT.best, same: t.from === reply.from && t.to === reply.to, sameTarget: !!t.captured && t.to === reply.to, captured: t.captured, to: t.to };
  }
  const myUci = mine.from + mine.to + (mine.promotion || '');
  const later = (evB.pv || []).findIndex((u, i) => i >= 2 && i % 2 === 0 && u === myUci);
  const mateAgainst = mateFor(evA, opp(me)) && !mateFor(evB, opp(me)), mateMissed = mateFor(evB, me) && !mateFor(evA, me);
  // tipo: 'refute' el rival castiga; 'missed' había algo mucho mejor; 'plan' diferencia posicional
  const mode = mateAgainst || (bad.mat <= -1 && bad.mat < good.mat) ? 'refute' : mateMissed || good.mat - bad.mat >= 1 ? 'missed' : 'plan';
  return { ply, fen, after, me, san: mine.san, uci: myUci, best: best && { san: best.san, uci: evB.best }, reply: reply && { san: reply.san, uci: evA.best, captured: reply.captured, to: reply.to, check: /[+#]/.test(reply.san) },
    good, bad, wB, wA, threat, calm, later: later > 0 && later <= 4 ? later / 2 : 0, mode, mateAgainst: mateAgainst ? Math.abs(evA.mate) : 0, mateMissed: mateMissed ? Math.abs(evB.mate) : 0,
    clk: rec.clk ? rec.clk[ply] : null, spent: rec.clk && ply >= 2 ? Math.max(0, rec.clk[ply - 2] - rec.clk[ply] + 10 * (+String(rec.tc || '').split('+')[1] || 0)) : null };
}

// Segunda pregunta: ¿viste la respuesta? (o la oportunidad)
export function sawQuestion(M, fmt = (s) => s) {
  const rush = M.clk != null && M.clk <= 300;
  const opts = M.mode === 'refute'
    ? { q: `La respuesta que más dolía era <b>${moveNo(M.ply + 1)} ${fmt(M.reply.san)}</b>. ¿La viste antes de jugar?`, show: 'reply',
      o: [['no', 'No la vi'], ['yes', 'La vi, pero creí que no importaba'], ['skip', 'No pensé en la respuesta de mi rival']] }
    : { q: `Había una jugada mejor: <b>${moveNo(M.ply)} ${fmt(M.best.san)}</b>. ¿La consideraste?`, show: 'best',
      o: [['no', 'No la vi'], ['yes', 'La vi, pero preferí la mía'], ['skip', 'No busqué otras jugadas']] };
  if (rush) opts.o.push(['rush', 'Iba apurado por el reloj']);
  return opts;
}

// ================================================================ causas
export const CAUSES = {
  amenaza: { t: 'No viste una amenaza que ya estaba', tip: 'Antes de pensar en tu plan, pregúntate qué haría tu rival si pudiera jugar dos veces seguidas.' },
  respuesta: { t: 'No revisaste la respuesta del rival', tip: 'Con la jugada ya elegida, busca sus jaques, capturas y amenazas antes de soltarla.' },
  oportunidad: { t: 'Se te pasó una oportunidad', tip: 'Cuando tu rival mueva, mira primero qué dejó sin defensa.' },
  evaluacion: { t: 'La viste, pero la evaluaste mal', tip: 'Calcula una jugada más allá de donde paraste y cuenta el material al final.' },
  plan: { t: 'El plan no era el que pedía la posición', tip: 'Busca tu peor pieza y la debilidad del rival: el plan suele salir de ahí.' },
  orden: { t: 'Buena idea, en el momento equivocado', tip: 'Si la idea te gusta, pregunta qué falta preparar antes de jugarla.' },
  sinplan: { t: 'Jugaste sin un plan claro', tip: 'Si no sabes qué hacer, mejora la pieza que menos trabaja.' },
  apuro: { t: 'Decidiste apurado', tip: 'Gasta el tiempo en las jugadas donde hay capturas o amenazas, no en la apertura.' },
};
export function causeOf(M, ans) {
  if (ans.saw === 'rush') return 'apuro';
  if (ans.saw === 'yes') return M.later ? 'orden' : 'evaluacion';
  if (M.mode === 'refute') return M.threat && (M.threat.same || M.threat.sameTarget) ? 'amenaza' : 'respuesta';
  if (M.mode === 'missed') return 'oportunidad';
  if (M.later) return 'orden';
  return ans.goal === 'none' ? 'sinplan' : 'plan';
}

const lineTxt = (ply, sans, fmt, n) => sans.slice(0, n).map((s, i) => `${(ply + i) % 2 === 0 || i === 0 ? moveNo(ply + i) + ' ' : ''}${fmt(s)}`).join(' ');

// La respuesta a la idea del jugador: { cause, idea, why, asked, wins } en frases.
export function verdict(M, ans, fmt = (s) => s) {
  const cause = causeOf(M, ans), g = goalsFor(M.fen, M.san).find((x) => x.id === ans.goal), san = (s) => `<b>${fmt(s)}</b>`;
  const bestM = M.best && tryUci(M.fen, M.best.uci), bestP = bestM ? purposes(M.fen, bestM) : [];
  const after = new Chess(M.after), r = M.reply;
  // 1. tu idea
  let idea;
  const hot = r && (r.check || r.captured);
  const same = g && bestP.find((p) => p.id === g.id && !['develop', 'space'].includes(p.id) && (g.sq == null || p.sq === g.sq || g.id === 'king'));
  if (!g) idea = '';
  else if (ans.goal === 'none') idea = 'Es normal no tener un plan en todas las jugadas. Lo que ayuda es partir por lo concreto: qué amenaza el rival y qué dejó suelto.';
  else if (ans.goal === 'stop') idea = M.threat ? (M.threat.same || M.threat.sameTarget ? `Bien pensado mirar lo que quería tu rival, pero su amenaza era ${san(M.threat.san)} y siguió en pie después de tu jugada.` : `Tu rival sí amenazaba ${san(M.threat.san)}, así que mirar su idea era correcto. El problema es que tu jugada ${M.mode === 'refute' ? `permitía ${san(r.san)}` : `dejaba pasar ${san(M.best.san)}`}.`) : M.calm ? 'En esta posición tu rival no tenía una amenaza inmediata: podías ocuparte de tu propio plan.' : `Mirar la idea del rival es un buen hábito. Aquí lo urgente era otra cosa: ${san(M.best.san)}.`;
  else {
    const goal = g.t.charAt(0).toLowerCase() + g.t.slice(1);
    if (M.later) idea = `Querías ${goal}, y la idea es buena: el motor también juega ${san(M.san)}, pero ${M.later === 1 ? 'una jugada' : `${M.later} jugadas`} después.`;
    else if (g.sq && bestM?.captured && bestM.to === g.sq && !M.san.includes('x')) idea = `Querías ${goal}, pero no hacía falta amenazar: ya se podía capturar con ${san(M.best.san)}.`;
    else if (same) idea = `Querías ${goal}, y eso era lo que pedía la posición. ${san(M.best.san)} lo hacía mejor.`;
    else if (g.id === 'threat' && r) {
      const x = new Chess(M.after); uciMove(x, r.uci);
      const still = x.get(g.sq)?.color === opp(M.me) && x.get(g.sq)?.type === g.type && x.attackers(g.sq, M.me).includes(M.uci.slice(2, 4));
      idea = still ? `La amenaza sobre ${the(g.type, g.sq)} era real, pero tu rival no tuvo que responderla: ${hot ? `tenía ${san(r.san)}, que era más urgente` : `con ${san(r.san)} seguía con lo suyo`}.`
        : `La amenaza sobre ${the(g.type, g.sq)} duró una jugada: ${san(r.san)} la resolvía y además mejoraba su posición.`;
    } else if (g.id === 'king') {
      const near = ring(kingSq(after, opp(M.me))), n = new Set(near.flatMap((q) => after.attackers(q, M.me)).filter((q) => after.get(q).type !== 'k')).size;
      idea = `Querías atacar al rey, pero ahí ${n <= 1 ? 'solo apuntaba una pieza tuya' : `apuntaban ${n} piezas tuyas`}${n <= 2 ? ': con tan pocas el ataque no alcanza' : ''}${hot ? `${n <= 2 ? ', y' : ', y'} ${san(r.san)} llegaba primero` : ''}.`;
    } else if (g.id === 'defend' && r) idea = `${cap(the(after.get(g.sq)?.type || 'p', g.sq))} quedó con una defensa más, ${M.mode === 'refute' ? `pero el problema estaba en otra parte: ${san(r.san)}` : `pero había algo mejor que defender: ${san(M.best.san)}`}.`;
    else if (g.id === 'block') idea = M.mode === 'refute' ? `Responder al ataque era necesario, pero esta forma permitía ${san(r.san)}.` : `Responder al ataque era necesario, pero había una forma mucho mejor: ${san(M.best.san)}.`;
    else if (g.id === 'escape' && r) idea = `Había que hacer algo con esa pieza, pero no cualquier casilla servía: ${M.mode !== 'refute' ? `la mejor era ${san(M.best.san)}` : r.to === g.sq ? `ahí la capturaba ${san(r.san)}` : `después venía ${san(r.san)}`}.`;
    else if (g.id === 'win') idea = M.bad.mat < 0 ? `La captura se veía bien, pero al final de la línea el material queda en tu contra.` : `La captura era posible, pero había algo que valía más.`;
    else if (g.id === 'trade') idea = `Cambiar no era malo en sí mismo. El problema es lo que dejaba pasar${M.mode === 'refute' ? `: ${san(r.san)}` : `: ${san(M.best.san)}`}.`;
    else idea = `Querías ${goal}. ${M.mode === 'plan' ? 'Es un objetivo razonable, pero había algo más importante' : 'Es un objetivo razonable, pero la posición tenía algo concreto que resolver antes'}.`;
  }
  // 2. qué pasaba
  const why = [];
  const matLine = (f) => f.sans.slice(0, Math.max(1, f.quiet));
  if (M.mateAgainst) why.push(`Permitía mate en ${M.mateAgainst}, empezando con ${san(r.san)}.`);
  else if (M.mode === 'refute') {
    if (cause === 'amenaza' || (M.threat && (M.threat.same || M.threat.sameTarget))) why.push(`${san(M.threat.san)} ya estaba amenazado antes de tu jugada: ${M.threat.captured ? `apuntaba ${a_(the(M.threat.captured, M.threat.to))}` : 'era la jugada que tu rival quería hacer'}.`);
    else why.push(`Tu jugada permitió ${san(r.san)}. ${replyFact(M)}`.trim());
    why.push(`Si sigue ${lineTxt(M.ply + 1, matLine(M.bad), fmt, 8)}, pierdes ${exchange(M.fen, M.bad.fens[M.bad.quiet], M.me).text}.`);
  } else if (M.mateMissed) why.push(`Tenías mate en ${M.mateMissed} con ${san(M.best.san)}.`);
  else if (M.mode === 'missed') why.push(`Con ${san(M.best.san)} ${M.good.mat > 0 ? `ganabas ${exchange(M.fen, M.good.fens[M.good.quiet], M.me).text}` : `mantenías el material: con la tuya pierdes ${exchange(M.fen, M.bad.fens[M.bad.quiet], M.me).text}`}${M.good.quiet > 1 ? `: ${lineTxt(M.ply, matLine(M.good), fmt, 8)}` : ''}.`);
  else {
    const d = compare(M);
    why.push(d.length ? `No se pierde material, pero la posición cambia: ${list(d)}.` : `No se pierde material de inmediato, pero tu probabilidad de ganar baja de ${Math.round(M.wB)}% a ${Math.round(M.wA)}%${r ? ` después de ${san(r.san)}` : ''}.`);
  }
  // 3. qué pedía la posición
  let asked = '';
  if (bestM) {
    const own = M.good.sans.filter((_, i) => i % 2 === 0).slice(1, 3);
    let what = describeMove(M.fen, M.best.san, M.ply);
    if (/^(Mueve|Avanza)/.test(what) && bestP.length) what = `Sirve para ${lower(list(bestP.slice(0, 2).map((p) => lower(p.t))))}.`;
    asked = `${san(M.best.san)}: ${lower(what)}`;
    const mt = mateThreat(M.good.fens[1]);
    if (mt) asked += ` Amenaza mate con ${san(mt)}.`;
    if (M.mode === 'refute' && M.threat && (M.threat.same || M.threat.sameTarget)) asked += ' Así respondías a la amenaza antes de seguir con tu plan.';
    if (own.length && M.mode !== 'missed') asked += ` La idea sigue con ${list(own.map(san))}.`;
  }
  return { cause, idea, why: why.join(' '), asked };
}
// ¿el bando que acaba de mover amenaza mate en una?
function mateThreat(fen) { const p = passFen(fen); if (!p) return null; const c = new Chess(p); return c.moves().find((x) => x.includes('#')) || null; }
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
// qué hace la respuesta del rival, dicho desde el jugador
function replyFact(M) {
  const c = new Chess(M.after), m = uciMove(c, M.reply.uci), s = M.me;
  const hits = pieces(c, s).filter((p) => p.type !== 'k' && p.type !== 'p' && c.attackers(p.sq, opp(s)).includes(m.to) && (VAL[p.type] > VAL[m.piece] || !c.attackers(p.sq, s).length));
  if (m.captured && !c.attackers(m.to, s).length) return `Captura ${the(m.captured, m.to)}, que no tenía defensa.`;
  if (c.inCheck() && hits.length) return `Da jaque y ataca ${the(hits[0].type, hits[0].sq)} al mismo tiempo.`;
  if (hits.length >= 2) return `Ataca ${the(hits[0].type, hits[0].sq)} y ${the(hits[1].type, hits[1].sq)} a la vez.`;
  if (m.captured) return `Captura ${the(m.captured, m.to)} y el cambio le conviene.`;
  if (hits.length) return `Ataca ${the(hits[0].type, hits[0].sq)}.`;
  return '';
}
// diferencias de posición al final de las dos líneas
function compare(M) {
  const g = features(M.good.fens.at(-1), M.me), b = features(M.bad.fens.at(-1), M.me), out = [];
  const go = features(M.good.fens.at(-1), opp(M.me)), bo = features(M.bad.fens.at(-1), opp(M.me));
  if (b.near - g.near >= 3) out.push('tu rival junta más piezas cerca de tu rey');
  if (g.shield - b.shield >= 1 && b.np > 30) out.push('tu rey queda con menos peones que lo cubran');
  if (go.near + 3 <= bo.near) { /* el ataque propio crece: no es una desventaja */ } else if (go.near - bo.near >= 3) out.push('se te enfría el ataque a su rey');
  if (b.iso + b.dbl - g.iso - g.dbl >= 1) out.push('te quedan peones más débiles');
  if (bo.passed - go.passed >= 1) out.push('tu rival consigue un peón pasado');
  if (g.passed - b.passed >= 1) out.push('pierdes la opción de un peón pasado');
  if ((g.active - go.active) - (b.active - bo.active) >= 8) out.push('sus piezas quedan más activas que las tuyas');
  return out.slice(0, 2);
}

// ================================================================ lo que se repite
// notes: [{ cause, goal, date, … }]. Devuelve [{ id, t, tip, n, items }] de la más frecuente a la menos.
export function causesSummary(notes) {
  const by = new Map();
  for (const x of notes) if (CAUSES[x.cause]) (by.get(x.cause) || by.set(x.cause, []).get(x.cause)).push(x);
  return [...by].map(([id, items]) => ({ id, ...CAUSES[id], n: items.length, items })).sort((a, b) => b.n - a.n);
}
