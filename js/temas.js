// Las ideas que hubo en una partida, por tema: cadenas de peones, ataques, actividad de las piezas, cambios, sacrificios
// y otras (peón pasado, casillas fuertes). Solo lógica y sin IA generativa: sale de la posición y de la evaluación guardada.
// reviewIdeas(rec, data) → [{ id, title, items: [{ side, text, ply, to, sq, line, res }] }]
//   side: quién tuvo la idea; ply y to: tramo de la partida (posiciones); sq: casillas para marcar en el tablero;
//   res: 'ok' funcionó, 'mal' no funcionó, null sin efecto claro (siempre desde quien tuvo la idea).
import { Chess } from '../vendor/chess.js';
import { winPct } from './analysis.js';
import { material } from './teach.js';

const NAME = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const PLUR = { p: 'peones', n: 'caballos', b: 'alfiles', r: 'torres', q: 'damas' };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NORM = { n: 6, b: 8, r: 9, q: 16 };      // casillas que controla una pieza bien ubicada, para comparar piezas distintas
const FILES = 'abcdefgh', SQS = [...FILES].flatMap((f) => [1, 2, 3, 4, 5, 6, 7, 8].map((r) => f + r));
const opp = (s) => (s === 'w' ? 'b' : 'w');
const fi = (q) => FILES.indexOf(q[0]);
const rel = (q, s) => (s === 'w' ? +q[1] : 9 - +q[1]);
const at = (f, r) => (f >= 0 && f < 8 && r >= 1 && r <= 8 ? FILES[f] + r : null);
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);
const la = (t) => ('rq'.includes(t) ? 'la' : 'el');
const un = (t) => ('rq'.includes(t) ? 'una' : 'un');
const no = (i) => Math.floor(i / 2) + 1;       // número de jugada de la jugada suelta i
const ring = (k) => { const out = []; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const q = at(fi(k) + a, +k[1] + b); if (q) out.push(q); } return out; };

// Todo lo que se mira de cada posición, calculado una sola vez.
function read(rec, data) {
  const c = new Chess(), pos = [], played = [];
  const snap = () => {
    const P = {}, king = {}, reach = {}, hit = {};
    for (const row of c.board()) for (const x of row) if (x) { P[x.square] = x; if (x.type === 'k') king[x.color] = x.square; }
    for (const q of SQS) for (const s of ['w', 'b']) { const a = c.attackers(q, s); if (a.length) { (hit[q] ||= {})[s] = a; for (const o of a) reach[o] = (reach[o] || 0) + (P[q]?.color === s ? 0 : 1); } }
    const m = material(c.fen());
    pos.push({ P, king, reach, hit, bal: m.w - m.b, check: c.isCheck() });
  };
  snap();
  for (const s of rec.sans) { played.push(c.move(s)); snap(); }
  // identidad de cada pieza: se sigue desde su casilla de partida
  const track = {}, here = {};
  for (const [q, x] of Object.entries(pos[0].P)) here[q] = track[q] = { ...x, home: q, at: [q], end: null };
  played.forEach((m, i) => {
    if (m.captured) { const q = m.flags.includes('e') ? m.to[0] + m.from[1] : m.to; if (here[q]) { here[q].end = i; delete here[q]; } }
    here[m.to] = here[m.from]; delete here[m.from];
    if (m.promotion && here[m.to]) { here[m.to].end = i; here[m.to] = { type: m.promotion, color: m.color, home: null, at: [], end: null }; }
    if (/^O-O/.test(m.san)) { const r = m.from[1], [a, b] = m.san.startsWith('O-O-O') ? ['a', 'd'] : ['h', 'f']; here[b + r] = here[a + r]; delete here[a + r]; }
    for (const [q, t] of Object.entries(here)) if (t) t.at[i + 1] = q;
  });
  const wp = data.evals.map((e) => winPct(Math.max(-1500, Math.min(1500, e.cpW))));
  return { pos, played, n: played.length, track: Object.values(track), win: (i, s) => (s === 'w' ? wp[i] : 100 - wp[i]), bal: (i, s) => (s === 'w' ? pos[i].bal : -pos[i].bal) };
}

export function reviewIdeas(rec, data, fmt = (x) => x) {
  if (!rec.sans?.length || !data?.evals || data.evals.length < rec.sans.length + 1 || rec.startFen) return [];
  const R = read(rec, data), me = rec.myColor;
  const X = { R, me, rec, data, fmt, tu: (s) => s === me, v: (s, a, b) => (s === me ? a : b), mv: (i) => `<b class="mv" data-ply="${i + 1}">${no(i)}${i % 2 ? '...' : '.'} ${fmt(rec.sans[i])}</b>` };
  X.swing = (a, b, s) => { const x = Math.round(R.win(a, s)), y = Math.round(R.win(b, s)); return { d: y - x, t: Math.abs(y - x) < 5 ? '' : `En ese tramo ${s === me ? 'tu' : 'su'} probabilidad de ganar ${y > x ? 'subió' : 'bajó'} de ${x}% a ${y}%.` }; };
  X.res = (d) => (d >= 8 ? 'ok' : d <= -8 ? 'mal' : null);
  return [
    { id: 'cadena', title: 'Cadenas de peones', none: 'cadenas de peones estables', items: chains(X) },
    { id: 'ataque', title: 'Ataques', none: 'ataques al rey', items: attacks(X) },
    { id: 'actividad', title: 'Actividad de las piezas', none: 'diferencias claras de actividad', items: activity(X) },
    { id: 'cambio', title: 'Cambios', none: 'cambios de piezas', items: trades(X) },
    { id: 'sacrificio', title: 'Sacrificios', none: 'sacrificios', items: sacs(X) },
    { id: 'ruptura', title: 'Rupturas de peones', items: breaks(X) },
    { id: 'columna', title: 'Columnas abiertas y séptima fila', items: filesIdeas(X) },
    { id: 'casilla', title: 'Casillas fuertes', items: outposts(X) },
    { id: 'pasado', title: 'Peones pasados y bloqueo', items: passers(X) },
    { id: 'debil', title: 'Peones débiles', items: weak(X) },
    { id: 'desarrollo', title: 'Desarrollo', items: development(X) },
    { id: 'iniciativa', title: 'Iniciativa', items: initiative(X) },
    { id: 'tactica', title: 'Temas tácticos', items: tactics(X) },
    { id: 'reyfinal', title: 'El rey en el final', items: kingEnd(X) },
    { id: 'pudiste', title: 'Ideas que pudiste usar', items: missed(X) },
  ];
}

