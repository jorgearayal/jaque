import { Chess } from '../vendor/chess.js';
import { Chessground } from '../vendor/chessground.min.js';
import { Engine, LEVELS, configureLevel, botMove } from './engine.js';
import { analyzeGame, uciToSan, fmtEval, winPct, toWhiteCp, packAnalysis, unpackAnalysis } from './analysis.js';
import { buildReview } from './review.js';
import { describeMove, dangerText, passFen, openingGoals, material as matFen, dangers, evalWords, moveLoss, explainOne, buildChapters } from './teach.js';
import { classify } from './openings.js';
import { openingMistakes, OPFIX_PLIES } from './opfix.js';
import { loadBook, esName as bookEs, linesFor, bookMove, mainLine } from './book.js';
import { cloud, initCloud, loggedIn, signInGoogle, sendEmailCode, verifyEmailCode, signOut, rpc, callFn, deleteAccount, pushSupported, pushState, enablePush, disablePush, notify, refreshProfile, syncTime, serverToLocal, watchGame, watchChat, watchInbox, watchDMs, onAuthChange, fetchNews, notifyComm } from './cloud.js';
import { DRILL_GROUPS, DRILLS, goalText } from './drills.js';
import { importChesscom, importLichess } from './importer.js';
import { VChess, VARIANTS, fen960 } from './vchess.js';
import { ico } from './icons.js';

// partidas importadas (chess.com / Lichess). Van en IndexedDB: con su análisis pesan varios MB y no caben
// en localStorage (~5 MB). Las versiones anteriores usaban localStorage: se migran al cargar.
const EXT = (() => { const d = getSession('ext'); return d && Array.isArray(d.games) ? d : { games: [], cc: '', li: '', at: 0 }; })();
const EXT_MAX = 5000;
const IDB = (() => {
  let p = null;
  const db = () => (p ||= new Promise((res, rej) => {
    const r = indexedDB.open('andeschess', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => { const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  };
  return { get: (k) => tx('readonly', (st) => st.get(k)), set: (k, v) => tx('readwrite', (st) => st.put(v, k)) };
})();
let EXT_IDB = typeof indexedDB !== 'undefined';
const EXT_LS_N = EXT.games.length;
const EXT_READY = (async () => {
  if (!EXT_IDB) return;
  try {
    const d = await IDB.get('ext');
    if (d && Array.isArray(d.games)) {
      // unir con lo que hubiera quedado en localStorage, conservando el análisis
      const byId = new Map(d.games.map((g) => [g.id, g]));
      let changed = false;
      for (const g of EXT.games) { const x = byId.get(g.id); if (!x) { byId.set(g.id, g); changed = true; } else if (!x.analysis && g.analysis) { x.analysis = g.analysis; x.acc = g.acc; changed = true; } }
      EXT.games = [...byId.values()].sort((a, b) => b.date - a.date);
      EXT.cc = d.cc || EXT.cc; EXT.li = d.li || EXT.li; EXT.at = d.at || EXT.at;
      if (changed) await IDB.set('ext', EXT);   // guardar la unión antes de borrar la copia vieja
    } else if (EXT.games.length) await IDB.set('ext', EXT);
    if (EXT_LS_N) try { localStorage.removeItem('jaque.ext'); } catch {}   // solo si había algo que migrar
  } catch (e) { console.warn('IndexedDB no disponible', e); EXT_IDB = false; }
  for (const g of EXT.games) if (g.analysis?.v === 2) g.analysis = unpackAnalysis(g.analysis, g.sans, g.startFen) || undefined;
})();
import { state, save, applyElo, botCat, addGame, setSession, getSession } from './store.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const TC_GROUPS = [
  { id: 'bala', label: 'Bala', tcs: ['1+0', '1+1', '2+1'] },
  { id: 'blitz', label: 'Blitz', tcs: ['3+0', '3+2', '5+0', '5+3'] },
  { id: 'rapidas', label: 'Rápidas', tcs: ['10+0', '10+5', '15+10', '30+0'] },
];
const grp = (extra) => [...TC_GROUPS.map((g) => ({ ...g, tcs: g.tcs.map((id) => ({ id, label: id })) })), ...(extra ? [extra] : [])];
const TCG_BOT = grp({ id: 'otros', label: 'Otros', tcs: [{ id: 'none', label: 'Sin reloj' }] });
const TCG_ONLINE = grp({ id: 'otros', label: 'Otros', tcs: [
  { id: 'none', label: 'Sin reloj' }, { id: 'corr-1', label: '1 día' }, { id: 'corr-3', label: '3 días' }, { id: 'corr-7', label: '7 días' }] });
const TCG_SEEK = grp();
const ALL_TCS = TCG_ONLINE.flatMap((g) => g.tcs);
// Categorías de rating online (igual que _tc_cat en el servidor: base + 40 × incremento)
const CATS = [{ id: 'bala', label: 'Bala' }, { id: 'blitz', label: 'Blitz' }, { id: 'rapidas', label: 'Rápidas' }, { id: 'corr', label: 'Correspondencia' }];
function tcCat(id) {
  if (!id || id === 'none' || id.startsWith('corr-')) return 'corr';
  const [m, i] = id.split('+').map(Number); const est = m * 60 + 40 * i;
  return est < 180 ? 'bala' : est < 480 ? 'blitz' : 'rapidas';
}
const catLabel = (c) => (CATS.find((x) => x.id === c) || CATS[3]).label;
const catShort = (c) => (c === 'corr' ? 'Corresp.' : catLabel(c));
function tcGroupOf(id) { const g = TC_GROUPS.find((x) => x.tcs.includes(id)); return g ? g.label : ''; }
const REASONS = {
  mate: 'Jaque mate', stalemate: 'Rey ahogado', repetition: 'Triple repetición', insufficient: 'Material insuficiente',
  koth: 'Rey en el centro', threecheck: 'Tercer jaque', fifty: 'Regla de 50 jugadas', resign: 'Abandono', time: 'Tiempo agotado', agreement: 'Tablas de mutuo acuerdo', abort: 'Partida anulada',
};
const GLYPH = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const FIG = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘' };
const fig = (san) => san.replace(/[KQRBN]/g, (c) => `<i class="fg">${FIG[c]}</i>`);
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const APP_URL = location.origin + location.pathname;
const DAY = 86400000;

let engine = null, anaEngine = null;
const getEngine = () => (engine ||= new Engine());
const getAnaEngine = () => (anaEngine ||= new Engine());

let cg = null, anaCg = null, guessCg = null;
let G = null;           // partida actual
let tickTimer = null;
let inbox = null;       // vigilante de la bandeja online
const PROFILES = {};    // cache de perfiles por id
let FRIENDS = [];
let ACTIVE = [];
const seenGames = new Set();

// ================================================================ utilidades
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  t.classList.toggle('top', !!document.querySelector('.modal:not(.hidden), #sheet:not(.hidden)'));
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function show(id) { $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); resizeBoards(); try { window.Sentry?.setTag('pantalla', id); } catch {} }
// chessground guarda la posición del tablero; si algo lo desplaza sin cambiar su tamaño hay que recalcularla
function resizeBoards() {
  requestAnimationFrame(() => { for (const b of [cg, anaCg, guessCg, typeof hsCg !== 'undefined' && hsCg, typeof ofCg !== 'undefined' && ofCg]) if (b && b.state.dom.elements.wrap.offsetParent) { try { b.state.dom.bounds.clear(); } catch {} b.redrawAll(); } });
}
window.addEventListener('resize', resizeBoards);
function parseTc(id) {
  if (!id || id === 'none') return null;
  if (id.startsWith('corr-')) return { corr: +id.slice(5), id };
  const [m, i] = id.split('+').map(Number); return { base: m * 60000, inc: i * 1000, id };
}
function tcLabel(id) { const t = ALL_TCS.find((x) => x.id === id); return t ? t.label : id; }
function fmtClock(ms) {
  ms = Math.max(0, ms);
  if (ms < 10000) return (ms / 1000).toFixed(1);
  const s = Math.ceil(ms / 1000);
  if (s >= 3600) return Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtLeft(ms) {
  if (ms <= 0) return 'vencido';
  const d = Math.floor(ms / DAY), h = Math.floor(ms / 3600000) % 24, m = Math.floor(ms / 60000) % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function errMsg(e) { return (e && e.message) || String(e); }

// ---------------------------------------------------------------- ajustes
const THEMES = {
  andes: { name: 'Atardecer', light: '#efe2d8', dark: '#8a6f86' },
  nogal: { name: 'Nogal', light: '#ead7b6', dark: '#a97a52' },
  clasico: { name: 'Clásico', light: '#f0d9b5', dark: '#b58863' },
  verde: { name: 'Torneo', light: '#eeeed2', dark: '#769656' },
  azul: { name: 'Azul', light: '#dee3e6', dark: '#8ca2ad' },
  gris: { name: 'Pizarra', light: '#d9d9d9', dark: '#8b8b8b' },
  coral: { name: 'Coral', light: '#f3e1d1', dark: '#c97a62' },
  noche: { name: 'Noche', light: '#7d8796', dark: '#4b5566' },
};
const ANIMS = { 0: 'Sin', 120: 'Rápida', 200: 'Normal', 320: 'Lenta' };
state.prefs = { theme: 'andes', coords: true, volume: 0.8, vibrate: true, premove: true, autoQueen: false, confirmResign: true,
  anim: 200, dests: true, ...(state.prefs || {}) };
if (!state.prefs.themeSet) state.prefs.theme = 'andes';   // nueva paleta: solo cambia si nunca elegiste un tablero
const P = state.prefs;
function applyPrefs() {
  const t = THEMES[P.theme] || THEMES.nogal;
  document.documentElement.style.setProperty('--light', t.light);
  document.documentElement.style.setProperty('--dark', t.dark);
  document.body.classList.toggle('nocoords', !P.coords);
  for (const b of [typeof cg !== 'undefined' && cg, typeof anaCg !== 'undefined' && anaCg, typeof guessCg !== 'undefined' && guessCg, typeof pzCg !== 'undefined' && pzCg]) {
    try { b && b.set({ animation: { enabled: P.anim > 0, duration: P.anim } }); } catch {}
  }
}
const confirmResign = (msg) => !P.confirmResign || confirm(msg);

let actx = null;
function beep(freq, dur = 0.07, type = 'triangle', vol = 0.18) {
  if (!state.sound) return;
  vol *= P.volume ?? 1;
  if (vol <= 0) return;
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
  announceMove(m);
  if (chess.isCheck()) { beep(880, 0.1, 'square', 0.08); return; }
  if (m.captured) beep(260, 0.09, 'triangle', 0.25); else beep(520, 0.05, 'triangle', 0.18);
}
// ventanas emergentes: llevar el foco adentro al abrir y devolverlo al cerrar
const MODAL_PREV = new Map();
document.querySelectorAll('.modal').forEach((m) => new MutationObserver(() => {
  const open = !m.classList.contains('hidden');
  if (open && !MODAL_PREV.has(m)) {
    MODAL_PREV.set(m, document.activeElement);
    setTimeout(() => m.querySelector('.btn.primary:not(.hidden), button:not(.hidden), input, select')?.focus({ preventScroll: true }), 50);
  } else if (!open && MODAL_PREV.has(m)) { const prev = MODAL_PREV.get(m); MODAL_PREV.delete(m); prev?.focus?.({ preventScroll: true }); }
}).observe(m, { attributes: true, attributeFilter: ['class'] }));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  for (const id of ['sheetModal', 'openingSheet']) { const m = document.getElementById(id); if (m && !m.classList.contains('hidden')) { m.classList.add('hidden'); return; } }
});
// lector de pantalla: anuncia cada jugada («Negras: caballo f6, jaque»)
const PIECE_ES = { K: 'rey', Q: 'dama', R: 'torre', B: 'alfil', N: 'caballo' };
function sanToSpeech(san, color) {
  let t;
  if (san.startsWith('O-O-O')) t = 'enroque largo'; else if (san.startsWith('O-O')) t = 'enroque corto';
  else {
    const m = san.match(/^([KQRBN])?([a-h]?[1-8]?)(x)?([a-h][1-8])(=([QRBN]))?/);
    if (!m) t = san;
    else t = `${m[1] ? PIECE_ES[m[1]] : 'peón'}${m[3] ? ' captura en' : ''} ${m[4]}${m[6] ? ', corona ' + PIECE_ES[m[6]] : ''}`;
  }
  if (san.includes('#')) t += ', jaque mate'; else if (san.includes('+')) t += ', jaque';
  return `${color === 'w' ? 'Blancas' : 'Negras'}: ${t}`;
}
function announceMove(m) { const el = $('#srMove'); if (el && m && m.san) el.textContent = sanToSpeech(m.san, m.color); }
function vibrate(p) { if (!P.vibrate) return; try { navigator.vibrate && navigator.vibrate(p); } catch {} }

function myName() { return loggedIn() && cloud.profile ? cloud.profile.username : state.name; }
function ratings() {
  // { bot: {bala:{r,g},…, w,d,l}, online: {bala:{r,g},…, w,d,l} }
  if (loggedIn() && cloud.profile) {
    const p = cloud.profile;
    const online = { w: p.on_w, d: p.on_d, l: p.on_l }, bot = { w: p.bot_w, d: p.bot_d, l: p.bot_l };
    for (const c of CATS) { online[c.id] = { r: p['r_' + c.id], g: p['g_' + c.id] }; bot[c.id] = { r: p['b_' + c.id], g: p['bg_' + c.id] }; }
    return { bot, online };
  }
  const b = state.ratings.bot, bot = { w: b.w, d: b.d, l: b.l };
  for (const c of CATS) { const x = botCat(c.id); bot[c.id] = { r: x.r, g: x.games }; }
  return { bot, online: {} };
}

// Glicko-2: un rating es provisorio mientras su desviación (RD) sea mayor que 110, como en Lichess.
// Sin cuenta (o sin RD guardada todavía) se usa la regla anterior: menos de 10 partidas.
const PROV_TIP = '<i title="Provisorio: el sistema aún no está seguro de tu nivel">?</i>';
function provisional(key, games) {
  const e = loggedIn() && cloud.profile && cloud.profile.g2 && cloud.profile.g2[key];
  if (!e) return (games || 0) < 10;
  const days = Math.max(0, (Date.now() - Date.parse(e.at)) / 864e5);
  return Math.min(350, Math.sqrt(e.rd * e.rd + 164 * days)) > 110;
}

// ================================================================ inicio
function renderChips() {
  const r = ratings();
  const bc = tcCat(state.lastSetup.tc || '10+0');
  $('#chipBot').textContent = `Bot ${r.bot[bc].r}`;
  $('#chipBot').title = `Tu rating contra el computador en ${catLabel(bc).toLowerCase()}`;
  const c = tcCat(state.lastSetup.seekTc || '5+0');
  $('#chipOnline').textContent = loggedIn() && r.online[c] ? `Online ${r.online[c].r}` : 'Sin cuenta';
  $('#chipOnline').title = `Tu rating online en ${catLabel(c).toLowerCase()}`;
  $('#chipOnline').classList.toggle('nolog', !loggedIn());
  const par = document.querySelector('.tab.active')?.dataset.parent;
  const onlineCtx = par === 'online' || par === 'friends';
  $('#chipBot').classList.toggle('hidden', par === 'friends');
  $('#chipOnline').classList.toggle('hidden', !onlineCtx);
  // cuenta en el encabezado: entrar con un toque, o ir al perfil
  const ha = $('#headAcct');
  if (!cloud.enabled) { ha.classList.add('hidden'); return; }
  ha.classList.remove('hidden');
  if (loggedIn()) {
    const p = cloud.profile || {};
    ha.className = 'headacct in';
    ha.innerHTML = p.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="" referrerpolicy="no-referrer">` : `<span>${esc(((p.username || '?')[0] || '?').toUpperCase())}</span>`;
    ha.setAttribute('aria-label', `Tu perfil${p.username ? ' (@' + p.username + ')' : ''}`);
    ha.title = 'Tu perfil';
    ha.onclick = () => goTab('profile');
  } else {
    ha.className = 'headacct loginBtn';
    ha.innerHTML = `${ico('me')}<span>Entrar</span>`;
    ha.setAttribute('aria-label', 'Entrar o crear cuenta');
    ha.title = 'Entrar o crear cuenta';
    ha.onclick = null;
  }
}

function segment(el, options, current, onPick) {
  el.innerHTML = options.map((o) => `<button data-v="${o.id}">${o.label}</button>`).join('');
  bindSeg(el, current, onPick);
}
// Selector de ritmo agrupado: Bala / Blitz / Rápidas (+ otros)
function tcPicker(el, groups, current, onPick) {
  if (!groups.some((g) => g.tcs.some((t) => t.id === current))) current = groups[0].tcs[0].id;
  el.classList.add('tcpick');
  el.innerHTML = groups.map((g) => `<div class="tcg"><span class="tcg-l">${g.label}</span><div class="seg">${g.tcs.map((t) => `<button data-v="${t.id}">${t.label}</button>`).join('')}</div></div>`).join('');
  bindSeg(el, current, onPick);
  return current;
}
function bindSeg(el, current, onPick) {
  const set = (v) => el.querySelectorAll('button[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  el.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.v); onPick(b.dataset.v); };
  set(current);
}

function renderHome() {
  renderChips();
  const s = state.lastSetup;
  const lv = $('#levels');
  lv.innerHTML = LEVELS.map((l) => `<button data-id="${l.id}" class="${l.id === s.level ? 'on' : ''}"><b>${l.id}</b><span>${l.elo}</span></button>`).join('');
  let name = lv.nextElementSibling;
  if (!name || !name.classList.contains('lvname')) { name = document.createElement('div'); name.className = 'lvname'; lv.after(name); }
  const setName = () => { const l = LEVELS.find((x) => x.id === state.lastSetup.level); name.textContent = `${l.name}, Elo aproximado ${l.elo}`; };
  setName();
  lv.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.lastSetup.level = +b.dataset.id; save();
    [...lv.children].forEach((x) => x.classList.toggle('on', x === b)); setName();
  };
  renderOpeningPick();
  bindSeg($('#colorSeg'), s.color, (v) => { state.lastSetup.color = v; save(); });
  s.tc = tcPicker($('#tcSeg'), TCG_BOT, s.tc, (v) => { state.lastSetup.tc = v; save(); renderChips(); });
  state.lastSetup.onlineTc ||= '10+0';
  state.lastSetup.onlineColor ||= 'r';
  state.lastSetup.onlineTc = tcPicker($('#tcSegOnline'), TCG_ONLINE, state.lastSetup.onlineTc, (v) => { state.lastSetup.onlineTc = v; save(); });
  bindSeg($('#colorSegOnline'), state.lastSetup.onlineColor, (v) => { state.lastSetup.onlineColor = v; save(); });
  state.lastSetup.onlineVar ||= 'std';
  const varHint = () => $('#varHintOnline').classList.toggle('hidden', state.lastSetup.onlineVar !== '960');
  bindSeg($('#varSegOnline'), state.lastSetup.onlineVar, (v) => { state.lastSetup.onlineVar = v; save(); varHint(); });
  varHint();

  const cur = getSession('current');
  const rc = $('#resumeCard');
  if (cur && !cur.over && cur.mode === 'bot') {
    rc.classList.remove('hidden');
    const l = LEVELS.find((x) => x.id === cur.levelId);
    $('#resumeInfo').textContent = `${cur.practice ? 'Práctica · ' : ''}vs ${l ? l.name : 'Bot'} · ${cur.sans.length} jugadas`;
  } else rc.classList.add('hidden');
  // el peón flotante avisa que hay una partida contra el bot por retomar
  $('#pawnDot')?.classList.toggle('hidden', rc.classList.contains('hidden'));

  $('#nameInput').value = state.name;
  $('#localName').classList.toggle('hidden', loggedIn());
  const li = loggedIn();
  $$('.needlogin').forEach((e) => e.classList.toggle('hidden', li || !cloud.enabled));
  $$('.whenlogin').forEach((e) => e.classList.toggle('hidden', !li));
  if (!cloud.enabled) $$('.needlogin').forEach((e) => { e.classList.remove('hidden'); e.innerHTML = '<h3>Online no configurado</h3><p class="muted small">Falta conectar la app a Supabase (config.js).</p>'; });
  renderAccount();
  renderStats();
  renderHistory();
  renderPlayExtras();
  renderBell();
  if (!QD) drawDiagHero();
}

// ---------------------------------------------------------------- estadísticas por ritmo
let STATS = null;             // filas de my_stats() (cuenta) — null si no hay o falló
state.lastSetup.statCat ||= 'all';
const STAT_CATS = [{ id: 'all', label: 'Todas' }, { id: 'bala', label: 'Bala' }, { id: 'blitz', label: 'Blitz' }, { id: 'rapidas', label: 'Rápidas' }, { id: 'corr', label: 'Otras' }];

function localStats() {
  // partidas guardadas en este teléfono (sin cuenta): solo vs bot, sin prácticas
  const acc = {};
  for (const g of state.games) {
    if (g.practice || g.mode !== 'bot') continue;
    const k = 'bot|' + tcCat(g.tc);
    const s = (acc[k] ||= { kind: 'bot', cat: tcCat(g.tc), games: 0, w: 0, d: 0, l: 0, oppSum: 0, best: null });
    s.games++; s[g.myScore === 1 ? 'w' : g.myScore === 0 ? 'l' : 'd']++; s.oppSum += g.opp?.rating || 0;
    if (g.rated && g.ratingBefore) s.best = Math.max(s.best || 0, g.ratingBefore + (g.delta || 0));
  }
  return Object.values(acc).map((s) => ({ ...s, opp_avg: s.games ? Math.round(s.oppSum / s.games) : null }));
}
// Tendencia real: cambio neto de rating en las últimas partidas con rating
// jugadas en este dispositivo (por tipo y categoría). No inventa datos: si no
// hay suficientes partidas locales recientes, no muestra nada.
function catTrend(kind, cat) {
  const gs = state.games.filter((g) => g.rated && !g.practice && !g.variant
    && (g.mode || 'bot') === kind && (cat === 'all' || tcCat(g.tc) === cat)
    && typeof g.delta === 'number');
  const last = gs.slice(0, 10); // unshift: los más recientes van primero
  if (last.length < 3) return null;
  const net = last.reduce((a, g) => a + (g.delta || 0), 0);
  return net === 0 ? null : { net, n: last.length };
}
function trendTag(t) {
  if (!t) return '';
  const up = t.net > 0;
  return `<i class="trend ${up ? 'up' : 'down'}" title="Cambio neto en tus últimas ${t.n} partidas con rating en este dispositivo">${up ? '↑' : '↓'}${Math.abs(t.net)}</i>`;
}
function statFor(rows, kind, cat) {
  const sel = rows.filter((r) => r.kind === kind && (cat === 'all' || r.cat === cat));
  const s = { games: 0, w: 0, d: 0, l: 0, opp: 0, best: null };
  for (const r of sel) {
    s.games += r.games; s.w += r.w; s.d += r.d; s.l += r.l; s.opp += (r.opp_avg || 0) * r.games;
    if (r.best != null) s.best = Math.max(s.best || 0, r.best);
  }
  s.oppAvg = s.games ? Math.round(s.opp / s.games) : null;
  s.pct = s.games ? Math.round(((s.w + s.d / 2) / s.games) * 100) : null;
  return s;
}
function wdlBar(s) {
  if (!s.games) return '';
  const p = (n) => (n / s.games) * 100;
  return `<div class="wdl"><i class="w" style="width:${p(s.w)}%"></i><i class="d" style="width:${p(s.d)}%"></i><i class="l" style="width:${p(s.l)}%"></i></div>`;
}
function statBody(s, extra = '', showBest = true) {
  if (!s.games) return `<div class="small muted">Sin partidas en esta categoría.</div>${extra}`;
  return `${wdlBar(s)}
    <div class="sgrid">
      <div><b>${s.games}</b><span>partidas</span></div>
      <div><b>${s.w}/${s.d}/${s.l}</b><span>G / T / P</span></div>
      <div><b>${s.pct}%</b><span>de puntos</span></div>
      <div><b>${s.oppAvg ?? '–'}</b><span>rival prom.</span></div>
      ${showBest && s.best != null ? `<div><b>${s.best}</b><span>mejor rating</span></div>` : ''}
    </div>${extra}`;
}

function stat960(p) {
  const g = p.g_960 || 0;
  return `<div class="stat wide"><div class="muted small">Chess960 online</div><div class="big">${p.r_960 ?? 1200}${provisional('960', g) ? PROV_TIP : ''}</div>
    <div class="small muted">${g ? `${g} partida${g === 1 ? "" : "s"} · ${p.w_960} G · ${p.d_960} T · ${p.l_960} P` : 'Aún sin partidas: desafía a un amigo a Chess960'}</div></div>`;
}
async function renderStats(refetch = true) {
  const el = $('#stats');
  const cat = state.lastSetup.statCat;
  const r = ratings();
  const logged = loggedIn() && r.online.blitz;
  const rows = logged ? (STATS || []) : localStats();
  const prov = (c, pool = r.online) => (provisional(pool === r.bot ? 'b_' + c : c, pool[c].g) ? PROV_TIP : '');
  const ratingHead = (pool, kind) => (cat === 'all'
    ? `<div class="catr">${CATS.map((c) => `<div><span>${catShort(c.id)}</span><b>${pool[c.id].r}${prov(c.id, pool)}</b>${trendTag(catTrend(kind, c.id))}</div>`).join('')}</div>`
    : `<div class="big">${pool[cat].r}${prov(cat, pool)}${trendTag(catTrend(kind, cat))}</div>`);
  const catName = cat === 'all' ? 'todas' : cat === 'corr' ? 'correspondencia y sin reloj' : catLabel(cat).toLowerCase();

  let online;
  if (!logged) online = '<div class="big">–</div><div class="small muted">Requiere cuenta</div>';
  else {
    online = ratingHead(r.online, 'online') + statBody(statFor(rows, 'online', cat), '', cat !== 'all');
  }
  const bot = ratingHead(r.bot, 'bot') + statBody(statFor(rows, 'bot', cat), '', cat !== 'all');

  el.innerHTML = `
    <div class="seg" id="statCat">${STAT_CATS.map((c) => `<button data-v="${c.id}">${c.label}</button>`).join('')}</div>
    <div class="stat wide"><div class="muted small">Online</div>${online}</div>
    <div class="stat wide"><div class="muted small">Contra el computador</div>${bot}</div>
    ${logged && cloud.profile ? stat960(cloud.profile) : ''}
`;
  if (el.querySelector('.stat i[title^="Provisorio"]')) el.insertAdjacentHTML('beforeend', '<p class="provnote"><i>?</i> Rating provisorio: todavía se mueve harto con cada partida. Se estabiliza a medida que juegas en ese ritmo, y vuelve a moverse más si pasas mucho tiempo sin jugar.</p>');
  bindSeg($('#statCat'), cat, (v) => { state.lastSetup.statCat = v; save(); renderStats(false); });

  if (refetch && logged) {
    try { STATS = await rpc('my_stats'); renderStats(false); } catch { /* se queda con lo que había */ }
  }
}

function acctSub(p) {
  const dn = (p.display_name || '').trim();
  const generic = !dn || dn.toLowerCase() === String(p.username || '').toLowerCase() || /^jugador\d*$/i.test(dn);
  return generic ? (cloud.user?.email || '') : dn;
}
// color de piezas como círculo (en vez de ♔/♚)
const cdot = (c) => `<i class="cdot ${c === 'w' ? 'w' : 'b'}" aria-label="${c === 'w' ? 'blancas' : 'negras'}" role="img"></i>`;
function renderAccount() {
  const el = $('#accountCard');
  if (!cloud.enabled) { el.innerHTML = '<div class="muted small">Modo local: el juego online y la nube no están configurados.</div>'; return; }
  if (!loggedIn()) {
    el.innerHTML = `<div class="grow"><div class="uname">Sin cuenta</div><div class="muted small">Entra para jugar online, agregar amigos y guardar todo en la nube.</div></div>
      <button class="btn primary loginBtn">Entrar o crear cuenta</button>`;
  } else {
    const p = cloud.profile || {};
    const av = p.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="" referrerpolicy="no-referrer">` : `<div class="avatar">${esc((p.username || '?')[0].toUpperCase())}</div>`;
    el.innerHTML = `${av}<div class="grow"><div class="uname">@${esc(p.username || '…')}</div><div class="muted small">${esc(acctSub(p))}</div></div>
      <div><button class="btn small" id="editUser">Cambiar usuario</button><button class="btn small ghost" id="logoutBtn">Salir</button></div>
      ${p.username ? `<button class="btn small ghost pvmine" data-user="${esc(p.username)}">Ver mi perfil público ›</button>` : ''}
      ${p.is_admin ? '<button class="btn small ghost pvmine" id="funnelBtn">Métricas de usuarios (admin) ›</button><button class="btn small ghost pvmine" id="modBtn">Reportes (admin) ›</button><button class="btn small ghost pvmine" id="fbAdminBtn">Ayuda y sugerencias (admin) ›</button>' : ''}
`;
    $('#editUser').onclick = async () => {
      const v = prompt('Nuevo nombre de usuario (3 a 20 letras, números o _):', p.username);
      if (!v || v === p.username) return;
      try { cloud.profile = await rpc('set_username', { p_username: v.trim() }); renderHome(); toast('Usuario actualizado'); }
      catch (e) { toast(errMsg(e)); }
    };
    $('#logoutBtn').onclick = async () => { await signOut(); };
  }
}
async function renderPush() {
  const t = $('#pushTxt'), b = $('#pushBtn'); if (!t) return;
  const st = await pushState().catch(() => 'unsupported');
  const ios = /iPhone|iPad/.test(navigator.userAgent) && !window.navigator.standalone;
  const msg = { on: 'Avisos activados en este teléfono', off: 'Avisos de desafíos y de «te toca» (correspondencia)', denied: 'Bloqueaste los avisos: actívalos en los ajustes del navegador', unsupported: ios ? 'En iPhone: primero agrega AndesChess a la pantalla de inicio (Compartir → Agregar a inicio)' : 'Este navegador no admite avisos' }[st];
  t.textContent = msg;
  b.textContent = st === 'on' ? 'Desactivar' : 'Activar';
  b.classList.toggle('hidden', st === 'denied' || st === 'unsupported');
  b.onclick = async () => {
    b.disabled = true;
    try { if (st === 'on') { await disablePush(); toast('Avisos desactivados'); } else { await enablePush(); toast('Avisos activados'); } }
    catch (e) { toast(errMsg(e)); }
    b.disabled = false; renderPush();
  };
}

document.addEventListener('click', (e) => {
  if (e.target.closest('.loginBtn')) { closeSheet(); openLogin(); }
  if (e.target.closest('#funnelBtn')) openFunnel();
  if (e.target.closest('#modBtn')) openModeration();
  if (e.target.closest('#fbAdminBtn')) openFeedbackAdmin();
});
// Entrar: Google o correo con código de 6 dígitos (sin contraseña)
function authErr(err) {
  const m = String(err?.message || err || '');
  if (/rate limit|too many|security purposes|seconds/i.test(m)) return 'Espera un minuto antes de pedir otro código.';
  if (/expired|invalid|token/i.test(m)) return 'El código no es válido o venció. Revisa los 6 dígitos o pide uno nuevo.';
  if (/not authorized|smtp|sending/i.test(m)) return 'No pudimos enviar el correo. Intenta más tarde o entra con Google.';
  if (/email/i.test(m)) return 'Revisa que el correo esté bien escrito.';
  return 'No se pudo iniciar sesión. Intenta de nuevo.';
}
// cuentas nuevas con correo parten como «jugador123»: se pide elegir un nombre una vez
function askUsername() {
  const p = cloud.profile; if (!loggedIn() || !p || !/^jugador\d*$/i.test(p.username || '')) return;
  const key = 'jq.askedName.' + p.id;
  try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch {}
  openSheet(`<div class="sheethead"><b>Elige tu nombre de usuario</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Es como te verán tus rivales y amigos. Puedes cambiarlo después en tu perfil.</p>
    <label class="lbl" for="unIn">Nombre de usuario</label>
    <input id="unIn" maxlength="20" autocapitalize="off" spellcheck="false" value="${esc(p.username)}">
    <div class="small lgerr" id="unErr" role="alert"></div>
    <button class="btn big primary" id="unSave">Guardar</button>`, (box) => {
    const inp = box.querySelector('#unIn'); setTimeout(() => { inp.focus(); inp.select(); }, 60);
    box.querySelector('#unSave').onclick = async () => {
      const v = inp.value.trim();
      if (!/^[A-Za-z0-9_]{3,20}$/.test(v)) { box.querySelector('#unErr').textContent = 'De 3 a 20 letras, números o guion bajo, sin espacios.'; return; }
      try { cloud.profile = await rpc('set_username', { p_username: v }); closeSheet(); renderHome(); toast('Listo, ahora eres @' + v); }
      catch (e) { box.querySelector('#unErr').textContent = errMsg(e); }
    };
  });
}
function openLogin() {
  if (!cloud.enabled) { toast('El modo online no está disponible'); return; }
  let email = '', timer = null;
  const step1 = () => `<div class="sheethead"><b>Entrar a AndesChess</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <button class="btn big" id="lgGoogle">Continuar con Google</button>
    <div class="ordiv"><span>o con tu correo</span></div>
    <label class="lbl" for="lgEmail">Correo</label>
    <input id="lgEmail" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" maxlength="120" placeholder="nombre@correo.cl" value="${esc(email)}">
    <div class="small lgerr" id="lgErr" role="alert"></div>
    <button class="btn big primary" id="lgSend">Enviarme un código</button>
    <p class="small muted" style="margin:10px 0 0">Te enviamos un código de 6 dígitos; no necesitas contraseña. Si no tienes cuenta, se crea al entrar.</p>`;
  const step2 = () => `<div class="sheethead"><b>Revisa tu correo</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small" style="margin-top:0">Enviamos un código a <b>${esc(email)}</b>. Puede tardar un minuto; revisa también el spam.</p>
    <label class="lbl" for="lgCode">Código de 6 dígitos</label>
    <input id="lgCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="123456" class="codein">
    <div class="small lgerr" id="lgErr" role="alert"></div>
    <button class="btn big primary" id="lgVerify">Entrar</button>
    <div class="row gap" style="margin-top:8px"><button class="btn small" id="lgResend">Reenviar código</button><button class="btn small ghost" id="lgBack">Cambiar correo</button></div>`;
  const show = (html, bind) => openSheet(html, (box) => {
    const err = (t) => { box.querySelector('#lgErr').textContent = t || ''; };
    bind(box, err);
  });
  const cooldown = (btn) => {
    let n = 60; btn.disabled = true; clearInterval(timer);
    const tick = () => { btn.textContent = n > 0 ? `Reenviar en ${n} s` : 'Reenviar código'; if (n-- <= 0) { btn.disabled = false; clearInterval(timer); } };
    tick(); timer = setInterval(tick, 1000);
  };
  const first = () => show(step1(), (box, err) => {
    box.querySelector('#lgGoogle').onclick = () => signInGoogle().catch((e) => err(authErr(e)));
    const inp = box.querySelector('#lgEmail');
    const send = async () => {
      email = inp.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err('Escribe un correo válido, por ejemplo nombre@correo.cl'); inp.focus(); return; }
      const b = box.querySelector('#lgSend'); b.disabled = true; b.textContent = 'Enviando…'; err('');
      try { await sendEmailCode(email); second(); }
      catch (e) { err(authErr(e)); b.disabled = false; b.textContent = 'Enviarme un código'; }
    };
    box.querySelector('#lgSend').onclick = send;
    inp.onkeydown = (e) => { if (e.key === 'Enter') send(); };
    inp.oninput = () => err('');
  });
  const second = () => show(step2(), (box, err) => {
    const inp = box.querySelector('#lgCode'); setTimeout(() => inp.focus(), 60);
    cooldown(box.querySelector('#lgResend'));
    const verify = async () => {
      const code = inp.value.replace(/\D/g, '');
      if (code.length !== 6) { err('El código tiene 6 dígitos.'); inp.focus(); return; }
      const b = box.querySelector('#lgVerify'); b.disabled = true; b.textContent = 'Entrando…'; err('');
      try { await verifyEmailCode(email, code); clearInterval(timer); closeSheet(); toast('Entraste a AndesChess'); }
      catch (e) { err(authErr(e)); b.disabled = false; b.textContent = 'Entrar'; }
    };
    box.querySelector('#lgVerify').onclick = verify;
    inp.oninput = () => { err(''); inp.value = inp.value.replace(/\D/g, '').slice(0, 6); if (inp.value.length === 6) verify(); };
    box.querySelector('#lgResend').onclick = async (e) => {
      try { await sendEmailCode(email); toast('Te enviamos otro código'); cooldown(e.currentTarget); } catch (x) { err(authErr(x)); }
    };
    box.querySelector('#lgBack').onclick = () => { clearInterval(timer); first(); };
  });
  first();
}

// Navegación: 5 secciones abajo; Entrenar y Yo tienen sub-pantallas (tab-*, con data-parent)
const NAV_DEFAULT = { train: 'train', me: 'profile' };
const LAST_SUB = {};
const TAB_HOOKS = {
  history: () => renderHistory(),
  masters: () => renderMasters(),
  profile: () => { renderStats(); renderAccount(); },
  online: () => { try { toggleBotSetup(isDesktop()); renderPlayBoard(); } catch {} refreshInbox(); if (loggedIn() && !SEEK) seekCountsText().then((t) => { $('#seekInfo').textContent = t; }); },
  friends: () => refreshInbox(),
};
function goTab(name, quiet) {
  if (name === 'study' || name === 'trainhub') { setTrainSeg(name === 'study' ? 'study' : 'train'); name = 'train'; }
  name = NAV_DEFAULT[name] && !document.getElementById('tab-' + name)?.dataset.parent ? NAV_DEFAULT[name] : name;
  const tab = document.getElementById('tab-' + name);
  if (!tab) return;
  const parent = tab.dataset.parent || name;
  LAST_SUB[parent] = name;
  $$('.bottomnav button').forEach((x) => x.classList.toggle('active', x.dataset.tab === parent));
  $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
  $$('.mesub button').forEach((x) => x.classList.toggle('on', x.dataset.open === name));
  document.querySelector('.tabs-body')?.scrollTo?.(0, 0);
  const onlineCtx = parent === 'online' || parent === 'friends';
  const noCtx = parent === 'community';
  $('#chipBot').classList.toggle('hidden', parent === 'friends' || noCtx);
  $('#chipOnline').classList.toggle('hidden', !onlineCtx || noCtx);
  $('#pawnFab')?.classList.toggle('hidden', name !== 'play');
  if (!quiet) TAB_HOOKS[name]?.();
}
$$('.bottomnav button').forEach((b) => b.onclick = () => {
  const p = b.dataset.tab;
  // tocar la sección activa vuelve a su pantalla principal; si no, retoma la última sub-pantalla
  const cur = $('.bottomnav button.active')?.dataset.tab;
  goTab(cur === p ? (NAV_DEFAULT[p] || p) : (LAST_SUB[p] || NAV_DEFAULT[p] || p));
});
document.addEventListener('click', (e) => { const o = e.target.closest('[data-open]'); if (o) goTab(o.dataset.open); });

$('#nameInput').onchange = (e) => { state.name = e.target.value.trim().slice(0, 20) || 'Jugador'; save(); };
function resetLocalData() {
  if (!confirm('¿Borrar el historial y el rating guardados en este teléfono? (Tu cuenta en la nube no se toca)')) return;
  state.games = [];
  for (const p of ['bot', 'online']) state.ratings[p] = { r: 1200, games: 0, w: 0, d: 0, l: 0 };
  state.ratings.botc = {};
  save(); renderHome(); toast('Datos locales borrados');
};

// ================================================================ tablero de juego
function initBoard() {
  if (cg) return;
  cg = Chessground($('#board'), {
    animation: { enabled: P.anim > 0, duration: P.anim },
    highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: P.dests, events: { after: onUserMove } },
    premovable: { enabled: true },
    draggable: { showGhost: true },
    drawable: { enabled: true },
  });
}
function dests(chess) {
  const d = new Map();
  for (const m of chess.moves({ verbose: true })) { if (!d.has(m.from)) d.set(m.from, []); d.get(m.from).push(m.to); }
  return d;
}
const colorName = (c) => (c === 'w' ? 'white' : 'black');

const KOTH_HL = new Map(['d4', 'e4', 'd5', 'e5'].map((q) => [q, 'hill']));
function syncBoard() {
  const c = G.chess;
  const mover = G.mode === 'local' ? c.turn() : G.myColor;
  if (G.mode === 'local' && G.rotate && !G.over) G.flipped = c.turn() === 'b';
  const myTurn = c.turn() === mover && !G.over && !G.pending && !G.spectator;
  const hist = c.history({ verbose: true });
  const last = hist.length ? [hist.at(-1).from, hist.at(-1).to] : undefined;
  cg.set({
    fen: c.fen(),
    orientation: colorName(G.flipped ? (G.myColor === 'w' ? 'b' : 'w') : G.myColor),
    turnColor: colorName(c.turn()),
    lastMove: last,
    check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: G.over ? undefined : colorName(mover), dests: myTurn ? dests(c) : new Map() },
    premovable: { enabled: P.premove && !G.over && G.mode !== 'local' && !G.spectator && !G.coach },
    highlight: { lastMove: true, check: true, custom: G.variant === 'koth' ? KOTH_HL : undefined },
  });
  if (myTurn) cg.playPremove();
}

function renderPlayers() {
  const myC = G.myColor, opC = myC === 'w' ? 'b' : 'w';
  const top = G.flipped ? myC : opC, bot = G.flipped ? opC : myC;
  const info = (col) => (G.names ? { name: G.names[col] } : col === myC ? { name: myName(), rating: G.myRating } : G.opp);
  const mat = material(G.chess);
  for (const [el, col] of [[$('#pTop'), top], [$('#pBottom'), bot]]) {
    const p = info(col);
    el.querySelector('.pname').innerHTML = `${esc(p.name)} <small>${p.rating ? '(' + p.rating + ')' : ''}</small>`;
    const ck = G.variant === '3check' ? G.chess.checksGiven() : null;
    el.querySelector('.pmat').innerHTML = (ck ? `<span class="ckc">${'✚'.repeat(ck[col])}${'·'.repeat(3 - ck[col])}</span> ` : '') + mat.captured[col].map((t) => GLYPH[t]).join('') + (mat.adv[col] > 0 ? `<b>+${mat.adv[col]}</b>` : '');
    el.dataset.color = col;
  }
  renderClocks();
}

function material(chess) {
  const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const cnt = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) for (const sq of row) if (sq && sq.type !== 'k') cnt[sq.color][sq.type]++;
  const captured = { w: [], b: [] };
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
  let h = '';
  sans.forEach((s, i) => {
    if (i % 2 === 0) h += `<span class="n">${i / 2 + 1}.</span>`;
    h += `<span class="${i === sans.length - 1 ? 'cur' : ''}">${fig(s)}</span>`;
  });
  const el = $('#moveStrip');
  el.innerHTML = h || `<span class="n empty">${G.practice ? 'Práctica de apertura' : G.openingLabel ? `El bot juega ${esc(G.openingLabel)}` : 'Las jugadas aparecerán aquí'}</span>`;
  el.scrollLeft = el.scrollWidth; el.scrollTop = el.scrollHeight;
}

// ================================================================ reloj
// Reloj con hora local (Date.now). En online, la hora de la última jugada viene del servidor.
function liveClock(col) {
  if (!G.clock) return null;
  let t = G.clock[col];
  if (!G.over && G.running && G.chess.turn() === col && G.turnStart) t -= Date.now() - G.turnStart;
  return t;
}
function corrLeft() { return G.corrDays ? G.turnStart + G.corrDays * DAY - Date.now() : null; }

function renderClocks() {
  for (const el of [$('#pTop'), $('#pBottom')]) {
    const col = el.dataset.color;
    const ck = el.querySelector('.clock');
    if (G.corrDays) {
      const mine = G.chess.turn() === col && !G.over;
      ck.textContent = mine ? fmtLeft(corrLeft()) : '';
      ck.classList.toggle('run', mine);
      ck.classList.toggle('low', mine && corrLeft() < 6 * 3600000);
      continue;
    }
    if (!G.clock) { ck.textContent = ''; continue; }
    const t = liveClock(col);
    ck.textContent = fmtClock(t);
    ck.classList.toggle('run', !G.over && G.running && G.chess.turn() === col);
    ck.classList.toggle('low', t < 20000 && !G.over);
  }
}
function startTicker() {
  clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    if (!G || G.over) return;
    renderClocks();
    const turn = G.chess.turn();
    if (G.corrDays) {
      const exp = corrLeft() <= 0 && turn !== G.myColor;
      $('#claimBar').classList.toggle('hidden', !exp);
      return;
    }
    if (!G.clock || !G.running) return;
    if (liveClock(turn) <= 0) onFlag(turn);
  }, 100);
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
function onFlag(col) {
  const other = col === 'w' ? 'b' : 'w';
  const insufficient = !canMate(G.chess, other);
  const result = insufficient ? '1/2-1/2' : (col === 'w' ? '0-1' : '1-0');
  if (G.mode === 'bot' || G.mode === 'local') {
    G.clock[col] = 0;
    endLocal(result, insufficient ? 'Tiempo agotado y material insuficiente' : 'Tiempo agotado');
    return;
  }
  // online: el servidor verifica el tiempo; cualquiera de los dos puede reclamar
  if (G.claiming || Date.now() < (G.nextClaim || 0)) return;
  G.claiming = true;
  rpc('finish_game', { p_game: G.gameId, p_result: insufficient ? '1/2-1/2' : result, p_reason: 'time' })
    .then(applyRow)
    .catch(() => { G.nextClaim = Date.now() + 400; })
    .finally(() => { if (G) G.claiming = false; });
}

// ================================================================ partida (común)
function setupGame(o) {
  G = {
    mode: o.mode, chess: o.variant ? new VChess(o.variant, o.fen) : new Chess(o.fen || undefined), variant: o.variant || null, myColor: o.myColor, tcId: o.tc || 'none', startFen: o.fen || null,
    names: o.names || null, rotate: !!o.rotate, faceToFace: !!o.faceToFace, drill: o.drill || null, blind: !!o.blind, peeks: 0,
    clock: null, running: false, turnStart: Date.now(), corrDays: null,
    opp: o.opp, myRating: o.myRating, levelId: o.levelId, gameId: o.gameId || uid(), startedAt: o.startedAt || Date.now(),
    over: false, flipped: false, practice: !!o.practice, startSans: o.startSans || [],
    opening: o.opening || null, bookLines: o.bookLines || null, inBook: !!(o.bookLines && o.bookLines.length), bookPlayed: 0,
    coach: !!o.coach && o.mode === 'bot' && !o.variant && !o.blind && !o.drill,
  };
  for (const s of o.sans || []) G.chess.move(s);
  const tc = parseTc(G.tcId);
  if (tc && tc.corr) G.corrDays = tc.corr;
  else if (tc) { G.tc = tc; G.clock = o.clock ? { ...o.clock } : { w: tc.base, b: tc.base }; }
  show('game');
  initBoard();
  $('#game').classList.toggle('facetoface', G.mode === 'local' && G.faceToFace);
  $('#board').classList.toggle('blind', G.blind);
  $('#peekBtn').classList.toggle('hidden', !G.blind);
  $('#peekBtn').innerHTML = ico('eye') + ' Mirar';
  $('#drillBar').classList.add('hidden');
  coachReset();
  $('#drawBtn').classList.toggle('hidden', G.mode === 'bot');
  $('#drawBtn').textContent = G.mode === 'local' ? '½ Tablas' : '½ Tablas';
  $('#drawOffer').classList.add('hidden');
  $('#claimBar').classList.add('hidden');
  $('#endModal').classList.add('hidden');
  $('#resignBtn').disabled = false;
  $('#resignBtn').innerHTML = ico('flag') + '<span>Rendirse</span>';
  syncBoard(); renderPlayers(); renderMoves();
  startTicker();
}

function onUserMove(from, to) {
  const piece = G.chess.get(from);
  if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) {
    if (P.autoQueen) { userMove(from + to + 'q'); return; }
    askPromotion(piece.color).then((p) => { if (!p) { syncBoard(); return; } userMove(from + to + p); });
    return;
  }
  userMove(from + to);
}
function askPromotion(color) {
  return new Promise((resolve) => {
    const el = $('#promo');
    const g = color === 'w' ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' };
    el.innerHTML = Object.entries(g).map(([k, v]) => `<button data-p="${k}">${v}</button>`).join('');
    el.classList.remove('hidden');
    el.onclick = (e) => { const b = e.target.closest('button'); el.classList.add('hidden'); resolve(b ? b.dataset.p : null); };
  });
}
function userMove(uci) { if (G.mode === 'bot' || G.mode === 'local') botGameMove(uci, true); else onlineUserMove(uci); }

function gameOverReason(c) {
  const v = c.variantEnd?.(); if (v) return v;
  if (!c.isGameOver()) return null;
  if (c.isCheckmate()) return { reason: 'mate', result: c.turn() === 'w' ? '0-1' : '1-0' };
  if (c.isStalemate()) return { reason: 'stalemate', result: '1/2-1/2' };
  if (c.isThreefoldRepetition()) return { reason: 'repetition', result: '1/2-1/2' };
  if (c.isInsufficientMaterial()) return { reason: 'insufficient', result: '1/2-1/2' };
  return { reason: 'fifty', result: '1/2-1/2' };
}

// ================================================================ vs bot
async function startBotGame(color, levelId, tcId, extra = {}) {
  if (color === 'r') color = Math.random() < 0.5 ? 'w' : 'b';
  if (extra.coach) tcId = 'none';
  const lv = LEVELS.find((l) => l.id === levelId);
  if (extra.opening && !extra.bookLines) {
    const d = await loadBook().catch(() => null);
    if (d) { extra.bookLines = linesFor(d, extra.opening); extra.openingLabel = bookEs(d, extra.opening.name || extra.opening.fam); }
  }
  getEngine().newGame();
  setupGame({ mode: 'bot', myColor: color, tc: tcId, opp: { name: 'Bot ' + lv.name, rating: lv.elo }, levelId, myRating: ratings().bot[tcCat(tcId)].r, ...extra });
  G.openingLabel = extra.openingLabel || null;
  renderMoves();
  // con apertura elegida, la línea principal se juega sola al empezar
  if (extra.opening && extra.bookLines && extra.bookLines.length && !(extra.sans && extra.sans.length)) {
    const line = mainLine(extra.bookLines, extra.opening.name || extra.opening.fam);
    const gid = G.gameId;
    if (line.length) await autoplay(line);
    if (!G || G.gameId !== gid) return;
  }
  persist();
  beginBotTurn();
}
async function autoplay(line) {
  const gid = G.gameId;
  G.pending = true; syncBoard();
  await new Promise((r) => setTimeout(r, 400));
  for (const san of line) {
    if (!G || G.gameId !== gid) return;
    let m;
    try { m = G.chess.move(san); } catch { break; }
    moveSound(m, G.chess);
    syncBoard(); renderMoves();
    await new Promise((r) => setTimeout(r, 330));
  }
  if (!G || G.gameId !== gid) return;
  G.startSans = G.chess.history();
  G.pending = false;
  syncBoard(); renderPlayers();
}

function beginBotTurn() {
  G.running = !!G.clock && G.chess.history().length > G.startSans.length;
  G.turnStart = Date.now();
  renderClocks();
  if (!G.over && G.mode === 'bot' && G.chess.turn() !== G.myColor) runBot();
}
function persist() {
  if (!G || G.mode !== 'bot') return;
  if (G.over) { setSession('current', null); return; }
  setSession('current', {
    mode: 'bot', myColor: G.myColor, tc: G.tcId, opp: G.opp, levelId: G.levelId, gameId: G.gameId, startedAt: G.startedAt,
    sans: G.chess.history(), clock: G.clock ? { w: liveClock('w'), b: liveClock('b') } : null, practice: G.practice, startSans: G.startSans, over: false,
    opening: G.opening, inBook: G.inBook, bookPlayed: G.bookPlayed, fen: G.startFen, drill: G.drill, blind: G.blind, variant: G.variant, coach: G.coach,
  });
}
window.addEventListener('pagehide', persist);
document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });

function botGameMove(uci, byMe) {
  if (!G || G.over) return;
  const c = G.chess, mover = c.turn(), fenBefore = c.fen();
  let m;
  try { m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' }); } catch { syncBoard(); return; }
  if (G.clock && G.running) G.clock[mover] += G.tc.inc - (Date.now() - G.turnStart);
  moveSound(m, c);
  syncBoard(); renderPlayers(); renderMoves();
  if (!byMe) vibrate(15);
  const end = gameOverReason(c);
  if (end) { endLocal(end.result, REASONS[end.reason]); return; }
  if (G.drill && byMe) {
    G.myMoves = (G.myMoves || 0) + 1;
    if (G.drill.goal === 'promote' && m.promotion) { endLocal(G.myColor === 'w' ? '1-0' : '0-1', 'Coronaste'); return; }
    if (G.drill.goal === 'draw' && G.myMoves >= G.drill.hold) { endLocal('1/2-1/2', `Aguantaste ${G.drill.hold} jugadas`); return; }
    renderDrillBar();
  }
  persist();
  if (G.coach) {
    if (byMe) { coachAfterMine(m, fenBefore); return; }
    coachAfterBot(m, fenBefore);
  }
  beginBotTurn();
}

let botBusy = false;
async function runBot() {
  if (botBusy) return;
  botBusy = true;
  const gid = G.gameId;
  try {
    const eng = getEngine();
    const lv = LEVELS.find((l) => l.id === G.levelId);
    if (G.inBook && G.bookLines) {
      const san = bookMove(G.bookLines, G.chess.history());
      if (san) {
        await new Promise((r) => setTimeout(r, 450 + Math.random() * 500));
        if (!G || G.gameId !== gid || G.over) return;
        const m = new Chess(G.chess.fen()).move(san);
        G.bookPlayed++;
        botGameMove(m.from + m.to + (m.promotion || ''), false);
        return;
      }
      G.inBook = false;
      toast(G.bookPlayed ? 'Terminó la línea de apertura: desde aquí el bot piensa por su cuenta' : 'Te saliste de la apertura elegida: el bot sigue por su cuenta', 3200);
    }
    if (G._cfgLevel !== lv.id) { await configureLevel(eng, lv); G._cfgLevel = lv.id; }
    const want960 = G.variant === '960';
    if (eng._c960 !== want960) { await eng.configure({ UCI_Chess960: want960 }); eng._c960 = want960; }
    const uci = await botMove(eng, G.chess, lv, G.clock ? liveClock(G.chess.turn()) : null);
    if (!G || G.gameId !== gid || G.over) return;
    if (uci) botGameMove(uci, false);
  } catch (e) { console.error(e); toast('Error del motor: ' + errMsg(e)); }
  finally { botBusy = false; }
}

// ================================================================ entrenador (vs bot)
// Con el entrenador, el bot explica cada jugada que hace, te detiene cuando te equivocas (con la razón y la
// mejor jugada) y responde: pista, qué está en peligro, planes y quién va mejor. Todo sale de Stockfish y de las
// reglas: no hay texto generado por IA. Usa un motor aparte, a toda fuerza, para no mezclarse con el nivel del bot.
let teachEngine = null;
const getTeachEngine = () => (teachEngine ||= new Engine());
const TEACH_GO = 'go depth 12 movetime 600';
const TEACH_EV = new Map();
function teachEval(fen, go = TEACH_GO) {
  const key = fen + '|' + go;
  if (TEACH_EV.has(key)) return TEACH_EV.get(key);
  const p = (async () => {
    const c = new Chess(fen);
    if (c.isGameOver()) return { cpW: c.isCheckmate() ? (c.turn() === 'w' ? -10000 : 10000) : 0, mate: c.isCheckmate() ? 0 : null, best: null, pv: [] };
    const eng = getTeachEngine();
    if (!eng._full) { await eng.configure({ UCI_LimitStrength: false, 'Skill Level': 20 }); eng._full = true; }
    const r = await eng.search(fen, go);
    return { cpW: toWhiteCp(r.score, c.turn()), mate: r.score.mate != null ? (c.turn() === 'w' ? r.score.mate : -r.score.mate) : null, best: r.best, pv: r.pv || [] };
  })();
  TEACH_EV.set(key, p);
  p.catch(() => TEACH_EV.delete(key));
  if (TEACH_EV.size > 500) TEACH_EV.delete(TEACH_EV.keys().next().value);
  return p;
}
const sanOfUci = (fen, u) => { try { return new Chess(fen).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { return null; } };
const plyNum = (fen) => { const f = fen.split(' '); return `${f[5]}${f[1] === 'w' ? '.' : '...'}`; };
const NAME_ES = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const ART_ES = { p: 'el', n: 'el', b: 'el', r: 'la', q: 'la', k: 'el' };

function coachReset() {
  const on = !!(G && G.coach);
  $('#coachBox').classList.toggle('hidden', !on);
  $('#game').classList.toggle('coach', on);
  $('#coachAct').innerHTML = '';
  if (!on) return;
  G.coachHint = 0; G.coachNote = '';
  const mine = G.chess.turn() === G.myColor;
  coachSay(mine ? 'Soy tu entrenador. Juega tranquilo: si te equivocas te aviso antes de que el bot responda. Pídeme ayuda con los botones.' : 'Soy tu entrenador. Te explico cada jugada mía y te aviso si te equivocas.');
}
function coachSay(html, act = '') {
  $('#coachMsg').innerHTML = html;
  $('#coachAct').innerHTML = act;
  $('#coachBox').classList.toggle('stop', !!(G && G.coachHold));
}
function coachShapes(shapes) { try { cg.setAutoShapes(shapes || []); } catch {} }

async function coachAfterMine(m, fenB) {
  const gid = G.gameId, fenA = G.chess.fen();
  G.coachWait = true; G.coachHint = 0;
  coachShapes([]);
  coachSay('<span class="muted">Mirando tu jugada…</span>');
  let evB, evA;
  try { [evB, evA] = await Promise.all([teachEval(fenB), teachEval(fenA)]); } catch (e) { console.error(e); }
  if (!G || G.gameId !== gid || G.over) return;
  if (!evB || !evA) { G.coachWait = false; G.coachNote = ''; beginBotTurn(); return; }
  const uci = m.from + m.to + (m.promotion || '');
  const loss = moveLoss(evB, evA, m.color);
  const best = evB.best ? sanOfUci(fenB, evB.best) : null;
  if (loss >= 15 && evB.best !== uci) {
    G.coachHold = { fenB, m, evB, evA };
    const why = explainOne(fenB, m.san, evB, evA, G.myColor, fig) || (best ? `Mejor era <b>${fig(best.san)}</b>.` : '');
    coachSay(`<div class="coach-stop">${ico('help')} Espera. Mira otra vez <b>${plyNum(fenB)} ${fig(m.san)}</b></div><p>${why}</p>`,
      `<button class="btn small primary" id="coachUndo">Retroceder</button><button class="btn small" id="coachGo">Seguir igual</button><button class="btn small" id="coachShow">Mostrar en el tablero</button>`);
    $('#coachUndo').onclick = coachUndo;
    $('#coachGo').onclick = () => { if (!G || !G.coachHold) return; G.coachHold = null; G.coachWait = false; coachShapes([]); G.coachNote = `Seguiste con ${fig(m.san)}.`; coachSay('<span class="muted">Sigue la partida…</span>'); beginBotTurn(); };
    $('#coachShow').onclick = () => {
      const sh = [];
      if (evA.best) sh.push({ orig: evA.best.slice(0, 2), dest: evA.best.slice(2, 4), brush: 'red' });
      if (evB.best) sh.push({ orig: evB.best.slice(0, 2), dest: evB.best.slice(2, 4), brush: 'green' });
      coachShapes(sh);
      $('#coachShow').insertAdjacentHTML('afterend', '<span class="small muted coachlegend">Rojo: la respuesta del rival. Verde: lo mejor.</span>');
      $('#coachShow').remove();
    };
    vibrate(40);
    return;
  }
  G.coachNote = evB.best === uci || loss < 2 ? `${ico('trophy')} <b>${fig(m.san)}</b>: buena jugada.`
    : loss >= 8 && best ? `<b>${fig(m.san)}</b> sirve, pero <b>${fig(best.san)}</b> era más precisa.` : '';
  G.coachWait = false;
  beginBotTurn();
}
function coachUndo() {
  if (!G || !G.coachHold || G.over) return;
  G.chess.undo();
  G.coachHold = null; G.coachWait = false; G.coachHint = 0;
  coachShapes([]);
  syncBoard(); renderPlayers(); renderMoves(); persist();
  coachSay('Busca otra jugada. Si quieres, pídeme una pista.');
}
function coachAfterBot(m, fenB) {
  coachShapes([]);
  G.coachHint = 0;
  const desc = describeMove(fenB, m.san, G.chess.history().length - 1);
  coachSay(`${G.coachNote ? `<div class="small coachnote">${G.coachNote}</div>` : ''}<div class="coach-said">Jugué <b>${fig(m.san)}</b>.</div><p>${desc}</p>`);
  G.coachNote = '';
  if (!G.chess.isGameOver()) teachEval(G.chess.fen()).catch(() => {}); // deja lista la ayuda
}

async function coachHelp(kind) {
  if (!G || !G.coach || G.over) return;
  const gid = G.gameId, fen = G.chess.fen(), myTurn = G.chess.turn() === G.myColor && !G.coachHold;
  if (kind === 'hint') {
    if (!myTurn) { toast('Espera tu turno para pedir una pista'); return; }
    coachSay('<span class="muted">Pensando…</span>');
    const ev = await teachEval(fen).catch(() => null);
    if (!G || G.gameId !== gid || G.chess.fen() !== fen || !ev || !ev.best) return;
    const mv = sanOfUci(fen, ev.best);
    G.coachHint = (G.coachHint || 0) + 1;
    if (G.coachHint === 1) {
      coachShapes([{ orig: mv.from, brush: 'green' }]);
      coachSay(`Mira ${ART_ES[mv.piece]} ${NAME_ES[mv.piece]} de ${mv.from}. ¿Adónde lo llevarías?`, '<button class="btn small" id="coachMore">Otra pista</button>');
      $('#coachMore').onclick = () => coachHelp('hint');
    } else {
      coachShapes([{ orig: mv.from, dest: mv.to, brush: 'green' }]);
      coachSay(`La mejor es <b>${fig(mv.san)}</b>. ${describeMove(fen, mv.san, G.chess.history().length)}`);
    }
    return;
  }
  if (kind === 'danger') {
    const d = dangerText(fen, G.myColor);
    const sh = [...d.squares.mine.map((q) => ({ orig: q, brush: 'red' })), ...d.squares.theirs.map((q) => ({ orig: q, brush: 'green' }))];
    let threat = '';
    if (myTurn) {
      const pf = passFen(fen);
      const ev = pf ? await teachEval(pf, 'go depth 10 movetime 300').catch(() => null) : null;
      if (!G || G.gameId !== gid || G.chess.fen() !== fen) return;
      const now = await teachEval(fen).catch(() => null);
      if (ev && ev.best && now) {
        const t = sanOfUci(pf, ev.best);
        // amenaza real: si pudiera jugar dos veces seguidas, el rival mejora al menos 1,5 peones (o da mate)
        const gainOpp = G.myColor === 'w' ? now.cpW - ev.cpW : ev.cpW - now.cpW;
        if (t && (gainOpp >= 150 || (ev.mate != null && ev.mate !== 0 && (ev.mate > 0) !== (G.myColor === 'w')))) {
          threat = `Tu rival amenaza <b>${fig(t.san)}</b>: ${describeMove(pf, t.san).replace(/^./, (x) => x.toLowerCase())}`;
          sh.push({ orig: t.from, dest: t.to, brush: 'red' });
        }
      }
    }
    coachShapes(sh);
    coachSay([threat, d.text].filter(Boolean).join(' ') || 'Ahora no hay nada colgando ni amenazas directas. Antes de mover, revisa los jaques y capturas del rival.');
    return;
  }
  if (kind === 'plans') {
    const goals = openingGoals(fen, G.myColor);
    const ply = G.chess.history().length;
    if (ply < 24 && goals.some((g) => !g.done)) {
      coachShapes([]);
      coachSay(`<b>Tus objetivos en la apertura</b><ol class="goals">${goals.map((g) => `<li class="${g.done ? 'done' : ''}"><b>${g.t}</b>${g.done ? ' ✓' : g.left > 1 ? ` · faltan ${g.left}` : ''}<div class="small muted">${g.why}</div></li>`).join('')}</ol>`);
      return;
    }
    coachSay('<span class="muted">Pensando en un plan…</span>');
    const ev = await teachEval(fen, 'go depth 14 movetime 900').catch(() => null);
    if (!G || G.gameId !== gid || G.chess.fen() !== fen || !ev || !ev.pv.length) return;
    const c = new Chess(fen), steps = [], arrows = [];
    for (let i = 0; i < ev.pv.length && steps.length < 3; i++) {
      const u = ev.pv[i];
      let mv; try { mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
      if (mv.color === G.myColor) { steps.push(mv.san); arrows.push({ orig: mv.from, dest: mv.to, brush: steps.length === 1 ? 'green' : 'paleGreen' }); }
    }
    const who = G.chess.turn() === G.myColor ? '' : 'Después de la respuesta del bot, ';
    coachShapes(arrows);
    coachSay(`${who}${who ? 'u' : 'U'}n plan posible: <b>${steps.map(fig).join(', ')}</b>. ${steps[0] ? describeMove(fen, steps[0]) : ''}`);
    return;
  }
  if (kind === 'eval') {
    const ev = await teachEval(fen).catch(() => null);
    if (!G || G.gameId !== gid || !ev) return;
    coachSay(evalWords(ev.cpW, ev.mate, G.myColor));
  }
}
$('#coachBox').addEventListener('click', (e) => { const b = e.target.closest('[data-coach]'); if (b) coachHelp(b.dataset.coach); });

async function endLocal(result, reason) {
  if (G.over) return;
  if (G.clock && G.running) { const col = G.chess.turn(); G.clock[col] = Math.max(0, G.clock[col] - (Date.now() - G.turnStart)); }
  G.over = true; G.running = false; G.result = result; G.reason = reason;
  cg.set({ movable: { color: undefined, dests: new Map() } }); cg.cancelPremove();
  renderClocks();
  $('#resignBtn').disabled = true;
  setSession('current', null);
  const myScore = result === '1/2-1/2' ? 0.5 : ((result === '1-0') === (G.myColor === 'w') ? 1 : 0);
  const sans = G.chess.history();
  if (G.drill) { endDrill(myScore, reason); return; }
  if (G.mode === 'local') { endTwoPlayers(result, reason, sans); return; }
  if (G.variant) {
    const rec = { id: G.gameId, date: G.startedAt, mode: 'bot', myColor: G.myColor, opp: G.opp, levelId: G.levelId, tc: G.tcId,
      result, reason, myScore, delta: 0, rated: false, practice: true, sans, variant: G.variant, startFen: G.startFen };
    rec.pgn = buildPgn(rec);
    addGame(rec);
    showEnd(myScore, reason, `<span class="muted">${VARIANTS[G.variant].name}: no afecta tu rating</span>`, rec);
    G.record = rec;
    return;
  }
  const rated = !G.practice && !G.coach && (sans.length >= 4 || reason === REASONS.mate);
  const opening = await classify(sans).catch(() => null);
  const rec = {
    id: G.gameId, date: G.startedAt, mode: 'bot', myColor: G.myColor, opp: G.opp, levelId: G.levelId, tc: G.tcId,
    result, reason, myScore, delta: 0, ratingBefore: G.myRating, rated, sans, practice: G.practice,
    opening: opening ? opening.name : null, eco: opening ? opening.eco : null, botOpening: G.openingLabel || null,
  };
  rec.pgn = buildPgn(rec);
  let deltaTxt;
  if (G.practice) deltaTxt = '<span class="muted">Práctica: no afecta tu rating</span>';
  else if (G.coach) deltaTxt = '<span class="muted">Con entrenador: no afecta tu rating</span>';
  else if (!rated) deltaTxt = '<span class="muted">Partida sin rating (muy corta)</span>';
  if (loggedIn() && !G.practice && !G.coach) {
    showEnd(myScore, reason, deltaTxt || '<span class="muted">Guardando en tu cuenta…</span>', rec);
    try {
      const row = await rpc('record_bot_game', {
        p_sans: sans, p_result: result, p_reason: reason, p_color: G.myColor, p_level: G.levelId,
        p_level_elo: G.opp.rating, p_tc: G.tcId, p_opening_eco: rec.eco, p_opening_name: rec.opening, p_pgn: rec.pgn, p_client_id: G.gameId,
      });
      rec.delta = (G.myColor === 'w' ? row.white_delta : row.black_delta) || 0;
      rec.cloudId = row.id; rec.uploaded = true;
      await refreshProfile();
      if (rated) $('#endDelta').innerHTML = deltaHtml('bot', rec.delta, tcCat(G.tcId));
    } catch (e) {
      $('#endDelta').innerHTML = '<span class="muted">Sin conexión: la partida quedó en este teléfono.</span>';
    }
    addGame(rec);
  } else {
    if (rated && !G.practice) rec.delta = applyElo('bot', G.opp.rating, myScore, tcCat(G.tcId));
    addGame(rec);
    showEnd(myScore, reason, deltaTxt || deltaHtml('bot', rec.delta, tcCat(G.tcId)), rec);
  }
  G.record = rec;
  renderChips();
  window.dispatchEvent(new CustomEvent('jaque:game'));
}

function delta960(d) {
  return `Rating Chess960: ${cloud.profile?.r_960 ?? '–'} <span style="color:${d >= 0 ? 'var(--good)' : 'var(--bad-text)'}">(${d >= 0 ? '+' : ''}${d})</span>`;
}
function deltaHtml(pool, d, cat) {
  const r = (ratings()[pool][cat] || {}).r;
  return `Rating ${pool === 'bot' ? 'vs bot ' : ''}${catLabel(cat).toLowerCase()}: ${r} <span style="color:${d >= 0 ? 'var(--good)' : 'var(--bad-text)'}">(${d >= 0 ? '+' : ''}${d})</span>`;
}

function showEnd(myScore, reason, deltaTxt, rec) {
  beep(myScore === 1 ? 660 : myScore === 0 ? 200 : 400, 0.25, 'sine', 0.2);
  vibrate(myScore === 1 ? [30, 40, 30] : 60);
  $('#endTitle').textContent = myScore === 1 ? '¡Ganaste!' : myScore === 0 ? 'Perdiste' : 'Tablas';
  $('#endReason').textContent = reason;
  $('#endDelta').innerHTML = deltaTxt;
  $('#endAnalyze').textContent = rec && rec.variant ? 'Ver partida' : 'Analizar partida';
  $('#endRematchInfo').classList.add('hidden');
  $('#endRematch').classList.remove('hidden');
  $('#endRematch').textContent = G.practice ? 'Repetir línea' : 'Revancha';
  $('#endAnalyze').classList.remove('hidden');
  $('#endStory').classList.toggle('hidden', !(rec && !rec.variant && !rec.startFen && rec.sans && rec.sans.length >= 16 && G.mode !== 'local'));
  const bl = $('#endBlock');
  const canBlock = (G.mode === 'online' || G.mode === 'corr') && !G.spectator && G.opp?.id;
  bl.classList.toggle('hidden', !canBlock);
  if (canBlock) { bl.dataset.block = G.opp.id; bl.dataset.bname = G.opp.name; bl.innerHTML = `${ico('ban')} Bloquear a @${esc(G.opp.name)}`; }
  const pf = $('#endProfile');
  pf.classList.toggle('hidden', !canBlock);
  if (canBlock) pf.textContent = `Ver el perfil de @${G.opp.name}`;
  if (G.tournament) $('#endRematch').textContent = 'Volver al torneo';
  G.record = rec;
  setTimeout(() => { if (G && G.over) $('#endModal').classList.remove('hidden'); }, 350);
}

function buildPgn(rec) {
  if (rec.variant) {
    const me = myName(), opp = rec.opp.name;
    const d = new Date(rec.date);
    const H = { Event: `AndesChess ${VARIANTS[rec.variant].name}`, Site: 'AndesChess', Date: `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`,
      White: rec.names ? rec.names.w : rec.myColor === 'w' ? me : opp, Black: rec.names ? rec.names.b : rec.myColor === 'w' ? opp : me, Result: rec.result || '*',
      Variant: { '960': 'Chess960', koth: 'King of the Hill', '3check': 'Three-check' }[rec.variant] };
    if (rec.startFen) { H.SetUp = '1'; H.FEN = rec.startFen; }
    if (rec.reason) H.Termination = rec.reason;
    const body = rec.sans.map((x, i) => (i % 2 === 0 ? `${i / 2 + 1}. ` : '') + x).join(' ');
    return Object.entries(H).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n') + '\n\n' + body + ' ' + (rec.result || '*');
  }
  const c = new Chess();
  for (const s of rec.sans) c.move(s);
  const me = myName(), opp = rec.opp.name;
  const d = new Date(rec.date);
  const tc = parseTc(rec.tc);
  if (rec.names) { c.setHeader('White', rec.names.w); c.setHeader('Black', rec.names.b); }
  c.setHeader('Event', rec.mode === 'local' ? 'AndesChess dos jugadores' : rec.mode === 'bot' ? (rec.practice ? 'AndesChess práctica' : 'AndesChess vs computador') : rec.mode === 'corr' ? 'AndesChess correspondencia' : 'AndesChess online');
  c.setHeader('Site', 'AndesChess');
  c.setHeader('Date', `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`);
  if (!rec.names) { c.setHeader('White', rec.myColor === 'w' ? me : opp); c.setHeader('Black', rec.myColor === 'w' ? opp : me); }
  c.setHeader('Result', rec.result || '*');
  c.setHeader('WhiteElo', String(rec.myColor === 'w' ? (rec.ratingBefore || '?') : (rec.opp.rating || '?')));
  c.setHeader('BlackElo', String(rec.myColor === 'b' ? (rec.ratingBefore || '?') : (rec.opp.rating || '?')));
  c.setHeader('TimeControl', tc && tc.base ? `${tc.base / 1000}+${tc.inc / 1000}` : tc && tc.corr ? `1/${tc.corr * 86400}` : '-');
  if (rec.eco) c.setHeader('ECO', rec.eco);
  if (rec.opening) c.setHeader('Opening', rec.opening);
  if (rec.reason) c.setHeader('Termination', rec.reason);
  return c.pgn();
}

// ================================================================ online (Supabase)
async function loadProfiles(ids) {
  const need = [...new Set(ids.filter((x) => x && !PROFILES[x]))];
  if (need.length) for (const p of await rpc('get_profiles', { p_ids: need })) PROFILES[p.id] = p;
}

async function openOnlineGame(id) {
  if (!loggedIn()) { toast('Entra con tu cuenta'); return; }
  let row;
  try { row = await rpc('get_game', { p_id: id }); } catch (e) { toast(errMsg(e)); return; }
  if (!row) { toast('Partida no encontrada'); return; }
  await loadProfiles([row.white, row.black]);
  if (G && G.watch) G.watch.stop();
  if (G && G.chat) G.chat.stop();
  const me = cloud.user.id;
  const spectator = me !== row.white && me !== row.black;
  const myColor = row.black === me ? 'b' : 'w';
  const oppId = myColor === 'w' ? row.black : row.white;
  const op = PROFILES[oppId] || { username: '?' };
  const nm = (id, r) => `${PROFILES[id]?.username || '?'}${r ? ` (${r})` : ''}`;
  setupGame({
    mode: row.mode, myColor, tc: row.tc, opp: { name: op.username, rating: myColor === 'w' ? row.black_rating : row.white_rating, id: oppId },
    myRating: myColor === 'w' ? row.white_rating : row.black_rating, gameId: row.id, startedAt: Date.parse(row.created_at),
    names: spectator ? { w: nm(row.white, row.white_rating), b: nm(row.black, row.black_rating) } : null,
    variant: row.variant || undefined, fen: row.start_fen || undefined,
  });
  G.spectator = spectator;
  G.tournament = row.tournament_id || null;
  $('#resignBtn').classList.toggle('hidden', spectator);
  $('#drawBtn').classList.toggle('hidden', spectator);
  $('#spectBadge').classList.toggle('hidden', !spectator);
  G.row = null;
  G.watch = watchGame(row.id, applyRow, spectator ? 3000 : undefined);
  G.watch.seed(row);
  if (!spectator) {
    seenGames.add(row.id);
    setSession('lastOnline', row.id);
    startChat(row, oppId);
  } else $('#chatBar').classList.add('hidden');
}

// ---------------------------------------------------------------- chat en la partida
// deben coincidir con la lista del servidor (send_chat): son las únicas permitidas con rivales que no son amigos
const REACTIONS = ['👍', '😮', '😅', '🔥', '🤝', '😂', '😱', '👏', '🙏', '😎', '🤔', '😬', '👋', '♟️', '¡Buena!', 'Gracias', 'Buena partida', 'Uf…', 'Revancha?'];
function startChat(row, oppId) {
  const bar = $('#chatBar');
  const isFriend = FRIENDS.some((f) => f.id === oppId && f.status === 'accepted');
  bar.classList.remove('hidden');
  bar.innerHTML = `<button class="chatbtn" id="chatToggle" title="Reacciones" aria-label="Reacciones">${ico('chat')}</button><div class="chatopts hidden" id="chatOpts">
      ${REACTIONS.map((r) => `<button class="chatbtn" data-say="${esc(r)}">${esc(r)}</button>`).join('')}
      ${isFriend ? '<button class="chatbtn" data-say="__free">✎ Escribir</button>' : ''}</div>`;
  $('#chatToggle').onclick = () => $('#chatOpts').classList.toggle('hidden');
  bar.onclick = async (e) => {
    const b = e.target.closest('[data-say]'); if (!b || !G) return;
    let t = b.dataset.say;
    if (t === '__free') { t = (prompt('Mensaje (máx. 80 letras)') || '').trim().slice(0, 80); if (!t) return; }
    $('#chatOpts').classList.add('hidden');
    try { await rpc('send_chat', { p_game: G.gameId, p_text: t }); G.chat?.refresh(); } catch (err) { toast(errMsg(err)); }
  };
  const me = cloud.user.id;
  let first = true;
  G.chat = watchChat(row.id, (msgs) => {
    // al abrir, no repetir mensajes antiguos; solo los últimos 2 como contexto
    for (const m of (first ? msgs.slice(-2) : msgs)) chatBubble(m.user_id === me ? 'me' : 'opp', m.text, first);
    first = false;
  });
}
function chatBubble(who, text, quiet) {
  const host = $(who === 'me' ? '#pBottom' : '#pTop');
  if (!host) return;
  host.querySelector('.bubble')?.remove();
  const el = document.createElement('div');
  el.className = 'bubble ' + who; el.textContent = text;
  host.appendChild(el);
  if (!quiet && who === 'opp') beep(740, 0.05, 'sine', 0.08);
  setTimeout(() => el.remove(), 4500);
}

const freshChess = () => (G.variant ? new VChess(G.variant, G.startFen) : new Chess(G.startFen || undefined));
function applyRow(row) {
  if (!row || !G || G.gameId !== row.id) return;
  G.row = row;
  const local = G.chess.history();
  const srv = row.sans || [];
  const prefix = srv.every((s, i) => i >= local.length || local[i] === s) && local.every((s, i) => i >= srv.length || srv[i] === s);
  if (G.pending && srv.length < local.length && prefix) {
    // nuestra jugada aún viaja al servidor
  } else if (!prefix || srv.length < local.length) {
    G.chess = freshChess(); for (const s of srv) G.chess.move(s);
  } else if (srv.length > local.length) {
    for (let i = local.length; i < srv.length; i++) {
      const m = G.chess.move(srv[i]);
      if (i === srv.length - 1) { moveSound(m, G.chess); if (G.chess.turn() === G.myColor) vibrate(20); }
    }
  }
  // reloj según el servidor
  if (row.base_ms != null) {
    G.clock = { w: row.white_ms, b: row.black_ms };
    G.running = row.status === 'active' && srv.length >= 1;
  }
  G.turnStart = serverToLocal(row.last_move_at);
  // tablas / revancha
  const me = cloud.user.id;
  $('#drawOffer').classList.toggle('hidden', !(row.status === 'active' && row.draw_offer && row.draw_offer !== me));
  $('#resignBtn').innerHTML = srv.length < 2 && row.status === 'active' ? ico('x') + '<span>Anular</span>' : ico('flag') + '<span>Rendirse</span>';
  if (row.status === 'finished') {
    if (!G.over) endFromRow(row);
    const info = $('#endRematchInfo');
    if (row.rematch_game) { if (G.wantRematch || G.autoRematch) openOnlineGame(row.rematch_game); }
    else if (row.rematch_offer && row.rematch_offer !== me) {
      info.textContent = 'Tu rival quiere la revancha'; info.classList.remove('hidden');
      $('#endModal').classList.remove('hidden');
    }
  }
  syncBoard(); renderPlayers(); renderMoves();
}

async function onlineUserMove(uci) {
  if (G.over || G.pending) { syncBoard(); return; }
  const c = G.chess;
  let m;
  try { m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' }); } catch { syncBoard(); return; }
  const mover = m.color;
  if (G.clock && G.running) G.clock[mover] += (G.tc ? G.tc.inc : 0) - (Date.now() - G.turnStart);
  G.turnStart = Date.now(); G.running = !!G.clock && c.history().length >= 1;
  moveSound(m, c);
  G.pending = true;
  syncBoard(); renderPlayers(); renderMoves();
  $('#drawOffer').classList.add('hidden');
  const gid = G.gameId;
  try {
    // el servidor valida la jugada y detecta mate, ahogado y tablas
    const row = await callFn('jugar', { game: gid, ply: c.history().length, move: m.from + m.to + (m.promotion || '') });
    if (!G || G.gameId !== gid) return;
    G.pending = false;
    applyRow(row);
  } catch (e) {
    if (!G || G.gameId !== gid) return;
    G.pending = false;
    toast('No se pudo enviar la jugada: ' + errMsg(e));
    G.watch.refresh().then(() => { if (G && G.row) { G.chess = freshChess(); for (const s of G.row.sans) G.chess.move(s); syncBoard(); renderMoves(); } });
  }
}

async function finishOnline(reason, result) {
  if (G.finishing) return;
  G.finishing = true;
  try {
    const op = G.variant ? null : await classify(G.chess.history()).catch(() => null);
    const row = await rpc('finish_game', { p_game: G.gameId, p_result: result, p_reason: reason, p_opening_eco: op && op.eco, p_opening_name: op && op.name });
    applyRow(row);
  } catch (e) { toast(errMsg(e)); }
  finally { if (G) G.finishing = false; }
}

async function endFromRow(row) {
  G.over = true; G.running = false; G.result = row.result;
  if (G.spectator) {
    renderClocks(); syncBoard();
    toast(`Partida terminada: ${row.result.replace('1/2-1/2', '½–½')} · ${REASONS[row.reason] || row.reason}`, 5000);
    return;
  }
  cg.set({ movable: { color: undefined, dests: new Map() } }); cg.cancelPremove();
  $('#resignBtn').disabled = true;
  $('#drawOffer').classList.add('hidden');
  $('#claimBar').classList.add('hidden');
  renderClocks();
  const me = cloud.user.id;
  const myScore = row.result === '1/2-1/2' ? 0.5 : ((row.result === '1-0') === (G.myColor === 'w') ? 1 : 0);
  let reason = REASONS[row.reason] || row.reason;
  if (row.reason === 'resign') reason = myScore === 1 ? 'Tu rival abandonó' : 'Abandonaste';
  if (row.reason === 'time') reason = myScore === 1 ? 'Tu rival se quedó sin tiempo' : myScore === 0 ? 'Te quedaste sin tiempo' : 'Tiempo agotado sin material para ganar';
  const delta = G.myColor === 'w' ? row.white_delta : row.black_delta;
  await refreshProfile().catch(() => {});
  const rec = rowToRec(row);
  if (!row.variant && !row.opening_name && (row.sans || []).length >= 2) {
    const op = await classify(row.sans).catch(() => null);
    if (op) { rec.opening = op.name; rec.eco = op.eco; rpc('set_opening', { p_game: row.id, p_eco: op.eco, p_name: op.name }).catch(() => {}); }
  }
  showEnd(myScore, reason, row.rated && delta != null ? (row.variant ? delta960(delta) : deltaHtml('online', delta, tcCat(row.tc))) : '<span class="muted">Partida sin rating</span>', rec);
  renderChips();
  refreshInbox();
}

$('#resignBtn').onclick = () => {
  if (!G || G.over) return;
  if (G.mode === 'local') {
    const t = G.chess.turn();
    if (!confirmResign(`¿Se rinden las ${t === 'w' ? 'blancas' : 'negras'} (${G.names[t]})?`)) return;
    endLocal(t === 'w' ? '0-1' : '1-0', 'Abandono');
    return;
  }
  if (G.mode === 'bot') {
    if (!confirmResign(G.drill ? '¿Dejar este ejercicio?' : '¿Rendirte?')) return;
    endLocal(G.myColor === 'w' ? '0-1' : '1-0', 'Abandono');
    return;
  }
  const abort = G.chess.history().length < 2;
  if (!confirmResign(abort ? '¿Anular la partida? (sin rating)' : '¿Rendirte?')) return;
  finishOnline(abort ? 'abort' : 'resign', G.myColor === 'w' ? '0-1' : '1-0');
};
$('#flipBtn').onclick = () => { G.flipped = !G.flipped; syncBoard(); renderPlayers(); };
$('#exitBtn').onclick = () => {
  const back0 = G && G.drill ? 'endgames' : null;
  if (G && G.mode === 'bot' && !G.over && !G.drill) { persist(); G = null; clearInterval(tickTimer); }
  else if (G && (G.mode === 'local' || G.drill) && !G.over) { G = null; clearInterval(tickTimer); }
  const back = G && G.drill ? 'endgames' : G && G.tournament ? 'tournament' : null;
  if (G && G.watch) { G.watch.stop(); G.chat?.stop(); G = null; clearInterval(tickTimer); }
  $('#toast').classList.add('hidden');
  $('#endModal').classList.add('hidden');
  renderHome(); show('home');
  if (back || back0) goTab(back || back0);
  refreshInbox();
};
$('#drawBtn').onclick = async () => {
  if (G && !G.over && G.mode === 'local') { if (confirm('¿Tablas de mutuo acuerdo?')) endLocal('1/2-1/2', 'Tablas de mutuo acuerdo'); return; }
  if (!G || G.over || G.mode === 'bot') return;
  try { await rpc('offer_draw', { p_game: G.gameId }); toast('Ofreciste tablas'); G.watch.refresh(); } catch (e) { toast(errMsg(e)); }
};
$('#drawAccept').onclick = async () => { try { await rpc('answer_draw', { p_game: G.gameId, p_accept: true }); G.watch.refresh(); } catch (e) { toast(errMsg(e)); } };
$('#drawDecline').onclick = async () => { $('#drawOffer').classList.add('hidden'); try { await rpc('answer_draw', { p_game: G.gameId, p_accept: false }); } catch {} };
$('#claimBtn').onclick = () => finishOnline('time', G.myColor === 'w' ? '1-0' : '0-1');

$('#endClose').onclick = () => $('#endModal').classList.add('hidden');
$('#endHome').onclick = () => $('#exitBtn').onclick();
$('#endProfile').onclick = () => { const u = G && G.opp && G.opp.name; $('#exitBtn').onclick(); if (u) setTimeout(() => openProfile(u), 50); };
$('#endStory').onclick = () => { $('#endModal').classList.add('hidden'); if (G && G.record) openStory(G.record, 'list'); };
$('#endAnalyze').onclick = () => { $('#endModal').classList.add('hidden'); openAnalysis(G.record, 'game'); };
$('#endRematch').onclick = async () => {
  $('#endModal').classList.add('hidden');
  if (G.tournament) { const t = G.tournament; $('#endModal').classList.add('hidden'); G.watch?.stop(); G.chat?.stop(); G = null; clearInterval(tickTimer); show('home'); openTournament(t); return; }
  if (G.mode === 'local') { startTwoPlayers({ ...G.local, names: { w: G.names.b, b: G.names.w } }); return; }
  if (G.drill) { startDrill(G.drill); return; }
  if (G.mode === 'bot') {
    if (G.variant) startBotGame(G.myColor === 'w' ? 'b' : 'w', G.levelId, G.tcId, { variant: G.variant, fen: G.startFen });
    else if (G.practice) startBotGame(G.myColor, G.levelId, 'none', { practice: true, sans: G.startSans, startSans: G.startSans });
    else startBotGame(G.myColor === 'w' ? 'b' : 'w', G.levelId, G.tcId, { ...(G.opening ? { opening: G.opening, bookLines: G.bookLines, openingLabel: G.openingLabel } : {}), coach: G.coach });
    return;
  }
  try {
    G.wantRematch = true;
    const gid = await rpc('offer_rematch', { p_game: G.gameId });
    if (gid) openOnlineGame(gid); else toast('Revancha propuesta. Esperando a tu rival…');
  } catch (e) { toast(errMsg(e)); }
};
$('#startBot').onclick = () => { const s = state.lastSetup; startBotGame(s.color, s.level, s.tc, { ...(s.opening ? { opening: s.opening } : {}), coach: !!s.coach }); };
function coachSetupUi() {
  const on = !!state.lastSetup.coach;
  $('#coachChk').checked = on;
  const tc = $('#tcSeg'), lbl = tc.previousElementSibling;
  tc.classList.toggle('hidden', on);
  if (lbl && lbl.classList.contains('lbl')) lbl.classList.toggle('hidden', on);
}
const startCoachGame = () => { const s = state.lastSetup; startBotGame(s.color || 'w', s.level, 'none', { coach: true }); };
$('#homeCoach').onclick = startCoachGame;
$('#trainCoach').onclick = startCoachGame;
$$('#homeHub [data-ic]').forEach((b) => b.insertAdjacentHTML('afterbegin', ico(b.dataset.ic)));
$('#coachChk').onchange = () => { state.lastSetup.coach = $('#coachChk').checked; save(); coachSetupUi(); };
coachSetupUi();
$('#resumeBtn').onclick = async () => {
  const cur = getSession('current');
  if (!cur) return;
  const lv = LEVELS.find((l) => l.id === cur.levelId);
  getEngine().newGame();
  let extra = {};
  if (cur.opening) {
    const d = await loadBook().catch(() => null);
    if (d) extra = { bookLines: linesFor(d, cur.opening), openingLabel: bookEs(d, cur.opening.name || cur.opening.fam) };
  }
  setupGame({ ...cur, ...extra, myRating: ratings().bot[tcCat(cur.tc)].r, opp: cur.opp || { name: 'Bot ' + lv.name, rating: lv.elo } });
  G.openingLabel = extra.openingLabel || null; G.inBook = cur.inBook !== false && !!extra.bookLines; G.bookPlayed = cur.bookPlayed || 0;
  renderMoves();
  beginBotTurn();
};

// ---------------------------------------------------------------- finales
state.drills ||= {};
function renderEndgames() {
  const done = DRILLS.filter((d) => state.drills[d.id]?.done).length;
  $('#endgamesBody').innerHTML = `<h2>Finales</h2>
    <div class="muted small">Juegas contra Stockfish a máxima fuerza. ${done}/${DRILLS.length} logrados.</div>
    ${DRILL_GROUPS.map((g) => `<h3 class="grouph">${g.label}</h3>
      ${g.items.map((d) => { const st = state.drills[d.id] || {};
        return `<button class="drill ${st.done ? 'done' : ''}" data-drill="${d.id}">
          <span class="dmark">${st.done ? '✓' : '♙♖♕♔'[Math.min(3, d.level - 1)]}</span>
          <span class="dmain"><b>${d.name}</b><small>${goalText(d)} · con ${(d.me || d.fen.split(' ')[1]) === 'w' ? 'blancas' : 'negras'}${st.tries ? ` · ${st.tries} intento${st.tries === 1 ? '' : 's'}` : ''}</small></span>
          <span class="dlvl">${'●'.repeat(d.level)}${'○'.repeat(4 - d.level)}</span></button>`; }).join('')}`).join('')}`;
}
TAB_HOOKS.endgames = renderEndgames;
$('#endgamesBody').onclick = (e) => { const b = e.target.closest('[data-drill]'); if (b) startDrill(DRILLS.find((d) => d.id === b.dataset.drill)); };
function startDrill(d) {
  const lv = LEVELS.at(-1);
  getEngine().newGame();
  setupGame({ mode: 'bot', myColor: d.me, fen: d.fen, tc: 'none', practice: true, drill: d, levelId: lv.id, opp: { name: 'Stockfish', rating: lv.elo } });
  G.myMoves = 0;
  renderDrillBar();
  toast(d.tip, 5200);
  beginBotTurn();
}
function renderDrillBar() {
  const bar = $('#drillBar');
  if (!G || !G.drill) { bar.classList.add('hidden'); return; }
  const d = G.drill;
  bar.classList.remove('hidden');
  bar.innerHTML = `<b>${esc(d.name)}</b> · ${goalText(d)}${d.goal === 'draw' ? ` · ${G.myMoves || 0}/${d.hold}` : ''} <button class="linkbtn" id="drillTip">pista</button>`;
  $('#drillTip').onclick = () => toast(d.tip, 5200);
}
function endDrill(myScore, reason) {
  const d = G.drill;
  const ok = d.goal === 'draw' ? myScore >= 0.5 : myScore === 1;
  const st = (state.drills[d.id] ||= { tries: 0 });
  st.tries++; if (ok) { st.done = true; st.at = Date.now(); }
  save();
  G.record = null;
  showEnd(ok ? 1 : 0, reason, ok ? `Final logrado en ${st.tries} intento${st.tries === 1 ? '' : 's'}.` : `<span class="muted">${esc(d.tip)}</span>`, null);
  $('#endTitle').textContent = ok ? '¡Logrado!' : 'No lo lograste';
  $('#endRematch').textContent = 'Reintentar';
  $('#endAnalyze').classList.add('hidden');
  window.dispatchEvent(new CustomEvent('jaque:drill', { detail: { id: d.id, ok } }));
}

// ---------------------------------------------------------------- visión del tablero
state.vision ||= {};
let VIS = null, visCg = null;
const FILES = 'abcdefgh';
const randSq = () => FILES[Math.floor(Math.random() * 8)] + (1 + Math.floor(Math.random() * 8));
function renderVision() {
  if (VIS && VIS.running) return;
  const best = (k) => state.vision[k] ? `Récord: ${state.vision[k]}` : 'Sin récord';
  $('#visionBody').innerHTML = `<h2>Visión del tablero</h2>
    <div class="hub">
      <button class="hubcard" data-vis="find"><span class="hi">${ico('pin')}</span><b>Encuentra la casilla</b><small>30 segundos · ${best('find')}</small></button>
      <button class="hubcard" data-vis="name"><span class="hi">${ico('type')}</span><b>Nombra la casilla</b><small>30 segundos · ${best('name')}</small></button>
      <button class="hubcard wide" data-vis="blind"><span class="hi">${ico('eyeoff')}</span><b>Partida a ciegas</b><small>Contra el bot con tu nivel y reloj de siempre; puedes mirar 2 segundos cuando quieras</small></button>
    </div>
    <label class="lbl">Ver el tablero desde</label>
    <div class="seg" id="visSide"><button data-v="w">Blancas</button><button data-v="r">Aleatorio</button><button data-v="b">Negras</button></div>
    <div id="visPlay" class="hidden">
      <div class="row between" style="margin:10px 0 6px"><b id="visPrompt" class="visprompt"></b><span class="visclock" id="visClock">30</span></div>
      <div class="boardbox small"><div id="visBoard" class="board"></div></div>
      <div class="visopts hidden" id="visOpts"></div>
      <div class="muted small center" id="visScore"></div>
    </div>`;
  state.lastSetup.visSide ||= 'w';
  bindSeg($('#visSide'), state.lastSetup.visSide, (v) => { state.lastSetup.visSide = v; save(); });
  visCg = null;
}
TAB_HOOKS.vision = renderVision;
$('#visionBody').onclick = (e) => {
  const b = e.target.closest('[data-vis]'); if (b) { if (b.dataset.vis === 'blind') $('#blindBtn').click(); else startVision(b.dataset.vis); return; }
  const o = e.target.closest('[data-sq]'); if (o && VIS && VIS.running) visAnswer(o.dataset.sq, o);
};
function startVision(kind) {
  const side = state.lastSetup.visSide === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : state.lastSetup.visSide;
  $('#visPlay').classList.remove('hidden');
  $$('#visionBody .hub, #visSide').forEach((x) => x.classList.add('hidden'));
  $$('#visionBody .lbl').forEach((x) => x.classList.add('hidden'));
  visCg = Chessground($('#visBoard'), {
    fen: '8/8/8/8/8/8/8/8', orientation: colorName(side), coordinates: false, viewOnly: false,
    movable: { free: false }, draggable: { enabled: false }, drawable: { enabled: false, visible: true },
    events: { select: (sq) => { if (VIS && VIS.running && VIS.kind === 'find') visAnswer(sq); } },
  });
  VIS = { kind, side, score: 0, miss: 0, end: Date.now() + 30000, running: true };
  $('#visOpts').classList.toggle('hidden', kind !== 'name');
  visNext();
  clearInterval(VIS.t);
  VIS.t = setInterval(() => {
    const left = Math.max(0, VIS.end - Date.now());
    $('#visClock').textContent = Math.ceil(left / 1000);
    if (!left) visFinish();
  }, 200);
}
function visNext() {
  let sq; do sq = randSq(); while (sq === VIS.target);
  VIS.target = sq;
  if (VIS.kind === 'find') {
    $('#visPrompt').textContent = sq;
    visCg.set({ drawable: { autoShapes: [] } });
  } else {
    $('#visPrompt').textContent = '¿Qué casilla es?';
    visCg.set({ drawable: { autoShapes: [{ orig: sq, brush: 'yellow' }] } });
    const opts = new Set([sq]);
    // distractores cercanos: misma columna o fila, o vecinas (las confusiones típicas)
    while (opts.size < 4) {
      const f = FILES.indexOf(sq[0]) + Math.floor(Math.random() * 5) - 2, r = +sq[1] + Math.floor(Math.random() * 5) - 2;
      if (f >= 0 && f < 8 && r >= 1 && r <= 8) opts.add(FILES[f] + r);
    }
    $('#visOpts').innerHTML = [...opts].sort(() => Math.random() - 0.5).map((s) => `<button class="btn" data-sq="${s}">${s}</button>`).join('');
  }
  $('#visScore').textContent = `Aciertos: ${VIS.score} · errores: ${VIS.miss}`;
}
function visAnswer(sq, btn) {
  const ok = sq === VIS.target;
  if (ok) { VIS.score++; beep(880, 0.05); }
  else { VIS.miss++; VIS.end -= 2000; beep(180, 0.12, 'square', 0.12); vibrate(40); }
  visCg.set({ drawable: { autoShapes: [{ orig: VIS.target, brush: 'green' }, ...(ok ? [] : [{ orig: sq, brush: 'red' }])] } });
  if (btn) btn.classList.add(ok ? 'ok' : 'bad');
  setTimeout(() => { if (VIS && VIS.running) visNext(); }, ok ? 180 : 650);
}
function visFinish() {
  clearInterval(VIS.t);
  VIS.running = false;
  const k = VIS.kind, prev = state.vision[k] || 0;
  const rec = VIS.score > prev;
  if (rec) { state.vision[k] = VIS.score; save(); }
  window.dispatchEvent(new CustomEvent('jaque:vision', { detail: { kind: k, score: VIS.score } }));
  $('#visPrompt').textContent = rec ? `¡Récord! ${VIS.score}` : `${VIS.score} aciertos`;
  $('#visOpts').classList.add('hidden');
  $('#visScore').innerHTML = `Errores: ${VIS.miss} (cada error resta 2 s) · récord ${Math.max(prev, VIS.score)}<br><button class="btn primary" id="visAgain" style="margin-top:10px">Otra vez</button> <button class="btn" id="visMenu" style="margin-top:10px">Menú</button>`;
  $('#visAgain').onclick = () => startVision(k);
  $('#visMenu').onclick = () => { VIS = null; renderVision(); };
}

// ---------------------------------------------------------------- tablero de problemas (común a Problemas y Mis errores)
// p = { id, fen, moves:[uci…], opp:true si moves[0] es la jugada del rival que se anima primero }
let PZ = null, pzCg = null;
window.__jaque = { get PZ() { return PZ; }, mistAlt: (f, u, e) => mistAltOk(f, u, e), tab: (n) => goTab(n), get G() { return G; }, get ST() { return ST; }, move: (u) => userMove(u), pz: (o, d) => pzUserMove(o, d), st: (o, d) => stUserMove(o, d), pgn: (t) => parsePgnChapters(t), stPgn: () => ST && stPgn(ST.study, ST.ci) };   // para pruebas automáticas
function pzBoard() {
  const el = $('#pzBoard');
  if (pzCg && pzCg.__el === el) return pzCg;
  pzCg = Chessground(el, {
    animation: { duration: 220 }, highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: (o, d) => pzUserMove(o, d) } },
    draggable: { showGhost: true }, drawable: { enabled: true },
  });
  pzCg.__el = el;
  return pzCg;
}
function pzSync(lastUci) {
  const c = PZ.chess;
  const mine = !PZ.done && !PZ.busy && c.turn() === PZ.color;
  pzCg.set({
    fen: c.fen(), turnColor: colorName(c.turn()), orientation: colorName(PZ.color),
    lastMove: lastUci ? [lastUci.slice(0, 2), lastUci.slice(2, 4)] : undefined,
    check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: mine ? colorName(PZ.color) : undefined, dests: mine ? dests(c) : new Map() },
  });
  if (PZ.p.learn) { const e = PZ.p.moves[PZ.step]; pzCg.set({ drawable: { autoShapes: mine && e ? [{ orig: e.slice(0, 2), dest: e.slice(2, 4), brush: 'green' }] : [] } }); }
}
const pzNote = (i) => PZ.p.notes?.[i] ? `<span class="pznote">${esc(PZ.p.notes[i])}</span>` : '';
function pzPlay(uci) {
  const m = PZ.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  moveSound(m, PZ.chess);
  PZ.onMove?.(m);
  return m;
}
// cada pantalla con tablero de problemas usa los mismos id (#pzBoard, #pzMsg…): al abrir una, se vacían las demás
const PZ_HOSTS = ['#puzzlesBody', '#mistakesBody', '#coursesBody', '#sessBody', '#calcBody', '#lessonsBody', '#libposBody'];
function pzClaim(host) {
  for (const h of PZ_HOSTS) { const el = $(h); if (h !== host && el && el.querySelector('#pzBoard')) el.innerHTML = ''; }
  pzCg = null;
}
// arranca un problema dentro de `host` (debe contener #pzBoard, #pzMsg y #pzBar); cb(ok) al resolverse o fallar la primera vez
function startPuzzle(p, cb) {
  const c = new Chess(p.fen);
  PZ = { p, chess: c, step: 0, failed: false, done: false, busy: !!p.opp, cb, reported: false, hints: 0 };
  if (p.mist) mistPrepare(p);
  PZ.color = p.opp ? (c.turn() === 'w' ? 'b' : 'w') : c.turn();
  pzBoard().cancelMove?.();
  pzSync();
  pzMsg(`${PZ.color === 'w' ? 'Juegan blancas' : 'Juegan negras'}: ${p.mate ? `mate en ${p.n}` : 'encuentra la mejor jugada'}`);
  if (p.opp) setTimeout(() => { if (PZ && PZ.p === p && !PZ.done) { const u = p.moves[0]; pzPlay(u); PZ.step = 1; PZ.lastUci = u; PZ.busy = false; pzSync(u); const n = pzNote(0); if (n) pzMsg(n); } }, p.delay ?? 650);
}
function pzMsg(t, cls = '') { const el = $('#pzMsg'); if (el) { el.innerHTML = t; el.className = 'pzmsg ' + cls; } }
function pzReport(ok) { if (PZ.reported) return; PZ.reported = true; PZ.cb?.(ok); }
async function pzUserMove(from, to) {
  if (!PZ || PZ.done || PZ.checking) return;
  const P0 = PZ;
  const exp = PZ.p.moves[PZ.step];
  let uci = from + to;
  const piece = PZ.chess.get(from);
  if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) uci += exp && exp.startsWith(uci) && exp[4] ? exp[4] : 'q';
  const test = new Chess(PZ.chess.fen());
  let mv; try { mv = test.move({ from, to, promotion: uci[4] }); } catch { pzSync(); return; }
  const ok = uci === exp || (exp && uci.slice(0, 4) === exp.slice(0, 4) && !exp[4]) || test.isCheckmate() || !!PZ.p.alt?.[PZ.step]?.includes(uci);
  // errores propios: una jugada distinta a la del motor vale si es igual de buena (se comprueba con Stockfish)
  if (!ok && PZ.p.mist && exp) {
    PZ.checking = true;
    pzCg.set({ fen: test.fen(), movable: { color: undefined, dests: new Map() } });
    pzMsg('<span class="muted">Comprobando tu jugada…</span>');
    const good = await mistAltOk(PZ.chess.fen(), uci, exp).catch(() => false);
    if (PZ !== P0 || PZ.done) return;
    PZ.checking = false;
    if (good) {
      const expSan = uciToSan(PZ.chess.fen(), exp);
      pzPlay(uci); PZ.lastUci = uci; PZ.step = PZ.p.moves.length;
      return pzSolved(`<b>${fig(mv.san)}</b> también sirve. La del motor era <b>${fig(expSan)}</b>.`);
    }
    pzSync(PZ.lastUci);
  }
  if (!ok) {
    PZ.failed = true;
    beep(180, 0.12, 'square', 0.12); vibrate(60);
    pzCg.set({ drawable: { autoShapes: [{ orig: from, dest: to, brush: 'red' }] } });
    setTimeout(() => { if (PZ && !PZ.done) { pzCg.set({ drawable: { autoShapes: [] } }); pzSync(PZ.lastUci); } }, 700);
    pzMsg(`<b>${fig(mv.san)}</b> no es. Intenta otra vez o mira la solución.`, 'bad');
    pzReport(false);
    renderPzBar();
    return;
  }
  pzPlay(uci); PZ.step++; PZ.lastUci = uci;
  // errores propios: la continuación se calcula en segundo plano; se espera antes de dar el problema por resuelto
  if (!test.isCheckmate() && PZ.step >= PZ.p.moves.length && PZ.p.linePromise && !PZ.p.lineDone) {
    PZ.busy = true; pzSync(uci);
    await PZ.p.linePromise;
    if (PZ !== P0 || PZ.done) return;
    PZ.busy = false;
  }
  if (test.isCheckmate() || PZ.step >= PZ.p.moves.length) return pzSolved();
  PZ.busy = true; pzSync(uci);
  pzMsg(pzNote(PZ.step - 1) || '¡Bien! Sigue…', 'good');
  setTimeout(() => {
    if (!PZ || PZ.done) return;
    const r = PZ.p.moves[PZ.step]; pzPlay(r); PZ.step++; PZ.lastUci = r; PZ.busy = false; pzSync(r);
    const n = pzNote(PZ.step - 1); if (n) pzMsg(n);
  }, PZ.p.notes ? 600 : 450);
}
function pzSolved(msg) {
  PZ.done = true; pzSync(PZ.lastUci);
  beep(660, 0.12, 'sine', 0.18); vibrate([20, 30, 20]);
  pzMsg((PZ.failed ? 'Resuelto (con un error antes).' : '¡Resuelto!') + (msg ? ' ' + msg : ''), 'good');
  pzReport(!PZ.failed && !PZ.hints);
  renderPzBar();
}
function pzShowSolution() {
  if (!PZ) return;
  pzMsg('Solución:', '');
  PZ.done = true; PZ.busy = true;
  pzReport(false);
  const rest = PZ.p.moves.slice(PZ.step);
  let i = 0;
  const tick = () => { if (!PZ || i >= rest.length) { if (PZ) { PZ.busy = false; pzSync(PZ.lastUci); renderPzBar(); } return; } pzPlay(rest[i]); PZ.lastUci = rest[i]; pzSync(rest[i]); i++; setTimeout(tick, 650); };
  tick();
}
function pzHint() {
  if (!PZ || PZ.done) return;
  const exp = PZ.p.moves[PZ.step];
  PZ.hints++;
  pzCg.set({ drawable: { autoShapes: [{ orig: exp.slice(0, 2), brush: 'blue' }] } });
  pzMsg('Pista: mueve esa pieza. (Con pista no cuenta como resuelto)', '');
  pzReport(false);
}
function renderPzBar() { PZ?.renderBar?.(); }


// ---------------------------------------------------------------- cursos de aperturas
// Líneas fijas (verificadas con Stockfish) que se aprenden jugándolas y se repasan con repetición espaciada.
let COURSES = null;
const loadCourses = () => (COURSES ||= fetch('vendor/courses.json').then((r) => r.json()));
const SRS_DAYS = [1, 3, 7, 14, 30, 60];
state.courses ||= {};
const lineState = (cid, i) => state.courses[cid]?.[i];
function courseStats(co, now = Date.now()) {
  let learned = 0, due = 0, mastered = 0;
  co.lines.forEach((_, i) => { const s = lineState(co.id, i); if (!s) return; learned++; if (s.due <= now) due++; if (s.s >= 3) mastered++; });
  return { learned, due, mastered, total: co.lines.length };
}
function dueLabel(s) {
  if (!s) return '<span class="cstat new">Nueva</span>';
  const d = s.due - Date.now();
  if (d <= 0) return '<span class="cstat due">Para repasar</span>';
  const days = Math.ceil(d / DAY);
  return `<span class="cstat ok">${s.s >= 3 ? 'Dominada' : 'Aprendida'} · repaso en ${days} día${days > 1 ? 's' : ''}</span>`;
}
async function renderCourses() {
  const el = $('#coursesBody');
  $('#coursesBack').classList.remove('hidden');
  const list = await loadCourses();
  let due = 0, learned = 0, total = 0;
  for (const co of list) { const st = courseStats(co); due += st.due; learned += st.learned; total += st.total; }
  el.innerHTML = `<h2>Cursos de aperturas</h2>
    <div class="pzstats"><div><b>${learned}</b><span>líneas aprendidas</span></div><div><b>${due}</b><span>para repasar</span></div><div><b>${total}</b><span>líneas en total</span></div></div>
    ${due ? `<button class="btn big primary" id="crsDueAll">Repasar las ${due} pendientes</button>` : ''}
    <p class="muted small">Aprende cada línea con flechas y después repásala de memoria.</p>
    ${['w', 'b'].map((col) => `<h3 class="lbl">${col === 'w' ? 'Con blancas' : 'Con negras'}</h3>` + list.filter((c) => c.color === col).map((co) => {
      const st = courseStats(co);
      return `<button class="ccard" data-c="${co.id}"><div class="row between"><b>${esc(co.name)}</b>${st.due ? `<span class="pill">${st.due} por repasar</span>` : ''}</div>
        <div class="muted small">${st.learned} de ${st.total} líneas${st.mastered ? `, ${st.mastered} dominadas` : ''}</div>
        <div class="cbar"><i style="width:${Math.round((st.learned / st.total) * 100)}%"></i></div></button>`;
    }).join('')).join('')}`;
  el.onclick = (e) => {
    const c = e.target.closest('[data-c]'); if (c) return openCourse(list.find((x) => x.id === c.dataset.c));
  };
  const all = $('#crsDueAll');
  if (all) all.onclick = () => courseSession(list.flatMap((co) => co.lines.map((l, i) => ({ co, i })).filter((x) => lineState(co.id, x.i)?.due <= Date.now())), false, renderCourses);
}
TAB_HOOKS.courses = renderCourses;

// ================================================================ Mi repertorio
// Arma tu repertorio de aperturas desde tus propias partidas (importadas + jugadas) y lo entrena con repetición espaciada.
const REP_DEPTH = 12, REP_MIN = 2, REP_MAX_LINES = 10;
state.rep ||= {};        // { w:{lines,at}, b:{lines,at} }
state.repSig ||= {};     // { 'rep-w':[sig…] } firmas del último armado (para conservar la repetición)
const repScoreOf = (g) => g.result === '1/2-1/2' ? 0.5 : ((g.result === '1-0') === (g.myColor === 'w') ? 1 : 0);
function repUci(sans) { const c = new Chess(); const u = []; for (const s of sans) { let m; try { m = c.move(s); } catch { break; } u.push(m.from + m.to + (m.promotion || '')); } return u; }
function repTree(games, color) {
  const root = { count: 0, ch: new Map(), w: 0, d: 0, l: 0 };
  for (const g of games) {
    if (g.myColor !== color || !g.sans || g.sans.length < 5 || g.variant) continue;
    const sc = repScoreOf(g); root.count++;
    let node = root;
    for (let i = 0; i < Math.min(g.sans.length, REP_DEPTH); i++) {
      let c = node.ch.get(g.sans[i]); if (!c) { c = { count: 0, ch: new Map(), w: 0, d: 0, l: 0, op: {} }; node.ch.set(g.sans[i], c); }
      c.count++; if (sc === 1) c.w++; else if (sc === 0.5) c.d++; else c.l++;
      if (g.opening) c.op[g.opening] = (c.op[g.opening] || 0) + 1;
      node = c;
    }
  }
  return root;
}
function repExtract(root, color) {
  const out = [];
  const emit = (path, node) => { if (path.length >= 5) out.push({ path: path.slice(), node }); };
  (function walk(node, path, ply) {
    if (path.length >= REP_DEPTH || node.ch.size === 0) return emit(path, node);
    const mover = ply % 2 === 0 ? 'w' : 'b';
    let kids = [...node.ch.entries()].sort((a, b) => b[1].count - a[1].count);
    kids = kids.filter(([, c]) => c.count >= Math.max(REP_MIN, node.count * (mover === color ? 0.35 : 0.25))).slice(0, 2);
    const strong = kids.filter(([, c]) => c.count >= REP_MIN);
    if (!strong.length) return emit(path, node);
    for (const [san, c] of strong) walk(c, [...path, san], ply + 1);
  })(root, [], 0);
  const seen = new Set();
  return out
    .filter((x) => { const s = x.path.join(' '); if (seen.has(s)) return false; seen.add(s); return true; })
    .sort((a, b) => b.node.count - a.node.count)
    .slice(0, REP_MAX_LINES);
}
// mapa posición→jugadas de tu repertorio (las que repites bastante en cada posición tuya; puede haber más de una)
function repMainMap(tree, color) {
  const main = new Map();
  (function walk(node, path, ply) {
    if (path.length >= REP_DEPTH) return;
    const kids = [...node.ch.entries()].sort((a, b) => b[1].count - a[1].count);
    if (ply % 2 === (color === 'w' ? 0 : 1) && kids.length) {
      const rep = kids.filter(([, c]) => c.count >= Math.max(REP_MIN, node.count * 0.35)).map(([s]) => s);
      if (rep.length) main.set(path.join(' '), { set: new Set(rep), top: kids[0][0] });
    }
    for (const [san, c] of kids) if (c.count >= REP_MIN) walk(c, [...path, san], ply + 1);
  })(tree, [], 0);
  return main;
}
// posiciones donde sueles salirte de tu repertorio (jugaste algo distinto a tu jugada principal)
function repDeviations(games, color, main) {
  const dev = new Map();
  for (const g of games) {
    if (g.myColor !== color || !g.sans) continue;
    const path = [], loss = repScoreOf(g) === 0;
    for (let i = 0; i < Math.min(g.sans.length, REP_DEPTH); i++) {
      const san = g.sans[i];
      if (i % 2 === (color === 'w' ? 0 : 1)) {
        const sig = path.join(' '), rm = main.get(sig);
        if (rm && !rm.set.has(san)) {
          let e = dev.get(sig); if (!e) { e = { sig, path: path.slice(), rep: rm.top, played: {}, n: 0, losses: 0 }; dev.set(sig, e); }
          e.n++; e.played[san] = (e.played[san] || 0) + 1; if (loss) e.losses++;
        }
      }
      path.push(san);
    }
  }
  return [...dev.values()].filter((e) => e.n >= REP_MIN).sort((a, b) => (b.losses - a.losses) || (b.n - a.n)).slice(0, 6);
}
// estadísticas de aperturas, calculadas solo con tus propias partidas
function openingStats(games, color) {
  const byOp = new Map(); let W = 0, D = 0, L = 0, oppSum = 0, oppN = 0;
  for (const g of games) {
    if (g.myColor !== color || !g.sans || g.variant) continue;
    const sc = repScoreOf(g);
    if (sc === 1) W++; else if (sc === 0.5) D++; else L++;
    const opp = g.opp?.rating || (color === 'w' ? g.black_rating : g.white_rating);
    if (opp) { oppSum += opp; oppN++; }
    const fam = (g.opening || 'Sin clasificar').split(':')[0].trim();
    let e = byOp.get(fam); if (!e) { e = { fam, n: 0, w: 0, d: 0, l: 0 }; byOp.set(fam, e); }
    e.n++; if (sc === 1) e.w++; else if (sc === 0.5) e.d++; else e.l++;
  }
  const total = W + D + L;
  const ops = [...byOp.values()].map((o) => ({ ...o, pct: Math.round((o.w + o.d * 0.5) / o.n * 100) })).sort((a, b) => b.n - a.n);
  return { total, W, D, L, pct: total ? Math.round((W + D * 0.5) / total * 100) : 0, ops, avgOpp: oppN ? Math.round(oppSum / oppN) : null };
}
async function buildRepertoire(color) {
  const games = (await myGamesForMistakes()).filter((g) => g.result && g.sans?.length >= 5);
  const tree = repTree(games, color);
  const raw = repExtract(tree, color);
  const lines = [];
  for (const { path, node } of raw) {
    const op = Object.entries(node.op || {}).sort((a, b) => b[1] - a[1])[0];
    let name = op ? op[0] : null;
    if (!name) { const cl = await classify(path).catch(() => null); name = cl ? cl.name : 'Línea propia'; }
    lines.push({ name, sans: path, moves: repUci(path), notes: path.map(() => ''), sig: path.join(' '),
      n: node.count, w: node.w, d: node.d, l: node.l });
  }
  // desviaciones
  const dev = repDeviations(games, color, repMainMap(tree, color));
  for (const e of dev) { const cl = await classify(e.path).catch(() => null); e.name = cl ? cl.name : 'Apertura'; e.topPlayed = Object.entries(e.played).sort((a, b) => b[1] - a[1])[0][0]; }
  const stats = openingStats(games, color);
  // conservar la repetición espaciada por firma de línea, aunque cambie el orden
  const cid = 'rep-' + color, oldSig = state.repSig[cid] || [], oldSrs = state.courses[cid] || {}, newSrs = {};
  lines.forEach((ln, i) => { const j = oldSig.indexOf(ln.sig); if (j >= 0 && oldSrs[j]) newSrs[i] = oldSrs[j]; });
  state.courses[cid] = newSrs; state.repSig[cid] = lines.map((l) => l.sig);
  state.rep[color] = { lines, dev, stats, at: Date.now() }; save();
  return state.rep[color];
}
function repCo(color) { return { id: 'rep-' + color, color, name: `Mi repertorio · ${color === 'w' ? 'blancas' : 'negras'}`, lines: state.rep[color]?.lines || [] }; }
// partidas modelo: maestros (vendor/famous.json, ya incluido) que siguieron tus mismas líneas
function repModelGames(lines, fam) {
  if (!fam || !fam.cols) return [];
  const all = fam.cols.flatMap((c) => c.games), picked = [], seen = new Set();
  for (const ln of lines) {
    const pref = ln.sans.join(' ') + ' ';
    let m = all.filter((g) => (g.s + ' ').startsWith(pref));
    if (!m.length) { const fam = (ln.name || '').split(':')[0].toLowerCase(); if (fam.length > 4) m = all.filter((g) => (g.op || '').toLowerCase().startsWith(fam)); }
    m.sort((a, b) => b.s.length - a.s.length);
    let added = 0;
    for (const g of m) { const k = g.col.id + ':' + g.i; if (seen.has(k)) continue; seen.add(k); picked.push(g); if (++added >= 2) break; }
  }
  return picked.slice(0, 8);
}
async function renderRepertoire() {
  const el = $('#repBody');
  const color = (state.lastSetup.repColor ||= 'w');
  const view = (state.lastSetup.repView ||= 'rep');
  const seg = `<div class="seg" id="repView"><button data-v="rep">Repertorio</button><button data-v="stats">Estadísticas</button></div>
    <div class="seg" id="repColor"><button data-v="w">Blancas</button><button data-v="b">Negras</button></div>`;
  el.innerHTML = `<h2 style="margin-bottom:2px">Mi repertorio</h2><p class="muted small" style="margin-top:0">Armado desde tus partidas importadas y jugadas.</p>${seg}<div id="repInner" class="muted small" style="margin-top:12px">Analizando tus partidas…</div>`;
  bindSeg($('#repView'), view, (v) => { state.lastSetup.repView = v; save(); renderRepertoire(); });
  bindSeg($('#repColor'), color, (v) => { state.lastSetup.repColor = v; save(); renderRepertoire(); });
  let rep = state.rep[color];
  if (!rep || Date.now() - (rep.at || 0) > 6 * 3600e3) { try { rep = await buildRepertoire(color); } catch (e) { rep = rep || { lines: [], dev: [] }; } }
  const fam = await loadFamous().catch(() => null);
  if (view === 'stats') drawRepStats(color, rep); else drawRepertoire(color, rep, fam);
}
function drawRepStats(color, rep) {
  const inner = $('#repInner'); if (!inner) return;
  const s = rep.stats || openingStats([], color);
  if (!s.total) { inner.innerHTML = `<div class="empty">Aún no tengo partidas tuyas con ${color === 'w' ? 'blancas' : 'negras'}. Importa tus partidas para ver tus números.</div><button class="btn primary" id="repImport" style="margin-top:12px">Importar partidas</button>`; $('#repImport').onclick = openImport; return; }
  const bar = (w, d, l) => { const t = w + d + l || 1; return `<div class="repbar"><i style="width:${w / t * 100}%" class="w"></i><i style="width:${d / t * 100}%" class="d"></i><i style="width:${l / t * 100}%" class="l"></i></div>`; };
  const enough = s.ops.filter((o) => o.n >= 3);
  const best = [...enough].sort((a, b) => b.pct - a.pct)[0], worst = [...enough].sort((a, b) => a.pct - b.pct)[0];
  inner.innerHTML = `
    <div class="catr" style="border-top:2px solid var(--text);margin-bottom:12px">
      <div><span>PARTIDAS</span><b>${s.total}</b></div>
      <div><span>PUNTOS</span><b>${s.pct}%</b></div>
      <div><span>G / T / P</span><b>${s.W}/${s.D}/${s.L}</b></div>
      <div><span>RIVAL PROM.</span><b>${s.avgOpp || '–'}</b></div>
    </div>
    ${bar(s.W, s.D, s.L)}
    ${best && worst && best !== worst ? `<p class="muted small" style="margin-top:12px">Tu mejor apertura con ${color === 'w' ? 'blancas' : 'negras'} es <b>${esc(best.fam)}</b> (${best.pct}%). La que más te cuesta: <b>${esc(worst.fam)}</b> (${worst.pct}%).</p>` : ''}
    <h3 style="margin:16px 0 2px">Tus aperturas en números</h3>
    <div class="opstats">${s.ops.slice(0, 10).map((o) => `<div class="oprow2"><div style="flex:1;min-width:0"><b>${esc(o.fam)}</b><div class="repmeta">${o.n} partida${o.n === 1 ? '' : 's'} · ${o.pct}% de puntos${bar(o.w, o.d, o.l)}</div></div></div>`).join('')}</div>
    <p class="muted small">Calculado solo con tus partidas (importadas y jugadas).</p>`;
}
function devCo(color, dev) {
  return { id: 'repdev-' + color, color, name: `Corrige tu repertorio · ${color === 'w' ? 'blancas' : 'negras'}`,
    lines: dev.map((e) => { const sans = [...e.path, e.rep]; return { name: e.name, sans, moves: repUci(sans), notes: sans.map(() => '') }; }) };
}
function drawRepertoire(color, rep, fam) {
  const inner = $('#repInner'); if (!inner) return;
  const lines = rep.lines || [], dev = rep.dev || [];
  const cid = 'rep-' + color, now = Date.now();
  if (!lines.length) {
    inner.innerHTML = `<div class="empty">Aún no tengo suficientes partidas tuyas con ${color === 'w' ? 'blancas' : 'negras'} para armar tu repertorio. Importa tus partidas de chess.com o Lichess y vuelve.</div>
      <button class="btn primary" id="repImport" style="margin-top:12px">Importar partidas</button>`;
    $('#repImport').onclick = openImport; return;
  }
  const due = lines.filter((_, i) => { const s = lineState(cid, i); return s && s.due <= now; }).length;
  const neue = lines.filter((_, i) => !lineState(cid, i)).length;
  const scoreBar = (w, d, l) => { const t = w + d + l || 1; return `<div class="repbar"><i style="width:${w / t * 100}%" class="w"></i><i style="width:${d / t * 100}%" class="d"></i><i style="width:${l / t * 100}%" class="l"></i></div>`; };
  inner.innerHTML = `
    <div class="row gap" style="margin-bottom:6px">${neue ? `<button class="btn primary" id="repLearnNext">Aprender una línea nueva</button>` : ''}${due ? `<button class="btn${neue ? '' : ' primary'}" id="repReview">Repasar (${due})</button>` : ''}<button class="btn ghost small" id="repRebuild">Actualizar</button></div>
    <div class="clines">${lines.map((ln, i) => { const st = lineState(cid, i); const t = ln.n || 1;
      return `<div class="cline" data-i="${i}"><div style="flex:1;min-width:0"><b>${esc(ln.name)}</b>
        <div class="muted small">${ln.sans.slice(0, 8).map((x, k) => (k % 2 === 0 ? `${k / 2 + 1}.` : '') + fig(x)).join(' ')}${ln.sans.length > 8 ? '…' : ''}</div>
        <div class="repmeta">${ln.n} partida${ln.n === 1 ? '' : 's'} · ${Math.round(ln.w / t * 100)}%${scoreBar(ln.w, ln.d, ln.l)}</div>${dueLabel(st)}</div>
        <div class="cbtns"><button class="btn small" data-rlearn="${i}">${st ? 'Ver' : 'Aprender'}</button>${st ? `<button class="btn small" data-rrev="${i}">Repasar</button>` : ''}</div></div>`; }).join('')}</div>
    <p class="muted small">Tu repertorio son las jugadas que más repites. Practícalas hasta que te salgan de memoria.</p>
    ${dev.length ? `<h3 style="margin:18px 0 2px">Dónde te sales de tu repertorio</h3>
    <p class="muted small" style="margin-top:0">Posiciones donde a veces juegas otra cosa. Corrígelas para no perder puntos por ahí.</p>
    <div class="clines">${dev.map((e, i) => `<div class="cline"><div style="flex:1;min-width:0"><b>${esc(e.name)}</b>
      <div class="muted small">${e.path.slice(0, 8).map((x, k) => (k % 2 === 0 ? `${k / 2 + 1}.` : '') + fig(x)).join(' ')} — sueles jugar <b style="color:var(--good)">${fig(e.rep)}</b>, jugaste ${fig(e.topPlayed)}</div>
      <div class="repmeta">${e.n} ${e.n === 1 ? 'vez' : 'veces'}${e.losses ? ` · ${Math.round(e.losses / e.n * 100)}% derrotas` : ''}</div></div>
      <div class="cbtns"><button class="btn small" data-fix="${i}">Corregir</button></div></div>`).join('')}</div>` : ''}
    ${(() => { const mg = repModelGames(lines, fam); return mg.length ? `<h3 style="margin:18px 0 2px">Partidas modelo de tu repertorio</h3>
    <p class="muted small" style="margin-top:0">Maestros jugando tus aperturas. Estúdialas para ver los planes típicos.</p>
    <div class="famlist">${mg.map(famItem).join('')}</div>` : ''; })()}`;
  const co = repCo(color), dco = devCo(color, dev), back = () => renderRepertoire();
  const nextNew = lines.findIndex((_, i) => !lineState(cid, i));
  $('#repLearnNext') && ($('#repLearnNext').onclick = () => courseSession([{ co, i: nextNew }], true, back));
  $('#repReview') && ($('#repReview').onclick = () => courseSession(lines.map((_, i) => ({ co, i })).filter((x) => { const s = lineState(cid, x.i); return s && s.due <= now; }), false, back));
  $('#repRebuild').onclick = async () => { inner.innerHTML = '<div class="muted small">Actualizando…</div>'; drawRepertoire(color, await buildRepertoire(color), fam); };
  inner.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.rlearn != null) courseSession([{ co, i: +b.dataset.rlearn }], true, back);
    if (b.dataset.rrev != null) courseSession([{ co, i: +b.dataset.rrev }], false, back);
    if (b.dataset.fix != null) courseSession([{ co: dco, i: +b.dataset.fix }], true, back);
  };
}
TAB_HOOKS.repertoire = renderRepertoire;

// ================================================================ Mis aperturas
// Los errores que repites en tus primeras 12 jugadas, en un tablero donde puedes retroceder hasta el inicio,
// resolver la posición y comparar tu jugada con la buena. Vuelven con repetición espaciada. Todo corre en el navegador.
state.opfix ||= {};      // id del grupo -> { s, due, tries, ok } · { no: 1 } si el motor, con más tiempo, la da por buena
let OF = null, ofCg = null, OF_GAMES = null, OF_BOOK = null;
const ofName = (g) => (g.opening ? (OF_BOOK ? bookEs(OF_BOOK, g.opening.split(',')[0]) : g.opening) : 'Apertura');
const OF_GO = 'go depth 16 movetime 1500', OF_CHECKS = new Map();
const ofDue = (x) => { const s = state.opfix[x.id]; return !s || s.due <= Date.now(); };
const ofNum = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '...' : '.'}`;
const ofTail = (sans, n = 4) => { const from = Math.max(0, sans.length - n); return (from ? '… ' : '') + sans.slice(from).map((s, k) => `${(from + k) % 2 === 0 || k === 0 ? ofNum(from + k) + ' ' : ''}${fig(esc(s))}`).join(' '); };
async function renderOpfix() {
  OF = null;
  const el = $('#opfixBody');
  el.innerHTML = '<h2>Mis aperturas</h2><div class="muted">Revisando tus partidas…</div>';
  OF_GAMES = (await myGamesForMistakes()).filter((g) => !g.variant && !g.startFen);
  await drawOpfix();
}
TAB_HOOKS.opfix = () => {
  if (OF?.x && $('#ofBoard')) { ofDraw(); return resizeBoards(); }   // volver de «Ver partida» sin perder la sesión
  state.opfixSeen = 1; save(); track('opfix_open'); return renderOpfix(); };
async function drawOpfix() {
  OF = null; $('#opfixBack').classList.remove('hidden');
  const color = (state.lastSetup.opfixColor ||= 'b'), el = $('#opfixBody');
  const games = (OF_GAMES || []).filter((g) => g.myColor === color), done = games.filter((g) => g.analysis?.evals);
  const list = openingMistakes(done, color, 20).filter((x) => !state.opfix[x.id]?.no).slice(0, 12);
  OF_BOOK ||= await loadBook().catch(() => null);
  const name = (x) => ofName(x.items[0].game);
  const due = list.filter(ofDue), learned = list.filter((x) => state.opfix[x.id]?.ok).length;
  const times = (n) => `${n} ${n === 1 ? 'partida' : 'partidas'}`;
  const row = (x, i) => {
    const s = x.items[0], st = state.opfix[x.id];
    const title = x.kind === 'idea' ? `Cuando te juegan ${fig(esc(s.path.at(-1)))}` : esc(name(x));
    const sub = x.kind === 'idea' ? `La misma respuesta se te pasó en ${x.items.length} posiciones: ${esc([...new Set(x.items.map((y) => ofName(y.game)))].slice(0, 2).join(' y '))}` : `${ofTail(s.path)} · jugaste <b>${fig(esc(s.played))}</b>`;
    return `<div class="cline"><div style="flex:1;min-width:0"><b>${title}</b><div class="muted small">${sub}</div>
      <div class="repmeta">${times(x.n)} · ${x.pct}% de los puntos · te cuesta ${Math.round(x.loss)} puntos de probabilidad de ganar</div>${dueLabel(st)}</div>
      <div class="cbtns"><button class="btn small" data-of="${i}">Practicar</button></div></div>`;
  };
  const rep = list.map((x, i) => [x, i]).filter(([x]) => x.n >= 2), one = list.map((x, i) => [x, i]).filter(([x]) => x.n < 2);
  const pend = games.length - done.length;
  el.innerHTML = `<h2 style="margin-bottom:2px">Mis aperturas</h2>
    <p class="muted small" style="margin-top:0">Los errores de tus primeras 12 jugadas, sacados de tus partidas. Primero, los que más te cuestan.</p>
    <div class="seg" id="ofColor"><button data-v="w">Blancas</button><button data-v="b">Negras</button></div>
    ${list.length ? `<div class="pzstats" style="margin-top:12px"><div><b>${list.length}</b><span>posiciones</span></div><div><b>${due.length}</b><span>para practicar</span></div><div><b>${learned}</b><span>aprendidas</span></div></div>
    ${due.length ? `<button class="btn primary big" id="ofGo">Practicar ${Math.min(due.length, 5)}</button>` : '<div class="empty">Nada pendiente por hoy. ¡Bien!</div>'}` : ''}
    ${rep.length ? `<h3 style="margin:18px 0 2px">Errores que repites</h3><div class="clines">${rep.map(([x, i]) => row(x, i)).join('')}</div>` : ''}
    ${one.length ? `<h3 style="margin:18px 0 2px">Una sola vez, pero graves</h3><div class="clines">${one.map(([x, i]) => row(x, i)).join('')}</div>` : ''}
    ${!list.length ? `<div class="empty">${done.length ? `No encontramos errores de apertura en tus ${times(done.length)} con ${color === 'w' ? 'blancas' : 'negras'}. ¡Bien!` : `Aún no hay partidas analizadas con ${color === 'w' ? 'blancas' : 'negras'}.`}</div>` : ''}
    ${!games.length ? '<button class="btn primary big" id="ofImport" style="margin-top:12px">Importar partidas</button>' : ''}
    ${games.length ? `<p class="muted small">Sale de ${times(done.length)} con análisis.${pend ? ` Te quedan ${pend} sin analizar: puedes hacerlo en <button class="linkbtn" data-open="mistakes">Mis errores</button>.` : ''}</p>` : ''}`;
  bindSeg($('#ofColor'), color, (v) => { state.lastSetup.opfixColor = v; save(); drawOpfix(); });
  $('#ofGo') && ($('#ofGo').onclick = () => ofSession(due.slice(0, 5)));
  $('#ofImport') && ($('#ofImport').onclick = openImport);
  el.querySelectorAll('[data-of]').forEach((b) => (b.onclick = () => ofSession([list[+b.dataset.of]])));
}
// El análisis guardado puede ser rápido: antes de corregirte se revisan las dos jugadas con más tiempo.
function ofCheck(x) {
  const k = `${x.key}|${x.played}`;
  if (!OF_CHECKS.has(k)) {
    const work = (async () => {
      const side = x.fen.split(' ')[1], eng = getAnaEngine();
      const ev = (r, t) => ({ cpW: toWhiteCp(r.score, t), mate: r.score.mate != null ? (t === 'w' ? r.score.mate : -r.score.mate) : null, best: r.best });
      const r0 = await eng.search(x.fen, OF_GO), c = new Chess(x.fen); c.move(x.played);
      const e0 = ev(r0, side);
      let e1, pv1 = [];
      if (c.isGameOver()) e1 = { cpW: 0, mate: null, best: null };
      else { const r1 = await eng.search(c.fen(), OF_GO); e1 = ev(r1, c.turn()); pv1 = r1.pv; }
      const line = (start, uci, n) => { const t = new Chess(start), out = []; for (const u of uci.slice(0, n)) { try { out.push(t.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { break; } } return out; };
      const good = line(x.fen, r0.pv[0] === r0.best ? r0.pv : [r0.best], 5);
      return { e0, e1, best: r0.best, good, bad: [x.played, ...line(c.fen(), pv1, 3)], loss: moveLoss(e0, e1, side) };
    })();
    work.catch(() => OF_CHECKS.delete(k));
    OF_CHECKS.set(k, work);
  }
  return OF_CHECKS.get(k);
}
function ofSession(groups) {
  // de cada grupo, hasta 3 posiciones distintas
  const items = groups.flatMap((g) => { const xs = [...new Map(g.items.map((x) => [x.key, x])).values()].slice(0, 3); return xs.map((x, j) => ({ g, x, j, of: xs.length })); });
  const el = $('#opfixBody');
  $('#opfixBack').classList.add('hidden');
  el.innerHTML = `<div class="of-top"><div class="seg" id="ofMode"><button data-v="try">Resolver</button><button data-v="bad">Tu jugada</button><button data-v="good">La buena</button></div><span class="muted small" id="ofInfo"></span></div>
    <div class="of-grid"><div class="of-say" id="ofSay" aria-live="polite"></div>
      <div class="of-main"><div class="boardbox small"><div id="ofBoard" class="board"></div></div>
        <div class="movestrip of-strip" id="ofMoves" role="group" aria-label="Jugadas"></div>
        <div class="of-nav"><button class="btn" id="ofFirst">Inicio</button><button class="btn" id="ofPrev">Atrás</button><button class="btn" id="ofNext">Adelante</button><button class="btn" id="ofBase">Posición</button></div></div>
      <div class="of-side"><div class="pzbar" id="ofBar"></div><div class="of-com" id="ofCom"></div><div class="of-src" id="ofSrc"></div></div></div>`;
  ofCg = Chessground($('#ofBoard'), { animation: { duration: 200 }, highlight: { lastMove: true, check: true }, drawable: { enabled: true },
    movable: { free: false, showDests: P.dests, events: { after: ofUserMove } } });
  OF = { items, k: -1, res: new Map(), okN: 0, seen: 0 };
  $('#ofFirst').onclick = () => ofTo(-99); $('#ofBase').onclick = () => ofTo(0);
  $('#ofPrev').onclick = () => ofTo(OF.step - 1); $('#ofNext').onclick = () => ofTo(OF.step + 1);
  $('#ofMoves').onclick = (e) => { const b = e.target.closest('[data-s]'); if (b) ofTo(+b.dataset.s); };
  $('#ofMode').onclick = (e) => { const b = e.target.closest('button'); if (b && OF?.x) ofMode(b.dataset.v); };
  ofNextItem();
}
function ofNextItem() {
  const S = OF; S.k++;
  if (S.k >= S.items.length) return ofEnd();
  const it = S.items[S.k], x = it.x;
  Object.assign(S, { it, x, mode: 'try', step: 0, data: null, solved: false, failed: false, busy: false, msg: null });
  $('#ofInfo').textContent = `${S.k + 1} / ${S.items.length}`;
  const g = x.game;
  $('#ofSrc').innerHTML = `<b>${esc(ofName(g))}</b><span class="muted small">${gWhen(g)} vs ${gOpp(g)} · ${resTxt(g)}${it.of > 1 ? ` · posición ${it.j + 1} de ${it.of} con la misma idea` : ''}</span>`;
  ofDraw();
  ofCheck(x).then((d) => {
    if (OF !== S || S.x !== x) return;
    S.data = d;
    if (d.loss < 6 && !S.solved && !S.failed) {          // falsa alarma del análisis rápido: la jugada era buena
      S.res.set(it.g, [...(S.res.get(it.g) || []), null]); ofRecord(it); return ofNextItem();
    }
    ofDraw();
    const nx = S.items[S.k + 1]; if (nx) ofCheck(nx.x).catch(() => {});   // la siguiente queda lista
  }).catch(() => { if (OF === S && S.x === x) { S.msg = ['No pude usar el motor', 'Revisa tu conexión y vuelve a intentarlo.']; ofDraw(); } });
}
// Comentario de la posición que está en el tablero: qué hizo la última jugada, material, qué está en peligro,
// cómo va tu apertura y la evaluación cuando se conoce. Antes de resolver no muestra nada que delate la respuesta.
function ofComment(c, prev, san, at, me) {
  const S = OF, x = S.x, hide = S.mode === 'try' && !S.solved && S.step >= 0, out = [];
  const who = (side) => (side === me ? 'Tú' : 'Tu rival');
  if (prev && san) {
    const d = describeMove(prev, san, at - 1);
    if (d) out.push(`<b>${who(prev.split(' ')[1])}: ${ofNum(at - 1)} ${fig(esc(san))}.</b> ${d}`);
  } else out.push('Posición inicial.');
  const m = matFen(c.fen()), diff = (m.w - m.b) * (me === 'w' ? 1 : -1);
  out.push(diff ? `Material: ${diff > 0 ? 'tienes' : 'tu rival tiene'} ${Math.abs(diff)} ${Math.abs(diff) === 1 ? 'punto' : 'puntos'} más.` : 'Material: igualado.');
  if (!c.isGameOver()) {
    const dm = dangers(c.fen(), me), sq = (p) => `${{ p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama' }[p.type]} de ${p.sq}`;
    if (dm.mine.length) out.push(`En peligro: ${dm.mine.slice(0, 3).map(sq).join(', ')}.`);
    if (dm.theirs.length && !hide) out.push(`Del rival están expuestas: ${dm.theirs.slice(0, 3).map(sq).join(', ')}.`);   // antes de resolver sería la pista
  }
  if (at <= OPFIX_PLIES + 6) {
    const g = openingGoals(c.fen(), me), dev = g.find((y) => y.id === 'develop'), king = g.find((y) => y.id === 'king');
    const bits = [dev.done ? 'piezas menores desarrolladas' : `te falta sacar ${dev.left} ${dev.left === 1 ? 'pieza menor' : 'piezas menores'}`, king.done ? 'rey enrocado' : 'rey sin enrocar'];
    out.push(`Tu apertura: ${bits.join(', ')}.`);
  }
  let ev = null;
  if (S.step <= 0) ev = x.game.analysis?.evals?.[at];
  else if (S.step === 1 && S.data) ev = S.mode === 'good' ? null : S.data.e1;
  if (S.mode === 'good' && S.step === 0 && S.data) ev = S.data.e0;
  if (ev && !(hide && S.step === 0)) out.push(evalWords(ev.cpW, ev.mate, me));
  return `<b class="of-com-t">Comentario</b><ul>${out.map((y) => `<li>${y}</li>`).join('')}</ul>`;
}
const ofSeq = () => (OF.mode === 'try' || !OF.data ? [] : OF.data[OF.mode]);
function ofTo(s) { if (!OF?.x) return; OF.step = Math.max(-OF.x.path.length, Math.min(ofSeq().length, s)); ofDraw(); }
function ofMode(m) {
  const S = OF;
  if (m !== 'try' && !S.data) { toast('El motor está revisando la posición…'); return; }
  if (m === 'good' && !S.solved) { S.failed = true; S.solved = true; ofScore(false); }   // ver la respuesta no cuenta como resuelto
  S.mode = m; S.step = m === 'try' ? 0 : 1; S.msg = null; ofDraw();
}
function ofDraw() {
  const S = OF, x = S.x, sans = [...x.path, ...ofSeq()], at = x.path.length + S.step;
  const c = new Chess(); let last, prev = null;
  for (let i = 0; i < at; i++) { prev = c.fen(); const m = c.move(sans[i]); last = [m.from, m.to]; }
  const me = x.fen.split(' ')[1], mine = S.mode === 'try' && S.step === 0 && !S.busy && !S.solved;
  ofCg.set({ fen: c.fen(), orientation: colorName(me), turnColor: colorName(c.turn()), lastMove: last, check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: mine ? colorName(me) : undefined, dests: mine ? dests(c) : new Map() } });
  ofCg.setAutoShapes([]);
  const strip = $('#ofMoves');
  strip.innerHTML = sans.map((s, i) => { const st = i + 1 - x.path.length; return `<button data-s="${st}" class="${st === S.step ? 'cur' : ''}${st === 0 ? ' base' : ''}" ${st === S.step ? 'aria-current="step"' : ''}>${i % 2 === 0 ? ofNum(i) + ' ' : st === 1 ? ofNum(i) + ' ' : ''}${fig(esc(s))}</button>`; }).join('');
  const cur = strip.querySelector('.cur'); strip.scrollLeft = cur ? cur.offsetLeft - strip.clientWidth / 2 + cur.offsetWidth / 2 : 0;
  $('#ofFirst').disabled = $('#ofPrev').disabled = S.step <= -x.path.length;
  $('#ofNext').disabled = S.step >= ofSeq().length; $('#ofBase').disabled = S.step === 0;
  $$('#ofMode button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.mode));
  let h, t;
  if (S.step < 0) { h = 'Cómo llegaste a la posición'; t = 'Avanza jugada a jugada, o toca «Posición» para volver al ejercicio.'; }
  else if (S.mode === 'good') {
    const d = S.data; h = `${S.msg ? S.msg + ' ' : ''}La buena era ${fig(d.good[0])}`;
    t = `${describeMove(x.fen, d.good[0], x.path.length)} ${evalWords(d.e0.cpW, d.e0.mate, me)}`;
  } else if (S.mode === 'bad') {
    const d = S.data; h = `Jugaste ${fig(esc(x.played))}`;
    // la explicación nombra la jugada buena: antes de resolver solo se muestra cómo queda la posición
    const why = S.solved ? explainOne(x.fen, x.played, d.e0, d.e1, me, fig) : '';
    t = `${why ? why + ' ' : ''}${evalWords(d.e1.cpW, d.e1.mate, me)}${d.bad.length > 1 ? ' Avanza para ver cómo te responden.' : ''}`;
  } else if (S.busy) { h = 'Comprobando tu jugada…'; t = ''; }
  else if (S.msg) [h, t] = S.msg;
  else { h = me === 'w' ? 'Juegas con blancas' : 'Juegas con negras'; t = S.solved ? 'Ya resolviste esta posición.' : `En esta posición jugaste ${fig(esc(x.played))}. ¿Cuál era la buena?`; }
  $('#ofSay').innerHTML = `<b>${h}</b><p>${t}</p>`;
  $('#ofCom').innerHTML = ofComment(c, prev, sans[at - 1], at, me);
  const end = S.k + 1 >= S.items.length;
  $('#ofBar').innerHTML = S.solved
    ? `<button class="btn primary" data-a="next">${end ? 'Terminar' : 'Siguiente'}</button><button class="btn" data-a="game">Ver partida</button>`
    : '<button class="btn" data-a="hint">Pista</button><button class="btn" data-a="stop">Salir</button>';
  $('#ofBar').onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'next') ofNextItem(); else if (a === 'stop') drawOpfix(); else if (a === 'hint') ofHint();
    else if (a === 'game') { openAnalysis(x.game, 'opfix'); A.ply = x.ply; gotoPly(x.ply); } };
}
function ofHint() {
  const S = OF; if (!S.data) { toast('El motor está revisando la posición…'); return; }
  S.mode = 'try'; S.step = 0; S.failed = true; ofScore(false);
  S.msg = ['Pista', 'Mueve la pieza marcada. Con pista no cuenta como resuelto.']; ofDraw();
  ofCg.setAutoShapes([{ orig: S.data.best.slice(0, 2), brush: 'blue' }]);
}
async function ofUserMove(from, to) {
  const S = OF, x = S?.x; if (!x || S.solved || S.busy) return;
  const t = new Chess(x.fen); let m; try { m = t.move({ from, to, promotion: 'q' }); } catch { return ofDraw(); }
  moveSound(m, t);
  S.busy = true; $('#ofSay').innerHTML = '<b>Comprobando tu jugada…</b><p></p>';
  ofCg.set({ movable: { color: undefined, dests: new Map() } });
  let good = false, same = false;
  try {
    const d = await ofCheck(x), uci = m.from + m.to + (m.promotion || '');
    same = uci === d.best;
    good = same || t.isCheckmate() || (m.san !== x.played && await mistAltOk(x.fen, uci, d.best));
    S.data = d;
  } catch { if (OF === S && S.x === x) { S.busy = false; S.msg = ['No pude comprobar tu jugada', 'Inténtalo de nuevo.']; ofDraw(); } return; }
  if (OF !== S || S.x !== x) return;
  S.busy = false;
  if (good) {
    beep(660, 0.12, 'sine', 0.18); vibrate([20, 30, 20]);
    S.solved = true; ofScore(!S.failed); S.mode = 'good'; S.step = 1;
    S.msg = same ? '¡Correcto!' : `${fig(m.san)} también sirve.`;
  } else {
    beep(180, 0.12, 'square', 0.12); vibrate(60);
    S.failed = true; ofScore(false);
    S.msg = [m.san === x.played ? `${fig(m.san)} es la que jugaste` : `${fig(m.san)} no es`, 'Intenta otra vez, o toca «La buena» para verla.'];
  }
  ofDraw();
}
// guarda el primer resultado de cada posición; el grupo se da por aprendido si todas salieron a la primera
function ofScore(ok) {
  const S = OF, it = S.it; if (it.scored) return;
  it.scored = true; S.seen++; if (ok) S.okN++;
  S.res.set(it.g, [...(S.res.get(it.g) || []), ok]); ofRecord(it);
  window.dispatchEvent(new CustomEvent('jaque:mistake', { detail: { ok } }));
}
function ofRecord(it) {
  const r = OF.res.get(it.g); if (r.length < it.of) return;
  const real = r.filter((v) => v !== null), old = state.opfix[it.g.id] || {};
  if (!real.length) state.opfix[it.g.id] = { no: 1, due: 9e15 };
  else if (real.every(Boolean)) { const n = (old.s || 0) + 1; state.opfix[it.g.id] = { s: n, ok: true, tries: (old.tries || 0) + 1, due: Date.now() + SRS_DAYS[Math.min(n, SRS_DAYS.length) - 1] * DAY }; }
  else state.opfix[it.g.id] = { s: 0, ok: false, tries: (old.tries || 0) + 1, due: Date.now() };
  save();
}
function ofEnd() {
  const S = OF; OF = null; $('#opfixBack').classList.remove('hidden');
  track('opfix_session', { n: S.seen, ok: S.okN });
  $('#opfixBody').innerHTML = `<h2>Mis aperturas</h2><div class="pzmsg good">${S.seen ? `Listo: ${S.okN} de ${S.seen} a la primera.` : 'El motor revisó estas jugadas con más tiempo y eran buenas: las sacamos de tu lista.'}</div>
    ${S.seen ? `<p class="muted small center">${S.okN === S.seen ? 'Volverán en unos días para que no se te olviden.' : 'Las que fallaste quedan pendientes para hoy.'}</p>` : ''}
    <div class="pzbar"><button class="btn primary" id="ofBack">Volver</button></div>`;
  $('#ofBack').onclick = drawOpfix;
}
document.addEventListener('keydown', (e) => {
  if (!OF?.x || !$('#tab-opfix').classList.contains('active') || !$('#home').classList.contains('active') || /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === 'ArrowLeft') ofTo(OF.step - 1); else if (e.key === 'ArrowRight') ofTo(OF.step + 1);
});

// ================================================================ Analizar una partida (tablero libre o PGN)
let AS = null;
function asSync() {
  const c = AS.chess, hist = c.history({ verbose: true });
  const last = hist.length ? [hist.at(-1).from, hist.at(-1).to] : undefined;
  AS.cg.set({ fen: c.fen(), orientation: AS.flip ? 'black' : 'white', turnColor: colorName(c.turn()),
    lastMove: last, check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { free: false, color: colorName(c.turn()), dests: dests(c), showDests: P.dests } });
  $('#anaSetupMoves').innerHTML = hist.map((m, i) => (i % 2 === 0 ? `<span class="n">${i / 2 + 1}.</span>` : '') + `<span>${fig(m.san)}</span>`).join('')
    || '<span class="n empty">Mueve las piezas o importa un PGN</span>';
  const strip = $('#anaSetupMoves'); strip.scrollLeft = strip.scrollWidth;
}
function asAskPromo(color) {
  return new Promise((resolve) => {
    const el = $('#asPromo');
    const g = color === 'w' ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' };
    el.innerHTML = Object.entries(g).map(([k, v]) => `<button data-p="${k}" aria-label="${{ q: 'dama', r: 'torre', b: 'alfil', n: 'caballo' }[k]}">${v}</button>`).join('');
    el.classList.remove('hidden');
    el.onclick = (e) => { const b = e.target.closest('button'); el.classList.add('hidden'); resolve(b ? b.dataset.p : null); };
  });
}
function asMove(from, to) {
  const c = AS.chess, pc = c.get(from);
  const apply = (promo) => { try { c.move({ from, to, promotion: promo }); } catch {} asSync(); };
  if (pc && pc.type === 'p' && (to[1] === '8' || to[1] === '1')) { asAskPromo(pc.color).then((p) => { if (p) apply(p); else asSync(); }); return; }
  apply(undefined);
}
function renderAnalyze() {
  if (!AS) AS = { chess: new Chess(), flip: false, cg: null, startFen: null };
  if (!AS.cg) AS.cg = Chessground($('#anaSetupBoard'), { animation: { duration: 150 }, movable: { free: false, events: { after: asMove } }, drawable: { enabled: true } });
  asSync(); requestAnimationFrame(() => { try { AS.cg.redrawAll(); } catch {} });
}
TAB_HOOKS.analyze = renderAnalyze;
$('#asFlip').onclick = () => { AS.flip = !AS.flip; asSync(); };
$('#asUndo').onclick = () => { AS.chess.undo(); asSync(); };
$('#asReset').onclick = () => { AS.chess = new Chess(); AS.startFen = null; asSync(); };
$('#asPgn').onclick = () => {
  openSheet(`<div class="sheethead"><b>Importar PGN</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Pega el PGN de una partida (o una posición FEN) y la cargo en el tablero.</p>
    <textarea id="pgnIn" rows="7" style="width:100%;resize:vertical" placeholder="[Event &quot;…&quot;]&#10;1. e4 e5 2. Nf3 …"></textarea>
    <div class="small lgerr" id="pgnErr" role="alert"></div>
    <button class="btn big primary" id="pgnLoad">Cargar</button>`, (box) => {
    box.querySelector('#pgnLoad').onclick = () => {
      const txt = box.querySelector('#pgnIn').value.trim(); const err = box.querySelector('#pgnErr');
      if (!txt) { err.textContent = 'Pega un PGN primero.'; return; }
      const c = new Chess();
      try {
        if (/^[rnbqkpRNBQKP1-8]+\/[rnbqkpRNBQKP1-8/]+\s[wb]\s/.test(txt)) c.load(txt);
        else c.loadPgn(txt, { strict: false });
      } catch { err.textContent = 'No pude leer ese PGN. Revisa que esté completo.'; return; }
      if (!c.history().length && c.fen() === new Chess().fen()) { err.textContent = 'No encontré jugadas en ese PGN.'; return; }
      AS.chess = c; AS.startFen = (c.header().SetUp === '1' && c.header().FEN) ? c.header().FEN : null; closeSheet(); asSync(); toast('PGN cargado');
    };
  });
};
$('#asFen').onclick = () => {
  openSheet(`<div class="sheethead"><b>Posición FEN</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Pega una posición en notación FEN. El bando a mover va dentro del FEN (<code>w</code> o <code>b</code>).</p>
    <input id="fenIn" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="rnbqkbnr/pppppppp/… w KQkq - 0 1" style="width:100%">
    <div class="small lgerr" id="fenErr" role="alert"></div>
    <button class="btn big primary" id="fenLoad">Cargar</button>`, (box) => {
    box.querySelector('#fenLoad').onclick = () => {
      const txt = box.querySelector('#fenIn').value.trim(), err = box.querySelector('#fenErr');
      if (!txt) { err.textContent = 'Pega un FEN primero.'; return; }
      const c = new Chess();
      try { c.load(txt); } catch { err.textContent = 'Ese FEN no es válido.'; return; }
      AS.chess = c; AS.startFen = txt; closeSheet(); asSync(); toast('Posición cargada');
    };
  });
};
$('#asAnalyze').onclick = async () => {
  const c = AS.chess, sans = c.history();
  if (!sans.length && !AS.startFen) { toast('Haz algunas jugadas o carga una posición'); return; }
  const op = AS.startFen ? null : await classify(sans).catch(() => null);
  const rec = { id: 'ana-' + Date.now(), sans, startFen: AS.startFen || undefined, myColor: 'w', names: { w: 'Blancas', b: 'Negras' }, opp: { name: 'Negras' },
    result: c.isCheckmate() ? (c.turn() === 'w' ? '0-1' : '1-0') : null, opening: op ? op.name : null, eco: op ? op.eco : null,
    date: Date.now(), pgn: c.pgn() };
  openAnalysis(rec, 'analyze');
};

TAB_HOOKS.train = async () => {
  const set = (id, txt, hot) => { const el = $('#' + id); if (el) { el.textContent = txt; el.classList.toggle('hot', !!hot); } };
  const streak = pzStreak(), today = state.pz.days.includes(todayKey());
  set('hubPuzzle', today ? (streak > 1 ? `Racha de ${streak} días` : 'Hecho hoy') : 'Problema del día', !today);
  set('hubEndgames', `${DRILLS.filter((d) => state.drills[d.id]?.done).length} de ${DRILLS.length}`);
  set('hubVision', state.vision.find ? `Récord ${state.vision.find}` : '');
  const now = Date.now();
  const mist = mistakesFrom(state.games.filter((g) => g.analysis && !g.variant)).filter((x) => { const st = state.mist?.[x.key]; return !st || !st.ok || (st.due && st.due <= now); }).length;
  set('hubMistakes', mist ? `${mist} por repasar` : '', mist);
  const ofN = Object.values(state.opfix || {}).filter((x) => !x.no && x.due <= now).length;
  set('hubOpfix', state.opfixSeen ? (ofN ? `${ofN} por repasar` : '') : 'Nuevo', !state.opfixSeen || ofN);
  let repDue = 0, repN = 0;
  for (const c of ['w', 'b']) { const r = state.rep[c]; if (!r) continue; repN += r.lines.length; const cid = 'rep-' + c; repDue += r.lines.filter((_, i) => { const s = lineState(cid, i); return s && s.due <= now; }).length; }
  set('hubRep', repDue ? `${repDue} por repasar` : repN ? `${repN} líneas` : '', repDue);
  const list = await loadCourses().catch(() => null); if (!list) return;
  let due = 0, learned = 0; for (const co of list) { const st = courseStats(co); due += st.due; learned += st.learned; }
  set('hubCourses', due ? `${due} por repasar` : learned ? `${learned} aprendidas` : '', due);
};
function openCourse(co) {
  const el = $('#coursesBody');
  $('#coursesBack').classList.add('hidden');
  const st = courseStats(co);
  const next = co.lines.findIndex((_, i) => !lineState(co.id, i));
  el.innerHTML = `<button class="btn ghost small back" id="crsBack">‹ Cursos</button>
    <h2 style="margin-bottom:4px">${esc(co.name)}</h2><div class="muted small">${co.color === 'w' ? 'Con blancas' : 'Con negras'} · ${st.learned}/${st.total} líneas aprendidas</div>
    <p class="small">${esc(co.desc)}</p>
    <div class="row gap">${next >= 0 ? `<button class="btn primary" id="crsLearn">Aprender: ${esc(co.lines[next].name)}</button>` : ''}${st.due ? `<button class="btn${next < 0 ? ' primary' : ''}" id="crsDue">Repasar (${st.due})</button>` : ''}</div>
    <div class="clines">${co.lines.map((l, i) => `<div class="cline" data-i="${i}"><div><b>${esc(l.name)}</b><div class="muted small">${l.sans.slice(0, 6).map((x, k) => (k % 2 === 0 ? `${k / 2 + 1}.` : '') + fig(x)).join(' ')}…</div>${dueLabel(lineState(co.id, i))}</div>
      <div class="cbtns"><button class="btn small" data-learn="${i}">${lineState(co.id, i) ? 'Ver' : 'Aprender'}</button>${lineState(co.id, i) ? `<button class="btn small" data-rev="${i}">Repasar</button>` : ''}</div></div>`).join('')}</div>
    <div class="card" style="margin-top:12px"><b>Llévala a la práctica</b>
      <div class="row gap" style="margin-top:8px;flex-wrap:wrap"><button class="btn small" id="crsBot">Jugar contra el bot desde la línea</button></div></div>`;
  $('#crsBack').onclick = renderCourses;
  const back = () => openCourse(co);
  $('#crsLearn') && ($('#crsLearn').onclick = () => courseSession([{ co, i: next }], true, back));
  $('#crsDue') && ($('#crsDue').onclick = () => courseSession(co.lines.map((_, i) => ({ co, i })).filter((x) => lineState(co.id, x.i)?.due <= Date.now()), false, back));
  el.querySelector('.clines').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.learn != null) courseSession([{ co, i: +b.dataset.learn }], true, back);
    if (b.dataset.rev != null) courseSession([{ co, i: +b.dataset.rev }], false, back);
  };
  $('#crsBot').onclick = () => {
    const pool = co.lines.filter((_, i) => lineState(co.id, i));
    const l = (pool.length ? pool : co.lines)[Math.floor(Math.random() * (pool.length || co.lines.length))];
    const n = Math.min(l.sans.length, 12);
    startBotGame(co.color, state.lastSetup.level, 'none', { practice: true, sans: l.sans.slice(0, n), startSans: l.sans.slice(0, n) });
    toast(`Práctica: ${co.name} · ${l.name} · nivel ${state.lastSetup.level}`, 3200);
  };
}
// items: [{co, i}]; learn = con flechas y comentarios
function courseSession(items, learn, onExit) {
  if (!items.length) { toast('No hay líneas para repasar ahora'); return onExit(); }
  $('#coursesBack').classList.add('hidden');
  let k = 0, okN = 0;
  pzClaim('#coursesBody');
  $('#coursesBody').innerHTML = `<div class="row between"><h2 style="margin:0" id="crsTitle"></h2><span class="muted small" id="pzInfo"></span></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    <div class="muted small center" id="pzSrc" style="margin-top:6px"></div>
    <div class="pzbar" id="pzBar"></div>`;
  pzCg = null;
  const next = () => {
    if (k >= items.length) {
      PZ = null;
      $('#pzMsg').innerHTML = learn ? 'Línea aprendida. Ya puedes repasarla sin ayuda.' : `Repaso listo: ${okN} de ${items.length} sin errores.`;
      $('#pzBar').innerHTML = `${learn ? '<button class="btn primary" id="crsNow">Repasar sin ayuda</button>' : ''}<button class="btn${learn ? '' : ' primary'}" id="crsOut">Volver</button>`;
      $('#crsOut').onclick = onExit;
      $('#crsNow') && ($('#crsNow').onclick = () => courseSession(items, false, onExit));
      return;
    }
    const { co, i } = items[k++];
    const l = co.lines[i];
    $('#crsTitle').textContent = co.name;
    $('#pzInfo').textContent = items.length > 1 ? `${k} / ${items.length}` : '';
    $('#pzSrc').textContent = `${l.name}${learn ? '' : ' · sin ayuda'}`;
    let res = null, handled = false;
    startPuzzle({ fen: new Chess().fen(), moves: l.moves, opp: co.color === 'b', learn, notes: learn ? l.notes : null }, (ok) => { res = ok; });
    pzMsg(learn ? 'Sigue las flechas y lee los comentarios.' : `Juega la línea de memoria (${co.color === 'w' ? 'blancas' : 'negras'}).`);
    PZ.renderBar = () => {
      if (PZ.done && !handled) {
        handled = true;
        const cs = (state.courses[co.id] ||= {});
        const s = cs[i];
        if (learn) { if (!s) cs[i] = { s: 0, due: Date.now(), at: Date.now() }; }
        else if (res) { okN++; const n = (s?.s || 0) + 1; cs[i] = { s: n, due: Date.now() + SRS_DAYS[Math.min(n, SRS_DAYS.length) - 1] * DAY, at: Date.now() }; }
        else cs[i] = { s: 0, due: Date.now(), at: Date.now() };
        save();
        if (!learn) pzMsg(res ? `¡Bien! La verás de nuevo en ${SRS_DAYS[Math.min(cs[i].s, SRS_DAYS.length) - 1]} día${cs[i].s > 1 ? 's' : ''}.` : 'Con errores: esta línea vuelve hoy.', res ? 'good' : 'bad');
        else pzMsg('Línea completa.', 'good');
        window.dispatchEvent(new CustomEvent('jaque:course', { detail: { learn, ok: !!res } }));
      }
      $('#pzBar').innerHTML = PZ.done
        ? `<button class="btn primary" id="crsNext">${k >= items.length ? 'Terminar' : 'Siguiente'}</button>`
        : `${learn ? '' : '<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver línea</button>'}<button class="btn" id="crsStop">Salir</button>`;
      $('#crsNext') && ($('#crsNext').onclick = next);
      $('#pzHint') && ($('#pzHint').onclick = pzHint);
      $('#pzSol') && ($('#pzSol').onclick = pzShowSolution);
      $('#crsStop') && ($('#crsStop').onclick = () => { PZ = null; onExit(); });
    };
    renderPzBar();
  };
  next();
}

// ---------------------------------------------------------------- problemas
state.pz ||= { r: 1200, g: 0, ok: 0, ids: {}, days: [], bestRun: 0 };
// Los problemas vienen de la base abierta de Lichess (CC0): ~15.700 elegidos por calidad (muy jugados y
// bien evaluados, rating confiable, sin jugadas propias forzadas). El servidor entrega el siguiente cerca de
// tu rating y sin repetir; vendor/puzzles.json es un set chico para usar sin conexión.
let PUZZLES = null, PZ_DAILY = null;
const loadPuzzles = () => (PUZZLES ||= fetch('vendor/puzzles.json').then((r) => r.json()).then((xs) => xs.map(pzNorm)));
const PZ_THEMES = {
  fork: 'Horquilla', pin: 'Clavada', skewer: 'Enfilada', discoveredAttack: 'Ataque a la descubierta', discoveredCheck: 'Jaque a la descubierta',
  doubleCheck: 'Jaque doble', sacrifice: 'Sacrificio', deflection: 'Desviación', attraction: 'Atracción', clearance: 'Despeje',
  capturingDefender: 'Eliminar al defensor', intermezzo: 'Jugada intermedia', hangingPiece: 'Pieza colgada', trappedPiece: 'Pieza atrapada',
  quietMove: 'Jugada tranquila', defensiveMove: 'Jugada defensiva', kingsideAttack: 'Ataque al rey', exposedKing: 'Rey expuesto',
  mateIn1: 'Mate en 1', mateIn2: 'Mate en 2', mateIn3: 'Mate en 3', mateIn4: 'Mate en 4', backRankMate: 'Mate del pasillo',
  advancedPawn: 'Peón avanzado', promotion: 'Coronación', zugzwang: 'Zugzwang', opening: 'Apertura', middlegame: 'Medio juego',
  endgame: 'Finales', rookEndgame: 'Finales de torre', pawnEndgame: 'Finales de peones', bishopEndgame: 'Finales de alfil',
  knightEndgame: 'Finales de caballo', queenEndgame: 'Finales de dama',
};
// temas que se ofrecen para entrenar, agrupados
const PZ_THEME_GROUPS = [
  ['Tácticas', ['fork', 'pin', 'skewer', 'discoveredAttack', 'doubleCheck', 'sacrifice', 'deflection', 'attraction', 'capturingDefender', 'intermezzo', 'hangingPiece', 'trappedPiece', 'quietMove', 'defensiveMove']],
  ['Mates', ['mateIn1', 'mateIn2', 'mateIn3', 'backRankMate', 'kingsideAttack']],
  ['Fases', ['opening', 'middlegame', 'endgame', 'rookEndgame', 'pawnEndgame', 'promotion', 'zugzwang']],
];
function pzNorm(x) {
  const themes = x.themes || [];
  const order = Object.keys(PZ_THEMES);   // tácticas primero, fases al final
  const tags = themes.filter((t) => PZ_THEMES[t] && !['opening', 'middlegame', 'endgame'].includes(t))
    .sort((x, y) => order.indexOf(x) - order.indexOf(y)).map((t) => PZ_THEMES[t]).slice(0, 3);
  return { id: x.id, fen: x.fen, moves: x.moves, opp: true, n: Math.floor(x.moves.length / 2), mate: themes.some((t) => t.startsWith('mate')),
    r: x.r, themes, src: x.src || (tags.length ? tags.join(' · ') : 'Partida real'), lichess: !x.src };
}
// pide problemas al servidor; sin conexión los toma del set incluido en la app
async function fetchPuzzles({ rating = null, theme = null, count = 5, exclude = [] } = {}) {
  const r = rating ?? (loggedIn() ? null : pzRating().r);
  if (cloud.enabled) {
    try {
      const ex = [...exclude, ...(loggedIn() ? [] : Object.keys(state.pz.ids).slice(-300))];
      const rows = await rpc('next_puzzles', { p_rating: r, p_count: count, p_theme: theme, p_exclude: ex });
      if (rows && rows.length) return rows.map(pzNorm);
    } catch {}
  }
  const list = await loadPuzzles(), target = r ?? pzRating().r;
  const pool = list.filter((p) => !exclude.includes(p.id) && (!theme || p.themes.includes(theme)));
  for (const w of [100, 200, 400, 3000]) {
    const c = pool.filter((p) => !state.pz.ids[p.id] && Math.abs(p.r - target) <= w);
    if (c.length) return [c[Math.floor(Math.random() * c.length)]];
  }
  return pool.length ? [pool[Math.floor(Math.random() * pool.length)]] : [];
}
async function getDaily() {
  if (PZ_DAILY && PZ_DAILY.day === todayKey()) return PZ_DAILY.p;
  let p = null;
  if (cloud.enabled) { try { const x = await rpc('daily_puzzle'); if (x) p = pzNorm(x); } catch {} }
  if (!p) {
    const pool = (await loadPuzzles()).filter((x) => x.r >= 1300 && x.r <= 1900);
    p = pool[(Math.floor(Date.parse(todayKey() + 'T12:00:00Z') / DAY) * 7919) % pool.length];
  }
  PZ_DAILY = { day: todayKey(), p };
  return p;
}
const todayKey = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
function pzStreak() {
  const days = new Set(state.pz.days);
  let n = 0; const d = new Date();
  if (!days.has(todayKey(d))) d.setDate(d.getDate() - 1);   // la racha sigue viva hasta que termine hoy
  while (days.has(todayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function pzRating() { return loggedIn() && cloud.profile && cloud.profile.pz_r != null ? { r: cloud.profile.pz_r, g: cloud.profile.pz_g } : { r: state.pz.r, g: state.pz.g }; }
async function syncPuzzles() {
  if (!loggedIn()) return;
  try {
    const d = await rpc('my_puzzles');
    for (const id of d.ids || []) state.pz.ids[id] = 1;
    state.pz.days = [...new Set([...(d.days || []), ...state.pz.days])].sort().reverse().slice(0, 400);
    save();
  } catch {}
}
async function recordPuzzle(p, ok) {
  const first = !state.pz.ids[p.id];
  state.pz.ids[p.id] = 1;
  if (ok) { const t = todayKey(); if (!state.pz.days.includes(t)) state.pz.days.unshift(t); }
  let delta = 0;
  if (loggedIn()) {
    try { const r = await rpc('record_puzzle', { p_id: p.id, p_rating: p.r, p_ok: ok }); delta = r.delta; await refreshProfile(); } catch {}
  } else if (first) {
    const s = state.pz;
    const exp = 1 / (1 + Math.pow(10, (p.r - s.r) / 400));
    delta = Math.round((s.g < 20 ? 40 : 20) * ((ok ? 1 : 0) - exp));
    s.r = Math.max(100, s.r + delta); s.g++; if (ok) s.ok++;
  }
  save();
  window.dispatchEvent(new CustomEvent('jaque:puzzle', { detail: { id: p.id, ok, delta } }));
  return delta;
}

async function renderPuzzles(view = 'menu') {
  if (view !== 'menu') return;
  drawPzMenu();
  syncPuzzles().then(() => { if ($('#pzMenu')) drawPzMenu(); });
  getDaily().then(() => { if ($('#pzMenu')) drawPzMenu(); });
}
TAB_HOOKS.puzzles = () => renderPuzzles();
function drawPzMenu() {
  const { r, g } = pzRating();
  const daily = PZ_DAILY && PZ_DAILY.day === todayKey() ? PZ_DAILY.p : null;
  const dailyDone = !!(daily && state.pz.ids[daily.id]);
  const streak = pzStreak();
  $('#puzzlesBody').innerHTML = `<div id="pzMenu">
    <h2>Problemas</h2>
    <div class="pzstats">
      <div><b>${r}${provisional('pz', g) ? '<i>?</i>' : ''}</b><span>rating</span></div>
      <div><b class="streakn">${ico('flame')} ${streak}</b><span>${streak === 1 ? 'día seguido' : 'días seguidos'}</span></div>
      <div><b>${Math.max(state.pz.bestRun || 0, cloud.profile?.pz_best_run || 0)}</b><span>mejor racha</span></div>
    </div>
    <div class="hub">
      <button class="hubcard wide" data-pz="daily"><span class="hi">${ico('calendar')}</span><b>Problema del día ${dailyDone ? '✓' : ''}</b><small>${dailyDone ? 'Ya lo hiciste hoy. Vuelve mañana para mantener la racha.' : 'Resuélvelo para mantener tu racha de días'}</small></button>
      <button class="hubcard" data-pz="rated"><span class="hi">${ico('trend')}</span><b>Con rating</b><small>Problemas a tu nivel; sube o baja tu rating</small></button>
      <button class="hubcard" data-pz="themes"><span class="hi">${ico('target')}</span><b>Por tema</b><small>Horquillas, clavadas, mates, finales…</small></button>
      ${state.diag && MIST_PATTERNS[state.diag.kind] ? `<button class="hubcard wide" data-pz="diag"><span class="hi">${ico('target')}</span><b>Tu punto débil: ${MIST_PATTERNS[state.diag.kind].t.toLowerCase()}</b><small>10 problemas elegidos según los errores de tus partidas</small></button>` : `<button class="hubcard wide" data-pz="mist"><span class="hi">${ico('target')}</span><b>Entrena según tus errores</b><small>Analizamos tus partidas y te decimos qué practicar</small></button>`}
      <button class="hubcard wide" data-pz="run"><span class="hi">${ico('zap')}</span><b>Racha</b><small>Cada vez más difíciles; un error y se acaba</small></button>
    </div>
    <p class="muted small">Más de 15.000 problemas de partidas reales, de la base abierta de Lichess, con rating medido por millones de intentos.</p>
  </div>`;
  $('#puzzlesBody').onclick = (e) => {
    const b = e.target.closest('[data-pz]'); if (!b) return;
    if (b.dataset.pz === 'themes') drawPzThemes();
    else if (b.dataset.pz === 'diag') { const P = MIST_PATTERNS[state.diag.kind]; track('diag_train', { kind: state.diag.kind, from: 'puzzles' }); pzSession('plan', null, { title: P.t, th: P.th, total: 10, back: 'puzzles' }); }
    else if (b.dataset.pz === 'mist') goTab('mistakes');
    else pzSession(b.dataset.pz);
  };
}
function drawPzThemes() {
  $('#puzzlesBody').innerHTML = `<div class="row between"><h2 style="margin:0">Por tema</h2><button class="btn small ghost" id="pzThBack">‹ Problemas</button></div>
    <p class="muted small">Problemas de ese tema cerca de tu nivel. Cuentan para tu rating.</p>
    ${PZ_THEME_GROUPS.map(([g, ts]) => `<div class="list-title">${g}</div><div class="pzthemes">${ts.map((t) => `<button class="btn small" data-pzth="${t}">${PZ_THEMES[t]}</button>`).join('')}</div>`).join('')}`;
  $('#pzThBack').onclick = () => renderPuzzles();
  $('#puzzlesBody').onclick = (e) => { const b = e.target.closest('[data-pzth]'); if (b) pzSession('theme', b.dataset.pzth); };
}
function pzLayout(title) {
  pzClaim('#puzzlesBody');
  $('#puzzlesBody').innerHTML = `<div class="row between"><h2 style="margin:0">${title}</h2><span class="muted small" id="pzInfo"></span></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    <div class="muted small center" id="pzSrc" style="margin-top:6px"></div>
    <div class="pzbar" id="pzBar"></div>`;
  pzCg = null;
}
function pzSession(kind, theme = null, plan = null) {
  const sess = { kind, theme, run: 0, lives: 1, seen: new Set(), queue: [], done: 0, ok: 0 };
  const title = kind === 'plan' ? plan.title : kind === 'theme' ? PZ_THEMES[theme] : { daily: 'Problema del día', rated: 'Con rating', run: 'Racha' }[kind];
  pzLayout(title);
  const pick = async () => {
    if (kind === 'daily') return getDaily();
    if (kind === 'run') {
      const xs = await fetchPuzzles({ rating: 700 + sess.run * 90, count: 1, exclude: [...sess.seen] });
      return xs[0];
    }
    sess.queue = sess.queue.filter((p) => !sess.seen.has(p.id) && !state.pz.ids[p.id]);
    if (!sess.queue.length) {
      const th = kind === 'plan' ? plan.th[Math.floor(Math.random() * plan.th.length)] : kind === 'theme' ? theme : null;
      sess.queue = await fetchPuzzles({ theme: th, count: 5, exclude: [...sess.seen] });
    }
    return sess.queue.shift();
  };
  const next = async () => {
    if (kind === 'plan' && sess.done >= plan.total) {
      pzMsg(`Entrenamiento terminado: <b>${sess.ok} de ${sess.done}</b> resueltos.${sess.ok >= sess.done * 0.7 ? ' ¡Muy bien!' : ' Vuelve a intentarlo mañana: la repetición es lo que funciona.'}`, sess.ok >= sess.done * 0.7 ? 'good' : '');
      $('#pzBar').innerHTML = '<button class="btn primary" id="pzPlanBack">Volver a Mis errores</button><button class="btn" id="pzPlanMore">10 más</button>';
      $('#pzPlanBack').onclick = () => { PZ = null; goTab(plan.back || 'puzzles'); };
      $('#pzPlanMore').onclick = () => { sess.done = 0; sess.ok = 0; next(); };
      track('diag_done', { title: plan.title, ok: sess.ok, n: sess.done });
      return;
    }
    pzMsg('<span class="muted">Buscando problema…</span>');
    const p = await pick();
    if (!p) { pzMsg('No encontramos más problemas para esta selección.', 'bad'); return; }
    sess.seen.add(p.id);
    // los temas son una pista: se muestran solo al terminar el problema
    $('#pzSrc').textContent = p.lichess ? 'De una partida real · Lichess' : `De ${p.src}`;
    $('#pzInfo').textContent = kind === 'run' ? `Resueltos: ${sess.run}` : kind === 'plan' ? `${sess.done + 1} de ${plan.total} · problema ${p.r}` : `Problema ${p.r}`;
    startPuzzle(p, async (ok) => {
      if (p.lichess) $('#pzSrc').textContent = `Temas: ${p.src} · Lichess`;
      if (kind === 'run') {
        if (ok) { sess.run++; $('#pzInfo').textContent = `Resueltos: ${sess.run}`; }
        else {
          const prev = Math.max(state.pz.bestRun || 0, cloud.profile?.pz_best_run || 0);
          if (sess.run > (state.pz.bestRun || 0)) { state.pz.bestRun = sess.run; save(); }
          if (loggedIn()) rpc('record_puzzle_run', { p_score: sess.run }).then(refreshProfile).catch(() => {});
          window.dispatchEvent(new CustomEvent('jaque:run', { detail: { score: sess.run } }));
          pzMsg(`Se acabó la racha: <b>${sess.run}</b>${sess.run > prev ? ' · ¡nuevo récord!' : ''}`, 'bad');
          sess.over = true;
        }
        renderPzBar();
        return;
      }
      if (kind === 'plan') { sess.done++; if (ok) sess.ok++; }
      const d = await recordPuzzle(p, ok);
      $('#pzInfo').innerHTML = `${kind === 'plan' ? `${sess.done} de ${plan.total} · ` : ''}Problema ${p.r} · tu rating ${pzRating().r} ${d ? `<b style="color:${d > 0 ? 'var(--good)' : 'var(--bad-text)'}">${d > 0 ? '+' : ''}${d}</b>` : ''}`;
    });
    PZ.renderBar = () => {
      const bar = $('#pzBar'); if (!bar) return;
      const solved = PZ.done;
      bar.innerHTML = solved || sess.over
        ? `${kind === 'daily' ? '' : `<button class="btn primary" id="pzNext">${sess.over ? 'Empezar otra racha' : 'Siguiente'}</button>`}<button class="btn" id="pzMenuBtn">Menú</button>`
        : `<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver solución</button><button class="btn" id="pzMenuBtn">Menú</button>`;
      $('#pzNext') && ($('#pzNext').onclick = () => { if (sess.over) { sess.run = 0; sess.over = false; sess.seen.clear(); } next(); });
      $('#pzHint') && ($('#pzHint').onclick = pzHint);
      $('#pzSol') && ($('#pzSol').onclick = () => { if (kind === 'run' && !PZ.reported) { PZ.cb(false); PZ.reported = true; } pzShowSolution(); });
      $('#pzMenuBtn').onclick = () => { PZ = null; kind === 'plan' ? goTab(plan.back || 'puzzles') : kind === 'theme' ? drawPzThemes() : renderPuzzles(); };
    };
    PZ.renderBar();
  };
  next();
}

// ---------------------------------------------------------------- mis errores
state.mist ||= {};   // key -> { ok, tries, due }
let MIST_GAMES = null;
async function myGamesForMistakes() {
  await EXT_READY;
  let games = state.games.filter((g) => !g.practice && !g.variant && g.mode !== 'local' && g.sans?.length >= 10);
  if (loggedIn()) {
    try {
      const rows = await rpc('my_games', { p_limit: 150 });
      await loadProfiles(rows.flatMap((r) => [r.white, r.black]));
      const cloudRecs = rows.map(rowToRec).filter((r) => !r.variant);
      const ids = new Set(cloudRecs.map((r) => r.id));
      games = [...cloudRecs, ...games.filter((g) => !g.cloudId || !ids.has(g.cloudId))];
    } catch {}
  }
  games = games.concat(EXT.games.filter((g) => g.sans.length >= 10));
  return games.sort((x, y) => y.date - x.date);
}
function mistakesFrom(games) {
  const out = [];
  for (const g of games) {
    const an = g.analysis; if (!an || !an.moves) continue;
    an.moves.forEach((m, i) => {
      const side = i % 2 === 0 ? 'w' : 'b';
      if (side !== g.myColor || !m.best || (m.cls !== 'blunder' && m.cls !== 'mistake')) return;
      const c = new Chess();
      for (let k = 0; k < i - 1; k++) c.move(g.sans[k]);
      let opp = null;
      if (i >= 1) { const mv = c.move(g.sans[i - 1]); opp = mv.from + mv.to + (mv.promotion || ''); c.undo(); }
      const key = `${g.cloud ? g.id : g.cloudId || g.id}:${i}`;
      // costo: cuánta probabilidad de ganar perdiste con la jugada (en puntos, desde tu lado)
      const e0 = an.evals?.[i], e1 = an.evals?.[i + 1];
      const myWin = (e) => { const w = winPct(clampCp(e.cpW)); return side === 'w' ? w : 100 - w; };
      const winBefore = e0 && e1 ? myWin(e0) : null, winAfter = e0 && e1 ? myWin(e1) : null;
      out.push({ id: 'm:' + key, key, fen: c.fen(), moves: opp ? [opp, m.best] : [m.best], opp: !!opp, n: 1, mist: true,
        played: g.sans[i], cls: m.cls, game: g, ply: i, date: g.date,
        winBefore, winAfter, loss: winBefore != null ? Math.max(0, winBefore - winAfter) : (m.cls === 'blunder' ? 30 : 20) });
    });
  }
  return out;
}
function clampCp(cp) { return Math.max(-1500, Math.min(1500, cp)); }
// los que más te costaron primero; a igual costo, los más recientes
const mistByCost = (x, y) => Math.round(y.loss) - Math.round(x.loss) || y.date - x.date;
const mistCostTxt = (x) => (x.winBefore != null ? ` · bajaste de ${Math.round(x.winBefore)}% a ${Math.round(x.winAfter)}% de probabilidad de ganar` : '');
// probabilidad de ganar (0–100) para `me` en `fen`, según Stockfish
async function myWinAt(fen, me, go = 'go depth 14 movetime 900') {
  const c = new Chess(fen);
  if (c.isCheckmate()) return c.turn() === me ? 0 : 100;
  if (c.isDraw()) return 50;
  const r = await getAnaEngine().search(fen, go);
  const w = winPct(clampCp(toWhiteCp(r.score, c.turn())));
  return me === 'w' ? w : 100 - w;
}
// ¿la jugada del usuario es igual de buena que la del motor? (hasta 6 puntos de diferencia)
async function mistAltOk(fen, uci, exp) {
  const me = new Chess(fen).turn();
  const after = (u) => { const t = new Chess(fen); t.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q' }); return t.fen(); };
  const wExp = await myWinAt(after(exp), me), wUser = await myWinAt(after(uci), me);
  return wUser >= wExp - 6;
}
// continuación del problema: tras la jugada buena, se sigue la línea del motor mientras sea forzada
// (capturas, jaques, coronaciones o un mate), hasta 3 jugadas tuyas (5 si es mate). Se guarda en memoria por error.
const MIST_LINES = new Map();
function mistPrepare(p) {
  if (p.linePromise) return p.linePromise;
  const apply = (ext) => { if (ext?.length && !p.lineDone) p.moves = p.moves.concat(ext); p.lineDone = true; return ext; };
  if (MIST_LINES.has(p.key)) { apply(MIST_LINES.get(p.key)); return (p.linePromise = Promise.resolve()); }
  const work = (async () => {
    const c = new Chess(p.fen);
    for (const u of p.moves) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q' });
    if (c.isGameOver()) return [];
    const r = await getAnaEngine().search(c.fen(), 'go depth 16 movetime 1200');
    const mate = r.score.mate != null && r.score.mate < 0;   // el rival (que mueve) recibe mate
    const pv = r.pv || [], ext = [];
    let mine = 1;
    for (let j = 0; j + 1 < pv.length && mine < (mate ? 5 : 3); j += 2) {
      const t = new Chess(c.fen());
      let mo, mm;
      try { mo = t.move({ from: pv[j].slice(0, 2), to: pv[j].slice(2, 4), promotion: pv[j][4] || 'q' }); mm = t.move({ from: pv[j + 1].slice(0, 2), to: pv[j + 1].slice(2, 4), promotion: pv[j + 1][4] || 'q' }); } catch { break; }
      if (!mo || !mm) break;
      if (!(mate || mm.captured || mm.promotion || t.isCheck())) break;
      c.load(t.fen()); ext.push(pv[j], pv[j + 1]); mine++;
    }
    return ext;
  })();
  // si el motor está ocupado (p. ej. analizando partidas), no se hace esperar: queda de una jugada
  const timeout = new Promise((res) => setTimeout(() => res(null), 4000));
  p.linePromise = Promise.race([work, timeout]).then((ext) => { if (ext) MIST_LINES.set(p.key, ext); apply(ext || []); }).catch(() => apply([]));
  work.then((ext) => MIST_LINES.set(p.key, ext)).catch(() => {});
  return p.linePromise;
}
// diagnóstico: agrupa tus errores por tipo (pieza sin defensa, horquilla, mate…) y propone problemas de ese tema
const MIST_PATTERNS = {
  hung: { t: 'Piezas sin defensa', d: 'Dejas piezas que el rival captura gratis.', tip: 'Antes de jugar, mira qué piezas tuyas quedan sin defensa después de tu jugada.', th: ['hangingPiece', 'trappedPiece'] },
  fork: { t: 'Horquillas', d: 'Permites que una pieza rival ataque dos de las tuyas a la vez.', tip: 'Fíjate en los saltos de caballo y en las casillas desde donde el rival ataca dos piezas.', th: ['fork'] },
  attacked: { t: 'Ataques que no ves', d: 'Pierdes piezas ante peones o piezas menores, clavadas y enfiladas.', tip: 'Pregúntate siempre: ¿qué amenaza la última jugada del rival?', th: ['pin', 'skewer', 'discoveredAttack'] },
  mateAllowed: { t: 'Amenazas de mate', d: 'Permites mates que se podían evitar.', tip: 'Cuida tu rey: revisa la última fila y las casillas cerca del enroque.', th: ['backRankMate', 'mateIn2', 'kingsideAttack'] },
  mateMissed: { t: 'Mates que se te pasan', d: 'Tenías mate y jugaste otra cosa.', tip: 'Busca primero jaques y capturas: muchas veces hay mate.', th: ['mateIn1', 'mateIn2', 'mateIn3'] },
  missedWin: { t: 'Material que no capturas', d: 'El rival deja piezas y no las tomas.', tip: 'Después de cada jugada rival, revisa si dejó algo sin defensa.', th: ['hangingPiece', 'capturingDefender', 'fork'] },
  op: { t: 'Errores en la apertura', d: 'Te equivocas en las primeras jugadas.', tip: 'Desarrolla piezas, controla el centro y enroca antes de atacar.', th: ['opening'] },
  mid: { t: 'Cálculo en el medio juego', d: 'Errores en posiciones complejas, sin una táctica clara.', tip: 'Antes de decidir, compara dos o tres candidatas y la mejor respuesta del rival.', th: ['middlegame', 'defensiveMove', 'quietMove'] },
  end: { t: 'Finales', d: 'Pierdes ventaja cuando quedan pocas piezas.', tip: 'En el final el rey es una pieza activa y los peones pasados valen oro.', th: ['endgame', 'rookEndgame', 'pawnEndgame'] },
};
const REV_CACHE = new Map();
function reviewOf(g) {
  const k = `${g.id}:${g.analysis?.moves?.length}`;
  if (!REV_CACHE.has(k)) { let r = null; try { r = buildReview(g, g.analysis); } catch {} REV_CACHE.set(k, r); }
  return REV_CACHE.get(k);
}
function diagnose(games) {
  const an = games.filter((g) => g.analysis && g.analysis.evals && !g.variant && g.myColor && !g.startFen).sort((x, y) => x.date - y.date);
  const half = Math.floor(an.length / 2);
  const by = {}, ops = {};
  an.forEach((g, gi) => {
    const r = reviewOf(g); if (!r) return;
    for (const e of Object.values(r.kinds)) {
      if (e.side !== g.myColor) continue;
      const b = (by[e.kind] ||= { kind: e.kind, n: 0, grave: 0, old: 0, recent: 0, games: new Set() });
      b.n++; if (e.cls === 'blunder') b.grave++; b.games.add(g.id);
      if (gi < half) b.old++; else b.recent++;
      if (e.phase === 'op' && g.opening) { const f = famOf(g.opening); const o = (ops[f] ||= { name: f, n: 0, games: new Set() }); o.n++; o.games.add(g.id); }
    }
  });
  const list = Object.values(by).filter((b) => MIST_PATTERNS[b.kind]).sort((a, b) => b.n + b.grave * 0.5 - (a.n + a.grave * 0.5));
  for (const b of list) {
    // tendencia: errores por partida en la mitad reciente vs la antigua (con al menos 6 partidas)
    b.trend = an.length >= 6 ? (b.recent / (an.length - half)) - (b.old / half) : 0;
  }
  const op = Object.values(ops).filter((o) => o.n >= 2).sort((a, b) => b.n - a.n)[0] || null;
  return { games: an.length, errors: list.reduce((s, b) => s + b.n, 0), list, op };
}
function diagBlock(games) {
  const D = diagnose(games);
  if (D.games < 3 || D.errors < 3) {
    return `<div class="card diag"><b>Tu diagnóstico</b><div class="muted small">Con al menos 3 partidas analizadas te diremos qué errores repites y qué entrenar. Llevas ${D.games}.</div></div>`;
  }
  const top = D.list.slice(0, 3);
  state.diag = { kind: top[0].kind, at: Date.now() }; save();
  const max = top[0].n;
  const trendTxt = (b) => (b.trend <= -0.15 ? '<span class="good small">↓ mejorando</span>' : b.trend >= 0.15 ? '<span class="bad small">↑ más seguido</span>' : '');
  return `<div class="card diag"><div class="row between"><b>Tu diagnóstico</b><span class="muted small">${D.games} partidas · ${D.errors} errores</span></div>
    <p class="muted small" style="margin:4px 0 10px">Los errores que más repites. Entrena cada uno con problemas reales de ese tema.</p>
    ${top.map((b, i) => { const P = MIST_PATTERNS[b.kind]; return `<div class="diagrow">
      <div class="row between"><b>${i + 1}. ${P.t}</b><span class="small">${b.n} ${b.n === 1 ? 'vez' : 'veces'} ${trendTxt(b)}</span></div>
      <div class="diagbar"><i style="width:${Math.round((b.n / max) * 100)}%"></i></div>
      <div class="muted small">${P.d} ${P.tip}</div>
      <button class="btn small ${i ? '' : 'primary'}" data-diag="${b.kind}">Entrenar ${P.t.toLowerCase()}</button></div>`; }).join('')}
    ${D.op ? `<div class="muted small" style="margin-top:8px">En la apertura te equivocas más con la <b>${esc(D.op.name)}</b> (${D.op.n} errores en ${D.op.games.size} partidas).</div>` : ''}
  </div>`;
}
function diagTrain(kind) {
  const P = MIST_PATTERNS[kind]; if (!P) return;
  track('diag_train', { kind });
  goTab('puzzles');
  pzSession('plan', null, { title: P.t, th: P.th, total: 10, back: 'mistakes' });
}
async function renderMistakes() {
  $('#mistakesBody').innerHTML = '<h2>Mis errores</h2><div class="muted">Cargando tus partidas…</div>';
  MIST_GAMES = await myGamesForMistakes();
  drawMistakes();
}
TAB_HOOKS.mistakes = renderMistakes;
function drawMistakes() {
  const games = MIST_GAMES || [];
  const all = mistakesFrom(games);
  const now = Date.now();
  const due = all.filter((x) => { const s = state.mist[x.key]; return !s || (!s.ok && true) || (s.due && s.due <= now); });
  const fresh = due.filter((x) => !state.mist[x.key]);
  const fixed = all.filter((x) => state.mist[x.key]?.ok).length;
  const pending = games.filter((g) => !g.analysis).slice(0, 10);
  $('#mistakesBody').innerHTML = `<h2>Mis errores</h2>
    <div class="pzstats">
      <div><b>${all.length}</b><span>errores encontrados</span></div>
      <div><b>${due.length}</b><span>para repasar</span></div>
      <div><b>${fixed}</b><span>corregidos</span></div>
    </div>
    <p class="muted small">Los errores de tus partidas analizadas, para que encuentres la jugada buena. Primero salen los que más te costaron.</p>
    ${diagBlock(games)}
    ${due.length ? `<button class="btn primary big" id="mistGo">Repasar ${Math.min(due.length, 10)} ${fresh.length ? `(${fresh.length} nuevos)` : ''}</button>` : `<div class="empty">${all.length ? 'Nada pendiente por hoy. ¡Bien!' : 'Aún no hay errores: analiza partidas para encontrarlos.'}</div>`}
    ${pending.length ? `<button class="btn big" id="mistAnalyze" style="margin-top:10px">Analizar mis ${pending.length} últimas partidas sin análisis</button><div class="muted small center" id="mistProg"></div>` : ''}`;
  $$('#mistakesBody [data-diag]').forEach((b) => (b.onclick = () => diagTrain(b.dataset.diag)));
  $('#mistGo') && ($('#mistGo').onclick = () => mistakesSession(due.sort(mistByCost).slice(0, 10)));
  $('#mistAnalyze') && ($('#mistAnalyze').onclick = async () => {
    const btn = $('#mistAnalyze'); btn.disabled = true;
    for (let i = 0; i < pending.length; i++) {
      const g = pending[i];
      try {
        await analyzeRec(g, (p) => { $('#mistProg').textContent = `Partida ${i + 1} de ${pending.length}: ${Math.round(p * 100)}%`; });
      } catch (e) { console.warn(e); }
      if (!$('#mistProg')) return;   // salió de la pantalla
    }
    drawMistakes();
  });
}
function mistakesSession(items) {
  let i = 0, okN = 0;
  pzClaim('#mistakesBody');
  $('#mistakesBody').innerHTML = `<div class="row between"><h2 style="margin:0">Mis errores</h2><span class="muted small" id="pzInfo"></span></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    <div class="muted small center" id="pzSrc" style="margin-top:6px"></div>
    <div class="pzbar" id="pzBar"></div>`;
  pzCg = null;
  const next = () => {
    if (i >= items.length) {
      $('#pzMsg').innerHTML = `Listo: ${okN} de ${items.length} correctos.`;
      $('#pzBar').innerHTML = '<button class="btn primary" id="mistBack">Volver</button>';
      $('#mistBack').onclick = drawMistakes;
      return;
    }
    const x = items[i++];
    const g = x.game;
    $('#pzInfo').textContent = `${i} / ${items.length}`;
    $('#pzSrc').innerHTML = `${new Date(g.date).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })} vs ${esc(g.opp?.name || '')} · jugaste <b>${fig(x.played)}</b> (${x.cls === 'blunder' ? 'error grave' : 'error'})${mistCostTxt(x)}`;
    startPuzzle(x, (ok) => { if (ok) okN++; mistRecord(x, ok); });
    pzMsg(`${PZ.color === 'w' ? 'Juegas con blancas' : 'Juegas con negras'}: ¿cuál era la buena?`);
    PZ.renderBar = () => {
      $('#pzBar').innerHTML = PZ.done
        ? `<button class="btn primary" id="mistNext">Siguiente</button><button class="btn" id="mistAna">Ver partida</button>`
        : `<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver solución</button><button class="btn" id="mistStop">Terminar</button>`;
      $('#mistNext') && ($('#mistNext').onclick = next);
      $('#mistAna') && ($('#mistAna').onclick = () => { openAnalysis(g, 'mistakes'); A.ply = x.ply; gotoPly(x.ply); });
      $('#pzHint') && ($('#pzHint').onclick = pzHint);
      $('#pzSol') && ($('#pzSol').onclick = pzShowSolution);
      $('#mistStop') && ($('#mistStop').onclick = () => { PZ = null; drawMistakes(); });
    };
    PZ.renderBar();
  };
  next();
}

// ---------------------------------------------------------------- preparar un rival
// Con solo su usuario de Chess.com o Lichess: su repertorio, cómo le va en cada apertura, sus errores repetidos,
// cómo convierte y defiende, el cruce con tus partidas, un plan y una partida contra el bot que juega su repertorio.
// Todo se calcula en el navegador (Stockfish incluido); no hay límite de informes.
state.rivals ||= [];   // últimos informes: { site, user, at, rep }
let RV = null;         // descarga/análisis en curso
const RV_MONTHS = [[3, '3 meses'], [6, '6 meses'], [12, '1 año']];
const RV_ANALYZE = 16;   // partidas recientes que se analizan con Stockfish para ver sus errores
const RV_EXPLOIT = {
  hung: 'Deja piezas sin defensa: después de cada jugada suya, revisa si dejó algo para capturar.',
  fork: 'Se le escapan las horquillas: busca saltos de caballo y dobles ataques.',
  attacked: 'No ve clavadas, enfiladas ni ataques a la descubierta: son tu arma.',
  mateAllowed: 'Descuida a su rey: si enroca, prepara el ataque y vigila su última fila.',
  mateMissed: 'Se le pasan los mates: aunque te ataque, puede no encontrar el remate. Defiende con calma.',
  missedWin: 'No siempre captura lo que se deja: si te equivocas, no te rindas y sigue jugando.',
  op: 'Se equivoca en la apertura: plantea líneas activas desde temprano.',
  mid: 'Comete errores de cálculo en el medio juego: busca posiciones con tensión y varias piezas en juego.',
};
const RV_TITLE = { hung: 'Piezas sin defensa', fork: 'Horquillas', attacked: 'Ataques que no ve', mateAllowed: 'Amenazas de mate',
  mateMissed: 'Mates que se le pasan', missedWin: 'Material que no captura', op: 'Errores en la apertura', mid: 'Cálculo en el medio juego' };
// «la Defensa Siciliana», «el Gambito de Dama»
const rvLa = (es) => (/^(Gambito|Contragambito|Ataque|Sistema|Peón|Fianchetto)\b/.test(es) ? 'el' : 'la');
const RV_PHASE = { op: 'la apertura', mid: 'el medio juego', end: 'el final' };
const rvKey = (site, user) => `${site}:${String(user).trim().toLowerCase()}`;
const rvPct = (x) => Math.round(x * 100);

// partidas del rival → informe (objeto simple, sin referencias a las partidas, para poder guardarlo)
function rvBuild(user, site, games, book) {
  const sc = (arr) => (arr.length ? arr.reduce((s, g) => s + g.myScore, 0) / arr.length : null);
  const byDate = [...games].sort((a, b) => b.date - a.date);
  const rep = { user, site, n: games.length, from: Math.min(...games.map((g) => g.date)), to: Math.max(...games.map((g) => g.date)),
    rating: byDate.find((g) => g.myRating)?.myRating || null, colors: {}, first: {}, ops: {}, lines: {} };
  const cats = {};
  for (const g of games) cats[tcCat(g.tc)] = (cats[tcCat(g.tc)] || 0) + 1;
  rep.cats = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, n }));
  for (const c of ['w', 'b']) {
    const gs = games.filter((g) => g.myColor === c);
    rep.colors[c] = { n: gs.length, score: sc(gs) };
    // primera jugada con blancas; con negras, su respuesta a 1.e4 y a 1.d4
    if (c === 'w') {
      const f = {}; gs.forEach((g) => { f[g.sans[0]] = (f[g.sans[0]] || 0) + 1; });
      rep.first.w = Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([san, n]) => ({ san, n, p: n / gs.length }));
    } else {
      rep.first.b = ['e4', 'd4', 'c4', 'Nf3'].map((vs) => {
        const sub = gs.filter((g) => g.sans[0] === vs);
        const f = {}; sub.forEach((g) => { if (g.sans[1]) f[g.sans[1]] = (f[g.sans[1]] || 0) + 1; });
        const top = Object.entries(f).sort((a, b) => b[1] - a[1])[0];
        return sub.length >= 2 && top ? { vs, n: sub.length, san: top[0], p: top[1] / sub.length } : null;
      }).filter(Boolean);
    }
    // aperturas por familia, con sus variantes más jugadas y resultado
    const fam = {};
    for (const g of gs) {
      const f = famOf(g.opening) || 'Otras';
      const o = (fam[f] ||= { fam: f, gs: [], vars: {} });
      o.gs.push(g); if (g.opening && g.opening !== f) o.vars[g.opening] = (o.vars[g.opening] || 0) + 1;
    }
    rep.ops[c] = Object.values(fam).sort((a, b) => b.gs.length - a.gs.length).slice(0, 6).map((o) => ({
      fam: o.fam, es: book ? bookEs(book, o.fam) : o.fam, n: o.gs.length, score: sc(o.gs),
      vars: Object.entries(o.vars).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([name, n]) => ({ es: book ? bookEs(book, name) : name, n })),
    }));
    // sus líneas reales (primeras 14 jugadas) para que el bot juegue su repertorio
    rep.lines[c] = byDate.filter((g) => g.myColor === c).slice(0, 80).map((g) => g.sans.slice(0, 14).join(' '));
  }
  // derrotas por tiempo
  const losses = games.filter((g) => g.myScore === 0);
  rep.time = { losses: losses.length, byTime: losses.filter((g) => /tiempo/i.test(g.reason || '')).length };
  // con análisis: errores repetidos, fase, conversión y defensa
  const an = games.filter((g) => g.analysis?.evals);
  rep.analyzed = an.length;
  if (an.length) {
    const D = diagnose(an);
    rep.patterns = D.list.slice(0, 3).map((b) => ({ kind: b.kind, n: b.n }));
    rep.errors = D.errors;
    const ph = { op: 0, mid: 0, end: 0 };
    for (const g of an) { const r = reviewOf(g); if (!r) continue; for (const e of Object.values(r.kinds)) if (e.side === g.myColor && ph[e.phase] != null) ph[e.phase]++; }
    rep.phases = ph;
    // «claramente mejor» = 80% o más de probabilidad de ganar en algún momento; «claramente peor» = 20% o menos
    let conv = 0, won = 0, worse = 0, held = 0;
    for (const g of an) {
      const ws = g.analysis.evals.map((e) => { const w = winPct(clampCp(e.cpW)); return g.myColor === 'w' ? w : 100 - w; });
      if (ws.some((w) => w >= 80)) { conv++; if (g.myScore === 1) won++; }
      if (ws.some((w) => w <= 20)) { worse++; if (g.myScore > 0) held++; }
    }
    rep.conv = { n: conv, ok: won }; rep.save = { n: worse, ok: held };
  }
  return rep;
}

// cruce con tus partidas: en la familia que él juega con un color, cómo te va a ti con el otro
function rvMine(mine, color, fam) {
  const gs = mine.filter((g) => g.myColor && g.myColor !== color && famOf(g.opening) === fam && g.result);
  return gs.length ? { n: gs.length, score: gs.reduce((s, g) => s + g.myScore, 0) / gs.length } : null;
}

function rvPlan(rep, mine) {
  const out = [];
  for (const myC of ['w', 'b']) {
    const hisC = myC === 'w' ? 'b' : 'w', ops = (rep.ops[hisC] || []).filter((o) => o.fam !== 'Otras');
    if (!ops.length) continue;
    const who = myC === 'w' ? 'Con blancas' : 'Con negras';
    const most = ops[0];
    let t = `${who}: espera ${rvLa(most.es)} <b>${esc(most.es)}</b> (${most.n} de ${rep.colors[hisC].n} partidas).`;
    const weak = ops.filter((o) => o.n >= 3 && o.score != null).sort((a, b) => a.score - b.score)[0];
    if (weak && weak.score < 0.5) {
      const m = rvMine(mine, hisC, weak.fam);
      t += ` Le va peor en ${rvLa(weak.es)} <b>${esc(weak.es)}</b> (${rvPct(weak.score)}% en ${weak.n} partidas): intenta llevar la partida ahí${m && m.n >= 2 ? `; a ti te va ${rvPct(m.score)}% en ${m.n}` : ''}.`;
    } else {
      const m = rvMine(mine, hisC, most.fam);
      if (m && m.n >= 2) t += ` Tú tienes ${rvPct(m.score)}% en ${m.n} partidas en ella${m.score < 0.45 ? ': repásala antes de jugar' : ''}.`;
    }
    out.push(t);
  }
  for (const p of (rep.patterns || []).slice(0, 2)) if (RV_EXPLOIT[p.kind]) out.push(RV_EXPLOIT[p.kind]);
  if (rep.phases && rep.analyzed >= 5) {
    const [k, n] = Object.entries(rep.phases).sort((a, b) => b[1] - a[1])[0];
    const tot = Object.values(rep.phases).reduce((a, b) => a + b, 0);
    if (n >= 3 && n / tot >= 0.45) out.push(`La mayoría de sus errores son en ${RV_PHASE[k]} (${n} de ${tot}).${k === 'end' ? ' Cambiar piezas y llegar al final te favorece.' : k === 'op' ? ' Sal de la teoría pronto y hazlo pensar.' : ''}`);
  }
  if (rep.conv?.n >= 3) {
    const r = rep.conv.ok / rep.conv.n;
    if (r < 0.6) out.push(`Le cuesta rematar: de ${rep.conv.n} partidas en que estuvo claramente mejor, ganó ${rep.conv.ok}. Si quedas peor, resiste.`);
  }
  if (rep.save?.n >= 3) {
    const r = rep.save.ok / rep.save.n;
    if (r < 0.2) out.push(`Cuando queda claramente peor casi nunca se salva (${rep.save.ok} de ${rep.save.n}): buscar una ventaja temprana vale la pena.`);
    else if (r >= 0.4) out.push(`Defiende bien: salvó ${rep.save.ok} de ${rep.save.n} partidas en que estuvo claramente peor. Con ventaja, no te relajes.`);
  }
  if (rep.time.losses >= 4 && rep.time.byTime / rep.time.losses >= 0.3) out.push(`El ${rvPct(rep.time.byTime / rep.time.losses)}% de sus derrotas fueron por tiempo: juega práctico y mantén posiciones complejas.`);
  return out;
}

function renderRival() {
  if (RV) return;
  const s = state.lastSetup;
  s.rvSite ||= 'cc'; s.rvMonths ||= 6;
  const list = state.rivals.slice(0, 5);
  $('#rivalBody').innerHTML = `<h2 style="margin:0 0 2px">Preparar un rival</h2>
    <p class="muted small" style="margin:0 0 10px">Escribe su usuario y te mostramos su repertorio, sus errores repetidos y un plan para la partida. Gratis y sin límite.</p>
    <div class="seg" id="rvSite"><button data-v="cc">Chess.com</button><button data-v="li">Lichess</button></div>
    <input id="rvUser" maxlength="30" placeholder="Usuario del rival" autocomplete="off" autocapitalize="off" spellcheck="false" style="margin-top:8px">
    <div class="muted small" style="margin:10px 0 4px">Período</div>
    <div class="seg" id="rvMonths">${RV_MONTHS.map(([m, t]) => `<button data-v="${m}">${t}</button>`).join('')}</div>
    <button class="btn primary big" id="rvGo" style="margin-top:12px">Preparar</button>
    ${list.length ? `<div class="list-title" style="margin-top:16px">Informes recientes</div>${list.map((r, i) => `<button class="trow" data-rv="${i}"><span class="tbody"><span class="tt">${esc(r.user)}</span><span class="tsub">${r.site === 'li' ? 'Lichess' : 'Chess.com'} · ${r.rep.n} partidas · ${new Date(r.at).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' })}</span></span></button>`).join('')}` : ''}`;
  bindSeg($('#rvSite'), s.rvSite, (v) => { s.rvSite = v; save(); });
  bindSeg($('#rvMonths'), String(s.rvMonths), (v) => { s.rvMonths = +v; save(); });
  const go = () => { const u = $('#rvUser').value.trim(); if (!u) { $('#rvUser').focus(); return; } startRival(s.rvSite, u, s.rvMonths); };
  $('#rvGo').onclick = go;
  $('#rvUser').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $$('#rivalBody [data-rv]').forEach((b) => (b.onclick = () => drawRival(state.rivals[+b.dataset.rv])));
}
TAB_HOOKS.rival = renderRival;

async function startRival(site, user, months) {
  if (RV) return;
  const R = RV = { cancel: false, stop: false };
  track('rival_start', { site });
  const siteName = site === 'li' ? 'Lichess' : 'Chess.com';
  const el = $('#rivalBody');
  el.innerHTML = `<h2 style="margin:0 0 2px">Preparando a ${esc(user)}</h2>
    <div class="muted small">${siteName} · ${RV_MONTHS.find((x) => x[0] === months)?.[1] || months + ' meses'}</div>
    <div class="qdbar" style="margin-top:12px"><i id="rvFill"></i></div>
    <ul class="qdsteps"><li class="on" id="rvS1">Buscando sus partidas…</li><li id="rvS2">Revisando su repertorio</li><li id="rvS3">Analizando sus errores con Stockfish</li></ul>
    <div class="row gap"><button class="btn small hidden" id="rvStop">Ver informe con lo analizado</button><button class="btn ghost small" id="rvCancel">Cancelar</button></div>`;
  $('#rvCancel').onclick = () => { R.cancel = true; RV = null; renderRival(); };
  const fail = (msg) => {
    RV = null;
    el.innerHTML = `<h2>No pudimos preparar el informe</h2><div class="empty">${esc(msg)}</div><button class="btn primary big" id="rvBack">Volver</button>`;
    $('#rvBack').onclick = renderRival;
  };
  let games;
  try {
    const log = (t) => { if (!R.cancel && $('#rvS1')) $('#rvS1').textContent = t; };
    games = site === 'li' ? await importLichess(user, months, log, 400) : await importChesscom(user, months, log);
  } catch (e) { if (!R.cancel) fail(e.message || `No pude conectar con ${siteName}.`); return; }
  if (R.cancel) return;
  games = games.filter((g) => g.sans.length >= 8 && !g.variant);
  if (games.length < 5) { fail(`Encontramos ${games.length} partidas de ${user} en ${siteName} en ese período. Necesitamos al menos 5: prueba con un período más largo.`); return; }
  $('#rvS1').textContent = `${games.length} partidas encontradas`; $('#rvS1').className = 'ok';
  $('#rvS2').className = 'on';
  // aperturas: chess.com y Lichess traen el nombre; si falta, se clasifica con nuestra base
  const book = await loadBook().catch(() => null);
  for (const g of games) if (!g.opening) { const op = await classify(g.sans).catch(() => null); if (op) g.opening = op.name; }
  if (R.cancel) return;
  $('#rvS2').className = 'ok';
  // errores: las más recientes que no sean bala, con el análisis rápido (no se guardan en tu cuenta)
  $('#rvS3').className = 'on';
  const todo = pickDiagGames(games, RV_ANALYZE);
  if (todo.length > 3) { $('#rvStop').classList.remove('hidden'); $('#rvStop').onclick = () => { R.stop = true; $('#rvStop').disabled = true; $('#rvStop').textContent = 'Terminando la partida en curso…'; }; }
  const engN = navigator.hardwareConcurrency > 2 ? 2 : 1;
  const engines = [getAnaEngine(), ...(engN > 1 ? [new Engine()] : [])];
  let next = 0, done = 0;
  const paint = () => { if ($('#rvFill')) { $('#rvFill').style.width = Math.round((done / todo.length) * 100) + '%'; $('#rvS3').textContent = `Analizando sus errores con Stockfish: partida ${Math.min(todo.length, done + 1)} de ${todo.length}`; } };
  paint();
  const worker = async (eng) => {
    while (!R.cancel && !R.stop && next < todo.length) {
      const g = todo[next++];
      try {
        const res = await analyzeGame(eng, g.sans, null, undefined, QUICK_GO);
        g.analysis = { quick: 1, evals: res.evals.map((e) => ({ cpW: e.cpW, mate: e.mate, best: e.best })),
          moves: res.moves.map((m) => ({ cls: m.cls ? m.cls.key : null, isBest: m.isBest, best: m.bestUci })), summary: res.summary };
      } catch (e) { console.warn(e); }
      done++; if (!R.cancel) paint();
    }
  };
  await Promise.all(engines.map((e) => worker(e)));
  engines.slice(1).forEach((e) => e.worker.terminate());
  if (R.cancel) return;
  const rep = rvBuild(user, site, games, book);
  const entry = { site, user, at: Date.now(), rep };
  state.rivals = [entry, ...state.rivals.filter((r) => rvKey(r.site, r.user) !== rvKey(site, user))].slice(0, 5);
  save();
  RV = null;
  track('rival_done', { site, n: games.length, an: rep.analyzed });
  drawRival(entry);
}

async function drawRival(entry) {
  const { rep, site } = entry, el = $('#rivalBody');
  el.innerHTML = '<div class="muted">Cargando…</div>';
  const mine = await myGamesForMistakes().catch(() => []);
  const book = await loadBook().catch(() => null);
  const siteName = site === 'li' ? 'Lichess' : 'Chess.com';
  const dd = (t) => new Date(t).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' });
  const plan = rvPlan(rep, mine);
  const cat = rep.cats[0] ? CATS.find((c) => c.id === rep.cats[0].id)?.label : null;
  const fig2 = (san) => fig(san);
  const opsBlock = (c) => {
    const ops = rep.ops[c] || [], tot = rep.colors[c].n;
    if (!tot) return '<div class="muted small">Sin partidas con este color.</div>';
    const max = ops[0]?.n || 1;
    return ops.map((o) => {
      const m = o.fam !== 'Otras' ? rvMine(mine, c, o.fam) : null;
      return `<div class="qdrow"><div class="row between"><b>${esc(o.es)}</b><span class="small">${o.n} · ${rvPct(o.score)}%</span></div>
        <div class="diagbar"><i style="width:${Math.round((o.n / max) * 100)}%"></i></div>
        ${o.vars.length ? `<div class="muted small">${o.vars.map((v) => `${esc(v.es)} (${v.n})`).join(' · ')}</div>` : ''}
        ${m ? `<div class="small">Tú, con ${c === 'w' ? 'negras' : 'blancas'}: ${rvPct(m.score)}% en ${m.n} ${m.n === 1 ? 'partida' : 'partidas'}</div>` : ''}</div>`;
    }).join('');
  };
  const firstW = (rep.first.w || []).map((f) => `<b>1.${fig2(f.san)}</b> ${rvPct(f.p)}%`).join(' · ');
  const firstB = (rep.first.b || []).map((f) => `contra 1.${fig2(f.vs)}: <b>1…${fig2(f.san)}</b> (${rvPct(f.p)}%)`).join(' · ');
  const pat = (rep.patterns || []).filter((p) => MIST_PATTERNS[p.kind]);
  el.innerHTML = `<div class="qdhead"><div class="muted small">${esc(siteName)} · ${dd(rep.from)} al ${dd(rep.to)}</div>
      <h2 style="margin:2px 0 4px">${esc(rep.user)}${rep.rating ? ` <span class="muted small">${rep.rating}</span>` : ''}</h2>
      <div class="qdnums">
        <div><b>${rep.n}</b><span>partidas${cat ? `, sobre todo ${cat.toLowerCase()}` : ''}</span></div>
        <div><b>${rep.colors.w.n ? rvPct(rep.colors.w.score) + '%' : '—'}</b><span>con blancas</span></div>
        <div><b>${rep.colors.b.n ? rvPct(rep.colors.b.score) + '%' : '—'}</b><span>con negras</span></div>
      </div></div>
    ${plan.length ? `<div class="card"><b>Plan para la partida</b><ul class="rvplan">${plan.map((t) => `<li>${t}</li>`).join('')}</ul></div>` : ''}
    <div class="list-title">Practicar contra su repertorio</div>
    <p class="muted small" style="margin:0 0 6px">El bot repite las aperturas que ${esc(rep.user)} jugó de verdad, con la misma frecuencia, y después sigue con fuerza parecida a su rating.</p>
    <div class="row gap"><button class="btn grow" data-rvp="w" ${rep.lines.b?.length ? '' : 'disabled'}>Yo con blancas</button><button class="btn grow" data-rvp="b" ${rep.lines.w?.length ? '' : 'disabled'}>Yo con negras</button></div>
    <div class="list-title">Con blancas</div>
    ${firstW ? `<div class="small" style="margin-bottom:6px">Empieza con ${firstW}</div>` : ''}
    ${opsBlock('w')}
    <div class="list-title">Con negras</div>
    ${firstB ? `<div class="small" style="margin-bottom:6px">${firstB}</div>` : ''}
    ${opsBlock('b')}
    <div class="list-title">Sus errores</div>
    ${rep.analyzed ? `<div class="muted small" style="margin-bottom:6px">${rep.errors || 0} errores en sus ${rep.analyzed} partidas más recientes analizadas con Stockfish.</div>
      ${pat.length ? pat.map((p) => `<div class="qdrow"><div class="row between"><b>${RV_TITLE[p.kind] || MIST_PATTERNS[p.kind].t}</b><span class="small">${p.n} ${p.n === 1 ? 'vez' : 'veces'}</span></div><div class="muted small">${RV_EXPLOIT[p.kind] || MIST_PATTERNS[p.kind].d}</div></div>`).join('') : '<div class="muted small">No repite un tipo de error en particular.</div>'}
      ${rep.conv?.n ? `<div class="small" style="margin-top:6px">Claramente mejor en ${rep.conv.n} partidas: ganó ${rep.conv.ok}.</div>` : ''}
      ${rep.save?.n ? `<div class="small">Claramente peor en ${rep.save.n} partidas: salvó ${rep.save.ok}.</div>` : ''}` : '<div class="muted small">No se analizaron partidas.</div>'}
    ${rep.time.byTime ? `<div class="small" style="margin-top:6px">Derrotas por tiempo: ${rep.time.byTime} de ${rep.time.losses}.</div>` : ''}
    ${rep.analyzed && rep.analyzed < 6 ? '<div class="qdwarn" style="margin-top:8px">Con pocas partidas analizadas, toma los errores como una pista, no como una regla.</div>' : ''}
    <div class="row gap" style="margin-top:14px"><button class="btn small" id="rvRedo">Actualizar</button><button class="btn ghost small" id="rvOther">Otro rival</button></div>`;
  $$('#rivalBody [data-rvp]').forEach((b) => (b.onclick = () => rvPractice(rep, b.dataset.rvp, book)));
  $('#rvRedo').onclick = () => startRival(site, rep.user, state.lastSetup.rvMonths || 6);
  $('#rvOther').onclick = renderRival;
}

// partida contra el bot que juega las líneas reales del rival (sus partidas con el color contrario al tuyo)
function rvPractice(rep, myColor, book) {
  const hisC = myColor === 'w' ? 'b' : 'w';
  const lines = (rep.lines[hisC] || []).map((s) => ({ sans: s.split(' ') }));
  if (!lines.length) return;
  const target = rep.rating || 1500;
  const lv = LEVELS.filter((l) => !l.full).reduce((a, b) => (Math.abs(b.elo - target) < Math.abs(a.elo - target) ? b : a));
  track('rival_practice', { color: myColor });
  startBotGame(myColor, lv.id, state.lastSetup.tc || '10+0', { bookLines: lines, openingLabel: `Repertorio de ${rep.user}` });
}

// ---------------------------------------------------------------- informe de mi juego
const famOf = (op) => (op ? String(op).split(':')[0].trim() : null);
function phaseAt(sans, ply) {
  // fase por material en la posición: apertura (≤ jugada 12), final (poco material), medio juego (resto)
  if (ply <= 24) return 'apertura';
  const c = new Chess(); for (let i = 0; i < ply && i < sans.length; i++) c.move(sans[i]);
  let mat = 0; for (const row of c.board()) for (const sq of row) if (sq && sq.type !== 'k' && sq.type !== 'p') mat += VAL[sq.type];
  return mat <= 26 ? 'final' : 'medio';
}
function sparkline(points, w = 300, h = 70) {
  if (points.length < 2) return '<div class="muted small">Faltan partidas para el gráfico.</div>';
  const ys = points.map((p) => p.r), y0 = Math.min(...ys) - 10, y1 = Math.max(...ys) + 10;
  const X = (i) => 26 + (i / (points.length - 1)) * (w - 32), Y = (r) => h - 4 - ((r - y0) / (y1 - y0 || 1)) * (h - 8);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.r).toFixed(1)}`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" class="spark"><path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
    <text x="4" y="12" class="sl">${Math.max(...ys)}</text><text x="4" y="${h - 4}" class="sl">${Math.min(...ys)}</text>
    <circle cx="${X(points.length - 1)}" cy="${Y(points.at(-1).r)}" r="3.5" fill="var(--accent)"/></svg>`;
}
async function renderReport() {
  const el = $('#reportBody');
  el.innerHTML = '<h2>Informe de mi juego</h2><div class="muted">Calculando…</div>';
  const games = (await myGamesForMistakes()).filter((g) => g.mode !== 'local' && !g.practice && g.result);
  if (!games.length) { el.innerHTML = '<h2>Informe de mi juego</h2><div class="empty">Juega algunas partidas y aquí verás tu progreso.</div>'; return; }
  const sc = (arr) => (arr.length ? Math.round((arr.reduce((s, g) => s + g.myScore, 0) / arr.length) * 100) : null);
  // 1) rating en el tiempo por categoría
  const rated = games.filter((g) => g.rated && g.ratingBefore).sort((x, y) => x.date - y.date);
  const series = [];
  for (const pool of ['online', 'bot']) for (const c of CATS) {
    const pts = rated.filter((g) => (pool === 'bot' ? g.mode === 'bot' : g.mode !== 'bot') && tcCat(g.tc) === c.id).map((g) => ({ t: g.date, r: g.ratingBefore + (g.delta || 0) }));
    if (pts.length >= 2) series.push({ label: `${pool === 'bot' ? 'Vs computador' : 'Online'} · ${catShort(c.id).toLowerCase()}`, pts, n: pts.length });
  }
  series.sort((x, y) => y.n - x.n);
  // 2) aperturas
  const byOp = {};
  for (const g of games) { const f = famOf(g.opening); if (!f) continue; const k = f + '|' + g.myColor; (byOp[k] ||= { fam: f, color: g.myColor, games: [] }).games.push(g); }
  const ops = Object.values(byOp).filter((o) => o.games.length >= 2).map((o) => ({ ...o, n: o.games.length, pct: sc(o.games) })).sort((x, y) => y.n - x.n);
  const best = [...ops].sort((x, y) => y.pct - x.pct || y.n - x.n).slice(0, 3);
  const worst = [...ops].sort((x, y) => x.pct - y.pct || y.n - x.n).filter((o) => o.pct < 50).slice(0, 3);
  // 3) dónde se pierden las partidas y dónde están los errores
  const lost = games.filter((g) => g.myScore === 0);
  const lostPh = { apertura: 0, medio: 0, final: 0 };
  for (const g of lost) lostPh[phaseAt(g.sans, g.sans.length)]++;
  const errPh = { apertura: 0, medio: 0, final: 0 }; let analyzed = 0;
  for (const g of games) {
    if (!g.analysis?.moves) continue; analyzed++;
    g.analysis.moves.forEach((m, i) => { if ((i % 2 === 0 ? 'w' : 'b') === g.myColor && (m.cls === 'blunder' || m.cls === 'mistake')) errPh[phaseAt(g.sans, i)]++; });
  }
  // 4) reloj
  const timed = games.filter((g) => parseTc(g.tc)?.base);
  const onTime = timed.filter((g) => g.myScore === 0 && /tiempo/i.test(g.reason || ''));
  const byCatTime = CATS.slice(0, 3).map((c) => { const gs = timed.filter((g) => tcCat(g.tc) === c.id); const t = gs.filter((g) => g.myScore === 0 && /tiempo/i.test(g.reason || '')).length; return { c, n: gs.length, t }; }).filter((x) => x.n);
  // 5) colores y precisión
  const W = games.filter((g) => g.myColor === 'w'), B = games.filter((g) => g.myColor === 'b');
  const accs = games.filter((g) => g.acc != null).sort((x, y) => x.date - y.date);
  const accAvg = (arr) => (arr.length ? Math.round(arr.reduce((s, g) => s + g.acc, 0) / arr.length) : null);
  const half = Math.floor(accs.length / 2);
  const phBars = (o) => { const tot = Object.values(o).reduce((s, x) => s + x, 0) || 1;
    return Object.entries(o).map(([k, v]) => `<div class="phrow"><span>${k === 'medio' ? 'medio juego' : k}</span><div class="phbar"><i style="width:${(v / tot) * 100}%"></i></div><b>${v}</b></div>`).join(''); };
  const opRow = (o) => `<div class="oprow"><span>${cdot(o.color)} ${esc(o.fam)}</span><span class="muted">${o.n} part.</span><b class="${o.pct >= 50 ? 'up' : 'down'}">${o.pct}%</b></div>`;
  el.innerHTML = `<h2>Informe de mi juego</h2>
    <div class="pzstats">
      <div><b>${games.length}</b><span>partidas</span></div>
      <div><b>${sc(W) ?? '–'}%</b><span>con blancas</span></div>
      <div><b>${sc(B) ?? '–'}%</b><span>con negras</span></div>
    </div>
    <div class="card"><h3>Rating en el tiempo</h3>${series.slice(0, 4).map((s) => `<div class="muted small">${s.label} · ${s.n} partidas</div>${sparkline(s.pts)}`).join('') || '<div class="muted small">Necesitas al menos 2 partidas con rating en un mismo ritmo.</div>'}</div>
    <div class="card"><h3>Aperturas</h3>
      ${ops.length ? `<div class="muted small">Mejores</div>${best.map(opRow).join('')}
      ${worst.length ? `<div class="muted small" style="margin-top:8px">Para mejorar</div>${worst.map(opRow).join('')}` : ''}`
      : '<div class="muted small">Necesitas al menos 2 partidas con la misma apertura.</div>'}</div>
    <div class="card"><h3>Dónde terminan tus derrotas</h3>${lost.length ? phBars(lostPh) : '<div class="muted small">Sin derrotas. ¡Sigue así!</div>'}
      ${analyzed ? `<h3 style="margin-top:14px">Dónde cometes errores <span class="muted small">(${analyzed} partidas analizadas)</span></h3>${phBars(errPh)}` : '<div class="muted small" style="margin-top:8px">Analiza partidas (o usa «Mis errores») para ver en qué fase te equivocas.</div>'}</div>
    <div class="card"><h3>Reloj</h3>${timed.length ? `<div>Perdiste por tiempo <b>${onTime.length}</b> de ${timed.length} partidas con reloj.</div>
      ${byCatTime.map((x) => `<div class="oprow"><span>${x.c.label}</span><span class="muted">${x.n} part.</span><b>${Math.round((x.t / x.n) * 100)}% por tiempo</b></div>`).join('')}` : '<div class="muted small">Sin partidas con reloj.</div>'}</div>
    ${accs.length ? `<div class="card"><h3>Precisión</h3><div>Promedio <b>${accAvg(accs)}%</b> en ${accs.length} partidas analizadas${accs.length >= 6 ? ` · primeras ${half}: ${accAvg(accs.slice(0, half))}% → últimas ${accs.length - half}: <b>${accAvg(accs.slice(half))}%</b>` : ''}</div></div>` : ''}`;
}
TAB_HOOKS.report = renderReport;

// ---------------------------------------------------------------- logros y rachas
state.ach ||= {};
function playDays(games) {
  const days = new Set([...(state.pz.days || [])]);
  for (const g of games) days.add(todayKey(new Date(g.date)));
  let n = 0; const d = new Date();
  if (!days.has(todayKey(d))) d.setDate(d.getDate() - 1);
  while (days.has(todayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  let best = 0, cur = 0, prev = null;
  for (const k of [...days].sort()) { const t = Date.parse(k); cur = prev && t - prev <= DAY * 1.5 ? cur + 1 : 1; best = Math.max(best, cur); prev = t; }
  return { cur: n, best, days: days.size };
}
function achievementsList(games) {
  const real = games.filter((g) => !g.practice && g.mode !== 'local' && g.result);
  const wins = real.filter((g) => g.myScore === 1);
  const botWins = wins.filter((g) => g.mode === 'bot');
  const maxLvl = Math.max(0, ...botWins.map((g) => g.levelId || 0));
  const mates = wins.filter((g) => /mate/i.test(g.reason || ''));
  let run = 0, bestRun = 0;
  for (const g of [...real].sort((x, y) => x.date - y.date)) { run = g.myScore === 1 ? run + 1 : 0; bestRun = Math.max(bestRun, run); }
  const pzSolved = loggedIn() && cloud.profile ? cloud.profile.pz_ok : state.pz.ok;
  const pzRun = Math.max(state.pz.bestRun || 0, cloud.profile?.pz_best_run || 0);
  const drills = Object.values(state.drills || {}).filter((d) => d.done).length;
  const online = real.filter((g) => g.mode !== 'bot');
  const pd = playDays(games);
  const quickMate = mates.some((g) => g.sans.length <= 40);
  const bigUpset = wins.some((g) => g.opp?.rating && g.ratingBefore && g.opp.rating - g.ratingBefore >= 200);
  const acc90 = real.some((g) => g.acc >= 90 && g.sans.length >= 30);
  const mistFixed = Object.values(state.mist || {}).filter((m) => m.ok).length;
  const L = (id, icon, name, desc, have, need) => ({ id, icon, name, desc, have: Math.min(have, need), need, done: have >= need });
  return [
    L('first', 'play', 'Primera partida', 'Termina una partida', real.length, 1),
    L('g50', 'library', 'Constante', 'Juega 50 partidas', real.length, 50),
    L('g200', 'landmark', 'Veterano', 'Juega 200 partidas', real.length, 200),
    L('w1', 'trophy', 'Primera victoria', 'Gana una partida', wins.length, 1),
    L('mate', 'king', 'Jaque mate', 'Gana dando mate', mates.length, 1),
    L('qmate', 'zap', 'Mate rápido', 'Da mate en 20 jugadas o menos', quickMate ? 1 : 0, 1),
    L('run5', 'flame', 'En racha', 'Gana 5 partidas seguidas', bestRun, 5),
    L('run10', 'mountain', 'Imparable', 'Gana 10 partidas seguidas', bestRun, 10),
    L('lv5', 'bot', 'Rompe-bots', 'Vence al bot Intermedio (nivel 5)', maxLvl >= 5 ? 1 : 0, 1),
    L('lv8', 'brain', 'Cazamaestros', 'Vence al bot Maestro (nivel 8)', maxLvl >= 8 ? 1 : 0, 1),
    L('upset', 'crosshair', 'Batacazo', 'Gana a alguien con 200+ puntos más que tú', bigUpset ? 1 : 0, 1),
    L('acc90', 'gem', 'Precisión quirúrgica', '90% de precisión en una partida de 15+ jugadas', acc90 ? 1 : 0, 1),
    L('online10', 'globe', 'Social', 'Juega 10 partidas online', online.length, 10),
    L('days7', 'calendar', 'Una semana', 'Juega o resuelve problemas 7 días seguidos', pd.best, 7),
    L('days30', 'calendar2', 'Un mes', '30 días seguidos', pd.best, 30),
    L('pz10', 'puzzle', 'Resolutor', 'Resuelve 10 problemas', pzSolved, 10),
    L('pz100', 'brain', 'Táctico', 'Resuelve 100 problemas', pzSolved, 100),
    L('pzrun15', 'zap', 'Racha de 15', 'Resuelve 15 seguidos en modo Racha', pzRun, 15),
    L('drill5', 'crown', 'Finalista', 'Logra 5 finales', drills, 5),
    L('drillAll', 'crown', 'Maestro de finales', `Logra los ${DRILLS.length} finales`, drills, DRILLS.length),
    L('vis20', 'eye', 'Ojo de halcón', '20 aciertos en Encuentra la casilla', state.vision?.find || 0, 20),
    L('mist10', 'target', 'Aprende de tus errores', 'Corrige 10 de tus errores', mistFixed, 10),
  ];
}
let ACH_GAMES = null;
async function renderAchievements() {
  const el = $('#achBody');
  el.innerHTML = '<h2>Logros</h2><div class="muted">Cargando…</div>';
  ACH_GAMES = await myGamesForMistakes();
  const list = achievementsList(ACH_GAMES);
  markAchievements(list, false);
  const pd = playDays(ACH_GAMES);
  const done = list.filter((x) => x.done).length;
  el.innerHTML = `<h2>Logros</h2>
    <div class="pzstats">
      <div><b class="streakn">${ico('flame')} ${pd.cur}</b><span>${pd.cur === 1 ? 'día seguido' : 'días seguidos'}</span></div>
      <div><b>${pd.best}</b><span>mejor racha de días</span></div>
      <div><b>${done}/${list.length}</b><span>logros</span></div>
    </div>
    <div class="achs">${list.map((x) => `<div class="ach ${x.done ? 'done' : ''}"><span class="ai">${ico(x.icon)}</span><div class="am"><b>${x.name}</b><small>${x.desc}</small>
      ${x.done ? `<small class="ad">✓ ${state.ach[x.id] ? new Date(state.ach[x.id]).toLocaleDateString('es-CL', { day: '2-digit', month: 'short', year: 'numeric' }) : ''}</small>` : x.need > 1 ? `<div class="aprog"><i style="width:${(x.have / x.need) * 100}%"></i></div><small>${x.have}/${x.need}</small>` : ''}</div></div>`).join('')}</div>`;
}
TAB_HOOKS.achievements = renderAchievements;
function markAchievements(list, announce = true) {
  const fresh = [];
  for (const x of list) if (x.done && !state.ach[x.id]) { state.ach[x.id] = Date.now(); fresh.push(x); }
  if (fresh.length) {
    save();
    if (announce && fresh.some((x) => x.id === 'w1')) setTimeout(celebrateFirstWin, 1500);
    if (announce) { beep(990, 0.1, 'sine', 0.15); toast(`${fresh.length > 1 ? 'Logros' : 'Logro'}: ${fresh.map((x) => x.name).join(', ')}`, 3600); }
  }
}
// revisa logros tras cada evento, con las partidas de este teléfono más las últimas cargadas de la nube
function checkAchievements() {
  const pool = [...(ACH_GAMES || HISTORY_ALL || []), ...state.games.filter((g) => !(ACH_GAMES || HISTORY_ALL || []).some((x) => x.id === g.id || x.id === g.cloudId))];
  markAchievements(achievementsList(pool));
}
for (const ev of ['jaque:puzzle', 'jaque:drill', 'jaque:vision', 'jaque:run', 'jaque:mistake', 'jaque:game']) window.addEventListener(ev, () => setTimeout(checkAchievements, 1200));

// ---------------------------------------------------------------- partidas de amigos en vivo
async function renderLive() {
  if (!loggedIn()) return;
  let rows = [];
  try { rows = await rpc('friends_live_games'); } catch { return; }
  $('#liveCard').classList.toggle('hidden', !rows.length);
  $('#liveList').innerHTML = rows.map((g) => `<div class="livegame"><span class="lm"><b>${esc(g.white_name)} – ${esc(g.black_name)}</b>
      <small>${tcLabel(g.tc)}${g.mode === 'corr' ? '' : ` ${catShort(tcCat(g.tc)).toLowerCase()}`} · jugada ${Math.ceil(g.plies / 2) || 0}</small></span>
      <button class="btn small" data-watch="${g.id}">${ico('eye')} Ver</button></div>`).join('');
}
$('#liveList').onclick = (e) => { const b = e.target.closest('[data-watch]'); if (b) openOnlineGame(b.dataset.watch); };
const _friendsHook = TAB_HOOKS.friends;
TAB_HOOKS.friends = () => { _friendsHook?.(); renderLive(); };

// ---------------------------------------------------------------- torneos
let TOUR = null;      // { tid, timer, data, offset }
async function renderTourList() {
  if (!loggedIn()) { $('#tourList').innerHTML = '<button class="btn small loginBtn">Inicia sesión</button> para crear torneos y jugar con tus amigos.'; return; }
  let rows = [];
  try { rows = await rpc('my_tournaments'); } catch (e) { $('#tourList').textContent = errMsg(e); return; }
  const off = rows[0] ? Date.parse(rows[0].server_now) - Date.now() : 0;
  if (!rows.length) { $('#tourList').innerHTML = 'Crea una arena en vivo o una liga por correspondencia e invita a tus amigos.'; return; }
  const live = rows.filter((t) => t.status !== 'finished'), done = rows.filter((t) => t.status === 'finished');
  const showDone = !!state.lastSetup.showDoneTours;
  const list = showDone ? rows : live;
  $('#tourList').innerHTML = (list.length ? '' : '<div>No hay torneos activos. Crea uno e invita a tus amigos.</div>') + list.map((t) => {
    const mins = Math.round((Date.parse(t.starts_at) - Date.now() - off) / 60000);
    const badge = t.status === 'running' ? '<span class="tbadge run">en curso</span>' : t.status === 'scheduled'
      ? `<span class="tbadge soon">${mins <= 0 ? 'por empezar' : mins < 120 ? `en ${mins} min` : new Date(t.starts_at).toLocaleString('es-CL', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</span>` : '<span class="tbadge">terminado</span>';
    return `<div class="tourrow" data-tour="${t.id}"><span class="lm"><b>${esc(t.name)}</b>
      <small>${t.kind === 'arena' ? `Arena ${t.tc}` : `Liga ${tcLabel(t.tc)}`}, ${t.players} jugador${t.players === 1 ? '' : 'es'}, de @${esc(t.created_by_name)}${t.joined ? '' : '. <b style="color:var(--accent)">Te invitaron</b>'}</small></span>${badge}</div>`;
  }).join('') + (done.length ? `<button class="linkbtn" id="toggleDoneTours">${showDone ? 'Ocultar terminados' : `Ver terminados (${done.length})`}</button>` : '');
  const tg = $('#toggleDoneTours'); if (tg) tg.onclick = (e) => { e.stopPropagation(); state.lastSetup.showDoneTours = !showDone; save(); renderTourList(); };
}
$('#tourList').onclick = (e) => { const r = e.target.closest('[data-tour]'); if (r) openTournament(r.dataset.tour); };
const _onlineHook = TAB_HOOKS.online;
TAB_HOOKS.online = () => { _onlineHook?.(); renderTourList(); };

$('#newTour').onclick = async () => {
  if (!loggedIn()) return;
  if (!FRIENDS.length) await refreshInbox();
  const friends = FRIENDS.filter((f) => f.status === 'accepted');
  if (!friends.length) { toast('Primero agrega amigos para invitarlos'); return; }
  const s = (state.lastSetup.tour ||= { kind: 'arena', tc: '3+2', ctc: 'corr-3', dur: 45, start: 10 });
  openSheet(`<div class="sheethead"><b>Nuevo torneo</b><button class="btn ghost small" data-close>✕</button></div>
    <input id="tName" maxlength="40" value="Torneo de ${esc(cloud.profile?.username || '')}">
    <label class="lbl">Tipo</label>
    <div class="seg" id="tKind"><button data-v="arena">Arena en vivo</button><button data-v="liga">Liga (todos contra todos)</button></div>
    <div class="muted small" id="tKindHint" style="margin-top:6px"></div>
    <label class="lbl">Ritmo</label><div id="tTc"></div>
    <div id="tArena"><label class="lbl">Duración</label><div class="seg" id="tDur"><button data-v="30">30 min</button><button data-v="45">45 min</button><button data-v="60">1 hora</button><button data-v="90">1 h 30</button></div></div>
    <label class="lbl">Empieza</label><div class="seg" id="tStart"><button data-v="0">Ahora</button><button data-v="10">En 10 min</button><button data-v="30">En 30 min</button><button data-v="60">En 1 hora</button></div>
    <label class="lbl">Invitar</label>
    <div class="checklist">${friends.map((f) => `<label><input type="checkbox" value="${f.id}" checked> @${esc(f.username)}</label>`).join('')}</div>
    <button class="btn primary big" id="tGo" style="margin-top:14px">Crear e invitar</button>`, (box) => {
    const paint = () => {
      box.querySelector('#tKindHint').textContent = s.kind === 'arena'
        ? 'Durante el tiempo del torneo, apenas terminas una partida se te asigna otro rival. Victoria 2 puntos, tablas 1; con 2 victorias seguidas, los puntos valen doble.'
        : 'Cada jugador juega una partida contra cada uno, por correspondencia. Victoria 1 punto, tablas ½. Los invitados se suman antes de que empiece.';
      box.querySelector('#tArena').classList.toggle('hidden', s.kind !== 'arena');
      const tcEl = box.querySelector('#tTc');
      tcEl.innerHTML = '';
      if (s.kind === 'arena') s.tc = tcPicker(tcEl, TCG_SEEK.map((g) => ({ ...g, tcs: g.tcs.filter((t) => t.id !== '30+0') })), s.tc, (v) => { s.tc = v; });
      else { tcEl.className = 'seg'; tcEl.innerHTML = ['corr-1', 'corr-3', 'corr-7'].map((v) => `<button data-v="${v}">${tcLabel(v)} por jugada</button>`).join(''); bindSeg(tcEl, s.ctc, (v) => { s.ctc = v; }); }
    };
    bindSeg(box.querySelector('#tKind'), s.kind, (v) => { s.kind = v; box.querySelector('#tTc').className = ''; paint(); });
    bindSeg(box.querySelector('#tDur'), String(s.dur), (v) => { s.dur = +v; });
    bindSeg(box.querySelector('#tStart'), String(s.start), (v) => { s.start = +v; });
    paint();
    box.querySelector('#tGo').onclick = async () => {
      const inv = [...box.querySelectorAll('.checklist input:checked')].map((x) => x.value);
      if (!inv.length) { toast('Elige al menos un amigo'); return; }
      save();
      try {
        const tid = await rpc('create_tournament', { p_name: box.querySelector('#tName').value, p_kind: s.kind, p_tc: s.kind === 'arena' ? s.tc : s.ctc,
          p_start_min: s.start, p_duration_min: s.dur, p_invite: inv });
        notify('tournament', { id: tid });
        closeSheet();
        openTournament(tid);
      } catch (e) { toast(errMsg(e)); }
    };
  });
};

function openTournament(tid) {
  stopTournament();
  LAST_TOUR = tid;
  TOUR = { tid, busy: false };
  goTab('tournament');
  $('#tourBody').innerHTML = '<div class="muted">Cargando torneo…</div>';
  tourLoop();
  TOUR.timer = setInterval(tourLoop, 3000);
  TOUR.clock = setInterval(paintTourClock, 500);
}
function stopTournament() { if (TOUR) { clearInterval(TOUR.timer); clearInterval(TOUR.clock); TOUR = null; } }
async function tourLoop() {
  const T = TOUR;
  if (!T || T.busy || document.hidden) return;
  // sale de la pantalla del torneo o entra a una partida: se detiene
  if (!$('#tab-tournament').classList.contains('active') || $('#game').classList.contains('active')) { stopTournament(); return; }
  T.busy = true;
  try {
    const me = T.data?.players?.find((p) => p.id === cloud.user.id);
    if (T.data && T.data.t.kind === 'arena' && T.data.t.status !== 'finished' && me?.joined && !me.paused) {
      const r = await rpc('tournament_tick', { p_tid: T.tid });
      if (r.game && T === TOUR) { stopTournament(); beep(880, 0.15, 'sine', 0.2); vibrate([40, 40, 40]); await openOnlineGame(r.game); return; }
    }
    const d = await rpc('get_tournament', { p_tid: T.tid });
    if (T !== TOUR) return;
    T.data = d; T.offset = Date.parse(d.t.now) - Date.now();
    drawTournament();
  } catch (e) { if (T === TOUR) $('#tourBody').innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; stopTournament(); }
  finally { T.busy = false; }
}
function paintTourClock() {
  const el = $('#tourClock'); if (!el || !TOUR?.data) return;
  const t = TOUR.data.t, now = Date.now() + TOUR.offset;
  const fmt = (ms) => { ms = Math.max(0, ms); const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600); return `${h ? h + ':' : ''}${String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`; };
  if (t.status === 'scheduled') el.textContent = fmt(Date.parse(t.starts_at) - now);
  else if (t.status === 'running' && t.kind === 'arena') el.textContent = fmt(Date.parse(t.ends_at) - now);
  else el.textContent = '';
}
function drawTournament() {
  const { t, players, games } = TOUR.data;
  const me = cloud.user.id;
  const mine = players.find((p) => p.id === me);
  const joinedP = players.filter((p) => p.joined);
  const pts = (n) => (t.kind === 'liga' ? (n % 2 ? `${(n - 1) / 2 || ''}½` : String(n / 2)) : String(n));
  const stLabel = t.status === 'scheduled' ? 'Empieza en' : t.status === 'running' ? (t.kind === 'arena' ? 'Quedan' : 'En curso') : 'Terminado';
  let action = '';
  if (t.status !== 'finished') {
    if (!mine.joined) action = t.kind === 'liga' && t.status !== 'scheduled' ? '<div class="muted small center">La liga ya empezó.</div>' : '<button class="btn primary big" id="tJoin">Unirme</button>';
    else if (t.kind === 'arena') action = mine.paused ? '<button class="btn primary big" id="tJoin">Volver a jugar</button>'
      : t.status === 'running' ? '<div class="center" style="margin:6px 0"><b>Buscando rival…</b> <span class="muted small">Quédate en esta pantalla: la partida se abre sola.</span></div><button class="btn" id="tPause">Pausar</button>'
      : '<div class="muted small center">Estás inscrito. Al empezar, quédate en esta pantalla y se te asignará rival.</div>';
    else action = '<div class="muted small center">Estás inscrito. Al empezar se crearán tus partidas contra cada jugador.</div>';
  }
  const myGames = games.filter((g) => me === g.white || me === g.black);
  const name = (id) => players.find((p) => p.id === id)?.username || '?';
  $('#tourBody').innerHTML = `<div class="tourhead"><h2>${esc(t.name)}</h2>
      <div class="muted small">${t.kind === 'arena' ? `Arena ${t.tc} · ${catLabel(tcCat(t.tc))}` : `Liga todos contra todos · ${tcLabel(t.tc)} por jugada`} · ${joinedP.length} jugador${joinedP.length === 1 ? '' : 'es'}</div>
      <div class="muted small" style="margin-top:8px">${stLabel}</div><div class="tourclock" id="tourClock"></div></div>
    ${action}
    ${t.status === 'finished' && joinedP.length ? `<div class="podium"><span class="p1">${ico('trophy')} ${esc(joinedP[0].username)}</span>${joinedP[1] ? `<span>2.º ${esc(joinedP[1].username)}</span>` : ''}${joinedP[2] ? `<span>3.º ${esc(joinedP[2].username)}</span>` : ''}</div>` : ''}
    <div class="card" style="margin-top:12px"><table class="standings">${players.map((p, i) => `<tr class="${p.id === me ? 'me' : ''}">
      <td>${p.joined ? i + 1 : ''}</td>
      <td><span data-user="${esc(p.username)}">${esc(p.username)}</span> ${t.kind === 'arena' && p.streak >= 2 ? `<span class="fire" title="En racha: puntos dobles">${ico('flame')}</span>` : ''}${p.playing ? ' <span class="st">jugando</span>' : ''}${p.paused ? ' <span class="st">pausa</span>' : ''}
        <div class="st">${p.joined ? `${p.games} partidas · ${p.wins} G · ${p.draws} T` : 'invitado'}${p.online && !p.playing && t.kind === 'arena' ? ' · en línea' : ''}</div></td>
      <td class="sc">${p.joined ? pts(p.score) : ''}</td></tr>`).join('')}</table></div>
    ${myGames.length ? `<div class="card"><h3>Mis partidas</h3>${myGames.map((g) => {
      const opp = g.white === me ? g.black : g.white;
      const res = g.status === 'active' ? 'en curso' : g.reason === 'abort' ? 'anulada' : g.result === '1/2-1/2' ? '½' : (g.result === '1-0') === (g.white === me) ? 'ganaste' : 'perdiste';
      return `<div class="livegame"><span class="lm"><b>${cdot(g.white === me ? 'w' : 'b')} vs ${esc(name(opp))}</b><small>${res} · jugada ${Math.ceil(g.plies / 2) || 0}</small></span>
        <button class="btn small" data-tgame="${g.id}">${g.status === 'active' ? 'Jugar' : 'Ver'}</button></div>`; }).join('')}</div>` : ''}
    ${t.kind === 'arena' && games.some((g) => g.status === 'active' && me !== g.white && me !== g.black) ? `<div class="card"><h3>En juego ahora</h3>${games.filter((g) => g.status === 'active' && me !== g.white && me !== g.black).map((g) =>
      `<div class="livegame"><span class="lm"><b>${esc(name(g.white))} – ${esc(name(g.black))}</b><small>jugada ${Math.ceil(g.plies / 2) || 0}</small></span><button class="btn small" data-tgame="${g.id}">${ico('eye')} Ver</button></div>`).join('')}</div>` : ''}
    <p class="muted small">${t.kind === 'arena' ? 'Arena: victoria 2, tablas 1, derrota 0; con 2 victorias seguidas (llama naranja) cada resultado vale doble. Las partidas anuladas no cuentan.' : 'Liga: victoria 1, tablas ½. Termina cuando se juegan todas las partidas.'}</p>`;
  paintTourClock();
  $('#tJoin') && ($('#tJoin').onclick = async () => { try { await rpc('join_tournament', { p_tid: t.id, p_join: true }); tourLoop(); } catch (e) { toast(errMsg(e)); } });
  $('#tPause') && ($('#tPause').onclick = async () => { try { await rpc('join_tournament', { p_tid: t.id, p_join: false }); tourLoop(); } catch (e) { toast(errMsg(e)); } });
  $('#tourBody').onclick = (e) => {
    const b = e.target.closest('[data-tgame]'); if (!b) return;
    const g = games.find((x) => x.id === b.dataset.tgame);
    if (g && g.status !== 'active') { rpc('get_game', { p_id: g.id }).then((row) => row && openAnalysis(rowToRec(row), 'tournament')).catch(() => {}); return; }
    stopTournament(); openOnlineGame(b.dataset.tgame);
  };
}
TAB_HOOKS.tournament = () => { if (!TOUR && LAST_TOUR) openTournament(LAST_TOUR); };

// ================================================================ Comunidad
function renderCommunity() {
  const seg = $('#commSeg'); if (!seg) return;
  state.lastSetup.commView ||= 'news';
  const show = (v) => {
    $('#commNews').classList.toggle('hidden', v !== 'news');
    $('#commWall').classList.toggle('hidden', v !== 'wall');
    $('#commForum').classList.toggle('hidden', v !== 'forum');
    if (v === 'news') renderNews(); else if (v === 'wall') renderWall(); else renderForum();
  };
  bindSeg(seg, state.lastSetup.commView, (v) => { state.lastSetup.commView = v; save(); show(v); });
  show(state.lastSetup.commView);
}
TAB_HOOKS.community = renderCommunity;

// ---- Centro de notificaciones ----
async function renderBell() {
  const bell = $('#headBell'); if (!bell) return;
  if (!cloud.enabled || !loggedIn()) { bell.classList.add('hidden'); setBadge('#bellBadge', 0); setBadge('#communityBadge', 0); return; }
  bell.classList.remove('hidden');
  try { const n = await rpc('notifications_unread'); setBadge('#bellBadge', n); setBadge('#communityBadge', n); } catch { /* sin conexión */ }
}
function notifRow(n) {
  const who = n.actor_name ? '@' + esc(n.actor_name) : 'Alguien';
  const lbl = { post: 'publicación', comment: 'comentario', thread: 'tema', reply: 'respuesta' }[n.ref_kind] || 'publicación';
  let txt;
  if (n.kind === 'comment') txt = `${who} comentó tu publicación`;
  else if (n.kind === 'reply') txt = `${who} respondió tu tema${n.title ? ': ' + esc(n.title) : ''}`;
  else txt = `${n.likers > 1 ? 'A ' + n.likers + ' personas les gustó' : who + ' le gustó'} tu ${lbl}`;
  return `<button class="notif${n.read ? '' : ' unread'}" data-nav-kind="${n.nav_kind}" data-nav-id="${n.nav_id}">
    <div class="notxt">${txt}</div><div class="muted small">${fmtWhen(Date.parse(n.at))}</div></button>`;
}
function openNotifications() {
  openSheet('<div class="sheethead"><b>Notificaciones</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div><div id="notifList" class="muted small">Cargando…</div>', async (box) => {
    let rows = [];
    try { rows = await rpc('list_notifications', { p_limit: 30 }); } catch { /* ignore */ }
    const el = box.querySelector('#notifList');
    el.innerHTML = rows.length ? rows.map(notifRow).join('') : '<div class="empty">No tienes notificaciones todavía.</div>';
    rpc('mark_notifications_read').then(renderBell).catch(() => {});
    el.onclick = (e) => { const r = e.target.closest('[data-nav-id]'); if (!r) return; closeSheet(); navFromNotif(r.dataset.navKind, r.dataset.navId); };
  });
}
function navFromNotif(kind, id) {
  if (kind === 'thread') { state.lastSetup.commView = 'forum'; FORUM_CAT = null; FORUM_THREAD = id; goTab('community'); }
  else openWallThread(id);
}
async function openWallThread(pid) {
  state.lastSetup.commView = 'wall';
  try { WALL = await rpc('list_posts', { p_limit: 40 }); } catch { /* ignore */ }
  WALL_THREAD = pid; goTab('community');
}
if ($('#headBell')) $('#headBell').onclick = openNotifications;
onAuthChange(renderBell);
setInterval(() => { if (loggedIn()) renderBell(); }, 45000);

// ---- Noticias ----
let NEWS = null;
async function renderNews() {
  const el = $('#commNews'); if (!el) return;
  const draw = (items) => {
    if (!items.length) { el.innerHTML = '<div class="empty">Aún no hay noticias. Vuelve pronto.</div>'; return; }
    el.innerHTML = '<div class="hub-h">Noticias de ajedrez</div>' + items.map((n) => {
      const when = n.published_at ? new Date(n.published_at).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '') : '';
      return `<a class="newsrow" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">
        <div class="newsmain"><div class="newst">${esc(n.title)}</div>${n.summary ? `<div class="newss">${esc(n.summary)}</div>` : ''}<div class="newsmeta">${esc(n.source)}${when ? ' · ' + when : ''}</div></div>
        <span class="newsarrow" aria-hidden="true">↗</span></a>`;
    }).join('');
  };
  if (NEWS) draw(NEWS);
  else el.innerHTML = '<div class="muted small" style="padding:10px 0">Cargando noticias…</div>';
  if (!cloud.enabled) { if (!NEWS) el.innerHTML = '<div class="empty">Las noticias necesitan conexión a la nube.</div>'; return; }
  try { const items = await fetchNews(); NEWS = items; draw(items); }
  catch (e) { if (!NEWS) el.innerHTML = '<div class="empty">No pude cargar las noticias ahora. Inténtalo más tarde.</div>'; }
}

// ---- Muro (publicaciones + comentarios) ----
let WALL = null, WALL_THREAD = null;
const composeHtml = (ph, max, btn) =>
  `<div class="compose"><textarea id="composeBox" maxlength="${max}" rows="2" placeholder="${ph}"></textarea>
   <div class="composebar"><span class="muted small" id="composeCount">0/${max}</span><button class="btn primary small" id="composeSend">${btn}</button></div></div>`;
function bindCompose(root, kind, postId) {
  const box = root.querySelector('#composeBox'), cnt = root.querySelector('#composeCount'), btn = root.querySelector('#composeSend');
  if (!box) return;
  const max = +box.getAttribute('maxlength');
  box.oninput = () => { cnt.textContent = `${box.value.length}/${max}`; };
  btn.onclick = async () => {
    const t = box.value.trim(); if (!t) return;
    btn.disabled = true;
    try {
      if (kind === 'post') { await rpc('create_post', { p_body: t }); box.value = ''; cnt.textContent = `0/${max}`; WALL = null; renderWall(); }
      else if (kind === 'comment') { await rpc('create_comment', { p_post: postId, p_body: t }); notifyComm('comment', postId); box.value = ''; cnt.textContent = `0/${max}`; renderThread($('#commWall'), postId); }
      else { await rpc('create_reply', { p_thread: postId, p_body: t }); notifyComm('reply', postId); box.value = ''; cnt.textContent = `0/${max}`; renderForumThread($('#commForum'), postId); }
    } catch (e) { toast(e.message || 'No se pudo publicar'); btn.disabled = false; }
  };
}
const postHead = (p) => `<div class="posthead"><b class="pu" data-user="${esc(p.username)}">@${esc(p.username)}</b><span class="muted small">${fmtWhen(Date.parse(p.created_at))}</span></div>`;
const likeBtn = (it, kind) => `<button class="linklike like${it.liked ? ' on' : ''}" data-like="${it.id}" data-lk="${kind}" aria-label="Me gusta">${it.liked ? '♥' : '♡'} ${it.likes || 0}</button>`;
function postFoot(p) {
  return `<div class="postfoot">${likeBtn(p, 'post')}<button class="linklike" data-thread="${p.id}">${p.reply_count ? p.reply_count + (p.reply_count === 1 ? ' respuesta' : ' respuestas') : 'Comentar'}</button>
    <button class="linklike" data-report="post" data-rid="${p.id}">Reportar</button>
    ${p.can_del ? `<button class="linklike danger" data-del="post" data-rid="${p.id}">Borrar</button>` : ''}</div>`;
}
async function toggleLike(id, kind) {
  try {
    const r = await rpc('toggle_like', { p_kind: kind, p_id: id });
    const res = Array.isArray(r) ? r[0] : r; if (!res) return;
    const p = (WALL || []).find((x) => x.id === id); if (p) { p.likes = res.likes; p.liked = res.liked; }
    document.querySelectorAll(`[data-like="${id}"]`).forEach((b) => { b.classList.toggle('on', res.liked); b.textContent = `${res.liked ? '♥' : '♡'} ${res.likes}`; });
  } catch (e) { toast(e.message || 'No se pudo'); }
}
function drawPosts() {
  const list = $('#wallList'); if (!list) return;
  if (!WALL.length) { list.innerHTML = '<div class="empty">Todavía no hay publicaciones. ¡Sé el primero!</div>'; return; }
  list.innerHTML = WALL.map((p) => `<div class="post">${postHead(p)}<div class="postbody">${esc(p.body)}</div>${postFoot(p)}</div>`).join('');
}
async function renderWall() {
  const el = $('#commWall'); if (!el) return;
  if (!cloud.enabled || !loggedIn()) {
    el.innerHTML = '<div class="empty">Entra para ver y participar en el muro de la comunidad.</div><button class="btn primary big loginBtn" style="margin-top:10px">Entrar o crear cuenta</button>';
    return;
  }
  if (WALL_THREAD) return renderThread(el, WALL_THREAD);
  const mod = cloud.profile?.is_admin ? '<button class="linklike" id="modLink" style="float:right">Moderar</button>' : '';
  el.innerHTML = mod + composeHtml('Comparte algo con la comunidad…', 500, 'Publicar') + '<div id="wallList" class="muted small" style="padding:12px 0">Cargando…</div>';
  bindCompose(el, 'post');
  if (cloud.profile?.is_admin) $('#modLink').onclick = openModeration;
  try { WALL = await rpc('list_posts', { p_limit: 40 }); drawPosts(); }
  catch (e) { $('#wallList').innerHTML = `<div class="empty">No pude cargar el muro. Inténtalo más tarde.</div>`; }
}
async function renderThread(el, pid) {
  const p = (WALL || []).find((x) => x.id === pid);
  el.innerHTML = `<button class="btn ghost small back" id="threadBack">‹ Muro</button>
    ${p ? `<div class="post">${postHead(p)}<div class="postbody">${esc(p.body)}</div>
      <div class="postfoot">${likeBtn(p, 'post')}<button class="linklike" data-report="post" data-rid="${p.id}">Reportar</button>${p.can_del ? `<button class="linklike danger" data-del="post" data-rid="${p.id}">Borrar</button>` : ''}</div></div>` : ''}
    <div class="hub-h">Comentarios</div><div id="threadComments" class="muted small" style="padding:6px 0">Cargando…</div>
    ${composeHtml('Escribe un comentario…', 300, 'Comentar')}`;
  $('#threadBack').onclick = () => { WALL_THREAD = null; renderWall(); };
  bindCompose(el, 'comment', pid);
  try {
    const cs = await rpc('list_comments', { p_post: pid });
    const cc = $('#threadComments');
    cc.innerHTML = cs.length ? cs.map((c) => `<div class="cmt">${postHead(c)}<div class="postbody">${esc(c.body)}</div>
      <div class="postfoot">${likeBtn(c, 'comment')}<button class="linklike" data-report="comment" data-rid="${c.id}">Reportar</button>${c.can_del ? `<button class="linklike danger" data-del="comment" data-rid="${c.id}">Borrar</button>` : ''}</div></div>`).join('')
      : '<div class="empty">Sin comentarios todavía.</div>';
  } catch (e) { $('#threadComments').innerHTML = '<div class="empty">No pude cargar los comentarios.</div>'; }
}
// acciones del muro (delegación)
$('#commWall').onclick = async (e) => {
  const like = e.target.closest('[data-like]'); if (like) return toggleLike(like.dataset.like, like.dataset.lk);
  const th = e.target.closest('[data-thread]'); if (th) { WALL_THREAD = th.dataset.thread; renderWall(); return; }
  const rep = e.target.closest('[data-report]'); if (rep) return reportContent(rep.dataset.report, rep.dataset.rid);
  const del = e.target.closest('[data-del]'); if (del) return deleteContent(del.dataset.del, del.dataset.rid);
};
function reportContent(kind, id) {
  openSheet(`<div class="sheethead"><b>Reportar</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">¿Por qué? (opcional)</p>
    <textarea id="repReason" rows="3" maxlength="300" placeholder="Spam, insultos, contenido inapropiado…"></textarea>
    <button class="btn big primary" id="repSend">Enviar reporte</button>`, (box) => {
    box.querySelector('#repSend').onclick = async () => {
      try { await rpc('report_content', { p_kind: kind, p_id: id, p_reason: box.querySelector('#repReason').value.trim() || null }); closeSheet(); toast('Gracias, lo revisaremos'); }
      catch (err) { toast(err.message || 'No se pudo reportar'); }
    };
  });
}
async function deleteContent(kind, id) {
  if (!confirm(kind === 'post' ? '¿Borrar esta publicación y sus comentarios?' : '¿Borrar este comentario?')) return;
  try {
    await rpc(kind === 'post' ? 'delete_post' : 'delete_comment', { p_id: id });
    toast('Borrado');
    if (kind === 'post') { WALL = null; WALL_THREAD = null; renderWall(); }
    else renderThread($('#commWall'), WALL_THREAD);
  } catch (e) { toast(e.message || 'No se pudo borrar'); }
}
// ---- Foros por temas ----
let FORUM_CAT = null, FORUM_THREAD = null, CATS_CACHE = null;
async function renderForum() {
  const el = $('#commForum'); if (!el) return;
  if (!cloud.enabled || !loggedIn()) {
    el.innerHTML = '<div class="empty">Entra para ver y participar en los foros.</div><button class="btn primary big loginBtn" style="margin-top:10px">Entrar o crear cuenta</button>';
    return;
  }
  if (FORUM_THREAD) return renderForumThread(el, FORUM_THREAD);
  if (FORUM_CAT) return renderForumCat(el, FORUM_CAT);
  el.innerHTML = '<div class="muted small" style="padding:10px 0">Cargando foros…</div>';
  try {
    const cats = await rpc('list_categories'); CATS_CACHE = cats;
    el.innerHTML = cats.map((c) => `<button class="trow mini noic" data-cat="${esc(c.id)}"><span class="tbody"><span class="tt2">${esc(c.name)}</span><span class="tsub">${esc(c.description || '')}</span></span><span class="ts">${c.threads || 0} tema${c.threads === 1 ? '' : 's'}</span></button>`).join('');
  } catch (e) { el.innerHTML = '<div class="empty">No pude cargar los foros.</div>'; }
}
async function renderForumCat(el, cat) {
  const c = (CATS_CACHE || []).find((x) => x.id === cat);
  el.innerHTML = `<button class="btn ghost small back" id="forumBack">‹ Foros</button>
    <div class="row between" style="align-items:center"><div class="hub-h" style="margin:4px 0">${esc(c ? c.name : 'Tema')}</div><button class="btn small primary" id="newThread">Nuevo tema</button></div>
    <div id="threadsList" class="muted small" style="padding:8px 0">Cargando…</div>`;
  $('#forumBack').onclick = () => { FORUM_CAT = null; renderForum(); };
  $('#newThread').onclick = () => openNewThread(cat);
  try {
    const ts = await rpc('list_threads', { p_category: cat, p_limit: 40 });
    $('#threadsList').innerHTML = ts.length ? ts.map((t) => `<button class="trow mini noic" data-thread="${t.id}"><span class="tbody"><span class="tt2">${esc(t.title)}</span><span class="tsub">@${esc(t.username)} · ${t.reply_count} respuesta${t.reply_count === 1 ? '' : 's'} · ${fmtWhen(Date.parse(t.last_at))}</span></span><span class="ts chev" aria-hidden="true">›</span></button>`).join('') : '<div class="empty">Sin temas todavía. ¡Crea el primero!</div>';
  } catch (e) { $('#threadsList').innerHTML = '<div class="empty">No pude cargar los temas.</div>'; }
}
function openNewThread(cat) {
  openSheet(`<div class="sheethead"><b>Nuevo tema</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <input id="ntTitle" maxlength="120" placeholder="Título del tema">
    <textarea id="ntBody" rows="5" maxlength="2000" placeholder="Escribe tu mensaje…" style="margin-top:8px;width:100%;resize:vertical"></textarea>
    <button class="btn big primary" id="ntGo" style="margin-top:12px">Publicar tema</button>`, (box) => {
    box.querySelector('#ntGo').onclick = async () => {
      const title = box.querySelector('#ntTitle').value.trim(), body = box.querySelector('#ntBody').value.trim();
      try { const id = await rpc('create_thread', { p_category: cat, p_title: title, p_body: body }); closeSheet(); FORUM_THREAD = id; renderForum(); }
      catch (e) { toast(e.message || 'No se pudo publicar'); }
    };
  });
}
async function renderForumThread(el, tid) {
  el.innerHTML = `<button class="btn ghost small back" id="ftBack">‹ Volver</button>
    <div id="ftHead" class="muted small" style="padding:6px 0">Cargando…</div>
    <div class="hub-h">Respuestas</div><div id="ftReplies" class="muted small" style="padding:6px 0"></div>
    ${composeHtml('Escribe una respuesta…', 2000, 'Responder')}`;
  $('#ftBack').onclick = () => { FORUM_THREAD = null; renderForum(); };
  bindCompose(el, 'reply', tid);
  try {
    const rows = await rpc('get_thread', { p_id: tid }); const t = rows[0];
    if (!t) { $('#ftHead').innerHTML = '<div class="empty">Este tema ya no está.</div>'; return; }
    $('#ftHead').innerHTML = `<div class="post"><div class="ftitle">${esc(t.title)}</div>${postHead(t)}<div class="postbody">${esc(t.body)}</div>
      <div class="postfoot">${likeBtn(t, 'thread')}<button class="linklike" data-report="thread" data-rid="${t.id}">Reportar</button>${t.can_del ? `<button class="linklike danger" data-del="thread" data-rid="${t.id}">Borrar</button>` : ''}</div></div>`;
    const cs = await rpc('list_replies', { p_thread: tid });
    $('#ftReplies').innerHTML = cs.length ? cs.map((c) => `<div class="cmt">${postHead(c)}<div class="postbody">${esc(c.body)}</div>
      <div class="postfoot">${likeBtn(c, 'reply')}<button class="linklike" data-report="reply" data-rid="${c.id}">Reportar</button>${c.can_del ? `<button class="linklike danger" data-del="reply" data-rid="${c.id}">Borrar</button>` : ''}</div></div>`).join('') : '<div class="empty">Sé el primero en responder.</div>';
  } catch (e) { $('#ftHead').innerHTML = '<div class="empty">No pude cargar el tema.</div>'; }
}
$('#commForum').onclick = (e) => {
  const like = e.target.closest('[data-like]'); if (like) return toggleLike(like.dataset.like, like.dataset.lk);
  const cat = e.target.closest('[data-cat]'); if (cat) { FORUM_CAT = cat.dataset.cat; renderForum(); return; }
  const th = e.target.closest('[data-thread]'); if (th) { FORUM_THREAD = th.dataset.thread; renderForum(); return; }
  const rep = e.target.closest('[data-report]'); if (rep) return reportContent(rep.dataset.report, rep.dataset.rid);
  const del = e.target.closest('[data-del]'); if (del) return deleteForumContent(del.dataset.del, del.dataset.rid);
};
async function deleteForumContent(kind, id) {
  if (!confirm(kind === 'thread' ? '¿Borrar este tema y sus respuestas?' : '¿Borrar esta respuesta?')) return;
  try {
    await rpc(kind === 'thread' ? 'delete_thread' : 'delete_reply', { p_id: id });
    toast('Borrado');
    if (kind === 'thread') { FORUM_THREAD = null; renderForum(); }
    else renderForumThread($('#commForum'), FORUM_THREAD);
  } catch (e) { toast(e.message || 'No se pudo borrar'); }
}
// ayuda y sugerencias: cualquiera puede escribir (con o sin cuenta); lo leen solo los administradores
const FB_KINDS = { problem: 'Algo no funciona', idea: 'Una idea o sugerencia', account: 'Mi cuenta', other: 'Otro' };
function openFeedback(kind = 'problem') {
  openSheet(`<div class="sheethead"><b>Ayuda y sugerencias</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Cuéntanos qué pasó o qué te gustaría ver. Lo leemos todo.</p>
    <div class="seg fbkinds">${Object.entries(FB_KINDS).map(([k, t]) => `<button type="button" data-fbk="${k}" class="${k === kind ? 'on' : ''}">${t}</button>`).join('')}</div>
    <textarea id="fbBody" rows="5" maxlength="2000" placeholder="Por ejemplo: en el iPhone no puedo mover las piezas en partidas online…"></textarea>
    ${loggedIn() ? '<p class="small muted">Te responderemos por mensaje dentro de la app si hace falta.</p>' : '<label class="lbl" for="fbContact">¿Cómo te contactamos? (opcional)</label><input id="fbContact" maxlength="120" placeholder="Correo o usuario">'}
    <button class="btn big primary" id="fbSend">Enviar</button>`, (box) => {
    let k = kind;
    box.querySelector('.fbkinds').onclick = (e) => {
      const b = e.target.closest('[data-fbk]'); if (!b) return;
      k = b.dataset.fbk; box.querySelectorAll('[data-fbk]').forEach((x) => x.classList.toggle('on', x === b));
    };
    box.querySelector('#fbSend').onclick = async () => {
      const body = box.querySelector('#fbBody').value.trim();
      if (body.length < 3) { toast('Escribe un poco más'); return; }
      const btn = box.querySelector('#fbSend'); btn.disabled = true;
      try {
        const page = `${document.querySelector('.tab.active')?.id || ''} · ${navigator.userAgent.match(/iPhone|iPad|Android|Mac|Windows|Linux/)?.[0] || ''}`;
        await rpc('send_feedback', { p_kind: k, p_body: body, p_contact: box.querySelector('#fbContact')?.value.trim() || null, p_page: page });
        closeSheet(); toast('¡Gracias! Lo recibimos');
      } catch (err) { toast(errMsg(err)); btn.disabled = false; }
    };
  });
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-feedback]')) { e.preventDefault(); openFeedback(); } });
async function openFeedbackAdmin() {
  openSheet('<div class="sheethead"><b>Ayuda y sugerencias (admin)</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div><div id="fbList" class="muted small">Cargando…</div>', async (box) => {
    const el = box.querySelector('#fbList');
    try {
      const rows = await rpc('list_feedback', { p_limit: 100 });
      el.innerHTML = rows.length ? rows.map((r) => `<div class="modrow ${r.done ? 'done' : ''}"><div><b>${FB_KINDS[r.kind] || r.kind}</b> <span class="muted small">· ${r.username ? `<span data-user="${esc(r.username)}">@${esc(r.username)}</span>` : 'sin cuenta'} · ${new Date(r.created_at).toLocaleString('es-CL', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
        <div class="postbody modctx">${esc(r.body)}</div>${r.contact ? `<div class="small">Contacto: ${esc(r.contact)}</div>` : ''}<div class="muted small">${esc(r.page || '')}</div></div>
        <button class="btn small" data-fbdone="${r.id}" data-v="${r.done ? '0' : '1'}">${r.done ? 'Reabrir' : 'Listo'}</button></div>`).join('') : '<div class="empty">No hay mensajes.</div>';
      el.onclick = async (e) => {
        const b = e.target.closest('[data-fbdone]'); if (!b) return;
        try { await rpc('feedback_done', { p_id: +b.dataset.fbdone, p_done: b.dataset.v === '1' }); b.closest('.modrow').classList.toggle('done'); b.dataset.v = b.dataset.v === '1' ? '0' : '1'; b.textContent = b.dataset.v === '1' ? 'Listo' : 'Reabrir'; }
        catch (err) { toast(errMsg(err)); }
      };
    } catch { el.innerHTML = '<div class="empty">No pude cargar los mensajes.</div>'; }
  });
}
async function openModeration() {
  openSheet('<div class="sheethead"><b>Moderación</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div><div id="modList" class="muted small">Cargando…</div>', async (box) => {
    try {
      const rows = await rpc('list_reports', { p_limit: 50 });
      const el = box.querySelector('#modList');
      const KIND = { post: 'publicación', comment: 'comentario', thread: 'tema del foro', reply: 'respuesta del foro', user: 'usuario' };
      el.innerHTML = rows.length ? rows.map((r) => `<div class="modrow"><div><b data-user="${esc(r.username || '')}">@${esc(r.username || '—')}</b> <span class="muted small">· ${r.reports} reporte${r.reports === 1 ? '' : 's'} · ${KIND[r.kind] || r.kind}</span>
        ${r.reasons ? `<div class="small"><i>Motivo:</i> ${esc(r.reasons)}</div>` : ''}
        ${r.kind === 'user' ? (r.body ? `<div class="postbody modctx">${esc(r.body)}</div>` : '') : `<div class="postbody">${esc(r.body || '(ya borrado)')}</div>`}</div>
        ${r.kind === 'user' ? '' : `<button class="btn small danger" data-mdel="${r.kind}" data-mid="${r.target}">Borrar</button>`}</div>`).join('') : '<div class="empty">No hay reportes pendientes.</div>';
      el.onclick = async (e) => {
        const b = e.target.closest('[data-mdel]'); if (!b) return;
        const DEL = { post: 'delete_post', comment: 'delete_comment', thread: 'delete_thread', reply: 'delete_reply' };
        try { await rpc(DEL[b.dataset.mdel], { p_id: b.dataset.mid }); b.closest('.modrow').remove(); WALL = null; toast('Borrado'); }
        catch (err) { toast(err.message || 'No se pudo borrar'); }
      };
    } catch (e) { box.querySelector('#modList').innerHTML = '<div class="empty">No pude cargar los reportes.</div>'; }
  });
}
let LAST_TOUR = null;

// ---------------------------------------------------------------- pantalla de ajustes
function renderSettings() {
  const row = (id, label, hint, on) => `<label class="setrow"><span><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</span><input type="checkbox" data-pref="${id}" ${on ? 'checked' : ''}></label>`;
  $('#settingsBody').innerHTML = `
    <label class="lbl">Tablero</label>
    <div class="themes">${Object.entries(THEMES).map(([k, t]) => `<button class="theme ${P.theme === k ? 'on' : ''}" data-theme="${k}" title="${t.name}">
      <i style="background:conic-gradient(${t.dark} 0 90deg, ${t.light} 90deg 180deg, ${t.dark} 180deg 270deg, ${t.light} 270deg);background-size:50% 50%"></i><small>${t.name}</small></button>`).join('')}</div>
    <div class="card setcard">
      ${row('coords', 'Coordenadas', 'Letras y números en el borde', P.coords)}
      ${row('dests', 'Mostrar jugadas posibles', 'Puntos en las casillas a las que puede ir la pieza', P.dests)}
      <label class="setrow"><span><b>Animación de piezas</b></span><select data-pref="anim">${Object.entries(ANIMS).map(([v, n]) => `<option value="${v}" ${+v === P.anim ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <label class="lbl">Jugar</label>
    <div class="card setcard">
      ${row('premove', 'Premovimientos', 'Deja tu jugada lista mientras el rival piensa', P.premove)}
      ${row('autoQueen', 'Coronar siempre dama', 'Sin preguntar la pieza al coronar', P.autoQueen)}
      ${row('confirmResign', 'Confirmar antes de abandonar', '', P.confirmResign)}
    </div>
    <label class="lbl">Sonido y vibración</label>
    <div class="card setcard">
      ${row('sound', 'Sonido', '', state.sound)}
      <label class="setrow"><span><b>Volumen</b></span><input type="range" min="0" max="1" step="0.1" value="${P.volume}" data-pref="volume"></label>
      ${row('vibrate', 'Vibración', 'En jaques, errores y avisos (si el teléfono lo permite)', P.vibrate)}
    </div>
    ${loggedIn() ? `<label class="lbl">Cuenta</label>
    <div class="card setcard">
      <div class="setrow"><span><b>Avisos en este teléfono</b><small id="pushTxt">…</small></span><button class="btn small" id="pushBtn">…</button></div>
    </div>` : ''}
    <label class="lbl">Zona de cuidado</label>
    <button class="btn ghost danger" id="resetData">Borrar datos de este teléfono</button>
    ${loggedIn() ? '<button class="btn ghost danger" id="deleteAcc">Borrar mi cuenta</button>' : ''}`;
  $('#resetData').onclick = resetLocalData;
  if (loggedIn()) {
    renderPush();
    $('#deleteAcc').onclick = async () => {
      const u = cloud.profile && cloud.profile.username;
      const v = prompt(`Esto borra tu cuenta, tus ratings, amistades, desafíos, tus partidas contra el bot. No se puede deshacer.\n\nEscribe tu usuario (${u}) para confirmar:`);
      if (v == null) return;
      if (v.trim().toLowerCase() !== String(u).toLowerCase()) { toast('El usuario no coincide: no se borró nada'); return; }
      try { await deleteAccount(); toast('Cuenta borrada'); renderHome(); renderSettings(); }
      catch (e) { toast('No se pudo borrar: ' + errMsg(e)); }
    };
  }
}
TAB_HOOKS.settings = renderSettings;
$('#settingsBody').addEventListener('change', (e) => {
  const el = e.target.closest('[data-pref]'); if (!el) return;
  const k = el.dataset.pref;
  if (k === 'sound') state.sound = el.checked;
  else if (el.type === 'checkbox') P[k] = el.checked;
  else P[k] = +el.value;
  save(); applyPrefs();
  if (k === 'volume' || k === 'sound') beep(660, 0.08);
  if (k === 'dests' && cg) cg.set({ movable: { showDests: P.dests } });
});
$('#settingsBody').addEventListener('click', (e) => {
  const t = e.target.closest('[data-theme]'); if (!t) return;
  P.theme = t.dataset.theme; P.themeSet = true; save(); applyPrefs();
  $$('.theme').forEach((b) => b.classList.toggle('on', b === t));
});
applyPrefs();

// ---------------------------------------------------------------- hoja genérica
function openSheet(html, bind) {
  const m = $('#sheetModal');
  $('#sheetBox').innerHTML = html;
  m.classList.remove('hidden');
  m.onclick = (e) => { if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden'); };
  bind?.($('#sheetBox'));
}
const closeSheet = () => $('#sheetModal').classList.add('hidden');

// ---------------------------------------------------------------- dos jugadores en un teléfono
state.lastSetup.two ||= { w: 'Blancas', b: 'Negras', tc: '10+0', layout: 'face' };
$('#twoPlayersBtn').onclick = () => {
  const s = state.lastSetup.two;
  openSheet(`<div class="sheethead"><b>Dos jugadores</b><button class="btn ghost small" data-close>✕</button></div>
    <div class="row"><input id="twoW" maxlength="16" value="${esc(s.w)}" placeholder="Blancas"><input id="twoB" maxlength="16" value="${esc(s.b)}" placeholder="Negras"></div>
    <label class="lbl">Tablero</label>
    <div class="seg" id="twoLayout"><button data-v="face">Cara a cara</button><button data-v="rotate">Girar en cada jugada</button></div>
    <div class="muted small" id="twoHint" style="margin-top:6px"></div>
    <label class="lbl">Reloj</label><div id="twoTc"></div>
    <button class="btn primary big" id="twoStart" style="margin-top:14px">Empezar</button>`, (box) => {
    const hint = () => { box.querySelector('#twoHint').textContent = s.layout === 'face' ? 'El teléfono queda plano entre los dos: el nombre y el reloj de arriba se ven al derecho para el rival.' : 'El tablero se da vuelta después de cada jugada para que juegue el otro.'; };
    bindSeg(box.querySelector('#twoLayout'), s.layout, (v) => { s.layout = v; hint(); });
    hint();
    s.tc = tcPicker(box.querySelector('#twoTc'), TCG_BOT, s.tc, (v) => { s.tc = v; });
    box.querySelector('#twoStart').onclick = () => {
      s.w = box.querySelector('#twoW').value.trim().slice(0, 16) || 'Blancas';
      s.b = box.querySelector('#twoB').value.trim().slice(0, 16) || 'Negras';
      save(); closeSheet();
      startTwoPlayers({ names: { w: s.w, b: s.b }, tc: s.tc, rotate: s.layout === 'rotate', faceToFace: s.layout === 'face' });
    };
  });
};
function startTwoPlayers(o) {
  setupGame({ mode: 'local', myColor: 'w', tc: o.tc, names: o.names, rotate: o.rotate, faceToFace: o.faceToFace, opp: { name: o.names.b }, variant: o.variant, fen: o.fen });
  G.local = o;
  beginBotTurn();
}
function endTwoPlayers(result, reason, sans) {
  const rec = {
    id: G.gameId, date: G.startedAt, mode: 'local', myColor: 'w', names: { ...G.names }, opp: { name: G.names.b }, tc: G.tcId,
    result, reason, myScore: result === '1/2-1/2' ? 0.5 : result === '1-0' ? 1 : 0, delta: 0, rated: false, sans,
    ...(G.variant ? { variant: G.variant, startFen: G.startFen } : {}),
  };
  if (!G.variant) classify(sans).catch(() => null).then((op) => { if (op) { rec.opening = op.name; rec.eco = op.eco; } rec.pgn = buildPgn(rec); save(); });
  rec.pgn = buildPgn(rec);
  addGame(rec);
  showEnd(0.5, reason, '<span class="muted">Partida entre dos jugadores: no afecta ratings</span>', rec);
  $('#endTitle').textContent = result === '1/2-1/2' ? 'Tablas' : `Ganan ${result === '1-0' ? 'blancas' : 'negras'}: ${result === '1-0' ? G.names.w : G.names.b}`;
  $('#endRematch').textContent = 'Revancha (cambian colores)';
}


// ---------------------------------------------------------------- variantes
$('#variantsBtn').onclick = () => {
  const s = (state.lastSetup.var ||= { v: '960', opp: 'bot', color: 'w' });
  let pos = fen960();
  openSheet(`<div class="sheethead"><b>Variantes</b><button class="btn ghost small" data-close>✕</button></div>
    <div class="seg" id="vKind">${Object.entries(VARIANTS).map(([k, v]) => `<button data-v="${k}">${v.short}</button>`).join('')}</div>
    <p class="small" id="vDesc" style="margin:10px 0 0"></p>
    <div id="v960" class="row between" style="margin-top:8px"><span class="muted small" id="vPos"></span><button class="btn small icbtn" id="vOther">${ico('dice')}<span>Otra posición</span></button></div>
    <label class="lbl">Contra</label><div class="seg" id="vOpp"><button data-v="bot">Computador</button><button data-v="two">Dos jugadores</button></div>
    <div class="muted small" id="vOppHint" style="margin-top:6px"></div>
    <div id="vBotOpts"><label class="lbl">Juegas con</label><div class="seg" id="vColor"><button data-v="w">Blancas</button><button data-v="b">Negras</button><button data-v="r">Al azar</button></div></div>
    <button class="btn primary big" id="vStart" style="margin-top:14px">Empezar</button>`, (box) => {
    const q = (x) => box.querySelector(x);
    const draw = () => {
      q('#vDesc').textContent = VARIANTS[s.v].desc;
      q('#v960').classList.toggle('hidden', s.v !== '960');
      q('#vPos').textContent = `Posición nº ${pos.n}: ${pos.fen.split('/')[7].split(' ')[0].replace(/./g, (ch) => ({ R: '♖', N: '♘', B: '♗', Q: '♕', K: '♔' })[ch] || ch)}`;
      const botOk = s.v === '960';
      if (!botOk && s.opp === 'bot') s.opp = 'two';
      bindSeg(q('#vOpp'), s.opp, (v) => { if (v === 'bot' && !botOk) { toast('El computador todavía no juega esta variante'); bindSeg(q('#vOpp'), s.opp, () => {}); draw(); return; } s.opp = v; draw(); });
      q('#vOpp').querySelector('[data-v=bot]').classList.toggle('dim', !botOk);
      const lv = LEVELS.find((l) => l.id === state.lastSetup.level);
      q('#vOppHint').textContent = s.opp === 'bot' ? `Nivel ${lv ? lv.name : ''} · ${tcLabel(state.lastSetup.tc)} (los de Jugar). No afecta tu rating.`
        : botOk ? 'En este teléfono, con los nombres y el reloj de Dos jugadores.' : 'Por ahora solo entre dos jugadores en este teléfono: Stockfish no juega esta variante.';
      q('#vBotOpts').classList.toggle('hidden', s.opp !== 'bot');
    };
    bindSeg(q('#vKind'), s.v, (v) => { s.v = v; draw(); });
    bindSeg(q('#vColor'), s.color, (v) => { s.color = v; });
    q('#vOther').onclick = () => { pos = fen960(); draw(); };
    draw();
    q('#vStart').onclick = () => {
      save(); closeSheet();
      const fen = s.v === '960' ? pos.fen : undefined;
      if (s.opp === 'bot') startBotGame(s.color, state.lastSetup.level, state.lastSetup.tc, { variant: s.v, fen });
      else { const t = state.lastSetup.two; startTwoPlayers({ names: { w: t.w, b: t.b }, tc: t.tc, rotate: t.layout === 'rotate', faceToFace: t.layout === 'face', variant: s.v, fen }); }
      toast(VARIANTS[s.v].name + (s.v === '960' ? ` · posición nº ${pos.n}` : ''), 2600);
    };
  });
};
// repaso simple (sin motor) de partidas de variantes
function openVariantReplay(rec, from) {
  const c = new VChess(rec.variant, rec.startFen || undefined);
  const fens = [c.fen()], last = [null];
  for (const s of rec.sans) { try { const m = c.move(s); fens.push(c.fen()); last.push([m.from, m.to]); } catch { break; } }
  let i = fens.length - 1, vcg = null;
  openSheet(`<div class="sheethead"><b>${esc(VARIANTS[rec.variant].name)} · ${rec.names ? `${esc(rec.names.w)} – ${esc(rec.names.b)}` : `vs ${esc(rec.opp.name)}`}</b><button class="btn ghost small" data-close>✕</button></div>
    <div class="muted small">${esc(rec.reason || '')} · ${rec.result}</div>
    <div class="boardbox small" style="margin-top:8px"><div id="vrBoard" class="board"></div></div>
    <div class="row" style="margin-top:8px;gap:6px"><button class="btn" data-g="0">⏮</button><button class="btn" data-g="-1">◀</button><button class="btn" data-g="1">▶</button><button class="btn" data-g="9999">⏭</button></div>
    <div class="vrmoves small" id="vrMoves"></div>
    <button class="btn small" id="vrPgn" style="margin-top:8px">Copiar PGN</button>
    <p class="muted small">Sin análisis de motor para variantes.</p>`, (box) => {
    vcg = Chessground(box.querySelector('#vrBoard'), { viewOnly: true, animation: { duration: 150 }, orientation: colorName(rec.myColor || 'w'),
      highlight: { lastMove: true, custom: rec.variant === 'koth' ? KOTH_HL : undefined } });
    const draw = () => {
      vcg.set({ fen: fens[i], lastMove: last[i] || undefined });
      box.querySelector('#vrMoves').innerHTML = rec.sans.map((x, k) => (k % 2 === 0 ? `<span class="n">${k / 2 + 1}.</span>` : '') + `<span data-k="${k + 1}" class="${k + 1 === i ? 'cur' : ''}">${fig(x)}</span>`).join(' ');
    };
    box.onclick = (e) => {
      const g = e.target.closest('[data-g]'); const k = e.target.closest('[data-k]');
      if (g) { const v = +g.dataset.g; i = v === 0 ? 0 : v === 9999 ? fens.length - 1 : Math.max(0, Math.min(fens.length - 1, i + v)); draw(); }
      if (k) { i = +k.dataset.k; draw(); }
      if (e.target.id === 'vrPgn') { navigator.clipboard?.writeText(rec.pgn || buildPgn(rec)).then(() => toast('PGN copiado'), () => toast('No pude copiar')); }
    };
    draw();
  });
}

// ---------------------------------------------------------------- a ciegas
$('#blindBtn').onclick = () => {
  const s = state.lastSetup;
  startBotGame(s.color, s.level, s.tc, { blind: true });
  toast('A ciegas: juega con la lista de jugadas. «Mirar» muestra las piezas 2 segundos.', 4200);
};
$('#peekBtn').onclick = () => {
  if (!G) return;
  G.peeks++;
  $('#board').classList.remove('blind');
  $('#peekBtn').innerHTML = `${ico('eye')} ${G.peeks}`;
  clearTimeout(G.peekT);
  G.peekT = setTimeout(() => { if (G && G.blind && !G.over) $('#board').classList.add('blind'); }, 2000);
};

// ---------------------------------------------------------------- seguir una partida desde cualquier jugada
$('#fromHere').onclick = () => {
  const rec = A.rec, ply = A.ply;
  const sans = rec.sans.slice(0, ply);
  const turn = ply % 2 === 0 ? 'w' : 'b';
  let color = turn, level = state.lastSetup.level;
  openSheet(`<div class="sheethead"><b>Seguir desde la jugada ${Math.ceil(ply / 2) || 0}</b><button class="btn ghost small" data-close>✕</button></div>
    <div class="muted small">Juegas tú desde esta posición contra el bot. Es práctica: no afecta tu rating.</div>
    <label class="lbl">Juegas con</label>
    <div class="seg" id="fhColor"><button data-v="w">Blancas${rec.names ? ' · ' + esc(shortName(rec.names.w)) : ''}</button><button data-v="b">Negras${rec.names ? ' · ' + esc(shortName(rec.names.b)) : ''}</button></div>
    <label class="lbl">Nivel del bot</label>
    <select id="fhLevel">${LEVELS.map((l) => `<option value="${l.id}" ${l.id === level ? 'selected' : ''}>${l.name} (${l.elo})</option>`).join('')}</select>
    <button class="btn primary big" id="fhGo" style="margin-top:14px">Jugar desde aquí</button>`, (box) => {
    bindSeg(box.querySelector('#fhColor'), color, (v) => { color = v; });
    box.querySelector('#fhGo').onclick = () => {
      level = +box.querySelector('#fhLevel').value;
      closeSheet();
      startBotGame(color, level, 'none', { practice: true, sans, startSans: sans });
      toast(rec.names ? `Desde ${shortName(rec.names.w)} – ${shortName(rec.names.b)}, jugada ${Math.ceil(ply / 2)}` : 'Desde la posición elegida', 3000);
    };
  });
};

// ---------------------------------------------------------------- bandeja online / amigos
let inboxBusy = false;
async function refreshInbox() {
  if (!loggedIn() || inboxBusy) return;
  inboxBusy = true;
  try {
    const [games, chs, friends] = await Promise.all([rpc('my_active_games'), rpc('my_challenges_v2').catch(() => rpc('my_challenges')), rpc('my_friends')]);
    FRIENDS = friends;
    await loadProfiles(games.flatMap((g) => [g.white, g.black]));
    // abrir automáticamente una partida en vivo recién creada (el rival aceptó mi desafío)
    for (const g of games) {
      const fresh = Date.now() - serverToLocal(g.created_at) < 120000 && g.mode === 'online' && (g.sans || []).length === 0;
      if (fresh && !seenGames.has(g.id) && !(G && !G.over)) { seenGames.add(g.id); beep(660, 0.15, 'sine'); toast('¡Partida lista!'); openOnlineGame(g.id); break; }
      seenGames.add(g.id);
    }
    ACTIVE = games;
    renderActive(games); renderChallenges(chs); renderFriends(friends);
    const me = cloud.user.id;
    const myTurn = games.filter((g) => ((g.sans || []).length % 2 === 0 ? g.white : g.black) === me).length;
    const inc = chs.filter((c) => c.incoming).length;
    setBadge('#onlineBadge', myTurn + inc);
    FR_INC = friends.filter((f) => f.incoming).length;
    paintDmBadges();
  } catch (e) { console.warn(e); }
  finally { inboxBusy = false; }
}
function setBadge(sel, n) { const b = $(sel); b.textContent = n; b.classList.toggle('hidden', !n); }

function renderActive(games) {
  const me = cloud.user.id;
  $('#activeGames').innerHTML = games.length ? '<div class="list-title">Partidas en curso</div>' + games.map((g) => {
    const myColor = g.white === me ? 'w' : 'b';
    const op = PROFILES[myColor === 'w' ? g.black : g.white] || { username: '?' };
    const n = (g.sans || []).length;
    const myTurn = (n % 2 === 0 ? 'w' : 'b') === myColor;
    let extra = (g.variant === '960' ? 'Chess960 ' : '') + tcLabel(g.tc);
    if (g.corr_days) extra += ', ' + fmtLeft(serverToLocal(g.last_move_at) + g.corr_days * DAY - Date.now());
    return `<div class="litem ${myTurn ? 'turn' : ''}" data-game="${g.id}"><div class="grow"><b>${cdot(myColor)} vs ${esc(op.username)}</b>
      <div class="small muted">${extra}, jugada ${Math.ceil(n / 2) || 1}</div></div><span class="pill ${myTurn ? 'go' : ''}">${myTurn ? 'Tu turno' : 'Esperando'}</span></div>`;
  }).join('') : '';
}
$('#activeGames').onclick = (e) => { const it = e.target.closest('[data-game]'); if (it) openOnlineGame(it.dataset.game); };

function renderChallenges(chs) {
  const inc = chs.filter((c) => c.incoming), out = chs.filter((c) => !c.incoming);
  $('#incomingCh').innerHTML = inc.length ? '<div class="list-title">Desafíos recibidos</div>' + inc.map((c) => `
    <div class="litem turn"><div class="grow"><b>@${esc(c.from_username)} te desafía${c.variant === '960' ? ' a Chess960' : ''}</b><div class="small muted">${tcLabel(c.tc)} · ${c.color === 'r' ? 'color aleatorio' : c.color === 'w' ? 'tú con negras' : 'tú con blancas'}</div></div>
    <button class="btn small primary" data-acc="${c.id}">Aceptar</button><button class="btn small ghost" data-dec="${c.id}" aria-label="Rechazar">${ico('x')}</button><button class="btn small ghost" data-block="${c.from_id}" data-bname="${esc(c.from_username)}" title="Bloquear" aria-label="Bloquear">${ico('ban')}</button></div>`).join('') : '';
  $('#outgoingCh').innerHTML = out.length ? '<div class="list-title">Desafíos enviados</div>' + out.map((c) => `
    <div class="litem"><div class="grow"><b>${c.to_username ? 'Esperando a @' + esc(c.to_username) : 'Link abierto · ' + c.code}</b><div class="small muted">${tcLabel(c.tc)}${c.variant === '960' ? ' · Chess960' : ''}</div></div>
    ${c.code ? `<button class="btn small" data-share="${c.code}">Compartir</button>` : ''}<button class="btn small ghost" data-dec="${c.id}">Cancelar</button></div>`).join('') : '';
}
document.addEventListener('click', async (e) => {
  const acc = e.target.closest('[data-acc]'), dec = e.target.closest('[data-dec]'), sh = e.target.closest('[data-share]');
  try {
    if (acc) { const gid = await rpc('accept_challenge', { p_id: acc.dataset.acc }); notify('start', { id: gid }); openOnlineGame(gid); }
    if (dec) { await rpc('decline_challenge', { p_id: dec.dataset.dec }); refreshInbox(); }
    if (sh) shareCode(sh.dataset.share);
  } catch (err) { toast(errMsg(err)); refreshInbox(); }
});
async function shareCode(code) {
  const url = APP_URL + '#j=' + code;
  const text = `Te desafío a una partida en AndesChess (código ${code})`;
  if (navigator.share) { try { await navigator.share({ title: 'AndesChess', text, url }); return; } catch { return; } }
  await navigator.clipboard.writeText(url).catch(() => {}); toast('Link copiado');
}

function renderChallengeTargets(pre) {
  const sel = $('#chTo');
  const cur = pre || sel.value;
  sel.innerHTML = '<option value="">Link abierto (lo envías tú)</option>' +
    FRIENDS.filter((f) => f.status === 'accepted').map((f) => `<option value="${esc(f.username)}">@${esc(f.username)}</option>`).join('');
  if (cur) sel.value = cur;
}
$('#createCh').onclick = async () => {
  const to = $('#chTo').value || null;
  try {
    const c = await rpc(state.lastSetup.onlineVar === '960' ? 'create_challenge960' : 'create_challenge', { p_to_username: to, p_tc: state.lastSetup.onlineTc, p_color: state.lastSetup.onlineColor });
    if (c.code) shareCode(c.code); else { toast('Desafío enviado a @' + to); notify('challenge', { id: c.id }); }
    refreshInbox();
  } catch (e) { toast(errMsg(e)); }
};
async function joinCode(code) {
  code = (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 6) { toast('El código tiene 6 caracteres'); return; }
  if (!loggedIn()) { sessionStorage.setItem('jaque.pendingJoin', code); goTab('online'); toast('Entra o crea tu cuenta para unirte'); return; }
  try { const gid = await rpc('accept_challenge', { p_code: code }); notify('start', { id: gid }); openOnlineGame(gid); }
  catch (e) { toast(errMsg(e)); }
}
$('#joinBtn').onclick = () => joinCode($('#joinCode').value);

function friendRatings(f) { return `<span class="rtrio">${['bala', 'blitz', 'rapidas'].map((c) => `<span>${catShort(c)} <b>${f['r_' + c]}</b></span>`).join('')}</span>`; }
function renderFriends(list) {
  const inc = list.filter((f) => f.incoming), pend = list.filter((f) => f.status === 'pending' && !f.incoming), acc = list.filter((f) => f.status === 'accepted');
  let h = '';
  if (inc.length) h += '<div class="list-title">Solicitudes</div>' + inc.map((f) => `<div class="litem turn"><div class="grow" data-user="${esc(f.username)}"><b>@${esc(f.username)}</b><div class="small muted">${friendRatings(f)}</div></div>
    <button class="btn small primary" data-facc="${f.id}">Aceptar</button><button class="btn small ghost" data-fdec="${f.id}" aria-label="Rechazar">${ico('x')}</button><button class="btn small ghost" data-block="${f.id}" data-bname="${esc(f.username)}" title="Bloquear" aria-label="Bloquear">${ico('ban')}</button></div>`).join('');
  h += '<div class="list-title">Amigos</div>' + (acc.length ? acc.map((f) => `<div class="litem"><div class="grow" data-user="${esc(f.username)}"><b>@${esc(f.username)}</b><div class="small muted">${friendRatings(f)}</div></div>
    <button class="btn small primary" data-chal="${esc(f.username)}">Desafiar</button><button class="btn small ghost" data-dm="${f.id}" data-dmname="${esc(f.username)}" title="Mensaje" aria-label="Escribirle a @${esc(f.username)}">${ico('chat')}</button><button class="btn small ghost fremx" data-frem="${f.id}" data-fname="${esc(f.username)}" title="Eliminar amigo" aria-label="Eliminar a @${esc(f.username)} de tus amigos">${ico('userminus')}</button></div>`).join('') : '<div class="empty">Agrega a tus amigos por su nombre de usuario.</div>');
  if (pend.length) h += '<div class="list-title">Enviadas</div>' + pend.map((f) => `<div class="litem"><div class="grow" data-user="${esc(f.username)}"><b>@${esc(f.username)}</b><div class="small muted">pendiente</div></div><button class="btn small ghost" data-frem="${f.id}">Cancelar</button></div>`).join('');
  h += `<div class="invite"><div class="grow"><b>¿Tus amigos aún no juegan aquí?</b><div class="small muted">Mándales un desafío por WhatsApp: al abrirlo quedan como amigos y la partida empieza.</div></div>
    <button class="btn small primary" id="inviteBtn">${ico('share')}<span>Invitar</span></button></div>`;
  $('#friendItems').innerHTML = h + '<div id="blockList"></div>';
  $('#inviteBtn').onclick = openInvite;
  renderChallengeTargets();
  renderBlocks();
}
async function renderBlocks() {
  let rows = [];
  try { rows = await rpc('my_blocks'); } catch { return; }
  const el = $('#blockList'); if (!el) return;
  el.innerHTML = rows.length ? `<details class="blocks"><summary class="list-title">Bloqueados (${rows.length})</summary>${rows.map((b) =>
    `<div class="litem"><div class="grow"><b>@${esc(b.username)}</b></div><button class="btn small ghost" data-unblock="${b.id}">Desbloquear</button></div>`).join('')}</details>` : '';
}
// reportar a un usuario (desde su perfil o desde una conversación); un administrador lo revisa
function reportUser(id, name, fromDm) {
  openSheet(`<div class="sheethead"><b>Reportar a @${esc(name)}</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">¿Qué pasó? (opcional)</p>
    <textarea id="repReason" rows="3" maxlength="300" placeholder="Insultos, acoso, spam, trampas…"></textarea>
    ${fromDm ? '<label class="setrow"><span><b>Adjuntar sus últimos mensajes</b><small>Un administrador podrá leer los últimos 10 mensajes que te envió esta persona. Los tuyos no.</small></span><input type="checkbox" id="repMsgs" checked></label>' : ''}
    <label class="setrow"><span><b>Bloquear también</b><small>No podrá escribirte, desafiarte ni enviarte solicitudes</small></span><input type="checkbox" id="repBlock"></label>
    <button class="btn big primary" id="repSend">Enviar reporte</button>`, (box) => {
    box.querySelector('#repSend').onclick = async () => {
      try {
        await rpc('report_user', { p_user: id, p_reason: box.querySelector('#repReason').value.trim() || null, p_with_messages: !!box.querySelector('#repMsgs')?.checked });
        if (box.querySelector('#repBlock').checked) { await rpc('block_user', { p_user: id }); refreshInbox(); if (DM && DM.other === id) { DM.canSend = false; dmComposer(); } }
        closeSheet(); toast('Gracias, lo revisaremos');
      } catch (err) { toast(errMsg(err)); }
    };
  });
}
async function blockUser(id, name) {
  if (!confirm(`¿Bloquear a @${name}? No podrá enviarte solicitudes, desafíos ni mensajes, y no los emparejaremos al buscar rival. Puedes desbloquearlo en Amigos.`)) return;
  try { await rpc('block_user', { p_user: id }); toast(`@${name} bloqueado`); refreshInbox(); } catch (e) { toast(errMsg(e)); }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-block]'), u = e.target.closest('[data-unblock]');
  if (b) { e.stopPropagation(); blockUser(b.dataset.block, b.dataset.bname); }
  if (u) { try { await rpc('unblock_user', { p_user: u.dataset.unblock }); renderBlocks(); toast('Desbloqueado'); } catch (err) { toast(errMsg(err)); } }
}, true);
$('#friendItems').onclick = async (e) => {
  const a = e.target.closest('[data-facc]'), d = e.target.closest('[data-fdec]'), r = e.target.closest('[data-frem]'), c = e.target.closest('[data-chal]');
  const m = e.target.closest('[data-dm]');
  if (m) { openDM(m.dataset.dm, m.dataset.dmname); return; }
  try {
    if (a) await rpc('respond_friend_request', { p_other: a.dataset.facc, p_accept: true });
    if (d) await rpc('respond_friend_request', { p_other: d.dataset.fdec, p_accept: false });
    if (r) { if (!confirm(r.dataset.fname ? `¿Eliminar a @${r.dataset.fname} de tus amigos? Tendrán que volver a enviarse solicitud.` : '¿Cancelar la solicitud?')) return; await rpc('remove_friend', { p_other: r.dataset.frem }); }
    if (c) { goTab('online'); renderChallengeTargets(c.dataset.chal); $('#createCh').scrollIntoView({ block: 'center' }); return; }
    refreshInbox();
  } catch (err) { toast(errMsg(err)); }
};
$('#addFriendBtn').onclick = async () => {
  const u = $('#addFriend').value.trim().replace(/^@/, '');
  if (!u) return;
  try {
    const r = await rpc('send_friend_request', { p_username: u });
    if (r === 'enviada') notify('friend', { username: u });
    toast({ enviada: 'Solicitud enviada', aceptada: '¡Ahora son amigos!', pendiente: 'Ya habías enviado la solicitud', 'ya son amigos': 'Ya son amigos' }[r] || r);
    $('#addFriend').value = ''; hideSugg(); refreshInbox();
  } catch (e) { toast(errMsg(e)); }
};
function pickFriendsSeg(v) {
  $('#friendsList').classList.toggle('hidden', v !== 'list');
  $('#friendsRank').classList.toggle('hidden', v !== 'rank');
  $('#friendsMsgs').classList.toggle('hidden', v !== 'msgs');
  if (v === 'rank') renderRanking();
  if (v === 'msgs') { drawThreads(); refreshDMs(); }
}
bindSeg($('#friendsSeg'), 'list', pickFriendsSeg);
// ---------------------------------------------------------------- sugerencias al buscar jugadores
// Desde 2 letras muestra usuarios que empiezan con (o contienen) el texto. Tocar el nombre abre su perfil.
let SUGG_T = null, SUGG_Q = '';
function hideSugg() { $('#friendSugg').classList.add('hidden'); $('#addFriend').setAttribute('aria-expanded', 'false'); }
async function showSugg() {
  const q = $('#addFriend').value.trim().replace(/^@/, '');
  SUGG_Q = q;
  if (q.length < 2 || !loggedIn()) { hideSugg(); return; }
  let rows = [];
  try { rows = await rpc('search_users', { p_q: q, p_limit: 8 }); } catch { return; }
  if (SUGG_Q !== q) return;   // llegó tarde: ya escribió otra cosa
  const el = $('#friendSugg');
  const act = (r) => ({
    none: `<button class="btn small primary" data-sadd="${esc(r.username)}">Agregar</button>`,
    friend: '<span class="small muted">Amigo</span>',
    pending_out: '<span class="small muted">Enviada</span>',
    pending_in: `<button class="btn small primary" data-sacc="${r.id}">Aceptar</button>`,
  })[r.relation] || '';
  el.innerHTML = rows.length ? rows.map((r) => `<div class="usrow" role="option" data-user="${esc(r.username)}">
      ${r.avatar_url ? `<img src="${esc(r.avatar_url)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar">${esc(r.username[0].toUpperCase())}</span>`}
      <span class="grow"><b>@${esc(r.username)}</b><span class="small muted">Blitz ${r.r_blitz}</span></span>${act(r)}</div>`).join('')
    : `<div class="small muted usnone">No hay jugadores con «${esc(q)}».</div>`;
  el.classList.remove('hidden'); $('#addFriend').setAttribute('aria-expanded', 'true');
}
$('#addFriend').addEventListener('input', () => { clearTimeout(SUGG_T); SUGG_T = setTimeout(showSugg, 200); });
$('#addFriend').addEventListener('focus', () => { if ($('#addFriend').value.trim().length >= 2) showSugg(); });
$('#addFriend').addEventListener('keydown', (e) => { if (e.key === 'Escape') hideSugg(); if (e.key === 'Enter') { hideSugg(); $('#addFriendBtn').click(); } });
document.addEventListener('click', (e) => { if (!e.target.closest('.usearch')) hideSugg(); });
$('#friendSugg').addEventListener('click', async (e) => {
  const add = e.target.closest('[data-sadd]'), acc = e.target.closest('[data-sacc]');
  if (!add && !acc) { hideSugg(); return; }   // tocar la fila abre el perfil (lo maneja data-user)
  e.stopPropagation();
  try {
    if (add) {
      const u = add.dataset.sadd, r = await rpc('send_friend_request', { p_username: u });
      if (r === 'enviada') notify('friend', { username: u });
      toast({ enviada: 'Solicitud enviada', aceptada: '¡Ahora son amigos!' }[r] || r);
    }
    if (acc) { await rpc('respond_friend_request', { p_other: acc.dataset.sacc, p_accept: true }); toast('¡Ahora son amigos!'); }
    refreshInbox(); showSugg();
  } catch (err) { toast(errMsg(err)); }
}, true);

let RANK_ROWS = null;
state.lastSetup.rankCat ||= 'blitz';
state.lastSetup.rankScope ||= 'global';
const RK_CATS = CATS.map((c) => ({ id: c.id, l: catShort(c.id) }));  // bala, blitz, rápidas, corresp. (clásico)
async function renderRanking() {
  let scope = state.lastSetup.rankScope; if (scope !== 'amigos') scope = state.lastSetup.rankScope = 'global';
  let cat = state.lastSetup.rankCat; if (!RK_CATS.some((c) => c.id === cat)) cat = state.lastSetup.rankCat = 'blitz';
  const host = $('#friendsRank');
  host.innerHTML = `<div class="seg" id="rankScope"><button data-v="global">Global</button><button data-v="amigos">Amigos</button></div>
    <div class="seg" id="rankCat">${RK_CATS.map((c) => `<button data-v="${c.id}">${c.l}</button>`).join('')}</div>
    <div id="rankBody" class="muted small" style="margin-top:10px">Cargando…</div>`;
  bindSeg($('#rankScope'), scope, (v) => { state.lastSetup.rankScope = v; save(); renderRanking(); });
  bindSeg($('#rankCat'), cat, (v) => { state.lastSetup.rankCat = v; save(); renderRanking(); });
  try {
    let rows;
    if (scope === 'global') {
      rows = (await rpc('public_ranking', { p_cat: cat, p_limit: 200 }))
        .map((r) => ({ pos: r.rank, username: r.username, rating: r.rating, games: r.games, is_me: r.is_me }));
    } else {
      const fr = await rpc('friends_ranking_v2').catch(() => rpc('friends_ranking'));
      rows = [...fr].sort((x, y) => y['r_' + cat] - x['r_' + cat])
        .map((r, i) => ({ pos: i + 1, username: r.username, rating: r['r_' + cat], games: r['g_' + cat], is_me: r.is_me }));
    }
    drawRankBody(rows, scope);
  } catch (e) { const el = $('#rankBody'); if (el) el.innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; }
}
function drawRankBody(rows, scope) {
  const el = $('#rankBody'); if (!el) return;
  const sub = (r) => `${r.games} partida${r.games === 1 ? '' : 's'}${r.games < 10 ? ' · provisional' : ''}`;
  if (!rows.length) {
    el.innerHTML = `<div class="empty">${scope === 'global' ? 'Aún nadie ha jugado online en este ritmo.' : 'Tus amigos aún no juegan en este ritmo.'}</div>`;
    return;
  }
  el.innerHTML = `<table class="rank">${rows.map((r) => `<tr class="${r.is_me ? 'me' : ''}" data-user="${esc(r.username)}"><td class="n">${r.pos}</td>
    <td><b>@${esc(r.username)}</b><div class="small muted">${sub(r)}</div></td><td class="r">${r.rating}</td></tr>`).join('')}</table>
    <p class="muted small">Ajedrez clásico, solo partidas online${scope === 'global' ? ', entre quienes ya jugaron en este ritmo' : ''}.</p>`;
}
// ---------------------------------------------------------------- perfil público de un jugador
// Se abre tocando un nombre (ranking, amigos), desde "Ver mi perfil público" o con el enlace ?u=usuario.
let PV = null, PV_BACK = 'friends';
const PV_KEYS = { bala: 'Bala', blitz: 'Blitz', rapidas: 'Rápidas', corr: 'Corresp.', 960: 'Chess960', pz: 'Problemas' };
const profileUrl = (u) => `https://andeschess.cl/?u=${encodeURIComponent(u)}`;
document.addEventListener('click', (e) => {
  const u = e.target.closest('[data-user]');
  if (!u || e.target.closest('button')) return;
  e.preventDefault(); openProfile(u.dataset.user);
});
async function openProfile(username) {
  const cur = $('.tab.active')?.id?.replace('tab-', '');
  if (cur && cur !== 'user') PV_BACK = cur;
  $('#tab-user').dataset.parent = document.getElementById('tab-' + PV_BACK)?.dataset.parent || PV_BACK;
  goTab('user');
  const body = $('#userBody');
  body.innerHTML = '<div class="muted">Cargando perfil…</div>';
  try {
    PV = await rpc('user_profile', { p_username: username });
    if (!PV) { body.innerHTML = `<div class="empty">No encontramos a @${esc(username)}.</div>`; return; }
    drawProfile();
  } catch (e) { body.innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; }
}
function drawProfile() {
  const p = PV, me = p.relation === 'me';
  const since = new Date(p.since).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });
  const av = p.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="" referrerpolicy="no-referrer">` : `<div class="avatar">${esc((p.username || '?')[0].toUpperCase())}</div>`;
  const act = {
    me: `<button class="btn small" data-pv="share">${ico('share')}<span>Compartir mi perfil</span></button>`,
    friend: `<button class="btn small primary" data-pv="chal">Desafiar</button><button class="btn small" data-pv="dm">${ico('chat')}<span>Mensaje</span></button>`,
    none: `<button class="btn small primary" data-pv="add">Agregar amigo</button>`,
    pending_out: `<span class="small muted">Solicitud enviada</span>`,
    pending_in: `<button class="btn small primary" data-pv="accept">Aceptar solicitud</button>`,
    anon: `<button class="btn small primary loginBtn">Entra para agregarlo</button>`,
  }[p.relation] || '';
  const more = !me && p.relation !== 'anon' ? `<button class="btn small ghost" data-pv="report" title="Reportar" aria-label="Reportar a @${esc(p.username)}">${ico('flag')}</button><button class="btn small ghost" data-pv="block" title="Bloquear" aria-label="Bloquear a @${esc(p.username)}">${ico('ban')}</button>` : '';
  const tiles = p.ratings.map((r) => `<div class="pvr${r.g ? '' : ' none'}"><span>${PV_KEYS[r.key]}</span>
    <b>${r.g ? r.r : '–'}${r.g && r.prov ? '<i title="Provisorio: el sistema aún no está seguro de su nivel">?</i>' : ''}</b>
    <small>${r.g ? `${r.g} ${r.key === 'pz' ? 'problema' : 'partida'}${r.g === 1 ? '' : 's'}` : 'sin partidas'}</small></div>`).join('');
  const o = p.online, rec = { games: o.games, w: o.w, d: o.d, l: o.l };
  const h2h = p.h2h && (p.h2h.w + p.h2h.d + p.h2h.l)
    ? `<div class="pvh2h">Entre ustedes: <b>${p.h2h.w}</b> ganadas · <b>${p.h2h.d}</b> tablas · <b>${p.h2h.l}</b> perdidas <span class="muted">(desde tu lado)</span></div>` : '';
  const games = p.recent.map((g, i) => {
    const sc = g.result === '1/2-1/2' ? 'D' : (g.result === '1-0') === (g.color === 'w') ? 'W' : 'L';
    const delta = g.rated && g.delta != null ? `<span class="hdelta ${g.delta >= 0 ? 'up' : 'down'}">${g.delta >= 0 ? '+' : ''}${g.delta}</span>` : '';
    const when = new Date(g.ended_at).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
    const tags = [g.variant ? VARIANTS[g.variant]?.name : '', g.opening_name || ''].filter(Boolean).join(', ');
    return `<div class="hitem" data-pvg="${i}"><div class="hres ${sc}">${{ W: 'G', L: 'P', D: '½' }[sc]}</div>
      <div class="hmain"><b>${cdot(g.color)} vs @${esc(g.opp || '?')} ${g.opp_rating ? '(' + g.opp_rating + ')' : ''}</b>
      ${tags ? `<div class="tagline">${esc(tags)}</div>` : ''}
      <div class="small muted">${esc(REASONS[g.reason] || g.reason || '')} en la jugada ${Math.ceil((g.sans || []).length / 2)}</div></div>
      <div class="hside">${delta}<span class="small muted">${when}</span><span class="small muted">${tcLabel(g.tc)}</span></div></div>`;
  }).join('');
  $('#userBody').innerHTML = `
    <div class="card account pvhead">${av}<div class="grow"><div class="uname">@${esc(p.username)}</div>
      <div class="muted small">En AndesChess desde ${esc(since)}</div></div></div>
    <div class="row pvact">${act}${more}</div>
    <div class="list-title">Ratings</div>
    <div class="pvratings">${tiles}</div>
    ${pvChartBlock(p)}
    <div class="list-title">Partidas online</div>
    <div class="stat wide">${rec.games ? `${wdlBar(rec)}<div class="sgrid">
      <div><b>${rec.games}</b><span>partidas</span></div><div><b>${rec.w}/${rec.d}/${rec.l}</b><span>G / T / P</span></div>
      <div><b>${Math.round(((rec.w + rec.d / 2) / rec.games) * 100)}%</b><span>de puntos</span></div></div>` : '<div class="small muted">Sin partidas online todavía.</div>'}${h2h}</div>
    ${pvOpeningsBlock(p)}
    <div class="list-title">${me ? 'Tus últimas partidas' : 'Últimas partidas'}</div>
    ${!p.games_visible ? '<div class="empty">Las partidas de cada jugador son privadas: solo las ven él y sus rivales.</div>'
      : games ? `<div class="hlist">${games}</div>` : '<div class="empty">Aún no juegas partidas online.</div>'}`;
  $('#userBody').onclick = onProfileClick;
  const seg = $('#pvChartSeg');
  if (seg) bindSeg(seg, PV.chartCat, (v) => { PV.chartCat = v; $('#pvChart').innerHTML = pvChartSvg(PV, v); });
}
// gráfico de la evolución del rating online, por ritmo
function pvChartBlock(p) {
  const cats = ['bala', 'blitz', 'rapidas', 'corr', '960'].filter((c) => p.history.some((h) => h.c === c));
  if (!cats.length) return '';
  if (!cats.includes(p.chartCat)) p.chartCat = cats.reduce((x, y) => (p.history.filter((h) => h.c === y).length > p.history.filter((h) => h.c === x).length ? y : x));
  return `<div class="list-title">Evolución del rating</div>
    ${cats.length > 1 ? `<div class="seg pvseg" id="pvChartSeg">${cats.map((c) => `<button data-v="${c}">${PV_KEYS[c]}</button>`).join('')}</div>` : ''}
    <div class="pvchart" id="pvChart">${pvChartSvg(p, p.chartCat)}</div>`;
}
function pvChartSvg(p, cat) {
  const first = p.history.find((h) => h.c === cat);
  if (!first) return '';
  // punto de partida: rating antes de la primera partida (1200) y luego el rating tras cada partida
  const pts = [{ t: Date.parse(first.t) - 1, r: 1200 }, ...p.history.filter((h) => h.c === cat).map((h) => ({ t: Date.parse(h.t), r: h.r }))];
  const W = 300, H = 110, pad = 6;
  let lo = Math.min(...pts.map((x) => x.r)), hi = Math.max(...pts.map((x) => x.r));
  if (hi - lo < 60) { const m = (hi + lo) / 2; lo = m - 30; hi = m + 30; }
  const X = (i) => pad + (i / Math.max(1, pts.length - 1)) * (W - 2 * pad);   // por partida, no por fecha: se lee mejor con pocas partidas
  const Y = (r) => pad + (1 - (r - lo) / (hi - lo)) * (H - 2 * pad);
  const line = pts.map((x, i) => `${X(i).toFixed(1)},${Y(x.r).toFixed(1)}`).join(' ');
  const last = pts.at(-1), best = Math.max(...pts.map((x) => x.r));
  const d0 = new Date(pts[1].t).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Rating de ${PV_KEYS[cat]}: ${last.r} actual, máximo ${best}">
      <polygon points="${X(0)},${H} ${line} ${X(pts.length - 1)},${H}" fill="var(--accent)" fill-opacity=".12"/>
      <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      <circle cx="${X(pts.length - 1)}" cy="${Y(last.r)}" r="3" fill="var(--accent)"/></svg>
    <div class="pvchartlbl"><span>Actual <b>${last.r}</b></span><span>Máximo <b>${best}</b></span><span>${pts.length - 1} partida${pts.length === 2 ? '' : 's'} desde ${esc(d0)}</span></div>`;
}
// aperturas más jugadas con cada color
function pvOpeningsBlock(p) {
  if (!p.openings.length) return '';
  const col = (c) => {
    const xs = p.openings.filter((o) => o.color === c);
    if (!xs.length) return `<div class="small muted">Sin partidas con ${c === 'w' ? 'blancas' : 'negras'}.</div>`;
    return xs.map((o) => `<div class="pvop"><span class="grow">${esc(o.name)}</span><span class="small muted">${o.n} · ${Math.round(((o.w + o.d / 2) / o.n) * 100)}%</span></div>`).join('');
  };
  return `<div class="list-title">Aperturas más jugadas</div>
    <div class="pvops"><div><div class="small muted pvopt">${cdot('w')} Con blancas</div>${col('w')}</div><div><div class="small muted pvopt">${cdot('b')} Con negras</div>${col('b')}</div></div>
    <p class="muted small">Partidas y porcentaje de puntos en cada una.</p>`;
}
async function onProfileClick(e) {
  const b = e.target.closest('[data-pv]'), g = e.target.closest('[data-pvg]');
  const p = PV; if (!p) return;
  if (g) {
    const x = p.recent[+g.dataset.pvg];
    const opp = x.opp || '?', names = x.color === 'w' ? { w: p.username, b: opp } : { w: opp, b: p.username };
    openAnalysis({
      id: 'pv:' + x.id, spectator: true, mode: 'online', myColor: x.color, names, opp: { name: opp, rating: x.opp_rating },
      date: Date.parse(x.ended_at), tc: x.tc, result: x.result, reason: REASONS[x.reason] || x.reason || '', sans: x.sans || [],
      opening: x.opening_name, eco: x.opening_eco, ...(x.variant ? { variant: x.variant, startFen: x.start_fen } : {}),
    }, 'profile');
    return;
  }
  if (!b) return;
  const k = b.dataset.pv;
  try {
    if (k === 'share') {
      const url = profileUrl(p.username), text = `Mi perfil de ajedrez en AndesChess: @${p.username}`;
      try { if (navigator.share) { await navigator.share({ title: 'AndesChess', text, url }); return; } } catch (err) { if (err && err.name === 'AbortError') return; }
      try { await navigator.clipboard.writeText(url); toast('Link copiado'); } catch { toast(url); }
    }
    if (k === 'dm') { openDM(p.id, p.username); return; }
    if (k === 'chal') { goTab('online'); renderChallengeTargets(p.username); $('#createCh').scrollIntoView({ block: 'center' }); return; }
    if (k === 'add') {
      const r = await rpc('send_friend_request', { p_username: p.username });
      if (r === 'enviada') notify('friend', { username: p.username });
      toast({ enviada: 'Solicitud enviada', aceptada: '¡Ahora son amigos!' }[r] || r);
      refreshInbox(); openProfile(p.username);
    }
    if (k === 'accept') { await rpc('respond_friend_request', { p_other: p.id, p_accept: true }); toast('¡Ahora son amigos!'); refreshInbox(); openProfile(p.username); }
    if (k === 'block') { await blockUser(p.id, p.username); goTab(PV_BACK); }
    if (k === 'report') reportUser(p.id, p.username, false);
  } catch (err) { toast(errMsg(err)); }
}
$('#userBack').onclick = () => goTab(PV_BACK);

// ---------------------------------------------------------------- mensajes directos
// Conversaciones privadas entre amigos. Lista en Amigos → Mensajes; la conversación es su propia pantalla.
let DM = null, DM_THREADS = [], DM_UNREAD = 0, FR_INC = 0, dmWatch = null, dmBusy = false;
const DM_PAGE = 50;
function startDMs() { stopDMs(); dmWatch = watchDMs(onDM); refreshDMs(); }
function stopDMs() { if (dmWatch) { dmWatch.stop(); dmWatch = null; } DM_THREADS = []; DM_UNREAD = 0; paintDmBadges(); }
const dmVisible = () => !!DM && $('#tab-dm').classList.contains('active') && $('#home').classList.contains('active') && !document.hidden;
function paintDmBadges() {
  setBadge('#friendsBadge', FR_INC + DM_UNREAD);
  const b = $('#msgsBadge'); if (b) { b.textContent = DM_UNREAD; b.classList.toggle('hidden', !DM_UNREAD); }
}
async function refreshDMs() {
  if (!loggedIn()) return;
  try { DM_THREADS = await rpc('dm_threads'); } catch { return; }
  DM_UNREAD = DM_THREADS.reduce((s, t) => s + (dmVisible() && t.other === DM.other ? 0 : t.unread), 0);
  paintDmBadges();
  if (!$('#friendsMsgs').classList.contains('hidden')) drawThreads();
}
function onDM(m) {
  if (DM && (!m || m.a === DM.other || m.b === DM.other)) pollDm();
  refreshDMs();
}
function drawThreads() {
  const el = $('#dmThreads'); if (!el) return;
  const friends = (FRIENDS || []).filter((f) => f.status === 'accepted');
  const pick = friends.length ? `<div class="row dmnew"><select id="dmPick" aria-label="Amigo"><option value="">Escribirle a…</option>${friends.map((f) => `<option value="${f.id}">@${esc(f.username)}</option>`).join('')}</select></div>` : '';
  el.innerHTML = pick + (DM_THREADS.length ? DM_THREADS.map((t) => {
    const mine = t.last_sender === cloud.user.id;
    const prev = (mine ? 'Tú: ' : '') + t.last_body.replace(/\s+/g, ' ');
    const av = t.avatar_url ? `<img src="${esc(t.avatar_url)}" alt="" referrerpolicy="no-referrer">` : `<div class="avatar">${esc((t.username || '?')[0].toUpperCase())}</div>`;
    return `<button class="dmthread${t.unread ? ' unread' : ''}" data-dmopen="${t.other}" data-dmname="${esc(t.username)}">${av}
      <span class="grow"><b>@${esc(t.username)}</b><span class="dmprev">${esc(prev.length > 80 ? prev.slice(0, 79) + '…' : prev)}</span></span>
      <span class="dmside"><span class="small muted">${fmtWhen(Date.parse(t.last_at))}</span>${t.unread ? `<i class="dmcount">${t.unread}</i>` : ''}</span></button>`;
  }).join('') : `<div class="empty">Aún no tienes conversaciones.${friends.length ? ' Elige un amigo arriba para escribirle.' : ' Cuando tengas amigos podrás escribirles aquí.'}</div>`);
  const sel = $('#dmPick');
  if (sel) sel.onchange = () => { const f = friends.find((x) => x.id === sel.value); if (f) openDM(f.id, f.username); };
  el.onclick = (e) => { const b = e.target.closest('[data-dmopen]'); if (b) openDM(b.dataset.dmopen, b.dataset.dmname); };
}
async function openDM(other, username) {
  if (!loggedIn()) { openLogin(); return; }
  const thread = DM_THREADS.find((t) => t.other === other);
  DM = { other, username, msgs: [], more: false, canSend: thread ? thread.can_send : true };
  show('home'); goTab('dm');
  $('#dmName').textContent = '@' + username; $('#dmName').dataset.user = username;
  $('#dmMore').onclick = () => reportUser(other, username, true);
  $('#dmList').innerHTML = '<div class="muted small">Cargando…</div>';
  $('#dmIn').value = ''; dmComposer();
  try {
    const rows = await rpc('dm_get', { p_other: other, p_limit: DM_PAGE });
    if (!DM || DM.other !== other) return;
    DM.more = rows.length === DM_PAGE;
    addDmMsgs(rows, true);
    rpc('dm_mark_read', { p_other: other }).then(refreshDMs).catch(() => {});
  } catch (e) { $('#dmList').innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; }
}
function dmComposer() {
  const ok = DM && DM.canSend;
  $('#dmCompose').classList.toggle('hidden', !ok);
  $('#dmLocked').classList.toggle('hidden', !!ok);
}
async function pollDm() {
  if (!DM || dmBusy) return;
  const last = DM.msgs.at(-1);
  try {
    const rows = await rpc('dm_get', { p_other: DM.other, p_after: last ? last.id : null, p_limit: 100 });
    addDmMsgs(rows);
    if (rows.length && dmVisible()) rpc('dm_mark_read', { p_other: DM.other }).then(refreshDMs).catch(() => {});
  } catch {}
}
function addDmMsgs(rows, toBottom = false) {
  const list = $('#dmList');
  const atBottom = toBottom || list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const seen = new Set(DM.msgs.map((m) => m.id));
  for (const r of rows) if (!seen.has(r.id)) DM.msgs.push(r);
  DM.msgs.sort((x, y) => x.id - y.id);
  drawDm();
  if (atBottom) list.scrollTop = list.scrollHeight;
}
function drawDm() {
  const me = cloud.user.id;
  let h = DM.more ? '<button class="btn small ghost dmolder" id="dmOlder">Ver mensajes anteriores</button>' : '';
  let day = '';
  if (!DM.msgs.length) h += `<div class="empty">Escríbele el primer mensaje a @${esc(DM.username)}.</div>`;
  for (const m of DM.msgs) {
    const d = new Date(m.created_at);
    const dk = d.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
    if (dk !== day) { day = dk; h += `<div class="dmday">${esc(dk[0].toUpperCase() + dk.slice(1))}</div>`; }
    h += `<div class="dmmsg ${m.sender === me ? 'me' : 'them'}"><div class="dmbody">${esc(m.body)}</div><span class="dmtime">${d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}</span></div>`;
  }
  $('#dmList').innerHTML = h;
  const o = $('#dmOlder');
  if (o) o.onclick = async () => {
    const list = $('#dmList'), before = list.scrollHeight;
    try {
      const rows = await rpc('dm_get', { p_other: DM.other, p_before: DM.msgs[0].id, p_limit: DM_PAGE });
      DM.more = rows.length === DM_PAGE;
      addDmMsgs(rows);
      list.scrollTop = list.scrollHeight - before;
    } catch (e) { toast(errMsg(e)); }
  };
}
async function sendDm() {
  const inp = $('#dmIn'), text = inp.value.trim();
  if (!DM || !text || dmBusy) return;
  dmBusy = true; $('#dmSend').disabled = true;
  try {
    const r = await rpc('dm_send', { p_to: DM.other, p_body: text });
    inp.value = ''; inp.style.height = ''; $('#dmEmoji').classList.add('hidden');
    addDmMsgs([r], true);
    notify('dm', { id: r.id });
    refreshDMs();
  } catch (e) {
    const msg = errMsg(e);
    toast(msg);
    if (/amigos|bloque|no puedes/i.test(msg)) { DM.canSend = false; dmComposer(); }
  } finally { dmBusy = false; $('#dmSend').disabled = false; inp.focus(); }
}
// selector de emojis para los mensajes directos
const DM_EMOJIS = [
  ['Caras', '😀 😁 😂 🤣 😅 😊 😉 😍 😘 😎 🤓 🤔 😏 😬 😮 😱 😢 😭 😡 🤯 🥳 😴 🙄 🤐'],
  ['Gestos', '👍 👎 👏 🙌 🙏 🤝 👋 💪 ✌️ 🤞 👌 🫡 ❤️ 💔 🔥 ✨ 💯 ⚡'],
  ['Ajedrez', '♟️ ♞ ♝ ♜ ♛ ♚ 👑 🏆 🥇 🥈 🥉 ⏱️ 🧠 🎯 ⚔️ 🛡️ 🪤 🐢 🚀'],
  ['Otros', '☕ 🍕 🍻 🎉 🎂 🇨🇱 ⚽ 📚 💤 ✅ ❌ ❓ ❗ 👀'],
];
$('#dmEmojiBtn').onclick = () => {
  const el = $('#dmEmoji');
  if (!el.innerHTML) el.innerHTML = DM_EMOJIS.map(([g, s]) => `<div class="emg">${g}</div><div class="emrow">${s.split(' ').map((e) => `<button type="button" data-emo="${e}" aria-label="${e}">${e}</button>`).join('')}</div>`).join('');
  el.classList.toggle('hidden');
  $('#dmEmojiBtn').setAttribute('aria-expanded', String(!el.classList.contains('hidden')));
};
$('#dmEmoji').addEventListener('click', (e) => {
  const b = e.target.closest('[data-emo]'); if (!b) return;
  const inp = $('#dmIn'), s = inp.selectionStart ?? inp.value.length, en = inp.selectionEnd ?? s;
  if (inp.value.length + b.dataset.emo.length > 1000) return;
  inp.value = inp.value.slice(0, s) + b.dataset.emo + inp.value.slice(en);
  const pos = s + b.dataset.emo.length;
  inp.setSelectionRange(pos, pos);
  inp.dispatchEvent(new Event('input'));
});
$('#dmSend').onclick = sendDm;
$('#dmIn').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); sendDm(); }
});
$('#dmIn').addEventListener('input', (e) => { const t = e.target; t.style.height = ''; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; });
$('#dmBack').onclick = () => { goTab('friends'); bindSeg($('#friendsSeg'), 'msgs', pickFriendsSeg); pickFriendsSeg('msgs'); };
document.addEventListener('visibilitychange', () => { if (dmVisible()) pollDm(); });

// ---------------------------------------------------------------- búsqueda de rival
let SEEK = null;
state.lastSetup.seekTc ||= '5+0';
state.lastSetup.seekTc = tcPicker($('#seekTc'), TCG_SEEK, state.lastSetup.seekTc, (v) => { if (SEEK) { $$('#seekTc button[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === SEEK.tc)); return; } state.lastSetup.seekTc = v; save(); renderChips(); seekCountsText().then((t) => { if (!SEEK) $('#seekInfo').textContent = t; }); });
state.lastSetup.seekVar ||= 'std';
bindSeg($('#seekVar'), state.lastSetup.seekVar, (v) => {
  if (SEEK) { bindSeg($('#seekVar'), SEEK.variant ? '960' : 'std', () => {}); toast('Cancela la búsqueda para cambiar'); return; }
  state.lastSetup.seekVar = v; save(); seekCountsText().then((t) => { if (!SEEK) $('#seekInfo').textContent = t; });
});
const seekLabel = (o) => `${o.variant ? 'Chess960 ' : ''}${tcGroupOf(o.tc)} ${o.tc}`;
async function seekCountsText() {
  const is960 = state.lastSetup.seekVar === '960';
  try { const rows = await rpc(is960 ? 'seek_counts960' : 'seek_counts'); const n = (rows.find((r) => r.tc === state.lastSetup.seekTc) || {}).n || 0; return n ? `${n} jugador${n > 1 ? 'es' : ''} buscando ${is960 ? 'Chess960 ' : ''}${state.lastSetup.seekTc} ahora` : (is960 ? `Rating Chess960: ${cloud.profile?.r_960 ?? 1200}` : ''); } catch { return ''; }
}
async function seekTick() {
  if (!SEEK) return;
  try {
    const gid = await rpc(SEEK.variant ? 'find_match960' : 'find_match', { p_tc: SEEK.tc });
    if (!SEEK) return;
    if (gid) { stopSeek(false); beep(660, 0.15, 'sine'); vibrate([40, 40, 40]); toast('¡Rival encontrado!'); openOnlineGame(gid); return; }
    const secs = Math.round((Date.now() - SEEK.t0) / 1000);
    $('#seekInfo').textContent = `Buscando rival en ${seekLabel(SEEK)}… ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · rating ±${150 + 10 * secs}`;
  } catch (e) { toast(errMsg(e)); stopSeek(true); return; }
  SEEK.timer = setTimeout(seekTick, 2500);
}
function stopSeek(cancel) {
  if (!SEEK) return;
  clearTimeout(SEEK.timer);
  SEEK = null;
  $('#seekBtn').textContent = 'Buscar partida';
  $('#seekCard').classList.remove('turn');
  const after = () => seekCountsText().then((t) => { if (!SEEK) $('#seekInfo').textContent = t; });
  if (cancel) rpc('cancel_seek').then((gid) => { if (gid) openOnlineGame(gid); else after(); }).catch(after);
  else after();
}
$('#seekBtn').onclick = () => {
  if (SEEK) { stopSeek(true); return; }
  SEEK = { tc: state.lastSetup.seekTc, variant: state.lastSetup.seekVar === '960' ? '960' : null, t0: Date.now(), timer: null };
  $('#seekBtn').textContent = 'Cancelar búsqueda';
  $('#seekInfo').textContent = `Buscando rival en ${seekLabel(SEEK)}…`;
  seekTick();
};
document.addEventListener('visibilitychange', () => { if (document.hidden && SEEK) stopSeek(true); });

// ================================================================ historial
function rowToRec(row) {
  const me = cloud.user.id;
  const myColor = row.white === me ? 'w' : 'b';
  let opp;
  if (row.mode === 'bot') { const lv = LEVELS.find((l) => l.id === row.level) || LEVELS[0]; opp = { name: 'Bot ' + lv.name, rating: myColor === 'w' ? row.black_rating : row.white_rating }; }
  else { const p = PROFILES[myColor === 'w' ? row.black : row.white] || { username: '?' }; opp = { name: p.username, rating: myColor === 'w' ? row.black_rating : row.white_rating }; }
  const myScore = row.result === '1/2-1/2' ? 0.5 : ((row.result === '1-0') === (myColor === 'w') ? 1 : 0);
  const rec = {
    id: row.id, cloud: true, date: Date.parse(row.created_at), mode: row.mode, myColor, opp, levelId: row.level, tc: row.tc,
    result: row.result, reason: REASONS[row.reason] || row.reason || '', myScore, delta: (myColor === 'w' ? row.white_delta : row.black_delta) || 0,
    rated: row.rated, ratingBefore: myColor === 'w' ? row.white_rating : row.black_rating, sans: row.sans || [],
    opening: row.opening_name, eco: row.opening_eco, analysis: row.analysis?.v === 2 ? unpackAnalysis(row.analysis, row.sans || [], row.start_fen || undefined) : row.analysis,
    ...(row.variant ? { variant: row.variant, startFen: row.start_fen } : {}),
  };
  if (rec.analysis && rec.analysis.summary) rec.acc = rec.analysis.summary[myColor].accuracy;
  rec.pgn = row.pgn || buildPgn(rec);
  return rec;
}
let HISTORY = null;
function resultCode(g) { return g.myScore === 1 ? 'W' : g.myScore === 0 ? 'L' : 'D'; }

// ---------- Importar partidas de chess.com / Lichess ----------
// Guarda las importadas en este navegador. Devuelve false si el navegador no dejó guardar (sin espacio).
let extSaveT = null;
function saveExt() {
  EXT.games.sort((a, b) => b.date - a.date);
  if (EXT.games.length > EXT_MAX) EXT.games.length = EXT_MAX;
  if (EXT_IDB) {
    // se agrupan los guardados seguidos (el análisis guarda después de cada partida)
    clearTimeout(extSaveT);
    extSaveT = setTimeout(() => { IDB.set('ext', EXT).catch(() => { EXT_IDB = false; saveExtLS(); }); }, 400);
    return true;
  }
  return saveExtLS();
}
function saveExtLS() {
  try { localStorage.setItem('jaque.ext', JSON.stringify(EXT)); return true; }
  catch { // sin espacio: soltar los análisis más antiguos y reintentar
    EXT.games.slice(EXT.games.length >> 1).forEach((g) => { delete g.analysis; });
    try { localStorage.setItem('jaque.ext', JSON.stringify(EXT)); return true; } catch { return false; }
  }
}
// Con cuenta, las importadas también se guardan en la nube: así aparecen en cualquier dispositivo
// (en iPhone, Safari y la app instalada no comparten lo guardado en el teléfono).
// agrega el reloj a partidas importadas antes de que se guardara; devuelve las que cambiaron
function extPatchClocks(found, have) {
  const out = [];
  for (const g of found) { const old = have.get(g.id); if (old && !old.clk && g.clk && g.clk.length === old.sans.length) { old.clk = g.clk; out.push(old); } }
  return out;
}
// a la nube va sin el PGN (se rearma) y con el análisis comprimido
const extForCloud = (g) => { const { pgn, ...rest } = g; if (rest.analysis) rest.analysis = packAnalysis(rest.analysis); return rest; };
async function extUpload(games, log) {
  if (!loggedIn() || !games.length) return true;
  try {
    for (let i = 0; i < games.length; i += 100) {
      log && log(`Guardando en tu cuenta… ${Math.min(i + 100, games.length)} de ${games.length}`);
      await rpc('ext_save', { p_games: games.slice(i, i + 100).map(extForCloud) });
    }
    return true;
  } catch (e) { console.warn(e); return false; }
}
let EXT_SYNCED = 0;
async function syncExt(force = false) {
  await EXT_READY;
  if (!loggedIn() || (!force && Date.now() - EXT_SYNCED < 60000)) return false;
  EXT_SYNCED = Date.now();
  let rows, ids;
  try {
    // incremental: solo lo que cambió desde la última vez, más la lista de ids de la nube
    const r = await rpc('ext_sync', { p_since: EXT.syncAt || null });
    rows = r.rows || []; ids = r.ids || []; EXT.syncAt = r.now;
  } catch {
    try { rows = (await rpc('ext_list')) || []; ids = rows.map((g) => g.id); } catch { return false; }
  }
  const cloudIds = new Set(ids);
  const have = new Map(EXT.games.map((g) => [g.id, g]));
  let added = 0;
  const better = [];   // analizadas en este dispositivo cuya copia en la nube no tiene análisis
  for (const g of rows) {
    if (g.analysis?.v === 2) g.analysis = unpackAnalysis(g.analysis, g.sans, g.startFen) || undefined;
    const mine = have.get(g.id);
    if (mine) { mergeIdeas(mine, g); if (!mine.analysis && g.analysis) { mine.analysis = g.analysis; mine.acc = g.acc; } else if (mine.analysis && !g.analysis) better.push(mine); continue; }
    g.pgn = buildPgn(g); EXT.games.push(g); added++;
  }
  // las que estaban solo en este teléfono (importadas antes de existir la copia en la cuenta) se suben
  // (una vez por sesión, para no reintentar en bucle si la nube tiene un límite menor)
  const onlyHere = EXT.games.filter((g) => !cloudIds.has(g.id));
  if ((onlyHere.length || better.length) && !syncExt.up) { syncExt.up = 1; extUpload([...onlyHere, ...better]); }
  if (added || rows.length) { if (!EXT.at) EXT.at = Date.now(); saveExt(); }
  return added > 0;
}
function openImport() {
  const months = state.lastSetup.extMonths || 3;
  openSheet(`<div class="sheethead"><b>Importar partidas</b><button class="btn ghost small" data-close>✕</button></div>
    <p class="muted small" style="margin-top:0">Solo tu nombre de usuario: no pide contraseña. Se guardan en este teléfono y aparecen en el historial, el informe y Mis errores (no cambian tu rating en AndesChess).</p>
    <label class="lbl">Usuario de chess.com</label><input id="imCC" maxlength="30" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(EXT.cc || '')}" placeholder="opcional">
    <label class="lbl">Usuario de Lichess</label><input id="imLI" maxlength="30" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(EXT.li || '')}" placeholder="opcional">
    <label class="lbl">Desde hace</label><div class="seg" id="imMonths"><button data-v="1">1 mes</button><button data-v="3">3 meses</button><button data-v="6">6 meses</button><button data-v="12">1 año</button></div>
    <button class="btn big primary" id="imGo" style="margin-top:14px">Importar</button>
    <div class="muted small center" id="imLog" style="margin-top:8px"></div>
    ${EXT.games.length ? `<button class="btn ghost small" id="imClear" style="margin-top:10px">Quitar las ${EXT.games.length} partidas importadas</button>` : ''}`, (m) => {
    let mo = months;
    bindSeg(m.querySelector('#imMonths'), String(mo), (v) => { mo = +v; });
    const log = (t) => { m.querySelector('#imLog').textContent = t; };
    const ok = (u) => !u || /^[A-Za-z0-9_-]{2,30}$/.test(u);
    m.querySelector('#imGo').onclick = async () => {
      const cc = m.querySelector('#imCC').value.trim(), li = m.querySelector('#imLI').value.trim();
      if (!cc && !li) { log('Escribe al menos un usuario.'); return; }
      if (!ok(cc) || !ok(li)) { log('El usuario solo puede tener letras, números, guion y guion bajo.'); return; }
      const btn = m.querySelector('#imGo'); btn.disabled = true;
      state.lastSetup.extMonths = mo; save();
      const found = []; const errs = [];
      if (cc) try { found.push(...await importChesscom(cc, mo, log)); } catch (e) { errs.push(e.message || 'No pude conectar con chess.com.'); }
      if (li) try { found.push(...await importLichess(li, mo, log)); } catch (e) { errs.push(e.message || 'No pude conectar con Lichess.'); }
      const have = new Map(EXT.games.map((g) => [g.id, g]));
      let nuevas = 0;
      const patched = extPatchClocks(found, have);
      if (patched.length) extUpload(patched);
      for (const g of found) {
        if (have.has(g.id)) continue;
        const c = new Chess(); g.sans.forEach((x) => c.move(x));
        c.header('Event', g.src, 'Site', g.url, 'Date', new Date(g.date).toISOString().slice(0, 10).replace(/-/g, '.'),
          'White', g.myColor === 'w' ? (g.src === 'Lichess' ? li : cc) : g.opp.name, 'Black', g.myColor === 'b' ? (g.src === 'Lichess' ? li : cc) : g.opp.name, 'Result', g.result);
        g.pgn = c.pgn();
        const op = await classify(g.sans).catch(() => null);
        if (op) { g.opening = op.name; g.eco = op.eco; }
        EXT.games.push(g); nuevas++;
        if (nuevas % 50 === 0) { log(`Ordenando aperturas… ${nuevas}`); await new Promise((r) => setTimeout(r)); }
      }
      EXT.cc = cc; EXT.li = li; EXT.at = Date.now();
      const savedHere = saveExt();
      const fresh = EXT.games.filter((g) => !have.has(g.id));
      const savedCloud = await extUpload(fresh, log);
      btn.disabled = false;
      const where = loggedIn() ? (savedCloud ? ' Quedaron guardadas en tu cuenta: las verás en Yo → Historial desde cualquier dispositivo.' : ' No pude guardarlas en tu cuenta; vuelve a tocar Actualizar con conexión.')
        : savedHere ? ' Están en Yo → Historial de este navegador.' : '';
      const warn = !savedHere && !(loggedIn() && savedCloud) ? ' Ojo: tu navegador no dejó guardarlas (sin espacio o en modo privado); se perderán al cerrar. Entra con tu cuenta para guardarlas en la nube.' : '';
      log([nuevas ? `${nuevas} partidas nuevas importadas.${where}${warn}` : found.length ? 'No había partidas nuevas.' : 'No encontré partidas en ese período.', ...errs].join(' '));
      if (nuevas) { toast(`${nuevas} partidas importadas`); renderHistory(); }
    };
    const clr = m.querySelector('#imClear');
    if (clr) clr.onclick = () => {
      if (clr.dataset.sure !== '1') { clr.dataset.sure = '1'; clr.textContent = 'Toca otra vez para confirmar'; return; }
      EXT.games = []; EXT.at = 0; saveExt(); if (loggedIn()) rpc('ext_clear').catch(() => {}); closeSheet(); toast('Partidas importadas quitadas'); renderHistory();
    };
  });
}

async function renderHistory() {
  await EXT_READY;
  const el = $('#historyList');
  let games;
  const pendingUpload = state.games.filter((g) => g.mode === 'bot' && !g.uploaded && !g.practice);
  if (loggedIn()) {
    try {
      const rows = await rpc('my_games', { p_limit: 150 });
      await loadProfiles(rows.flatMap((r) => [r.white, r.black]));
      games = rows.map(rowToRec);
      const practice = state.games.filter((g) => g.practice || g.mode === 'local');
      games = [...games, ...practice].sort((a, b) => b.date - a.date);
    } catch (e) { games = state.games; toast('Sin conexión: mostrando partidas de este teléfono'); }
  } else games = state.games;
  if (EXT.games.length) games = [...games, ...EXT.games].sort((a, b) => b.date - a.date);
  HISTORY_ALL = games;
  drawHistory(pendingUpload);
  if (loggedIn()) syncExt().then((added) => { if (added) renderHistory(); });
}
let HISTORY_ALL = [];
state.lastSetup.histCat ||= 'all';
function drawHistory(pendingUpload = []) {
  const el = $('#historyList');
  const cat = state.lastSetup.histCat;
  const games = cat === 'all' ? HISTORY_ALL : HISTORY_ALL.filter((g) => tcCat(g.tc) === cat);
  HISTORY = games;
  let h = `<div class="seg" id="histCat">${STAT_CATS.map((c) => `<button data-v="${c.id}">${c.label}</button>`).join('')}</div>`;
  h += `<div class="card importcard"><div class="row between"><div><b>Partidas de chess.com y Lichess</b><div class="muted small">${EXT.games.length ? `${EXT.games.length} importadas${EXT.at ? ' · ' + new Date(EXT.at).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' }) : ''}` : 'Tráelas para analizarlas y ver tus errores'}</div></div><button class="btn small primary" id="openImport">${EXT.games.length ? 'Actualizar' : 'Importar'}</button></div></div>`;
  if (loggedIn() && pendingUpload.length) h += `<div class="card"><b>${pendingUpload.length} partidas de este teléfono</b><div class="muted small">Súbelas a tu cuenta para verlas en cualquier lado (no cambian tu rating).</div><button class="btn primary" id="uploadLocal" style="margin-top:10px">Subir a mi cuenta</button></div>`;
  const done = () => { bindUpload(pendingUpload); $('#openImport').onclick = openImport; bindSeg($('#histCat'), cat, (v) => { state.lastSetup.histCat = v; save(); drawHistory(pendingUpload); }); };
  if (!games.length) {
    el.innerHTML = h + (HISTORY_ALL.length ? '<div class="empty">No hay partidas en esta categoría.</div>' : '<div class="empty">Aún no hay partidas.<br>¡Juega la primera!</div>');
    done(); return;
  }
  h += games.map((g, i) => {
    const rc = resultCode(g);
    const d = new Date(g.date);
    const when = d.toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
    const col = cdot(g.myColor);
    const delta = g.rated ? `<span class="hdelta ${g.delta >= 0 ? 'up' : 'down'}">${g.delta >= 0 ? '+' : ''}${g.delta}</span>` : '';
    const tags = [g.variant ? VARIANTS[g.variant]?.name + (g.mode === 'local' ? ' · dos jugadores' : '') : g.mode === 'ext' ? g.src : g.mode === 'local' ? 'Dos jugadores' : g.practice ? 'Práctica' : g.mode === 'corr' ? 'Correspondencia' : g.mode === 'online' ? 'Online' : '', g.botOpening ? 'Bot con ' + g.botOpening : '', g.opening || ''].filter(Boolean).join(', ');
    const badge = g.mode === 'local' ? `<div class="hres D" style="font-size:11px">${g.result === '1/2-1/2' ? '½–½' : g.result.replace('-', '–')}</div>` : `<div class="hres ${rc}">${{ W: 'G', L: 'P', D: '½' }[rc]}</div>`;
    return `<div class="hitem" data-i="${i}">${badge}
      <div class="hmain"><b>${g.mode === 'local' ? `${esc(g.names.w)} – ${esc(g.names.b)}` : `${col} vs ${esc(g.opp.name)} ${g.opp.rating ? '(' + g.opp.rating + ')' : ''}`}</b>
      ${tags ? `<div class="tagline">${esc(tags)}</div>` : ''}
      <div class="small muted">${esc(g.reason)} en la jugada ${Math.ceil(g.sans.length / 2)}${g.acc != null ? `, ${g.acc}% de precisión` : ''}</div></div>
      <div class="hside">${delta}<span class="small muted">${when}</span><span class="small muted">${tcLabel(g.tc)}</span></div></div>`;
  }).join('');
  el.innerHTML = h;
  done();
  el.onclick = (e) => { const it = e.target.closest('.hitem'); if (it) openAnalysis(HISTORY[+it.dataset.i], 'history'); };
}
function bindUpload(list) {
  const b = $('#uploadLocal'); if (!b) return;
  b.onclick = async () => {
    b.disabled = true;
    let ok = 0;
    for (const g of list) {
      try {
        if (!g.opening) { const op = await classify(g.sans).catch(() => null); if (op) { g.opening = op.name; g.eco = op.eco; } }
        await rpc('import_bot_game', { p_sans: g.sans, p_result: g.result, p_reason: g.reason, p_color: g.myColor, p_level: g.levelId || 1,
          p_tc: g.tc || 'none', p_opening_eco: g.eco || null, p_opening_name: g.opening || null, p_pgn: g.pgn, p_client_id: g.id, p_played_at: new Date(g.date).toISOString() });
        g.uploaded = true; ok++;
      } catch (e) { console.warn(e); }
    }
    save(); toast(`${ok} partidas subidas`); renderHistory();
  };
}
$('#exportAll').onclick = () => {
  const list = HISTORY || state.games;
  if (!list.length) { toast('No hay partidas'); return; }
  downloadText(list.slice().reverse().map((g) => g.pgn).join('\n\n'), 'jaque-partidas.pgn');
};
function downloadText(text, name) {
  const blob = new Blob([text], { type: 'application/x-chess-pgn' });
  const file = new File([blob], name, { type: 'application/x-chess-pgn' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ================================================================ análisis
let A = null;
function openAnalysis(rec, from) {
  if (rec.variant) { openVariantReplay(rec, from); return; }
  A = { rec, from, ply: rec.sans.length, data: null };
  show('analysis');
  $('#anaTitle').textContent = rec.names ? `${shortName(rec.names.w)} – ${shortName(rec.names.b)}` : `vs ${rec.opp.name}`;
  if (!anaCg) anaCg = Chessground($('#anaBoard'), { viewOnly: true, animation: { duration: 150 }, drawable: { enabled: false, visible: true } });
  anaCg.set({ orientation: rec.myColor === 'w' ? 'white' : 'black' });
  $('#anaOpening').textContent = [rec.famous ? rec.reason : '', rec.opening ? `${rec.eco ? rec.eco + ' · ' : ''}${rec.opening}` : ''].filter(Boolean).join(' · ');
  $('#famActions').classList.toggle('hidden', !rec.famous);
  $('#storyBtn').classList.add('hidden'); $('#relatoBtn').classList.add('hidden');
  renderAnaMoves();
  gotoPly(A.ply);
  $('#anaSummary').innerHTML = '';
  $('#anaReview').innerHTML = ''; $('#anaReview').classList.add('hidden');
  $('#evalGraph').innerHTML = '';
  if (rec.famous && !rec.analysis && state.famAna && state.famAna[rec.id]) rec.analysis = state.famAna[rec.id];
  if (rec.analysis && !rec.analysis.quick) { A.data = rec.analysis; afterAnalysis(); return; }
  $('#fromHere').classList.toggle('hidden', !!rec.startFen);
  if (!rec.sans.length && !rec.startFen) { $('#anaInfo').textContent = 'Partida sin jugadas.'; return; }
  runAnalysis();
}
// analiza una partida y guarda el resultado (teléfono y nube); lo usan el análisis y "Mis errores"
async function analyzeRec(rec, onProgress, engine = getAnaEngine(), quick = false) {
  const res = await analyzeGame(engine, rec.sans, onProgress, rec.startFen || undefined, quick ? QUICK_GO : undefined);
  const compact = {
    ...(quick ? { quick: 1 } : {}),
    evals: res.evals.map((e) => ({ cpW: e.cpW, mate: e.mate, best: e.best })),
    moves: res.moves.map((m) => ({ cls: m.cls ? m.cls.key : null, isBest: m.isBest, best: m.bestUci })),
    summary: res.summary,
  };
  rec.analysis = compact;
  rec.acc = res.summary[rec.myColor].accuracy;
  if (rec.famous) {
    state.famAna ||= {};
    state.famAna[rec.id] = compact;
    const keys = Object.keys(state.famAna);
    if (keys.length > 40) delete state.famAna[keys[0]];
    save();
  }
  const stored = state.games.find((g) => g.id === rec.id || g.cloudId === rec.id);
  if (stored) { stored.analysis = compact; stored.acc = rec.acc; save(); }
  if (rec.mode === 'ext') { saveExt(); const g = EXT.games.find((x) => x.id === rec.id); if (g) extUpload([g]); }
  if (loggedIn()) {
    const cid = rec.cloud ? rec.id : rec.cloudId;
    if (cid) rpc('save_analysis', { p_game: cid, p_analysis: rec.variant ? compact : packAnalysis(compact) }).catch(() => {});
  }
  return compact;
}
async function runAnalysis() {
  const rec = A.rec;
  $('#anaProgress').classList.remove('hidden');
  const token = (A.token = uid());
  try {
    const compact = await analyzeRec(rec, (p) => {
      if (A.token !== token) return;
      $('#anaBar').style.width = Math.round(p * 100) + '%';
      $('#anaPct').textContent = `Analizando… ${Math.round(p * 100)}%`;
    });
    if (!A || A.token !== token) return;
    A.data = compact;
    afterAnalysis();
  } catch (e) { console.error(e); toast('No se pudo analizar: ' + errMsg(e)); }
  finally { $('#anaProgress').classList.add('hidden'); }
}
function afterAnalysis() { renderAnaMoves(); renderGraph(); renderSummary(); renderReview(); gotoPly(A.ply); storyBtnToggle(); }
function storyBtnToggle() { const r = A && A.rec; $('#relatoBtn').classList.toggle('hidden', !(r && A.data && relatoOk({ ...r, analysis: A.data }))); $('#storyBtn').classList.toggle('hidden', !(r && A.data && !r.variant && !r.startFen && r.sans.length >= 16)); }
// revisión en palabras: resumen y momentos clave (se pueden tocar para ir a la jugada)
function renderReview() {
  const el = $('#anaReview');
  let r = null;
  try { r = buildReview(A.rec, A.data, fig); } catch (e) { console.error(e); }
  A.review = r;
  if (!r) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = `<h3>Revisión de la partida</h3><p>${r.summary.join(' ')}</p>
    ${r.moments.length ? `<ul class="moments">${r.moments.map((m) => `<li class="${m.kind}" data-ply="${m.ply}">${m.text}</li>`).join('')}</ul>` : ''}`;
  el.onclick = (e) => { const li = e.target.closest('li[data-ply]'); if (li) gotoPly(+li.dataset.ply); };
}
function renderSummary() {
  const s = A.data.summary, rec = A.rec;
  const names = rec.names || { w: rec.myColor === 'w' ? myName() : rec.opp.name, b: rec.myColor === 'b' ? myName() : rec.opp.name };
  $('#anaSummary').innerHTML = ['w', 'b'].map((c) => `<div class="stat"><div class="small muted">${cdot(c)} ${esc(names[c])}</div>
    <div class="big">${s[c].accuracy ?? '–'}%</div><div class="small">precisión</div>
    <div class="small"><span class="tag inaccuracy">${s[c].inaccuracy}</span> imprecisiones · <span class="tag mistake">${s[c].mistake}</span> errores · <span class="tag blunder">${s[c].blunder}</span> graves</div></div>`).join('');
}
function renderGraph() {
  const ev = A.data.evals, n = ev.length;
  $('#evalGraph').classList.toggle('hidden', n < 7);
  if (n < 7) return;
  const W = 300, H = 70;
  const pts = ev.map((e, i) => [i / (n - 1) * W, H - winPct(Math.max(-1500, Math.min(1500, e.cpW))) / 100 * H]);
  const line = pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
  const marks = A.data.moves.map((m, i) => (m.cls === 'blunder' || m.cls === 'mistake')
    ? `<circle cx="${pts[i + 1][0].toFixed(1)}" cy="${pts[i + 1][1].toFixed(1)}" r="2.2" fill="${m.cls === 'blunder' ? '#f06b66' : '#f0a24c'}"/>` : '').join('');
  $('#evalGraph').innerHTML = `<polygon points="0,${H} ${line} ${W},${H}" fill="#efe9f3" fill-opacity=".14"/>
    <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#7a6c8c" stroke-width=".6" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" stroke="#f2945c" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    ${marks}<line id="gCursor" x1="0" y1="0" x2="0" y2="${H}" stroke="#f2945c" stroke-width="1.2"/>`;
  $('#evalGraph').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); gotoPly(Math.round((e.clientX - r.left) / r.width * (n - 1))); };
}
function renderAnaMoves() {
  const sans = A.rec.sans, mv = A.data ? A.data.moves : [];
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
  const c = new Chess(A.rec.startFen || undefined);
  let last = null;
  for (let i = 0; i < ply; i++) last = c.move(sans[i]);
  const shapes = [];
  let info;
  if (A.data) {
    const ev = A.data.evals[ply];
    setEvalBar(ev);
    if (ply > 0) {
      const m = A.data.moves[ply - 1];
      const prev = new Chess(A.rec.startFen || undefined); for (let i = 0; i < ply - 1; i++) prev.move(sans[i]);
      const num = Math.ceil(ply / 2) + (ply % 2 ? '.' : '...');
      const tag = m.cls ? `<span class="tag ${m.cls}">${{ blunder: 'Error grave', mistake: 'Error', inaccuracy: 'Imprecisión' }[m.cls]}</span>`
        : m.isBest ? '<span class="tag best">Mejor jugada</span>' : '<span class="muted">Buena</span>';
      info = `<b>${num} ${fig(sans[ply - 1])}</b> · ${tag} · ${fmtEval(ev.cpW, ev.mate)}`;
      if (m.cls && m.best) {
        const why = A.review && A.review.byPly[ply];
        info += why ? `<div class="why">${why}</div>` : `<br><span class="muted">Mejor era</span> <b>${fig(uciToSan(prev.fen(), m.best))}</b>`;
        shapes.push({ orig: m.best.slice(0, 2), dest: m.best.slice(2, 4), brush: 'green' });
        shapes.push({ orig: last.from, dest: last.to, brush: 'red' });
      }
    } else info = `Posición inicial · ${fmtEval(ev.cpW, ev.mate)}`;
    if (!(ply > 0 && A.data.moves[ply - 1].cls) && ev.best && !c.isGameOver()) shapes.push({ orig: ev.best.slice(0, 2), dest: ev.best.slice(2, 4), brush: 'paleGreen' });
    const gc = document.getElementById('gCursor');
    if (gc) { const x = ply / Math.max(1, sans.length) * 300; gc.setAttribute('x1', x); gc.setAttribute('x2', x); }
  } else info = ply ? `<b>${Math.ceil(ply / 2)}${ply % 2 ? '.' : '...'} ${fig(sans[ply - 1])}</b>` : 'Posición inicial';
  if (ply === sans.length && A.rec.result) info += `<br><b>${A.rec.result}</b> <span class="muted">· ${esc(A.rec.reason)}</span>`;
  if (A.rec.notes && A.rec.notes[ply]) info += `<div class="note">${esc(A.rec.notes[ply])}</div>`;
  $('#anaInfo').innerHTML = info;
  anaCg.set({ fen: c.fen(), lastMove: last ? [last.from, last.to] : undefined, check: c.isCheck() ? colorName(c.turn()) : false });
  anaCg.setAutoShapes(shapes);
  $$('#anaMoves .m').forEach((el) => el.classList.toggle('cur', +el.dataset.ply === ply));
  liveEvalPosition(c.fen(), c.turn(), c.isGameOver());
}
function setEvalBar(ev) {
  const pct = winPct(Math.max(-1500, Math.min(1500, ev.cpW)));
  const wb = A.rec.myColor === 'w';
  $('#evalFill').style.height = (wb ? pct : 100 - pct) + '%';
  $('#evalFill').style.background = wb ? '#f3ece0' : '#222';
  $('#evalBar').style.background = wb ? '#222' : '#f3ece0';
  $('#evalTxt').textContent = fmtEval(ev.cpW, ev.mate);
}
// evaluación del motor en vivo de la posición actual (siempre visible, se actualiza por profundidad)
let liveEngine = null, liveTok = null;
function stopLive() { liveTok = null; if (liveEngine) liveEngine.stop(); }
function liveEvalPosition(fen, turn, over) {
  const el = $('#anaLive'); if (!el) return;
  if (over) { stopLive(); el.innerHTML = '<span class="muted">Fin de la partida.</span>'; return; }
  const tok = liveTok = {};
  if (!liveEngine) liveEngine = new Engine();
  liveEngine.stop();
  el.innerHTML = '<span class="muted">Motor pensando…</span>';
  liveEngine.search(fen, 'go depth 22', 1, (info) => {
    if (liveTok !== tok) return;
    const s = info.score;
    const mateW = s.mate != null ? (turn === 'w' ? s.mate : -s.mate) : null;
    const cpW = s.mate != null ? (mateW > 0 ? 10000 : -10000) : (turn === 'w' ? s.cp : -s.cp);
    setEvalBar({ cpW, mate: mateW });
    let best = ''; try { if (info.pv && info.pv[0]) best = fig(uciToSan(fen, info.pv[0])); } catch {}
    el.innerHTML = `<b>Motor</b> ${fmtEval(cpW, mateW)} <span class="muted">· profundidad ${info.depth}${best ? ` · mejor <b>${best}</b>` : ''}</span>`;
  }).catch(() => {});
}
$$('.ana-nav .btn').forEach((b) => b.onclick = () => gotoPly({ first: 0, prev: A.ply - 1, next: A.ply + 1, last: A.rec.sans.length }[b.dataset.nav]));
document.addEventListener('keydown', (e) => {
  if (!$('#analysis').classList.contains('active') || e.target.closest('input, select, textarea')) return;
  const k = { ArrowLeft: A.ply - 1, ArrowRight: A.ply + 1, Home: 0, End: A.rec.sans.length, ArrowUp: 0, ArrowDown: A.rec.sans.length }[e.key];
  if (k != null) { e.preventDefault(); gotoPly(k); }
  if (e.key === 'Escape' && $('#sheetModal').classList.contains('hidden') && $('#openingSheet').classList.contains('hidden')) $('#anaBack').click();
});
// atajos en la partida: F gira el tablero
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === 'f' || e.key === 'F') && $('#game').classList.contains('active')) $('#flipBtn').click();
});
(() => {
  let x0 = null;
  const el = $('#anaBoard');
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 40) gotoPly(A.ply + (dx < 0 ? 1 : -1)); else if (Math.abs(dx) < 8) gotoPly(A.ply + 1);
  });
})();
$('#anaBack').onclick = () => {
  if (A) A.token = null;
  if (anaEngine) { anaEngine.terminate(); anaEngine = null; }
  stopLive(); if (liveEngine) { liveEngine.terminate(); liveEngine = null; }
  if (A && A.from === 'game' && G) { show('game'); $('#endModal').classList.remove('hidden'); }
  else if (A && A.from === 'famous') { show('home'); goTab('masters'); }
  else if (A && A.from === 'profile') { show('home'); goTab('user'); }
  else if (A && A.from === 'mistakes') { show('home'); goTab('mistakes'); }
  else if (A && A.from === 'opfix') { show('home'); goTab('opfix'); }
  else if (A && A.from === 'analyze') { show('home'); goTab('analyze'); }
  else if (A && A.from === 'studies') { show('home'); goTab('studies'); }
  else if (A && A.from === 'story') { show('home'); goTab('story'); }
  else if (A && A.from === 'relato') { show('home'); goTab('relato'); }
  else if (A && A.from === 'insights') { show('home'); goTab('insights'); }
  else if (A && A.from === 'home') { renderHome(); goTab('play'); show('home'); }
  else if (A && A.from === 'tournament') { show('home'); if (LAST_TOUR) openTournament(LAST_TOUR); else goTab('online'); }
  else { renderHome(); goTab('history'); show('home'); }
};
$('#copyPgn').onclick = async () => { await navigator.clipboard.writeText(A.rec.pgn).catch(() => {}); toast('PGN copiado'); };
$('#sharePgn').onclick = () => {
  const d = new Date(A.rec.date);
  downloadText(A.rec.pgn, `jaque-${d.toISOString().slice(0, 10)}-vs-${A.rec.opp.name.replace(/[^\w]+/g, '_')}.pgn`);
};

// ================================================================ apertura del bot
const fmtLine = (sans) => sans.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}.` : '') + m).join(' ');
async function renderOpeningPick() {
  const sel = state.lastSetup.opening;
  const btn = $('#openingBtn');
  btn.classList.toggle('set', !!sel);
  if (!sel) { $('#openingName').textContent = 'Libre (el bot elige)'; $('#openingInfo').textContent = ''; return; }
  const d = await loadBook().catch(() => null);
  if (!d) return;
  const lines = linesFor(d, sel);
  $('#openingName').textContent = bookEs(d, sel.name || sel.fam);
  const ml = mainLine(lines, sel.name || sel.fam);
  $('#openingInfo').textContent = (ml.length ? `Al empezar se juega sola: ${fmtLine(ml)}. ` : '') + (lines.length > 1 ? `Después el bot sigue la teoría (${lines.length} líneas) hasta que tú o el libro se salgan; luego juega Stockfish.` : 'Después juega Stockfish.');
}
let opView = null; // null = familias, string = familia abierta
async function openOpeningSheet() {
  opView = null; $('#opSearch').value = '';
  $('#openingSheet').classList.remove('hidden');
  await renderOpList();
}
async function renderOpList() {
  const d = await loadBook();
  const q = $('#opSearch').value.trim().toLowerCase();
  const sel = state.lastSetup.opening;
  const isOn = (fam, name) => sel && sel.fam === fam && (sel.name || null) === (name || null);
  const item = (fam, name, sub, attrs) => `<div class="opitem ${isOn(fam, name) ? 'on' : ''}" ${attrs}><b>${esc(bookEs(d, name || fam))}</b>${sub ? `<div class="small">${esc(sub)}</div>` : ''}</div>`;
  $('#opBack').style.visibility = opView ? 'visible' : 'hidden';
  $('#opTitle').textContent = opView ? bookEs(d, opView) : 'Apertura del bot';
  let h = '';
  if (opView) {
    const f = d.fams.find((x) => x.fam === opView);
    const all = linesFor(d, { fam: opView });
    h += item(opView, null, `Todas las variantes al azar · ${all.length} líneas`, `data-pick="${esc(opView)}"`);
    const vars = [...new Set(f.vars.map((v) => v.split(',')[0]))].filter((v) => !q || v.toLowerCase().includes(q));
    h += '<div class="opsec">Variantes</div>' + vars.map((v) => {
      const ls = linesFor(d, { fam: opView, name: v });
      return item(opView, v, `${ls[0] ? ls[0].eco + ' · ' : ''}${fmtLine(mainLine(ls, v)).slice(0, 70)}`, `data-pick="${esc(opView)}" data-name="${esc(v)}"`);
    }).join('');
  } else {
    h += `<div class="opitem ${!sel ? 'on' : ''}" data-free="1"><b>Libre</b><div class="small">El bot juega lo que quiera</div></div>`;
    const match = (t) => t && t.toLowerCase().includes(q);
    const fams = d.fams.filter((f) => !q || match(f.fam) || match(d.es[f.fam]));
    h += '<div class="opsec">Aperturas</div>' + fams.map((f) => `<div class="opitem ${sel && sel.fam === f.fam ? 'on' : ''}" data-fam="${esc(f.fam)}"><b>${esc(bookEs(d, f.fam))}</b><div class="small">${d.es[f.fam] ? esc(f.fam) + ' · ' : ''}${f.n} líneas</div></div>`).join('');
    if (q.length >= 2) {
      const vs = d.lines.filter((l) => l.name !== l.fam && (match(l.name) || l.eco.toLowerCase() === q)).slice(0, 60);
      if (vs.length) h += '<div class="opsec">Variantes</div>' + vs.map((l) => item(l.fam, l.name, `${l.eco} · ${fmtLine(l.sans)}`, `data-pick="${esc(l.fam)}" data-name="${esc(l.name)}"`)).join('');
    }
  }
  $('#opList').innerHTML = h || '<div class="empty">Sin resultados</div>';
  $('#opList').scrollTop = 0;
}
$('#openingBtn').onclick = openOpeningSheet;
$('#opClose').onclick = () => $('#openingSheet').classList.add('hidden');
$('#opBack').onclick = () => { opView = null; $('#opSearch').value = ''; renderOpList(); };
$('#opSearch').oninput = () => renderOpList();
$('#opList').onclick = (e) => {
  const it = e.target.closest('.opitem'); if (!it) return;
  if (it.dataset.free) { state.lastSetup.opening = null; }
  else if (it.dataset.fam) { opView = it.dataset.fam; $('#opSearch').value = ''; renderOpList(); return; }
  else if (it.dataset.pick) { state.lastSetup.opening = { fam: it.dataset.pick, name: it.dataset.name || null }; }
  save();
  $('#openingSheet').classList.add('hidden');
  renderOpeningPick();
};

// ================================================================ partidas de maestros
let FAM = null;
const loadFamous = () => (FAM ||= fetch('vendor/famous.json').then((r) => r.json()).then((d) => {
  d.cols.forEach((c) => c.games.forEach((g, i) => { g.col = c; g.i = i; }));
  return d;
}));
function shortName(n) { return String(n || '?').split(',')[0].trim(); }
function famRes(g) { return g.r === '1/2-1/2' ? '½–½' : g.r === '1-0' ? '1–0' : g.r === '0-1' ? '0–1' : ''; }
function famItem(g) {
  const sub = [g.col.games.length > 20 && g.rd ? 'Ronda ' + g.rd : '', g.t || '', g.op ? g.op.split(':')[0] : '', Math.ceil(g.s.split(' ').length / 2) + ' jug.'].filter(Boolean).join(' · ');
  return `<div class="fgame" data-col="${g.col.id}" data-i="${g.i}"><div class="grow"><b>${esc(shortName(g.w))} – ${esc(shortName(g.b))}</b><div class="small muted">${esc(sub)}</div></div><span class="res">${famRes(g)}</span></div>`;
}
async function renderMasters() {
  const d = await loadFamous();
  $('#famCols').innerHTML = d.cols.map((c) => `<div class="colcard" data-colid="${c.id}"><b>${esc(c.name)}</b><div class="small muted">${esc(c.desc)}</div><div class="meta">${c.games.length} partidas · ${esc(c.src)}</div></div>`).join('');
}
$('#famCols').onclick = (e) => { const c = e.target.closest('[data-colid]'); if (c) openFamCol(c.dataset.colid); };
async function openFamCol(id) {
  const d = await loadFamous();
  const col = d.cols.find((c) => c.id === id);
  $('#famHome').classList.add('hidden'); $('#famCol').classList.remove('hidden');
  $('#famColTitle').textContent = col.name; $('#famColDesc').textContent = col.desc + ' Fuente: ' + col.src + '.';
  const players = [...new Set(col.games.flatMap((g) => [g.w, g.b]))].sort();
  $('#famPlayer').innerHTML = '<option value="">Todos los jugadores</option>' + players.map((p) => `<option>${esc(p)}</option>`).join('');
  const evs = [...new Set(col.games.map((g) => g.ev))];
  $('#famEvent').classList.toggle('hidden', evs.length < 2);
  $('#famEvent').innerHTML = '<option value="">Todos los torneos</option>' + evs.map((e) => `<option>${esc(e)}</option>`).join('');
  const render = () => {
    const p = $('#famPlayer').value, ev = $('#famEvent').value;
    $('#famGames').innerHTML = col.games.filter((g) => (!p || g.w === p || g.b === p) && (!ev || g.ev === ev)).map(famItem).join('');
  };
  $('#famPlayer').onchange = render; $('#famEvent').onchange = render; render();
  document.querySelector('.tabs-body').scrollTop = 0;
}
$('#famBack').onclick = () => { $('#famCol').classList.add('hidden'); $('#famHome').classList.remove('hidden'); };
$('#famSearch').oninput = async () => {
  const q = $('#famSearch').value.trim().toLowerCase();
  if (q.length < 2) { $('#famResults').innerHTML = ''; $('#famCols').classList.remove('hidden'); return; }
  const d = await loadFamous();
  const hits = [];
  const words = q.split(/\s+/).filter(Boolean);
  for (const c of d.cols) for (const g of c.games) {
    const hay = (g.w + ' ' + g.b + ' ' + g.op + ' ' + g.eco + ' ' + c.name + ' ' + (g.t || '') + ' ' + (g.d || '')).toLowerCase();
    if (words.every((w) => hay.includes(w))) hits.push(g);
  }
  $('#famCols').classList.add('hidden');
  $('#famResults').innerHTML = `<div class="list-title">${hits.length} partidas</div>` + hits.slice(0, 80).map((g) => famItem(g).replace('<div class="small muted">', `<div class="small muted">${esc(g.col.name)} · `)).join('');
};
document.addEventListener('click', async (e) => {
  const it = e.target.closest('.fgame'); if (!it) return;
  const d = await loadFamous();
  const g = d.cols.find((c) => c.id === it.dataset.col).games[+it.dataset.i];
  openAnalysis(famousRec(g), 'famous');
});
function famousRec(g) {
  const sans = g.s.split(' ');
  const c = new Chess(); for (const m of sans) c.move(m);
  c.setHeader('Event', g.ev || g.col.name); if (g.rd) c.setHeader('Round', g.rd);
  if (g.d) c.setHeader('Date', g.d.replace(/-/g, '.'));
  c.setHeader('White', g.w); c.setHeader('Black', g.b); c.setHeader('Result', g.r);
  if (g.eco) c.setHeader('ECO', g.eco); if (g.op) c.setHeader('Opening', g.op);
  c.setHeader('Annotator', 'Fuente: ' + g.col.src);
  return {
    id: 'fam:' + g.col.id + ':' + g.i, famous: true, g, names: { w: g.w, b: g.b }, myColor: g.r === '0-1' ? 'b' : 'w',
    opp: { name: g.r === '0-1' ? g.w : g.b }, sans, result: g.r === '*' ? null : g.r,
    reason: g.col.name + (g.rd && g.col.games.length > 20 ? ' · ronda ' + g.rd : '') + (g.t ? ' · ' + g.t : ''),
    opening: g.op || null, eco: g.eco || null, notes: g.n || null, date: Date.parse(g.d) || Date.now(), pgn: c.pgn(),
  };
}
// practicar la apertura de la partida contra el bot
$('#famPractice').onclick = () => {
  const rec = A.rec;
  const n = Math.min(rec.sans.length, 14);
  startBotGame(rec.myColor, state.lastSetup.level, 'none', { practice: true, sans: rec.sans.slice(0, n), startSans: rec.sans.slice(0, n) });
  toast(`Práctica: ${rec.opening ? rec.opening.split(':')[0] : 'apertura'} tras ${Math.ceil(n / 2)} jugadas · nivel ${state.lastSetup.level}`, 3200);
};

// ================================================================ partidas como historia
// Una partida analizada se divide en capítulos con nombre (buildChapters). Eliges a quién sigues, adivinas sus
// jugadas y en cada una te explicamos qué hace; si te equivocas, te decimos por qué. Sirve para partidas de
// maestros y para las tuyas (importadas o jugadas aquí).
let HS = null, hsCg = null;
const HS_CLASSICS = [['clasicos', 4], ['capablanca', 4], ['lb-n3yHJI5Y', 3]];
function hsNames(rec) {
  if (rec.names) return rec.names;
  const me = myName(), op = (rec.opp && rec.opp.name) || 'Rival';
  return rec.myColor === 'b' ? { w: op, b: me } : { w: me, b: op };
}
const hsIsMe = (rec, side) => !rec.famous && !rec.spectator && rec.myColor === side;
const hsWho = (rec, side) => (hsIsMe(rec, side) ? 'tú' : shortName(hsNames(rec)[side]));
const hsYear = (rec) => { const d = rec.g && rec.g.d ? rec.g.d.slice(0, 4) : rec.date ? new Date(rec.date).getFullYear() : ''; return d ? `, ${d}` : ''; };

async function renderStoryList() {
  HS = null; hsCg = null;
  $('#storyBack').classList.remove('hidden');
  const body = $('#storyBody');
  body.innerHTML = `<h2>Partidas como historia</h2>
    <div class="muted small">Cada partida, dividida en capítulos: sacrificios, ataques, piezas que se instalan, errores. Eliges a quién sigues, adivinas sus jugadas y te explicamos el plan detrás de cada una.</div>
    <div class="list-title">Tus partidas</div><div id="hsMine"><div class="muted small">Buscando tus partidas analizadas…</div></div>
    <div class="list-title">Clásicos para empezar</div><div id="hsClassics"></div>
    <p class="muted small" style="margin-top:14px">Cualquier partida que abras en el análisis (de maestros o tuya) tiene el botón «Estudiar como historia».</p>
    <button class="btn" id="hsMasters" style="width:100%">Ver todas las partidas de maestros</button>`;
  $('#hsMasters').onclick = () => goTab('masters');
  const item = (key, title, sub, res) => `<button class="drill" data-hs="${key}"><span class="dmark">${ico('book')}</span><span class="dmain"><b>${esc(title)}</b><small>${esc(sub)}</small></span>${res ? `<span class="res small">${res}</span>` : ''}</button>`;
  const book = await loadBook().catch(() => null);
  const hsOp = (op) => (book ? bookEs(book, op) : op).split(':')[0];
  loadFamous().then((d) => {
    if (!HS_LIST_OK()) return;
    const out = [];
    for (const [id, k] of HS_CLASSICS) {
      const col = d.cols.find((c) => c.id === id); if (!col) continue;
      col.games.filter((g) => g.r !== '1/2-1/2' && g.s.split(' ').length >= 30).slice(0, k)
        .forEach((g) => out.push(item(`fam:${id}:${g.i}`, `${shortName(g.w)} – ${shortName(g.b)}`, [col.name, g.op ? hsOp(g.op) : ''].filter(Boolean).join(' · '), famRes(g))));
    }
    $('#hsClassics').innerHTML = out.join('');
  }).catch(() => { $('#hsClassics').innerHTML = '<div class="muted small">No se pudieron cargar las partidas.</div>'; });
  myGamesForMistakes().then((games) => {
    if (!HS_LIST_OK()) return;
    const ok = games.filter((g) => g.analysis && g.analysis.evals && g.sans && g.sans.length >= 16).slice(0, 8);
    HS_MINE = ok;
    $('#hsMine').innerHTML = ok.length ? ok.map((g, i) => {
      const n = hsNames(g), sc = g.result === '1/2-1/2' ? '½' : g.result ? ((g.result === '1-0') === (g.myColor === 'w') ? 'Ganaste' : 'Perdiste') : '';
      return item(`mine:${i}`, `${shortName(n.w)} – ${shortName(n.b)}`, [g.opening ? hsOp(g.opening) : '', `${Math.ceil(g.sans.length / 2)} jugadas`, new Date(g.date).toLocaleDateString('es-CL')].filter(Boolean).join(' · '), sc);
    }).join('') : '<div class="muted small">Aquí aparecerán tus partidas analizadas. Juega una o impórtala desde Chess.com o Lichess y analízala.</div>';
  }).catch(() => { $('#hsMine').innerHTML = '<div class="muted small">No se pudieron cargar tus partidas.</div>'; });
  body.onclick = async (e) => {
    const b = e.target.closest('[data-hs]'); if (!b) return;
    const [kind, a, c] = b.dataset.hs.split(':');
    if (kind === 'mine') { const g = HS_MINE[+a]; if (g) openStory(g, 'list'); return; }
    const d = await loadFamous();
    const g = d.cols.find((x) => x.id === a).games[+c];
    openStory(famousRec(g), 'list');
  };
}
let HS_MINE = [];
const HS_LIST_OK = () => !HS && document.getElementById('hsMine');
TAB_HOOKS.story = () => { if (!HS || !$('#storyBody').innerHTML.trim()) renderStoryList(); };

async function openStory(rec, from) {
  const S = (HS = { rec, from, data: null, chapters: [], side: null, ply: 0, ok: 0, total: 0, started: false, busy: false, hint: 0, tried: false, feed: [] });
  show('home'); goTab('story');
  $('#storyBack').classList.add('hidden');
  const body = $('#storyBody');
  body.onclick = null;
  const names = hsNames(rec);
  body.innerHTML = `<div class="row between"><button class="btn ghost small" id="hsList">‹ Partidas como historia</button><span class="chip hidden" id="hsScore"></span></div>
    <h2 class="hs-title">${esc(shortName(names.w))} – ${esc(shortName(names.b))}<span class="muted">${esc(hsYear(rec))}</span></h2>
    <div id="hsWork"><div class="ana-progress"><div class="bar"><div id="hsBar0"></div></div><span id="hsPct">Preparando la partida…</span></div></div>`;
  $('#hsList').onclick = () => { HS = null; renderStoryList(); };
  if (rec.famous && !rec.analysis && state.famAna && state.famAna[rec.id]) rec.analysis = state.famAna[rec.id];
  let data = rec.analysis && rec.analysis.evals ? rec.analysis : null;
  if (!data) {
    try {
      data = await analyzeRec(rec, (p) => {
        if (HS !== S) return;
        $('#hsBar0').style.width = Math.round(p * 100) + '%';
        $('#hsPct').textContent = `Stockfish está leyendo la partida… ${Math.round(p * 100)}%`;
      }, getTeachEngine(), true);
    } catch (e) { console.error(e); if (HS === S) $('#hsWork').innerHTML = `<div class="muted">No se pudo analizar la partida: ${esc(errMsg(e))}</div>`; return; }
  }
  if (HS !== S) return;
  S.data = data;
  const book = await loadBook().catch(() => null);
  if (HS !== S) return;
  S.chapters = buildChapters({ ...rec, opening: rec.opening && book ? bookEs(book, rec.opening) : rec.opening }, data);
  S.side = rec.famous ? (rec.result === '0-1' ? 'b' : 'w') : rec.myColor || 'w';
  track('story_open', { famous: !!rec.famous, n: S.chapters.length });
  if (!state.storySeen) { state.storySeen = 1; save(); }
  $('#hsWork').innerHTML = `<div class="seg" id="hsSide"><button data-v="w">Sigues a ${esc(shortName(names.w))}</button><button data-v="b">Sigues a ${esc(shortName(names.b))}</button></div>
    <div class="hs-grid">
      <div class="boardbox"><div id="hsBoard" class="board"></div></div>
      <div class="hs-panel">
        <div class="hs-chap" id="hsChap"></div>
        <div class="hs-feed" id="hsFeed"></div>
        <div class="hs-goals" id="hsGoals"></div>
        <div class="pzbar" id="hsBarBtns"></div>
        <div class="list-title">Capítulos</div>
        <ol class="hs-chapters" id="hsChapters"></ol>
      </div>
    </div>`;
  bindSeg($('#hsSide'), S.side, (v) => { S.side = v; hsIntro(); });
  hsCg = Chessground($('#hsBoard'), { animation: { duration: P.anim }, movable: { free: false, showDests: true, events: { after: onHsMove } }, drawable: { enabled: false, visible: true } });
  $('#hsChapters').onclick = (e) => { const li = e.target.closest('[data-ch]'); if (li) hsJump(+li.dataset.ch); };
  hsIntro();
}
function hsChess(n) { const S = HS, c = new Chess(S.rec.startFen || undefined); for (let i = 0; i < n; i++) c.move(S.rec.sans[i]); return c; }
const hsChapIdx = (ply) => { let k = 0; HS.chapters.forEach((c, i) => { if (c.ply <= ply) k = i; }); return k; };
const hsNum = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '...' : '.'}`;
function hsSync(shapes = []) {
  const S = HS, c = hsChess(S.ply);
  const last = S.ply ? (() => { const p = hsChess(S.ply - 1); const m = p.move(S.rec.sans[S.ply - 1]); return [m.from, m.to]; })() : undefined;
  const mine = S.started && !S.busy && S.ply < S.rec.sans.length && c.turn() === S.side;
  hsCg.set({ fen: c.fen(), orientation: colorName(S.side), turnColor: colorName(c.turn()), lastMove: last, check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: mine ? colorName(S.side) : undefined, dests: mine ? dests(c) : new Map() } });
  hsCg.setAutoShapes(shapes);
  const sc = $('#hsScore');
  sc.classList.toggle('hidden', !S.total); sc.textContent = `${S.ok}/${S.total}`;
  // capítulos y capítulo actual
  const k = hsChapIdx(S.ply), ch = S.chapters[k];
  $('#hsChap').innerHTML = S.started ? `<span class="small muted">Capítulo ${k + 1} de ${S.chapters.length}</span><b>${esc(ch.title)}</b>` : '';
  $('#hsChapters').innerHTML = S.chapters.map((x, i) => `<li data-ch="${i}" class="${S.started && i === k ? 'on' : ''}${S.started && i < k ? ' past' : ''}"><b>${esc(x.title)}</b><span class="small muted">${x.ply ? `jugada ${Math.floor(x.ply / 2) + 1}` : 'jugada 1'}</span></li>`).join('');
  // objetivos de la apertura mientras dura el primer capítulo
  const goalsOn = S.started && k === 0 && S.chapters.length > 1 ? S.ply < S.chapters[1].ply : S.started && k === 0 && S.ply < 24;
  if (goalsOn) {
    const goals = openingGoals(c.fen(), S.side);
    $('#hsGoals').innerHTML = `<div class="small muted">${hsWho(S.rec, S.side) === 'tú' ? 'Tus objetivos' : `Objetivos de ${esc(hsWho(S.rec, S.side))}`} en la apertura</div><ol class="goals">${goals.map((g) => `<li class="${g.done ? 'done' : ''}"><b>${g.t}</b>${g.done ? ' ✓' : g.left > 1 ? ` · faltan ${g.left}` : ''}<div class="small muted">${g.why}</div></li>`).join('')}</ol>`;
  } else $('#hsGoals').innerHTML = '';
}
function hsSay(html, cls = '') {
  const S = HS;
  S.feed.push(`<div class="hs-line ${cls}">${html}</div>`);
  if (S.feed.length > 4) S.feed.shift();
  const el = $('#hsFeed'); el.innerHTML = S.feed.join(''); el.scrollTop = el.scrollHeight;
}
function hsButtons(html) { $('#hsBarBtns').innerHTML = html; }
function hsIntro() {
  const S = HS;
  S.started = false; S.ply = 0; S.ok = 0; S.total = 0; S.feed = []; S.busy = false;
  const who = hsWho(S.rec, S.side), me = who === 'tú';
  const story = S.chapters.slice(1);
  $('#hsFeed').innerHTML = `<div class="hs-line"><p>${me ? 'Juegas tu propia partida' : `Eres <b>${esc(who)}</b>`}. ${story.length ? 'Así se decidió:' : 'Una partida sin grandes giros: sirve para practicar los planes de la apertura.'}</p>
    ${story.length ? `<ul class="hs-story">${story.map((c) => `<li><b>${esc(c.title)}</b> <span class="muted small">jugada ${Math.floor(c.ply / 2) + 1}</span></li>`).join('')}</ul>` : ''}
    <p class="small muted">No te damos las jugadas: las buscas tú. Si te equivocas, te explicamos por qué.</p></div>`;
  hsButtons('<button class="btn primary big" id="hsStart">Empezar</button>');
  $('#hsStart').onclick = () => { S.started = true; S.announced = 0; $('#hsFeed').innerHTML = ''; S.feed = []; hsStep(); };
  hsSync();
}
function hsStep() {
  const S = HS; if (!S || !S.started) return;
  const n = S.rec.sans.length;
  S.hint = 0; S.tried = false;
  if (S.ply >= n) return hsFinish();
  const c = hsChess(S.ply);
  if (c.turn() !== S.side) {
    S.busy = true; hsSync(); hsButtons(hsNavBtns(false));
    const ply = S.ply;
    setTimeout(() => {
      if (HS !== S || S.ply !== ply) return;
      const fen = c.fen(), san = S.rec.sans[ply];
      S.ply++; S.busy = false;
      hsAnnounce(ply);
      hsSay(`${hsNum(ply)} ${esc(hsWho(S.rec, c.turn()) === 'tú' ? 'Jugaste' : shortName(hsNames(S.rec)[c.turn()]) + ' juega')} <b>${fig(san)}</b>. ${describeMove(fen, san, ply)}`, 'opp');
      hsStep();
    }, ply === 0 ? 300 : 900);
    return;
  }
  hsAnnounce(S.ply);
  const who = hsWho(S.rec, S.side);
  hsButtons(hsNavBtns(true));
  hsSync();
  $('#hsChap').insertAdjacentHTML('beforeend', `<div class="small hs-turn">Tu turno: ¿qué ${who === 'tú' ? 'jugaste' : `jugó ${esc(who)}`}?</div>`);
}
function hsAnnounce(ply) {
  const S = HS, i = S.chapters.findIndex((c) => c.ply === ply);
  if (i > 0 && S.announced !== i) { S.announced = i; hsSay(`Capítulo ${i + 1}: <b>${esc(S.chapters[i].title)}</b>`, 'chap'); }
}
function hsNavBtns(mine) {
  return `${mine ? '<button class="btn" id="hsHint">Pista</button><button class="btn" id="hsReveal">Mostrar jugada</button>' : ''}<button class="btn" id="hsNext">Siguiente capítulo</button>`;
}
document.addEventListener('click', (e) => {
  if (!HS || !e.target.closest('#hsBarBtns')) return;
  const id = e.target.closest('button')?.id;
  if (id === 'hsHint') hsHint();
  else if (id === 'hsReveal') hsReveal();
  else if (id === 'hsNext') { const k = hsChapIdx(HS.ply); if (k + 1 < HS.chapters.length) hsJump(k + 1); else { HS.ply = HS.rec.sans.length; hsFinish(); } }
  else if (id === 'hsAgain') { hsSync(); }
});
function hsActual() { const S = HS, c = hsChess(S.ply); return c.move(S.rec.sans[S.ply]); }
function hsHint() {
  const S = HS; if (!S || S.busy) return;
  const m = hsActual();
  S.hint++;
  if (S.hint === 1) { hsSync([{ orig: m.from, brush: 'green' }]); hsSay(`Pista: mueve ${{ p: 'el peón', n: 'el caballo', b: 'el alfil', r: 'la torre', q: 'la dama', k: 'el rey' }[m.piece]} de ${m.from}.`, 'hint'); }
  else { hsSync([{ orig: m.from, dest: m.to, brush: 'green' }]); hsSay(`Es <b>${fig(m.san)}</b>.`, 'hint'); }
}
function hsReveal() {
  const S = HS; if (!S || S.busy || S.ply >= S.rec.sans.length) return;
  const fen = hsChess(S.ply).fen(), san = S.rec.sans[S.ply];
  if (!S.tried) S.total++;
  hsSay(`<span class="guess-no">${hsNum(S.ply)} ${fig(san)}</span>: ${describeMove(fen, san, S.ply)}`);
  S.ply++; hsStep();
}
async function onHsMove(from, to) {
  const S = HS; if (!S || S.busy) return;
  const c = hsChess(S.ply), fen = c.fen(), ply = S.ply;
  let mine;
  try { mine = c.move({ from, to, promotion: 'q' }); } catch { hsSync(); return; }
  const actual = hsActual();
  const desc = describeMove(fen, actual.san, ply);
  if (mine.san === actual.san || (mine.from === actual.from && mine.to === actual.to)) {
    if (!S.tried) { S.ok++; S.total++; }
    beep(760, 0.08, 'sine');
    hsSay(`<span class="guess-ok">✓ ${hsNum(ply)} ${fig(actual.san)}</span>. ${desc}`, 'ok');
    S.ply++; hsStep();
    return;
  }
  // otra jugada: ¿también era buena? Si no, por qué
  S.busy = true; hsSync();
  hsSay('<span class="muted">Mirando tu jugada…</span>', 'tmp');
  const evB = S.data.evals[ply], evActual = S.data.evals[ply + 1];
  let evMine = null;
  try { evMine = await teachEval(c.fen(), 'go depth 11 movetime 400'); } catch {}
  if (HS !== S || S.ply !== ply) return;
  S.feed = S.feed.filter((x) => !x.includes('hs-line tmp')); S.busy = false;
  const lossMine = evMine ? moveLoss(evB, evMine, S.side) : 99, lossActual = moveLoss(evB, evActual, S.side);
  const who = hsWho(S.rec, S.side), whoJ = who === 'tú' ? 'jugaste' : `jugó ${esc(who)}`;
  if (lossMine <= Math.max(lossActual + 4, 5)) {
    if (!S.tried) { S.ok++; S.total++; }
    hsSay(`<span class="guess-ok">${fig(mine.san)} también es buena.</span> En la partida ${whoJ} <b>${fig(actual.san)}</b>: ${desc}`, 'ok');
    S.ply++; hsStep();
    return;
  }
  if (!S.tried) { S.total++; S.tried = true; }
  const why = evMine ? explainOne(fen, mine.san, evB, evMine, S.side, fig) : '';
  hsSay(`<span class="guess-no">${hsNum(ply)} ${fig(mine.san)}</span> no es lo mejor aquí. ${why}`, 'bad');
  hsSync();
  hsButtons(`<button class="btn" id="hsHint">Pista</button><button class="btn primary" id="hsReveal">Mostrar jugada</button><button class="btn" id="hsNext">Siguiente capítulo</button>`);
  $('#hsChap').insertAdjacentHTML('beforeend', '<div class="small hs-turn">Inténtalo otra vez.</div>');
}
function hsJump(k) {
  const S = HS; if (!S) return;
  S.started = true; S.busy = false; S.ply = S.chapters[k].ply; S.announced = k;
  hsSay(`Capítulo ${k + 1}: <b>${esc(S.chapters[k].title)}</b>`, 'chap');
  hsStep();
}
function hsFinish() {
  const S = HS;
  S.busy = false; hsSync();
  const who = hsWho(S.rec, S.side);
  const pct = S.total ? Math.round((100 * S.ok) / S.total) : 0;
  hsSay(`<b>Fin de la partida${S.rec.result ? ` (${S.rec.result.replace('1/2-1/2', '½–½')})` : ''}.</b> ${S.total ? `Encontraste ${S.ok} de ${S.total} jugadas${who === 'tú' ? ' tuyas' : ` de ${esc(who)}`} (${pct}%).` : ''}`, 'chap');
  hsButtons('<button class="btn primary" id="hsOther">Seguir al otro bando</button><button class="btn" id="hsAna">Ver análisis</button><button class="btn" id="hsMore">Otra partida</button>');
  $('#hsOther').onclick = () => { S.side = S.side === 'w' ? 'b' : 'w'; bindSeg($('#hsSide'), S.side, (v) => { S.side = v; hsIntro(); }); hsIntro(); };
  $('#hsAna').onclick = () => { const rec = S.rec; HS = null; openAnalysis(rec, 'story'); };
  $('#hsMore').onclick = () => { HS = null; renderStoryList(); };
  track('story_done', { ok: S.ok, total: S.total });
}
$('#storyBtn').onclick = () => { if (A && A.rec) { const rec = A.rec; if (A.data && !rec.analysis) rec.analysis = A.data; openStory(rec, 'analysis'); } };

// ================================================================ el relato de tus partidas
// La historia de una partida tuya con la pregunta «¿qué buscabas?» (ideas.js y relato.js). Las respuestas de una partida
// importada van dentro de la partida (`ideas`, y así llegan a la cuenta); las de las demás quedan en este equipo.
let RELATO = null, RELATO_GAMES = [];
const RELATO_GO = 'go depth 17 movetime 1200';
const relatoOk = (r) => !!(r.analysis?.evals && !r.famous && !r.spectator && !r.variant && !r.startFen && r.mode !== 'local' && r.myColor && r.result && r.sans?.length >= 16);
const relatoNotes = (r) => (r.mode === 'ext' ? r.ideas : state.ideas?.[r.cloudId || r.id]) || {};
// al sincronizar: por cada jugada queda la respuesta más nueva
function mergeIdeas(mine, theirs) {
  for (const [k, v] of Object.entries(theirs.ideas || {})) if (!(mine.ideas?.[k]?.at >= v.at)) (mine.ideas ||= {})[k] = v;
}
function relatoSave(rec, notes) {
  const clean = Object.fromEntries(Object.entries(notes));
  if (rec.mode !== 'ext') { (state.ideas ||= {})[rec.cloudId || rec.id] = clean; save(); return; }
  const g = EXT.games.find((x) => x.id === rec.id) || rec;
  g.ideas = rec.ideas = clean; saveExt(); extUpload([g]);
}
async function relatoCtx() {
  RELATO ||= await import('./relato.js');
  const book = await loadBook().catch(() => null);
  return { Chessground, fig, esc, toast, track, dests: P.dests, evalAt: (fen) => teachEval(fen, RELATO_GO), notes: relatoNotes, save: relatoSave,
    opening: (r) => (r.opening && book ? bookEs(book, r.opening) : r.opening),
    list: () => RELATO_GAMES.slice(0, 24),
    all: () => RELATO_GAMES.flatMap((r) => Object.entries(relatoNotes(r)).filter(([, n]) => n.cause).map(([ply, n]) => ({ ...n, ply, game: r.id, date: r.date }))),
    open: (id) => { const r = RELATO_GAMES.find((x) => x.id === id); if (r) openRelato(r); }, back: renderRelato };
}
async function renderRelato() {
  const body = $('#relatoBody');
  $('#relatoBack').classList.remove('hidden');
  if (!body.innerHTML.trim()) body.innerHTML = '<h2>El relato de tus partidas</h2><p class="muted">Buscando tus partidas analizadas…</p>';
  try {
    RELATO_GAMES = (await myGamesForMistakes()).filter(relatoOk);
    const X = await relatoCtx();
    RELATO.renderRelatos(body, X);
  } catch (e) { console.error(e); body.innerHTML = '<h2>El relato de tus partidas</h2><div class="empty">No pudimos cargar tus partidas. Revisa tu conexión y vuelve a entrar.</div>'; }
}
async function openRelato(rec) {
  const X = await relatoCtx();
  if (!RELATO_GAMES.length) RELATO_GAMES = (await myGamesForMistakes()).filter(relatoOk);
  show('home'); goTab('relato', true);
  $('#relatoBack').classList.add('hidden');
  if (!state.relatoSeen) { state.relatoSeen = 1; save(); }
  RELATO.openRelato($('#relatoBody'), X, rec, rec.analysis);
}
TAB_HOOKS.relato = renderRelato;
$('#relatoBtn').onclick = () => { if (!A?.rec) return; const rec = A.rec; if (!rec.analysis) rec.analysis = A.data; stopLive(); openRelato(rec); };
document.addEventListener('keydown', (e) => {
  if (!RELATO || !$('#home').classList.contains('active') || !$('#tab-relato').classList.contains('active') || e.target.closest('input, select, textarea')) return;
  if (e.key === 'ArrowLeft') RELATO.relatoKey(-1); else if (e.key === 'ArrowRight') RELATO.relatoKey(1);
});

// ---------------------------------------------------------------- adivina la jugada
let GU = null;
$('#guessBtn').onclick = () => {
  const rec = A.rec;
  GU = { rec, side: rec.result === '0-1' ? 'b' : 'w', from: 16, ply: 0, ok: 0, total: 0, busy: false };
  if (anaEngine) { A.token = null; }
  show('guess');
  $('#guessTitle').textContent = `${shortName(rec.names.w)} – ${shortName(rec.names.b)}`;
  const side = $('#guessSide');
  side.innerHTML = `<button data-v="w">${cdot('w')} ${esc(shortName(rec.names.w))}</button><button data-v="b">${cdot('b')} ${esc(shortName(rec.names.b))}</button>`;
  bindSeg(side, GU.side, (v) => { GU.side = v; });
  bindSeg($('#guessFrom'), String(GU.from), (v) => { GU.from = +v; });
  $('#guessSetup').classList.remove('hidden');
  $('#guessScore').textContent = '0/0';
  $('#guessInfo').innerHTML = '';
  if (!guessCg) guessCg = Chessground($('#guessBoard'), { animation: { duration: 200 }, movable: { free: false, showDests: true, events: { after: onGuessMove } }, drawable: { enabled: false, visible: true } });
  guessCg.set({ fen: 'start', orientation: 'white', movable: { color: undefined, dests: new Map() }, lastMove: undefined });
  guessCg.setAutoShapes([]);
};
$('#guessStart').onclick = () => {
  $('#guessSetup').classList.add('hidden');
  const sans = GU.rec.sans;
  GU.ply = Math.min(GU.from, Math.max(0, sans.length - 2));
  if ((GU.ply % 2 === 0 ? 'w' : 'b') !== GU.side) GU.ply++;  // que parta en tu turno
  GU.ok = 0; GU.total = 0;
  guessCg.set({ orientation: GU.side === 'w' ? 'white' : 'black' });
  resizeBoards();
  guessPosition(`Tu turno: juega lo que jugó ${esc(shortName(GU.rec.names[GU.side]))}.`);
};
function guessChess(n) { const c = new Chess(); for (let i = 0; i < n; i++) c.move(GU.rec.sans[i]); return c; }
function guessPosition(msg, shapes = []) {
  const c = guessChess(GU.ply);
  const h = c.history({ verbose: true });
  const last = GU.ply ? (() => { const p = guessChess(GU.ply - 1); const m = p.move(GU.rec.sans[GU.ply - 1]); return [m.from, m.to]; })() : undefined;
  const end = GU.ply >= GU.rec.sans.length;
  guessCg.set({ fen: c.fen(), turnColor: colorName(c.turn()), lastMove: last, check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: end ? undefined : colorName(GU.side), dests: !end && c.turn() === GU.side ? dests(c) : new Map() } });
  guessCg.setAutoShapes(shapes);
  $('#guessScore').textContent = `${GU.ok}/${GU.total}`;
  if (end) {
    const pct = GU.total ? Math.round(GU.ok / GU.total * 100) : 0;
    msg += `<br><b>Fin de la partida (${esc(GU.rec.result || '')}).</b> Coincidiste en ${GU.ok} de ${GU.total} jugadas: ${pct}%.`;
  }
  $('#guessInfo').innerHTML = msg;
}
function onGuessMove(from, to) {
  if (!GU || GU.busy) return;
  const c = guessChess(GU.ply);
  let mine;
  try { mine = c.move({ from, to, promotion: 'q' }); } catch { guessPosition('Jugada ilegal'); return; }
  const master = GU.rec.sans[GU.ply];
  const mm = guessChess(GU.ply).move(master);
  GU.total++;
  const num = Math.ceil((GU.ply + 1) / 2) + (GU.ply % 2 === 0 ? '.' : '...');
  let msg, shapes = [];
  if (mine.san === master) { GU.ok++; msg = `<span class="guess-ok">✓ ${num} ${fig(master)}</span> — igual que ${esc(shortName(GU.rec.names[GU.side]))}.`; beep(760, 0.08, 'sine'); }
  else {
    msg = `<span class="guess-no">${num} ${fig(mine.san)}</span> — ${esc(shortName(GU.rec.names[GU.side]))} jugó <b>${fig(master)}</b>.`;
    shapes = [{ orig: mine.from, dest: mine.to, brush: 'red' }, { orig: mm.from, dest: mm.to, brush: 'green' }];
    beep(300, 0.08, 'triangle');
  }
  GU.ply++;
  guessAdvance(msg, shapes);
}
function guessAdvance(msg, shapes) {
  GU.busy = true;
  guessPosition(msg, shapes);
  if (GU.ply >= GU.rec.sans.length) { GU.busy = false; return; }
  setTimeout(() => {
    if (!GU) return;
    // jugada del rival
    GU.ply++;
    guessPosition(msg + (GU.ply < GU.rec.sans.length ? '<br><span class="muted">Tu turno.</span>' : ''), shapes);
    GU.busy = false;
  }, 900);
}
$('#guessReveal').onclick = () => {
  if (!GU || GU.busy || GU.ply >= GU.rec.sans.length) return;
  const master = GU.rec.sans[GU.ply];
  const mm = guessChess(GU.ply).move(master);
  const num = Math.ceil((GU.ply + 1) / 2) + (GU.ply % 2 === 0 ? '.' : '...');
  GU.total++; GU.ply++;
  guessAdvance(`<span class="guess-no">${num} ${fig(master)}</span> — la jugada de ${esc(shortName(GU.rec.names[GU.side]))}.`, [{ orig: mm.from, dest: mm.to, brush: 'green' }]);
};
$('#guessAnalyze').onclick = () => { const rec = GU.rec; GU = null; openAnalysis(rec, 'famous'); };
$('#guessBack').onclick = () => { const rec = GU && GU.rec; GU = null; if (rec) openAnalysis(rec, 'famous'); else { show('home'); goTab('masters'); } };

// ================================================================ enganche: bienvenida, misiones, invitaciones
const START_LEVELS = {
  new: { r: 600, bot: 1, t: 'Recién empiezo', s: 'Sé cómo se mueven las piezas, o casi' },
  basic: { r: 1000, bot: 2, t: 'Sé jugar', s: 'Juego con amigos o en apps de vez en cuando' },
  club: { r: 1400, bot: 4, t: 'Juego en club o torneos', s: 'Conozco aperturas y tácticas' },
};
const track = (name, props = {}) => { if (loggedIn()) rpc('track', { p_name: name, p_props: props }).catch(() => {}); };
const hasPlayed = () => state.games.length > 0 || (state.pz.g || 0) > 0 || (loggedIn() && cloud.profile && (cloud.profile.on_games + cloud.profile.bot_games + cloud.profile.pz_g) > 0);

// ---------------------------------------------------------------- bienvenida
// Primera visita: elegir nivel (fija el rating inicial en vez de 1200 para todos) y empezar con una
// partida que se pueda ganar.
async function applyStartLevel(key) {
  const L = START_LEVELS[key]; if (!L) return;
  state.startLevel = key;
  if (!state.games.length) {
    state.ratings.bot.r = L.r;
    for (const c of CATS) { const x = botCat(c.id); if (!x.games) x.r = L.r; }
  }
  if (!state.pz.g) state.pz.r = L.r;
  state.lastSetup.level = L.bot;
  save();
  if (loggedIn()) { try { cloud.profile = await rpc('set_start_level', { p_level: key }); } catch {} }
  renderChips();
}
function maybeOnboard() {
  if (state.onboarded || hasPlayed() || localStorage.getItem('jaque.pendingInv')) { if (!state.onboarded && hasPlayed()) { state.onboarded = 1; save(); } return; }
  openSheet(`<div class="onb"><div class="onbhi">♟️</div><h2>¡Bienvenido a AndesChess!</h2>
    <p>Juega, aprende de tus propios errores y desafía a tus amigos. Gratis y sin anuncios.</p>
    <button class="onbopt hot" data-qd="1"><b>Ya juego en Chess.com o Lichess</b><span>Descubre qué errores repites en tus partidas</span></button>
    <p class="muted">O, para empezar a tu medida: ¿cómo juegas?</p>
    ${Object.entries(START_LEVELS).map(([k, L]) => `<button class="onbopt" data-lv="${k}"><b>${L.t}</b><span>${L.s}</span></button>`).join('')}
    <button class="linkbtn" data-close>Saltar</button></div>`, (box) => {
    box.querySelector('[data-close]').addEventListener('click', () => { state.onboarded = 1; save(); });
    box.onclick = async (e) => {
      if (e.target.closest('[data-qd]')) { state.onboarded = 1; save(); closeSheet(); track('onboarding_start', { what: 'diag' }); goTab('play'); setTimeout(() => { $('#diagHero')?.scrollIntoView({ block: 'start' }); $('#dhUser')?.focus(); }, 150); return; }
      const b = e.target.closest('[data-lv]'); if (!b) return;
      const key = b.dataset.lv, L = START_LEVELS[key], lv = LEVELS.find((x) => x.id === L.bot);
      await applyStartLevel(key);
      state.onboarded = 1; save();
      box.innerHTML = `<div class="onb"><div class="onbhi">🏁</div><h2>Tu primera partida</h2>
        <p class="muted">Contra <b>${esc(lv.name)}</b>, un bot de tu nivel. Juegas con blancas y tienes 10 minutos. ¡Tú puedes!</p>
        <button class="btn big primary" id="onbPlay">Jugar ahora</button>
        <button class="btn big" id="onbPz">Primero un problema</button>
        <button class="linkbtn" data-close>Explorar por mi cuenta</button></div>`;
      box.querySelector('#onbPlay').onclick = () => { closeSheet(); track('onboarding_start', { what: 'game' }); startBotGame('w', L.bot, '10+0'); };
      box.querySelector('#onbPz').onclick = () => { closeSheet(); track('onboarding_start', { what: 'puzzle' }); goTab('puzzles'); pzSession('daily'); };
    };
  });
}
// primera victoria: celebrar y mostrar el siguiente paso
function celebrateFirstWin() {
  track('first_win');
  openSheet(`<div class="onb"><div class="onbhi party">🎉</div><h2>¡Primera victoria!</h2>
    <p class="muted">Así se empieza. ¿Qué sigue?</p>
    <button class="btn big primary" id="fwPz">Resolver el problema del día</button>
    <button class="btn big" id="fwInv">Desafiar a un amigo</button>
    <button class="linkbtn" data-close>Seguir jugando</button></div>`, (box) => {
    box.querySelector('#fwPz').onclick = () => { closeSheet(); goTab('puzzles'); pzSession('daily'); };
    box.querySelector('#fwInv').onclick = () => { closeSheet(); openInvite(); };
  });
}

// ---------------------------------------------------------------- misiones del día
// 1) problema del día, 2) terminar una partida, 3) corregir un error propio. Con cuenta las cuenta el
// servidor (sirven en cualquier dispositivo); sin cuenta, este teléfono.
let MY_DAY = null;
function localDay() {
  if (!state.day || state.day.d !== todayKey()) { state.day = { d: todayKey() }; save(); }
  return state.day;
}
window.addEventListener('jaque:game', () => { localDay().game = 1; save(); missionsChanged(); setTimeout(refreshMyDay, 2500); });
window.addEventListener('jaque:mistake', (e) => { if (e.detail?.ok) { localDay().mistake = 1; save(); track('mistake_fixed'); missionsChanged(); } });
window.addEventListener('jaque:puzzle', (e) => {
  const d = PZ_DAILY && PZ_DAILY.day === todayKey() ? PZ_DAILY.p : null;
  if (d && e.detail?.id === d.id) { localDay().daily = 1; save(); }
  missionsChanged();
});
function missionState() {
  const L = localDay(), S = MY_DAY || {};
  const d = PZ_DAILY && PZ_DAILY.day === todayKey() ? PZ_DAILY.p : null;
  return {
    daily: !!(S.daily || L.daily || (d && state.pz.ids[d.id])),
    game: !!(S.game || L.game),
    mistake: !!(S.mistake || L.mistake),
  };
}
let MISS_ALL_SENT = '';
function missionsChanged() {
  const m = missionState(), n = [m.daily, m.game, m.mistake].filter(Boolean).length;
  if (n === 3 && MISS_ALL_SENT !== todayKey()) { MISS_ALL_SENT = todayKey(); track('missions_all'); toast('¡Misiones de hoy completas! 🔥'); }
  const el = $('#playToday'); if (el && $('#tab-play').classList.contains('active')) drawMissions(el);
}
async function refreshMyDay() {
  if (!loggedIn()) return;
  try { MY_DAY = await rpc('my_day'); } catch { return; }
  const el = $('#playToday'); if (el) drawMissions(el);
}
function drawMissions(el) {
  if (!PZ_DAILY) getDaily().then(() => drawMissions(el)).catch(() => {});
  const m = missionState(), done = [m.daily, m.game, m.mistake].filter(Boolean).length, now = Date.now();
  const mist = mistakesFrom(state.games.filter((g) => g.analysis && !g.variant)).filter((x) => { const st = state.mist?.[x.key]; return !st || !st.ok || (st.due && st.due <= now); }).length;
  const row = (ok, ic, t, s, act) => `<button class="trow mini mission${ok ? ' ok' : ''}" ${act}>${ok ? '<span class="mchk">✓</span>' : ico(ic)}<span class="tbody"><span class="tt2">${t}</span></span><span class="ts ${ok ? '' : 'hot'}">${ok ? 'Listo' : s}</span></button>`;
  let repDue = 0;
  for (const c of ['w', 'b']) { const r = state.rep[c]; if (!r) continue; const cid = 'rep-' + c; repDue += r.lines.filter((_, i) => { const s = lineState(cid, i); return s && s.due <= now; }).length; }
  const rh = MY_DAY && MY_DAY.reminder_hour != null ? MY_DAY.reminder_hour : null;
  el.classList.remove('hidden');
  el.innerHTML = `<div class="hub-h">Misiones de hoy <span class="mcount">${done}/3</span>${done === 3 ? ' · ¡día completo! 🔥' : ''}</div>
    ${row(m.daily, 'puzzle', 'Resuelve el problema del día', 'Resolver', 'data-mis="daily"')}
    ${row(m.game, 'play', 'Juega una partida', 'Jugar', 'data-mis="game"')}
    ${row(m.mistake, 'crosshair', 'Corrige un error tuyo', mist ? `${mist} por repasar` : 'Analiza una partida', 'data-mis="mistake"')}
    ${repDue ? `<button class="trow mini" data-open="repertoire">${ico('target')}<span class="tbody"><span class="tt2">Mi repertorio</span></span><span class="ts hot">${repDue} por repasar</span></button>` : ''}
    ${loggedIn() ? `<button class="mremind" id="mRemind">🔔 ${rh != null ? `Recordatorio diario a las ${String(rh).padStart(2, '0')}:00` : 'Recordarme cada día para no cortar la racha'}</button>` : ''}`;
  el.onclick = (e) => {
    const b = e.target.closest('[data-mis]');
    if (b) {
      const k = b.dataset.mis;
      if (k === 'daily') { goTab('puzzles'); pzSession('daily'); }
      if (k === 'game') { const s = state.lastSetup; startBotGame(s.color || 'w', s.level, s.tc); }
      if (k === 'mistake') { if (mist) goTab('mistakes'); else { goTab('history'); toast('Abre una partida y analízala: tus errores quedarán listos para repasar', 4000); } }
      return;
    }
    if (e.target.closest('#mRemind')) openReminder();
  };
}
function openReminder() {
  const cur = MY_DAY?.reminder_hour;
  const hours = [8, 10, 12, 14, 17, 19, 20, 21, 22];
  openSheet(`<div class="sheethead"><b>Recordatorio diario</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Si ese día todavía no juegas ni resuelves un problema, te avisamos para no cortar tu racha. Hora de Chile.</p>
    <div class="hourgrid">${hours.map((h) => `<button class="btn${cur === h ? ' primary' : ''}" data-h="${h}">${String(h).padStart(2, '0')}:00</button>`).join('')}</div>
    <button class="btn ghost" data-h="off" style="margin-top:10px;width:100%">Sin recordatorio</button>
    <div class="small lgerr" id="remErr" role="alert"></div>`, (box) => {
    box.onclick = async (e) => {
      const b = e.target.closest('[data-h]'); if (!b) return;
      const h = b.dataset.h === 'off' ? null : +b.dataset.h;
      try {
        if (h != null) {
          const ps = await pushState();
          if (ps === 'unsupported') throw new Error('Este navegador no recibe avisos. En iPhone, agrega AndesChess a la pantalla de inicio (Compartir → Agregar a inicio) y ábrela desde ahí.');
          if (ps === 'denied') throw new Error('Bloqueaste los avisos de AndesChess: actívalos en los ajustes del navegador.');
          if (ps !== 'on') await enablePush();
        }
        await rpc('set_reminder', { p_hour: h });
        MY_DAY = { ...(MY_DAY || {}), reminder_hour: h };
        closeSheet(); toast(h == null ? 'Recordatorio desactivado' : `Te recordaremos a las ${String(h).padStart(2, '0')}:00`);
        const el = $('#playToday'); if (el) drawMissions(el);
      } catch (err) { box.querySelector('#remErr').textContent = errMsg(err); }
    };
  });
}

// ---------------------------------------------------------------- invitaciones con desafío
function openInvite() {
  if (!loggedIn()) { openLogin(); return; }
  openSheet(`<div class="sheethead"><b>Invitar a un amigo</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Le mandas un enlace: al abrirlo crea su cuenta, quedan como amigos y la partida empieza sola.</p>
    <button class="onbopt" data-tc="corr-1"><b>Sin apuro (recomendado)</b><span>Por correspondencia: 1 día por jugada, juegan cuando pueden</span></button>
    <button class="onbopt" data-tc="10+0"><b>Ahora mismo</b><span>10 minutos cada uno: solo si los dos están conectados</span></button>
    <div class="small lgerr" id="invErr" role="alert"></div>`, (box) => {
    box.onclick = async (e) => {
      const b = e.target.closest('[data-tc]'); if (!b) return;
      try {
        const code = await rpc('create_invite', { p_tc: b.dataset.tc });
        const url = `https://andeschess.cl/?inv=${code}`, me = cloud.profile?.username;
        const text = `${me ? '@' + me : 'Te'} te desafía a una partida de ajedrez en AndesChess ♟️`;
        closeSheet(); track('invite_shared', { tc: b.dataset.tc });
        try { if (navigator.share) { await navigator.share({ title: 'AndesChess', text, url }); return; } } catch (err) { if (err && err.name === 'AbortError') return; }
        try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Link copiado: pégalo en WhatsApp'); } catch { toast(url); }
      } catch (err) { box.querySelector('#invErr').textContent = errMsg(err); }
    };
  });
}
// quien abre ?inv=CÓDIGO: ve quién lo invita; al entrar con su cuenta se acepta sola
async function showInvite(code) {
  let info = null;
  try { info = await rpc('invite_info', { p_code: code }); } catch {}
  if (!info) { localStorage.removeItem('jaque.pendingInv'); toast('Esa invitación no existe'); return; }
  if (loggedIn()) { acceptInvite(code); return; }
  const tc = info.tc.startsWith('corr-') ? 'por correspondencia (sin apuro)' : `de ${info.tc}`;
  openSheet(`<div class="onb"><div class="onbhi">♟️</div><h2>@${esc(info.inviter)} te desafía</h2>
    <p class="muted">A una partida de ajedrez ${tc} en AndesChess. Crea tu cuenta gratis: quedan como amigos y la partida empieza al tiro.</p>
    <button class="btn big primary loginBtn">Crear cuenta y jugar</button>
    <button class="linkbtn" data-close>Ahora no</button></div>`);
}
async function acceptInvite(code) {
  try {
    const r = await rpc('accept_invite', { p_code: code });
    localStorage.removeItem('jaque.pendingInv');
    state.onboarded = 1; save();
    refreshInbox();
    if (r.game) { notify('start', { id: r.game }); toast(`¡Ahora eres amigo de @${r.inviter}!`); openOnlineGame(r.game); }
    else toast(`Ya eres amigo de @${r.inviter}. Esa partida ya había empezado: desafíalo desde Amigos.`, 4500);
  } catch (e) { localStorage.removeItem('jaque.pendingInv'); toast(errMsg(e)); }
}

// ---------------------------------------------------------------- métricas (solo administradores)
// visitas anónimas: un identificador al azar por navegador (no es la cuenta ni la IP), una vez al día
function logVisit() {
  if (!cloud.enabled || navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return;
  try {
    const day = todayKey();
    if (localStorage.getItem('jaque.vday') === day) return;
    let vid = localStorage.getItem('jaque.vid'); const first = !vid;
    if (!vid) { vid = crypto.randomUUID(); localStorage.setItem('jaque.vid', vid); }
    let ref = null;
    try { const h = document.referrer ? new URL(document.referrer).hostname : ''; if (h && h !== location.hostname) ref = h; } catch {}
    const ps = new URLSearchParams(location.search);
    if (!ref && ps.get('ref')) ref = ps.get('ref').slice(0, 40);
    rpc('log_visit', { p_vid: vid, p_first: first, p_ref: ref, p_mobile: matchMedia('(pointer:coarse)').matches, p_pwa: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true })
      .then(() => localStorage.setItem('jaque.vday', day)).catch(() => {});
  } catch {}
}
async function openFunnel() {
  let f, v = null;
  try { [f, v] = await Promise.all([rpc('admin_funnel', { p_days: 30 }), rpc('admin_visits', { p_days: 30 }).catch(() => null)]); } catch (e) { toast(errMsg(e)); return; }
  const rt = (x) => (x && x.base ? `${Math.round((x.back / x.base) * 100)}% <span class="muted">(${x.back} de ${x.base})</span>` : '<span class="muted">aún sin datos</span>');
  const vis = v ? `<div class="list-title">Visitas · últimos 30 días</div>
    <table class="funnel"><tr><td>Visitantes distintos</td><td><b>${v.visitors}</b></td><td class="muted">hoy ${v.today}</td></tr>
      <tr><td>Primera visita</td><td><b>${v.new_visitors}</b></td><td></td></tr>
      <tr><td>Desde el teléfono</td><td><b>${v.mobile_pct ?? '–'}%</b></td><td class="muted">app instalada ${v.pwa_pct ?? '–'}%</td></tr>
      <tr><td>Volvieron en 7 días (visitantes)</td><td colspan="2">${rt(v.v_ret7)}</td></tr>
      <tr><td>Volvieron entre el día 8 y 30</td><td colspan="2">${rt(v.v_ret30)}</td></tr>
      <tr><td>Cuentas activas 7 / 30 días</td><td colspan="2"><b>${v.active7}</b> / <b>${v.active30}</b></td></tr>
      <tr><td>Cuentas que volvieron en 7 días</td><td colspan="2">${rt(v.u_ret7)}</td></tr>
      <tr><td>Cuentas que volvieron entre el día 8 y 30</td><td colspan="2">${rt(v.u_ret30)}</td></tr></table>
    ${v.refs.length ? `<div class="small muted">Llegaron desde: ${v.refs.map((r) => `${esc(r.ref)} (${r.n})`).join(' · ')}</div>` : ''}
    <table class="funnel"><tr><th>Día</th><th>Visitantes</th><th>Nuevos</th><th>Con cuenta</th></tr>
      ${v.by_day.map((d) => `<tr><td>${new Date(d.day + 'T12:00').toLocaleDateString('es-CL', { day: 'numeric', month: 'short' })}</td><td>${d.n}</td><td>${d.nw}</td><td>${d.lg}</td></tr>`).join('')}</table>` : '';
  const pct = (n) => (f.users ? Math.round((n / f.users) * 100) + '%' : '–');
  const r = (t, n, p = true) => `<tr><td>${t}</td><td><b>${n}</b></td><td class="muted">${p ? pct(n) : ''}</td></tr>`;
  openSheet(`<div class="sheethead"><b>Embudo · últimos 30 días</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <table class="funnel">${r('Cuentas nuevas', f.users, false)}${r('Eligieron nivel', f.level)}${r('Terminaron una partida el día 1', f.game_day0)}
      ${r('Resolvieron un problema el día 1', f.puzzle_day0)}${r('Volvieron al día siguiente', f.back_day1)}${r('Volvieron en su primera semana', f.back_week1)}
      ${r('Llegaron por invitación', f.via_invite)}${r('Invitaciones creadas', f.invites_created, false)}${r('Invitaciones aceptadas', f.invites_accepted, false)}
      ${r('Con recordatorio activo', f.reminders_on, false)}</table>
    <div class="list-title">Por día de registro</div>
    <table class="funnel"><tr><th>Día</th><th>Nuevas</th><th>Jugaron</th><th>Volvieron</th><th>Semana</th></tr>
      ${f.by_day.map((d) => `<tr><td>${new Date(d.d0 + 'T12:00').toLocaleDateString('es-CL', { day: 'numeric', month: 'short' })}</td><td>${d.n}</td><td>${d.game0}</td><td>${d.d1}</td><td>${d.d7}</td></tr>`).join('')}</table>
    ${vis}
    <p class="small muted">"Volvieron" cuenta a quienes abrieron la app con su cuenta. Los días activos se registran desde el 11 de diciembre de 2026; las visitas, desde el 11 de diciembre de 2026 (no se cuentan navegadores con «No rastrear»).</p>`);
}

// ================================================================ diagnóstico rápido (portada)
// Sin cuenta: el visitante escribe su usuario de Chess.com o Lichess, importamos sus últimas partidas,
// las analizamos con Stockfish (rápido, dos motores en paralelo) y le mostramos qué errores repite.
// Las partidas y el análisis quedan como importadas: alimentan Mis errores y el plan semanal.
const QUICK_GO = 'go depth 10 movetime 350';
const QD_PERIODS = [[1, 'Último mes'], [3, '3 meses'], [6, '6 meses'], [12, '1 año']];
const QD_SIZES = [[8, '8', '≈1 min'], [15, '15', '≈2 min'], [30, '30', '≈4 min'], [0, 'Todas', 'según cuántas tengas']];   // 0 = todas las del período
const qdPeriodTxt = (m) => (m === 1 ? 'el último mes' : m === 12 ? 'el último año' : `los últimos ${m} meses`);
state.lastSetup.qdMonths ||= 3; state.lastSetup.qdN ??= 8;
// selectores de período y cantidad (portada y «Analizar más»)
function qdPickers(root) {
  root.querySelector('.qdopts').innerHTML = `<label class="lbl">Período a revisar</label><div class="seg" data-qd="m">${QD_PERIODS.map(([v, t]) => `<button data-v="${v}">${t}</button>`).join('')}</div>
    <label class="lbl">Partidas a analizar <span class="muted" data-qd="t"></span></label><div class="seg" data-qd="n">${QD_SIZES.map(([v, t]) => `<button data-v="${v}">${t}</button>`).join('')}</div>
    <div class="muted small" data-qd="hint"></div>`;
  const hint = () => {
    const S = QD_SIZES.find((x) => x[0] === state.lastSetup.qdN);
    root.querySelector('[data-qd="t"]').textContent = S ? `(${S[2]})` : '';
    root.querySelector('[data-qd="hint"]').textContent = state.lastSetup.qdN
      ? `Analizaremos tus ${state.lastSetup.qdN} partidas más recientes de ${qdPeriodTxt(state.lastSetup.qdMonths)} (de 16 jugadas o más; las de bala, solo si no alcanzan las demás).`
      : `Analizaremos todas tus partidas de ${qdPeriodTxt(state.lastSetup.qdMonths)} con 16 jugadas o más, incluidas las de bala. Cada una toma unos segundos: puedes ver el resultado con lo analizado en cualquier momento.`;
  };
  bindSeg(root.querySelector('[data-qd="m"]'), String(state.lastSetup.qdMonths), (v) => { state.lastSetup.qdMonths = +v; save(); hint(); });
  bindSeg(root.querySelector('[data-qd="n"]'), String(state.lastSetup.qdN), (v) => { state.lastSetup.qdN = +v; save(); hint(); });
  hint();
}
let QD = null;   // corrida en curso
state.lastSetup.qdSite ||= 'cc';
function drawDiagHero() {
  const el = $('#diagHero'); if (!el) return;
  const q = state.qdiag;
  if (q && q.top && q.top.length) {
    const P = MIST_PATTERNS[q.top[0]];
    el.className = 'diaghero mini';
    el.innerHTML = `<button class="trow" id="dhOpen"><span class="tbody"><span class="tt">Tu diagnóstico</span><span class="tsub">Tu error más repetido: ${esc(P ? P.t.toLowerCase() : '')}</span></span><span class="ts">${esc(q.user)}</span></button>`;
    $('#dhOpen').insertAdjacentHTML('afterbegin', ico('target'));
    $('#dhOpen').onclick = () => { goTab('diag'); drawDiagResults(); };
    return;
  }
  el.className = 'diaghero';
  el.innerHTML = `<div class="dh-k">Gratis · sin crear cuenta</div>
    <h2 class="dh-t">¿Qué errores repites en tus partidas?</h2>
    <p class="dh-s">Escribe tu usuario de Chess.com o Lichess. Analizamos tus últimas partidas con Stockfish y te decimos qué entrenar.</p>
    <div class="seg" id="dhSite"><button data-v="cc">Chess.com</button><button data-v="li">Lichess</button></div>
    <div class="qdopts"></div>
    <form class="dh-row" id="dhForm"><input id="dhUser" maxlength="30" placeholder="Tu usuario" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Tu usuario"><button class="btn primary" id="dhGo">Analizar</button></form>
    <div class="small lgerr" id="dhErr" role="alert"></div>`;
  let site = state.lastSetup.qdSite;
  const u = site === 'li' ? EXT.li : EXT.cc;
  if (u) $('#dhUser').value = u;
  bindSeg($('#dhSite'), site, (v) => { site = v; state.lastSetup.qdSite = v; save(); });
  qdPickers(el);
  $('#dhForm').onsubmit = (e) => {
    e.preventDefault();
    const user = $('#dhUser').value.trim();
    if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) { $('#dhErr').textContent = user ? 'El usuario solo puede tener letras, números, guion y guion bajo.' : 'Escribe tu usuario.'; return; }
    $('#dhUser').blur();
    startQuickDiag(site, user);
  };
}
TAB_HOOKS.diag = () => { if (!QD && !$('#diagBody').innerHTML.trim()) drawDiagResults(); };
// elige las partidas a analizar: recientes, de al menos 16 jugadas, y si alcanza, sin bala
function pickDiagGames(games, n) {
  const ok = games.filter((g) => g.sans.length >= 16 && !g.variant).sort((a, b) => b.date - a.date);
  const bullet = (g) => { const b = parseFloat(String(g.tc).split('+')[0]); return !String(g.tc).startsWith('corr') && b > 0 && b < 3; };
  const slow = ok.filter((g) => !bullet(g));
  if (!n) return ok;
  return (slow.length >= n ? slow : ok).slice(0, n);
}
async function startQuickDiag(site, user, months = state.lastSetup.qdMonths, n = state.lastSetup.qdN) {
  if (QD) return;
  await EXT_READY;
  if (loggedIn()) await syncExt(true).catch(() => {});   // trae de la nube el análisis ya hecho en otro dispositivo
  track('diag_start', { site });
  const R = QD = { site, user, cancel: false, found: 0, done: 0, errors: 0 };
  goTab('diag');
  const siteName = site === 'li' ? 'Lichess' : 'Chess.com';
  $('#diagBody').innerHTML = `<h2 style="margin:0 0 2px">Analizando a ${esc(user)}</h2>
    <div class="muted small" id="qdSub">${siteName} · ${n ? `hasta ${n} partidas` : 'todas las partidas'} de ${qdPeriodTxt(months)}${n ? ` · ${(QD_SIZES.find((x) => x[0] === n) || [0, 0, '≈1 min'])[2]}` : ''}</div>
    <div class="boardbox small qdboard"><div id="qdBoard" class="board"></div></div>
    <div class="qdbar"><i id="qdFill"></i></div>
    <ul class="qdsteps" id="qdSteps"><li class="on" id="qdS1">Buscando tus partidas…</li><li id="qdS2">Analizando con Stockfish</li><li id="qdS3">Buscando tus errores repetidos</li></ul>
    <div class="row gap"><button class="btn small hidden" id="qdStop">Ver resultado con lo analizado</button><button class="btn ghost small" id="qdCancel">Cancelar</button></div>`;
  const qcg = Chessground($('#qdBoard'), { viewOnly: true, coordinates: false, animation: { duration: 120 } });
  $('#qdCancel').onclick = () => { R.cancel = true; QD = null; goTab('play'); };
  const fail = (msg) => {
    QD = null;
    $('#diagBody').innerHTML = `<h2>No pudimos analizar</h2><div class="empty">${esc(msg)}</div><button class="btn primary big" id="qdBack">Volver</button>`;
    $('#qdBack').onclick = () => goTab('play');
    track('diag_fail', { site });
  };
  // 1) descargar
  let found = [];
  try {
    const log = (t) => { if (!R.cancel) $('#qdS1').textContent = t; };
    found = site === 'li' ? await importLichess(user, months, log, n ? Math.max(60, n * 6) : 1000) : await importChesscom(user, months, log);
  } catch (e) { if (!R.cancel) fail(e.message || `No pude conectar con ${siteName}.`); return; }
  if (R.cancel) return;
  const pick = pickDiagGames(found, n);
  if (pick.length < 3) {
    fail(`En ${qdPeriodTxt(months)} encontramos ${found.length ? `solo ${found.length} ${found.length === 1 ? 'partida' : 'partidas'}` : 'ninguna partida'} de ${user} en ${siteName}, y necesitamos al menos 3 de 16 jugadas o más.${months < 12 ? ' Prueba con un período más largo.' : ''}`);
    if (months < 12) { const b = document.createElement('button'); b.className = 'btn big'; b.style.marginTop = '10px'; b.textContent = 'Revisar el último año'; b.onclick = () => { state.lastSetup.qdMonths = 12; save(); startQuickDiag(site, user, 12, n); }; $('#diagBody').append(b); }
    return;
  }
  // guardar como importadas (sin duplicar) y usar las guardadas si ya estaban analizadas
  const have = new Map(EXT.games.map((g) => [g.id, g]));
  const patched = extPatchClocks(found, have);
  if (patched.length) { saveExt(); extUpload(patched); }
  const games = [];
  for (const g of pick) {
    if (have.has(g.id)) { games.push(have.get(g.id)); continue; }
    const c = new Chess(); g.sans.forEach((x) => c.move(x));
    c.header('Event', g.src, 'Site', g.url, 'Date', new Date(g.date).toISOString().slice(0, 10).replace(/-/g, '.'),
      'White', g.myColor === 'w' ? user : g.opp.name, 'Black', g.myColor === 'b' ? user : g.opp.name, 'Result', g.result);
    g.pgn = c.pgn();
    const op = await classify(g.sans).catch(() => null);
    if (op) { g.opening = op.name; g.eco = op.eco; }
    EXT.games.push(g); games.push(g);
  }
  if (site === 'li') EXT.li = user; else EXT.cc = user;
  EXT.at ||= Date.now();
  saveExt();
  $('#qdS1').textContent = `${found.length} partidas encontradas en ${qdPeriodTxt(months)}`; $('#qdS1').className = 'ok';
  $('#qdS2').className = 'on';
  // 2) analizar en paralelo
  const todo = games.filter((g) => !g.analysis);
  const total = games.length, prog = new Map();
  const engN = navigator.hardwareConcurrency > 2 ? 2 : 1;
  if (todo.length > 8) $('#qdSub').textContent = `${siteName} · ${total} partidas de ${qdPeriodTxt(months)} · ≈${Math.max(1, Math.round((todo.length * 9) / engN / 60))} min`;
  if (todo.length > 3) { $('#qdStop').classList.remove('hidden'); $('#qdStop').onclick = () => { R.stop = true; $('#qdStop').disabled = true; $('#qdStop').textContent = 'Terminando la partida en curso…'; }; }
  const paint = () => {
    const p = [...prog.values()].reduce((a, b) => a + b, 0) + (total - todo.length);
    $('#qdFill').style.width = Math.round((p / total) * 100) + '%';
    $('#qdS2').textContent = `Analizando con Stockfish: partida ${Math.min(total, R.done + (total - todo.length) + 1)} de ${total}${R.errors ? ` · ${R.errors} errores hasta ahora` : ''}`;
  };
  paint();
  const engines = [getAnaEngine(), ...(engN > 1 ? [new Engine()] : [])];
  let next = 0;
  const worker = async (eng, show) => {
    while (!R.cancel && !R.stop && next < todo.length) {
      const g = todo[next++];
      const c = new Chess(), fens = [c.fen()]; g.sans.forEach((s) => { c.move(s); fens.push(c.fen()); });
      if (show) qcg.set({ fen: fens[0], orientation: g.myColor === 'b' ? 'black' : 'white' });
      try {
        await analyzeRec(g, (p) => {
          if (R.cancel) return;
          prog.set(g.id, p); paint();
          if (show) { const k = Math.min(fens.length - 1, Math.floor(p * fens.length)); qcg.set({ fen: fens[k] }); }
        }, eng, true);
      } catch (e) { console.warn(e); }
      prog.delete(g.id); R.done++;
      R.errors += (g.analysis?.moves || []).filter((m, i) => (i % 2 === 0 ? 'w' : 'b') === g.myColor && (m.cls === 'blunder' || m.cls === 'mistake')).length;
      if (!R.cancel) paint();
    }
  };
  await Promise.all(engines.map((e, i) => worker(e, i === 0)));
  engines.slice(1).forEach((e) => e.worker.terminate());
  if (R.cancel) return;
  saveExt();
  extUpload(games.filter((g) => !have.has(g.id)));
  const analyzed = games.filter((g) => g.analysis);
  $('#qdS2').className = 'ok'; $('#qdS2').textContent = `${analyzed.length} partidas analizadas`;
  $('#qdS3').className = 'on';
  // 3) resultado
  const D = diagnose(analyzed);
  const accs = games.map((g) => g.acc).filter((x) => typeof x === 'number');
  const usable = found.filter((g) => g.sans.length >= 16 && !g.variant).length;
  state.qdiag = { site, user, at: Date.now(), months, n, found: found.length, usable, ids: games.map((g) => g.id), top: D.list.slice(0, 3).map((b) => b.kind), acc: accs.length ? Math.round(accs.reduce((a, b) => a + b, 0) / accs.length) : null };
  if (state.plan) { state.plan.focus = null; state.plan.checked = 0; }
  MIST_GAMES = null;
  save();
  track('diag_done', { site, games: analyzed.length, stopped: !!R.stop, errors: D.errors });
  QD = null;
  drawDiagHero();
  setTimeout(drawDiagResults, 400);
}
function qdGames() {
  const q = state.qdiag; if (!q) return [];
  const ids = new Set(q.ids);
  return EXT.games.filter((g) => ids.has(g.id) && g.analysis);
}
// un ejemplo real de cada tipo de error, para mostrarlo como problema
function qdExamples(games) {
  const items = mistakesFrom(games), byKind = {};
  for (const g of games) {
    const r = reviewOf(g); if (!r) continue;
    for (const [i, e] of Object.entries(r.kinds)) {
      if (e.side !== g.myColor || byKind[e.kind]) continue;
      const it = items.find((x) => x.game === g && x.ply === +i);
      if (it) byKind[e.kind] = { it, txt: r.byPly[+i + 1] || '' };
    }
  }
  return byKind;
}
async function drawDiagResults() {
  await EXT_READY;
  const q = state.qdiag, body = $('#diagBody');
  const book = await loadBook().catch(() => null);
  if (!q) { goTab('play'); return; }
  const games = qdGames();
  if (!games.length) { state.qdiag = null; save(); drawDiagHero(); goTab('play'); return; }
  const D = diagnose(games), ex = qdExamples(games);
  const top = D.list.slice(0, 3), max = top[0]?.n || 1;
  const site = q.site === 'li' ? 'Lichess' : 'Chess.com';
  const clean = D.errors < 3;
  const ds = games.map((g) => g.date).filter(Boolean), dd = (t) => new Date(t).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' });
  const range = !ds.length ? '' : dd(Math.min(...ds)) === dd(Math.max(...ds)) ? `del ${dd(ds[0])}` : `del ${dd(Math.min(...ds))} al ${dd(Math.max(...ds))}`;
  const months = q.months || 3, short = q.n && games.length < q.n;
  const nextM = QD_PERIODS.map((x) => x[0]).find((m) => m > months);
  body.innerHTML = `<div class="qdhead"><div class="muted small">${esc(site)} · ${esc(q.user)}</div>
    <div class="qdscope"><b>${games.length} partidas analizadas</b>${range ? `, ${range}` : ''}.${q.found != null ? ` Revisamos ${qdPeriodTxt(months)}: ${q.found} ${q.found === 1 ? 'partida' : 'partidas'}, ${q.usable ?? q.found} con 16 jugadas o más.` : ''}</div>
    ${short && nextM ? `<div class="qdwarn">Con ${games.length} partidas el diagnóstico es preliminar. <button class="btn small primary" id="qdWider">Revisar ${QD_PERIODS.find((x) => x[0] === nextM)[1].toLowerCase()}</button></div>` : ''}
    <h2 style="margin:2px 0 6px">${clean ? 'Juegas bastante limpio' : 'Tus errores más repetidos'}</h2>
    <div class="qdnums"><div><b>${D.errors}</b><span>errores en ${games.length} partidas</span></div>${q.acc != null ? `<div><b>${q.acc}%</b><span>precisión promedio</span></div>` : ''}</div>${D.op ? `<div class="small">La apertura donde más fallas: <b>${esc(book ? bookEs(book, D.op.name) : D.op.name)}</b> (${D.op.n} errores)</div>` : ''}</div>
    ${clean ? '<p class="muted">Encontramos muy pocos errores graves. Para afinar, entrena problemas sobre tu nivel o analiza más partidas desde Mis errores.</p>' : top.map((b, i) => {
      const P = MIST_PATTERNS[b.kind], e = ex[b.kind];
      return `<div class="qdrow"><div class="row between"><b>${i + 1}. ${P.t}</b><span class="small">${b.n} ${b.n === 1 ? 'vez' : 'veces'}</span></div>
        <div class="diagbar"><i style="width:${Math.round((b.n / max) * 100)}%"></i></div>
        <div class="small">${P.d}</div><div class="muted small" style="margin-top:2px">${P.tip}</div>
        ${e ? `<button class="btn small" data-qdex="${b.kind}">Ver un ejemplo de tus partidas</button>` : ''}</div>`;
    }).join('')}
    <button class="trow insteaser" id="qdIns"><span class="tbody"><span class="tt">Tu juego en detalle</span><span class="tsub">Cuándo te equivocas por el reloj y cómo te afectan las rachas y la hora</span></span><span class="ts">Nuevo</span></button>
    <button class="btn primary big" id="qdTrain">${clean ? 'Entrenar problemas' : `Entrenar ${top[0] ? MIST_PATTERNS[top[0].kind].t.toLowerCase() : 'mis errores'}`}</button>
    <div class="row gap" style="margin-top:10px"><button class="btn big grow" id="qdShare">${ico('share')} Compartir</button><button class="btn big grow" id="qdPlan">Mi plan semanal</button></div>
    ${loggedIn() ? '' : '<div class="card qdsave"><b>Guárdalo en tu cuenta</b><div class="muted small">Tus partidas, errores y plan quedan en cualquier dispositivo, y puedes jugar online. Gratis.</div><button class="btn small primary loginBtn" style="margin-top:8px">Crear cuenta o entrar</button></div>'}
    <div class="row gap" style="margin-top:12px"><button class="btn small" id="qdMore">Analizar más partidas o un período más largo</button><button class="btn ghost small" id="qdAgain">Analizar otro usuario</button></div>`;
  $('#qdWider') && ($('#qdWider').onclick = () => { state.lastSetup.qdMonths = nextM; save(); startQuickDiag(q.site, q.user, nextM, Math.max(q.n || 8, state.lastSetup.qdN)); });
  $('#qdMore').onclick = () => openSheet(`<div class="sheethead"><b>Analizar más</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="muted small" style="margin-top:0">Las partidas ya analizadas no se vuelven a analizar: solo se suman las nuevas.</p><div class="qdopts"></div>
    <button class="btn primary big" id="qdMoreGo" style="margin-top:12px">Analizar</button>`, (box) => {
    qdPickers(box);
    box.querySelector('#qdMoreGo').onclick = () => { closeSheet(); startQuickDiag(q.site, q.user); };
  });
  $$('#diagBody [data-qdex]').forEach((b) => (b.onclick = () => qdExample(ex[b.dataset.qdex], b.dataset.qdex)));
  $('#qdTrain').onclick = () => { track('diag_train', { kind: top[0]?.kind || 'none' }); if (top[0]) diagTrain(top[0].kind); else { goTab('puzzles'); pzSession('rated'); } };
  $('#qdPlan').onclick = () => goTab('trainhub');
  $('#qdIns').onclick = () => goTab('insights');
  $('#qdShare').onclick = () => qdShare(q, D, games.length);
  $('#qdAgain').onclick = () => { state.qdiag = null; save(); drawDiagHero(); goTab('play'); setTimeout(() => $('#dhUser')?.focus(), 100); };
}
// un error real como problema, en la misma pantalla
function qdExample(e, kind) {
  if (!e) return;
  const x = e.it, g = x.game;
  track('diag_example', { kind });
  pzClaim('#diagBody');
  $('#diagBody').innerHTML = `<button class="btn ghost small" id="qdBackR">‹ Tu diagnóstico</button>
    <h2 style="margin:6px 0 2px">${esc(MIST_PATTERNS[kind].t)}</h2>
    <div class="muted small">${new Date(g.date).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })} vs ${esc(g.opp?.name || '')} · jugaste <b>${fig(x.played)}</b></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    <div class="lestext small hidden" id="qdWhy"></div>
    <div class="pzbar" id="pzBar"></div>`;
  $('#qdBackR').onclick = () => { PZ = null; drawDiagResults(); };
  startPuzzle(x, (ok) => mistRecord(x, ok));
  pzMsg(`${PZ.color === 'w' ? 'Juegas con blancas' : 'Juegas con negras'}: ¿cuál era la buena?`);
  PZ.renderBar = () => {
    if (PZ.done && e.txt) { const w = $('#qdWhy'); w.innerHTML = `En la partida: ${e.txt}`; w.classList.remove('hidden'); }
    $('#pzBar').innerHTML = PZ.done ? '<button class="btn primary" id="qdBackR2">Volver al diagnóstico</button><button class="btn" id="qdAna">Ver partida</button>'
      : '<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver solución</button>';
    $('#qdBackR2') && ($('#qdBackR2').onclick = () => { PZ = null; drawDiagResults(); });
    $('#qdAna') && ($('#qdAna').onclick = () => { openAnalysis(g, 'mistakes'); A.ply = x.ply; gotoPly(x.ply); });
    $('#pzHint') && ($('#pzHint').onclick = pzHint);
    $('#pzSol') && ($('#pzSol').onclick = pzShowSolution);
  };
  PZ.renderBar();
}
// imagen para compartir (1080×1350): los 3 errores, sin datos de la cuenta
async function qdShare(q, D, n) {
  track('diag_share');
  const W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  const css = getComputedStyle(document.documentElement);
  const col = (v, d) => (css.getPropertyValue(v).trim() || d);
  const bg = col('--bg', '#17141f'), text = col('--text', '#f4efe8'), muted = col('--muted', '#a8a0b5'), acc = col('--accent', '#f3955f');
  try { await document.fonts.load('800 60px Archivo'); } catch {}
  x.fillStyle = bg; x.fillRect(0, 0, W, H);
  x.fillStyle = acc; x.fillRect(0, 0, W, 14);
  const F = (w, s) => `${w} ${s}px Archivo, system-ui, sans-serif`;
  x.fillStyle = acc; x.font = F(800, 44); x.fillText('AndesChess', 80, 130);
  x.fillStyle = text; x.font = F(800, 76);
  const top = D.list.slice(0, 3);
  x.fillText(top.length ? 'Mis errores más' : 'Mi diagnóstico', 80, 270);
  if (top.length) x.fillText('repetidos', 80, 355);
  x.fillStyle = muted; x.font = F(500, 34);
  x.fillText(`${n} partidas analizadas · ${D.errors} errores${q.acc != null ? ` · ${q.acc}% de precisión` : ''}`, 80, 425);
  let y = 540;
  const max = top[0]?.n || 1;
  top.forEach((b, i) => {
    const P = MIST_PATTERNS[b.kind];
    x.fillStyle = text; x.font = F(800, 54); x.fillText(`${i + 1}. ${P.t}`, 80, y);
    x.fillStyle = 'rgba(255,255,255,.12)'; x.fillRect(80, y + 30, W - 160, 22);
    x.fillStyle = acc; x.fillRect(80, y + 30, Math.max(40, (W - 160) * (b.n / max)), 22);
    x.fillStyle = muted; x.font = F(500, 32); x.fillText(`${b.n} ${b.n === 1 ? 'vez' : 'veces'}`, 80, y + 100);
    y += 220;
  });
  if (!top.length) { x.fillStyle = text; x.font = F(500, 40); x.fillText('Casi sin errores graves. ¿Y tú?', 80, y); }
  x.fillStyle = text; x.font = F(700, 40); x.fillText('¿Qué errores repites tú?', 80, H - 150);
  x.fillStyle = acc; x.font = F(800, 46); x.fillText('andeschess.cl', 80, H - 90);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  const file = new File([blob], 'mis-errores-andeschess.png', { type: 'image/png' });
  const text2 = 'Mis errores más repetidos en ajedrez, según AndesChess. ¿Y los tuyos?';
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text: `${text2} ${APP_URL}` }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Imagen descargada: compártela donde quieras');
}
drawDiagHero();

// ================================================================ tu juego en detalle: reloj y hábitos
// Lo que las plataformas grandes no cruzan: el tiempo que usas en cada jugada con la calidad de esa jugada (Reloj),
// y tus resultados según cuántas partidas seguidas llevas, si vienes de perder y a qué hora juegas (Hábitos).
// Usa las partidas importadas de chess.com y Lichess. Todo se calcula en el teléfono.
const TC_BASE = (tc) => { if (!tc || tc === 'none' || String(tc).startsWith('corr')) return null; const [m, i] = String(tc).split('+').map(Number); return m > 0 ? { base: m * 60, inc: i || 0 } : null; };
const isErr = (m) => m && (m.cls === 'blunder' || m.cls === 'mistake');
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const expScore = (me, op) => (me && op ? 1 / (1 + 10 ** ((op - me) / 400)) : 0.5);
const tcFam = (tc) => { const t = TC_BASE(tc); if (!t) return null; const est = t.base + 40 * t.inc; return est < 180 ? 'Bala' : est < 600 ? 'Blitz' : 'Rápidas'; };
let INS_SEG = 'clock';

// intervalo de confianza 95% (Wilson) para errores cada 100 jugadas, y prueba de diferencia entre dos tasas
function wilson(err, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = err / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, ((c - m) / d) * 100), Math.min(100, ((c + m) / d) * 100)];
}
const rateDiff = (a, b) => { // true si las tasas difieren de verdad (z > 1,96)
  if (!a.moves || !b.moves) return false;
  const p = (a.err + b.err) / (a.moves + b.moves), se = Math.sqrt(p * (1 - p) * (1 / a.moves + 1 / b.moves));
  return se > 0 && Math.abs(a.err / a.moves - b.err / b.moves) / se > 1.96;
};
const fewData = (o) => o.moves < 300 || o.err < 10;
function clockStats(games, fam) {
  const G = games.filter((g) => g.clk && g.analysis && !g.startFen && TC_BASE(g.tc) && (!fam || tcFam(g.tc) === fam));
  const B = [[0.5, 'Más de la mitad del reloj'], [0.2, 'Entre 20% y 50%'], [0.1, 'Entre 10% y 20%'], [0, 'Menos del 10%']].map(([lo, t]) => ({ lo, t, moves: 0, err: 0 }));
  const mk = () => ({ moves: 0, err: 0 });
  // sin apuro: al instante vs. pensadas, separado por tipo de posición
  const habit = { forced: { fast: mk(), slow: mk() }, open: { fast: mk(), slow: mk() } };
  let errTotal = 0, errLow = 0;
  let trouble = 0, troubleScore = 0, timeLoss = 0, losses = 0;
  const flag = { win: 0, eq: 0, lost: 0, n: 0 }; // cómo estaba la posición cuando perdiste por tiempo
  let at20 = { me: 0, op: 0, n: 0 };
  const phase = [0, 0, 0], phaseN = [0, 0, 0]; // fracción del reloj usada y jugadas, por fase
  for (const g of G) {
    const { base, inc } = TC_BASE(g.tc), mv = g.analysis.moves || [], ev = g.analysis.evals || [], myW = g.myColor === 'w';
    const clk = g.clk.map((x) => x / 10);
    const myWp = (k) => { const e = ev[k]; if (!e) return 50; const cp = Math.max(-1500, Math.min(1500, e.cpW)); return winPct(myW ? cp : -cp); };
    let minMe = base;
    for (let i = 0; i < g.sans.length; i++) {
      const mine = (i % 2 === 0) === myW;
      if (!mine) continue;
      const before = i >= 2 ? clk[i - 2] : base;
      const think = Math.max(0, before - clk[i] + (i >= 2 ? inc : 0));
      minMe = Math.min(minMe, clk[i]);
      const ph = i < 20 ? 0 : i < 60 ? 1 : 2;
      phase[ph] += think / base; phaseN[ph]++;
      const f = before / base, e = isErr(mv[i]);
      const b = B.find((x) => f >= x.lo) || B[3];
      b.moves++; if (e) { b.err++; errTotal++; if (f < 0.1) errLow++; }
      // al instante vs. pensadas: desde la jugada 9, con más del 20% del reloj y con la partida en juego
      const wp = myWp(i);
      if (i >= 16 && f >= 0.2 && wp >= 10 && wp <= 90) {
        const kind = /[x+#]/.test(g.sans[i - 1] || '') ? 'forced' : 'open';
        const o = habit[kind][think < Math.max(2, base * 0.01) ? 'fast' : 'slow'];
        o.moves++; if (e) o.err++;
      }
    }
    if (minMe < base * 0.1) { trouble++; troubleScore += g.myScore; }
    if (g.myScore === 0) {
      losses++;
      if (/tiempo/i.test(g.reason || '')) {
        timeLoss++;
        if (ev.length) { const wp = myWp(ev.length - 1); flag.n++; flag[wp >= 70 ? 'win' : wp <= 30 ? 'lost' : 'eq']++; }
      }
    }
    if (g.sans.length > 41) { const me = clk[myW ? 40 : 41], op = clk[myW ? 41 : 40]; if (me != null && op != null) { at20.me += me / base; at20.op += op / base; at20.n++; } }
  }
  const fin = (o) => ({ ...o, rate: o.moves ? (o.err / o.moves) * 100 : 0, ci: wilson(o.err, o.moves), few: fewData(o) });
  for (const k of ['forced', 'open']) for (const t of ['fast', 'slow']) habit[k][t] = fin(habit[k][t]);
  const sum = (t) => fin({ moves: habit.forced[t].moves + habit.open[t].moves, err: habit.forced[t].err + habit.open[t].err });
  const totalT = phase.reduce((a, b) => a + b, 0) || 1;
  return { n: G.length, buckets: B.map(fin), habit, fast: sum('fast'), slow: sum('slow'),
    errTotal, errLow, trouble, troubleScore, timeLoss, losses, flag, at20: at20.n >= 5 ? { me: at20.me / at20.n, op: at20.op / at20.n, n: at20.n } : null,
    phase: phase.map((x, k) => ({ share: x / totalT, perMove: phaseN[k] ? x / phaseN[k] : 0, moves: phaseN[k] })) };
}
function clockFindings(S) {
  const out = [];
  const low = S.buckets[3], hi = S.buckets[0];
  if (low.moves >= 30 && hi.moves >= 30 && low.rate > hi.rate * 1.6 && rateDiff(low, hi)) out.push(`Con menos del 10% del reloj cometes <b>${(low.rate / Math.max(0.1, hi.rate)).toFixed(1)} veces más errores</b> por jugada que con el reloj holgado.`);
  if (S.errTotal >= 10 && S.errLow / S.errTotal >= 0.25) out.push(`El <b>${pct(S.errLow, S.errTotal)}%</b> de tus errores graves los cometes con menos del 10% del reloj.`);
  const o = S.habit.open;
  if (o.fast.moves >= 40 && o.slow.moves >= 40 && o.fast.rate > o.slow.rate * 1.4 && rateDiff(o.fast, o.slow)) out.push(`En posiciones abiertas y sin apuro, cuando juegas al instante te equivocas <b>${(o.fast.rate / Math.max(0.1, o.slow.rate)).toFixed(1)} veces más</b> que cuando te tomas unos segundos.`);
  if (S.at20 && S.at20.me < S.at20.op - 0.08) out.push(`En la jugada 20 te queda en promedio el <b>${Math.round(S.at20.me * 100)}%</b> del reloj; a tus rivales, el ${Math.round(S.at20.op * 100)}%. Gastas tiempo de más al principio.`);
  if (S.losses >= 8 && S.timeLoss / S.losses >= 0.2) {
    out.push(`El <b>${pct(S.timeLoss, S.losses)}%</b> de tus derrotas son por tiempo.`);
    if (S.at20 && S.at20.me >= S.at20.op - 0.03) out.push('En la jugada 20 vas igual o mejor de reloj que tu rival: el tiempo se te va <b>después</b>, al final del medio juego y en el final.');
  }
  const F = S.flag;
  if (F.n >= 5) {
    const alive = F.win + F.eq;
    if (alive / F.n >= 0.4) out.push(`En el <b>${pct(alive, F.n)}%</b> de tus derrotas por tiempo la posición estaba ganada o pareja: ahí el reloj te está costando puntos.`);
    else out.push(`El <b>${pct(F.lost, F.n)}%</b> de tus derrotas por tiempo ya estaban perdidas en el tablero: el reloj no es lo que más te cuesta.`);
  }
  if (S.n >= 10 && S.trouble / S.n >= 0.3) out.push(`Llegas a apuro de tiempo (menos del 10%) en el <b>${pct(S.trouble, S.n)}%</b> de tus partidas, y en ellas sacas ${pct(S.troubleScore, S.trouble)}% de los puntos.`);
  return out;
}
const fmt1 = (x) => x.toFixed(1).replace('.', ',');
const ciNote = (b, pre = '') => `${pre}${b.moves} jugadas · ${fmt1(b.ci[0])}–${fmt1(b.ci[1])}${b.few ? ' · <span class="insfew">pocos datos</span>' : ''}`;
// ---- hábitos
function habitStats(games, fam) {
  const G = games.filter((g) => g.date && typeof g.myScore === 'number' && (!fam || tcFam(g.tc) === fam)).sort((a, b) => a.date - b.date);
  const mk = (t) => ({ t, n: 0, s: 0, e: 0, acc: 0, na: 0 });
  const add = (o, g) => { o.n++; o.s += g.myScore; o.e += expScore(g.myRating, g.opp?.rating); if (typeof g.acc === 'number') { o.acc += g.acc; o.na++; } };
  const all = mk('Todas'), seq = [mk('1.ª partida de la sesión'), mk('2.ª'), mk('3.ª'), mk('4.ª o más')];
  const after = { win: mk('Después de ganar'), draw: mk('Después de tablas'), loss: mk('Después de perder'), loss2: mk('Después de 2 derrotas seguidas') };
  const hours = [mk('Madrugada (0–6 h)'), mk('Mañana (6–12 h)'), mk('Tarde (12–19 h)'), mk('Noche (19–24 h)')];
  const days = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'].map(mk);
  let sess = [], sessions = 0, longest = 0, last = null;
  for (const g of G) {
    add(all, g);
    if (!last || g.date - last.date > 45 * 60000) { sess = []; sessions++; }
    const p1 = sess.at(-1), p2 = sess.at(-2);
    add(seq[Math.min(sess.length, 3)], g);
    if (p1) {
      add(after[p1.myScore === 1 ? 'win' : p1.myScore === 0 ? 'loss' : 'draw'], g);
      if (p1.myScore === 0 && p2 && p2.myScore === 0) add(after.loss2, g);
    }
    const d = new Date(g.date), h = d.getHours();
    add(hours[h < 6 ? 0 : h < 12 ? 1 : h < 19 ? 2 : 3], g);
    add(days[d.getDay()], g);
    sess.push(g); longest = Math.max(longest, sess.length); last = g;
  }
  const fin = (o) => ({ ...o, pct: o.n ? (o.s / o.n) * 100 : 0, vs: o.n ? ((o.s - o.e) / o.n) * 100 : 0, accAvg: o.na >= 5 ? o.acc / o.na : null });
  return { n: G.length, sessions, longest, all: fin(all), seq: seq.map(fin), after: Object.values(after).map(fin), hours: hours.map(fin), days: [...days.slice(1), days[0]].map(fin) };
}
function habitFindings(H) {
  const out = [], base = H.all;
  const cand = [...H.seq.slice(1), ...H.after, ...H.hours, ...H.days].filter((o) => o.n >= 12);
  // lo que más te baja y lo que más te sube respecto a tu promedio (ajustado por el rating del rival)
  const worst = [...cand].sort((a, b) => a.vs - b.vs)[0], best = [...cand].sort((a, b) => b.vs - a.vs)[0];
  const l2 = H.after[3];
  if (l2.n >= 10 && l2.vs < base.vs - 6) out.push(`Después de <b>2 derrotas seguidas</b> sacas el ${Math.round(l2.pct)}% de los puntos, contra ${Math.round(base.pct)}% en general. Ese es el momento de parar o cambiar a problemas.`);
  if (worst && worst !== l2 && worst.vs < base.vs - 7) out.push(`Tu peor momento: <b>${worst.t.toLowerCase()}</b>, con ${Math.round(worst.pct)}% de los puntos (${worst.n} partidas).`);
  const s4 = H.seq[3];
  if (s4.n >= 12 && s4.vs < H.seq[0].vs - 6) out.push(`A partir de la <b>4.ª partida seguida</b> tu rendimiento cae: ${Math.round(s4.pct)}% de los puntos, contra ${Math.round(H.seq[0].pct)}% en la primera.`);
  if (best && best.vs > base.vs + 7) out.push(`Tu mejor momento: <b>${best.t.toLowerCase()}</b>, con ${Math.round(best.pct)}% de los puntos (${best.n} partidas).`);
  return out;
}
// ---- utilidades comunes a ventajas, aperturas y piezas
// evaluación desde el punto de vista del jugador, en centipeones (mate = ±1000)
function evMe(g, i) {
  const e = g.analysis?.evals?.[i]; if (!e) return null;
  let v = e.mate != null && e.mate !== 0 ? (e.mate > 0 ? 1000 : -1000) : e.cpW;
  if (v == null) return null;
  v = Math.max(-1000, Math.min(1000, v));
  return g.myColor === 'w' ? v : -v;
}
const fmtEv = (v) => (v == null ? '—' : Math.abs(v) >= 1000 ? (v > 0 ? 'mate' : 'mate en contra') : (v > 0 ? '+' : '') + (v / 100).toFixed(1).replace('.', ','));
const moveNo = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '…' : '.'}`;
const mineAt = (g, ply) => (ply % 2 === 0) === (g.myColor === 'w');
const gWhen = (g) => new Date(g.date).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: '2-digit' });
const gOpp = (g) => esc(g.opp?.name || 'Rival');
const resTxt = (g) => (g.myScore === 1 ? 'ganaste' : g.myScore === 0 ? 'perdiste' : 'tablas');
const anaGames = () => EXT.games.filter((g) => g.analysis?.evals && g.sans?.length >= 16 && !g.startFen && g.myColor);

// ---------------------------------------------------------------- 3) ventajas que no conviertes
function advantageStats(games) {
  const thrown = [], comeback = [];
  let reached = 0, reachedWon = 0;
  for (const g of games) {
    const n = g.sans.length;
    let peak = -1e9, peakPly = -1, low = 1e9;
    for (let i = 12; i <= n; i++) {
      const v = evMe(g, i); if (v == null) continue;
      if (mineAt(g, i) && v > peak) { peak = v; peakPly = i; }
      low = Math.min(low, v);
    }
    if (peak >= 300) {
      reached++; if (g.myScore === 1) reachedWon++;
      if (g.myScore < 1) {
        // la jugada tuya que más ventaja botó después del máximo
        let worst = null;
        for (let i = peakPly; i < n; i++) {
          if (!mineAt(g, i)) continue;
          const a = evMe(g, i), b = evMe(g, i + 1); if (a == null || b == null) continue;
          if (!worst || a - b > worst.drop) worst = { ply: i, drop: a - b, before: a, after: b };
        }
        thrown.push({ g, peak, peakPly, worst });
      }
    }
    if (low <= -300 && g.myScore >= 0.5) comeback.push({ g, low });
  }
  thrown.sort((a, b) => b.g.date - a.g.date);
  return { reached, reachedWon, thrown, comeback };
}
function trainFrom(g, ply) {
  const top = LEVELS[LEVELS.length - 1];
  const sans = g.sans.slice(0, ply);
  track('advantage_train', {});
  startBotGame(g.myColor, top.id, 'none', { practice: true, sans, startSans: sans });
  toast(`Estabas ganando: conviértela contra el bot más fuerte (${top.elo}).`, 3500);
}
let INS_ADV = [];
function paneAdvantage() {
  const A = advantageStats(anaGames());
  INS_ADV = A.thrown;
  if (!A.reached) return '<div class="empty">En tus partidas analizadas no llegaste a una ventaja clara (+3). Analiza más partidas desde tu diagnóstico.</div>';
  const conv = pct(A.reachedWon, A.reached);
  const pts = A.thrown.reduce((s, t) => s + (1 - t.g.myScore), 0);
  return `<p class="muted small">Partidas donde llegaste a +3 o más (como tener una pieza de ventaja) y no ganaste. Desde cada una puedes jugar la posición ganadora contra el bot más fuerte.</p>
    <div class="insfind"><p>Convertiste <b>${conv}%</b> de las ${A.reached} partidas en que estuviste claramente ganado.${A.thrown.length ? ` Dejaste escapar <b>${A.thrown.length}</b> ${A.thrown.length === 1 ? 'partida' : 'partidas'}: ${pts % 1 ? pts.toFixed(1).replace('.', ',') : pts} puntos perdidos.` : ''}</p>
    ${A.comeback.length ? `<p>Al revés, salvaste o ganaste <b>${A.comeback.length}</b> partidas en las que estuviste −3 o peor.</p>` : ''}</div>
    ${A.thrown.slice(0, 25).map((t, k) => {
      const w = t.worst, g = t.g;
      return `<div class="advrow"><div class="row between small"><b>${gWhen(g)} · vs ${gOpp(g)}</b><span class="muted">${resTxt(g)}</span></div>
        <div class="small">${t.peak >= 1000 ? 'Tenías mate' : `Llegaste a <b>${fmtEv(t.peak)}</b>`} en tu jugada ${Math.floor(t.peakPly / 2) + 1}${w && w.drop >= 150 ? `, y la dejaste escapar con <b>${moveNo(w.ply)} ${fig(esc(g.sans[w.ply]))}</b> (de ${fmtEv(w.before)} a ${fmtEv(w.after)}).` : '.'}</div>
        <div class="row gap" style="margin-top:6px"><button class="btn small primary" data-adv="${k}">Gánala desde ahí</button><button class="btn small" data-advv="${k}">Ver partida</button></div></div>`;
    }).join('')}`;
}

// ---------------------------------------------------------------- 4) tu repertorio real
let BOOK_PREFIX = null;
async function bookPrefixes() {
  if (BOOK_PREFIX) return BOOK_PREFIX;
  const d = await loadBook();
  const set = new Set();
  for (const l of d.lines) for (let k = 1; k <= l.sans.length; k++) set.add(l.sans.slice(0, k).join(' '));
  return (BOOK_PREFIX = set);
}
function bookDepth(set, sans) { let k = 0; while (k < sans.length && set.has(sans.slice(0, k + 1).join(' '))) k++; return k; }
async function repertoireStats(games) {
  const set = await bookPrefixes(), book = await loadBook().catch(() => null);
  const by = new Map();
  for (const g of games) {
    if (!g.opening) continue;
    const name = g.opening.split(',')[0];   // familia: variante principal
    const k = bookDepth(set, g.sans);
    const key = g.myColor + '|' + name;
    const o = by.get(key) || { color: g.myColor, name, es: book ? bookEs(book, name) : name, n: 0, s: 0, depth: 0, meFirst: 0, ev10: 0, nev: 0, dev: new Map(), games: [] };
    o.n++; o.s += g.myScore; o.depth += k; o.games.push({ g, k });
    if (k < g.sans.length && mineAt(g, k)) {
      o.meFirst++;
      const san = g.sans[k], d = o.dev.get(san) || { san, n: 0, ev: 0, ne: 0, line: g.sans.slice(0, k + 1) };
      d.n++; const v = evMe(g, k + 1); if (v != null) { d.ev += v; d.ne++; }
      o.dev.set(san, d);
    }
    const v = evMe(g, Math.min(20, g.sans.length)); if (v != null) { o.ev10 += Math.max(-600, Math.min(600, v)); o.nev++; }
    by.set(key, o);
  }
  return [...by.values()].filter((o) => o.n >= 3).map((o) => {
    const devs = [...o.dev.values()].filter((d) => d.ne).map((d) => ({ ...d, avg: d.ev / d.ne })).sort((a, b) => b.n - a.n);
    return { ...o, pct: (o.s / o.n) * 100, depthAvg: o.depth / o.n / 2, ev10: o.nev ? o.ev10 / o.nev : null, devs };
  }).sort((a, b) => b.n - a.n);
}
async function paneRepertoire() {
  const R = await repertoireStats(anaGames());
  if (!R.length) return '<div class="empty">Necesitamos al menos 3 partidas analizadas por apertura. Analiza más partidas desde tu diagnóstico.</div>';
  INS_REP = R;
  const bad = R.filter((o) => o.ev10 != null && o.n >= 4).sort((a, b) => a.ev10 - b.ev10)[0];
  const badDev = R.flatMap((o) => o.devs.filter((d) => d.n >= 2 && d.avg <= -60).map((d) => ({ o, d }))).sort((a, b) => a.d.avg - b.d.avg)[0];
  const row = (o, i) => {
    const d = o.devs[0];
    return `<div class="reprow"><div class="row between small"><b>${esc(o.es)}</b><span>${o.n} partidas · <b>${Math.round(o.pct)}%</b></span></div>
      <div class="small muted">Sales del libro en la jugada ${o.depthAvg.toFixed(1).replace('.', ',')} en promedio · evaluación en la jugada 10: <b class="${o.ev10 != null && o.ev10 < -50 ? 'neg' : o.ev10 > 50 ? 'pos' : ''}">${fmtEv(o.ev10 == null ? null : Math.round(o.ev10))}</b></div>
      ${d ? `<div class="small">Tu desvío más común: <b>${moveNo(d.line.length - 1)} ${fig(esc(d.san))}</b> (${d.n} ${d.n === 1 ? 'vez' : 'veces'}, queda ${fmtEv(Math.round(d.avg))}) <button class="btn small ghost" data-rep="${i}">Ver</button></div>` : ''}</div>`;
  };
  const W = R.map((o, i) => [o, i]).filter(([o]) => o.color === 'w'), B = R.map((o, i) => [o, i]).filter(([o]) => o.color === 'b');
  return `<p class="muted small">Dónde sales de la teoría en cada apertura que juegas, cómo queda la posición y tus resultados (puntos obtenidos). Solo aperturas con 3 partidas analizadas o más.</p>
    ${bad || badDev ? `<div class="insfind">${bad && bad.ev10 < -40 ? `<p>Tu apertura más incómoda: <b>${esc(bad.es)}</b> ${bad.color === 'w' ? 'con blancas' : 'con negras'}. En la jugada 10 estás en promedio <b>${fmtEv(Math.round(bad.ev10))}</b>.</p>` : ''}
      ${badDev ? `<p>Revisa <b>${moveNo(badDev.d.line.length - 1)} ${fig(esc(badDev.d.san))}</b> en ${esc(badDev.o.es)}: la jugaste ${badDev.d.n} veces al salir del libro y quedas en promedio <b>${fmtEv(Math.round(badDev.d.avg))}</b>.</p>` : ''}</div>` : ''}
    ${W.length ? `<div class="list-title">Con blancas</div>${W.map(([o, i]) => row(o, i)).join('')}` : ''}
    ${B.length ? `<div class="list-title">Con negras</div>${B.map(([o, i]) => row(o, i)).join('')}` : ''}`;
}
let INS_REP = [];

// ---------------------------------------------------------------- 5) tus puntos ciegos con piezas
const PNAME = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const pieceOfSan = (san) => (/^[KQRBN]/.test(san) ? san[0].toLowerCase() : san.startsWith('O') ? 'k' : 'p');
function blindStats(games) {
  const per = {}; for (const p of 'pnbrqk') per[p] = { moves: 0, err: 0 };
  const hang = {}; let hangN = 0;
  let missN = 0, missBack = 0, missLong = 0, playedN = 0, playedBack = 0;
  let nearKing = 0, errN = 0;
  for (const g of games) {
    const c = new Chess(), mv = g.analysis.moves || [], ev = g.analysis.evals || [];
    for (let i = 0; i < g.sans.length; i++) {
      const mine = mineAt(g, i);
      const bp = mine && isErr(mv[i]) && mv[i].best ? c.get(mv[i].best.slice(0, 2)) : null;   // pieza de la jugada buena
      let m; try { m = c.move(g.sans[i]); } catch { break; }
      if (!mine) continue;
      const p = pieceOfSan(g.sans[i]);
      per[p].moves++; playedN++;
      const back = (r1, r2) => (g.myColor === 'w' ? r2 < r1 : r2 > r1);
      if (p !== 'p' && back(+m.from[1], +m.to[1])) playedBack++;
      if (!isErr(mv[i])) continue;
      per[p].err++; errN++;
      // la jugada buena que no viste
      const best = mv[i].best;
      if (best && best !== m.from + m.to + (m.promotion || '')) {
        missN++;
        const f = best.slice(0, 2), t = best.slice(2, 4);
        if (bp && bp.type !== 'p' && back(+f[1], +t[1])) missBack++;
        if (bp && (bp.type === 'b' || bp.type === 'q') && Math.abs(f.charCodeAt(0) - t.charCodeAt(0)) >= 4 && Math.abs(f.charCodeAt(0) - t.charCodeAt(0)) === Math.abs(+f[1] - +t[1])) missLong++;
      }
      // lo que castiga el rival: si captura, qué pieza dejaste colgada; si llega cerca de tu rey
      const reply = ev[i + 1]?.best;
      if (reply) {
        const tgt = c.get(reply.slice(2, 4));
        if (tgt && tgt.color === g.myColor) { hang[tgt.type] = (hang[tgt.type] || 0) + 1; hangN++; }
        const ks = c.board().flat().find((x) => x && x.type === 'k' && x.color === g.myColor)?.square;
        if (ks && Math.max(Math.abs(ks.charCodeAt(0) - reply.charCodeAt(2)), Math.abs(+ks[1] - +reply[3])) <= 2) nearKing++;
      }
    }
  }
  const pieces = Object.entries(per).filter(([, o]) => o.moves >= 30).map(([p, o]) => ({ p, t: PNAME[p][0].toUpperCase() + PNAME[p].slice(1), ...o, rate: (o.err / o.moves) * 100 }));
  const hangs = Object.entries(hang).map(([p, n]) => ({ p, t: PNAME[p][0].toUpperCase() + PNAME[p].slice(1), n })).sort((a, b) => b.n - a.n);
  return { pieces, hangs, hangN, missN, missBack, missLong, playedN, playedBack, nearKing, errN };
}
function paneBlind() {
  const S = blindStats(anaGames());
  if (S.errN < 10) return '<div class="empty">Necesitamos más errores para encontrar patrones (al menos 10). Analiza más partidas desde tu diagnóstico.</div>';
  const out = [];
  const avg = S.pieces.reduce((s, o) => s + o.err, 0) / Math.max(1, S.pieces.reduce((s, o) => s + o.moves, 0)) * 100;
  const worstP = [...S.pieces].sort((a, b) => b.rate - a.rate)[0];
  if (worstP && worstP.rate > avg * 1.3) out.push(`Te equivocas más al mover <b>${PNAME[worstP.p] === 'dama' ? 'la dama' : PNAME[worstP.p] === 'torre' ? 'las torres' : 'los ' + PNAME[worstP.p] + (worstP.p === 'p' ? 'es' : 's')}</b>: ${worstP.rate.toFixed(1).replace('.', ',')} errores cada 100 jugadas, contra ${avg.toFixed(1).replace('.', ',')} en promedio.`);
  if (S.hangs[0] && S.hangN >= 8) out.push(`La pieza que más dejas a merced del rival: <b>${PNAME[S.hangs[0].p]}</b> (${pct(S.hangs[0].n, S.hangN)}% de las veces que tu error permite una captura).`);
  const backRate = S.missN ? S.missBack / S.missN : 0, playBack = S.playedN ? S.playedBack / S.playedN : 0;
  if (S.missN >= 10 && backRate >= 0.15 && backRate > playBack * 1.5) out.push(`El <b>${Math.round(backRate * 100)}%</b> de las jugadas buenas que no viste eran <b>retrocesos</b> de una pieza, aunque solo el ${Math.round(playBack * 100)}% de tus jugadas lo son. Revisa también las jugadas hacia atrás.`);
  if (S.missN >= 10 && S.missLong / S.missN >= 0.12) out.push(`El <b>${pct(S.missLong, S.missN)}%</b> de las jugadas buenas que no viste eran de alfil o dama por una diagonal larga.`);
  if (S.errN >= 10 && S.nearKing / S.errN >= 0.35) out.push(`En el <b>${pct(S.nearKing, S.errN)}%</b> de tus errores, el castigo del rival llega junto a tu rey: cuida la seguridad de tu rey antes de atacar.`);
  return `<p class="muted small">Patrones en tus ${S.errN} errores graves: con qué pieza fallas, qué pieza pierdes y qué tipo de jugada no ves.</p>
    ${out.length ? `<div class="insfind">${out.map((t) => `<p>${t}</p>`).join('')}</div>` : '<div class="insfind"><p>No aparece un punto ciego claro: tus errores se reparten entre piezas y tipos de jugada.</p></div>'}
    <div class="list-title">Errores graves cada 100 jugadas, según la pieza que mueves</div>
    ${insBars(S.pieces, (o) => o.rate, (o) => o.rate.toFixed(1).replace('.', ','), (o) => `${o.moves} jugadas`)}
    ${S.hangs.length ? `<div class="list-title">Qué pieza queda a merced del rival después de tu error</div>${insBars(S.hangs.map((o) => ({ ...o, v: pct(o.n, S.hangN) })), (o) => o.v, (o) => o.v + '%', (o) => `${o.n} veces`)}` : ''}
    <div class="insnums"><div><b>${pct(S.missBack, S.missN)}%</b><span>de las jugadas que no viste eran retrocesos</span></div><div><b>${pct(S.missLong, S.missN)}%</b><span>eran diagonales largas</span></div><div><b>${pct(S.nearKing, S.errN)}%</b><span>de los castigos llegan junto a tu rey</span></div></div>`;
}

// ---------------------------------------------------------------- 6) informe mensual
const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function monthlyStats(games) {
  const by = new Map();
  for (const g of games) {
    if (!g.date) continue;
    const d = new Date(g.date), key = d.getFullYear() * 100 + d.getMonth();
    const o = by.get(key) || { key, y: d.getFullYear(), m: d.getMonth(), n: 0, s: 0, na: 0, acc: 0, err: 0, ng: [], rating: {}, trouble: 0, nclk: 0 };
    o.n++; o.s += g.myScore;
    if (g.analysis?.moves) {
      o.na++; if (typeof g.acc === 'number') o.acc += g.acc;
      o.err += g.analysis.moves.filter((m, i) => mineAt(g, i) && isErr(m)).length; o.ng.push(g);
    }
    if (g.clk && TC_BASE(g.tc)) { o.nclk++; const { base } = TC_BASE(g.tc); const mins = g.clk.filter((_, i) => mineAt(g, i)); if (mins.length && Math.min(...mins) / 10 < base * 0.1) o.trouble++; }
    const fam = tcFam(g.tc), src = g.src;
    if (fam && g.myRating) { const k = src + ' ' + fam; (o.rating[k] ||= []).push([g.date, g.myRating]); }
    by.set(key, o);
  }
  return [...by.values()].sort((a, b) => b.key - a.key).map((o) => {
    const D = o.ng.length >= 3 ? diagnose(o.ng) : null;
    const rat = {}; for (const [k, xs] of Object.entries(o.rating)) { xs.sort((a, b) => a[0] - b[0]); rat[k] = xs.at(-1)[1]; }
    return { ...o, pct: (o.s / o.n) * 100, accAvg: o.na ? o.acc / o.na : null, errPer: o.na ? o.err / o.na : null, top: D?.list[0]?.kind || null, rat, troublePct: o.nclk >= 5 ? pct(o.trouble, o.nclk) : null };
  });
}
function paneMonthly() {
  const M = monthlyStats(EXT.games.filter((g) => g.sans?.length >= 10)).slice(0, 12);
  if (!M.length) return '<div class="empty">Todavía no hay partidas importadas.</div>';
  const cur = M[0], prev = M.find((o, i) => i > 0 && o.na >= 5);
  const lines = [];
  if (prev && cur.na >= 5) {
    if (cur.errPer != null && prev.errPer != null) {
      const d = cur.errPer - prev.errPer;
      lines.push(Math.abs(d) < 0.15 ? `Tus errores graves se mantienen en <b>${cur.errPer.toFixed(1).replace('.', ',')}</b> por partida.` :
        `Tus errores graves ${d < 0 ? 'bajaron' : 'subieron'} de ${prev.errPer.toFixed(1).replace('.', ',')} a <b>${cur.errPer.toFixed(1).replace('.', ',')}</b> por partida respecto de ${MES[prev.m]}.`);
    }
    if (cur.accAvg != null && prev.accAvg != null && Math.abs(cur.accAvg - prev.accAvg) >= 1) lines.push(`Tu precisión ${cur.accAvg > prev.accAvg ? 'subió' : 'bajó'} de ${Math.round(prev.accAvg)}% a <b>${Math.round(cur.accAvg)}%</b>.`);
    if (cur.top && prev.top && cur.top !== prev.top) lines.push(`Tu error más repetido cambió: de ${MIST_PATTERNS[prev.top].t.toLowerCase()} a <b>${MIST_PATTERNS[cur.top].t.toLowerCase()}</b>.`);
    else if (cur.top) lines.push(`Tu error más repetido sigue siendo <b>${MIST_PATTERNS[cur.top].t.toLowerCase()}</b>.`);
  }
  const ratKeys = [...new Set(M.flatMap((o) => Object.keys(o.rat)))].filter((k) => M.filter((o) => o.rat[k]).length >= 2);
  return `<p class="muted small">Cómo evoluciona tu juego mes a mes. Los errores y la precisión salen de las partidas analizadas de cada mes.</p>
    ${lines.length ? `<div class="insfind"><p><b>${MES[cur.m][0].toUpperCase() + MES[cur.m].slice(1)}${cur.y !== new Date().getFullYear() ? ' ' + cur.y : ''}</b>${cur.m === new Date().getMonth() ? ' (hasta hoy)' : ''}</p>${lines.map((t) => `<p>${t}</p>`).join('')}</div>` : ''}
    <div class="montbl"><table><thead><tr><th>Mes</th><th>Partidas</th><th>Puntos</th><th>Precisión</th><th>Errores/partida</th><th>Apuro</th></tr></thead><tbody>
    ${M.map((o) => `<tr><td>${MES[o.m].slice(0, 3)} ${String(o.y).slice(2)}</td><td>${o.n}${o.na < o.n ? `<span class="muted"> (${o.na})</span>` : ''}</td><td>${Math.round(o.pct)}%</td><td>${o.accAvg != null ? Math.round(o.accAvg) + '%' : '—'}</td><td>${o.errPer != null ? o.errPer.toFixed(1).replace('.', ',') : '—'}</td><td>${o.troublePct != null ? o.troublePct + '%' : '—'}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="muted small">Entre paréntesis, las analizadas. «Apuro»: partidas en que bajaste del 10% del reloj.</div>
    ${ratKeys.length ? `<div class="list-title">Tu rating al cierre de cada mes</div><div class="montbl"><table><thead><tr><th>Mes</th>${ratKeys.map((k) => `<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>${M.map((o) => `<tr><td>${MES[o.m].slice(0, 3)} ${String(o.y).slice(2)}</td>${ratKeys.map((k) => `<td>${o.rat[k] || '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}`;
}

// ---- pantalla
function insBars(rows, val, fmt, note) {
  const max = Math.max(1, ...rows.map(val));
  return rows.map((r) => `<div class="insrow"><div class="row between small"><span>${r.t}</span><span><b>${fmt(r)}</b>${note ? ` <span class="muted">${note(r)}</span>` : ''}</span></div><div class="diagbar"><i style="width:${Math.round((val(r) / max) * 100)}%"></i></div></div>`).join('');
}
async function renderInsights() {
  await EXT_READY;
  const body = $('#insightsBody');
  const games = EXT.games.filter((g) => g.sans?.length >= 10);
  const withClk = games.filter((g) => g.clk).length, analyzed = games.filter((g) => g.analysis).length;
  const fams = ['Bala', 'Blitz', 'Rápidas'].filter((f) => games.filter((g) => tcFam(g.tc) === f).length >= 15);
  let fam = state.lastSetup.insFam || '';
  if (fam && !fams.includes(fam)) fam = '';
  if (!games.length) {
    body.innerHTML = `<h2>Tu juego en detalle</h2><div class="empty">Necesitas partidas importadas de Chess.com o Lichess. Haz tu diagnóstico desde Inicio y vuelve aquí.</div><button class="btn primary big" id="insGo">Ir al diagnóstico</button>`;
    $('#insGo').onclick = () => goTab('play');
    return;
  }
  const S = clockStats(games, fam), H = habitStats(games, fam);
  const cf = clockFindings(S), hf = habitFindings(H);
  const needClk = withClk < Math.min(games.length, 30) && (EXT.cc || EXT.li || state.qdiag?.user);
  body.innerHTML = `<h2 style="margin-bottom:4px">Tu juego en detalle</h2>
    <div class="muted small">${games.length} partidas importadas · ${analyzed} analizadas · ${withClk} con tiempos</div>
    ${fams.length > 1 ? `<div class="seg insfam" id="insFam"><button data-v="">Todas</button>${fams.map((f) => `<button data-v="${f}">${f}</button>`).join('')}</div>` : ''}
    <div class="seg insseg" id="insSeg" style="margin-top:10px"><button data-v="clock">Reloj</button><button data-v="habits">Hábitos</button><button data-v="adv">Ventajas</button><button data-v="rep">Aperturas</button><button data-v="blind">Piezas</button><button data-v="month">Mes a mes</button></div>
    <div id="insPane"></div>`;
  const pane = async () => {
    const extra = { adv: paneAdvantage, blind: paneBlind, month: paneMonthly, rep: paneRepertoire }[INS_SEG];
    if (extra) {
      $('#insPane').innerHTML = '<div class="muted small" style="margin-top:12px">Calculando…</div>';
      await new Promise((r) => setTimeout(r, 30));
      const seg = INS_SEG, html = await extra();
      if (seg !== INS_SEG) return;
      $('#insPane').innerHTML = html;
      $$('#insPane [data-adv]').forEach((b) => (b.onclick = () => { const x = INS_ADV[+b.dataset.adv]; trainFrom(x.g, x.peakPly); }));
      $$('#insPane [data-advv]').forEach((b) => (b.onclick = () => { const x = INS_ADV[+b.dataset.advv], ply = x.worst ? x.worst.ply + 1 : x.peakPly; openAnalysis(x.g, 'insights'); A.ply = ply; gotoPly(ply); }));
      $$('#insPane [data-rep]').forEach((b) => (b.onclick = () => {
        const o = INS_REP[+b.dataset.rep], d = o.devs[0], k = d.line.length - 1;
        const it = o.games.find((x) => x.k === k && x.g.sans[k] === d.san); if (!it) return;
        openAnalysis(it.g, 'insights'); A.ply = k + 1; gotoPly(k + 1);
      }));
      return;
    }
    if (INS_SEG === 'clock') {
      if (!S.n) {
        $('#insPane').innerHTML = `<div class="empty">${withClk ? 'Todavía no hay partidas con tiempos que estén analizadas. Analízalas desde tu diagnóstico (Analizar más).' : 'Tus partidas importadas no tienen los tiempos de cada jugada.'}</div>${needClk ? '<button class="btn primary big" id="insClk">Traer los tiempos de tus partidas</button>' : ''}`;
      } else {
        $('#insPane').innerHTML = `<p class="muted small">Cruza el tiempo que te quedaba en cada jugada con la calidad de esa jugada, en ${S.n} partidas con tiempos y análisis.</p>
          ${cf.length ? `<div class="insfind">${cf.map((t) => `<p>${t}</p>`).join('')}</div>` : '<div class="insfind"><p>Tu manejo del reloj no muestra un problema claro: tus errores no se concentran en el apuro de tiempo.</p></div>'}
          <div class="list-title">Errores graves cada 100 jugadas, según el reloj que te quedaba</div>
          ${insBars(S.buckets.filter((b) => b.moves >= 10), (b) => b.rate, (b) => fmt1(b.rate), (b) => ciNote(b))}
          <p class="muted small">El rango es donde estaría tu tasa real con 95% de probabilidad. Si los rangos de dos filas se cruzan, la diferencia puede ser casualidad.</p>
          ${S.fast.moves >= 20 && S.slow.moves >= 20 ? `<div class="list-title">Sin apuro: jugadas al instante vs. pensadas</div>
            <p class="muted small" style="margin-top:0">Desde la jugada 9, con más del 20% del reloj y con la partida aún en juego (${S.fast.moves + S.slow.moves} jugadas). Por eso suman menos que el gráfico de arriba.</p>
            ${[['open', 'Posiciones abiertas'], ['forced', 'Tras un jaque o una captura']].filter(([k]) => S.habit[k].fast.moves >= 10 && S.habit[k].slow.moves >= 10).map(([k, t]) => `<div class="small" style="margin-top:8px"><b>${t}</b></div>${insBars([{ ...S.habit[k].fast, t: 'Al instante' }, { ...S.habit[k].slow, t: 'Pensadas' }], (b) => b.rate, (b) => fmt1(b.rate), (b) => ciNote(b))}`).join('')}
            <p class="muted small">Se separan porque tras un jaque o una captura la jugada suele ser casi obligada y se juega rápido; mezclarlas hace parecer que pensar te hace equivocarte más.</p>` : ''}
          <div class="list-title">Dónde gastas tu tiempo</div>
          ${insBars([{ t: 'Apertura (jugadas 1–10)', ...S.phase[0] }, { t: 'Medio juego (11–30)', ...S.phase[1] }, { t: 'Final (31 en adelante)', ...S.phase[2] }].filter((r) => r.moves), (r) => r.perMove, (r) => fmt1(r.perMove * 100) + '% por jugada', (r) => `${Math.round(r.share * 100)}% del total`)}
          <p class="muted small">Porcentaje del reloj inicial que usas en cada jugada, en promedio.</p>
          <div class="insnums"><div><b>${pct(S.trouble, S.n)}%</b><span>partidas con apuro de tiempo</span></div><div><b>${pct(S.timeLoss, S.losses)}%</b><span>de tus derrotas son por tiempo</span></div>${S.at20 ? `<div><b>${Math.round(S.at20.me * 100)}% / ${Math.round(S.at20.op * 100)}%</b><span>reloj en la jugada 20: tú / rival</span></div>` : ''}</div>
          ${S.flag.n ? `<div class="list-title">Cuando perdiste por tiempo, la posición estaba…</div>
            ${insBars([{ t: 'Ganada', v: S.flag.win }, { t: 'Pareja', v: S.flag.eq }, { t: 'Perdida', v: S.flag.lost }], (r) => r.v, (r) => pct(r.v, S.flag.n) + '%', (r) => `${r.v} ${r.v === 1 ? 'partida' : 'partidas'}`)}
            <p class="muted small">Según la evaluación del motor en la última jugada (ganada: 70% o más de probabilidad de ganar; perdida: 30% o menos).</p>` : ''}
          ${needClk ? '<button class="btn small" id="insClk" style="margin-top:12px">Traer los tiempos de más partidas</button>' : ''}`;
      }
    } else {
      $('#insPane').innerHTML = `<p class="muted small">Tus resultados según cuándo y cómo juegas, en ${H.n} partidas (${H.sessions} sesiones; una sesión son partidas con menos de 45 minutos entre ellas). Los porcentajes son puntos obtenidos.</p>
        ${hf.length ? `<div class="insfind">${hf.map((t) => `<p>${t}</p>`).join('')}</div>` : '<div class="insfind"><p>Tus resultados son parejos: no encontramos un momento o un hábito que te baje claramente.</p></div>'}
        <div class="list-title">Según la partida anterior</div>${insBars(H.after.filter((o) => o.n >= 5), (o) => o.pct, (o) => Math.round(o.pct) + '%', (o) => `${o.n} partidas`)}
        <div class="list-title">Partidas seguidas en una sesión</div>${insBars(H.seq.filter((o) => o.n >= 5), (o) => o.pct, (o) => Math.round(o.pct) + '%', (o) => `${o.n} partidas${o.accAvg ? ` · ${Math.round(o.accAvg)}% precisión` : ''}`)}
        <div class="list-title">Hora del día</div>${insBars(H.hours.filter((o) => o.n >= 5), (o) => o.pct, (o) => Math.round(o.pct) + '%', (o) => `${o.n} partidas`)}
        <div class="list-title">Día de la semana</div>${insBars(H.days.filter((o) => o.n >= 5), (o) => o.pct, (o) => Math.round(o.pct) + '%', (o) => `${o.n} partidas`)}
        <p class="muted small" style="margin-top:10px">Los hallazgos comparan tus puntos con lo esperable según el rating de cada rival, y solo aparecen con al menos 10–12 partidas en cada grupo.</p>`;
    }
    $('#insClk') && ($('#insClk').onclick = refreshClocks);
  };
  bindSeg($('#insSeg'), INS_SEG, (v) => { INS_SEG = v; pane(); track('insights_tab', { tab: v }); });
  if ($('#insFam')) bindSeg($('#insFam'), fam, (v) => { state.lastSetup.insFam = v; save(); renderInsights(); });
  pane();
}
TAB_HOOKS.insights = () => { renderInsights(); track('insights_open'); };
// trae de nuevo las partidas del último año solo para completar los tiempos (sin analizar nada)
async function refreshClocks() {
  const btn = $('#insClk'); if (btn) { btn.disabled = true; btn.textContent = 'Buscando tus partidas…'; }
  const cc = EXT.cc || (state.qdiag?.site === 'cc' ? state.qdiag.user : ''), li = EXT.li || (state.qdiag?.site === 'li' ? state.qdiag.user : '');
  const have = new Map(EXT.games.map((g) => [g.id, g]));
  const log = (t) => { if (btn) btn.textContent = t; };
  let found = [];
  try {
    if (cc) found.push(...await importChesscom(cc, 12, log));
    if (li) found.push(...await importLichess(li, 12, log, 3000));
  } catch (e) { toast(e.message || 'No pude conectar', 3500); }
  const patched = extPatchClocks(found, have);
  if (patched.length) { saveExt(); log('Guardando en tu cuenta…'); await extUpload(patched); }
  toast(patched.length ? `Tiempos agregados a ${patched.length} partidas` : 'No había tiempos nuevos que agregar');
  track('insights_clocks', { n: patched.length });
  renderInsights();
}

// ================================================================ Entrenar | Estudiar
// Entrenar = práctica corta con resultado (problemas, errores, cálculo, finales, visión).
// Estudiar = contenido a tu ritmo (lecciones, cursos, maestros, estudios propios, repertorio, análisis).
state.lastSetup.trainSeg ||= 'train';
function setTrainSeg(v) {
  if (v !== 'train' && v !== 'study') v = 'train';
  if (state.lastSetup.trainSeg !== v) { state.lastSetup.trainSeg = v; save(); }
  $('#trainHub').classList.toggle('hidden', v !== 'train');
  $('#studyHub').classList.toggle('hidden', v !== 'study');
  $$('#trainSeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
}
$('#trainSeg').onclick = (e) => { const b = e.target.closest('button[data-v]'); if (b) { setTrainSeg(b.dataset.v); TAB_HOOKS.train(); } };
$$('#tab-train [data-ic]').forEach((b) => b.insertAdjacentHTML('afterbegin', ico(b.dataset.ic)));
setTrainSeg(state.lastSetup.trainSeg);
{
  const base = TAB_HOOKS.train;
  TAB_HOOKS.train = () => {
    setTrainSeg(state.lastSetup.trainSeg);
    base();
    drawPlanCard(); planFocus().then(drawPlanCard).catch(() => {});
    const set = (id, txt, hot) => { const el = $('#' + id); if (el) { el.textContent = txt; el.classList.toggle('hot', !!hot); } };
    set('hubCalc', state.calc.storm ? `Récord ${state.calc.storm}` : '');
    set('hubStory', state.storySeen ? '' : 'Nuevo', !state.storySeen);
    set('hubRelato', state.relatoSeen ? '' : 'Nuevo', !state.relatoSeen);
    set('hubBooks', state.booksSeen ? '' : 'Nuevo', !state.booksSeen);
    const bn = bookChaps().length, bd = bookDue().length; $('#hubLibposRow').classList.toggle('hidden', !bn); set('hubLibpos', bd ? `${bd} por repasar` : '', bd);
    set('hubStudies', STUDIES.length ? `${STUDIES.length} ${STUDIES.length === 1 ? 'estudio' : 'estudios'}` : '');
    loadLessons().then((L) => { const n = L.lessons.filter((l) => state.lessons[l.id]?.done).length; set('hubLessons', `${n} de ${L.lessons.length}`); }).catch(() => {});
  };
}

// ---------------------------------------------------------------- plan semanal y sesión de 10 minutos
// Cada semana (lunes a domingo, hora de Chile) el plan fija un foco con el diagnóstico de tus partidas
// y pide 5 sesiones. Una sesión mezcla tus errores pendientes, problemas del foco y dos desafíos.
const PLAN_GOAL = 5, SESS_MS = 10 * 60000;
const WEEK_DAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
function weekStart() {
  const x = new Date(todayKey() + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}
function weekDays(wk) { return [...Array(7)].map((_, i) => { const x = new Date(wk + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + i); return x.toISOString().slice(0, 10); }); }
function curPlan() {
  const wk = weekStart();
  if (!state.plan || state.plan.wk !== wk) { state.plan = { wk, focus: null, days: {} }; save(); }
  return state.plan;
}
let PLAN_BUSY = null;
async function planFocus() {
  const P = curPlan();
  if (P.focus && P.focus.length) return P.focus;
  if (P.checked && Date.now() - P.checked < 30 * 60000 && P.focus) return P.focus;
  PLAN_BUSY ||= (async () => {
    MIST_GAMES ||= await myGamesForMistakes().catch(() => []);
    const D = diagnose(MIST_GAMES);
    P.focus = D.games >= 3 && D.errors >= 3 ? D.list.slice(0, 2).map((b) => b.kind) : [];
    P.checked = Date.now(); save();
  })().finally(() => { PLAN_BUSY = null; });
  await PLAN_BUSY;
  return P.focus;
}
function drawPlanCard() {
  const el = $('#planCard'); if (!el) return;
  const P = curPlan(), days = weekDays(P.wk), today = todayKey();
  const n = days.filter((d) => P.days[d]).length, doneToday = !!P.days[today];
  const focus = (P.focus || []).filter((k) => MIST_PATTERNS[k]);
  const ftxt = focus.map((k) => MIST_PATTERNS[k].t.toLowerCase()).join(' y ');
  el.innerHTML = `<div class="plan">
    <div class="row between"><b class="plan-h">Tu plan de la semana</b><span class="small muted">${Math.min(n, PLAN_GOAL)} de ${PLAN_GOAL} sesiones</span></div>
    <div class="plandays" aria-label="Días con sesión esta semana">${days.map((d, i) => `<span class="${P.days[d] ? 'on' : ''}${d === today ? ' today' : ''}">${P.days[d] ? '✓' : WEEK_DAYS[i]}</span>`).join('')}</div>
    <div class="small planfocus">${focus.length ? `Foco: <b>${esc(ftxt)}</b>, según los errores de tus partidas.` : P.focus ? 'Foco: táctica general. Con 3 partidas tuyas analizadas, el plan se ajusta a tus errores.' : '<span class="muted">Revisando tus partidas…</span>'}</div>
    <button class="btn ${doneToday ? '' : 'primary'} big" id="planGo">${ico('timer')} ${doneToday ? 'Hacer otra sesión' : 'Sesión de hoy · 10 minutos'}</button>
    ${n >= PLAN_GOAL ? '<div class="small good" style="margin-top:6px">¡Cumpliste la meta de esta semana!</div>' : ''}
  </div>`;
  $('#planGo').onclick = () => { if (SESS) { clearInterval(sessTick); SESS = null; } $('#sessBody').innerHTML = ''; goTab('session'); };
}
// marca un error propio como corregido o pendiente (repetición espaciada); lo usan Mis errores y la sesión
function mistRecord(x, ok) {
  const s = (state.mist[x.key] ||= { tries: 0, ok: false, streak: 0 });
  s.tries++;
  if (ok) { s.ok = true; s.streak = (s.streak || 0) + 1; s.due = Date.now() + Math.min(30, 2 ** s.streak) * DAY; }
  else { s.ok = false; s.streak = 0; s.due = Date.now(); }
  save();
  window.dispatchEvent(new CustomEvent('jaque:mistake', { detail: { ok } }));
}
let SESS = null, sessTick = null;
async function buildSession() {
  const focus = await planFocus().catch(() => []);
  MIST_GAMES ||= await myGamesForMistakes().catch(() => []);
  const now = Date.now();
  const due = mistakesFrom(MIST_GAMES).filter((x) => { const s = state.mist[x.key]; return !s || !s.ok || (s.due && s.due <= now); })
    .sort(mistByCost).slice(0, 3);
  const ths = focus.length ? focus.flatMap((k) => MIST_PATTERNS[k].th) : ['fork', 'pin', 'hangingPiece', 'mateIn2', 'discoveredAttack', 'skewer', 'deflection'];
  const theme = [...Array(10 - due.length - 2)].map((_, i) => ({ kind: 'theme', th: ths[i % ths.length] }));
  // los errores propios se reparten entre los problemas del foco
  const items = [];
  theme.forEach((t, i) => { items.push(t); if (due[i]) items.push({ kind: 'mist', x: due[i] }); });
  return [...items, ...due.slice(theme.length).map((x) => ({ kind: 'mist', x })), { kind: 'hard' }, { kind: 'hard' }];
}
function sessLayout(title, clock = true) {
  pzClaim('#sessBody');
  $('#sessBody').innerHTML = `<div class="row between"><h2 style="margin:0">${title}</h2>${clock ? '<span class="bigclock" id="sessClock">10:00</span>' : ''}</div>
    <div class="muted small" id="pzInfo"></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    <div class="muted small center" id="pzSrc" style="margin-top:6px"></div>
    <div class="pzbar" id="pzBar"></div>`;
}
async function startSession() {
  clearInterval(sessTick); SESS = null; PZ = null;
  sessLayout('Sesión de hoy');
  pzMsg('<span class="muted">Preparando tu sesión…</span>');
  const items = await buildSession();
  const S = SESS = { items, i: 0, ok: 0, done: 0, start: Date.now(), end: Date.now() + SESS_MS, seen: new Set() };
  track('session_start', { n: items.length });
  sessTick = setInterval(() => {
    if (SESS !== S) return clearInterval(sessTick);
    const left = Math.max(0, S.end - Date.now()), el = $('#sessClock');
    if (el) { el.textContent = fmtClock(left).replace(/\.\d$/, ''); el.classList.toggle('low', left < 60000); }
    if (!left && !S.timeUp) { S.timeUp = true; if (!PZ || PZ.done) sessFinish(); else toast('Se acabó el tiempo: termina este problema'); }
  }, 500);
  sessNext();
}
async function sessNext() {
  const S = SESS; if (!S) return;
  if (S.i >= S.items.length || S.timeUp) return sessFinish();
  const it = S.items[S.i++];
  let p = null;
  if (it.kind === 'mist') p = it.x;
  else {
    pzMsg('<span class="muted">Buscando problema…</span>');
    const xs = await fetchPuzzles(it.kind === 'hard' ? { rating: pzRating().r + 200, count: 3, exclude: [...S.seen] } : { theme: it.th, count: 3, exclude: [...S.seen] }).catch(() => []);
    if (SESS !== S) return;
    p = xs.find((x) => !S.seen.has(x.id) && !state.pz.ids[x.id]) || xs.find((x) => !S.seen.has(x.id));
  }
  if (!p) return sessNext();
  S.seen.add(p.id);
  const label = it.kind === 'mist' ? 'Un error de tus partidas' : it.kind === 'hard' ? 'Desafío: sobre tu nivel' : 'Foco de la semana';
  $('#pzInfo').textContent = `${S.i} de ${S.items.length} · ${label}${it.kind === 'mist' ? '' : ` · problema ${p.r}`}`;
  $('#pzSrc').innerHTML = it.kind === 'mist' ? `${new Date(p.game.date).toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })} vs ${esc(p.game.opp?.name || '')} · jugaste <b>${fig(p.played)}</b>${mistCostTxt(p)}` : p.lichess ? 'De una partida real · Lichess' : '';
  startPuzzle(p, async (ok) => {
    if (SESS !== S) return;
    S.done++; if (ok) S.ok++;
    if (it.kind === 'mist') mistRecord(p, ok);
    else { if (p.lichess) $('#pzSrc').textContent = `Temas: ${p.src} · Lichess`; await recordPuzzle(p, ok); }
    if (S.done >= 5) sessMarkDay(S);
  });
  if (it.kind === 'mist') pzMsg(`${PZ.color === 'w' ? 'Juegas con blancas' : 'Juegas con negras'}: ¿cuál era la buena?`);
  PZ.renderBar = () => {
    const bar = $('#pzBar'); if (!bar || SESS !== S) return;
    const last = S.timeUp || S.i >= S.items.length;
    bar.innerHTML = PZ.done
      ? `<button class="btn primary" id="sessNx">${last ? 'Ver resumen' : 'Siguiente'}</button>${it.kind === 'mist' ? '<button class="btn" id="sessAna">Ver partida</button>' : ''}`
      : '<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver solución</button><button class="btn" id="sessStop">Terminar</button>';
    $('#sessNx') && ($('#sessNx').onclick = sessNext);
    $('#sessAna') && ($('#sessAna').onclick = () => { openAnalysis(p.game, 'mistakes'); A.ply = p.ply; gotoPly(p.ply); });
    $('#pzHint') && ($('#pzHint').onclick = pzHint);
    $('#pzSol') && ($('#pzSol').onclick = pzShowSolution);
    $('#sessStop') && ($('#sessStop').onclick = sessFinish);
  };
  PZ.renderBar();
}
function sessMarkDay(S) {
  const P = curPlan(), t = todayKey(), first = !P.days[t];
  P.days[t] = { n: Math.max(P.days[t]?.n || 0, S.done), ok: Math.max(P.days[t]?.ok || 0, S.ok) };
  save();
  if (first && !S.marked) { S.marked = true; window.dispatchEvent(new CustomEvent('jaque:session')); }
}
function sessFinish() {
  const S = SESS; if (!S) return;
  clearInterval(sessTick); SESS = null;
  if (PZ) { PZ.done = true; try { pzSync(PZ.lastUci); } catch {} }
  if (S.done >= 5) sessMarkDay(S);
  const P = curPlan(), n = weekDays(P.wk).filter((d) => P.days[d]).length;
  const mins = Math.max(1, Math.round((Date.now() - S.start) / 60000));
  track('session_done', { done: S.done, ok: S.ok, mins });
  $('#pzInfo').textContent = '';
  pzMsg(`<b>Sesión terminada:</b> ${S.ok} de ${S.done} correctos en ${mins} min.<br>${S.done >= 5
    ? `Llevas ${Math.min(n, PLAN_GOAL)} de ${PLAN_GOAL} sesiones esta semana.${n >= PLAN_GOAL ? ' ¡Meta cumplida!' : ''}`
    : 'Para que cuente en tu plan, resuelve al menos 5 problemas.'}`, S.ok >= S.done * 0.7 && S.done ? 'good' : '');
  $('#pzBar').innerHTML = '<button class="btn primary" id="sessBack">Volver a Entrenar</button><button class="btn" id="sessAgain">Otra sesión</button>';
  $('#sessBack').onclick = () => goTab('trainhub');
  $('#sessAgain').onclick = startSession;
}
TAB_HOOKS.session = () => {
  if (SESS && $('#sessBody #pzBoard')) return;   // volver a una sesión en curso
  startSession();
};

// ---------------------------------------------------------------- cálculo: contra el reloj y a ciegas
state.calc ||= { storm: 0, blind: 0 };
let CALC = null, calcTick = null;
function renderCalc() {
  if (CALC && CALC.running && $('#calcBody #pzBoard')) return;
  CALC = null; clearInterval(calcTick);
  $('#calcBody').innerHTML = `<h2>Cálculo</h2>
    <p class="muted small" style="margin-top:0">Velocidad y visualización. Estos modos no cambian tu rating de problemas.</p>
    <div class="hub">
      <button class="hubcard wide" data-calc="storm"><span class="hi">${ico('timer')}</span><b>Contra el reloj</b><small>3 minutos. Cada acierto sube la dificultad y cada error resta 10 segundos. ${state.calc.storm ? `Récord: ${state.calc.storm}` : 'Sin récord'}</small></button>
      <button class="hubcard wide" data-calc="blind"><span class="hi">${ico('eyeoff')}</span><b>Problemas a ciegas</b><small>Memoriza la posición. Después las piezas desaparecen y resuelves de memoria. ${state.calc.blind ? `Mejor racha: ${state.calc.blind}` : 'Sin récord'}</small></button>
      <button class="hubcard wide" data-calc="game"><span class="hi">${ico('bot')}</span><b>Partida a ciegas</b><small>Contra el bot, con tu nivel y tu reloj de siempre</small></button>
    </div>`;
  $('#calcBody').onclick = (e) => {
    const b = e.target.closest('[data-calc]'); if (!b) return;
    const k = b.dataset.calc;
    if (k === 'game') $('#blindBtn').click(); else if (k === 'storm') startStorm(); else startBlind();
  };
}
TAB_HOOKS.calc = renderCalc;
function calcLayout(title, extra = '') {
  pzClaim('#calcBody');
  $('#calcBody').onclick = null;
  $('#calcBody').innerHTML = `<div class="row between"><h2 style="margin:0">${title}</h2><span class="bigclock" id="calcClock"></span></div>
    <div class="muted small" id="pzInfo"></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    ${extra}
    <div class="pzbar" id="pzBar"></div>`;
}
function calcMenuBar(again) {
  $('#pzBar').innerHTML = '<button class="btn primary" id="calcAgain">Otra vez</button><button class="btn" id="calcMenu">Menú</button>';
  $('#calcAgain').onclick = again;
  $('#calcMenu').onclick = () => { CALC = null; renderCalc(); };
}
function startStorm() {
  clearInterval(calcTick);
  calcLayout('Contra el reloj');
  const C = CALC = { kind: 'storm', score: 0, miss: 0, end: Date.now() + 180000, running: true, seen: new Set(), r: Math.max(500, pzRating().r - 500), queue: [] };
  $('#pzBar').innerHTML = '<button class="btn" id="calcStop">Terminar</button>';
  $('#calcStop').onclick = () => stormEnd(C);
  calcTick = setInterval(() => {
    if (CALC !== C) return clearInterval(calcTick);
    const left = Math.max(0, C.end - Date.now());
    const el = $('#calcClock'); if (el) { el.textContent = fmtClock(left).replace(/\.\d$/, ''); el.classList.toggle('low', left < 30000); }
    if (!left) stormEnd(C);
  }, 200);
  stormNext(C);
}
const stormInfo = (C) => { $('#pzInfo').innerHTML = `<b>${C.score}</b> resueltos · ${C.miss} errores · nivel ${C.r}`; };
async function stormNext(C) {
  if (CALC !== C || !C.running) return;
  stormInfo(C);
  if (!C.queue.length) {
    pzMsg('<span class="muted">Buscando problema…</span>');
    C.queue = (await fetchPuzzles({ rating: C.r, count: 5, exclude: [...C.seen] }).catch(() => [])).filter((x) => !C.seen.has(x.id));
    if (CALC !== C || !C.running) return;
  }
  const p = C.queue.shift();
  if (!p) { pzMsg('No encontramos más problemas.', 'bad'); return stormEnd(C); }
  C.seen.add(p.id);
  if (C.queue.length < 2) fetchPuzzles({ rating: C.r + 120, count: 5, exclude: [...C.seen] }).then((xs) => { if (CALC === C) C.queue.push(...xs.filter((x) => !C.seen.has(x.id))); }).catch(() => {});
  startPuzzle({ ...p, delay: 250 }, (ok) => {
    if (CALC !== C || !C.running) return;
    if (ok) { C.score++; C.r += 60; beep(880, 0.05); } else { C.miss++; C.end -= 10000; }
    stormInfo(C);
    setTimeout(() => stormNext(C), ok ? 300 : 900);
  });
}
function stormEnd(C) {
  if (!C.running) return;
  C.running = false; clearInterval(calcTick);
  if (PZ) { PZ.done = true; try { pzSync(PZ.lastUci); } catch {} }
  const prev = state.calc.storm || 0, rec = C.score > prev;
  if (rec) { state.calc.storm = C.score; save(); }
  track('calc_storm', { score: C.score, miss: C.miss });
  $('#calcClock').textContent = '0:00';
  pzMsg(`${rec ? '¡Nuevo récord! ' : ''}<b>${C.score}</b> resueltos en 3 minutos, con ${C.miss} ${C.miss === 1 ? 'error' : 'errores'}.${rec ? '' : ` Tu récord es ${prev}.`}`, rec ? 'good' : '');
  calcMenuBar(startStorm);
}
function startBlind() {
  clearInterval(calcTick);
  calcLayout('Problemas a ciegas', '<div class="blindline" id="blindLine"></div>');
  CALC = { kind: 'blind', run: 0, running: true, seen: new Set() };
  blindNext(CALC);
}
async function blindNext(C) {
  if (CALC !== C) return;
  const el = $('#pzBoard'); el.classList.remove('blind');
  $('#blindLine').innerHTML = '';
  pzMsg('<span class="muted">Buscando problema…</span>');
  const xs = await fetchPuzzles({ rating: Math.max(500, pzRating().r - 350 + C.run * 40), count: 5, exclude: [...C.seen] }).catch(() => []);
  if (CALC !== C) return;
  const p0 = xs.filter((x) => !C.seen.has(x.id)).sort((a, b) => a.moves.length - b.moves.length)[0];
  if (!p0) { pzMsg('No encontramos problemas ahora. Intenta más tarde.', 'bad'); calcMenuBar(startBlind); return; }
  C.seen.add(p0.id);
  const mem = Math.max(4, 9 - Math.floor(C.run / 2)) * 1000;
  const log = [], peeks = { n: 0 };
  let t0 = Date.now();
  startPuzzle({ ...p0, delay: mem }, (ok) => {
    if (CALC !== C) return;
    el.classList.remove('blind');
    if (ok && !peeks.n) {
      C.run++;
      if (C.run > (state.calc.blind || 0)) { state.calc.blind = C.run; save(); }
      $('#pzInfo').innerHTML = `Racha: <b>${C.run}</b> · récord ${state.calc.blind}`;
      setTimeout(() => { if (CALC === C) blindNext(C); }, 1200);
    } else if (ok) {
      pzMsg('Resuelto, pero mirando: no suma a la racha.', '');
      $('#pzBar').innerHTML = '<button class="btn primary" id="blNext">Siguiente</button><button class="btn" id="calcMenu">Menú</button>';
      $('#blNext').onclick = () => blindNext(C); $('#calcMenu').onclick = () => { CALC = null; renderCalc(); };
    } else {
      track('calc_blind', { run: C.run });
      const run = C.run; C.run = 0;
      setTimeout(() => { if (CALC === C) { pzShowSolution(); pzMsg(`Se acabó la racha: <b>${run}</b>. Esta es la solución.`, 'bad'); calcMenuBar(startBlind); } }, 700);
    }
  });
  PZ.onMove = (m) => {
    log.push(m.san);
    if (log.length === 1) { el.classList.add('blind'); pzCg.set({ movable: { showDests: false } }); }
    const mine = log.length % 2 === 0;
    $('#blindLine').innerHTML = `Jugadas: ${log.map((s, i) => `<b class="${i % 2 ? 'me' : ''}">${fig(s)}</b>`).join(' ')}`;
    if (!mine && log.length > 1) pzMsg(`El rival responde <b>${fig(m.san)}</b>. Sigue de memoria.`);
    if (log.length === 1) pzMsg(`El rival jugó <b>${fig(m.san)}</b>. Encuentra la mejor respuesta de memoria.`);
  };
  pzCg.set({ movable: { showDests: true } });
  $('#pzInfo').innerHTML = `Racha: <b>${C.run}</b> · juegas con ${PZ.color === 'w' ? 'blancas' : 'negras'}`;
  const tick = setInterval(() => {
    if (CALC !== C || log.length) return clearInterval(tick);
    pzMsg(`Memoriza la posición: <b>${Math.ceil((mem - (Date.now() - t0)) / 1000)}</b> s`);
  }, 250);
  pzMsg(`Memoriza la posición: <b>${mem / 1000}</b> s`);
  $('#pzBar').innerHTML = '<button class="btn" id="blPeek">Mirar 2 s</button><button class="btn" id="calcMenu">Menú</button>';
  $('#blPeek').onclick = () => {
    if (!log.length || PZ.done) return;
    peeks.n++; el.classList.remove('blind');
    setTimeout(() => { if (CALC === C && PZ && !PZ.done) el.classList.add('blind'); }, 2000);
  };
  $('#calcMenu').onclick = () => { CALC = null; renderCalc(); };
  PZ.renderBar = () => {};
}

// ---------------------------------------------------------------- lecciones de conceptos
// Contenido propio en vendor/lessons.json: pasos con diagramas y ejercicios. Las jugadas de los ejercicios
// están verificadas con Stockfish (una sola buena, o todas las equivalentes en `alt`).
let LESSONS = null, LES = null, lesCg = null;
const loadLessons = () => (LESSONS ||= fetch('vendor/lessons.json').then((r) => r.json()));
state.lessons ||= {};
async function renderLessons() {
  LES = null;
  $('#lessonsBack').classList.remove('hidden');
  const L = await loadLessons();
  const done = L.lessons.filter((l) => state.lessons[l.id]?.done).length;
  $('#lessonsBody').innerHTML = `<h2>Lecciones</h2>
    <div class="muted small">${done} de ${L.lessons.length} terminadas. Cada lección explica una idea con diagramas y termina con dos ejercicios.</div>
    ${L.groups.map(([g, label]) => `<div class="list-title">${label}</div>` + L.lessons.filter((l) => l.g === g).map((l) => {
      const st = state.lessons[l.id];
      return `<button class="drill ${st?.done ? 'done' : ''}" data-les="${l.id}"><span class="dmark">${st?.done ? '✓' : L.lessons.indexOf(l) + 1}</span>
        <span class="dmain"><b>${esc(l.t)}</b><small>${esc(l.sub)}${st?.done ? ` · ${st.ok} de ${l.ex.length} ejercicios bien` : ''}</small></span></button>`;
    }).join('')).join('')}`;
  $('#lessonsBody').onclick = (e) => { const b = e.target.closest('[data-les]'); if (b) openLesson(L.lessons.find((l) => l.id === b.dataset.les)); };
}
TAB_HOOKS.lessons = () => { if (!LES || !$('#lessonsBody').innerHTML.trim()) renderLessons(); };
function openLesson(l) {
  $('#lessonsBack').classList.add('hidden');
  pzClaim('#lessonsBody');
  $('#lessonsBody').onclick = null;
  LES = { l, i: 0, ans: {} };
  track('lesson_open', { id: l.id });
  drawLesson();
}
const lesShapes = (s) => [...(s.ar || []).map((a) => ({ orig: a.slice(0, 2), dest: a.slice(2, 4), brush: 'green' })), ...(s.sq || []).map((q) => ({ orig: q, brush: 'blue' }))];
function drawLesson() {
  const { l, i } = LES, nS = l.steps.length, total = nS + l.ex.length;
  const body = $('#lessonsBody');
  if (i >= total) return lessonDone();
  const head = `<div class="row between"><button class="btn ghost small" id="lesList">‹ Lecciones</button><span class="muted small">${i < nS ? `Paso ${i + 1} de ${nS}` : `Ejercicio ${i - nS + 1} de ${l.ex.length}`}</span></div>
    <h2 style="margin:6px 0 6px">${esc(l.t)}</h2><div class="lesprog"><i style="width:${Math.round(((i + 1) / total) * 100)}%"></i></div>`;
  const view = (fen, shapes, or = 'white') => {
    lesCg = Chessground($('#lesBoard'), { fen, orientation: or, viewOnly: true, coordinates: true, animation: { duration: 200 }, drawable: { enabled: false, visible: true, autoShapes: shapes } });
  };
  if (i < nS) {
    const s = l.steps[i];
    body.innerHTML = head + `<div class="boardbox small"><div id="lesBoard" class="board"></div></div>
      <div class="lestext">${s.t}</div>
      <div class="pzbar"><button class="btn" id="lesPrev"${i ? '' : ' disabled'}>Anterior</button><button class="btn primary" id="lesNext">${i === nS - 1 ? 'Ir a los ejercicios' : 'Siguiente'}</button></div>`;
    view(s.fen, lesShapes(s));
    $('#lesPrev').onclick = () => { LES.i--; drawLesson(); };
    $('#lesNext').onclick = () => { LES.i++; drawLesson(); };
  } else {
    const k = i - nS, e = l.ex[k];
    if (e.moves) {
      body.innerHTML = head + `<div class="pzmsg" id="pzMsg"></div><div class="boardbox small"><div id="pzBoard" class="board"></div></div>
        <div class="lestext hidden" id="lesWhy"></div><div class="pzbar" id="pzBar"></div>`;
      pzCg = null;
      startPuzzle({ id: `les:${l.id}:${k}`, fen: e.fen, moves: e.moves, alt: e.alt, opp: false }, (ok) => { if (!(k in LES.ans)) LES.ans[k] = ok; });
      pzMsg(esc(e.t));
      PZ.renderBar = () => {
        if (!LES || LES.l !== l) return;
        if (PZ.done) { const w = $('#lesWhy'); w.innerHTML = `<b>${LES.ans[k] ? '¡Bien!' : 'La idea:'}</b> ${esc(e.ok)}`; w.classList.remove('hidden'); }
        $('#pzBar').innerHTML = PZ.done ? '<button class="btn primary" id="lesNext">Siguiente</button>'
          : '<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver solución</button>';
        $('#lesNext') && ($('#lesNext').onclick = () => { PZ = null; LES.i++; drawLesson(); });
        $('#pzHint') && ($('#pzHint').onclick = pzHint);
        $('#pzSol') && ($('#pzSol').onclick = pzShowSolution);
      };
      PZ.renderBar();
    } else {
      // las opciones se muestran en orden aleatorio
      const order = e.opts.map((_, j) => j).sort(() => Math.random() - 0.5);
      body.innerHTML = head + (e.fen ? '<div class="boardbox small"><div id="lesBoard" class="board"></div></div>' : '') +
        `<div class="lesq">${esc(e.q)}</div><div class="lesopts">${order.map((j) => `<button class="btn" data-opt="${j}">${esc(e.opts[j])}</button>`).join('')}</div>
        <div class="lestext hidden" id="lesWhy"></div><div class="pzbar"><button class="btn primary hidden" id="lesNext">Siguiente</button></div>`;
      if (e.fen) view(e.fen, []);
      $('.lesopts').onclick = (ev) => {
        const b = ev.target.closest('[data-opt]'); if (!b || (k in LES.ans)) return;
        const ok = +b.dataset.opt === e.a;
        LES.ans[k] = ok;
        b.classList.add(ok ? 'ok' : 'bad');
        if (!ok) $(`.lesopts [data-opt="${e.a}"]`).classList.add('ok');
        if (ok) { beep(660, 0.1, 'sine', 0.15); } else { beep(180, 0.12, 'square', 0.12); vibrate(40); }
        const w = $('#lesWhy'); w.innerHTML = `<b>${ok ? '¡Correcto!' : 'No es esa.'}</b> ${esc(e.why)}`; w.classList.remove('hidden');
        $('#lesNext').classList.remove('hidden');
      };
      $('#lesNext').onclick = () => { LES.i++; drawLesson(); };
    }
  }
  $('#lesList').onclick = () => { PZ = null; renderLessons(); };
}
async function lessonDone() {
  const { l } = LES, L = await loadLessons();
  const ok = Object.values(LES.ans).filter(Boolean).length;
  const prev = state.lessons[l.id];
  state.lessons[l.id] = { done: true, ok: Math.max(ok, prev?.ok || 0), at: Date.now() };
  save();
  track('lesson_done', { id: l.id, ok });
  const next = L.lessons[L.lessons.indexOf(l) + 1];
  $('#lessonsBody').innerHTML = `<div class="row between"><button class="btn ghost small" id="lesList">‹ Lecciones</button><span></span></div>
    <h2 style="margin:6px 0 6px">${esc(l.t)}</h2><div class="lesprog"><i style="width:100%"></i></div>
    <div class="card"><b>Lección terminada</b><div class="muted small">${ok} de ${l.ex.length} ejercicios bien al primer intento.</div></div>
    ${l.th && PZ_THEMES[l.th] ? `<button class="btn primary big" id="lesPractice">Practicar: problemas de ${esc(PZ_THEMES[l.th].toLowerCase())}</button>` : ''}
    ${next ? `<button class="btn big" id="lesNextL" style="margin-top:10px">Siguiente lección: ${esc(next.t)}</button>` : ''}
    <button class="btn ghost big" id="lesAgain" style="margin-top:10px">Repetir la lección</button>`;
  $('#lesList').onclick = renderLessons;
  $('#lesPractice') && ($('#lesPractice').onclick = () => { LES = null; goTab('puzzles'); pzSession('theme', l.th); });
  $('#lesNextL') && ($('#lesNextL').onclick = () => openLesson(next));
  $('#lesAgain').onclick = () => openLesson(l);
}

// ================================================================ Mis estudios
// Un estudio tiene capítulos; cada capítulo es un árbol de jugadas con variantes, comentarios y flechas.
// Nodo: { s: SAN, c?: comentario, sh?: [{o, d?, b}], ch: [hijos] }; ch[0] es la línea principal.
// Se guarda en el teléfono y, con cuenta, en la nube; un estudio público se puede ver con su link.
let STUDIES = (() => { const d = getSession('studies'); return Array.isArray(d) ? d : []; })();
let ST = null, stCg = null, stSaveT = null, STUDY_SYNC = 0;
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)));
const saveStudiesLocal = () => setSession('studies', STUDIES);
const stChap = () => ST.study.chapters[ST.ci];
function stNode(path = ST.path) { let n = stChap().root; for (const i of path) n = n.ch[i]; return n; }
function stChess(path = ST.path) {
  const c = new Chess(stChap().fen || undefined);
  let n = stChap().root; for (const i of path) { n = n.ch[i]; c.move(n.s); }
  return c;
}
const newChapter = (name, fen = null, root = { s: null, ch: [] }) => ({ name: name || 'Capítulo', fen, root });
async function syncStudies() {
  if (!loggedIn() || Date.now() - STUDY_SYNC < 20000) return;
  STUDY_SYNC = Date.now();
  let rows; try { rows = await rpc('my_studies'); } catch { return; }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = [];
  for (const s of STUDIES) {
    const r = byId.get(s.id);
    if (r) { byId.delete(s.id); const upd = Date.parse(r.updated_at); out.push(upd > (s.upd || 0) ? { id: r.id, title: r.title, chapters: r.data.chapters, pub: r.is_public, upd, cl: 1 } : s); }
    else if (s.cl) continue;   // estaba en la nube y se borró desde otro dispositivo
    else { out.push(s); stPush(s); }
  }
  for (const r of byId.values()) out.push({ id: r.id, title: r.title, chapters: r.data.chapters, pub: r.is_public, upd: Date.parse(r.updated_at), cl: 1 });
  STUDIES = out.sort((a, b) => (b.upd || 0) - (a.upd || 0));
  saveStudiesLocal();
}
async function stPush(s) {
  if (!loggedIn()) return;
  try {
    const ts = await rpc('save_study', { p_id: s.id, p_title: s.title, p_data: { chapters: s.chapters }, p_public: !!s.pub });
    s.upd = Date.parse(ts); s.cl = 1; saveStudiesLocal();
  } catch (err) { if (navigator.onLine) toast(errMsg(err), 3500); }
}
function stDirty(now) {
  const s = ST.study; s.upd = Date.now();
  saveStudiesLocal();
  clearTimeout(stSaveT);
  if (now) stPush(s); else stSaveT = setTimeout(() => stPush(s), 1500);
}
async function renderStudies() {
  if (ST && $('#stBoard')) return;
  ST = null;
  $('#studiesBack').classList.remove('hidden');
  drawStudyList();
  await syncStudies();
  if (!ST && $('#tab-studies').classList.contains('active')) drawStudyList();
}
TAB_HOOKS.studies = renderStudies;
function drawStudyList() {
  $('#studiesBody').innerHTML = `<h2>Mis estudios</h2>
    <p class="muted small" style="margin-top:0">Arma tus propios análisis: jugadas con variantes, comentarios y flechas, ordenados en capítulos. ${loggedIn() ? 'Se guardan en tu cuenta y puedes compartirlos con un link.' : 'Se guardan en este teléfono; con una cuenta quedan en la nube y los puedes compartir.'}</p>
    <div class="row gap"><button class="btn primary" id="stNew">${ico('plus')} Nuevo estudio</button><button class="btn" id="stImport">Importar PGN</button></div>
    <div id="stList" style="margin-top:12px">${STUDIES.length ? STUDIES.map((s) => `<button class="ccard" data-st="${s.id}"><div class="row between"><b>${esc(s.title)}</b>${s.pub ? '<span class="pill">Público</span>' : ''}</div>
      <div class="muted small">${s.chapters.length} ${s.chapters.length === 1 ? 'capítulo' : 'capítulos'} · ${fmtWhen(s.upd || Date.now())}</div></button>`).join('')
      : '<div class="empty">Todavía no tienes estudios. Crea uno para guardar una apertura, un final o el análisis de una partida.</div>'}</div>`;
  $('#stNew').onclick = () => stNewSheet();
  $('#stImport').onclick = () => stPgnSheet(null);
  $('#stList').onclick = (e) => { const b = e.target.closest('[data-st]'); if (b) openStudy(STUDIES.find((s) => s.id === b.dataset.st)); };
}
function stNewSheet() {
  openSheet(`<div class="sheethead"><b>Nuevo estudio</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <label class="lbl">Nombre</label><input id="stTitle" maxlength="80" placeholder="Por ejemplo: Mi Siciliana" autocomplete="off">
    <button class="btn primary big" id="stCreate" style="margin-top:12px">Crear</button>`, (box) => {
    const go = () => {
      const t = box.querySelector('#stTitle').value.trim() || 'Estudio sin nombre';
      const s = { id: newId(), title: t.slice(0, 80), chapters: [newChapter('Capítulo 1')], pub: false, upd: Date.now() };
      STUDIES.unshift(s); saveStudiesLocal(); closeSheet(); track('study_new');
      openStudy(s); stDirty(true);
    };
    box.querySelector('#stCreate').onclick = go;
    box.querySelector('#stTitle').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    setTimeout(() => box.querySelector('#stTitle').focus(), 50);
  });
}
// pegar un PGN: crea un estudio nuevo (study = null) o agrega capítulos al abierto
function stPgnSheet(study) {
  openSheet(`<div class="sheethead"><b>${study ? 'Agregar capítulos desde PGN' : 'Importar PGN'}</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <p class="small muted" style="margin-top:0">Pega una o varias partidas. Se conservan las variantes, los comentarios y las flechas (como los exporta Lichess). Cada partida queda como un capítulo.</p>
    <textarea id="stPgn" rows="8" placeholder="1. e4 e5 2. Nf3 (2. f4 exf4) Nc6 {Defiende el peón}"></textarea>
    <div class="small lgerr" id="stPgnErr" role="alert"></div>
    <button class="btn primary big" id="stPgnGo" style="margin-top:10px">Importar</button>`, (box) => {
    box.querySelector('#stPgnGo').onclick = () => {
      const txt = box.querySelector('#stPgn').value;
      const chs = parsePgnChapters(txt);
      if (!chs.length) { box.querySelector('#stPgnErr').textContent = 'No encontramos jugadas válidas en ese texto.'; return; }
      closeSheet();
      if (study) { study.chapters.push(...chs.slice(0, 64 - study.chapters.length)); ST.ci = study.chapters.length - 1; ST.path = []; stDirty(true); stDraw(); toast(`${chs.length} ${chs.length === 1 ? 'capítulo agregado' : 'capítulos agregados'}`); return; }
      const s = { id: newId(), title: (chs[0].study || chs[0].name || 'Estudio importado').slice(0, 80), chapters: chs.slice(0, 64), pub: false, upd: Date.now() };
      STUDIES.unshift(s); saveStudiesLocal(); track('study_import', { n: chs.length });
      openStudy(s); stDirty(true);
    };
  });
}
// ================================================================ Mis libros
// El lector (PDF, diagramas y tablero) está en js/libros.js y se descarga solo al entrar. Las posiciones que guardas
// son capítulos de un estudio «Libro: …», así que se sincronizan con la cuenta como cualquier estudio.
// Campos extra del capítulo: bk (huella del PDF), pg (página), best (jugada del motor), srs { s, due }.
const bookChaps = () => STUDIES.flatMap((s) => s.chapters.filter((c) => c.bk && c.fen).map((c) => ({ s, c, bk: c.bk, pg: c.pg, fen: c.fen })));
const bookDue = () => { const now = Date.now(); return bookChaps().filter(({ c }) => !c.srs || c.srs.due <= now); };
function bookTouch(s) { s.upd = Date.now(); saveStudiesLocal(); return stPush(s); }
async function bookSave({ bk, titulo, pg, fen, best }) {
  await syncStudies();   // si se agregó algo desde otro dispositivo, no pisarlo
  let s = STUDIES.find((x) => x.chapters.length < 64 && x.chapters.some((c) => c.bk === bk));
  if (!s) {
    if (STUDIES.length >= 100) { toast('Llegaste al máximo de 100 estudios. Elimina alguno para guardar este libro.', 4000); return false; }
    s = { id: newId(), title: `Libro: ${titulo}`.slice(0, 80), chapters: [], pub: false, upd: Date.now() }; STUDIES.unshift(s);
  }
  const n = bookChaps().filter((x) => x.bk === bk && x.pg === pg).length;
  s.chapters.push({ ...newChapter(`Página ${pg}${n ? ` · ${n + 1}` : ''}`, fen), bk, pg, ...(best ? { best } : {}) });
  track('book_save'); bookTouch(s);
  return true;
}
async function bookDelete(p) {
  await syncStudies();
  const s = STUDIES.find((x) => x.id === p.s.id), i = s ? s.chapters.findIndex((c) => c.bk === p.bk && c.pg === p.pg && c.fen === p.fen) : -1;
  if (i < 0) return;
  s.chapters.splice(i, 1);
  if (s.chapters.length) return void bookTouch(s);
  STUDIES = STUDIES.filter((x) => x !== s); saveStudiesLocal();
  if (loggedIn() && s.cl) rpc('delete_study', { p_id: s.id }).catch(() => {});
}
async function bookRename(bk, name) {
  await syncStudies();
  for (const s of STUDIES) if (s.title.startsWith('Libro: ') && s.chapters.some((c) => c.bk === bk)) { s.title = `Libro: ${name}`.slice(0, 80); bookTouch(s); }
}
let LIBROS = null;
async function renderBooks() {
  if (!state.booksSeen) { state.booksSeen = 1; save(); }
  try {
    if (!$('#librosCss')) document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" id="librosCss" href="libros.css">');
    if (!LIBROS) $('#booksBody').innerHTML = '<h2>Mis libros</h2><div class="muted">Cargando el lector…</div>';
    LIBROS ||= await import('./libros.js');
  } catch { $('#booksBody').innerHTML = '<h2>Mis libros</h2><div class="empty">No pudimos cargar el lector. Revisa tu conexión y vuelve a entrar.</div>'; return; }
  const ctx = { Chessground, ico, esc, fig, toast, show, dests, moveSound, winPct, track, motor: getAnaEngine,
    guardadas: bookChaps, guardar: bookSave, borrar: bookDelete, renombrar: bookRename, volver: () => { show('home'); goTab('books'); } };
  await LIBROS.abrirLista(ctx);
  syncStudies().then(() => { if ($('#tab-books').classList.contains('active') && $('#home').classList.contains('active')) LIBROS.abrirLista(ctx); });
}
TAB_HOOKS.books = renderBooks;

// ---- repaso de las posiciones guardadas (Entrenar): buscas la jugada y Stockfish la comprueba
async function renderLibpos() {
  PZ = null; drawLibpos();
  await syncStudies();
  if ($('#tab-libpos').classList.contains('active') && !$('#libposBody #pzBoard')) drawLibpos();
}
TAB_HOOKS.libpos = renderLibpos;
function drawLibpos() {
  PZ = null; $('#libposBack').classList.remove('hidden');
  const all = bookChaps(), due = bookDue(), by = new Map();
  for (const x of all) (by.get(x.s) || by.set(x.s, []).get(x.s)).push(x);
  $('#libposBody').innerHTML = `<h2 style="margin-bottom:2px">Posiciones de tus libros</h2>
    <p class="muted small" style="margin-top:0">Los diagramas que guardaste en Mis libros. Encuentra la mejor jugada; vuelven cada vez más espaciados.</p>
    ${all.length ? `<div class="pzstats"><div><b>${due.length}</b><span>para repasar</span></div><div><b>${all.filter(({ c }) => c.srs?.s).length}</b><span>aprendidas</span></div><div><b>${all.length}</b><span>en total</span></div></div>
    ${due.length ? `<button class="btn primary big" id="lpGo">Repasar ${Math.min(due.length, 10)}</button>` : '<div class="empty">Nada pendiente por hoy. ¡Bien!</div>'}
    <div class="clines" style="margin-top:16px">${[...by].map(([s, xs], i) => { const d = xs.filter((x) => due.some((y) => y.c === x.c)).length;
      return `<div class="cline"><div style="flex:1;min-width:0"><b>${esc(s.title.replace(/^Libro: /, ''))}</b><div class="muted small">${xs.length} ${xs.length === 1 ? 'posición' : 'posiciones'}${d ? ` · ${d} por repasar` : ''}</div></div><div class="cbtns"><button class="btn small" data-lp="${i}">Practicar</button></div></div>`; }).join('')}</div>`
    : '<div class="empty">Aún no guardas posiciones.</div><button class="btn primary big" data-open="books">Abrir un libro</button>'}`;
  const mix = (xs) => xs.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  $('#lpGo') && ($('#lpGo').onclick = () => libposSession(mix(due).slice(0, 10)));
  const groups = [...by.values()];
  $$('#libposBody [data-lp]').forEach((b) => (b.onclick = () => { const xs = groups[+b.dataset.lp], d = xs.filter((x) => due.some((y) => y.c === x.c)); libposSession(mix(d.length ? d : xs).slice(0, 10)); }));
}
function libposSession(items) {
  let i = 0, okN = 0;
  $('#libposBack').classList.add('hidden');
  pzClaim('#libposBody');
  $('#libposBody').innerHTML = `<div class="row between"><h2 style="margin:0">Posiciones de tus libros</h2><span class="muted small" id="pzInfo"></span></div>
    <div class="pzmsg" id="pzMsg"></div>
    <div class="boardbox small"><div id="pzBoard" class="board"></div></div>
    <div class="muted small center" id="pzSrc" style="margin-top:6px"></div>
    <div class="pzbar" id="pzBar"></div>`;
  const stop = () => drawLibpos();
  const next = async () => {
    if (i >= items.length) {
      track('book_session', { n: items.length, ok: okN });
      $('#pzMsg').innerHTML = `Listo: ${okN} de ${items.length} a la primera.`; $('#pzMsg').className = 'pzmsg good';
      $('#pzBar').innerHTML = '<button class="btn primary" id="lpBack">Volver</button>'; $('#lpBack').onclick = stop; return;
    }
    const x = items[i++], c = x.c, k = i;
    PZ = null; $('#pzInfo').textContent = `${i} / ${items.length}`;
    $('#pzSrc').textContent = `${x.s.title.replace(/^Libro: /, '')} · página ${x.pg}`;
    const side = new Chess(c.fen).turn();
    pzBoard().set({ fen: c.fen, orientation: colorName(side), turnColor: colorName(side), lastMove: undefined, check: false, movable: { color: undefined, dests: new Map() }, drawable: { autoShapes: [] } });
    $('#pzBar').innerHTML = '<button class="btn" id="lpStop">Terminar</button>'; $('#lpStop').onclick = stop;
    const vivo = () => i === k && $('#libposBody #pzBoard') && !PZ;
    if (!c.best) {
      pzMsg('<span class="muted">Preparando la posición…</span>');
      try { c.best = (await getAnaEngine().search(c.fen, 'go depth 18 movetime 2500')).best; }
      catch { if (vivo()) pzMsg('No pudimos usar el motor. Revisa tu conexión y vuelve a entrar.', 'bad'); return; }
      if (!vivo()) return;
    }
    if (!c.best) return next();   // sin jugadas legales: no hay nada que buscar
    startPuzzle({ id: 'libro', key: 'libro|' + c.fen, fen: c.fen, moves: [c.best], mist: true }, (ok) => {
      if (ok) okN++;
      const n = ok ? (c.srs?.s || 0) + 1 : 0;
      c.srs = { s: n, due: ok ? Date.now() + SRS_DAYS[Math.min(n, SRS_DAYS.length) - 1] * DAY : Date.now() };
      const s = STUDIES.find((y) => y.id === x.s.id), o = s?.chapters.find((y) => y.bk === c.bk && y.pg === c.pg && y.fen === c.fen);
      if (o) { o.srs = c.srs; o.best = c.best; bookTouch(s); }
    });
    PZ.renderBar = () => {
      $('#pzBar').innerHTML = PZ.done ? `<button class="btn primary" id="lpNext">${i >= items.length ? 'Terminar' : 'Siguiente'}</button><button class="btn" id="lpSt">Abrir en Mis estudios</button>`
        : '<button class="btn" id="pzHint">Pista</button><button class="btn" id="pzSol">Ver solución</button><button class="btn" id="lpStop">Salir</button>';
      $('#lpNext') && ($('#lpNext').onclick = next);
      $('#lpSt') && ($('#lpSt').onclick = () => { const s = STUDIES.find((y) => y.id === x.s.id); if (!s) return; ST = null; $('#studiesBody').innerHTML = ''; goTab('studies'); openStudy(s); const ci = s.chapters.findIndex((y) => y.fen === c.fen); if (ci > 0) { ST.ci = ci; ST.path = []; stDraw(); } });
      $('#pzHint') && ($('#pzHint').onclick = pzHint);
      $('#pzSol') && ($('#pzSol').onclick = pzShowSolution);
      $('#lpStop') && ($('#lpStop').onclick = stop);
    };
    PZ.renderBar();
  };
  next();
}
// ---- PGN con variantes y comentarios
const PGN_COL = { G: 'green', R: 'red', Y: 'yellow', B: 'blue' }, COL_PGN = { green: 'G', red: 'R', yellow: 'Y', blue: 'B' };
function parsePgnChapters(text) {
  const games = String(text || '').replace(/\r/g, '').split(/\n\s*\n(?=\s*\[)/);
  return games.map(parsePgnOne).filter(Boolean);
}
function parsePgnOne(txt) {
  const hdr = {};
  txt = txt.replace(/^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm, (_, k, v) => { hdr[k] = v.replace(/\\(.)/g, '$1'); return ''; });
  const fen = hdr.FEN || null;
  let c0; try { c0 = new Chess(fen || undefined); } catch { return null; }
  const root = { s: null, ch: [] };
  let cur = { parent: root, chess: c0, prevParent: null, prevChess: null, skip: false };
  const stack = [];
  let any = false, m;
  const addComment = (node, raw) => {
    let t = raw;
    const sh = [];
    t = t.replace(/\[%cal\s+([^\]]*)\]/g, (_, xs) => { for (const a of xs.split(',')) { const q = a.trim(); if (/^[GRYB][a-h][1-8][a-h][1-8]$/.test(q)) sh.push({ o: q.slice(1, 3), d: q.slice(3, 5), b: PGN_COL[q[0]] }); } return ''; });
    t = t.replace(/\[%csl\s+([^\]]*)\]/g, (_, xs) => { for (const a of xs.split(',')) { const q = a.trim(); if (/^[GRYB][a-h][1-8]$/.test(q)) sh.push({ o: q.slice(1, 3), b: PGN_COL[q[0]] }); } return ''; });
    t = t.replace(/\[%[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    if (t) node.c = ((node.c ? node.c + ' ' : '') + t).slice(0, 2000);
    if (sh.length) node.sh = [...(node.sh || []), ...sh].slice(0, 40);
  };
  const re = /\{([^}]*)\}|;[^\n]*|(\()|(\))|(\$\d+)|([^\s{}();]+)/g;
  while ((m = re.exec(txt))) {
    if (m[1] !== undefined) { if (!cur.skip) addComment(cur.parent, m[1]); continue; }
    if (m[2]) {
      stack.push(cur);
      cur = cur.prevParent && !cur.skip ? { parent: cur.prevParent, chess: new Chess(cur.prevChess.fen()), prevParent: null, prevChess: null, skip: false } : { skip: true };
      continue;
    }
    if (m[3]) { if (stack.length) cur = stack.pop(); continue; }
    if (m[4] || cur.skip) continue;
    let tok = m[5].replace(/^\d+\.+/, '');
    if (!tok || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok) || !/^[a-hKQRBNO0]/.test(tok)) continue;
    tok = tok.replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O').replace(/[!?]+$/, '');
    const before = new Chess(cur.chess.fen());
    let mv = null; try { mv = cur.chess.move(tok); } catch {}
    if (!mv) { cur.skip = true; continue; }
    let node = cur.parent.ch.find((x) => x.s === mv.san);
    if (!node) { node = { s: mv.san, ch: [] }; cur.parent.ch.push(node); }
    cur.prevParent = cur.parent; cur.prevChess = before; cur.parent = node; any = true;
  }
  if (!any && !fen) return null;
  const ev = hdr.Event && hdr.Event !== '?' ? hdr.Event : '';
  const name = hdr.ChapterName || (ev.includes(': ') ? ev.split(': ').slice(1).join(': ') : '') || (hdr.White && hdr.Black && hdr.White !== '?' ? `${hdr.White} – ${hdr.Black}` : '') || ev || 'Capítulo';
  const ch = newChapter(name.slice(0, 80), fen, root);
  if (ev.includes(': ')) ch.study = ev.split(': ')[0];
  return ch;
}
function stPgn(st, ci) {
  const chap = st.chapters[ci], c0 = new Chess(chap.fen || undefined);
  const ply0 = (c0.moveNumber() - 1) * 2 + (c0.turn() === 'b' ? 1 : 0);
  const cm = (n) => {
    const sh = n.sh || [];
    const cal = sh.filter((s) => s.d).map((s) => (COL_PGN[s.b] || 'G') + s.o + s.d), csl = sh.filter((s) => !s.d).map((s) => (COL_PGN[s.b] || 'G') + s.o);
    const t = [(n.c || '').replace(/[{}]/g, ''), csl.length ? `[%csl ${csl.join(',')}]` : '', cal.length ? `[%cal ${cal.join(',')}]` : ''].filter(Boolean).join(' ');
    return t ? ` {${t}}` : '';
  };
  const mv = (n, ply, force) => `${ply % 2 === 0 ? `${ply / 2 + 1}. ` : force ? `${Math.floor(ply / 2) + 1}... ` : ''}${n.s}${cm(n)}`;
  const line = (parent, ply, force) => {
    const out = [];
    let node = parent, f = force;
    while (node.ch.length) {
      const main = node.ch[0];
      out.push(mv(main, ply, f)); f = !!main.c;
      for (let k = 1; k < node.ch.length; k++) { out.push(`(${[mv(node.ch[k], ply, true), line(node.ch[k], ply + 1, !!node.ch[k].c)].filter(Boolean).join(' ')})`); f = true; }
      node = main; ply++;
    }
    return out.join(' ');
  };
  const h = [['Event', `${st.title}: ${chap.name}`], ['Site', 'AndesChess'], ['Result', '*'], ['ChapterName', chap.name]];
  if (chap.fen) h.push(['SetUp', '1'], ['FEN', chap.fen]);
  return h.map(([k, v]) => `[${k} "${String(v).replace(/["\\]/g, '\\$&')}"]`).join('\n') + '\n\n' + [cm(chap.root).trim(), line(chap.root, ply0, true), '*'].filter(Boolean).join(' ') + '\n';
}
// ---- editor / visor
function openStudy(s, ro = false, author = null) {
  if (!s) return;
  $('#studiesBack').classList.add('hidden');
  ST = { study: s, ci: 0, path: [], ro, author, orient: 'white' };
  track('study_open', { ro });
  $('#studiesBody').onclick = null;
  $('#studiesBody').innerHTML = `<div class="row between"><button class="btn ghost small" id="stBack">‹ ${ro ? 'Estudiar' : 'Mis estudios'}</button><button class="btn small" id="stMore">Opciones</button></div>
    <h2 id="stTitleH" style="margin:6px 0 2px"></h2>
    <div class="muted small" id="stAuthor"></div>
    <select id="stChap" aria-label="Capítulo" style="margin:8px 0"></select>
    <div class="boardbox small"><div id="stBoard" class="board"></div></div>
    <div class="row gap stnav"><button class="btn" data-stn="first" aria-label="Inicio">${ico('first')}</button><button class="btn" data-stn="prev" aria-label="Anterior">${ico('prev')}</button><button class="btn" data-stn="next" aria-label="Siguiente">${ico('next')}</button><button class="btn" data-stn="last" aria-label="Final">${ico('last')}</button><button class="btn" data-stn="flip" aria-label="Girar tablero">${ico('flip')}</button></div>
    <div class="stmoves" id="stMoves"></div>
    ${ro ? '<div class="stcomment ro" id="stCommentRo"></div>' : `<label class="lbl" for="stComment" id="stCommentL">Comentario</label><textarea id="stComment" rows="3" maxlength="2000" placeholder="Escribe una idea sobre esta jugada"></textarea>
    <div class="muted small">Mueve las piezas para agregar jugadas; si juegas otra desde una jugada anterior, se crea una variante. Mantén presionado y arrastra en el tablero para dibujar flechas.</div>`}`;
  stCg = Chessground($('#stBoard'), {
    animation: { duration: 180 }, highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: (o, d) => stUserMove(o, d) } },
    draggable: { showGhost: true },
    drawable: { enabled: !ro, visible: true, eraseOnClick: false, onChange: (shapes) => { if (!ST || ST.ro) return; const n = stNode(); n.sh = shapes.slice(0, 40).map((x) => ({ o: x.orig, ...(x.dest ? { d: x.dest } : {}), b: x.brush })); if (!n.sh.length) delete n.sh; stDirty(); } },
  });
  $('#stBack').onclick = () => { if (ro) { ST = null; goTab('study'); } else { ST = null; renderStudies(); } };
  $('#stMore').onclick = stMenu;
  $('#stChap').onchange = (e) => { ST.ci = +e.target.value; ST.path = []; stDraw(); };
  $$('[data-stn]').forEach((b) => (b.onclick = () => stNav(b.dataset.stn)));
  $('#stMoves').onclick = (e) => { const x = e.target.closest('[data-p]'); if (!x) return; ST.path = x.dataset.p === '' ? [] : x.dataset.p.split('.').map(Number); stDraw(); };
  if (!ro) $('#stComment').oninput = (e) => { const n = stNode(), v = e.target.value.slice(0, 2000); if (v.trim()) n.c = v; else delete n.c; stDirty(); clearTimeout(stDraw._t); stDraw._t = setTimeout(stDrawMoves, 400); };
  stDraw();
}
function stNav(k) {
  if (k === 'flip') { ST.orient = ST.orient === 'white' ? 'black' : 'white'; return stDraw(); }
  if (k === 'first') ST.path = [];
  if (k === 'prev') ST.path = ST.path.slice(0, -1);
  if (k === 'next') { if (stNode().ch.length) ST.path = [...ST.path, 0]; }
  if (k === 'last') { let n = stNode(); const p = [...ST.path]; while (n.ch.length) { p.push(0); n = n.ch[0]; } ST.path = p; }
  stDraw();
}
function stUserMove(from, to) {
  if (!ST || ST.ro) return;
  const c = stChess(), piece = c.get(from);
  const play = (promo) => {
    let m; try { m = c.move({ from, to, promotion: promo }); } catch { stDraw(); return; }
    moveSound(m, c);
    const n = stNode();
    let k = n.ch.findIndex((x) => x.s === m.san);
    if (k < 0) {
      if (JSON.stringify(ST.study.chapters).length > 280000) { toast('El estudio llegó a su tamaño máximo: crea otro'); stDraw(); return; }
      n.ch.push({ s: m.san, ch: [] }); k = n.ch.length - 1; stDirty();
    }
    ST.path = [...ST.path, k]; stDraw();
  };
  if (piece && piece.type === 'p' && (to[1] === '8' || to[1] === '1')) {
    openSheet(`<div class="sheethead"><b>Coronar</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
      <div class="row gap">${['q', 'r', 'b', 'n'].map((p) => `<button class="btn big" data-pr="${p}">${GLYPH[p]}</button>`).join('')}</div>`, (box) => {
      box.onclick = (e) => { const b = e.target.closest('[data-pr]'); if (b) { closeSheet(); play(b.dataset.pr); } if (e.target.closest('[data-close]')) stDraw(); };
    });
    return;
  }
  play(undefined);
}
function stDrawMoves() {
  const chap = stChap(), c0 = new Chess(chap.fen || undefined);
  const ply0 = (c0.moveNumber() - 1) * 2 + (c0.turn() === 'b' ? 1 : 0);
  const cur = ST.path.join('.');
  const mv = (n, path, ply, force) => {
    const p = path.join('.');
    const num = ply % 2 === 0 ? `${ply / 2 + 1}.` : force ? `${Math.floor(ply / 2) + 1}…` : '';
    return `<span class="stm${p === cur ? ' cur' : ''}" data-p="${p}">${num ? `<i>${num}</i>` : ''}${fig(esc(n.s))}</span>${n.c ? `<span class="stc">${esc(n.c)}</span>` : ''}`;
  };
  const line = (parent, path, ply, force) => {
    let s = '', node = parent, p = path, f = force;
    while (node.ch.length) {
      const main = node.ch[0];
      s += mv(main, [...p, 0], ply, f); f = !!main.c;
      for (let k = 1; k < node.ch.length; k++) { s += `<span class="stvar">(${mv(node.ch[k], [...p, k], ply, true)}${line(node.ch[k], [...p, k], ply + 1, !!node.ch[k].c)})</span>`; f = true; }
      node = main; p = [...p, 0]; ply++;
    }
    return s;
  };
  const html = line(chap.root, [], ply0, true);
  $('#stMoves').innerHTML = `<span class="stm start${cur === '' ? ' cur' : ''}" data-p="">Inicio</span>${chap.root.c ? `<span class="stc">${esc(chap.root.c)}</span>` : ''}` +
    (html || `<span class="muted small">${ST.ro ? 'Este capítulo no tiene jugadas.' : ' Mueve las piezas para agregar jugadas.'}</span>`);
  $('#stMoves .stm.cur')?.scrollIntoView?.({ block: 'nearest' });
}
function stDraw() {
  if (!ST) return;
  const s = ST.study, chap = stChap();
  $('#stTitleH').textContent = s.title;
  $('#stAuthor').textContent = ST.ro ? `Estudio compartido${ST.author ? ` por @${ST.author}` : ''} · solo lectura` : s.pub ? 'Público: cualquiera con el link lo puede ver' : '';
  $('#stChap').innerHTML = s.chapters.map((x, i) => `<option value="${i}"${i === ST.ci ? ' selected' : ''}>${i + 1}. ${esc(x.name)}</option>`).join('');
  $('#stChap').classList.toggle('hidden', s.chapters.length < 2 && !!ST.ro);
  let c; try { c = stChess(); } catch { ST.path = []; c = stChess(); }
  const n = stNode(), h = c.history({ verbose: true }), last = h.at(-1);
  stCg.set({
    fen: c.fen(), orientation: ST.orient, turnColor: colorName(c.turn()),
    lastMove: last ? [last.from, last.to] : undefined, check: c.isCheck() ? colorName(c.turn()) : false,
    movable: { color: ST.ro ? undefined : colorName(c.turn()), dests: ST.ro ? new Map() : dests(c) },
  });
  stCg.setShapes((n.sh || []).map((x) => ({ orig: x.o, ...(x.d ? { dest: x.d } : {}), brush: x.b || 'green' })));
  if (ST.ro) { const el = $('#stCommentRo'); el.textContent = n.c || ''; el.classList.toggle('hidden', !n.c); }
  else {
    const ta = $('#stComment');
    if (document.activeElement !== ta) ta.value = n.c || '';
    $('#stCommentL').textContent = ST.path.length ? `Comentario de ${Math.floor((stPly0() + ST.path.length - 1) / 2) + 1}${(stPly0() + ST.path.length - 1) % 2 ? '…' : '.'} ${n.s}` : 'Introducción del capítulo';
  }
  stDrawMoves();
}
function stPly0() { const c0 = new Chess(stChap().fen || undefined); return (c0.moveNumber() - 1) * 2 + (c0.turn() === 'b' ? 1 : 0); }
function stMenu() {
  const s = ST.study, isVar = ST.path.length && ST.path.at(-1) > 0, ro = ST.ro;
  const item = (k, t, cls = '') => `<button class="btn ${cls}" data-sm="${k}" style="width:100%;margin-top:8px">${t}</button>`;
  openSheet(`<div class="sheethead"><b>${esc(s.title)}</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    ${ro ? item('copy', 'Guardar una copia en mis estudios', 'primary') : ''}
    ${item('analyze', 'Analizar esta línea con el motor')}
    ${ro ? '' : `${ST.path.length ? item('del', 'Borrar desde esta jugada') : ''}${isVar ? item('promote', 'Convertir en línea principal') : ''}
      <div class="list-title">Capítulos</div>${item('newch', 'Nuevo capítulo')}${item('pgnch', 'Agregar capítulos desde PGN')}${item('rench', 'Renombrar este capítulo')}${s.chapters.length > 1 ? item('delch', 'Eliminar este capítulo') : ''}
      <div class="list-title">Estudio</div>${item('share', s.pub ? 'Compartir link (es público)' : 'Compartir con un link')}${s.pub ? item('private', 'Volver a privado') : ''}${item('rename', 'Renombrar el estudio')}`}
    ${item('pgn', 'Copiar PGN del capítulo')}${item('pgnall', 'Descargar PGN del estudio')}
    ${ro ? '' : item('delst', 'Eliminar el estudio', 'danger')}`, (box) => {
    box.onclick = async (e) => {
      const b = e.target.closest('[data-sm]'); if (!b) return;
      const k = b.dataset.sm; closeSheet();
      if (k === 'analyze') {
        const c = stChess(), sans = c.history();
        if (!sans.length) { toast('Avanza a una jugada para analizar la línea'); return; }
        openAnalysis({ id: 'st-' + Date.now(), sans, startFen: stChap().fen || undefined, myColor: ST.orient === 'white' ? 'w' : 'b', names: { w: 'Blancas', b: 'Negras' }, opp: { name: s.title }, date: Date.now(), pgn: c.pgn() }, 'studies');
      }
      if (k === 'del') { const p = ST.path.slice(0, -1); stNode(p).ch.splice(ST.path.at(-1), 1); ST.path = p; stDirty(); stDraw(); }
      if (k === 'promote') { const p = ST.path.slice(0, -1), par = stNode(p), i = ST.path.at(-1); const [x] = par.ch.splice(i, 1); par.ch.unshift(x); ST.path = [...p, 0]; stDirty(); stDraw(); }
      if (k === 'newch') stChapterSheet();
      if (k === 'pgnch') stPgnSheet(s);
      if (k === 'rench') stRenameSheet('Nombre del capítulo', stChap().name, (v) => { stChap().name = v; });
      if (k === 'rename') stRenameSheet('Nombre del estudio', s.title, (v) => { s.title = v; });
      if (k === 'delch' && confirm(`¿Eliminar el capítulo «${stChap().name}»?`)) { s.chapters.splice(ST.ci, 1); ST.ci = Math.max(0, ST.ci - 1); ST.path = []; stDirty(true); stDraw(); }
      if (k === 'delst' && confirm(`¿Eliminar el estudio «${s.title}»? No se puede deshacer.`)) {
        STUDIES = STUDIES.filter((x) => x !== s); saveStudiesLocal(); clearTimeout(stSaveT);
        if (loggedIn() && s.cl) rpc('delete_study', { p_id: s.id }).catch(() => {});
        ST = null; renderStudies(); toast('Estudio eliminado');
      }
      if (k === 'share' || k === 'private') {
        if (!loggedIn()) { toast('Para compartir un estudio necesitas una cuenta', 3200); return; }
        s.pub = k === 'share'; clearTimeout(stSaveT); s.upd = Date.now(); saveStudiesLocal();
        await stPush(s); stDraw();
        if (k === 'private') { toast('Ahora el estudio es privado'); return; }
        const url = APP_URL + '?estudio=' + s.id, text = `Mira mi estudio «${s.title}» en AndesChess`;
        track('study_share');
        try { if (navigator.share) { await navigator.share({ title: 'AndesChess', text, url }); return; } } catch (err) { if (err && err.name === 'AbortError') return; }
        await navigator.clipboard.writeText(url).catch(() => {}); toast('Link copiado. Quien lo abra podrá ver el estudio, no editarlo.', 3500);
      }
      if (k === 'pgn') { await navigator.clipboard.writeText(stPgn(s, ST.ci)).catch(() => {}); toast('PGN copiado'); }
      if (k === 'pgnall') downloadText(s.chapters.map((_, i) => stPgn(s, i)).join('\n'), `${s.title.replace(/[^\wáéíóúñÁÉÍÓÚÑ]+/g, '_').slice(0, 40) || 'estudio'}.pgn`);
      if (k === 'copy') {
        const cp = { id: newId(), title: s.title.slice(0, 80), chapters: JSON.parse(JSON.stringify(s.chapters)), pub: false, upd: Date.now() };
        STUDIES.unshift(cp); saveStudiesLocal(); if (loggedIn()) stPush(cp);
        toast('Copia guardada en Mis estudios'); openStudy(cp);
      }
    };
  });
}
function stRenameSheet(label, cur, set) {
  openSheet(`<div class="sheethead"><b>${label}</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <input id="stRen" maxlength="80" autocomplete="off"><button class="btn primary big" id="stRenGo" style="margin-top:12px">Guardar</button>`, (box) => {
    const inp = box.querySelector('#stRen'); inp.value = cur;
    const go = () => { const v = inp.value.trim(); if (!v) return; set(v.slice(0, 80)); closeSheet(); stDirty(true); stDraw(); };
    box.querySelector('#stRenGo').onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    setTimeout(() => inp.select(), 50);
  });
}
function stChapterSheet() {
  const s = ST.study;
  if (s.chapters.length >= 64) { toast('Un estudio puede tener hasta 64 capítulos'); return; }
  openSheet(`<div class="sheethead"><b>Nuevo capítulo</b><button class="btn ghost small" data-close aria-label="Cerrar">✕</button></div>
    <label class="lbl">Nombre</label><input id="chName" maxlength="80" value="Capítulo ${s.chapters.length + 1}" autocomplete="off">
    <label class="lbl">Posición inicial</label>
    <div class="seg" id="chFrom"><button data-v="start">Inicial</button><button data-v="here">La actual</button><button data-v="fen">FEN</button></div>
    <textarea id="chFen" rows="2" class="hidden" placeholder="Pega un FEN"></textarea>
    <div class="small lgerr" id="chErr" role="alert"></div>
    <button class="btn primary big" id="chGo" style="margin-top:12px">Crear capítulo</button>`, (box) => {
    let from = 'start';
    bindSeg(box.querySelector('#chFrom'), from, (v) => { from = v; box.querySelector('#chFen').classList.toggle('hidden', v !== 'fen'); });
    box.querySelector('#chGo').onclick = () => {
      let fen = null;
      if (from === 'here') { fen = stChess().fen(); if (fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w')) fen = null; }
      if (from === 'fen') { fen = box.querySelector('#chFen').value.trim(); try { new Chess(fen); } catch { box.querySelector('#chErr').textContent = 'Ese FEN no es válido.'; return; } }
      s.chapters.push(newChapter(box.querySelector('#chName').value.trim().slice(0, 80) || `Capítulo ${s.chapters.length + 1}`, fen));
      ST.ci = s.chapters.length - 1; ST.path = []; closeSheet(); stDirty(true); stDraw();
    };
  });
}
// abrir un estudio compartido (?estudio=<id>)
async function openSharedStudy(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  const mine = STUDIES.find((s) => s.id === id);
  goTab('studies');
  if (mine) { openStudy(mine); return; }
  $('#studiesBody').innerHTML = '<h2>Estudio</h2><div class="muted">Cargando…</div>';
  let r = null; try { r = await rpc('get_study', { p_id: id }); } catch {}
  if (!r) { $('#studiesBody').innerHTML = '<h2>Estudio</h2><div class="empty">Este estudio no existe o su autor lo dejó privado.</div>'; return; }
  const s = { id: r.id, title: r.title, chapters: r.data.chapters, pub: r.is_public, upd: Date.parse(r.updated_at), cl: 1 };
  if (r.mine) { STUDIES.unshift(s); saveStudiesLocal(); openStudy(s); return; }
  openStudy(s, true, r.author);
}

// ================================================================ arranque
async function boot() {
  renderHome();
  await initCloud();
  setTimeout(logVisit, 1500);
  onAuthChange(async () => {
    if (loggedIn()) {
      await refreshProfile().catch(() => {}); syncTime(); startInbox();
      // nivel elegido antes de crear la cuenta: aplicarlo si la cuenta aún no tiene partidas
      if (state.startLevel && cloud.profile && !(cloud.profile.on_games + cloud.profile.bot_games + cloud.profile.pz_g)) {
        rpc('set_start_level', { p_level: state.startLevel }).then((p) => { cloud.profile = p; renderChips(); }).catch(() => {});
      }
      const inv = localStorage.getItem('jaque.pendingInv');
      if (inv) acceptInvite(inv);
    } else stopInbox();
    renderHome();
    askUsername();
  });
  renderHome();
  if (loggedIn()) startInbox();

  const qs = new URLSearchParams(location.search);
  const m = location.hash.match(/j=([A-Za-z0-9]{6})/);
  const clean = () => {
    const keep = new URLSearchParams(location.search);
    for (const k of ['code']) keep.delete(k);
    const q = keep.toString();
    history.replaceState(null, '', location.pathname + (q ? '?' + q : ''));
  };
  if (m) { clean(); joinCode(m[1]); return; }
  const invq = qs.get('inv');
  if (invq && /^[A-Za-z0-9]{6}$/.test(invq)) {
    const keep = new URLSearchParams(location.search); keep.delete('inv');
    history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
    localStorage.setItem('jaque.pendingInv', invq.toUpperCase());
    showInvite(invq.toUpperCase());
    return;
  }
  const pendInv = localStorage.getItem('jaque.pendingInv');
  if (pendInv && loggedIn()) acceptInvite(pendInv);
  setTimeout(maybeOnboard, 600);
  const pend = sessionStorage.getItem('jaque.pendingJoin');
  if (pend && loggedIn()) { sessionStorage.removeItem('jaque.pendingJoin'); joinCode(pend); return; }
  if (location.search.includes('code=')) clean(); // vuelta del login de Google
  // desde una notificación
  const tourq = qs.get('tour');
  if (tourq && loggedIn()) setTimeout(() => openTournament(tourq), 300);
  const uq = qs.get('u');
  if (uq) {
    const keep = new URLSearchParams(location.search); keep.delete('u');
    history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
    setTimeout(() => openProfile(uq), 200);
  }
  const dq = qs.get('dm');
  if (dq) {
    const keep = new URLSearchParams(location.search); keep.delete('dm');
    history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
    if (loggedIn()) setTimeout(async () => { try { const u = await rpc('user_profile', { p_username: dq }); if (u) openDM(u.id, u.username); } catch {} }, 300);
  }
  const eq = qs.get('estudio');
  if (eq) {
    const keep = new URLSearchParams(location.search); keep.delete('estudio');
    history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
    setTimeout(() => openSharedStudy(eq), 200);
  }
  const gq = qs.get('game'), tq = qs.get('tab');
  if (gq || tq || tourq) {
    const keep = new URLSearchParams(location.search); keep.delete('game'); keep.delete('tab'); keep.delete('tour');
    history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
    if (gq && loggedIn()) openOnlineGame(gq); else if (tq) goTab(tq);
  }
}
function startInbox() { stopInbox(); inbox = watchInbox(refreshInbox); refreshInbox(); startDMs(); syncExt(true); rpc('touch_day').catch(() => {}); refreshMyDay(); }
function stopInbox() { if (inbox) { inbox.stop(); inbox = null; } stopDMs(); FR_INC = 0; setBadge('#onlineBadge', 0); setBadge('#friendsBadge', 0); }
boot();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});


// iOS 26 Safari: al cerrar el teclado el visor queda corrido y la barra inferior se esconde tras la barra del navegador.
// Se recalcula la posición con visualViewport y la barra se oculta mientras se escribe.
(() => {
  const vv = window.visualViewport; if (!vv) return;
  const root = document.documentElement;
  const typingEl = (el) => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|color|file)$/.test(el.type)));
  const fix = () => {
    const typing = typingEl(document.activeElement);
    document.body.classList.toggle('typing', typing);
    const gap = typing ? 0 : Math.round(window.innerHeight - vv.height - vv.offsetTop);
    root.style.setProperty('--vv-gap', (gap > 0 && gap < 200 ? gap : 0) + 'px');
  };
  vv.addEventListener('resize', fix); vv.addEventListener('scroll', fix);
  document.addEventListener('focusin', fix);
  document.addEventListener('focusout', () => setTimeout(() => {
    if (!typingEl(document.activeElement)) window.scrollTo(window.scrollX, window.scrollY);
    fix(); setTimeout(fix, 350);
  }, 60));
  window.addEventListener('pageshow', fix);
  fix();
})();

// resumen junto al botón Jugar (siempre visible abajo)
// Primera hoja: elegir modo y luego desplegar «Contra el computador»
$$('#playHub [data-ic]').forEach((b) => b.insertAdjacentHTML('afterbegin', ico(b.dataset.ic)));
const isDesktop = () => matchMedia('(min-width:1000px) and (min-height:560px)').matches;
function toggleBotSetup(open) {
  const box = $('#botSetup'), btn = $('#pcBtn');
  const show = isDesktop() ? true : (open === undefined ? box.classList.contains('hidden') : open);
  box.classList.toggle('hidden', !show);
  btn.classList.toggle('on', show); btn.setAttribute('aria-expanded', show);
  if (show && !isDesktop()) setTimeout(() => $('#startBot')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
}
$('#pcBtn').onclick = () => { if (!isDesktop()) toggleBotSetup(); };
// peón flotante del Inicio: lleva a «Jugar» (online y contra el computador)
$('#pawnFab').onclick = () => goTab('online');
// «Más formas de jugar»: dos jugadores, variantes y a ciegas quedan plegados para no abrumar al empezar
function toggleMorePlay(open) {
  const box = $('#morePlay'), btn = $('#morePlayBtn');
  const show = open === undefined ? box.classList.contains('hidden') : open;
  box.classList.toggle('hidden', !show); btn.classList.toggle('on', show); btn.setAttribute('aria-expanded', show);
  state.lastSetup.morePlay = show; save();
}
$('#morePlayBtn').onclick = () => toggleMorePlay();
if (state.lastSetup.morePlay) toggleMorePlay(true);
// tablero decorativo de la pantalla Jugar (solo PC), orientado a tu color elegido
let playCg = null;
function renderPlayBoard() {
  if (!isDesktop()) return;
  const el = $('#playBoard'); if (!el) return;
  const orient = state.lastSetup.color === 'b' ? 'black' : 'white';
  if (!playCg) playCg = Chessground(el, { viewOnly: true, coordinates: false, drawable: { enabled: false }, orientation: orient });
  playCg.set({ fen: 'start', orientation: orient });
  requestAnimationFrame(() => { try { playCg.redrawAll(); } catch {} });
}
$('#colorSeg').addEventListener('click', () => setTimeout(renderPlayBoard, 0));
function fmtWhen(ts) {
  const diff = Date.now() - ts;
  const h = diff / 3.6e6;
  if (h < 1) return 'hace un rato';
  if (h < 24) return `hace ${Math.round(h)} h`;
  const d = Math.round(h / 24);
  if (d === 1) return 'ayer';
  if (d < 7) return `hace ${d} días`;
  return new Date(ts).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
}
// Inicio como hub: contenido real y accionable. No inventa nada: cada sección
// aparece solo si hay datos (pendientes de hoy / una última partida).
function renderPlayExtras() {
  const now = Date.now();
  const today = $('#playToday'); const last = $('#playLast');
  if (!today || !last) return;
  drawMissions(today);

  const g = state.games.find((x) => !x.practice && x.date) || null;
  if (g) {
    const rc = resultCode(g);
    const word = { W: 'Ganaste', L: 'Perdiste', D: 'Tablas' }[rc];
    const who = g.mode === 'local' ? `${esc(g.names.w)} – ${esc(g.names.b)}`
      : `${word} vs ${esc(g.opp?.name || 'rival')}${g.opp?.rating ? ' (' + g.opp.rating + ')' : ''}`;
    last.classList.remove('hidden');
    last.innerHTML = `<div class="hub-h">Tu última partida</div>
      <button class="trow mini lastgame" id="lastGameRow"><div class="hres ${rc}">${{ W: 'G', L: 'P', D: '½' }[rc]}</div><span class="tbody"><span class="tt2">${who}</span><span class="tsub">${tcLabel(g.tc)} · ${fmtWhen(g.date)}</span></span><span class="ts chev" aria-hidden="true">›</span></button>`;
    $('#lastGameRow').onclick = () => openAnalysis(g, 'home');
  } else { last.classList.add('hidden'); last.innerHTML = ''; }
}
TAB_HOOKS.play = () => renderPlayExtras();
if (isDesktop()) { toggleBotSetup(true); renderPlayBoard(); }
matchMedia('(min-width:1000px) and (min-height:560px)').addEventListener?.('change', () => { toggleBotSetup(isDesktop()); renderPlayBoard(); });

// íconos de controles fijos (en vez de símbolos de texto)
(() => {
  const nav = { first: ['first', 'Primera jugada'], prev: ['prev', 'Jugada anterior'], next: ['next', 'Jugada siguiente'], last: ['last', 'Última jugada'] };
  $$('[data-nav]').forEach((b) => { const n = nav[b.dataset.nav]; if (n) { b.innerHTML = ico(n[0]); b.setAttribute('aria-label', n[1]); } });
  const fh = $('#fromHere'); if (fh) fh.innerHTML = `${ico('tri')}<span>Seguir desde esta posición contra el bot</span>`;
  const pk = $('#peekBtn'); if (pk) pk.innerHTML = `${ico('eye')}<span>Mirar</span>`;
  const sb = $('#spectBadge'); if (sb) sb.innerHTML = `${ico('eye')}<span>Estás mirando esta partida en vivo</span>`;
})();
