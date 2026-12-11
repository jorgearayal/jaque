// Edge Function «jugar»: valida cada jugada online (chess.js; chessops para Chess960) antes de guardarla.
// El servidor (no el teléfono) decide si la jugada es legal y si hubo mate, ahogado o tablas.
// Desplegar con «Verify JWT» desactivado: la sesión se verifica abajo con auth.getClaims().
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Chess } from 'npm:chess.js@1.4.0';
import { Chess as Pos, normalizeMove } from 'npm:chessops@0.15.2/chess';
import { parseFen, makeFen } from 'npm:chessops@0.15.2/fen';
import { parseSan, makeSan } from 'npm:chessops@0.15.2/san';
import { parseUci } from 'npm:chessops@0.15.2/util';

// Chess960: reconstruye desde la posición inicial y valida la jugada (enroque = rey sobre su torre)
function play960(startFen: string, sans: string[], move: string) {
  const pos = Pos.fromSetup(parseFen(startFen).unwrap()).unwrap();
  const key = () => makeFen(pos.toSetup()).split(' ').slice(0, 4).join(' ');
  const reps = new Map<string, number>([[key(), 1]]);
  for (const s of sans) {
    const mv = parseSan(pos, s);
    if (!mv) throw new Error('Historial inválido');
    pos.play(mv);
    reps.set(key(), (reps.get(key()) || 0) + 1);
  }
  // deno-lint-ignore no-explicit-any
  let mv: any = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move) ? parseUci(move) : parseSan(pos, move);
  if (!mv) return null;
  if ('from' in mv) {
    const p = pos.board.get(mv.from);
    if (p && p.role === 'pawn' && (mv.to >> 3 === 7 || mv.to >> 3 === 0) && !mv.promotion) mv = { ...mv, promotion: 'queen' };
    if (p && p.role !== 'pawn') mv = { from: mv.from, to: mv.to };
    mv = normalizeMove(pos, mv);
  }
  if (!pos.isLegal(mv)) return null;
  const san = makeSan(pos, mv);
  pos.play(mv);
  reps.set(key(), (reps.get(key()) || 0) + 1);
  let end: string | null = null;
  if (pos.isCheckmate()) end = 'mate';
  else if (pos.isStalemate()) end = 'stalemate';
  else if (pos.isInsufficientMaterial()) end = 'insufficient';
  else if ((reps.get(key()) || 0) >= 3) end = 'repetition';
  else if (pos.halfmoves >= 100) end = 'fifty';
  return { san, ply: sans.length + 1, end };
}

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
    // getClaims verifica la sesión localmente con las claves públicas del proyecto (sin ir al servidor de
    // autenticación en cada jugada); si el proyecto usa claves antiguas, hace la consulta como antes.
    const { data: auth, error: authErr } = await admin.auth.getClaims(token);
    const userId = auth?.claims?.sub as string | undefined;
    if (authErr || !userId || auth?.claims?.role !== 'authenticated') return json({ message: 'Sesión inválida: vuelve a entrar' }, 401);

    const { game, ply, move } = await req.json();
    if (typeof game !== 'string' || !Number.isInteger(ply) || typeof move !== 'string' || move.length > 12) {
      return json({ message: 'Datos inválidos' }, 400);
    }
    const { data: g, error: gErr } = await admin.from('games').select('id, mode, status, sans, white, black, variant, start_fen').eq('id', game).single();
    if (gErr || !g) return json({ message: 'Partida no encontrada' }, 404);
    if (userId !== g.white && userId !== g.black) return json({ message: 'Partida no encontrada' }, 404);
    if (g.status !== 'active') return json({ message: 'La partida terminó' }, 409);

    let san: string, endReason: string | null = null;
    if (g.variant === '960') {
      const n = (g.sans || []).length;
      if (ply !== n + 1) return json({ message: `Jugada desfasada (esperaba ${n + 1})`, code: 'P0002' }, 409);
      let r: { san: string; end: string | null } | null;
      try { r = play960(g.start_fen, g.sans || [], move); } catch { r = null; }
      if (!r) return json({ message: 'Jugada ilegal' }, 422);
      san = r.san; endReason = r.end;
    } else {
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

    san = m.san;
    if (chess.isCheckmate()) endReason = 'mate';
    else if (chess.isStalemate()) endReason = 'stalemate';
    else if (chess.isInsufficientMaterial()) endReason = 'insufficient';
    else if (chess.isThreefoldRepetition()) endReason = 'repetition';
    else if (chess.isDraw()) endReason = 'fifty';
    }

    const { data, error } = await admin.rpc('server_move', {
      p_user: userId, p_game: game, p_ply: ply, p_san: san, p_end_reason: endReason,
    });
    if (error) return json({ message: error.message, code: error.code }, 409);
    // correspondencia: avisar al rival que le toca (sin demorar la respuesta)
    if (g.mode === 'corr') {
      const to = userId === g.white ? g.black : g.white;
      const p = fetch(Deno.env.get('SUPABASE_URL') + '/functions/v1/notificar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal': Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')! },
        body: JSON.stringify({ type: 'move', from: userId, to, game, san, finished: data.status === 'finished' }),
      }).catch(() => {});
      // @ts-ignore EdgeRuntime existe en Supabase
      if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
    }
    return json(data);
  } catch (e) {
    return json({ message: 'Error del servidor: ' + (e as Error).message }, 500);
  }
});
