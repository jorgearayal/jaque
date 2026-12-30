// Enseñanza en palabras, sin IA generativa: todo sale de las reglas del ajedrez y de la evaluación de Stockfish.
// - describeMove: qué hace una jugada ("Desarrolla el caballo y protege el peón de e4").
// - dangers / openingGoals / evalWords: lo que muestra el entrenador al pedirle ayuda.
// - explainOne: por qué una jugada fue un error (reutiliza la revisión de partidas).
// - buildChapters: divide una partida analizada en capítulos con nombre ("Sacrificio en d4 para sacar al rey").
import { Chess } from '../vendor/chess.js';
import { winPct } from './analysis.js';
import { buildReview } from './review.js';

const NAME = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const ART = { p: 'el', n: 'el', b: 'el', r: 'la', q: 'la', k: 'el' };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = 'abcdefgh';
const SQUARES = [...FILES].flatMap((f) => [1, 2, 3, 4, 5, 6, 7, 8].map((r) => f + r));
const CENTER = new Set(['d4', 'e4', 'd5', 'e5']);
const WIDE = new Set(['c3', 'd3', 'e3', 'f3', 'c4', 'f4', 'c5', 'f5', 'c6', 'd6', 'e6', 'f6']);

const clamp = (cp) => Math.max(-1500, Math.min(1500, cp));
const opp = (s) => (s === 'w' ? 'b' : 'w');
const the = (p, sq) => `${ART[p]} ${NAME[p]}${sq ? ` de ${sq}` : ''}`;
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function toMove(c, mv) {
  if (typeof mv === 'string') return /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(mv) ? c.move({ from: mv.slice(0, 2), to: mv.slice(2, 4), promotion: mv[4] }) : c.move(mv);
  return c.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
}
// piezas de `side` en una posición: [{ sq, type }]
function pieces(c, side) {
  const out = [];
  for (const row of c.board()) for (const x of row) if (x && x.color === side) out.push({ sq: x.square, type: x.type });
  return out;
}
// ¿la pieza en `sq` de `side` está en peligro? (atacada y sin defensa, o atacada por algo de menor valor)
function inDanger(c, sq, type, side) {
  const att = c.attackers(sq, opp(side));
  if (!att.length) return null;
  const def = c.attackers(sq, side).length;
  const cheapest = Math.min(...att.map((a) => VAL[c.get(a).type] || 0.5));
  if (!def) return { by: att, why: 'sin defensa' };
  if (cheapest < VAL[type]) return { by: att, why: 'atacada por una pieza de menos valor' };
  return null;
}
export function material(fen) {
  const m = { w: 0, b: 0 };
  for (const ch of fen.split(' ')[0]) { const k = ch.toLowerCase(); if (VAL[k]) m[ch === k ? 'b' : 'w'] += VAL[k]; }
  return m;
}

