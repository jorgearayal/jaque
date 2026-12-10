// Variantes (Chess960, Rey de la colina, Tres jaques) sobre chessops, con la misma interfaz
// de chess.js que usa el juego: move, undo, fen, turn, history, get, moves, board, isCheck…
import { Chess as CoChess, KingOfTheHill, ThreeCheck, normalizeMove, parseFen, makeFen, parseSan, makeSan,
  parseSquare, makeSquare, chessgroundDests } from '../vendor/chessops.js';

export const VARIANTS = {
  '960': { name: 'Chess960', short: '960', desc: 'Las piezas de atrás parten en un orden al azar (igual para los dos). Se acaban las aperturas de memoria.' },
  koth: { name: 'Rey de la colina', short: 'Colina', desc: 'Además del mate, gana quien lleve su rey a una de las 4 casillas del centro (d4, e4, d5, e5).' },
  '3check': { name: 'Tres jaques', short: '3 jaques', desc: 'Además del mate, gana quien dé jaque 3 veces.' },
};
const STD = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const L2R = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const R2L = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

// Posición inicial de Chess960 número n (0..959), esquema estándar (n=518 es la normal)
export function fen960(n = Math.floor(Math.random() * 960)) {
  const r = Array(8).fill(null);
  const free = () => r.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
  let k = n;
  r[2 * (k % 4) + 1] = 'b'; k = Math.floor(k / 4);
  r[2 * (k % 4)] = 'b'; k = Math.floor(k / 4);
  r[free()[k % 6]] = 'q'; k = Math.floor(k / 6);
  const KRN = ['nn---', 'n-n--', 'n--n-', 'n---n', '-nn--', '-n-n-', '-n--n', '--nn-', '--n-n', '---nn'][k];
  const f = free();
  KRN.split('').forEach((ch, i) => { if (ch === 'n') r[f[i]] = 'n'; });
  const rest = free();
  r[rest[0]] = 'r'; r[rest[1]] = 'k'; r[rest[2]] = 'r';
  const back = r.join('');
  return { n, fen: `${back}/pppppppp/8/8/8/8/PPPPPPPP/${back.toUpperCase()} w KQkq - 0 1` };
}

export class VChess {
  constructor(variant, fen) {
    this.variant = variant;
    const setup = parseFen(fen || STD).unwrap();
    const Cls = variant === 'koth' ? KingOfTheHill : variant === '3check' ? ThreeCheck : CoChess;
    this.pos = Cls.fromSetup(setup).unwrap();
    this.c960 = variant === '960';
    this.stack = [];   // [{pos, move}]
    this.reps = new Map();
    this._rep(1);
  }
  _key() { return makeFen(this.pos.toSetup()).split(' ').slice(0, 4).join(' '); }
  _rep(d) { const k = this._key(); this.reps.set(k, (this.reps.get(k) || 0) + d); }

  fen() { return makeFen(this.pos.toSetup()); }
  turn() { return this.pos.turn === 'white' ? 'w' : 'b'; }
  get(sq) { const p = this.pos.board.get(parseSquare(sq)); return p ? { type: R2L[p.role], color: p.color === 'white' ? 'w' : 'b' } : null; }
  board() {
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
      const row = [];
      for (let file = 0; file < 8; file++) {
        const sq = rank * 8 + file, p = this.pos.board.get(sq);
        row.push(p ? { type: R2L[p.role], color: p.color === 'white' ? 'w' : 'b', square: makeSquare(sq) } : null);
      }
      rows.push(row);
    }
    return rows;
  }
  // jugadas legales en formato {from,to,promotion}; en 960 el enroque es rey→torre
  moves(opts = {}) {
    const d = chessgroundDests(this.pos, { chess960: this.c960 });
    const out = [];
    for (const [from, tos] of d) for (const to of tos) {
      const p = this.pos.board.get(parseSquare(from));
      if (p.role === 'pawn' && (to[1] === '8' || to[1] === '1')) for (const pr of ['q', 'r', 'b', 'n']) out.push({ from, to, promotion: pr });
      else out.push({ from, to });
    }
    return opts.verbose ? out : out.map((m) => this._san(this._mv(m)));
  }
  _mv({ from, to, promotion }) {
    const f = parseSquare(from), t = parseSquare(to);
    const p = this.pos.board.get(f);
    const mv = { from: f, to: t };
    if (p && p.role === 'pawn' && (to[1] === '8' || to[1] === '1')) mv.promotion = L2R[promotion || 'q'];
    return normalizeMove(this.pos, mv);
  }
  _san(mv) { return makeSan(this.pos, mv); }
  move(arg) {
    const mv = typeof arg === 'string' ? parseSan(this.pos, arg) : this._mv(arg);
    if (!mv || !this.pos.isLegal(mv)) throw new Error('Jugada ilegal: ' + JSON.stringify(arg));
    const piece = this.pos.board.get(mv.from);
    const target = this.pos.board.get(mv.to);
    const castle = piece.role === 'king' && target && target.color === piece.color;
    let captured = !castle && target ? R2L[target.role] : undefined;
    if (!captured && piece.role === 'pawn' && this.pos.epSquare === mv.to) captured = 'p';
    const san = this._san(mv);
    const res = { from: makeSquare(mv.from), to: makeSquare(mv.to), san, color: this.turn(), piece: R2L[piece.role],
      captured, promotion: mv.promotion ? R2L[mv.promotion] : undefined, flags: castle ? (mv.to > mv.from ? 'k' : 'q') : '' };
    this.stack.push({ pos: this.pos.clone(), move: res });
    this.pos.play(mv);
    this._rep(1);
    return res;
  }
  undo() {
    const s = this.stack.pop(); if (!s) return null;
    this._rep(-1); this.pos = s.pos; return s.move;
  }
  history(opts = {}) { return opts.verbose ? this.stack.map((s) => s.move) : this.stack.map((s) => s.move.san); }

  isCheck() { return this.pos.isCheck(); }
  inCheck() { return this.isCheck(); }
  isCheckmate() { return !this.pos.isVariantEnd() && this.pos.isCheckmate(); }
  isStalemate() { return !this.pos.isVariantEnd() && this.pos.isStalemate(); }
  isInsufficientMaterial() { return this.pos.isInsufficientMaterial(); }
  isThreefoldRepetition() { return (this.reps.get(this._key()) || 0) >= 3; }
  isDraw() { return this.isStalemate() || this.isInsufficientMaterial() || this.isThreefoldRepetition() || this.pos.halfmoves >= 100; }
  isGameOver() { return this.pos.isEnd() || this.isDraw(); }
  // fin propio de la variante: { reason, result } o null
  variantEnd() {
    if (!this.pos.isVariantEnd()) return null;
    const o = this.pos.variantOutcome();
    const result = !o || !o.winner ? '1/2-1/2' : o.winner === 'white' ? '1-0' : '0-1';
    return { reason: this.variant === 'koth' ? 'koth' : 'threecheck', result };
  }
  checksGiven() {
    const rc = this.pos.remainingChecks;
    return rc ? { w: 3 - rc.white, b: 3 - rc.black } : null;
  }
}
