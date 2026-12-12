// Importa partidas propias desde chess.com y Lichess (APIs públicas, sin contraseña).
// Devuelve registros con el mismo formato que el historial de Jaque (mode: 'ext').
import { Chess } from '../vendor/chess.js';

const DAY = 86400000;
const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);
const REASON_CC = { checkmated: 'Jaque mate', resigned: 'Abandono', timeout: 'Tiempo agotado', abandoned: 'Abandono',
  agreed: 'Tablas de mutuo acuerdo', repetition: 'Repetición', stalemate: 'Ahogado', insufficient: 'Material insuficiente',
  '50move': 'Regla de 50 jugadas', timevsinsufficient: 'Tiempo agotado vs material insuficiente' };
const REASON_LI = { mate: 'Jaque mate', resign: 'Abandono', outoftime: 'Tiempo agotado', timeout: 'Abandono', draw: 'Tablas',
  stalemate: 'Ahogado', cheat: 'Juego limpio', noStart: 'Anulada' };

// "180+2" (segundos) → "3+2"; "1/86400" → "corr-1"
function tcFromSeconds(base, inc) {
  const m = base / 60;
  return `${Number.isInteger(m) ? m : +m.toFixed(2)}+${inc || 0}`;
}
function tcChesscom(s) {
  if (!s || s === '-') return 'none';
  if (s.includes('/')) return 'corr-' + Math.max(1, Math.round(+s.split('/')[1] / 86400));
  const [b, i] = s.split('+').map(Number);
  return tcFromSeconds(b || 0, i || 0);
}

function sansFromPgn(pgn) {
  const c = new Chess();
  try { c.loadPgn(pgn); return c.history(); } catch { return null; }
}
// reloj restante después de cada jugada, en décimas de segundo (null si no está completo)
function clkFromPgn(pgn, n) {
  const out = [];
  for (const m of pgn.matchAll(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g)) out.push(Math.round((+m[1] * 3600 + +m[2] * 60 + +m[3]) * 10));
  return out.length === n ? out : null;
}
function sansValid(list) {
  const c = new Chess();
  try { for (const s of list) c.move(s); return c.history(); } catch { return null; }
}

export async function importChesscom(user, months, log) {
  const u = user.trim().toLowerCase();
  const base = 'https://api.chess.com/pub/player/' + encodeURIComponent(u);
  const r = await fetch(base + '/games/archives');
  if (r.status === 404) throw new Error(`No encontré al usuario «${user}» en chess.com.`);
  if (!r.ok) throw new Error('chess.com respondió con error ' + r.status + '.');
  const arch = ((await r.json()).archives || []).slice(-months).reverse();
  const out = [];
  for (const [i, url] of arch.entries()) {
    log(`chess.com: mes ${i + 1} de ${arch.length}…`);
    const j = await (await fetch(url)).json();
    for (const g of j.games || []) {
      if (g.rules !== 'chess' || !g.pgn) continue;
      const myColor = g.white.username.toLowerCase() === u ? 'w' : g.black.username.toLowerCase() === u ? 'b' : null;
      if (!myColor) continue;
      const me = myColor === 'w' ? g.white : g.black, op = myColor === 'w' ? g.black : g.white;
      const sans = sansFromPgn(g.pgn);
      if (!sans || sans.length < 2) continue;
      const myScore = me.result === 'win' ? 1 : DRAWS.has(me.result) ? 0.5 : 0;
      const loser = myScore === 1 ? op.result : me.result;
      const clk = g.time_control && !g.time_control.includes('/') ? clkFromPgn(g.pgn, sans.length) : null;
      const eco = (g.pgn.match(/\[ECOUrl "[^"]*\/openings\/([^"]+)"\]/) || [])[1];
      out.push({
        id: 'cc:' + (g.uuid || g.url), date: (g.end_time || 0) * 1000, mode: 'ext', src: 'chess.com', url: g.url,
        myColor, opp: { name: op.username, rating: op.rating }, myRating: me.rating, ratingBefore: me.rating,
        tc: tcChesscom(g.time_control), result: myScore === 0.5 ? '1/2-1/2' : (myScore === 1) === (myColor === 'w') ? '1-0' : '0-1',
        reason: REASON_CC[myScore === 0.5 ? me.result : loser] || 'Terminada', myScore, sans, rated: false, extRated: !!g.rated,
        opening: eco ? decodeURIComponent(eco).replace(/-/g, ' ').replace(/\.{3}.*$/, '').slice(0, 80) : undefined,
        ...(clk ? { clk } : {}),
      });
    }
  }
  return out;
}

export async function importLichess(user, months, log, max = 1000) {
  const u = user.trim().toLowerCase();
  const since = Math.floor(Date.now() - months * 30.44 * DAY);
  const r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(u)}?since=${since}&max=${max}&opening=true&moves=true&clocks=true&evals=false`,
    { headers: { Accept: 'application/x-ndjson' } });
  if (r.status === 404) throw new Error(`No encontré al usuario «${user}» en Lichess.`);
  if (r.status === 429) throw new Error('Lichess pidió esperar un minuto antes de volver a descargar.');
  if (!r.ok) throw new Error('Lichess respondió con error ' + r.status + '.');
  const out = [];
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '', n = 0;
  const add = (line) => {
    if (!line.trim()) return;
    let g; try { g = JSON.parse(line); } catch { return; }
    n++;
    if (g.variant !== 'standard' || !g.moves || ['aborted', 'noStart', 'created', 'started', 'unknownFinish'].includes(g.status)) return;
    const Pl = g.players || {};
    const myColor = (Pl.white?.user?.name || '').toLowerCase() === u ? 'w' : (Pl.black?.user?.name || '').toLowerCase() === u ? 'b' : null;
    if (!myColor) return;
    const me = myColor === 'w' ? Pl.white : Pl.black, op = myColor === 'w' ? Pl.black : Pl.white;
    if (!op || op.aiLevel) return;
    const sans = sansValid(g.moves.split(' '));
    if (!sans || sans.length < 2) return;
    const myScore = g.winner ? (g.winner === (myColor === 'w' ? 'white' : 'black') ? 1 : 0) : 0.5;
    const tc = g.clock ? tcFromSeconds(g.clock.initial, g.clock.increment) : g.daysPerTurn ? 'corr-' + g.daysPerTurn : 'none';
    out.push({
      id: 'li:' + g.id, date: g.lastMoveAt || g.createdAt || 0, mode: 'ext', src: 'Lichess', url: 'https://lichess.org/' + g.id,
      myColor, opp: { name: op.user?.name || 'Anónimo', rating: op.rating }, myRating: me.rating, ratingBefore: me.rating,
      tc, result: myScore === 0.5 ? '1/2-1/2' : g.winner === 'white' ? '1-0' : '0-1',
      reason: REASON_LI[g.status] || (myScore === 0.5 ? 'Tablas' : 'Terminada'), myScore, sans, rated: false, extRated: !!g.rated,
      opening: g.opening?.name?.slice(0, 80),
      ...(Array.isArray(g.clocks) && g.clock && g.clocks.length >= sans.length ? { clk: g.clocks.slice(0, sans.length).map((c) => Math.round(c / 10)) } : {}),
    });
  };
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(add);
    log(`Lichess: ${n} partidas leídas…`);
  }
  add(buf);
  return out;
}
