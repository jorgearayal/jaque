// Capa de nube: Supabase (login con Google, RPC, tiempo real).
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const qs = new URLSearchParams(location.search);
// Solo en desarrollo local: ?sb=<url>&jwt=<token>&poll=1 para probar contra un backend de prueba.
const TEST = isLocal && qs.get('sb') ? { url: qs.get('sb'), jwt: qs.get('jwt'), poll: qs.get('poll') === '1' } : null;

const url = TEST ? TEST.url : SUPABASE_URL;
const key = TEST ? 'test-anon-key' : SUPABASE_KEY;

export const cloud = {
  enabled: !!(url && key && window.supabase),
  client: null,
  user: null,
  profile: null,
  offset: 0,        // ms: hora servidor - hora local
  listeners: new Set(),
};

function decodeJwt(t) {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; }
}

export async function initCloud() {
  if (!cloud.enabled) return;
  if (TEST) {
    cloud.client = window.supabase.createClient(url, key, { accessToken: async () => TEST.jwt });
    const c = decodeJwt(TEST.jwt);
    cloud.user = c ? { id: c.sub, email: c.email } : null;
  } else {
    cloud.client = window.supabase.createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
    });
    const { data } = await cloud.client.auth.getSession();
    cloud.user = data.session ? data.session.user : null;
    cloud.client.auth.onAuthStateChange((_ev, session) => {
      const prev = cloud.user && cloud.user.id;
      cloud.user = session ? session.user : null;
      if ((cloud.user && cloud.user.id) !== prev) { cloud.profile = null; emit(); }
    });
  }
  if (cloud.user) { await refreshProfile().catch(() => {}); syncTime(); }
}

function emit() { for (const fn of cloud.listeners) try { fn(); } catch (e) { console.error(e); } }
export function onAuthChange(fn) { cloud.listeners.add(fn); }

export function loggedIn() { return !!(cloud.enabled && cloud.user); }

export async function signInGoogle() {
  const redirectTo = location.origin + location.pathname;
  const { error } = await cloud.client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
  if (error) throw error;
}
// Entrar con correo: se envía un código de 6 dígitos (sin contraseña)
export async function sendEmailCode(email) {
  const { error } = await cloud.client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw error;
}
export async function verifyEmailCode(email, token) {
  const { error } = await cloud.client.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
}
export async function signOut() {
  if (!TEST) await cloud.client.auth.signOut();
  cloud.user = null; cloud.profile = null; emit();
}

export async function rpc(name, args = {}) {
  const { data, error } = await cloud.client.rpc(name, args);
  if (error) {
    const e = new Error(error.message || 'Error de servidor');
    e.code = error.code;
    // P000x = mensajes propios del servidor (esperados); el resto se registra
    if (!/^P000/.test(error.code || '') && window.jqReport) window.jqReport(new Error(`rpc ${name}: ${error.message}`), { code: error.code });
    throw e;
  }
  return data;
}

// Llama una Edge Function de Supabase y devuelve su JSON (o lanza un Error con el mensaje del servidor).
export async function callFn(name, body) {
  if (TEST) {
    const r = await fetch(`${url}/functions/v1/${name}`, { method: 'POST', headers: { Authorization: 'Bearer ' + TEST.jwt, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || 'Error de servidor'); e.code = j.code; throw e; }
    return j;
  }
  const { data, error } = await cloud.client.functions.invoke(name, { body });
  if (error) {
    let msg = error.message, code;
    let status;
    try { status = error.context.status; const j = await error.context.json(); msg = j.message || msg; code = j.code; } catch {}
    if ((!status || status >= 500) && window.jqReport) window.jqReport(new Error(`fn ${name}: ${msg}`), { status, code });
    const e = new Error(msg); e.code = code; throw e;
  }
  return data;
}

// ---- notificaciones push
function b64ToBytes(b64) {
  const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
export function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
export async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  return sub ? 'on' : 'off';
}
export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('No diste permiso para notificaciones');
  const reg = await navigator.serviceWorker.ready;
  const r = await fetch(`${url}/functions/v1/notificar`, { headers: { apikey: key } });
  const { publicKey } = await r.json();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  const j = sub.toJSON();
  await rpc('save_push_sub', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
}
export async function disablePush() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  if (sub) { try { await rpc('delete_push_sub', { p_endpoint: sub.endpoint }); } catch {} await sub.unsubscribe(); }
}
// aviso al otro jugador (no bloquea ni muestra errores)
export function notify(type, extra) { callFn('notificar', { type, ...extra }).catch(() => {}); }

export async function deleteAccount() {
  await rpc('delete_my_account');
  if (!TEST) { try { await cloud.client.auth.signOut(); } catch {} }
  cloud.user = null; cloud.profile = null;
  for (const fn of cloud.listeners) try { fn(); } catch {}
}

export async function refreshProfile() {
  cloud.profile = await rpc('my_profile');
  return cloud.profile;
}

export async function syncTime() {
  try {
    const t0 = Date.now();
    const st = await rpc('server_time');
    const t1 = Date.now();
    cloud.offset = Date.parse(st) - (t0 + t1) / 2;
  } catch {}
}
// convierte una marca de tiempo del servidor a hora local (ms)
export const serverToLocal = (ts) => Date.parse(ts) - cloud.offset;

