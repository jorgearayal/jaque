// Edge Function «jugar»: valida cada jugada online con chess.js antes de guardarla.
// El servidor (no el teléfono) decide si la jugada es legal y si hubo mate, ahogado o tablas.
// Desplegar con «Verify JWT» desactivado: la sesión se verifica abajo con auth.getUser().
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Chess } from 'npm:chess.js@1.4.0';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Método no permitido' }, 405);
  try {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: auth, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !auth?.user) return json({ message: 'Sesión inválida: vuelve a entrar' }, 401);
    const userId = auth.user.id;

    const { game, ply, move } = await req.json();
    if (typeof game !== 'string' || !Number.isInteger(ply) || typeof move !== 'string' || move.length > 12) {
      return json({ message: 'Datos inválidos' }, 400);
    }
    const { data: g, error: gErr } = await admin.from('games').select('id, mode, status, sans, white, black').eq('id', game).single();
    if (gErr || !g) return json({ message: 'Partida no encontrada' }, 404);
    if (userId !== g.white && userId !== g.black) return json({ message: 'Partida no encontrada' }, 404);
    if (g.status !== 'active') return json({ message: 'La partida terminó' }, 409);

    // reconstruir la posición y validar la jugada
    const chess = new Chess();
    for (const san of g.sans || []) chess.move(san);
    if (ply !== chess.history().length + 1) return json({ message: `Jugada desfasada (esperaba ${chess.history().length + 1})`, code: 'P0002' }, 409);
    let m;
    try {
      m = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)
        ? chess.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] || 'q' })
        : chess.move(move);
    } catch {
      return json({ message: 'Jugada ilegal' }, 422);
    }

    let endReason: string | null = null;
    if (chess.isCheckmate()) endReason = 'mate';
    else if (chess.isStalemate()) endReason = 'stalemate';
    else if (chess.isInsufficientMaterial()) endReason = 'insufficient';
    else if (chess.isThreefoldRepetition()) endReason = 'repetition';
    else if (chess.isDraw()) endReason = 'fifty';

    const { data, error } = await admin.rpc('server_move', {
      p_user: userId, p_game: game, p_ply: ply, p_san: m.san, p_end_reason: endReason,
    });
    if (error) return json({ message: error.message, code: error.code }, 409);
    // correspondencia: avisar al rival que le toca (sin demorar la respuesta)
    if (g.mode === 'corr') {
      const to = userId === g.white ? g.black : g.white;
      const p = fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/notificar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal': Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')! },
        body: JSON.stringify({ type: 'move', from: userId, to, game, san: m.san, finished: data.status === 'finished' }),
      }).catch(() => {});
      // @ts-ignore EdgeRuntime existe en Supabase
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
    }
    return json(data);
  } catch (e) {
    return json({ message: 'Error del servidor: ' + (e as Error).message }, 500);
  }
});
