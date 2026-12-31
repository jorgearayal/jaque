// El relato de tu partida: la historia por tramos, la pregunta «¿qué buscabas?» en las jugadas que más te costaron,
// la respuesta a tu idea y las causas que se repiten. La lógica está en ideas.js; aquí solo va la pantalla.
// Quien lo usa pasa en `X` lo que necesita: { Chessground, fig, esc, evalAt, notes(rec), save(rec, notes), all(), list(), open(rec), back(), track }.
import { Chess } from '../vendor/chess.js';
import { winPct } from './analysis.js';
import { reviewIdeas } from './temas.js';
import { pickMoments, buildStory, goalsFor, studyMoment, sawQuestion, verdict, causesSummary, CAUSES, moveNo } from './ideas.js';

const color = (c) => (c === 'w' ? 'white' : 'black');
const clamp = (cp) => Math.max(-1500, Math.min(1500, cp));
let V = null;   // la vista abierta

// ================================================================ una partida
export function openRelato(root, X, rec, data) {
  const moments = pickMoments(rec, data);
  const story = buildStory({ ...rec, opening: X.opening ? X.opening(rec) : rec.opening }, data, moments, X.fig);
  const S = (V = { root, X, rec, data, story, moments, notes: { ...(X.notes(rec) || {}) }, study: new Map(), draft: {}, line: null, ply: 0, hold: null });   // hold: momento recién respondido; el relato espera a «Seguir»
  S.fens = [new Chess().fen()]; S.last = [undefined];
  { const c = new Chess(); for (const s of rec.sans) { const m = c.move(s); S.fens.push(c.fen()); S.last.push([m.from, m.to]); } }
  root.innerHTML = `<div class="rl">
    <button class="btn ghost small" id="rlBack">‹ El relato de tus partidas</button>
    <h2 class="rl-head">${X.esc(story.headline)}</h2>
    <p class="muted small rl-sub">Contra ${X.esc(rec.opp?.name || 'Rival')}${rec.opp?.rating ? ` (${+rec.opp.rating})` : ''} · ${new Date(rec.date).toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
    <div class="rl-grid">
      <div class="rl-side">
        <div class="boardbox"><div id="rlBoard" class="board"></div></div>
        <div class="rl-nav"><button class="btn" data-go="-1" aria-label="Jugada anterior">‹</button><div class="rl-cap" id="rlCap" aria-live="polite"></div><button class="btn" data-go="1" aria-label="Jugada siguiente">›</button></div>
        <div class="rl-try" id="rlTry"></div>
        <div class="rl-graph" id="rlGraph"></div>
      </div>
      <div class="rl-story" id="rlStory"></div>
    </div></div>`;
  S.cg = X.Chessground(root.querySelector('#rlBoard'), { orientation: color(rec.myColor), animation: { duration: 180 }, premovable: { enabled: false }, drawable: { enabled: false, visible: true },
    movable: { free: false, showDests: X.dests ?? true, events: { after: (a, b) => tryDrop(S, a, b) } } });
  root.querySelector('#rlBack').onclick = () => { V = null; X.back(); };
  root.querySelector('.rl-nav').onclick = (e) => { const b = e.target.closest('[data-go]'); if (b) step(S, +b.dataset.go); };
  root.querySelector('#rlTry').onclick = (e) => { const b = e.target.closest('button'); if (b?.dataset.reply) tryReply(S); else if (b) leaveTry(S); };
  root.querySelector('#rlStory').onclick = (e) => onStory(S, e);
  root.querySelector('#rlStory').oninput = (e) => { if (e.target.matches('textarea')) S.draft.txt = e.target.value; };
  X.track?.('relato_open', { n: moments.length });
  draw(S);
  const pend = nextPending(S);
  goto(S, pend ? pend.ply + 1 : S.moments.length ? S.moments[0].ply + 1 : rec.sans.length);
  if (pend) prepare(S, pend.ply);
  return S;
}
export const closeRelato = () => { V = null; };
export const relatoKey = (d) => { if (V) step(V, d); };

const nextPending = (S) => S.moments.find((m) => !S.notes[m.ply]);
// hasta dónde se puede mirar sin adelantar la respuesta
const horizon = (S) => { if (S.hold != null) return S.hold + 1; const p = nextPending(S); return p ? p.ply + 1 : S.rec.sans.length; };