// ---------------------------------------------------------------- qué hace una jugada
// fen: posición antes de la jugada; mv: SAN, UCI o { from, to, promotion }. Devuelve una o dos frases.
export function describeMove(fen, mv, ply = null) {
  const b = new Chess(fen);
  let m;
  try { m = toMove(new Chess(fen), mv); } catch { return ''; }
  const x = new Chess(fen); x.move(m.san);
  const side = m.color, them = opp(side);
  if (x.isCheckmate()) return 'Jaque mate.';
  const parts = [];
  // acción principal
  if (m.flags.includes('k') || m.flags.includes('q')) parts.push('Enroca: el rey queda a salvo y la torre entra en juego');
  else if (m.promotion) parts.push(`Corona el peón en ${m.to} y lo convierte en ${NAME[m.promotion] === 'dama' ? 'dama' : NAME[m.promotion]}`);
  else if (m.captured) parts.push(`Captura ${the(m.captured, m.to)}`);
  else {
    const home = side === 'w' ? '1' : '8';
    const early = ply == null ? +fen.split(' ')[5] <= 12 : ply < 24;
    if ('nb'.includes(m.piece) && m.from[1] === home && early) parts.push(`Desarrolla ${the(m.piece)}`);
  }
  const extra = [];
  if (x.inCheck()) extra.push('da jaque');
  // ataques nuevos de la pieza que se movió (a piezas sin defensa o de más valor)
  const hits = [];
  for (const p of pieces(x, them)) {
    if (p.type === 'k') continue;
    if (!x.attackers(p.sq, side).includes(m.to)) continue;
    if (b.attackers(p.sq, side).includes(m.from) && m.piece !== 'p') continue; // ya lo atacaba
    const mover = m.promotion || m.piece;
    if (VAL[p.type] > VAL[mover] || !x.attackers(p.sq, them).length) hits.push(p);
  }
  hits.sort((a, c) => VAL[c.type] - VAL[a.type]);
  // clavada: alfil, torre o dama apuntan a una pieza que tiene detrás a su rey o su dama
  const pin = 'brq'.includes(m.piece) ? pinFrom(x, m.to, m.piece, side) : null;
  if (pin && pin.type !== 'p' && !hits.some((h) => h.sq === pin.sq)) extra.push(`clava ${the(pin.type, pin.sq)} contra ${the(pin.behind)}`);
  if (hits.length >= 2) extra.push(`ataca ${the(hits[0].type, hits[0].sq)} y ${the(hits[1].type, hits[1].sq)} a la vez`);
  else if (hits.length) extra.push(`ataca ${the(hits[0].type, hits[0].sq)}`);
  // piezas propias que estaban en peligro y ahora quedan protegidas por la que se movió
  const saved = [];
  for (const p of pieces(b, side)) {
    if (p.sq === m.from || p.type === 'k' || p.type === 'q') continue;
    if (!inDanger(b, p.sq, p.type, side)) continue;
    if (x.attackers(p.sq, side).includes(m.to)) saved.push(p);
  }
  if (saved.length) extra.push(`protege ${the(saved[0].type, saved[0].sq)}`);
  // casillas que pasa a controlar (centro primero)
  if (!extra.length && !m.flags.includes('k') && !m.flags.includes('q')) {
    const ctrl = SQUARES.filter((s) => x.attackers(s, side).includes(m.to) && !(b.attackers(s, side).includes(m.from) && m.piece !== 'p'));
    const cen = ctrl.filter((s) => CENTER.has(s)), wide = ctrl.filter((s) => WIDE.has(s));
    const shown = [...cen, ...wide].slice(0, 3);
    if (shown.length && (cen.length || m.piece === 'p' || parts.length)) extra.push(`controla ${list(shown)}`);
    else if (m.piece === 'p' && !m.captured) {
      const adv = side === 'w' ? +m.to[1] >= 5 : +m.to[1] <= 4;
      if (adv) extra.push('gana espacio');
    }
  }
  // instala una pieza en campo rival, protegida por un peón
  if (!m.captured && 'nbq'.includes(m.piece) && (side === 'w' ? +m.to[1] >= 5 : +m.to[1] <= 4)) {
    const pawnDef = x.attackers(m.to, side).some((s) => x.get(s).type === 'p');
    if (pawnDef) extra.unshift(`se instala en ${m.to}, protegid${ART[m.piece] === 'la' ? 'a' : 'o'} por un peón`);
  }
  if (!parts.length && !extra.length) {
    if (m.piece === 'p') return `Avanza el peón a ${m.to}.`;
    return `Mueve ${the(m.piece)} a ${m.to}.`;
  }
  if (!parts.length) return cap(list(extra.slice(0, 2))) + '.';
  return cap(list([parts[0], ...extra.slice(0, 2)])) + '.';
}

function pinFrom(c, from, type, side) {
  const dirs = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] };
  const ds = type === 'q' ? [...dirs.b, ...dirs.r] : dirs[type];
  for (const [df, dr] of ds) {
    let f = FILES.indexOf(from[0]) + df, r = +from[1] + dr, first = null;
    while (f >= 0 && f < 8 && r >= 1 && r <= 8) {
      const sq = FILES[f] + r, p = c.get(sq);
      if (p) {
        if (p.color === side) break;
        if (!first) { if (p.type === 'k') break; first = { sq, type: p.type }; }
        else { if ((p.type === 'k' || (p.type === 'q' && type !== 'q')) && VAL[first.type] < VAL[p.type === 'k' ? 'q' : p.type] + 1) return { ...first, behind: p.type }; break; }
      }
      f += df; r += dr;
    }
  }
  return null;
}

