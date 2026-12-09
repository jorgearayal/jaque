import { Chess } from '../vendor/chess.js';
import { Chessground } from '../vendor/chessground.min.js';
import { Engine, LEVELS, configureLevel, botMove } from './engine.js';
import { analyzeGame, uciToSan, fmtEval, winPct } from './analysis.js';
import { Link, newCode } from './online.js';
import { state, save, applyElo, addGame, setSession, getSession } from './store.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const TCS = [
  { id: 'none', label: 'Sin reloj' },
  { id: '3+2', label: '3+2' },
  { id: '5+0', label: '5+0' },
  { id: '10+0', label: '10+0' },
  { id: '15+10', label: '15+10' },
  { id: '30+0', label: '30+0' },
];
const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const FIG = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘' };
const fig = (san) => san.replace(/[KQRBN]/g, (c) => `<i class="fg">${FIG[c]}</i>`);
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const APP_URL = location.origin + location.pathname + location.search;

let engine = null;     // motor para jugar
let anaEngine = null;  // motor para analizar
const getEngine = () => (engine ||= new Engine());
const getAnaEngine = () => (anaEngine ||= new Engine());

let cg = null, anaCg = null;
let G = null;          // partida actual
let link = null;       // conexión online
let tickTimer = null;

// ---------------------------------------------------------------- utilidades
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function show(id) { $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); resizeBoards(); }
// chessground guarda la posición del tablero; si algo lo desplaza sin cambiar su tamaño hay que recalcularla
function resizeBoards() {
  requestAnimationFrame(() => { for (const b of [cg, anaCg]) if (b && b.state.dom.elements.wrap.offsetParent) { try { b.state.dom.bounds.clear(); } catch {} b.redrawAll(); } });
}
window.addEventListener('resize', resizeBoards);
function parseTc(id) { if (!id || id === 'none') return null; const [m, i] = id.split('+').map(Number); return { base: m * 60000, inc: i * 1000, id }; }
function fmtClock(ms) {
  ms = Math.max(0, ms);
  if (ms < 10000) return (ms / 1000).toFixed(1);
  const s = Math.ceil(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

// sonidos con WebAudio
let actx = null;
function beep(freq, dur = 0.07, type = 'triangle', vol = 0.18) {
  if (!state.sound) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + dur);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + dur);
  } catch {}
}
function moveSound(m, chess) {
  if (chess.isCheck()) { beep(880, 0.1, 'square', 0.08); return; }
  if (m.captured) beep(260, 0.09, 'triangle', 0.25); else beep(520, 0.05, 'triangle', 0.18);
}
function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch {} }

// ---------------------------------------------------------------- pantalla inicio
function renderChips() {
  $('#chipBot').textContent = 'Bot ' + state.ratings.bot.r;
  $('#chipOnline').textContent = 'Online ' + state.ratings.online.r;
}

function segment(el, options, current, onPick) {
  el.innerHTML = options.map((o) => `<button data-v="${o.id}">${o.label}</button>`).join('');
  const set = (v) => { [...el.children].forEach((b) => b.classList.toggle('on', b.dataset.v === v)); };
  el.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.v); onPick(b.dataset.v); };
  set(current);
}
function bindSeg(el, current, onPick) {
  const set = (v) => [...el.children].forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  el.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.v); onPick(b.dataset.v); };
  set(current);
}

function renderHome() {
  renderChips();
  const s = state.lastSetup;
  const lv = $('#levels');
  lv.innerHTML = LEVELS.map((l) => `<button data-id="${l.id}" class="${l.id === s.level ? 'on' : ''}"><b>${l.id}</b><span>${l.elo}</span></button>`).join('')
    + '';
  let name = lv.nextElementSibling;
  if (!name || !name.classList.contains('lvname')) { name = document.createElement('div'); name.className = 'lvname'; lv.after(name); }
  const setName = () => { const l = LEVELS.find((x) => x.id === state.lastSetup.level); name.textContent = `${l.name} · Elo aprox. ${l.elo}`; };
  setName();
  lv.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.lastSetup.level = +b.dataset.id; save();
    [...lv.children].forEach((x) => x.classList.toggle('on', x === b)); setName();
  };
  bindSeg($('#colorSeg'), s.color, (v) => { state.lastSetup.color = v; save(); });
  segment($('#tcSeg'), TCS, s.tc, (v) => { state.lastSetup.tc = v; save(); });
  state.lastSetup.onlineTc ||= '10+0';
  state.lastSetup.onlineColor ||= 'r';
  segment($('#tcSegOnline'), TCS, state.lastSetup.onlineTc, (v) => { state.lastSetup.onlineTc = v; save(); });
  bindSeg($('#colorSegOnline'), state.lastSetup.onlineColor, (v) => { state.lastSetup.onlineColor = v; save(); });

  const cur = getSession('current');
  const rc = $('#resumeCard');
  if (cur && !cur.over && cur.mode === 'bot') {
    rc.classList.remove('hidden');
    const l = LEVELS.find((x) => x.id === cur.levelId);
    $('#resumeInfo').textContent = `vs ${l ? l.name : 'Bot'} · ${cur.sans.length} jugadas`;
  } else rc.classList.add('hidden');

  $('#nameInput').value = state.name;
  $('#soundToggle').checked = !!state.sound;
  renderStats();
  renderHistory();
}

function renderStats() {
  const b = state.ratings.bot, o = state.ratings.online;
  $('#stats').innerHTML = `
    <div class="stat"><div class="muted small">Rating vs bot</div><div class="big">${b.r}</div><div class="small muted">${b.w}G · ${b.d}T · ${b.l}P</div></div>
    <div class="stat"><div class="muted small">Rating online</div><div class="big">${o.r}</div><div class="small muted">${o.w}G · ${o.d}T · ${o.l}P</div></div>`;
}

