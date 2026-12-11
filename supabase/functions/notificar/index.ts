// Edge Function «notificar»: notificaciones push (Web Push) de AndesChess.
// GET  → devuelve la clave pública VAPID (las claves se generan aquí la primera vez y se guardan
//        en la tabla app_secrets, que solo puede leer el servidor).
// POST → { type, id } envía un aviso: 'challenge' | 'start' | 'friend' | 'tournament' (a los invitados) | 'dm' (mensaje directo).
//        Las llamadas internas (desde «jugar») usan el encabezado x-internal y type 'move';
//        los recordatorios diarios llegan desde la base con el encabezado x-cron y type 'reminders'.
// Desplegar con «Verify JWT» desactivado: la sesión se verifica abajo.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const APP = 'https://andeschess.cl/';

let keys: { publicKey: string; privateKey: string } | null = null;
async function vapid() {
  if (keys) return keys;
  const read = async () => {
    const { data } = await admin.from('app_secrets').select('k, v').in('k', ['vapid_public', 'vapid_private']);
    const m = Object.fromEntries((data || []).map((r: { k: string; v: string }) => [r.k, r.v]));
    return m.vapid_public && m.vapid_private ? { publicKey: m.vapid_public, privateKey: m.vapid_private } : null;
  };
  keys = await read();
  if (!keys) {
    const k = webpush.generateVAPIDKeys();
    await admin.from('app_secrets').upsert([{ k: 'vapid_public', v: k.publicKey }, { k: 'vapid_private', v: k.privateKey }], { onConflict: 'k', ignoreDuplicates: true });
    keys = await read();
  }
  webpush.setVapidDetails('https://andeschess.cl', keys!.publicKey, keys!.privateKey);
  return keys!;
}

async function username(id: string) {
  const { data } = await admin.from('profiles').select('username').eq('id', id).single();
  return data ? '@' + data.username : 'Alguien';
}
const tcLabel = (tc: string) => (tc?.startsWith('corr-') ? `${tc.slice(5)} día(s) por jugada` : tc === 'none' ? 'sin reloj' : tc);

async function sendTo(userId: string, payload: Record<string, string>) {
  await vapid();
  const { data: subs } = await admin.from('push_subs').select('endpoint, p256dh, auth').eq('user_id', userId);
  let sent = 0;
  for (const s of subs || []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600 * 24 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from('push_subs').delete().eq('endpoint', s.endpoint); // suscripción vencida
    }
  }
  return sent;
}