// ---------------------------------------------------------------- tiempo real
// La base envía mensajes ("broadcast") a canales privados: game:<id> (jugadas y chat) y user:<id>
// (bandeja y mensajes directos). Un solo canal por tema, compartido por todos los que lo escuchan.
// Mientras el canal está conectado se consulta al servidor solo de vez en cuando, como respaldo;
// si se corta, se consulta seguido hasta que vuelva, y al reconectar se pide el estado al tiro.
const RT = new Map();   // tema → { ch, live, handlers: Map(evento → Set), onUp: Set }
function rtSub(topic, event, fn, onUp) {
  let t = RT.get(topic);
  if (!t) {
    t = { ch: null, live: false, handlers: new Map(), onUp: new Set() };
    RT.set(topic, t);
    if (!TEST) {
      t.ch = cloud.client.channel(topic, { config: { private: true } });
      for (const ev of ['row', 'chat', 'inbox', 'dm']) {
        t.ch.on('broadcast', { event: ev }, (m) => (t.handlers.get(ev) || []).forEach((f) => { try { f(m.payload); } catch (e) { console.error(e); } }));
      }
      t.ch.subscribe((status) => {
        const was = t.live;
        t.live = status === 'SUBSCRIBED';
        if (t.live && !was) t.onUp.forEach((f) => f());   // conectó o reconectó: ponerse al día
      });
    }
  }
  if (!t.handlers.has(event)) t.handlers.set(event, new Set());
  t.handlers.get(event).add(fn);
  if (onUp) t.onUp.add(onUp);
  return {
    live: () => !!t.live,
    off() {
      t.handlers.get(event).delete(fn);
      if (onUp) t.onUp.delete(onUp);
      if ([...t.handlers.values()].every((h) => !h.size)) { if (t.ch) cloud.client.removeChannel(t.ch); RT.delete(topic); }
    },
  };
}
// consulta de respaldo: rápida si no hay tiempo real, lenta si lo hay
function backupPoll(fn, fastMs, slowMs, sub) {
  let stopped = false, tm = null;
  const loop = async () => {
    if (stopped) return;
    if (!document.hidden) await fn();
    if (!stopped) tm = setTimeout(loop, TEST && TEST.poll ? 1000 : sub.live() ? slowMs : fastMs);
  };
  tm = setTimeout(loop, TEST && TEST.poll ? 1000 : fastMs);
  return () => { stopped = true; clearTimeout(tm); };
}

// Suscripción a una partida: tiempo real + consulta periódica de respaldo.
export function watchGame(id, onRow, pollMs) {
  let last = null, stopped = false;
  const deliver = (row) => {
    if (!row || stopped) return;
    const key = row.updated_at + '|' + (row.sans ? row.sans.length : 0) + '|' + row.status + '|' + row.draw_offer + '|' + row.rematch_offer + '|' + row.rematch_game;
    if (key === last) return;
    last = key; onRow(row);
  };
  const poll = async () => { try { deliver(await rpc('get_game', { p_id: id })); } catch {} };
  const sub = rtSub('game:' + id, 'row', deliver, poll);
  const stopPoll = backupPoll(poll, pollMs || 5000, 30000, sub);
  const vis = () => { if (!document.hidden) poll(); };
  document.addEventListener('visibilitychange', vis);
  return {
    seed(row) { deliver(row); },
    refresh: poll,
    stop() { stopped = true; stopPoll(); document.removeEventListener('visibilitychange', vis); sub.off(); },
  };
}

// Chat de una partida: mensajes nuevos en vivo (y sondeo de respaldo)
export function watchChat(gameId, onMsgs) {
  let lastId = 0, stopped = false;
  const take = (rows) => {
    const fresh = (rows || []).filter((r) => r.id > lastId).sort((a, b) => a.id - b.id);
    if (!fresh.length || stopped) return;
    lastId = fresh.at(-1).id; onMsgs(fresh);
  };
  const poll = async () => { try { take(await rpc('get_chat', { p_game: gameId, p_after: lastId })); } catch {} };
  const sub = rtSub('game:' + gameId, 'chat', (m) => take([m]), poll);
  poll();
  const stopPoll = backupPoll(poll, 10000, 60000, sub);
  return { refresh: poll, stop() { stopped = true; stopPoll(); sub.off(); } };
}

// Bandeja: desafíos, amistades y partidas propias. Avisa cuando algo cambia.
export function watchInbox(onChange) {
  const me = cloud.user.id;
  let t = null;
  const fire = () => { clearTimeout(t); t = setTimeout(onChange, 250); };
  const sub = rtSub('user:' + me, 'inbox', fire, fire);
  const stopPoll = backupPoll(onChange, 30000, 120000, sub);
  const vis = () => { if (!document.hidden) onChange(); };
  document.addEventListener('visibilitychange', vis);
  return { stop() { clearTimeout(t); stopPoll(); document.removeEventListener('visibilitychange', vis); sub.off(); } };
}

// Comunidad · Noticias: invoca la edge function que alimenta las noticias desde RSS.
// La función se auto-limita (solo busca en los feeds si lo guardado tiene más de 2 h).
export async function fetchNews() {
  const { data, error } = await cloud.client.functions.invoke('news_fetch', { body: {} });
  if (error) throw error;
  return (data && data.items) || [];
}

// Comunidad: push al dueño del contenido cuando comentan tu publicación o responden tu tema.
export function notifyComm(type, id) { callFn('notificar_comunidad', { type, id }).catch(() => {}); }

// Mensajes directos: avisa cuando llega o se envía un mensaje en cualquiera de mis conversaciones
// (canal privado del usuario + sondeo de respaldo).
export function watchDMs(onMsg) {
  const sub = rtSub('user:' + cloud.user.id, 'dm', (m) => onMsg(m), () => onMsg(null));
  const stopPoll = backupPoll(() => onMsg(null), 30000, 120000, sub);
  return { stop() { stopPoll(); sub.off(); } };
}