$$('.bottomnav button').forEach((b) => b.onclick = () => {
  $$('.bottomnav button').forEach((x) => x.classList.toggle('active', x === b));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'history') renderHistory();
  if (b.dataset.tab === 'profile') renderStats();
});
function goTab(name) { $(`.bottomnav button[data-tab="${name}"]`).click(); }

$('#nameInput').onchange = (e) => { state.name = e.target.value.trim().slice(0, 20) || 'Jugador'; save(); };
$('#soundToggle').onchange = (e) => { state.sound = e.target.checked; save(); };
$('#resetData').onclick = () => {
  if (!confirm('¿Borrar historial y volver a rating 1200?')) return;
  state.games = [];
  for (const p of ['bot', 'online']) state.ratings[p] = { r: 1200, games: 0, w: 0, d: 0, l: 0 };
  save(); renderHome(); toast('Datos borrados');
};

// ---------------------------------------------------------------- tablero de juego
function initBoard() {
  if (cg) return;
  cg = Chessground($('#board'), {
    animation: { duration: 180 },
    highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: onUserMove } },
    premovable: { enabled: true },
    draggable: { showGhost: true },
    drawable: { enabled: true },
  });
}

function dests(chess) {
  const d = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!d.has(m.from)) d.set(m.from, []);
    d.get(m.from).push(m.to);
  }
  return d;
}

function colorName(c) { return c === 'w' ? 'white' : 'black'; }

function syncBoard(lastUci) {
  const c = G.chess;
  const myTurn = c.turn() === G.myColor && !G.over;
  const hist = c.history({ verbose: true });
  const last = lastUci ? [lastUci.slice(0, 2), lastUci.slice(2, 4)] : (hist.length ? [hist.at(-1).from, hist.at(-1).to] : undefined);
  cg.set({
    fen: c.fen(),
    orientation: colorName(G.flipped ? (G.myColor === 'w' ? 'b' : 'w') : G.myColor),
    turnColor: colorName(c.turn()),
    lastMove: last,
    check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: G.over ? undefined : colorName(G.myColor), dests: myTurn ? dests(c) : new Map() },
    premovable: { enabled: !G.over },
  });
  if (myTurn) cg.playPremove();
}

function renderPlayers() {
  const myC = G.myColor, opC = myC === 'w' ? 'b' : 'w';
  const flipped = !!G.flipped;
  const top = flipped ? myC : opC, bot = flipped ? opC : myC;
  const info = (col) => col === myC ? { name: state.name, rating: G.myRating } : G.opp;
  const mat = material(G.chess);
  for (const [el, col] of [[$('#pTop'), top], [$('#pBottom'), bot]]) {
    const p = info(col);
    el.querySelector('.pname').innerHTML = `${esc(p.name)} <small>${p.rating ? '(' + p.rating + ')' : ''}</small>`;
    const caps = mat.captured[col].map((t) => GLYPH[t]).join('');
    const adv = mat.adv[col] > 0 ? `<b>+${mat.adv[col]}</b>` : '';
    el.querySelector('.pmat').innerHTML = caps + adv;
    el.dataset.color = col;
  }
  renderClocks();
}

function material(chess) {
  const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const cnt = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) for (const sq of row) if (sq && sq.type !== 'k') cnt[sq.color][sq.type]++;
  const captured = { w: [], b: [] }; // piezas que capturó cada color
  for (const t of ['q', 'r', 'b', 'n', 'p']) {
    for (let i = cnt.b[t]; i < start[t]; i++) captured.w.push(t);
    for (let i = cnt.w[t]; i < start[t]; i++) captured.b.push(t);
  }
  const sum = (c) => Object.entries(cnt[c]).reduce((s, [t, n]) => s + VAL[t] * n, 0);
  const d = sum('w') - sum('b');
  return { captured, adv: { w: Math.max(0, d), b: Math.max(0, -d) } };
}

function renderMoves() {
  const sans = G.chess.history();
  const el = $('#moveStrip');
  let h = '';
  sans.forEach((s, i) => {
    if (i % 2 === 0) h += `<span class="n">${i / 2 + 1}.</span>`;
    h += `<span class="${i === sans.length - 1 ? 'cur' : ''}">${fig(s)}</span>`;
  });
  el.innerHTML = h || '<span class="n">Partida nueva</span>';
  el.scrollLeft = el.scrollWidth;
}

// ---------------------------------------------------------------- reloj
function now() { return performance.now(); }
function liveClock(col) {
  if (!G.clock) return null;
  let t = G.clock[col];
  if (!G.over && G.running && G.chess.turn() === col && G.turnStart) t -= now() - G.turnStart;
  return t;
}
function renderClocks() {
  for (const el of [$('#pTop'), $('#pBottom')]) {
    const col = el.dataset.color;
    const ck = el.querySelector('.clock');
    if (!G.clock) { ck.textContent = ''; continue; }
    const t = liveClock(col);
    ck.textContent = fmtClock(t);
    ck.classList.toggle('run', !G.over && G.running && G.chess.turn() === col);
    ck.classList.toggle('low', t < 20000 && G.clock && !G.over);
  }
}
function startTicker() {
  clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    if (!G || G.over) return;
    renderClocks();
    if (!G.clock || !G.running) return;
    const turn = G.chess.turn();
    const t = liveClock(turn);
    if (t <= 0) onFlag(turn);
  }, 100);
}
function onFlag(col) {
  // en online, margen por latencia antes de reclamar el tiempo del rival
  if (G.mode === 'online' && col !== G.myColor && liveClock(col) > -1500) return;
  // si al otro lado no le alcanza el material para dar mate, son tablas
  const other = col === 'w' ? 'b' : 'w';
  const insufficient = !canMate(G.chess, other);
  const result = insufficient ? '1/2-1/2' : (col === 'w' ? '0-1' : '1-0');
  if (G.mode === 'online') link && link.send({ t: 'over', result, reason: insufficient ? 'time-draw' : 'time', gid: G.gameId });
  endGame(result, insufficient ? 'Tiempo agotado y material insuficiente' : 'Tiempo agotado');
  G.clock[col] = 0; renderClocks();
}
function canMate(chess, col) {
  let minor = 0;
  for (const row of chess.board()) for (const sq of row) {
    if (!sq || sq.color !== col || sq.type === 'k') continue;
    if (sq.type === 'p' || sq.type === 'r' || sq.type === 'q') return true;
    minor++;
  }
  return minor >= 2;
}