// ---------------------------------------------------------------- cadenas de peones
// Tres o más peones que se defienden en diagonal, con la punta trabada por un peón rival, que duran al menos 5 jugadas.
function chainsAt(p, s) {
  const d = s === 'w' ? 1 : -1, is = (q) => q && p.P[q]?.type === 'p' && p.P[q].color === s, out = [];
  for (const q of Object.keys(p.P)) if (is(q)) for (const side of [1, -1]) {
    if (is(at(fi(q) - side, +q[1] - d))) continue;      // no es la base
    const ch = [q]; let x = q;
    while (is((x = at(fi(x) + side, +x[1] + d)))) ch.push(x);
    const h = ch.at(-1), f = p.P[at(fi(h), +h[1] + d)];
    if (ch.length >= 3 && rel(h, s) >= 4 && f?.type === 'p' && f.color !== s) out.push(ch);
  }
  return out;
}
function chains({ R, v, mv }) {
  const out = [];
  for (const s of ['w', 'b']) {
    const runs = new Map(), all = [];
    for (let i = 0; i <= R.n; i++) {
      const now = new Set(chainsAt(R.pos[i], s).map((c) => c.join(' ')));
      for (const [k, a] of runs) if (!now.has(k)) { all.push({ k, a, b: i }); runs.delete(k); }
      for (const k of now) if (!runs.has(k)) runs.set(k, i);
    }
    for (const [k, a] of runs) all.push({ k, a, b: R.n, open: true });
    const x = all.filter((r) => r.b - r.a >= 10).sort((p, q) => (q.b - q.a) * q.k.length - (p.b - p.a) * p.k.length)[0];
    if (!x) continue;
    const ch = x.k.split(' '), base = ch[0], head = ch.at(-1), east = fi(head) > fi(base), wing = east ? 'flanco de rey' : 'flanco de dama', on = east ? 'efgh' : 'abcd';
    const t = [`${v(s, 'Tuviste', 'Tu rival tuvo')} la cadena ${ch.join('-')}, trabada por el peón de ${at(fi(head), +head[1] + (s === 'w' ? 1 : -1))}${x.open ? `, desde la jugada ${no(Math.max(0, x.a - 1))} hasta el final` : `, de la jugada ${no(Math.max(0, x.a - 1))} a la ${no(x.b - 1)}`}. Una cadena así da espacio en el ${wing}, y su punto débil es la base, ${base}.`];
    // ¿se jugó donde apuntaba? cuenta jugadas de piezas y peones hacia ese lado, en campo rival
    let used = 0, tot = 0, hitBase = null, hitHead = null;
    for (let i = x.a; i < x.b; i++) {
      const m = R.played[i];
      if (m.color === s) { tot++; if (on.includes(m.to[0]) && rel(m.to, s) >= 4) used++; }
      else if (m.piece === 'p' && !ch.includes(m.to)) {
        const on = (q) => R.pos[i + 1].hit[q]?.[opp(s)]?.includes(m.to);
        if (hitBase == null && ch.slice(0, -1).some(on)) hitBase = i; else if (hitHead == null && on(head)) hitHead = i;
      }
    }
    if (tot >= 4) t.push(used >= Math.max(2, tot * 0.35) ? `${v(s, 'Jugaste', 'Jugó')} hacia ese lado, que es lo que pide la cadena.` : `${v(s, 'Casi no jugaste', 'Casi no jugó')} hacia ese lado, que era donde la cadena daba espacio.`);
    if (hitBase != null) t.push(`${v(s, 'Tu rival la atacó', 'La atacaste')} por detrás de la punta con ${mv(hitBase)}, que es el plan clásico contra una cadena.`);
    else if (hitHead != null) t.push(`${v(s, 'Tu rival la golpeó', 'La golpeaste')} por la punta con ${mv(hitHead)}.`);
    else if (tot >= 6) t.push(`${v(s, 'Tu rival nunca la atacó', 'Nunca la atacaste')} con peones: la forma de romperla es golpear la base o los peones que la sostienen.`);
    if (!x.open) { const i = x.b - 1; t.push(`Se deshizo con ${mv(i)}.`); }
    out.push({ side: s, text: t.join(' '), ply: x.a, to: x.b, sq: ch, res: null });
  }
  return out;
}

// ---------------------------------------------------------------- ataques al rey
function attacks({ R, v, swing }) {
  const out = [];
  for (const s of ['w', 'b']) {
    const o = opp(s), eps = [];
    const heavy = (i) => Object.values(R.pos[i].P).reduce((t, x) => t + (x.color === s ? VAL[x.type] - (x.type === 'p' ? 1 : 0) : 0), 0) >= 13;
    const force = (i) => { const p = R.pos[i], z = ring(p.king[o]), a = new Set(), d = new Set(); for (const q of z) { for (const x of p.hit[q]?.[s] || []) if (!'pk'.includes(p.P[x].type)) a.add(x); for (const x of p.hit[q]?.[o] || []) if (!'pk'.includes(p.P[x].type)) d.add(x); } return { a: [...a], d: d.size }; };
    let cur = null;
    for (let i = 0; i < R.n; i++) {
      if (R.played[i].color !== s || i < 10 || !heavy(i)) continue;
      const f = force(i + 1), chk = R.pos[i + 1].check;
      if (f.a.length >= 2 || chk) {
        if (!cur) cur = { a: i, b: i, peak: f, at: i + 1, checks: 0 };
        cur.b = i; if (chk) cur.checks++;
        if (f.a.length > cur.peak.a.length) { cur.peak = f; cur.at = i + 1; }
      } else if (cur && i - cur.b >= 4) { eps.push(cur); cur = null; }
    }
    if (cur) eps.push(cur);
    for (const e of eps.filter((x) => x.b - x.a >= 4 && (x.peak.a.length >= 3 || (x.checks >= 3 && x.peak.a.length === 2))).sort((p, q) => q.peak.a.length + q.checks - p.peak.a.length - p.checks).slice(0, 2)) {
      const end = Math.min(R.n, e.b + 2), mate = e.b >= R.n - 2 && /#/.test(R.played[R.n - 1].san) && R.played[R.n - 1].color === s;
      const P = R.pos[e.at].P, k = R.pos[e.at].king[o], names = e.peak.a.map((q) => `${la(P[q].type)} ${NAME[P[q].type]} de ${q}`), gain = R.bal(end, s) - R.bal(e.a, s), w = swing(e.a, end, s);
      const t = [`Entre las jugadas ${no(e.a)} y ${no(e.b)}, ${v(s, 'fuiste por el rey de', 'tu rival fue por tu rey de')} ${k}. En el mejor momento ${v(s, 'apuntabas', 'apuntaba')} con ${names.length} piezas (${list(names)})${e.peak.d ? ` contra ${e.peak.d === 1 ? 'una pieza defensora' : `${e.peak.d} piezas defensoras`}` : ', sin piezas que lo defendieran'}.`];
      if (mate) t.push('Terminó en mate.');
      else if (gain >= 2 && w.d >= 0) t.push(`No hubo mate, pero el ataque sirvió para ganar material.`);
      else if (w.d <= -8) t.push(e.peak.a.length <= e.peak.d ? `No alcanzó: había tantos defensores como atacantes, y faltaba sumar una pieza antes de ir a fondo.` : `El ataque se apagó y la posición quedó peor.`);
      else if (w.d < 8) t.push('El ataque no cambió la evaluación: el rey tenía cómo defenderse.');
      if (w.t && !mate) t.push(w.t);
      out.push({ side: s, text: t.join(' '), ply: e.a + 1, to: end, show: e.at, sq: [k], from: e.peak.a, res: mate ? 'ok' : X_res(w.d) });
    }
  }
  return out.sort((a, b) => a.ply - b.ply);
}
const X_res = (d) => (d >= 8 ? 'ok' : d <= -8 ? 'mal' : null);