// ---------------------------------------------------------------- qué está en peligro
// Piezas de ambos bandos atacadas sin defensa (o por algo de menos valor). { mine: [...], theirs: [...] } desde `me`.
export function dangers(fen, me) {
  const c = new Chess(fen);
  const out = { mine: [], theirs: [] };
  for (const side of ['w', 'b']) for (const p of pieces(c, side)) {
    if (p.type === 'k') continue;
    const d = inDanger(c, p.sq, p.type, side);
    if (!d) continue;
    if (p.type === 'p' && d.why !== 'sin defensa') continue;
    (side === me ? out.mine : out.theirs).push({ ...p, ...d });
  }
  const by = (a, b) => VAL[b.type] - VAL[a.type];
  out.mine.sort(by); out.theirs.sort(by);
  return out;
}
// la posición con el turno cambiado (para ver qué amenaza el rival); null si no es posible
export function passFen(fen) {
  try { if (new Chess(fen).inCheck()) return null; } catch { return null; }   // en jaque no se puede pasar: quedaría un rey capturable
  const f = fen.split(' ');
  f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
  const s = f.join(' ');
  try { const c = new Chess(s); if (c.inCheck()) return null; return s; } catch { return null; }
}
export function dangerText(fen, me) {
  const d = dangers(fen, me);
  const line = (p) => `${the(p.type, p.sq)} (${p.why})`;
  const out = [];
  if (d.mine.length) out.push(`En peligro: ${list(d.mine.slice(0, 3).map(line))}.`);
  if (d.theirs.length) out.push(`Del rival están expuestas: ${list(d.theirs.slice(0, 3).map(line))}.`);
  return { text: out.join(' '), squares: { mine: d.mine.map((p) => p.sq), theirs: d.theirs.map((p) => p.sq) } };
}

// ---------------------------------------------------------------- objetivos de la apertura
export function openingGoals(fen, side) {
  const c = new Chess(fen);
  const at = (sq) => c.get(sq);
  const mine = (sq, t) => { const p = at(sq); return p && p.color === side && (!t || p.type === t); };
  const r = side === 'w' ? '4' : '5', r2 = side === 'w' ? '5' : '4';
  const center = ['c', 'd', 'e', 'f'].some((f) => mine(f + r, 'p')) || ['d', 'e'].some((f) => mine(f + r2, 'p'));
  const home = side === 'w' ? ['b1', 'g1', 'c1', 'f1'] : ['b8', 'g8', 'c8', 'f8'];
  const undeveloped = home.filter((sq, i) => mine(sq, i < 2 ? 'n' : 'b')).length;
  const kHome = side === 'w' ? 'e1' : 'e8';
  const castled = !mine(kHome, 'k') && (mine(side === 'w' ? 'g1' : 'g8', 'k') || mine(side === 'w' ? 'c1' : 'c8', 'k') || mine(side === 'w' ? 'b1' : 'b8', 'k') || mine(side === 'w' ? 'h1' : 'h8', 'k'));
  return [
    { id: 'center', t: 'Toma espacio en el centro', why: 'Los peones en el centro les quitan casillas a las piezas rivales.', done: center, left: center ? 0 : 1 },
    { id: 'develop', t: 'Saca las piezas', why: 'Caballos y alfiles fuera de la primera fila, apuntando al centro.', done: !undeveloped, left: undeveloped },
    { id: 'king', t: 'Pon el rey a salvo', why: 'Enrocar saca al rey del centro y conecta las torres.', done: castled, left: castled ? 0 : 1 },
  ];
}