// ---------------------------------------------------------------- crear / reanudar partida
function newGame(opts) {
  // opts: mode, myColor, tc (id), opp {name,rating}, levelId, gameId, sans, clock, code, role
  const chess = new Chess();
  for (const s of opts.sans || []) chess.move(s);
  const tc = parseTc(opts.tc);
  G = {
    mode: opts.mode, chess, myColor: opts.myColor, tc, tcId: opts.tc || 'none',
    clock: tc ? (opts.clock ? { ...opts.clock } : { w: tc.base, b: tc.base }) : null,
    running: false, turnStart: 0,
    opp: opts.opp, myRating: state.ratings[opts.mode === 'online' ? 'online' : 'bot'].r,
    levelId: opts.levelId, gameId: opts.gameId || uid(), startedAt: opts.startedAt || Date.now(),
    over: false, flipped: false, code: opts.code, role: opts.role,
  };
  show('game');
  initBoard();
  $('#drawBtn').classList.toggle('hidden', G.mode !== 'online');
  $('#drawOffer').classList.add('hidden');
  $('#endModal').classList.add('hidden');
  $('#resignBtn').disabled = false;
  syncBoard();
  renderPlayers();
  renderMoves();
  persist();
  startTicker();
  beginTurn();
}

function beginTurn() {
  // el reloj corre desde la primera jugada de cada lado (como en lichess): las blancas no pierden tiempo esperando
  G.running = !!G.clock && G.chess.history().length >= 1;
  G.turnStart = now();
  renderClocks();
  if (G.mode === 'bot' && !G.over && G.chess.turn() !== G.myColor) runBot();
}

function persist() {
  if (!G) return;
  if (G.over) { setSession('current', null); return; }
  setSession('current', {
    mode: G.mode, myColor: G.myColor, tc: G.tcId, opp: G.opp, levelId: G.levelId, gameId: G.gameId,
    startedAt: G.startedAt, sans: G.chess.history(), clock: G.clock ? { w: liveClock('w'), b: liveClock('b') } : null,
    code: G.code, role: G.role, over: false,
  });
}
window.addEventListener('pagehide', persist);
document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });

// ---------------------------------------------------------------- jugadas
function onUserMove(from, to) {
  const c = G.chess;
  const piece = c.get(from);
  if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) {
    askPromotion(piece.color).then((p) => {
      if (!p) { syncBoard(); return; }
      playMove(from + to + p, true);
    });
    return;
  }
  playMove(from + to, true);
}

function askPromotion(color) {
  return new Promise((resolve) => {
    const el = $('#promo');
    const g = color === 'w' ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' };
    el.innerHTML = Object.entries(g).map(([k, v]) => `<button data-p="${k}">${v}</button>`).join('');
    el.classList.remove('hidden');
    el.onclick = (e) => {
      const b = e.target.closest('button');
      el.classList.add('hidden');
      resolve(b ? b.dataset.p : null);
    };
  });
}

