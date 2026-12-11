// Edge Function «notificar_comunidad»: push cuando comentan tu publicación o responden tu tema.
// Usa la llave pública + RPC protegida por secreto (NEWS_SECRET), no la service_role key.
// verify_jwt = true: el gateway valida la sesión; de ahí sale el actor.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const URL = Deno.env.get('SUPABASE_URL')!;
const PUBLISHABLE = 'sb_publishable__bgOmJudBULNSSMh06Lu0w_KgDxSRGh';
const SECRET = Deno.env.get('NEWS_SECRET') || '';
const db = createClient(URL, PUBLISHABLE, { auth: { persistSession: false, autoRefreshToken: false } });
const APP = 'https://andeschess.cl/';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

function subOf(token: string): string | null {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || null; } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Método no permitido' }, 405);
  try {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const actor = subOf(token);
    if (!actor) return json({ message: 'Sesión inválida' }, 401);
    const { type, id } = await req.json();
    if ((type !== 'comment' && type !== 'reply') || typeof id !== 'string') return json({ message: 'Datos inválidos' }, 400);

    const { data } = await db.rpc('comm_push_data', { p_secret: SECRET, p_kind: type, p_ref_id: id, p_actor: actor });
    const subs = (data && data.subs) || [];
    if (!data || !subs.length) return json({ sent: 0 });

    webpush.setVapidDetails('https://andeschess.cl', data.vapid_public, data.vapid_private);
    const who = '@' + (data.actor || 'Alguien');
    const body = type === 'comment' ? `${who} comentó tu publicación` : `${who} respondió tu tema`;
    const payload = JSON.stringify({ title: 'AndesChess', body, url: APP + '?tab=community', tag: 'comm-' + type + '-' + id });
    let sent = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 * 24 });
        sent++;
      } catch (_e) { /* suscripción vencida u otra: se ignora */ }
    }
    return json({ sent });
  } catch (e) {
    return json({ message: 'Error del servidor: ' + (e as Error).message }, 500);
  }
});