// ---------------------------------------------------------------- quién va mejor
export function evalWords(cpW, mate, me) {
  const say = (side, mineV, rivalV, thirdV) => (me ? (side === me ? cap(mineV) : `Tu rival ${rivalV}`) : `${side === 'w' ? 'Las blancas' : 'Las negras'} ${thirdV}`);
  if (mate != null && mate !== 0) {
    const side = mate > 0 ? 'w' : 'b', k = Math.abs(mate);
    return say(side, `tienes mate en ${k}`, `tiene mate en ${k}`, `tienen mate en ${k}`) + '.';
  }
  const p = winPct(clamp(cpW)), side = p >= 50 ? 'w' : 'b', q = Math.max(p, 100 - p);
  const num = `(${cpW > 0 ? '+' : ''}${(cpW / 100).toFixed(1)})`;
  if (q < 56) return `La posición está pareja ${num}.`;
  const lvl = q >= 90 ? 'ganando' : q >= 70 ? 'claramente mejor' : 'un poco mejor';
  return `${say(side, `estás ${lvl}`, `está ${lvl}`, `están ${lvl}`)} ${num}.`;
}

// pérdida de una jugada en % de probabilidad de ganar, desde el lado que mueve
export function moveLoss(evB, evA, side) {
  const b = winPct(clamp(evB.cpW)), a = winPct(clamp(evA.cpW));
  return Math.max(0, side === 'w' ? b - a : a - b);
}

// ---------------------------------------------------------------- por qué una jugada fue un error
// evB/evA: { cpW, mate, best } antes y después (mate > 0 = mate de las blancas).
export function explainOne(fenBefore, san, evB, evA, me = null, fmt = (s) => s) {
  try {
    const r = buildReview({ sans: [san], startFen: fenBefore, myColor: me, spectator: !me }, { evals: [evB, evA], moves: [{ cls: 'mistake' }] }, fmt);
    return (r && r.byPly[1]) || '';
  } catch { return ''; }
}