function playMove(uci, byMe, remoteClock) {
  if (!G || G.over) return false;
  const c = G.chess;
  const mover = c.turn();
  let m;
  try { m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' }); }
  catch { syncBoard(); return false; }
  // reloj
  if (G.clock) {
    if (remoteClock) { G.clock = { ...remoteClock }; }
    else {
      if (G.running) G.clock[mover] -= now() - G.turnStart;
      if (G.running) G.clock[mover] += G.tc.inc;
    }
  }
  moveSound(m, c);
  syncBoard(m.from + m.to);
  renderPlayers();
  renderMoves();
  if (G.mode === 'online' && byMe) {
    link && link.send({ t: 'move', uci: m.from + m.to + (m.promotion || ''), ply: c.history().length, clock: G.clock, gid: G.gameId });
    $('#drawOffer').classList.add('hidden');
  }
  if (!byMe) vibrate(15);
  if (checkGameEnd()) return true;
  persist();
  beginTurn();
  return true;
}

function checkGameEnd() {
  const c = G.chess;
  if (!c.isGameOver()) return false;
  let result = '1/2-1/2', reason = 'Tablas';
  if (c.isCheckmate()) { result = c.turn() === 'w' ? '0-1' : '1-0'; reason = 'Jaque mate'; }
  else if (c.isStalemate()) reason = 'Rey ahogado';
  else if (c.isThreefoldRepetition()) reason = 'Triple repetición';
  else if (c.isInsufficientMaterial()) reason = 'Material insuficiente';
  else reason = 'Regla de 50 jugadas';
  endGame(result, reason);
  return true;
}

let botBusy = false;
async function runBot() {
  if (botBusy) return;
  botBusy = true;
  const gid = G.gameId;
  try {
    const eng = getEngine();
    const lv = LEVELS.find((l) => l.id === G.levelId);
    if (G._cfgLevel !== lv.id) { await configureLevel(eng, lv); G._cfgLevel = lv.id; }
    const uci = await botMove(eng, G.chess, lv, G.clock ? liveClock(G.chess.turn()) : null);
    if (!G || G.gameId !== gid || G.over) return;
    if (uci) playMove(uci, false);
  } catch (e) {
    console.error(e); toast('Error del motor: ' + e.message);
  } finally { botBusy = false; }
}

// ---------------------------------------------------------------- fin de partida
function endGame(result, reason, fromRemote) {
  if (G.over) return;
  if (G.clock && G.running) { const col = G.chess.turn(); G.clock[col] = Math.max(0, G.clock[col] - (now() - G.turnStart)); }
  G.over = true; G.running = false; G.result = result; G.reason = reason;
  cg.set({ movable: { color: undefined, dests: new Map() } });
  cg.cancelPremove();
  renderClocks();
  $('#drawOffer').classList.add('hidden');
  $('#resignBtn').disabled = true;
  const myScore = result === '1/2-1/2' ? 0.5 : ((result === '1-0') === (G.myColor === 'w') ? 1 : 0);
  const pool = G.mode === 'online' ? 'online' : 'bot';
  const before = state.ratings[pool].r;
  // sin rating si la partida casi no se jugó (menos de 2 jugadas propias) y nadie ganó por mate
  const rated = G.chess.history().length >= 4 || reason === 'Jaque mate';
  const delta = rated ? applyElo(pool, G.opp.rating || 1200, myScore) : 0;
  const pgn = buildPgn();
  const rec = {
    id: G.gameId, date: G.startedAt, mode: G.mode, myColor: G.myColor, opp: G.opp, levelId: G.levelId,
    tc: G.tcId, result, reason, myScore, delta, ratingBefore: before, rated, pgn, sans: G.chess.history(),
  };
  addGame(rec);
  G.record = rec;
  setSession('current', null);
  beep(myScore === 1 ? 660 : myScore === 0 ? 200 : 400, 0.25, 'sine', 0.2);
  vibrate(myScore === 1 ? [30, 40, 30] : 60);
  const title = myScore === 1 ? '¡Ganaste!' : myScore === 0 ? 'Perdiste' : 'Tablas';
  $('#endTitle').textContent = title;
  $('#endReason').textContent = reason;
  $('#endDelta').innerHTML = rated
    ? `Rating ${pool === 'bot' ? 'vs bot' : 'online'}: ${state.ratings[pool].r} <span style="color:${delta >= 0 ? 'var(--good)' : '#f08a86'}">(${delta >= 0 ? '+' : ''}${delta})</span>`
    : '<span class="muted">Partida sin rating (muy corta)</span>';
  $('#endRematch').classList.toggle('hidden', G.mode === 'online' && !(link && link.connected));
  setTimeout(() => $('#endModal').classList.remove('hidden'), 350);
  renderChips();
}

function buildPgn(rec) {
  const g = rec || G;
  const c = new Chess();
  for (const s of (rec ? rec.sans : G.chess.history())) c.move(s);
  const me = state.name, opp = g.opp.name;
  const white = g.myColor === 'w' ? me : opp, black = g.myColor === 'w' ? opp : me;
  const myR = rec ? rec.ratingBefore : G.myRating;
  const d = new Date(g.startedAt || g.date);
  const tc = parseTc(g.tcId || g.tc);
  c.setHeader('Event', g.mode === 'online' ? 'Jaque online' : 'Jaque vs computador');
  c.setHeader('Site', 'Jaque');
  c.setHeader('Date', `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`);
  c.setHeader('White', white);
  c.setHeader('Black', black);
  c.setHeader('Result', g.result || '*');
  c.setHeader('WhiteElo', String(g.myColor === 'w' ? myR : (g.opp.rating || '?')));
  c.setHeader('BlackElo', String(g.myColor === 'b' ? myR : (g.opp.rating || '?')));
  c.setHeader('TimeControl', tc ? `${tc.base / 1000}+${tc.inc / 1000}` : '-');
  if (g.reason) c.setHeader('Termination', g.reason);
  return c.pgn();
}

$('#resignBtn').onclick = () => {
  if (!G || G.over) return;
  if (!confirm('¿Rendirte?')) return;
  const result = G.myColor === 'w' ? '0-1' : '1-0';
  if (G.mode === 'online') link && link.send({ t: 'over', result, reason: 'resign', gid: G.gameId });
  endGame(result, 'Abandono');
};
$('#flipBtn').onclick = () => { G.flipped = !G.flipped; syncBoard(); renderPlayers(); };
$('#exitBtn').onclick = () => {
  if (G && !G.over) {
    if (G.mode === 'online') {
      if (!confirm('Salir abandona la partida online. ¿Seguro?')) return;
      const result = G.myColor === 'w' ? '0-1' : '1-0';
      link && link.send({ t: 'over', result, reason: 'resign', gid: G.gameId });
      endGame(result, 'Abandono');
    } else { persist(); G = null; clearInterval(tickTimer); }
  }
  if (G && G.mode === 'online') closeLink();
  $('#endModal').classList.add('hidden');
  renderHome(); show('home');
};
$('#drawBtn').onclick = () => {
  if (!G || G.over || G.mode !== 'online') return;
  link && link.send({ t: 'draw-offer', gid: G.gameId });
  toast('Ofreciste tablas');
};
$('#drawAccept').onclick = () => {
  link && link.send({ t: 'over', result: '1/2-1/2', reason: 'agreement', gid: G.gameId });
  endGame('1/2-1/2', 'Tablas de mutuo acuerdo');
};
$('#drawDecline').onclick = () => { link && link.send({ t: 'draw-decline', gid: G.gameId }); $('#drawOffer').classList.add('hidden'); };

$('#endClose').onclick = () => $('#endModal').classList.add('hidden');
$('#endHome').onclick = () => { $('#endModal').classList.add('hidden'); if (G && G.mode === 'online') closeLink(); renderHome(); show('home'); };
$('#endAnalyze').onclick = () => { $('#endModal').classList.add('hidden'); openAnalysis(G.record, 'game'); };
$('#endRematch').onclick = () => {
  $('#endModal').classList.add('hidden');
  if (G.mode === 'bot') {
    startBotGame(G.myColor === 'w' ? 'b' : 'w', G.levelId, G.tcId);
  } else {
    link && link.send({ t: 'rematch', gid: G.gameId });
    G.wantRematch = true;
    toast('Revancha propuesta…');
    if (G.theyWantRematch && G.role === 'host') hostStartGame(true);
  }
};

// ---------------------------------------------------------------- vs bot
function startBotGame(color, levelId, tcId) {
  if (color === 'r') color = Math.random() < 0.5 ? 'w' : 'b';
  const lv = LEVELS.find((l) => l.id === levelId);
  getEngine().newGame();
  newGame({ mode: 'bot', myColor: color, tc: tcId, opp: { name: 'Bot ' + lv.name, rating: lv.elo }, levelId });
}
$('#startBot').onclick = () => { const s = state.lastSetup; startBotGame(s.color, s.level, s.tc); };
$('#resumeBtn').onclick = () => {
  const cur = getSession('current');
  if (!cur) return;
  newGame(cur);
};

// ---------------------------------------------------------------- online
function closeLink() { if (link) { link.destroy(); link = null; } setSession('online', null); $('#netBanner').classList.add('hidden'); }
function netBanner(msg) {
  const b = $('#netBanner');
  const was = !b.classList.contains('hidden');
  if (!msg) b.classList.add('hidden'); else { b.textContent = msg; b.classList.remove('hidden'); }
  if (was !== !!msg) resizeBoards(); // el tablero se movió: recalcular su posición
}

function onlineHandlers() {
  return {
    onOpen() {
      netBanner(null);
      if (link.role === 'guest') {
        link.send({ t: 'hello', name: state.name, rating: state.ratings.online.r, gid: G && G.mode === 'online' ? G.gameId : (getSession('online') || {}).gid });
        $('#joinStatus').textContent = 'Conectado. Esperando inicio…';
      } else {
        $('#hostStatus').textContent = 'Tu amigo se conectó';
      }
    },
    onData(d) { handleMsg(d); },
    onClose() { if (G && G.mode === 'online' && !G.over) netBanner('Rival desconectado. Esperando que vuelva…'); },
    onStatus(s) {
      const txt = { waiting: 'Esperando a que tu amigo abra el link…', connecting: 'Conectando…', 'not-found': 'No encuentro la partida. Reintentando…', network: 'Sin conexión al servidor de enlace. Reintentando…' }[s] || s;
      if (link && link.role === 'host') $('#hostStatus').textContent = txt; else $('#joinStatus').textContent = txt;
      if (G && G.mode === 'online' && !G.over && s !== 'waiting' && !(link && link.connected)) netBanner(txt);
    },
    onError(e) { toast('Error de conexión: ' + (e.type || e.message)); },
  };
}

$('#createOnline').onclick = () => {
  closeLink();
  const code = newCode();
  const s = state.lastSetup;
  setSession('online', { role: 'host', code, tc: s.onlineTc, color: s.onlineColor });
  startHosting(code);
};

function startHosting(code) {
  link = new Link(onlineHandlers());
  link.host(code);
  const url = APP_URL + '#j=' + code;
  $('#hostCode').textContent = code;
  $('#hostLink').textContent = url;
  $('#onlineSetup').classList.add('hidden');
  $('#onlineWait').classList.remove('hidden');
  $('#hostStatus').textContent = 'Conectando al servidor de enlace…';
}
$('#shareLink').onclick = async () => {
  const url = $('#hostLink').textContent;
  const text = `Juguemos ajedrez en Jaque. Código ${$('#hostCode').textContent}`;
  if (navigator.share) { try { await navigator.share({ title: 'Jaque', text, url }); } catch {} }
  else { await navigator.clipboard.writeText(url).catch(() => {}); toast('Link copiado'); }
};
$('#copyLink').onclick = async () => { await navigator.clipboard.writeText($('#hostLink').textContent).catch(() => {}); toast('Link copiado'); };
$('#cancelHost').onclick = () => { closeLink(); resetOnlineUI(); };
$('#cancelJoin').onclick = () => { closeLink(); resetOnlineUI(); };
function resetOnlineUI() {
  $('#onlineSetup').classList.remove('hidden');
  $('#onlineWait').classList.add('hidden');
  $('#onlineJoin').classList.add('hidden');
}

function joinGame(code) {
  code = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 6) { toast('El código tiene 6 caracteres'); return; }
  closeLink();
  setSession('online', { role: 'guest', code });
  goTab('online');
  $('#onlineSetup').classList.add('hidden');
  $('#onlineJoin').classList.remove('hidden');
  $('#joinCodeLbl').textContent = code;
  link = new Link(onlineHandlers());
  link.join(code);
}
$('#joinBtn').onclick = () => joinGame($('#joinCode').value);