// Las tres búsquedas del motor para un momento. Se piden antes, así al responder no hay espera.
function prepare(S, ply) {
  if (!S.study.has(ply)) { const p = studyMoment(S.rec, S.data, ply, S.X.evalAt); p.catch(() => S.study.delete(ply)); S.study.set(ply, p); }
  return S.study.get(ply);
}
// Con más profundidad a veces la jugada no era tan mala: en ese caso no se pregunta.
const falseAlarm = (M) => M.wB - M.wA < 10 || !M.best || M.best.uci === M.uci;

function draw(S) {
  const { X } = S, el = S.root.querySelector('#rlStory');
  let h = '', stop = false;
  for (const [i, p] of S.story.parts.entries()) {
    if (stop) break;
    if (p.kind === 'text') { h += `<section class="rl-part" data-part="${i}"><h3><button data-range="${i}">${X.esc(p.title)}<span>${rangeTxt(p)}</span></button></h3><p>${p.lines.join(' ')}</p></section>`; continue; }
    const done = S.notes[p.ply];
    h += `<section class="rl-moment${done ? ' done' : ''}" id="rlM${p.ply}">${done ? doneCard(S, p, done) : askCard(S, p)}</section>`;
    if (!done || S.hold === p.ply) stop = true;
  }
  if (S.hold != null) h += '<button class="btn primary rl-go" data-next="1">Seguir el relato</button>';
  else if (!stop) h += ideasBlock(S) + closing(S);
  else { const left = S.moments.filter((m) => !S.notes[m.ply]).length; h += `<p class="muted small rl-more">El relato sigue cuando respondas.${left > 1 ? ` Quedan ${left} preguntas.` : ''} <button class="linkbtn" data-skip="1">Saltar esta pregunta</button></p>`; }
  el.innerHTML = h;
  graph(S);
  return Promise.all(S.story.parts.filter((p) => p.kind === 'moment' && S.notes[p.ply] && !S.notes[p.ply].skip).map((p) => fillVerdict(S, p.ply)));
}
const rangeTxt = (p) => { const a = Math.floor(p.from / 2) + 1, b = Math.floor((p.to - 1) / 2) + 1; return a === b ? `jugada ${a}` : `jugadas ${a} a ${b}`; };

