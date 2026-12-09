// Nombre de la apertura según la base abierta de Lichess (chess-openings, CC0).
import { Chess } from '../vendor/chess.js';

let MAP = null;
async function load() {
  if (!MAP) MAP = fetch('vendor/openings.json').then((r) => r.json()).catch(() => ({}));
  return MAP;
}

// Devuelve { eco, name } de la última posición reconocida (busca transposiciones por posición).
export async function classify(sans, startFen) {
  const map = await load();
  const c = new Chess(startFen);
  let found = null;
  for (let i = 0; i < Math.min(sans.length, 40); i++) {
    try { c.move(sans[i]); } catch { break; }
    const epd = c.fen().split(' ').slice(0, 4).join(' ');
    if (map[epd]) found = { eco: map[epd][0], name: map[epd][1] };
  }
  return found;
}