// anfitrión: arranca (o reinicia en revancha) la partida
function hostStartGame(rematch) {
  const sess = getSession('online');
  let hostColor;
  if (rematch && G) hostColor = G.myColor === 'w' ? 'b' : 'w';
  else hostColor = sess.color === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : sess.color;
  const gid = uid();
  const msg = { t: 'start', gid, tc: sess.tc, hostColor, host: { name: state.name, rating: state.ratings.online.r } };
  link.send(msg);
  setSession('online', { ...sess, gid });
  newGame({ mode: 'online', myColor: hostColor, tc: sess.tc, opp: { ...link.guestInfo }, gameId: gid, code: sess.code, role: 'host' });
}

function handleMsg(d) {
  if (!d || !d.t) return;
  const role = link && link.role;
  switch (d.t) {
    case 'busy':
      toast('Esa partida ya tiene dos jugadores'); closeLink(); resetOnlineUI(); break;
    case 'hello': {
      if (role !== 'host') return;
      link.guestInfo = { name: String(d.name || 'Amigo').slice(0, 20), rating: +d.rating || 1200 };
      if (G && G.mode === 'online' && G.gameId === d.gid && !G.over) {
        // el invitado volvió: le mando el estado
        link.send({ t: 'sync', gid: G.gameId, sans: G.chess.history(), clock: G.clock ? { w: liveClock('w'), b: liveClock('b') } : null, tc: G.tcId, hostColor: G.myColor, host: { name: state.name, rating: G.myRating } });
        netBanner(null);
        toast('Tu rival volvió');
      } else if (!G || G.mode !== 'online' || G.over) {
        hostStartGame(false);
      }
      break;
    }
    case 'start':
    case 'sync': {
      if (role !== 'guest') return;
      const myColor = d.hostColor === 'w' ? 'b' : 'w';
      const sess = getSession('online') || {};
      setSession('online', { ...sess, gid: d.gid });
      if (d.t === 'sync' && G && G.mode === 'online' && G.gameId === d.gid && !G.over) {
        // resincronizar sin reiniciar si ya tenemos la misma partida
        if (G.chess.history().length !== d.sans.length) {
          G.chess = new Chess(); for (const s of d.sans) G.chess.move(s);
        }
        if (d.clock) G.clock = d.clock;
        G.turnStart = now();
        syncBoard(); renderPlayers(); renderMoves(); netBanner(null);
        break;
      }
      newGame({ mode: 'online', myColor, tc: d.tc, opp: { name: d.host.name, rating: d.host.rating }, gameId: d.gid, sans: d.sans || [], clock: d.clock || null, code: link.code, role: 'guest' });
      resetOnlineUI();
      break;
    }
    case 'move': {
      if (!G || G.gameId !== d.gid || G.over) return;
      if (d.ply !== G.chess.history().length + 1) { if (role === 'guest') link.send({ t: 'hello', name: state.name, rating: state.ratings.online.r, gid: G.gameId }); return; }
      playMove(d.uci, false, d.clock);
      break;
    }
    case 'over': {
      if (!G || G.gameId !== d.gid || G.over) return;
      const reasons = { resign: 'Tu rival abandonó', time: 'Tiempo agotado', 'time-draw': 'Tiempo agotado y material insuficiente', agreement: 'Tablas de mutuo acuerdo' };
      let reason = reasons[d.reason] || 'Fin';
      if (d.reason === 'resign') reason = 'Tu rival abandonó';
      endGame(d.result, reason, true);
      break;
    }
    case 'draw-offer':
      if (!G || G.over) return;
      $('#drawOffer').classList.remove('hidden'); resizeBoards(); beep(700, 0.12, 'sine'); break;
    case 'draw-decline':
      toast('Tu rival rechazó las tablas'); break;
    case 'rematch':
      if (!G) return;
      G.theyWantRematch = true;
      if (G.wantRematch && role === 'host') hostStartGame(true);
      else { toast('Tu rival quiere la revancha'); if (role === 'host' && G.over) { $('#endModal').classList.remove('hidden'); } }
      break;
  }
}