// Evita el acoso por avisos: cada aviso (tag) se envía una sola vez por remitente y destinatario,
// y como máximo 12 avisos por hora entre el mismo par de usuarios.
async function allowed(sender: string, receiver: string, tag: string) {
  const since = new Date(Date.now() - 3600 * 1000).toISOString();
  const { count } = await admin.from('push_log').select('tag', { count: 'exact', head: true })
    .eq('sender', sender).eq('receiver', receiver).gte('created_at', since);
  if ((count ?? 0) >= 12) return false;
  const { data, error } = await admin.from('push_log').upsert({ sender, receiver, tag }, { onConflict: 'sender,receiver,tag', ignoreDuplicates: true }).select('tag');
  return !error && (data?.length ?? 0) > 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    if (req.method === 'GET') return json({ publicKey: (await vapid()).publicKey });
    if (req.method !== 'POST') return json({ message: 'Método no permitido' }, 405);
    const body = await req.json();
    const internal = req.headers.get('x-internal') === SERVICE_KEY;

    // recordatorios de racha: los envía la base cada hora (pg_cron + pg_net) con un secreto propio
    if (body.type === 'reminders') {
      const { data: s } = await admin.from('app_secrets').select('v').eq('k', 'cron_secret').single();
      if (!s?.v || req.headers.get('x-cron') !== s.v) return json({ message: 'No autorizado' }, 401);
      let sent = 0;
      for (const r of (body.list || []).slice(0, 2000)) {
        const n = Number(r.streak) || 0;
        sent += await sendTo(r.user, n > 0
          ? { title: `🔥 Tu racha de ${n} ${n === 1 ? 'día' : 'días'} se corta hoy`, body: 'Un problema basta para mantenerla.', url: APP + '?tab=puzzles', tag: 'reminder' }
          : { title: '♟️ Tu problema del día te espera', body: 'Resuélvelo y empieza una racha.', url: APP + '?tab=puzzles', tag: 'reminder' });
      }
      return json({ sent });
    }
    if (internal && body.type === 'move') {
      const who = await username(body.from);
      const n = await sendTo(body.to, { title: body.finished ? 'Partida terminada' : 'Te toca jugar', body: `${who} jugó ${body.san}`, url: APP + '?game=' + body.game, tag: 'game-' + body.game });
      return json({ sent: n });
    }

    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await admin.auth.getUser(token);
    if (!auth?.user) return json({ message: 'Sesión inválida' }, 401);
    const me = auth.user.id;
    const who = await username(me);

    if (body.type === 'challenge') {
      const { data: c } = await admin.from('challenges').select('from_id, to_id, tc, status').eq('id', body.id).single();
      if (!c || c.from_id !== me || !c.to_id || c.status !== 'open') return json({ sent: 0 });
      if (!(await allowed(me, c.to_id, 'challenge-' + body.id))) return json({ sent: 0 });
      return json({ sent: await sendTo(c.to_id, { title: 'Nuevo desafío', body: `${who} te desafía (${tcLabel(c.tc)})`, url: APP + '?tab=online', tag: 'challenge-' + body.id }) });
    }
    if (body.type === 'start') {
      const { data: g } = await admin.from('games').select('white, black, tc, status, created_at').eq('id', body.id).single();
      if (!g || (g.white !== me && g.black !== me) || g.status !== 'active') return json({ sent: 0 });
      const other = g.white === me ? g.black : g.white;
      if (!(await allowed(me, other, 'start-' + body.id))) return json({ sent: 0 });
      return json({ sent: await sendTo(other, { title: '¡Partida lista!', body: `${who} aceptó tu desafío (${tcLabel(g.tc)})`, url: APP + '?game=' + body.id, tag: 'game-' + body.id }) });
    }
    if (body.type === 'friend') {
      const uname = String(body.username || '').replace(/[\\%_]/g, (c) => '\\' + c);
      const { data: p } = await admin.from('profiles').select('id').ilike('username', uname).single();
      if (!p) return json({ sent: 0 });
      const other = p.id as string;
      const [a, b] = me < other ? [me, other] : [other, me];
      const { data: f } = await admin.from('friendships').select('status, requested_by').eq('a', a).eq('b', b).single();
      if (!f || f.requested_by !== me || f.status !== 'pending') return json({ sent: 0 });
      if (!(await allowed(me, other, 'friend'))) return json({ sent: 0 });
      return json({ sent: await sendTo(other, { title: 'Solicitud de amistad', body: `${who} quiere ser tu amigo en AndesChess`, url: APP + '?tab=friends', tag: 'friend-' + me }) });
    }
    if (body.type === 'tournament') {
      const { data: t } = await admin.from('tournaments').select('id, name, kind, tc, created_by, starts_at, created_at').eq('id', body.id).single();
      if (!t || t.created_by !== me || Date.now() - Date.parse(t.created_at) > 10 * 60 * 1000) return json({ sent: 0 });
      const { data: ps } = await admin.from('tournament_players').select('user_id').eq('tid', t.id).neq('user_id', me);
      const mins = Math.round((Date.parse(t.starts_at) - Date.now()) / 60000);
      const when = mins <= 1 ? 'empieza ya' : mins < 120 ? `empieza en ${mins} min` : `empieza el ${new Date(t.starts_at).toLocaleString('es-CL', { timeZone: 'America/Santiago', weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
      let sent = 0;
      for (const p of ps || []) {
        if (!(await allowed(me, p.user_id, 'tour-' + t.id))) continue;
        sent += await sendTo(p.user_id, { title: `Torneo: ${t.name}`, body: `${who} te invita (${t.kind === 'arena' ? 'arena ' + t.tc : 'liga, ' + tcLabel(t.tc)}), ${when}`, url: APP + '?tour=' + t.id, tag: 'tour-' + t.id });
      }
      return json({ sent });
    }
    if (body.type === 'dm') {
      const { data: m } = await admin.from('dm_messages').select('id, a, b, sender, body, created_at').eq('id', body.id).single();
      if (!m || m.sender !== me || Date.now() - Date.parse(m.created_at) > 5 * 60 * 1000) return json({ sent: 0 });
      const other = m.a === me ? m.b : m.a;
      if (!(await allowed(me, other, 'dm-' + m.id))) return json({ sent: 0 });
      const text = m.body.length > 120 ? m.body.slice(0, 117) + '…' : m.body;
      return json({ sent: await sendTo(other, { title: `Mensaje de ${who}`, body: text, url: APP + '?dm=' + encodeURIComponent(who.replace(/^@/, '')), tag: 'dm-' + me }) });
    }
    return json({ message: 'Tipo desconocido' }, 400);
  } catch (e) {
    return json({ message: 'Error del servidor: ' + (e as Error).message }, 500);
  }
});