// ---------------------------------------------------------------- capítulos de una partida
// rec: { sans, startFen, opening }; data: análisis compacto { evals:[{cpW, mate, best}], moves:[{cls, isBest}] }.
// Devuelve [{ ply, title, side }]: ply es el índice de la jugada clave (0 = primera jugada).
export function buildChapters(rec, data) {
  const sans = rec.sans || [];
  const c = new Chess(rec.startFen || undefined);
  const fens = [c.fen()], played = [];
  for (const s of sans) { played.push(c.move(s)); fens.push(c.fen()); }
  const n = sans.length;
  const ev = data && data.evals && data.evals.length >= n + 1 ? data.evals : null;
  const wp = ev ? ev.map((e) => winPct(clamp(e.cpW))) : null;
  const loss = (i) => (wp ? Math.max(0, played[i].color === 'w' ? wp[i] - wp[i + 1] : wp[i + 1] - wp[i]) : 0);
  const cls = (i) => data && data.moves && data.moves[i] && data.moves[i].cls;
  const matAt = fens.map(material);
  const bal = (i, side) => matAt[i][side] - matAt[i][opp(side)];
  // probabilidad de ganar del bando que juega la jugada i, en la posición k
  const sw = (k, s) => (wp ? (s === 'w' ? wp[k] : 100 - wp[k]) : 50);
  const cands = [];
  const add = (ply, title, score, side) => cands.push({ ply, title, score, side });
  const sacs = [];

  for (let i = 0; i < n; i++) {
    const m = played[i], side = m.color;
    // sacrificio: entrega material (que el rival recoge en las dos jugadas siguientes) sin empeorar la posición
    if (i + 2 <= n && (m.captured ? VAL[m.captured] : 0) < VAL[m.piece] && m.piece !== 'p' && m.piece !== 'k') {
      const later = Math.min(n, i + 3);
      const given = bal(i, side) - bal(later, side);
      const recaught = played[i + 1] && played[i + 1].to === m.to && played[i + 1].captured;
      const wasAttacked = new Chess(fens[i]).attackers(m.from, opp(side)).length > 0;
      const inCheck = new Chess(fens[i]).inCheck();
      if (given >= 2 && recaught && !wasAttacked && !inCheck && loss(i) < 8 && sw(i, side) > 30 && sw(i + 1, side) > 35) {
        let kMoves = 0;
        for (let j = i + 1; j < Math.min(n, i + 9); j += 2) if (played[j].piece === 'k') kMoves++;
        const kingOut = played[i + 1].piece === 'k' || kMoves >= 2;
        add(i, `Sacrificio en ${m.to}${kingOut ? ' para sacar al rey' : ''}`, 4, side);
        sacs.push(i);
        continue;
      }
    }
    // castiga un error del rival
    const prev = i ? cls(i - 1) : null;
    if (prev === 'blunder' || prev === 'mistake') {
      if (loss(i) < 6) { add(i, `Castiga ${sans[i - 1]}`, prev === 'blunder' ? 3.5 : 2.5, side); continue; }
    }
    // error grave que nadie castigó: el momento en que cambia la partida
    if (cls(i) === 'blunder' && !(i + 1 < n && loss(i + 1) < 6)) add(i, `${rec.famous ? 'El giro' : 'El error'}: ${sans[i]}`, 2.2, side);
    // corona
    if (m.promotion) { add(i, `Corona en ${m.to}`, 3, side); continue; }
    // gana material de forma limpia
    if (m.captured && VAL[m.captured] >= 3 && i + 2 <= n) {
      const gain = bal(Math.min(n, i + 2), side) - bal(Math.max(0, i - 1), side);
      const answersSac = sacs.some((k) => i - k <= 6 && played[k].color !== side);
      if (gain >= 2 && sw(i + 1, side) >= 45 && !answersSac) add(i, `Gana ${the(m.captured, m.to)}`, 2.4, side);
    }
    // ataque al rey: tres jaques del mismo bando en pocas jugadas
    if (m.san.includes('+') || m.san.includes('#')) {
      let checks = 0;
      for (let j = i; j < Math.min(n, i + 8); j += 2) if (/[+#]/.test(sans[j])) checks++;
      const prevCheck = i >= 2 && /[+#]/.test(sans[i - 2]);
      if (checks >= 3 && !prevCheck) {
        // dónde termina el rey rival
        const endF = fens[Math.min(n, i + 8)];
        const k = new Chess(endF).board().flat().find((x) => x && x.type === 'k' && x.color === opp(side));
        add(i, `Ataque al rey${k ? ` en ${k.square}` : ''}`, 3, side);
      }
    }
    // instala una pieza en campo rival y se queda ahí
    if (!m.captured && 'nbqr'.includes(m.piece) && (side === 'w' ? +m.to[1] >= 5 : +m.to[1] <= 4) && i >= 6) {
      let stay = 0;
      for (let j = i + 1; j < n && played[j].from !== m.to && played[j].to !== m.to; j++) stay++;
      if (stay >= 8) add(i, `Instala ${the(m.piece)} en ${m.to}`, 1.5 + Math.min(1, stay / 20), side);
    }
  }
  // mate final
  if (n && sans[n - 1].includes('#')) add(n - 1, `Jaque mate en ${played[n - 1].to}`, 3.2, played[n - 1].color);
  // paso al final
  for (let i = 10; i < n; i++) {
    const nonPawn = (fen) => { let s = 0; for (const ch of fen.split(' ')[0]) { const k = ch.toLowerCase(); if ('nbrq'.includes(k)) s += VAL[k]; } return s; };
    if (nonPawn(fens[i]) <= 26) { add(i, 'Llega el final', 1, played[i].color); break; }
  }

  // elegir: los más importantes, separados por al menos 4 jugadas sueltas, máximo 6 además de la apertura
  const opening = rec.opening ? String(rec.opening).split(':')[0].trim() : 'La apertura';
  const chosen = [];
  for (const x of [...cands].sort((a, b) => b.score - a.score || a.ply - b.ply)) {
    if (x.ply < 4) continue;
    if (chosen.some((y) => Math.abs(y.ply - x.ply) < 4)) continue;
    chosen.push(x);
    if (chosen.length >= 6) break;
  }
  chosen.sort((a, b) => a.ply - b.ply);
  return [{ ply: 0, title: opening, side: 'w', opening: true }, ...chosen.map(({ ply, title, side }) => ({ ply, title, side }))];
}
