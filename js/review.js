// Revisión de la partida en palabras: convierte el análisis del motor en un resumen y en una
// explicación corta de cada error. Trabaja solo con el análisis guardado (evaluación y mejor jugada
// de cada posición), así que sirve también para partidas analizadas antes.
import { Chess } from '../vendor/chess.js';
import { winPct } from './analysis.js';

const NAME = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const ART = { p: 'el', n: 'el', b: 'el', r: 'la', q: 'la', k: 'el' };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PHASES = { op: 'la apertura', mid: 'el medio juego', end: 'el final' };

const clamp = (cp) => Math.max(-1500, Math.min(1500, cp));
const accOf = (loss) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

// rec: { sans, startFen, myColor, famous, result }; data: { evals:[{cpW, mate, best}], moves:[{cls, isBest, best}] }
// fmt(san) da formato a una jugada (por ejemplo con figuras). Devuelve { summary: [frases], moments: [{ ply, kind, text }], byPly }.
export function buildReview(rec, data, fmt = (s) => s) {
  const sans = rec.sans || [];
  if (!data || !data.evals || data.evals.length < sans.length + 1 || !sans.length) return null;
  const me = rec.famous || rec.spectator ? null : rec.myColor || null;

  // posiciones y jugadas
  const c = new Chess(rec.startFen || undefined);
  const fens = [c.fen()], played = [];
  for (const s of sans) { played.push(c.move(s)); fens.push(c.fen()); }
  const turnAt = (i) => fens[i].split(' ')[1];

  // pérdida (en % de probabilidad de ganar) de cada jugada, desde el lado que mueve
  const wp = data.evals.map((e) => winPct(clamp(e.cpW)));
  const loss = sans.map((_, i) => Math.max(0, turnAt(i) === 'w' ? wp[i] - wp[i + 1] : wp[i + 1] - wp[i]));
  const sideWp = (i, side) => (side === 'w' ? wp[i] : 100 - wp[i]);

  // redacción: segunda persona para el jugador, tercera para el rival o en partidas ajenas
  const who = (side) => (me ? (side === me ? 'tú' : 'rival') : side);
  const subj = (side) => ({ tú: 'Tú', rival: 'Tu rival', w: 'Las blancas', b: 'Las negras' })[who(side)];
  const poss = (side) => ({ tú: 'tu', rival: 'su', w: 'su', b: 'su' })[who(side)];
  const oppOf = (side) => (side === 'w' ? 'b' : 'w');
  const num = (i) => `${Math.floor(i / 2) + 1}${turnAt(i) === 'w' ? '.' : '...'}`;
  const tag = (i) => `<b>${num(i)} ${fmt(sans[i])}</b>`;
  const sanOf = (fen, uci) => {
    if (!uci) return null;
    try { const x = new Chess(fen); return x.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return null; }
  };
  const favors = (mate, side) => mate != null && mate !== 0 && (side === 'w' ? mate > 0 : mate < 0);
  // estado de la posición para el bando `side`, como frase nominal ("clara ventaja tuya", "igualdad"…)
  const stateWords = (i, side) => {
    const p = sideWp(i, side), w = who(side);
    const mine = w === 'tú' ? 'tuya' : w === 'rival' ? 'del rival' : side === 'w' ? 'de las blancas' : 'de las negras';
    const other = w === 'tú' ? 'del rival' : w === 'rival' ? 'tuya' : side === 'w' ? 'de las negras' : 'de las blancas';
    if (p >= 90) return `ventaja decisiva ${mine}`;
    if (p >= 70) return `clara ventaja ${mine}`;
    if (p >= 58) return `leve ventaja ${mine}`;
    if (p > 42) return 'igualdad';
    if (p > 30) return `leve ventaja ${other}`;
    if (p > 10) return `clara ventaja ${other}`;
    return `ventaja decisiva ${other}`;
  };
  // ¿puede el bando `side` recapturar en `sq` en la posición `fen`?
  const canRecapture = (fen, sq) => { try { return new Chess(fen).moves({ verbose: true }).some((m) => m.to === sq && m.captured); } catch { return false; } };

  // ¿la respuesta `reply` (del rival de `side`, jugada en `fen`) ataca a la vez dos piezas valiosas o da jaque y ataca una?
  const forkBy = (fen, reply, side) => {
    try {
      const x = new Chess(fen); x.move({ from: reply.from, to: reply.to, promotion: reply.promotion });
      const opp = side === 'w' ? 'b' : 'w';
      let n = x.inCheck() ? 1 : 0;
      for (const row of x.board()) for (const sq of row) {
        if (!sq || sq.color !== side || sq.type === 'k' || sq.type === 'p') continue;
        if (!x.attackers(sq.square, opp).includes(reply.to)) continue;
        if (VAL[sq.type] > VAL[reply.piece] || !x.attackers(sq.square, side).length) n++;
      }
      return n >= 2;
    } catch { return false; }
  };
  // explicación de un error del bando que mueve en la jugada i: [tipo, texto]
  function explain(i) {
    const side = turnAt(i), opp = oppOf(side), ev = data.evals;
    const best = sanOf(fens[i], ev[i].best);
    const reply = sanOf(fens[i + 1], ev[i + 1].best);
    const bestTxt = best ? `<b>${fmt(best.san)}</b>` : null;
    const vb = (tu, el, ellos) => ({ tú: tu, rival: el, w: ellos, b: ellos })[who(side)];
    // centipeones perdidos con la jugada: sirve para no "acusar" una pieza perdida si el motor ve compensación
    const cpS = (k) => clamp(side === 'w' ? ev[k].cpW : -ev[k].cpW);
    const drop = cpS(i) - cpS(i + 1);
    const costs = (piece) => drop >= VAL[piece] * 100 - 150;
    // 1. tenía mate y no lo dio
    if (favors(ev[i].mate, side) && !favors(ev[i + 1].mate, side) && best) {
      return ['mateMissed', `${vb('Tenías', 'Tenía', 'Tenían')} mate en ${Math.abs(ev[i].mate)} empezando con ${bestTxt}.`];
    }
    // 2. permitió un mate
    if (favors(ev[i + 1].mate, opp) && !favors(ev[i].mate, opp)) {
      const n = Math.abs(ev[i + 1].mate);
      return ['mateAllowed', `Permitía mate en ${n}${reply ? `: la respuesta era <b>${fmt(reply.san)}</b>` : ''}.${bestTxt ? ` Había que jugar ${bestTxt}.` : ''}`];
    }
    // 3. permitió una horquilla (la mejor respuesta del rival ataca dos piezas a la vez, o da jaque y ataca una)
    if (reply && drop >= 150 && forkBy(fens[i + 1], reply, side)) {
      return ['fork', `${vb('Permitiste', 'Permitió', 'Permitieron')} una horquilla: <b>${fmt(reply.san)}</b> ataca dos piezas a la vez.${bestTxt ? ` Mejor era ${bestTxt}.` : ''}`];
    }
    // 3b. dejó una pieza sin defensa (la mejor respuesta del rival la captura y no hay recaptura, o gana material)
    if (reply && reply.captured && VAL[reply.captured] >= 3) {
      const x = reply.captured, sq = reply.to;
      const after = new Chess(fens[i + 1]); after.move({ from: reply.from, to: reply.to, promotion: reply.promotion });
      const free = !canRecapture(after.fen(), sq);
      const tail = bestTxt ? ` Mejor era ${bestTxt}.` : '';
      if (free && costs(x)) return ['hung', `${vb('Dejaste', 'Dejó', 'Dejaron')} ${poss(side)} ${NAME[x]} ${played[i].to === sq ? 'en' : 'de'} ${sq} sin defensa: la respuesta era <b>${fmt(reply.san)}</b>.${tail}`];
      if (!free && VAL[reply.piece] < VAL[x] && costs(x)) return ['attacked', `${vb('Permitiste', 'Permitió', 'Permitieron')} <b>${fmt(reply.san)}</b>, que gana ${poss(side)} ${NAME[x]} con una pieza de menos valor.${tail}`];
    }
    // 4. se le pasó ganar material
    if (best && best.captured && VAL[best.captured] >= 3) {
      const after = new Chess(fens[i]); after.move({ from: best.from, to: best.to, promotion: best.promotion });
      if ((!canRecapture(after.fen(), best.to) || VAL[best.piece] < VAL[best.captured]) && costs(best.captured)) {
        return ['missedWin', `${vb('Se te pasó', 'Se le pasó', 'Se les pasó')} ${bestTxt}, que ganaba ${ART[best.captured]} ${NAME[best.captured]} de ${best.to}.`];
      }
    }
    // 5. explicación general con el cambio de la evaluación
    const from = stateWords(i, side), to = stateWords(i + 1, side);
    const shift = from === to ? `Empeoraba la posición, aunque seguía en ${to}.` : `La partida pasó de ${from} a ${to}.`;
    const ow = who(opp), canAns = ow === 'tú' ? 'Podías' : ow === 'rival' ? 'Tu rival podía' : `Las ${opp === 'w' ? 'blancas' : 'negras'} podían`;
    const ans = reply ? ` ${canAns} responder <b>${fmt(reply.san)}</b>${bestTxt ? `; mejor era ${bestTxt}` : ''}.` : bestTxt ? ` Mejor era ${bestTxt}.` : '';
    return [null, `${shift}${ans}`];
  }

  // fases: apertura (primeras 20 jugadas sueltas), final (poco material sin peones), medio juego entre ambas
  const phaseAt = [];
  let inEnd = false;
  for (let i = 0; i < sans.length; i++) {
    if (!inEnd) {
      const board = fens[i].split(' ')[0];
      let m = 0;
      for (const ch of board) { const k = ch.toLowerCase(); if ('nbrq'.includes(k)) m += VAL[k]; }
      if (m <= 26) inEnd = true;
    }
    phaseAt.push(inEnd ? 'end' : i < 20 ? 'op' : 'mid');
  }

  // momentos clave
  const byPly = {};
  const errs = [];
  for (let i = 0; i < sans.length; i++) {
    const cls = data.moves[i] && data.moves[i].cls;
    if (cls === 'blunder' || cls === 'mistake') errs.push({ i, side: turnAt(i), cls, loss: loss[i] });
  }
  const kinds = {};
  for (const e of errs) { const [k, t] = explain(e.i); byPly[e.i + 1] = t; kinds[e.i] = { kind: k || phaseAt[e.i], phase: phaseAt[e.i], side: e.side, cls: e.cls }; }

  const moments = [];
  const pick = (list, n) => list.sort((a, b) => b.loss - a.loss).slice(0, n);
  const mainSides = me ? [me] : ['w', 'b'];
  for (const s of mainSides) for (const e of pick(errs.filter((x) => x.side === s), me ? 4 : 3)) {
    moments.push({ ply: e.i + 1, kind: e.cls, text: `${tag(e.i)}: ${byPly[e.i + 1]}` });
  }
  if (me) {
    // errores graves del rival: ¿los aprovechaste?
    for (const e of pick(errs.filter((x) => x.side !== me && x.cls === 'blunder'), 2)) {
      const j = e.i + 1;
      if (j >= sans.length) { moments.push({ ply: e.i + 1, kind: 'gift', text: `${tag(e.i)}: tu rival se equivocó al final de la partida.` }); continue; }
      const used = data.moves[j] && (data.moves[j].isBest || !data.moves[j].cls);
      const best = sanOf(fens[j], data.evals[j].best);
      moments.push(used
        ? { ply: j + 1, kind: 'good', text: `${tag(e.i)}: tu rival se equivocó y lo aprovechaste con <b>${fmt(sans[j])}</b>.` }
        : { ply: j + 1, kind: 'missed', text: `${tag(e.i)}: tu rival se equivocó, pero no lo aprovechaste.${best ? ` Ganaba ventaja <b>${fmt(best.san)}</b>.` : ''}` });
    }
  }
  moments.sort((a, b) => a.ply - b.ply);

  // resumen
  const summary = [];
  const accBy = (side, ph) => {
    const xs = [];
    for (let i = 0; i < sans.length; i++) if (turnAt(i) === side && (!ph || phaseAt[i] === ph)) xs.push(accOf(loss[i]));
    return xs.length ? { n: xs.length, acc: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) } : null;
  };
  if (me) {
    const sc = rec.result === '1/2-1/2' ? 0.5 : rec.result === (me === 'w' ? '1-0' : '0-1') ? 1 : rec.result ? 0 : null;
    const myErr = errs.filter((e) => e.side === me);
    const worst = pick([...myErr], 1)[0];
    if (sc === 1) summary.push(myErr.length ? 'Ganaste, aunque con algún error en el camino.' : 'Ganaste con una partida sólida.');
    else if (sc === 0) summary.push(worst ? `Perdiste, y el momento clave fue ${tag(worst.i)}.` : 'Perdiste sin errores grandes: tu rival simplemente jugó mejor.');
    else if (sc === 0.5) summary.push('Fue tablas.');
    const phs = ['op', 'mid', 'end'].map((ph) => ({ ph, r: accBy(me, ph) })).filter((x) => x.r && x.r.n >= 3);
    if (phs.length >= 2) {
      const hi = phs.reduce((a, b) => (b.r.acc > a.r.acc ? b : a)), lo = phs.reduce((a, b) => (b.r.acc < a.r.acc ? b : a));
      summary.push(hi.r.acc - lo.r.acc >= 8
        ? `Tu mejor fase fue ${PHASES[hi.ph]} (${hi.r.acc}% de precisión); en ${PHASES[lo.ph]} bajaste a ${lo.r.acc}%.`
        : `Jugaste parejo en toda la partida (entre ${lo.r.acc}% y ${hi.r.acc}% por fase).`);
    }
    if (!myErr.length) summary.push('No cometiste errores: ninguna jugada tuya empeoró de verdad la posición.');
    else if (sc !== 0 && worst) summary.push(`Tu error más caro fue ${tag(worst.i)}.`);
    const missed = moments.filter((m) => m.kind === 'missed').length;
    if (missed) summary.push(missed === 1 ? 'Tu rival te regaló una oportunidad que no aprovechaste.' : `Tu rival te regaló ${missed} oportunidades que no aprovechaste.`);
  } else {
    const turning = pick([...errs], 1)[0];
    summary.push(turning ? `El momento decisivo fue ${tag(turning.i)}, de las ${turning.side === 'w' ? 'blancas' : 'negras'}.` : 'Ningún bando cometió errores graves.');
  }
  return { summary, moments, byPly, kinds };
}