// ---------------------------------------------------------------- historial
function resultCode(g) { return g.myScore === 1 ? 'W' : g.myScore === 0 ? 'L' : 'D'; }
function renderHistory() {
  const el = $('#historyList');
  if (!state.games.length) { el.innerHTML = '<div class="empty">Aún no hay partidas.<br>¡Juega la primera!</div>'; return; }
  el.innerHTML = state.games.map((g, i) => {
    const rc = resultCode(g);
    const d = new Date(g.date);
    const when = d.toLocaleDateString('es-CL', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
    const col = g.myColor === 'w' ? '♔' : '♚';
    const delta = g.rated ? `<span class="hdelta ${g.delta >= 0 ? 'up' : 'down'}">${g.delta >= 0 ? '+' : ''}${g.delta}</span>` : '';
    const acc = g.acc != null ? ` · precisión ${g.acc}%` : '';
    return `<div class="hitem" data-i="${i}"><div class="hres ${rc}">${{ W: 'G', L: 'P', D: '½' }[rc]}</div>
      <div class="hmain"><b>${col} vs ${esc(g.opp.name)} ${g.opp.rating ? '(' + g.opp.rating + ')' : ''}</b>
      <div class="small muted">${when} · ${g.tc === 'none' ? 'sin reloj' : g.tc} · ${Math.ceil(g.sans.length / 2)} jug. · ${esc(g.reason)}${acc}</div></div>${delta}</div>`;
  }).join('');
  el.onclick = (e) => { const it = e.target.closest('.hitem'); if (it) openAnalysis(state.games[+it.dataset.i], 'history'); };
}
$('#exportAll').onclick = () => {
  if (!state.games.length) { toast('No hay partidas'); return; }
  const all = state.games.slice().reverse().map((g) => g.pgn).join('\n\n');
  downloadText(all, 'jaque-partidas.pgn');
};
function downloadText(text, name) {
  const blob = new Blob([text], { type: 'application/x-chess-pgn' });
  const file = new File([blob], name, { type: 'application/x-chess-pgn' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- análisis
let A = null; // estado del análisis
function openAnalysis(rec, from) {
  A = { rec, from, ply: rec.sans.length, data: null };
  show('analysis');
  $('#anaTitle').textContent = `vs ${rec.opp.name}`;
  if (!anaCg) {
    anaCg = Chessground($('#anaBoard'), { viewOnly: true, animation: { duration: 150 }, drawable: { enabled: false, visible: true } });
  }
  anaCg.set({ orientation: rec.myColor === 'w' ? 'white' : 'black' });
  renderAnaMoves();
  gotoPly(A.ply);
  $('#anaSummary').innerHTML = '';
  $('#evalGraph').innerHTML = '';
  if (rec.analysis) { A.data = rec.analysis; afterAnalysis(); return; }
  if (!rec.sans.length) { $('#anaInfo').textContent = 'Partida sin jugadas.'; return; }
  runAnalysis();
}

async function runAnalysis() {
  const rec = A.rec;
  $('#anaProgress').classList.remove('hidden');
  const token = (A.token = uid());
  try {
    const res = await analyzeGame(getAnaEngine(), rec.sans, (p) => {
      if (A.token !== token) return;
      $('#anaBar').style.width = Math.round(p * 100) + '%';
      $('#anaPct').textContent = `Analizando… ${Math.round(p * 100)}%`;
    });
    if (!A || A.token !== token) return;
    // guardar versión compacta en el historial
    const compact = {
      evals: res.evals.map((e) => ({ cpW: e.cpW, mate: e.mate, best: e.best })),
      moves: res.moves.map((m) => ({ cls: m.cls ? m.cls.key : null, isBest: m.isBest, best: m.bestUci })),
      summary: res.summary,
    };
    rec.analysis = compact;
    rec.acc = res.summary[rec.myColor].accuracy;
    const stored = state.games.find((g) => g.id === rec.id);
    if (stored) { stored.analysis = compact; stored.acc = rec.acc; save(); }
    A.data = compact;
    afterAnalysis();
  } catch (e) {
    console.error(e); toast('No se pudo analizar: ' + e.message);
  } finally { $('#anaProgress').classList.add('hidden'); }
}

function afterAnalysis() {
  renderAnaMoves();
  renderGraph();
  renderSummary();
  gotoPly(A.ply);
}

function renderSummary() {
  const s = A.data.summary, rec = A.rec;
  const names = { w: rec.myColor === 'w' ? state.name : rec.opp.name, b: rec.myColor === 'b' ? state.name : rec.opp.name };
  $('#anaSummary').innerHTML = ['w', 'b'].map((c) => `<div class="stat"><div class="small muted">${c === 'w' ? '♔' : '♚'} ${esc(names[c])}</div>
    <div class="big">${s[c].accuracy ?? '–'}%</div><div class="small">precisión</div>
    <div class="small"><span class="tag inaccuracy">${s[c].inaccuracy}</span> imprecisiones · <span class="tag mistake">${s[c].mistake}</span> errores · <span class="tag blunder">${s[c].blunder}</span> graves</div></div>`).join('');
}

function renderGraph() {
  const ev = A.data.evals;
  const n = ev.length;
  if (n < 2) return;
  const W = 300, H = 70;
  const pts = ev.map((e, i) => [i / (n - 1) * W, H - winPct(Math.max(-1500, Math.min(1500, e.cpW))) / 100 * H]);
  const line = pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
  const marks = A.data.moves.map((m, i) => m.cls === 'blunder' || m.cls === 'mistake'
    ? `<circle cx="${pts[i + 1][0].toFixed(1)}" cy="${pts[i + 1][1].toFixed(1)}" r="2.2" fill="${m.cls === 'blunder' ? '#f06b66' : '#f0a24c'}"/>` : '').join('');
  $('#evalGraph').innerHTML = `
    <rect x="0" y="0" width="${W}" height="${H}" fill="#2b241c"/>
    <polygon points="0,${H} ${line} ${W},${H}" fill="#efe6d8"/>
    <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#8a7a66" stroke-width=".5" stroke-dasharray="2 2"/>
    ${marks}<line id="gCursor" x1="0" y1="0" x2="0" y2="${H}" stroke="#d4a24c" stroke-width="1.2"/>`;
  $('#evalGraph').onclick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    gotoPly(Math.round((e.clientX - r.left) / r.width * (n - 1)));
  };
}

function renderAnaMoves() {
  const sans = A.rec.sans;
  const mv = A.data ? A.data.moves : [];
  let h = '';
  for (let i = 0; i < sans.length; i += 2) {
    h += `<div class="n">${i / 2 + 1}.</div>`;
    for (const j of [i, i + 1]) {
      if (j >= sans.length) { h += '<div></div>'; continue; }
      h += `<div class="m ${mv[j] && mv[j].cls ? mv[j].cls : ''}" data-ply="${j + 1}">${fig(sans[j])}</div>`;
    }
  }
  $('#anaMoves').innerHTML = h;
  $('#anaMoves').onclick = (e) => { const m = e.target.closest('.m'); if (m) gotoPly(+m.dataset.ply); };
}

function gotoPly(ply) {
  const sans = A.rec.sans;
  ply = Math.max(0, Math.min(sans.length, ply));
  A.ply = ply;
  const c = new Chess();
  let last = null;
  for (let i = 0; i < ply; i++) last = c.move(sans[i]);
  const shapes = [];
  let info = '';
  if (A.data) {
    const ev = A.data.evals[ply];
    setEvalBar(ev);
    if (ply > 0) {
      const m = A.data.moves[ply - 1];
      const prevFen = (() => { const x = new Chess(); for (let i = 0; i < ply - 1; i++) x.move(sans[i]); return x.fen(); })();
      const num = Math.ceil(ply / 2) + (ply % 2 ? '.' : '...');
      const tag = m.cls ? `<span class="tag ${m.cls}">${{ blunder: 'Error grave', mistake: 'Error', inaccuracy: 'Imprecisión' }[m.cls]}</span>`
        : m.isBest ? '<span class="tag best">Mejor jugada</span>' : '<span class="muted">Buena</span>';
      info = `<b>${num} ${fig(sans[ply - 1])}</b> · ${tag} · ${fmtEval(ev.cpW, ev.mate)}`;
      if (m.cls && m.best) {
        info += `<br><span class="muted">Mejor era</span> <b>${fig(uciToSan(prevFen, m.best))}</b>`;
        shapes.push({ orig: m.best.slice(0, 2), dest: m.best.slice(2, 4), brush: 'green' });
        shapes.push({ orig: last.from, dest: last.to, brush: 'red' });
      }
    } else info = `Posición inicial · ${fmtEval(ev.cpW, ev.mate)}`;
    if (!(ply > 0 && A.data.moves[ply - 1].cls) && ev.best && ply < sans.length + 1 && !c.isGameOver()) {
      shapes.push({ orig: ev.best.slice(0, 2), dest: ev.best.slice(2, 4), brush: 'paleGreen' });
    }
    const gc = document.getElementById('gCursor');
    if (gc) { const x = ply / Math.max(1, sans.length) * 300; gc.setAttribute('x1', x); gc.setAttribute('x2', x); }
  } else {
    info = ply ? `<b>${Math.ceil(ply / 2)}${ply % 2 ? '.' : '...'} ${fig(sans[ply - 1])}</b>` : 'Posición inicial';
  }
  if (ply === sans.length && A.rec.result) info += `<br><b>${A.rec.result}</b> <span class="muted">· ${esc(A.rec.reason)}</span>`;
  $('#anaInfo').innerHTML = info;
  anaCg.set({ fen: c.fen(), lastMove: last ? [last.from, last.to] : undefined, check: c.isCheck() ? colorName(c.turn()) : false });
  anaCg.setAutoShapes(shapes);
  $$('#anaMoves .m').forEach((el) => el.classList.toggle('cur', +el.dataset.ply === ply));
}

function setEvalBar(ev) {
  const pct = winPct(Math.max(-1500, Math.min(1500, ev.cpW)));
  const whiteBottom = A.rec.myColor === 'w';
  const fill = $('#evalFill');
  fill.style.height = (whiteBottom ? pct : 100 - pct) + '%';
  fill.style.background = whiteBottom ? '#f3ece0' : '#222';
  $('#evalBar').style.background = whiteBottom ? '#222' : '#f3ece0';
  $('#evalTxt').textContent = fmtEval(ev.cpW, ev.mate);
}

$$('.ana-nav .btn').forEach((b) => b.onclick = () => {
  const n = A.rec.sans.length;
  gotoPly({ first: 0, prev: A.ply - 1, next: A.ply + 1, last: n }[b.dataset.nav]);
});
document.addEventListener('keydown', (e) => {
  if (!$('#analysis').classList.contains('active')) return;
  if (e.key === 'ArrowLeft') gotoPly(A.ply - 1);
  if (e.key === 'ArrowRight') gotoPly(A.ply + 1);
});
// deslizar sobre el tablero de análisis para avanzar/retroceder
(() => {
  let x0 = null;
  const el = $('#anaBoard');
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 40) gotoPly(A.ply + (dx < 0 ? 1 : -1));
    else if (Math.abs(dx) < 8) gotoPly(A.ply + 1);
  });
})();
$('#anaBack').onclick = () => {
  if (A) A.token = null;
  if (anaEngine) { anaEngine.terminate(); anaEngine = null; }
  if (A && A.from === 'game' && G) { show('game'); $('#endModal').classList.remove('hidden'); }
  else { renderHome(); goTab('history'); show('home'); }
};
$('#copyPgn').onclick = async () => { await navigator.clipboard.writeText(A.rec.pgn).catch(() => {}); toast('PGN copiado'); };
$('#sharePgn').onclick = () => {
  const d = new Date(A.rec.date);
  downloadText(A.rec.pgn, `jaque-${d.toISOString().slice(0, 10)}-vs-${A.rec.opp.name.replace(/[^\w]+/g, '_')}.pgn`);
};

// ---------------------------------------------------------------- arranque
function boot() {
  renderHome();
  const m = location.hash.match(/j=([A-Za-z0-9]{6})/);
  if (m) {
    history.replaceState(null, '', location.pathname + location.search);
    joinGame(m[1]);
    return;
  }
  // reanudar sesión online interrumpida (recarga de página)
  const on = getSession('online');
  const cur = getSession('current');
  if (on && cur && cur.mode === 'online' && !cur.over) {
    if (on.role === 'host') {
      newGame(cur);
      link = new Link(onlineHandlers());
      link.guestInfo = cur.opp;
      link.host(on.code);
      netBanner('Reconectando con tu rival…');
    } else {
      newGame(cur);
      link = new Link(onlineHandlers());
      link.join(on.code);
      netBanner('Reconectando…');
    }
  } else if (on && on.role === 'host' && !cur) {
    // estaba esperando a un amigo
    goTab('online');
    startHosting(on.code);
  }
}
boot();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
