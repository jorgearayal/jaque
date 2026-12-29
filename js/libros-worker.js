// Lee diagramas de una página de libro fuera del hilo de la pantalla. La red es scripts/libros/red.c (1,3 MB de pesos).
import { extractTiles, recognizeGray, rgbaToGray, readTogether, findDiagrams, readAt, readPicture } from '../vendor/libros/lector.js';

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

/** Recuadros cuadrados que se separan del papel: ahí suele haber un diagrama. En fracciones de la página. */
function recuadros(pagina) {
  const k = 4, w = Math.floor(pagina.width / k), h = Math.floor(pagina.height / k);
  const c = new OffscreenCanvas(w, h), p = c.getContext('2d', { willReadFrequently: true });
  p.drawImage(pagina, 0, 0, w, h);
  const px = p.getImageData(0, 0, w, h).data;
  // El color del papel es el más repetido.
  const cuenta = new Map();
  for (let i = 0; i < w * h; i += 3) { const t = (px[i * 4] >> 4 << 8) | (px[i * 4 + 1] >> 4 << 4) | (px[i * 4 + 2] >> 4); cuenta.set(t, (cuenta.get(t) ?? 0) + 1); }
  const papel = [...cuenta].sort((a, b) => b[1] - a[1])[0][0];
  const [R, G, B] = [papel >> 8, papel >> 4 & 15, papel & 15].map((v) => v * 16 + 8);
  const tinta = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    tinta[i] = Math.abs((r - b) - (R - B)) > 18 || Math.abs((r + g + b) - (R + G + B)) > 130 ? 1 : 0;
  }
  const visto = new Uint8Array(w * h), salen = [];
  for (let s = 0; s < w * h; s++) {
    if (visto[s] || !tinta[s]) continue;
    let x0 = w, x1 = 0, y0 = h, y1 = 0, n = 0; const cola = [s]; visto[s] = 1;
    while (cola.length) {
      const i = cola.pop(), x = i % w, y = (i - x) / w; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !visto[i - 1] && tinta[i - 1]) { visto[i - 1] = 1; cola.push(i - 1); }
      if (x < w - 1 && !visto[i + 1] && tinta[i + 1]) { visto[i + 1] = 1; cola.push(i + 1); }
      if (y > 0 && !visto[i - w] && tinta[i - w]) { visto[i - w] = 1; cola.push(i - w); }
      if (y < h - 1 && !visto[i + w] && tinta[i + w]) { visto[i + w] = 1; cola.push(i + w); }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw > w * 0.12 && bw < w * 0.85 && Math.abs(bw - bh) < bw * 0.14 && n / (bw * bh) > 0.3)
      salen.push({ x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h });
  }
  return salen;
}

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