function askCard(S, p) {
  const { X } = S, d = S.draft.ply === p.ply ? S.draft : (S.draft = { ply: p.ply });
  const goals = goalsFor(S.fens[p.ply], p.san), step2 = !!d.goal;
  let h = `<h3 class="rl-q">¿Qué buscabas con <b>${moveNo(p.ply)} ${X.fig(p.san)}</b>?</h3>`;
  if (!step2) {
    h += `<div class="rl-opts">${goals.map((g) => `<button class="rl-opt" data-goal="${g.id}">${X.esc(g.t)}</button>`).join('')}</div>
      <label class="rl-own"><span class="small muted">O cuéntalo con tus palabras</span><textarea id="rlTxt" rows="2" maxlength="240">${X.esc(d.txt || '')}</textarea></label>
      <button class="btn" data-goal="other">Seguir con mi respuesta</button>`;
    return h;
  }
  h += `<p class="rl-mine">${X.esc(d.goal === 'other' ? d.txt : goals.find((g) => g.id === d.goal)?.t || '')} <button class="linkbtn" data-redo="1">Cambiar</button></p>`;
  if (!d.M) return h + '<p class="muted" role="status">Stockfish está mirando tu idea…</p>';
  if (falseAlarm(d.M)) return `${h}<p>Mirándola con más calma, <b>${X.fig(p.san)}</b> no era un error: la posición casi no cambia.</p><button class="btn primary" data-pass="1">Seguir el relato</button>`;
  const q = sawQuestion(d.M, X.fig);
  return `${h}<p class="rl-saw">${q.q}</p><div class="rl-opts">${q.o.map(([id, t]) => `<button class="rl-opt" data-saw="${id}">${t}</button>`).join('')}</div>`;
}
function doneCard(S, p, n) {
  const { X } = S;
  if (n.skip) return `<h3 class="rl-q"><b>${moveNo(p.ply)} ${X.fig(p.san)}</b></h3><p class="muted small">${n.skip === 'ok' ? 'Revisada con más profundidad: no era un error.' : 'Pregunta saltada.'} <button class="linkbtn" data-again="${p.ply}">Responderla</button></p>`;
  return `<h3 class="rl-q"><b>${moveNo(p.ply)} ${X.fig(p.san)}</b> · ${CAUSES[n.cause] ? X.esc(CAUSES[n.cause].t) : ''}</h3>
    <p class="rl-mine">${n.goal === 'other' ? `Tu idea: «${X.esc(n.goalT)}»` : n.goal === 'none' ? 'No tenías un plan claro.' : `Buscabas ${X.esc(n.goalT || '')}.`}${n.txt ? ` «${X.esc(n.txt)}»` : ''} <button class="linkbtn" data-again="${p.ply}">Cambiar</button></p>
    <div class="rl-verdict" data-v="${p.ply}"><p class="muted" role="status">Stockfish está mirando tu idea…</p></div>`;
}
async function fillVerdict(S, ply) {
  const { X } = S, box = () => S.root.querySelector(`[data-v="${ply}"]`), n = S.notes[ply];
  let M; try { M = await prepare(S, ply); } catch { const b = box(); if (b) b.innerHTML = '<p class="muted">No pudimos analizar este momento. Vuelve a abrir la partida para intentarlo otra vez.</p>'; return; }
  if (V !== S || !box()) return;
  const v = verdict(M, { goal: n.goal, saw: n.saw }, X.fig), part = S.story.parts.find((p) => p.kind === 'moment' && p.ply === ply);
  const gift = part.gift != null ? `Venía de un error de tu rival: <b>${moveNo(part.gift)} ${X.fig(S.rec.sans[part.gift])}</b>. ` : '';
  box().innerHTML = `<dl>${v.idea ? `<dt>Tu idea</dt><dd>${v.idea}</dd>` : ''}
    <dt>Qué pasó</dt><dd>${gift}${v.why}</dd>
    ${v.asked ? `<dt>Qué pedía la posición</dt><dd>${v.asked}</dd>` : ''}
    <dt>Para la próxima</dt><dd>${X.esc(CAUSES[v.cause].tip)}</dd></dl>
    <div class="rl-lines"><button class="btn" data-line="bad:${ply}">Ver qué pasaba</button>${M.best ? `<button class="btn" data-line="good:${ply}">Ver la mejor idea</button>` : ''}</div>`;
}
function closing(S) {
  const { X } = S, mine = S.moments.map((m) => S.notes[m.ply]).filter((n) => n && !n.skip);
  const rep = causesSummary(X.all()).filter((c) => c.n >= 2 && mine.some((m) => m.cause === c.id));
  if (!S.moments.length) return cleanEnd(S);
  if (!mine.length) return `<section class="rl-end"><h3>Lo que te llevas</h3><p>Saltaste las preguntas. Cuando respondas alguna, aquí verás qué hubo detrás del error.</p></section>`;
  const cs = causesSummary(mine);
  return `<section class="rl-end"><h3>Lo que te llevas</h3>
    ${cs.map((c) => `<p><b>${X.esc(c.t)}</b>${c.n > 1 ? ` (${c.n} veces en esta partida)` : ''}. ${X.esc(c.tip)}</p>`).join('')}
    ${rep.length ? `<p class="rl-plan">${rep.map((c) => `«${X.esc(c.t)}» ya aparece ${c.n} veces en tus partidas.`).join(' ')}</p>` : ''}
    <button class="btn primary" data-home="1">Ver lo que se repite</button></section>`;
}