// ---------------------------------------------------------------- actividad de las piezas
function activity({ R, me, v }) {
  const out = [], you = opp(me), from = Math.min(16, R.n);
  const sum = (i, s) => Object.entries(R.pos[i].P).reduce((t, [q, x]) => t + (x.color === s && NORM[x.type] ? R.pos[i].reach[q] || 0 : 0), 0);
  if (R.n < 24) return out;
  // la mayor diferencia sostenida (promedio de 8 jugadas sueltas) con material parecido
  let best = null;
  for (let i = from; i + 8 <= R.n; i++) {
    let d = 0, even = true; for (let k = i; k < i + 8; k++) { d += (sum(k, me) - sum(k, you)) / 8; if (Math.abs(R.pos[k].bal) > 2) even = false; }
    if (even && (!best || Math.abs(d) > Math.abs(best.d))) best = { i: i + 4, d };
  }
  if (best && Math.abs(best.d) >= 7) {
    const s = best.d > 0 ? me : you, a = sum(best.i, me), b = sum(best.i, you);
    if ((a - b) * best.d > 0) out.push({ side: s, ply: best.i, to: best.i, sq: [], res: null, text: `Con el material parejo, alrededor de la jugada ${no(best.i)} tus piezas controlaban ${a} casillas y las de tu rival ${b}. ${s === me ? 'Con esa ventaja conviene abrir la posición y buscar amenazas antes de que el rival se ordene.' : 'Con piezas más pasivas conviene cambiar las activas del rival o mejorar primero tu peor pieza.'}` });
  }
  const rate = (t) => { // qué tan activa fue la pieza en promedio, de la jugada 8 en adelante
    const xs = []; for (let i = from; i <= Math.min(R.n, t.end ?? R.n); i++) if (t.at[i]) xs.push((R.pos[i].reach[t.at[i]] || 0) / NORM[t.type]);
    return xs.length >= 16 ? { t, r: xs.reduce((a, b) => a + b, 0) / xs.length, n: xs.length } : null;
  };
  const mine = R.track.filter((t) => t.color === me && NORM[t.type]).map(rate).filter(Boolean).sort((a, b) => b.r - a.r);
  const where = (t) => { const c = {}; for (let i = from; i <= Math.min(R.n, t.end ?? R.n); i++) if (t.at[i]) (c[t.at[i]] ||= []).push(i); return Object.entries(c).sort((a, b) => b[1].length - a[1].length)[0]; };
  if (mine.length >= 3) {
    const hi = mine[0], lo = mine.at(-1), [hq, hi_] = where(hi.t), [lq, lo_] = where(lo.t);
    if (hi.r >= 0.8 && Math.max(...hi_.map((i) => R.pos[i].reach[hq] || 0)) >= 6) out.push({ side: me, ply: hi_[0], to: hi_.at(-1), sq: [hq], res: null, text: `Tu pieza más activa fue ${la(hi.t.type)} ${NAME[hi.t.type]} que empezó en ${hi.t.home}. Donde más estuvo fue en ${hq}, y ahí llegó a controlar ${Math.max(...hi_.map((i) => R.pos[i].reach[hq] || 0))} casillas.` });
    if (lo.r <= 0.5) {
      const first = lo.t.at.findIndex((q) => q && q !== lo.t.home), late = first < 0 || first > 24;
      const pw = lo.t.type === 'b' ? SQS.filter((q) => R.pos[lo_[0]].P[q]?.type === 'p' && R.pos[lo_[0]].P[q].color === me && (fi(q) + +q[1]) % 2 === (fi(lq) + +lq[1]) % 2).length : 0;
      out.push({ side: me, ply: lo_[0], to: lo_.at(-1), sq: [lq], res: null, low: true, text: `Tu pieza menos activa fue ${la(lo.t.type)} ${NAME[lo.t.type]} que empezó en ${lo.t.home}. ${late ? (first < 0 ? 'No se movió en toda la partida.' : `Recién se movió en la jugada ${no(first - 1)}.`) : `Pasó la mayor parte del tiempo en ${lq}, con pocas casillas.`}${pw >= 4 ? ` Tenías ${pw} peones en casillas de su mismo color, que le cerraban el paso.` : ''} Cuando no sepas qué hacer, mover esa pieza suele ser el plan.` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- cambios
function trades({ R, me, tu, v, mv, swing, res }) {
  const all = [];
  for (let i = 0; i + 1 < R.n; i++) {
    const a = R.played[i], b = R.played[i + 1];
    if (!a.captured || !b.captured || b.to !== a.to || a.captured === 'p') continue;
    const gave = a.promotion || a.piece;
    if (gave === 'k' || Math.abs(VAL[gave] - VAL[a.captured]) > 1 || b.captured !== gave) continue;
    all.push({ i, s: a.color, gave, got: a.captured, reachG: R.pos[i].reach[a.from] || 0, reachT: R.pos[i].reach[a.to] || 0 });
    i++;
  }
  const out = all.map((x) => {
    const { i, s } = x, w = swing(i, i + 2, me), up = R.bal(i, me), q = x.gave === 'q', t = [];
    const mineT = s === me ? x.gave : x.got, hisT = s === me ? x.got : x.gave, mr = s === me ? x.reachG : x.reachT, hr = s === me ? x.reachT : x.reachG;
    t.push(`${mv(i)} ${mineT === hisT ? `cambió ${q ? 'las damas' : PLUR[mineT]}` : `cambió tu ${NAME[mineT]} por su ${NAME[hisT]}`}${tu(s) ? '; empezaste tú' : '; empezó tu rival'}.`);
    let score = Math.abs(w.d) + (q ? 6 : 0) + (mineT !== hisT ? 3 : 0);
    if (up >= 2) { t.push('Ibas arriba en material: con ventaja material, cambiar piezas simplifica la tarea.'); score += 4; }
    else if (up <= -2) { t.push(tu(s) ? 'Ibas abajo en material, y ahí conviene conservar piezas y cambiar peones.' : 'Ibas abajo en material, y a tu rival le convenía cambiar.'); score += 4; }
    else if (hr - mr >= 4 && !q) { t.push(`Te convenía: tu pieza controlaba ${mr} casillas y la suya ${hr}.`); score += 3; }
    else if (mr - hr >= 4 && !q) { t.push(`Entregaste la pieza más activa: la tuya controlaba ${mr} casillas y la suya ${hr}.`); score += 3; }
    const count = (k, c, ty) => Object.values(R.pos[k].P).filter((z) => z.color === c && z.type === ty).length;
    for (const c of [me, opp(me)]) if (mineT !== hisT && count(i, c, 'b') === 2 && count(i + 2, c, 'b') === 1 && count(i + 2, opp(c), 'b') === 2) t.push(`${tu(c) ? 'Tu rival quedó' : 'Quedaste'} con la pareja de alfiles, que pesa más si la posición se abre.`);
    // peones doblados al recapturar
    const m = R.played[i + 1];
    if (m.piece === 'p' && Object.entries(R.pos[i + 2].P).filter(([z, y]) => y.type === 'p' && y.color === m.color && z[0] === m.to[0]).length > 1) t.push(`${tu(m.color) ? 'Te dejó' : 'Le dejó'} peones doblados en la columna ${m.to[0]}.`);
    if (w.t) t.push(w.t.replace('En ese tramo', 'Con el cambio'));
    return { side: s, ply: i, to: i + 2, sq: [m.to], res: res(tu(s) ? w.d : -w.d), text: t.join(' '), score };
  });
  const good = out.filter((x) => x.score >= 3);
  return (good.length ? good : out).sort((a, b) => b.score - a.score).slice(0, 4).sort((a, b) => a.ply - b.ply);
}

// ---------------------------------------------------------------- sacrificios
// Entrega de 2 puntos o más que no se recupera enseguida. Si la posición aguanta es un sacrificio correcto;
// si no aguanta, solo se cuenta como idea cuando iba contra el rey (lo demás es un error, no un sacrificio).
function sacs({ R, v, mv, swing }) {
  const out = [];
  for (let i = 4; i + 1 < R.n; i++) {
    const m = R.played[i], s = m.color, r = R.played[i + 1];
    if (!r.captured || m.promotion || R.pos[i].check || out.some((x) => x.side === s && i < x.to)) continue;
    const direct = r.to === m.to, e = Math.min(R.n, i + (direct ? 4 : 6)), base = Math.min(R.bal(i, s), R.bal(Math.max(0, i - 2), s), R.bal(Math.max(0, i - 4), s));
    let low = -99; for (let k = i + 2; k <= e; k++) low = Math.max(low, R.bal(k, s));      // lo mejor que logró recuperar enseguida
    const given = base - low;
    if (given < 2 || VAL[r.captured] < 3) continue;
    // si la pieza ya estaba perdida antes, no es una entrega
    const p = R.pos[i], q = direct ? m.from : r.to, att = p.hit[q]?.[opp(s)] || [];
    if (att.length && (!(p.hit[q]?.[s]) || att.some((a) => VAL[p.P[a].type] < VAL[r.captured]))) continue;
    const loss = R.win(i, s) - R.win(i + 1, s), sound = loss < 8 && R.win(i + 1, s) >= 35;
    const force = Object.values(p.P).reduce((n, x) => n + (x.color === s && x.type !== 'p' ? VAL[x.type] : 0), 0), z = ring(p.king[opp(s)]), toKing = force >= 13 && ( /[+#]/.test(m.san) || z.includes(m.to) || z.some((x) => R.pos[i + 1].hit[x]?.[s]?.includes(m.to)));
    if (!sound && !(direct && toKing && loss < 45 && R.win(i, s) >= 25)) continue;
    let back = null; for (let k = i + 5; k <= R.n && back == null; k++) if (R.bal(k, s) >= base && (k === R.n || R.bal(Math.min(R.n, k + 1), s) >= base)) back = k;
    const mate = /#/.test(R.played[R.n - 1].san) && R.played[R.n - 1].color === s, end = back ?? Math.min(R.n, i + 12), w = swing(i, end, s);
    const what = given === 2 && r.captured === 'r' ? 'la calidad' : `${un(r.captured)} ${NAME[r.captured]}`;
    const t = [`Con ${mv(i)} ${v(s, 'entregaste', 'tu rival entregó')} ${what}${direct ? '' : `, que quedó para capturar en ${r.to}`}${toKing ? ', con la idea de llegar al rey' : ''}.`];
    t.push(sound ? 'Según Stockfish, la entrega era correcta.' : `La idea se entiende, pero ${v(s, 'tu rival', 'tú')} tenía${v(s, '', 's')} cómo defenderse: la jugada costó ${Math.round(loss)} puntos de probabilidad de ganar.`);
    if (mate && R.n - i <= 24) t.push(`${no(R.n - 1) - no(i) || 1} jugadas después llegó el mate.`.replace(/^1 jugadas/, 'Una jugada'));
    else if (back) t.push(`El material volvió en la jugada ${no(back - 1)}.`);
    else t.push(R.n - i <= 6 ? 'La partida terminó poco después.' : 'El material no se recuperó.');
    if (!sound && w.d >= 8) t.push('Aun así te salió bien.'.replace('te', v(s, 'te', 'le')));
    if (w.t && !mate) t.push(w.t);
    out.push({ side: s, ply: i + 1, to: end, sq: [direct ? m.to : r.to], res: sound ? (w.d <= -8 ? null : 'ok') : w.d >= 8 ? null : 'mal', text: t.join(' ') });
  }
  return out.slice(0, 3);
}

// ---------------------------------------------------------------- casillas fuertes
// Pieza menor en campo rival, defendida por un peón y que ningún peón rival puede echar, durante 4 jugadas o más.
function strong(p, q, s) {
  const o = opp(s), d = s === 'w' ? 1 : -1;
  return rel(q, s) >= 5 && rel(q, s) <= 6 && (p.hit[q]?.[s] || []).some((x) => p.P[x].type === 'p') &&
    ![1, -1].some((k) => { for (let r = +q[1] + d; r >= 1 && r <= 8; r += d) { const x = p.P[at(fi(q) + k, r)]; if (x?.type === 'p' && x.color === o) return true; } return false; });
}
function outposts({ R, v }) {
  const out = [];
  for (const s of ['w', 'b']) {
    let best = null;
    for (const t of R.track) {
      if (t.color !== s || !'nb'.includes(t.type)) continue;
      let a = null;
      for (let i = 10; i <= R.n + 1; i++) {
        const q = i <= R.n && t.at[i], good = q && strong(R.pos[i], q, s);
        if (good && a && a.q === q) continue;
        if (a && i - a.i >= 8 && (!best || i - a.i > best.len)) best = { ...a, len: i - a.i, end: i - 1, t };
        a = good ? { q, i } : null;
      }
    }
    if (best) out.push({ side: s, ply: best.i, to: Math.min(R.n, best.end), sq: [best.q], res: 'ok', text: `${v(s, 'Instalaste', 'Tu rival instaló')} ${un(best.t.type)} ${NAME[best.t.type]} en ${best.q}, una casilla fuerte: lo defendía un peón y ningún peón ${v(s, 'rival', 'tuyo')} podía echarlo. Estuvo ahí ${Math.round(best.len / 2)} jugadas.` });
  }
  return out;
}

// ---------------------------------------------------------------- peones pasados: avance, coronación y bloqueo
const passedAt = (p, q, s) => { const d = s === 'w' ? 1 : -1; return [-1, 0, 1].every((k) => { for (let r = +q[1] + d; r >= 1 && r <= 8; r += d) { const x = p.P[at(fi(q) + k, r)]; if (x?.type === 'p' && x.color !== s) return false; } return true; }); };
function passers({ R, v, mv }) {
  const out = [];
  for (const s of ['w', 'b']) {
    const d = s === 'w' ? 1 : -1; let best = null, block = null;
    for (const t of R.track) {
      if (t.color !== s || t.type !== 'p') continue;
      let first = null, last = null, b = null;
      for (let i = 16; i <= R.n; i++) {
        const q = t.at[i], ok = q && passedAt(R.pos[i], q, s);
        if (ok && rel(q, s) >= 4) { first ??= i; last = i; }
        const f = ok && rel(q, s) >= 4 && at(fi(q), +q[1] + d), x = f && R.pos[i].P[f], on = x && x.color !== s && x.type !== 'p' ? f + x.type : null;
        if (b && b.on !== on) { if (i - b.i >= 8 && (!block || i - b.i > block.len)) block = { ...b, len: i - b.i, to: i - 1 }; b = null; }
        if (on && !b) b = { on, i, q };
      }
      if (b && R.n + 1 - b.i >= 8 && (!block || R.n + 1 - b.i > block.len)) block = { ...b, len: R.n + 1 - b.i, to: R.n };
      if (first == null) continue;
      const prom = t.end != null && R.played[t.end].promotion && R.played[t.end].color === s ? t.end : null, steps = rel(t.at[last], s) - rel(t.at[first], s);
      if ((prom != null || steps >= 2) && (!best || (prom != null) > (best.prom != null) || steps > best.steps)) best = { first, last, prom, steps, q: t.at[last] };
    }
    if (best) out.push({ side: s, ply: best.first, to: best.prom != null ? best.prom + 1 : best.last, sq: [best.prom != null ? R.played[best.prom].to : best.q], res: best.prom != null ? 'ok' : null, text: `${v(s, 'Tuviste', 'Tu rival tuvo')} un peón pasado desde la jugada ${no(best.first - 1)}${best.prom != null ? ` y ${v(s, 'coronaste', 'coronó')} con ${mv(best.prom)}` : `, que llegó hasta ${best.q} sin coronar`}.` });
    if (block) { const o = opp(s), ty = block.on[2], f = block.on.slice(0, 2); out.push({ side: o, ply: block.i, to: block.to, sq: [f, block.q], res: 'ok', text: `${v(o, 'Bloqueaste', 'Tu rival bloqueó')} el peón pasado de ${block.q} con ${la(ty)} ${NAME[ty]} en ${f}, durante ${Math.round(block.len / 2)} jugadas. ${ty === 'n' ? 'El caballo es la mejor pieza para bloquear.' : ty === 'k' ? 'En el final, el rey es un buen bloqueador.' : 'rq'.includes(ty) ? 'Es un trabajo caro para una pieza pesada: un caballo o un alfil lo hacen igual.' : 'Mientras el peón no avanza, pierde casi toda su fuerza.'}` }); }
  }
  return out;
}

// ---------------------------------------------------------------- rupturas de peones
// Un avance de peón que ataca a un peón rival y puede abrir el juego.
function levers(p, to, s) { const d = s === 'w' ? 1 : -1; return [1, -1].map((k) => at(fi(to) + k, +to[1] + d)).filter((q) => q && p.P[q]?.type === 'p' && p.P[q].color !== s); }
const openFile = (p, f, s) => !Object.entries(p.P).some(([q, x]) => x.type === 'p' && q[0] === f && (!s || x.color === s));
function breaks({ R, v, mv }) {
  const out = [];
  for (const s of ['w', 'b']) {
    const c = [];
    for (let i = 10; i < R.n; i++) {
      const m = R.played[i]; if (m.color !== s || m.piece !== 'p' || m.captured || m.promotion || rel(m.to, s) < 4) continue;
      const hit = levers(R.pos[i + 1], m.to, s); if (!hit.length) continue;
      const e = Math.min(R.n, i + 9), files = [...new Set([m.to, ...hit].map((q) => q[0]))].filter((f) => !openFile(R.pos[i], f) && openFile(R.pos[e], f));
      const loss = R.win(i, s) - R.win(i + 1, s), used = files.length > 0 || R.played.slice(i + 1, e).some((x) => x.piece === 'p' && x.captured === 'p' && (x.from === m.to || x.to === m.to));
      if (used || loss >= 8) c.push({ i, m, hit, files, loss, d: R.win(e, s) - R.win(i, s), e });
    }
    c.sort((a, b) => Math.abs(b.d) + b.files.length * 5 - Math.abs(a.d) - a.files.length * 5);
    for (const x of c.slice(0, 2).sort((a, b) => a.i - b.i)) out.push({ side: s, ply: x.i + 1, to: x.e, sq: [x.m.to, ...x.hit], res: x.loss >= 8 ? 'mal' : x.loss < 3 && x.d >= 5 ? 'ok' : null,
      text: `Con ${mv(x.i)} ${v(s, 'atacaste', 'tu rival atacó')} ${x.hit.length > 1 ? `los peones de ${list(x.hit)}` : `el peón de ${x.hit[0]}`} para abrir el juego. ${x.files.length ? `Se ${x.files.length > 1 ? `abrieron las columnas ${list(x.files)}` : `abrió la columna ${x.files[0]}`}. ` : ''}${x.loss >= 8 ? `No era el momento: costó ${Math.round(x.loss)} puntos de probabilidad de ganar.` : x.loss < 3 ? 'Según Stockfish, era un buen momento.' : ''}`.trim() });
  }
  return out;
}

// ---------------------------------------------------------------- columnas abiertas y séptima
function filesIdeas({ R, v }) {
  const out = [];
  for (const s of ['w', 'b']) {
    const o = opp(s); let best = null, sev = null;
    const run = (test, min, cb) => { let a = null; for (let i = 16; i <= R.n + 1; i++) { const k = i <= R.n ? test(i) : null; if (a && a.k !== k) { if (i - a.i >= min) cb({ ...a, to: i - 1, len: i - a.i }); a = null; } if (k && !a) a = { k, i }; } };
    for (const f of FILES) run((i) => { const p = R.pos[i]; if (!openFile(p, f)) return null; let mine = false; for (let r = 1; r <= 8; r++) { const x = p.P[f + r]; if (x?.color === o && 'rq'.includes(x.type)) return null; if (x?.color === s && x.type === 'r') mine = true; } return mine ? f : null; }, 10, (x) => { if (!best || x.len > best.len) best = x; });
    for (const t of R.track) if (t.color === s && t.type === 'r') run((i) => (t.at[i] && rel(t.at[i], s) === 7 ? 'x' : null), 6, (x) => { if (!sev || x.len > sev.len) sev = { ...x, q: t.at[x.i] }; });
    if (best) { const c = [1, 2, 3, 4, 5, 6, 7, 8].map((r) => best.k + r), into = Array.from({ length: best.to - best.i + 1 }, (_, k) => best.i + k).some((i) => c.some((q) => R.pos[i].P[q]?.color === s && R.pos[i].P[q].type === 'r' && rel(q, s) >= 6)); out.push({ side: s, ply: best.i, to: best.to, sq: c, res: into ? 'ok' : null, text: `${v(s, 'Dominaste', 'Tu rival dominó')} la columna ${best.k}, que estaba abierta, durante ${Math.round(best.len / 2)} jugadas. ${into ? `${v(s, 'Tu torre entró en campo rival', 'Su torre entró en tu campo')} por ahí, que es para lo que sirve una columna abierta.` : `La torre no llegó a entrar en ${v(s, 'campo rival', 'tu campo')}: dominar la columna es el primer paso, y el segundo es buscar por dónde entrar.`}` }); }
    if (sev) { const cut = ['1', '8'].includes(R.pos[sev.i].king[o][1]); out.push({ side: s, ply: sev.i, to: sev.to, sq: [sev.q], res: 'ok', text: `${v(s, 'Llevaste', 'Tu rival llevó')} una torre a la séptima fila con la entrada en ${sev.q}, y estuvo ahí ${Math.round(sev.len / 2)} jugadas. Desde ahí ataca los peones por detrás${cut ? ' y encierra al rey en su última fila' : ''}.` }); }
  }
  return out;
}

// ---------------------------------------------------------------- peones débiles
function weak({ R, v }) {
  const out = [];
  for (const s of ['w', 'b']) {
    const o = opp(s); let best = null;
    for (const t of R.track) {
      if (t.color !== s || t.type !== 'p') continue;
      let a = null, hits = 0;
      const close = (i) => { if (a != null && i - a >= 12 && hits >= 6 && (!best || hits > best.hits)) best = { i: a, to: i - 1, hits, q: t.at[i - 1], lost: t.end === i - 1 && R.played[i - 1].color === o ? i - 1 : null }; a = null; hits = 0; };
      for (let i = 16; i <= R.n; i++) {
        const q = t.at[i], p = R.pos[i], iso = q && ![1, -1].some((k) => { const f = FILES[fi(q) + k]; return f && !openFile(p, f, s); }) && !passedAt(p, q, s);
        if (!iso) { close(i); continue; }
        a ??= i; if ((p.hit[q]?.[o] || []).some((x) => p.P[x].type !== 'k')) hits++;
      }
      close(R.n + 1);
    }
    if (best) out.push({ side: s, ply: best.i, to: best.to, sq: [best.q], res: null, text: `${v(s, 'Tu peón', 'El peón rival')} de ${best.q} quedó aislado desde la jugada ${no(best.i - 1)}: ningún otro peón podía defenderlo. ${v(s, 'Tu rival lo atacó', 'Lo atacaste')} con piezas${best.lost != null ? ` y cayó en la jugada ${no(best.lost)}.` : ', pero aguantó.'}` });
  }
  return out;
}

// ---------------------------------------------------------------- desarrollo
function development({ R, me, v }) {
  if (R.n < 24) return [];
  const i = 20, you = opp(me), out = [];
  const dev = (s) => R.track.filter((t) => t.color === s && 'nb'.includes(t.type) && t.home && (t.at[i] !== t.home)).length + (R.played.slice(0, i).some((m) => m.color === s && /^O-O/.test(m.san)) ? 1 : 0);
  const a = dev(me), b = dev(you), castled = (s) => R.played.slice(0, 30).some((m) => m.color === s && /^O-O/.test(m.san));
  if (Math.abs(a - b) >= 2) { const s = a > b ? me : you, w = Math.round(R.win(Math.min(R.n, 40), s) - R.win(i, s)); out.push({ side: s, ply: i, to: i, sq: [], res: w >= 8 ? 'ok' : null, text: `En la jugada 10 ${v(s, 'llevabas', 'tu rival llevaba')} ventaja de desarrollo: ${Math.max(a, b)} de 5 pasos hechos (sacar caballos y alfiles, y enrocar) contra ${Math.min(a, b)}. ${w >= 8 ? `${v(s, 'La aprovechaste', 'La aprovechó')}: en las diez jugadas siguientes la posición mejoró.` : 'Es una ventaja que se pierde sola: hay que abrir el juego antes de que el otro termine de salir.'}` }); }
  for (const s of [me, you]) if (R.n >= 40 && !castled(s) && Object.values(R.pos[30].P).filter((x) => x.type === 'q').length === 2 && 'def'.includes(R.pos[30].king[s][0]) && rel(R.pos[30].king[s], s) <= 2) out.push({ side: s, ply: 30, to: 30, sq: [R.pos[30].king[s]], res: null, text: `En la jugada 15 ${v(s, 'tu rey', 'el rey de tu rival')} seguía en el centro, en ${R.pos[30].king[s]}, con las damas en el tablero. ${v(s, 'Un rey ahí sufre cuando se abren las columnas centrales.', 'Contra un rey así conviene abrir las columnas centrales.')}` });
  return out;
}

// ---------------------------------------------------------------- iniciativa
// Jugadas seguidas con jaque, captura que no es recaptura, o ataque nuevo a una pieza sin defensa o de más valor.
function threatens(R, i) {
  const m = R.played[i], s = m.color, p = R.pos[i + 1], z = R.pos[i];
  if (p.check) return true;
  if (m.captured && !(i && R.played[i - 1].captured && R.played[i - 1].to === m.to)) return true;
  if ((p.hit[m.to]?.[opp(s)] || []).length && !(p.hit[m.to]?.[s])) return false;
  const v = VAL[m.promotion || m.piece];
  return Object.entries(p.P).some(([q, x]) => x.color !== s && VAL[x.type] >= 3 && p.hit[q]?.[s]?.includes(m.to) && !(z.hit[q]?.[s]?.includes(m.from)) && (VAL[x.type] > v || !p.hit[q]?.[x.color]));
}
function initiative({ R, v, swing }) {
  const out = [];
  for (const s of ['w', 'b']) {
    let a = null, best = null;
    for (let i = 12; i <= R.n + 1; i++) {
      if (i < R.n && R.played[i].color !== s) continue;
      if (i < R.n && threatens(R, i)) { a ??= i; continue; }
      if (a != null) { const k = (i - a) / 2 | 0; if (k >= 4 && (!best || k > best.k)) best = { a, b: Math.min(R.n, a + (k - 1) * 2 + 1), k }; a = null; }
    }
    const w = best && swing(best.a, best.b, s);
    if (best && w.d > -8) { out.push({ side: s, ply: best.a + 1, to: best.b, sq: [], res: X_res(w.d), text: `Entre las jugadas ${no(best.a)} y ${no(best.b - 1)} ${v(s, 'tuviste', 'tu rival tuvo')} la iniciativa: ${best.k} jugadas seguidas con un jaque, una captura o una amenaza. ${w.t}`.trim() }); }
  }
  return out;
}

// ---------------------------------------------------------------- temas tácticos: ataque doble, descubierta y clavada
const DIR = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] }; DIR.q = [...DIR.b, ...DIR.r];
function pins(p, s) {
  const out = [];
  for (const [q, x] of Object.entries(p.P)) if (x.color === s && DIR[x.type]) for (const [a, b] of DIR[x.type]) {
    let mid = null;
    for (let k = 1; k < 8; k++) { const z = at(fi(q) + a * k, +q[1] + b * k); if (!z) break; const y = p.P[z]; if (!y) continue; if (y.color === s) break; if (!mid) { if ('pk'.includes(y.type)) break; mid = z; continue; } if (y.type === 'k') out.push(`${q}${mid}`); break; }
  }
  return out;
}
function tactics({ R, v, mv }) {
  const out = [];
  for (let i = 6; i < R.n; i++) {
    const m = R.played[i], s = m.color, p = R.pos[i + 1], o = opp(s), e = Math.min(R.n, i + 5), gain = R.bal(e, s) - R.bal(i, s);
    if (gain < 2 || (e < R.n && R.bal(Math.min(R.n, i + 6), s) - R.bal(i, s) < 2) || R.win(i, s) - R.win(i + 1, s) > 8) continue;
    const t = m.promotion || m.piece;
    const hit = Object.entries(p.P).filter(([q, x]) => x.color === o && p.hit[q]?.[s]?.includes(m.to) && (x.type === 'k' || (VAL[x.type] >= 3 && (VAL[x.type] > VAL[t] || !p.hit[q]?.[o]))));
    const later = R.played.slice(i + 1, e).find((x) => x.color === s && x.captured && x.from === m.to && hit.some(([q]) => q === x.to));
    if (hit.length >= 2 && later) out.push({ side: s, ply: i + 1, to: e, sq: hit.map(([q]) => q), from: [m.to], res: 'ok', text: `${mv(i)} fue un ataque doble: ${la(t)} ${NAME[t]} atacaba a la vez ${list(hit.map(([q, x]) => `${la(x.type)} ${NAME[x.type]} de ${q}`))}. ${v(s, 'Ganaste', 'Tu rival ganó')} material.` });
    else if (p.check && !p.hit[p.king[o]]?.[s]?.includes(m.to) && !/^O-O/.test(m.san) && !m.promotion) out.push({ side: s, ply: i + 1, to: e, sq: [p.king[o]], from: p.hit[p.king[o]]?.[s] || [], res: 'ok', text: `${mv(i)} fue un jaque a la descubierta: al moverse ${la(t)} ${NAME[t]}, otra pieza quedó dando jaque. ${v(s, 'Ganaste', 'Tu rival ganó')} material.` });
  }
  for (const s of ['w', 'b']) {
    const run = new Map(); let best = null;
    for (let i = 8; i <= R.n + 1; i++) {
      const now = new Set(i <= R.n ? pins(R.pos[i], s) : []);
      for (const [k, a] of run) if (!now.has(k)) { if (i - a >= 8 && (!best || i - a > best.len)) best = { k, a, len: i - a, to: i - 1 }; run.delete(k); }
      for (const k of now) if (!run.has(k)) run.set(k, i);
    }
    if (best) { const q = best.k.slice(0, 2), z = best.k.slice(2), P = R.pos[best.a].P, took = R.played.slice(best.a, best.to + 2).some((x) => x.captured && x.to === z && x.color === s); out.push({ side: s, ply: best.a, to: best.to, sq: [z], from: [q], res: null, text: `${v(s, 'Tu', 'Su')} ${NAME[P[q].type]} de ${q} clavó ${la(P[z].type)} ${NAME[P[z].type]} de ${z} contra el rey durante ${Math.round(best.len / 2)} jugadas. ${took ? 'Terminó en captura.' : 'Una pieza clavada no se puede mover, así que conviene atacarla otra vez, si se puede con un peón.'}` }); }
  }
  const mine = out.filter((x) => x.res === 'ok').slice(0, 3);
  return [...mine, ...out.filter((x) => x.res !== 'ok')].sort((a, b) => a.ply - b.ply);
}

// ---------------------------------------------------------------- el rey en el final
function kingEnd({ R, me, v }) {
  const light = (i) => { const P = Object.values(R.pos[i].P); return ['w', 'b'].every((s) => P.reduce((t, x) => t + (x.color === s && x.type !== 'p' ? VAL[x.type] : 0), 0) <= 8) && !P.some((x) => x.type === 'q'); };
  let a = null; for (let i = R.n; i >= 0 && light(i); i--) a = i;
  if (a == null || R.n - a < 16) return [];
  const mid = (q) => Math.max(Math.abs(fi(q) - 3.5), Math.abs(+q[1] - 4.5)) - 0.5, avg = (s) => { let t = 0; for (let i = a; i < a + 16; i++) t += mid(R.pos[i].king[s]); return t / 16; };
  const x = avg(me), y = avg(opp(me)); if (Math.abs(x - y) < 0.8) return [];
  const s = x < y ? me : opp(me), e = a + 15;
  return [{ side: s, ply: a, to: e, sq: [R.pos[e].king[s]], res: null, text: `El final empezó en la jugada ${no(Math.max(0, a - 1))}, y ${v(s, 'tu rey fue el más activo', 'el rey de tu rival fue más activo que el tuyo')}: ocho jugadas después ${v(s, 'el tuyo', 'el suyo')} estaba en ${R.pos[e].king[s]} y ${v(s, 'el de tu rival', 'el tuyo')} en ${R.pos[e].king[opp(s)]}. Sin damas, el rey es una pieza de ataque y conviene llevarlo al centro.` }];
}

// ---------------------------------------------------------------- ideas que pudiste usar
// Jugadas tuyas donde Stockfish prefería otra y la mejor correspondía a una idea reconocible.
function missed({ R, me, rec, data, fmt }) {
  const c = [];
  for (let i = me === 'w' ? 8 : 9; i < R.n; i += 2) {
    const u = data.evals[i].best, m0 = R.played[i], loss = R.win(i, me) - R.win(i + 1, me);
    if (!u || u.slice(0, 4) === m0.from + m0.to || loss < 6 || R.win(i, me) < 15) continue;
    const ch = new Chess(m0.before); let b; try { b = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { continue; }
    const p = R.pos[i], o = opp(me), P2 = {}; for (const row of ch.board()) for (const x of row) if (x) P2[x.square] = x;
    const after = { P: P2 }, k = p.king[o], near = ring(k), hits = near.filter((q) => ch.attackers(q, me).includes(b.to)).length;
    const def = ch.attackers(b.to, o), low = Math.min(99, ...def.map((q) => VAL[P2[q].type] || 99)), gives = VAL[b.piece] - (b.captured ? VAL[b.captured] : 0), sac = def.length && b.piece !== 'p' && gives >= 2 && (low < VAL[b.piece] || !ch.attackers(b.to, me).length);
    let id = null, why = '';
    if (/#/.test(b.san)) { id = 'ataque'; why = 'era mate'; }
    else if (sac) { id = 'sacrificio'; why = `era un sacrificio de ${NAME[b.piece]}`; }
    else if (b.piece === 'p' && !b.captured && levers(after, b.to, me).length) { const h = levers(after, b.to, me); id = 'ruptura'; why = `era una ruptura: atacaba ${h.length > 1 ? `los peones de ${list(h)}` : `el peón de ${h[0]}`}`; }
    else if (b.captured && b.captured === b.piece && b.piece !== 'p' && def.length) { id = 'cambio'; why = `era cambiar ${PLUR[b.piece]}`; }
    else if (b.captured && b.captured !== 'p' && VAL[b.captured] > VAL[b.piece] && b.piece !== 'k') { id = 'material'; why = `capturaba ${la(b.captured)} ${NAME[b.captured]} de ${b.to} con ${un(b.piece)} ${NAME[b.piece]}`; }
    else if (b.captured && b.captured !== 'p' && !def.length) { id = 'material'; why = `ganaba ${un(b.captured)} ${NAME[b.captured]} sin defensa`; }
    else if ('nb'.includes(b.piece) && strong({ ...p, P: P2, hit: { [b.to]: { [me]: ch.attackers(b.to, me) } } }, b.to, me)) { id = 'casilla'; why = `llevaba ${la(b.piece)} ${NAME[b.piece]} a una casilla fuerte`; }
    else if (b.piece === 'r' && b.from[0] !== b.to[0] && openFile(after, b.to[0], me)) { id = 'columna'; why = `ponía la torre en la columna ${b.to[0]}, ${openFile(after, b.to[0]) ? 'que estaba abierta' : 'sin peones tuyos'}`; }
    else if (b.piece !== 'p' && b.piece !== 'k' && Object.values(p.P).some((x) => x.color === me && x.type === 'q') && (hits >= 2 || (/\+/.test(b.san) && hits))) { id = 'ataque'; why = `sumaba ${la(b.piece)} ${NAME[b.piece]} al ataque contra el rey de ${k}`; }
    else if (/^O-O/.test(b.san)) { id = 'desarrollo'; why = 'era enrocar'; }
    else if ('nb'.includes(b.piece) && rel(b.from, me) === 1 && i < 30) { id = 'desarrollo'; why = `sacaba ${la(b.piece)} ${NAME[b.piece]} de su casilla inicial`; }
    if (!id) continue;
    c.push({ side: me, idea: id, ply: i, to: i, loss, sq: [], from: [], arrow: [b.from, b.to], res: null, text: `Antes de <b class="mv" data-ply="${i + 1}">${no(i)}${i % 2 ? '...' : '.'} ${fmt(rec.sans[i])}</b> tenías <b>${fmt(b.san)}</b>, que ${why}. La diferencia fue de ${Math.round(loss)} puntos de probabilidad de ganar.` });
  }
  return c.sort((a, b) => b.loss - a.loss).slice(0, 3).sort((a, b) => a.ply - b.ply);
}
