// Envoltorio UCI para Stockfish 19 lite (WASM, un hilo) en un Web Worker.
const ENGINE_URL = 'engine/stockfish-19-lite-single.js';

export class Engine {
  constructor() {
    this.worker = new Worker(ENGINE_URL);
    this.listeners = new Set();
    this.worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : String(e.data);
      for (const fn of [...this.listeners]) fn(line);
    };
    this.queue = Promise.resolve();
    this.ready = this._init();
  }

  send(cmd) { this.worker.postMessage(cmd); }

  waitFor(pred, onLine) {
    return new Promise((resolve) => {
      const fn = (line) => {
        onLine && onLine(line);
        if (pred(line)) { this.listeners.delete(fn); resolve(line); }
      };
      this.listeners.add(fn);
    });
  }

  async _init() {
    const p = this.waitFor((l) => l === 'uciok');
    this.send('uci');
    await p;
    await this.isReady();
  }

  async isReady() {
    const p = this.waitFor((l) => l === 'readyok');
    this.send('isready');
    await p;
  }

  // Serializa las búsquedas para que no se crucen.
  run(fn) {
    const next = this.queue.then(() => this.ready).then(fn);
    this.queue = next.catch(() => {});
    return next;
  }

  configure(opts) {
    return this.run(async () => {
      for (const [k, v] of Object.entries(opts)) this.send(`setoption name ${k} value ${v}`);
      await this.isReady();
    });
  }

  newGame() {
    return this.run(async () => { this.send('ucinewgame'); await this.isReady(); });
  }

  // Devuelve { best, score: {cp|mate} desde el lado que mueve, pv, multi[] }
  search(fen, goCmd, multipv = 1, onInfo) {
    return this.run(async () => {
      this.send(`setoption name MultiPV value ${multipv}`);
      this.send(`position fen ${fen}`);
      const lines = {};
      const done = this.waitFor((l) => l.startsWith('bestmove'), (l) => {
        if (!l.startsWith('info') || !l.includes(' pv ')) return;
        const mpv = +(l.match(/ multipv (\d+)/) || [0, 1])[1];
        const cp = l.match(/ score cp (-?\d+)/);
        const mate = l.match(/ score mate (-?\d+)/);
        const depth = +(l.match(/ depth (\d+)/) || [0, 0])[1];
        const pv = l.split(' pv ')[1].trim().split(' ');
        lines[mpv] = { depth, score: mate ? { mate: +mate[1] } : { cp: +(cp ? cp[1] : 0) }, pv };
        if (onInfo && lines[1]) onInfo(lines[1], lines);   // todas las líneas, para quien las muestre en vivo
      });
      this.send(goCmd);
      const bm = await done;
      const best = bm.split(' ')[1];
      const multi = Object.keys(lines).sort((a, b) => a - b).map((k) => lines[k]);
      const top = multi[0] || { score: { cp: 0 }, pv: [best] };
      return { best: best === '(none)' ? null : best, score: top.score, pv: top.pv, multi };
    });
  }

  stop() { this.send('stop'); }
  terminate() { this.worker.terminate(); }
}

// Niveles del bot con Elo nominal aproximado.
export const LEVELS = [
  { id: 1, name: 'Novato', elo: 450, random: 0.45, skill: 0, depth: 1 },
  { id: 2, name: 'Principiante', elo: 700, random: 0.22, skill: 0, depth: 2 },
  { id: 3, name: 'Aficionado', elo: 950, random: 0.08, skill: 3, depth: 4 },
  { id: 4, name: 'Club', elo: 1150, random: 0, skill: 6, depth: 6 },
  { id: 5, name: 'Intermedio', elo: 1350, uciElo: 1350, ms: 400 },
  { id: 6, name: 'Avanzado', elo: 1600, uciElo: 1600, ms: 600 },
  { id: 7, name: 'Experto', elo: 1900, uciElo: 1900, ms: 800 },
  { id: 8, name: 'Maestro', elo: 2200, uciElo: 2200, ms: 1000 },
  { id: 9, name: 'Gran Maestro', elo: 2600, uciElo: 2600, ms: 1200 },
  { id: 10, name: 'Stockfish', elo: 3000, full: true, ms: 1500 },
];

export async function configureLevel(engine, lv) {
  if (lv.uciElo) {
    await engine.configure({ 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: lv.uciElo });
  } else if (lv.full) {
    await engine.configure({ 'Skill Level': 20, UCI_LimitStrength: false });
  } else {
    await engine.configure({ UCI_LimitStrength: false, 'Skill Level': lv.skill });
  }
}

// Elige la jugada del bot. remainingMs: tiempo restante del bot (o null si no hay reloj).
export async function botMove(engine, chess, lv, remainingMs) {
  const moves = chess.moves({ verbose: true });
  if (!moves.length) return null;
  if (lv.random && Math.random() < lv.random) {
    const m = moves[Math.floor(Math.random() * moves.length)];
    await new Promise((r) => setTimeout(r, 350 + Math.random() * 400));
    return m.from + m.to + (m.promotion || '');
  }
  let go;
  if (lv.depth) go = `go depth ${lv.depth}`;
  else {
    let ms = lv.ms;
    if (remainingMs != null) ms = Math.max(80, Math.min(ms, remainingMs / 30));
    go = `go movetime ${Math.round(ms)}`;
  }
  const t0 = performance.now();
  const res = await engine.search(chess.fen(), go);
  // pequeña pausa para que los niveles bajos no respondan instantáneo
  const minDelay = lv.depth ? 300 : 0;
  const el = performance.now() - t0;
  if (el < minDelay) await new Promise((r) => setTimeout(r, minDelay - el));
  return res.best;
}
