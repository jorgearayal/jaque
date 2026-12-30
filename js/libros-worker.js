// Lee diagramas de una página de libro fuera del hilo de la pantalla. La red es scripts/libros/red.c (1,3 MB de pesos).
import { extractTiles, recognizeGray, rgbaToGray, readTogether, findDiagrams, readAt, readPicture } from '../vendor/libros/lector.js';
import { recuadros } from './libros-renglones.js';

const BASE = new URL('../vendor/libros/', import.meta.url).href;
const bajar = async (f) => { const r = await fetch(BASE + f); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.arrayBuffer(); };
let red;
function cargar() {
  return (red ??= (async () => {
    const [w, b] = await Promise.all([bajar('red.wasm'), bajar('red.bin')]);
    const x = (await WebAssembly.instantiate(w, {})).instance.exports, h = new Uint16Array(b), n = h.length / 2;
    for (const m of [0, 1]) {   // pesos en float16
      const out = new Float32Array(x.memory.buffer, x.pesos(m), n);
      for (let i = 0; i < n; i++) { const v = h[m * n + i], e = v >> 10 & 31, f = v & 1023; out[i] = (v >> 15 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + f / 1024) : 2 ** -14 * f / 1024); }
    }
    return x;
  })().catch((e) => { red = null; throw e; }));
}
// Probabilidad de cada pieza en las 64 casillas, según el modelo m
function probs(x, tiles, m) {
  new Float32Array(x.memory.buffer, x.entrada(), 65536).set(tiles);
  x.leer(m);
  const p = new Float32Array(x.memory.buffer, x.salida(), 832).slice();
  for (let i = 0; i < 832; i += 13) {
    let max = -Infinity, s = 0;
    for (let j = i; j < i + 13; j++) if (p[j] > max) max = p[j];
    for (let j = i; j < i + 13; j++) s += (p[j] = Math.exp(p[j] - max));
    for (let j = i; j < i + 13; j++) p[j] /= s;
  }
  return p;
}

const MAX = 1600, marco = new OffscreenCanvas(1, 1);
let limite = Infinity;   // al pinchar, no buscar más allá de unos segundos
const lector = {
  async recognize(src) {
    const x = await cargar();
    if (performance.now() > limite) return null;
    const k = Math.min(1, MAX / Math.max(src.width, src.height));
    const width = Math.round(src.width * k), height = Math.round(src.height * k);
    marco.width = width; marco.height = height;
    const p = marco.getContext('2d', { willReadFrequently: true });
    p.drawImage(src, 0, 0, width, height);
    const gris = rgbaToGray(p.getImageData(0, 0, width, height).data, width, height);
    const r = await recognizeGray(gris, async (c) => { const t = extractTiles(gris, c); return readTogether([probs(x, t, 0), probs(x, t, 1)]); });
    return r && { ...r, frame: { width, height } };
  },
};

const dentro = (b, fx, fy) => fx >= b.x0 && fx <= b.x1 && fy >= b.y0 && fy <= b.y1;

/** El diagrama bajo un clic: primero el recuadro que lo contiene, que es rápido; si no hay, distintos encuadres. */
async function alPinchar(pagina, fx, fy) {
  const caja = recuadros(pagina).find((b) => dentro(b, fx, fy));
  return (caja && (await readPicture(lector, pagina, caja))) || readAt(lector, pagina, fx, fy);
}

let fila = Promise.resolve();
onmessage = ({ data: m }) => {
  fila = fila.then(async () => {
    limite = Infinity;
    const c = new OffscreenCanvas(m.imagen.width, m.imagen.height);
    c.getContext('2d', { willReadFrequently: true }).drawImage(m.imagen, 0, 0);
    m.imagen.close();
    await cargar();
    let valor;
    if (m.tipo === 'pagina') valor = await findDiagrams(lector, c, undefined, m.pistas.length ? m.pistas : recuadros(c));
    else { limite = performance.now() + 5000; valor = await alPinchar(c, m.fx, m.fy); }
    postMessage({ id: m.id, valor });
  }).catch((e) => postMessage({ id: m.id, error: String(e) }));
};