// las ideas de la partida, por tema: se calculan una vez, cuando ya no queda nada que adelantar
const ideasOf = (S) => { if (!S.ideas) try { S.ideas = reviewIdeas(S.rec, S.data, S.X.fig); } catch (e) { console.error(e); S.ideas = []; } return S.ideas; };
const MARK = { ok: 'Funcionó', mal: 'No funcionó' };
function ideasBlock(S) {
  const all = ideasOf(S), on = all.filter((c) => c.items.length), off = all.filter((c) => c.none && !c.items.length).map((c) => c.none);
  if (!on.length) return '';
  const no = off.length < 2 ? off.join('') : `${off.slice(0, -1).join(', ')} ni ${off.at(-1)}`;
  return `<section class="rl-ideas" id="rlIdeas"><h3>Las ideas de la partida</h3><p class="muted small">Tuyas y de tu rival, por tema. Abre uno y míralo en el tablero.</p>
    ${on.map((c) => { const k = all.indexOf(c); return `<details${S.openIdeas?.has(k) ? ' open' : ''} data-theme="${k}"><summary><span>${c.title}</span><small class="muted">${c.items.length}</small></summary>
      <ul>${c.items.map((x, j) => `<li><p>${x.text}</p><div class="rl-ifoot"><button class="linkbtn" data-idea="${k}:${j}">Ver en el tablero</button>${x.res ? `<span class="rl-mark ${x.res}">${MARK[x.res]}${x.side === S.rec.myColor ? '' : ' a tu rival'}</span>` : ''}</div></li>`).join('')}</ul></details>`; }).join('')}
    ${no ? `<p class="muted small">En esta partida no hubo ${no}.</p>` : ''}</section>`;
}
// sin errores graves también hay algo que llevarse: la idea que mejor funcionó y la que faltó
const BEST = ['sacrificio', 'ataque', 'tactica', 'ruptura', 'casilla', 'columna', 'pasado', 'iniciativa', 'desarrollo', 'cambio'];
function cleanEnd(S) {
  const all = ideasOf(S), me = S.rec.myColor, get = (id) => all.find((c) => c.id === id)?.items || [];
  const good = BEST.map((id) => get(id).find((x) => x.side === me && x.res === 'ok')).find(Boolean), miss = [...get('pudiste')].sort((a, b) => b.loss - a.loss)[0] || get('actividad').find((x) => x.low);
  return `<section class="rl-end"><h3>Lo que te llevas</h3><p>No hubo una jugada tuya que hundiera la posición, así que esta vez no hay preguntas.</p>
    ${good ? `<p><b>Lo que mejor te funcionó.</b> ${good.text}</p>` : ''}${miss ? `<p><b>Lo que podías mejorar.</b> ${miss.text}</p>` : ''}</section>`;
}
function showIdea(S, x) {
  goto(S, x.show ?? x.ply);
  const k = x.from?.length && x.sq[0];
  S.cg.setAutoShapes([...(x.arrow ? [{ orig: x.arrow[0], dest: x.arrow[1], brush: 'green' }] : []), ...x.sq.map((q) => ({ orig: q, brush: 'yellow' })), ...(k ? x.from.flatMap((f) => x.sq.slice(0, 3).map((q) => ({ orig: f, dest: q, brush: x.side === S.rec.myColor ? 'green' : 'red' }))) : [])]);
}

async function onStory(S, e) {
  const { X } = S, b = e.target.closest('button, .mv'); if (!b) return;
  const d = b.dataset;
  if (d.idea) { const [k, j] = d.idea.split(':'); showIdea(S, ideasOf(S)[k].items[j]); return; }
  if (b.classList.contains('mv')) { S.line = null; goto(S, +d.ply); return; }
  if (d.range != null) { const p = S.story.parts[+d.range]; S.line = null; goto(S, Math.min(p.from + 1, p.to)); return; }
  if (d.next) { const from = S.hold; S.hold = null; const ready = draw(S), p = nextPending(S); goto(S, p ? p.ply + 1 : S.rec.sans.length); if (p) prepare(S, p.ply); await ready; if (V !== S) return; S.root.querySelector(`#rlM${from}`)?.nextElementSibling?.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' }); return; }
  if (d.home) { V = null; X.back(); return; }
  const cur = nextPending(S);
  if (d.goal && cur) {
    if (d.goal === 'other' && !(S.draft.txt || '').trim()) { S.root.querySelector('#rlTxt').focus(); return; }
    S.draft.goal = d.goal; draw(S);
    let M; try { M = await prepare(S, cur.ply); } catch { S.draft.goal = null; if (V === S) { draw(S); X.toast?.('No pudimos analizar la jugada. Inténtalo otra vez.'); } return; }
    if (V !== S || S.draft.ply !== cur.ply || !S.draft.goal) return;
    S.draft.M = M; draw(S); showMoment(S, cur.ply, M); return;
  }
  if (d.redo) { S.draft.goal = null; S.draft.M = null; draw(S); goto(S, cur.ply + 1); return; }
  if (d.saw && cur && S.draft.M) {
    const goals = goalsFor(S.fens[cur.ply], S.rec.sans[cur.ply]), v = verdict(S.draft.M, { goal: S.draft.goal, saw: d.saw });
    S.notes[cur.ply] = { goal: S.draft.goal, goalT: S.draft.goal === 'other' ? S.draft.txt.trim() : lower(goals.find((g) => g.id === S.draft.goal).t).replace('mi rival', 'tu rival'), saw: d.saw, cause: v.cause, ...(S.draft.goal !== 'other' && (S.draft.txt || '').trim() ? { txt: S.draft.txt.trim() } : {}), san: S.rec.sans[cur.ply], at: Date.now() };
    S.hold = cur.ply;
    X.track?.('relato_answer', { cause: v.cause, goal: S.draft.goal });
    after(S, cur.ply); return;
  }
  if (d.skip || d.pass) { if (cur) { S.notes[cur.ply] = { skip: d.pass ? 'ok' : 'user', at: Date.now() }; after(S, cur.ply); } return; }
  if (d.again) { delete S.notes[+d.again]; S.draft = {}; S.hold = null; X.save(S.rec, S.notes); draw(S); goto(S, nextPending(S).ply + 1); scrollTo(S, nextPending(S).ply); return; }
  if (d.line) { const [k, ply] = d.line.split(':'); const M = await prepare(S, +ply); if (V === S) play(S, k, M); }
}
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
async function after(S, ply) {
  S.draft = {}; S.X.save(S.rec, S.notes); await draw(S); if (V !== S) return; scrollTo(S, ply);
  const n = nextPending(S); if (n) prepare(S, n.ply);
}
function scrollTo(S, ply) { S.root.querySelector(`#rlM${ply}`)?.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' }); }
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- tablero
// toda posición que se muestra pasa por aquí: queda lista para mover las piezas del bando que juega
function board(S, fen, last, shapes = []) {
  const c = new Chess(fen), d = new Map();
  for (const m of c.moves({ verbose: true })) { if (!d.has(m.from)) d.set(m.from, []); d.get(m.from).push(m.to); }
  S.fen = fen;
  S.cg.set({ fen, lastMove: last, turnColor: color(c.turn()), check: c.isCheck() ? color(c.turn()) : false, movable: { color: color(c.turn()), dests: d } });
  S.cg.setAutoShapes(shapes);
  tryBar(S);
}
function goto(S, ply) {
  clearInterval(S.timer); S.line = null; S.try = null;
  const max = horizon(S);
  S.ply = Math.max(0, Math.min(max, ply));
  const pend = S.hold == null && nextPending(S), here = pend && S.ply === pend.ply + 1;
  const i = S.ply - 1;
  board(S, S.fens[S.ply], S.last[S.ply], here ? [{ orig: S.last[S.ply][0], dest: S.last[S.ply][1], brush: 'yellow' }] : []);
  cap(S, S.ply ? `<b>${moveNo(i)} ${S.X.fig(S.rec.sans[i])}</b>${S.ply === max && pend ? '<span class="muted small">Responde para seguir</span>' : ''}` : 'Posición inicial');
  graph(S);
}
const cap = (S, h) => { S.root.querySelector('#rlCap').innerHTML = h; };
// muestra la jugada del rival (o la que faltó) mientras se pregunta si la viste
function showMoment(S, ply, M) {
  if (falseAlarm(M)) return;
  const q = sawQuestion(M), bad = q.show === 'reply', u = bad ? M.reply.uci : M.best.uci;
  clearInterval(S.timer);
  S.line = null; S.try = null; S.ply = bad ? ply + 1 : ply;
  board(S, bad ? M.after : M.fen, S.last[S.ply], [{ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: bad ? 'red' : 'green' }]);
  cap(S, bad ? `<span>Después de <b>${S.X.fig(M.san)}</b></span>` : `<span>Antes de <b>${S.X.fig(M.san)}</b></span>`);
}
// recorre una línea del motor en el tablero; se avanza sola y también con las flechas
function play(S, kind, M) {
  S.try = null;
  const good = kind === 'good', f = good ? M.good : M.bad, n = Math.max(1, f.quiet);
  S.line = { good, fens: f.fens.slice(0, n + 1), moves: f.moves.slice(0, n), sans: f.sans, k: 0, ply0: good ? M.ply : M.ply + 1 };
  S.root.querySelector('.rl-side').scrollIntoView({ block: 'nearest' });
  showLine(S);
  clearInterval(S.timer);
  const L = S.line;
  S.timer = setInterval(() => { if (V !== S || S.line !== L || L.k >= L.moves.length) { clearInterval(S.timer); return; } L.k++; showLine(S); }, 1100);
}
function showLine(S) {
  const L = S.line, m = L.moves[L.k - 1], nx = L.moves[L.k];
  board(S, L.fens[L.k], m ? [m.from, m.to] : undefined, nx ? [{ orig: nx.from, dest: nx.to, brush: L.good ? 'green' : 'red' }] : []);
  cap(S, `${m ? `<b>${moveNo(L.ply0 + L.k - 1)} ${S.X.fig(m.san)}</b>` : L.good ? 'La mejor idea' : 'Qué pasaba'}<span class="muted small">Línea de Stockfish, no de la partida</span>`);
}
// ---------------------------------------------------------------- probar jugadas propias en el tablero
// S.try = { fens, moves, k, back }: parte de la posición que se veía; back dice cómo volver a ella.
const guarded = (S) => S.hold == null && !!nextPending(S);   // con una pregunta abierta, Stockfish no opina: adelantaría la respuesta
async function tryDrop(S, from, to) {
  clearInterval(S.timer);
  const fen = S.fen, p = new Chess(fen).get(from);
  let promo;
  if (p?.type === 'p' && '18'.includes(to[1])) { promo = await askPromo(S, p.color); if (V !== S || S.fen !== fen) return; if (!promo) { board(S, fen, S.cg.state.lastMove); return; } }
  // si es la misma jugada de la partida, se sigue en la partida
  if (!S.try && !S.line && fen === S.fens[S.ply] && S.ply < horizon(S)) { const m = new Chess(fen).move({ from, to, promotion: promo }); if (m.san === S.rec.sans[S.ply]) { goto(S, S.ply + 1); return; } }
  tryMove(S, { from, to, promotion: promo });
}
function tryMove(S, mv) {
  if (!S.try) S.try = { fens: [S.fen], moves: [], k: 0, line: S.line, ply: S.ply };
  const T = S.try, c = new Chess(T.fens[T.k]), m = c.move(mv);
  T.fens = [...T.fens.slice(0, T.k + 1), c.fen()]; T.moves = [...T.moves.slice(0, T.k), m]; T.k++;
  S.line = null; showTry(S);
}
function showTry(S) {
  const T = S.try, m = T.moves[T.k - 1];
  board(S, T.fens[T.k], m ? [m.from, m.to] : undefined);
  const f = m && T.fens[T.k - 1].split(' ');
  cap(S, m ? `<b>${f[5]}${f[1] === 'b' ? '...' : '.'} ${S.X.fig(m.san)}</b><span class="muted small">Tu prueba, no de la partida</span>` : '<span>Desde aquí empezó tu prueba</span>');
}
function leaveTry(S) {
  const T = S.try; if (!T) return;
  if (T.line) { S.try = null; S.line = T.line; showLine(S); } else goto(S, T.ply);
}
async function tryReply(S) {
  const T = S.try, fen = S.fen; if (!T || guarded(S)) return;
  const e = await S.X.evalAt(fen).catch(() => null);
  if (V === S && S.try === T && S.fen === fen && e?.best) tryMove(S, { from: e.best.slice(0, 2), to: e.best.slice(2, 4), promotion: e.best[4] });
}
async function tryBar(S) {
  const el = S.root.querySelector('#rlTry'), T = S.try, fen = S.fen, X = S.X;
  if (!T) { el.innerHTML = '<p class="muted small">Mueve una pieza para probar tu idea.</p>'; return; }
  const c = new Chess(fen), over = c.isCheckmate() ? 'Jaque mate.' : c.isStalemate() ? 'Rey ahogado: tablas.' : c.isGameOver() ? 'Tablas.' : '', closed = guarded(S);
  const draw = (t, reply) => { el.innerHTML = `<p class="small" role="status">${t}</p><div><button class="btn small" data-leave="1">Volver a la partida</button>${reply ? '<button class="btn small" data-reply="1">Que responda Stockfish</button>' : ''}</div>`; };
  if (over || closed || !T.k) { draw(over || (closed ? 'Stockfish opina cuando respondas la pregunta.' : ''), false); return; }
  draw('Stockfish está mirando tu jugada…', false);
  let a, b; try { [b, a] = await Promise.all([X.evalAt(T.fens[T.k - 1]), X.evalAt(fen)]); } catch { /* sin motor */ }
  if (V !== S || S.try !== T || S.fen !== fen) return;
  if (!a || !b) { draw('No pudimos consultar a Stockfish. Igual puedes seguir moviendo.', false); return; }
  const me = S.rec.myColor, w = (e) => { const x = winPct(clamp(e.cpW)); return Math.round(me === 'w' ? x : 100 - x); };
  const bm = a.best && new Chess(fen).move({ from: a.best.slice(0, 2), to: a.best.slice(2, 4), promotion: a.best[4] });
  draw(`${a.mate ? `Mate en ${Math.abs(a.mate)} para ${(a.mate > 0) === (me === 'w') ? 'ti' : 'tu rival'}.` : `Tu probabilidad de ganar: <b>${w(a)}%</b> (antes de esta jugada, ${w(b)}%).`}${bm ? ` La mejor respuesta es <b>${X.fig(bm.san)}</b>.` : ''}`, !!bm);
}
function askPromo(S, side) {
  return new Promise((ok) => {
    const el = document.createElement('div'), g = side === 'w' ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' }, names = { q: 'Dama', r: 'Torre', b: 'Alfil', n: 'Caballo' };
    el.className = 'promo'; el.innerHTML = Object.entries(g).map(([k, v]) => `<button data-p="${k}" aria-label="${names[k]}">${v}</button>`).join('');
    el.onclick = (e) => { el.remove(); ok(e.target.closest('button')?.dataset.p || null); };
    S.root.querySelector('.boardbox').append(el);
  });
}
function step(S, d) {
  clearInterval(S.timer);
  if (S.try) { const T = S.try, k = T.k + d; if (k < 0) leaveTry(S); else if (k < T.fens.length) { T.k = k; showTry(S); } return; }
  if (S.line) { const k = S.line.k + d; if (k >= 0 && k <= S.line.moves.length) { S.line.k = k; showLine(S); return; } if (k > S.line.moves.length) return; S.line = null; }
  goto(S, S.ply + d);
}
// la línea de la partida: se dibuja hasta donde llega el relato
function graph(S) {
  const el = S.root.querySelector('#rlGraph'), ev = S.data.evals, n = S.rec.sans.length, W = 300, H = 56, max = horizon(S), pend = nextPending(S);
  const y = (i) => { const w = winPct(clamp(ev[i].cpW)); return H - (S.rec.myColor === 'w' ? w : 100 - w) / 100 * H; }, x = (i) => i / n * W;
  const end = S.hold == null && pend ? pend.ply : max, pts = []; for (let i = 0; i <= end; i++) pts.push(`${x(i).toFixed(1)},${y(i).toFixed(1)}`);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Tu probabilidad de ganar a lo largo de la partida">
    <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" class="mid"/><polygon class="area" points="0,${H} ${pts.join(' ')} ${x(end).toFixed(1)},${H}"/><polyline points="${pts.join(' ')}"/>
    <line class="cur" x1="${x(Math.min(S.ply, max))}" x2="${x(Math.min(S.ply, max))}" y1="0" y2="${H}"/></svg>
    ${S.moments.map((m) => (S.notes[m.ply] || (m === pend && S.hold == null) ? `<button class="rl-dot${S.notes[m.ply] ? '' : ' ask'}" style="left:${(m.ply + 1) / n * 100}%;top:${S.notes[m.ply] ? y(m.ply + 1) / H * 100 : 50}%" data-dot="${m.ply}" aria-label="Ir a la jugada ${moveNo(m.ply)}"></button>` : '')).join('')}`;
  el.onclick = (e) => {
    const dot = e.target.closest('[data-dot]');
    S.line = null;
    if (dot) { goto(S, +dot.dataset.dot + 1); scrollTo(S, +dot.dataset.dot); return; }
    const r = el.getBoundingClientRect(); goto(S, Math.round((e.clientX - r.left) / r.width * n));
  };
}

// ================================================================ inicio: lo que se repite y tus partidas
export function renderRelatos(root, X) {
  V = null;
  const notes = X.all(), sum = causesSummary(notes), games = X.list(), tot = notes.length;
  const top = sum[0], esc = X.esc;
  const goalOf = (items) => { const m = new Map(); for (const x of items) if (!['none', 'other', 'stop'].includes(x.goal)) m.set(x.goal, (m.get(x.goal) || 0) + 1); const t = [...m].sort((a, b) => b[1] - a[1])[0]; return t && t[1] >= 2 ? GOAL_WORDS[t[0]] : null; };
  const g = top && goalOf(top.items);
  root.innerHTML = `<h2>El relato de tus partidas</h2>
    ${tot ? `<div class="rl-rep"><p class="rl-lead">${top.n >= 2 ? `Lo que más se repite: <b>${esc(lower(top.t))}</b>${g ? `, sobre todo cuando buscas ${g}` : ''}.` : 'Todavía no hay una causa que se repita. Responde sobre más partidas para encontrarla.'}</p>
      ${top.n >= 2 ? `<p class="muted">${esc(top.tip)}</p>` : ''}
      <ul class="rl-causes">${sum.map((c) => `<li><details><summary><span>${esc(c.t)}</span><i style="--w:${Math.round(c.n / top.n * 100)}%"></i><b>${c.n}</b></summary>
        <ul>${c.items.sort((a, b) => b.date - a.date).slice(0, 8).map((x) => `<li><button class="linkbtn" data-open="${esc(x.game)}">${moveNo(+x.ply)} ${X.fig(esc(x.san))}</button> <span class="muted">${x.goal === 'none' ? 'sin un plan claro' : x.goal === 'other' ? `«${esc(x.goalT)}»` : `buscabas ${esc(x.goalT)}`}</span></li>`).join('')}</ul></details></li>`).join('')}</ul></div>`
    : '<p class="muted">Elige una partida. Te la contamos por partes y, en las jugadas que más te costaron, te preguntamos qué buscabas. Con tus respuestas aparece aquí lo que se repite.</p>'}
    <div id="rlThemes"></div>
    <div class="list-title">Tus partidas</div>
    <div class="rl-games">${games.length ? games.map((r) => gameRow(X, r)).join('') : '<p class="muted">Aquí aparecerán tus partidas analizadas. Impórtalas desde Chess.com o Lichess y analízalas.</p>'}</div>`;
  themesSummary(root.querySelector('#rlThemes'), games);
  root.onclick = (e) => { const b = e.target.closest('[data-open]'); if (b) { root.onclick = null; X.open(b.dataset.open); } };
}
// tus ideas en las últimas partidas: cuántas veces aparece cada tema y cómo te fue. Se calcula de a una, sin trabar la pantalla.
const themeCache = new Map();
async function themesSummary(el, games) {
  const last = [...games].sort((a, b) => b.date - a.date).slice(0, 20), sum = new Map();
  if (last.length < 3) return;
  for (const g of last) {
    const key = `${g.id}|${g.analysis?.summary?.depth ?? ''}`;
    if (!themeCache.has(key)) { await new Promise((ok) => setTimeout(ok, 0)); if (!el.isConnected) return; let v = []; try { v = reviewIdeas(g, g.analysis).map((c) => ({ id: c.id, title: c.title, mine: c.items.filter((x) => x.side === g.myColor).map((x) => x.res) })); } catch (e) { console.error(e); } themeCache.set(key, v); }
    for (const c of themeCache.get(key)) if (!['actividad', 'pudiste', 'debil', 'reyfinal'].includes(c.id) && c.mine.length) { const t = sum.get(c.id) || { title: c.title, n: 0, ok: 0, mal: 0 }; t.n++; if (c.mine.includes('ok')) t.ok++; if (c.mine.includes('mal')) t.mal++; sum.set(c.id, t); }
  }
  const rows = [...sum.values()].sort((a, b) => b.n - a.n);
  if (!rows.length || !el.isConnected) return;
  el.innerHTML = `<details class="rl-themes"><summary>Tus ideas en las últimas ${last.length} partidas</summary><table><thead><tr><th>Idea</th><th>Partidas</th><th>Funcionó</th><th>No funcionó</th></tr></thead><tbody>${rows.map((t) => `<tr><td>${t.title}</td><td>${t.n}</td><td>${t.ok || '–'}</td><td>${t.mal || '–'}</td></tr>`).join('')}</tbody></table></details>`;
}
const GOAL_WORDS = { king: 'atacar al rey', threat: 'amenazar una pieza', win: 'ganar material', trade: 'cambiar piezas', defend: 'defender algo', block: 'tapar un ataque', escape: 'salvar una pieza', develop: 'desarrollar', improve: 'mejorar una pieza', space: 'ganar espacio', file: 'ocupar una columna', safe: 'asegurar tu rey', kingact: 'activar el rey' };
function gameRow(X, r) {
  const ms = pickMoments(r, r.analysis), n = X.notes(r) || {}, done = ms.filter((m) => n[m.ply]).length;
  const res = r.result === '1/2-1/2' ? 'Tablas' : (r.result === '1-0') === (r.myColor === 'w') ? 'Ganaste' : 'Perdiste';
  const op = String((X.opening ? X.opening(r) : r.opening) || 'Partida').split(':')[0];
  return `<button class="rl-game" data-open="${X.esc(r.id)}"><span><b>${X.esc(op)}</b><small class="muted">${res} con ${r.myColor === 'w' ? 'blancas' : 'negras'} · ${new Date(r.date).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' })}</small></span>
    <span class="small ${done && done === ms.length ? 'ok' : 'muted'}">${!ms.length ? 'Sin preguntas' : done === ms.length ? 'Respondida' : done ? `${done} de ${ms.length}` : `${ms.length} ${ms.length > 1 ? 'preguntas' : 'pregunta'}`}</span></button>`;
}
