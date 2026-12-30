// Encuentra los renglones de una página a partir de su imagen (sirve igual para escaneos y para PDF con texto) y
// arma con ellos la selección del marcador. Coordenadas en fracciones de la página.

const ANCHO = 1100;   // px con que se analiza
const mediana = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];

/** px: RGBA de la página a `w` de ancho. evitar: recuadros (diagramas) cuyo contenido no es texto. */
export function buscarRenglones(px, w, h, evitar = []) {
  const n = w * h, gris = new Uint8Array(n);
  for (let i = 0; i < n; i++) gris[i] = (px[i * 4] * 77 + px[i * 4 + 1] * 151 + px[i * 4 + 2] * 28) >> 8;
  // tinta: bastante más oscuro que su entorno (aguanta sombras del lomo y fondos de color)
  const S = new Float64Array((w + 1) * (h + 1)), R = 14;
  for (let y = 0; y < h; y++) { let f = 0; for (let x = 0; x < w; x++) { f += gris[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + f; } }
  const tinta = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
      const m = (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      if (gris[y * w + x] < m * 0.8 - 4) tinta[y * w + x] = 1;
    }
  }
  for (const b of evitar) {   // con margen para las letras y números del borde del tablero
    const m = (b.x1 - b.x0) * 0.07, x0 = Math.max(0, Math.floor((b.x0 - m) * w)), x1 = Math.min(w, Math.ceil((b.x1 + m) * w)), y0 = Math.max(0, Math.floor(b.y0 * h - m * w)), y1 = Math.min(h, Math.ceil(b.y1 * h + m * w));
    for (let y = y0; y < y1; y++) tinta.fill(0, y * w + x0, y * w + x1);
  }
  // letras: manchas conectadas
  const letras = [], cola = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (!tinta[s]) continue;
    let p = 0, q = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; cola[q++] = s; tinta[s] = 0;
    while (p < q) {
      const i = cola[p++], x = i % w, y = (i - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const a = x + dx, b = y + dy; if (a < 0 || b < 0 || a >= w || b >= h) continue;
        const j = b * w + a; if (tinta[j]) { tinta[j] = 0; cola[q++] = j; }
      }
    }
    if (q > 5) letras.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, n: q });
  }
  const tipicas = letras.filter((l) => { const a = l.y1 - l.y0; return a >= 6 && a <= 60 && l.x1 - l.x0 <= a * 6; });
  if (tipicas.length < 8) return [];
  const H = mediana(tipicas.map((l) => l.y1 - l.y0));   // alto típico de letra en la página
  const cs = letras.filter((l) => { const a = l.y1 - l.y0, b = l.x1 - l.x0; return a >= H * 0.55 && a <= H * 5 && b <= Math.max(a, H) * 9; }).sort((a, b) => a.x0 - b.x0);
  // cada letra se une con la siguiente a su derecha, si está a su altura y cerca
  const padre = cs.map((_, i) => i), raiz = (i) => { while (padre[i] !== i) i = padre[i] = padre[padre[i]]; return i; };
  for (let i = 0; i < cs.length; i++) {
    const a = cs[i], ha = a.y1 - a.y0; let mejor = -1, gap = Infinity;
    for (let j = i + 1; j < cs.length; j++) {
      const b = cs[j], hb = b.y1 - b.y0; if (b.x0 - a.x1 > Math.max(ha, hb, H) * 1.5) { if (b.x0 - a.x1 > H * 8) break; continue; }
      const o = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0); if (o < Math.min(ha, hb) * 0.5 || Math.max(ha, hb) > Math.min(ha, hb) * 3.2) continue;
      const g = b.x0 - a.x1; if (g < gap) { gap = g; mejor = j; }
    }
    if (mejor >= 0) padre[raiz(mejor)] = raiz(i);
  }
  const grupos = new Map(); cs.forEach((c, i) => { const r = raiz(i); (grupos.get(r) ?? grupos.set(r, []).get(r)).push(c); });
  let rs = [...grupos.values()].map((g) => {
    // el alto sale de lo común, no de una letra pegada a otro renglón
    const t = g.map((l) => l.y0).sort((a, b) => a - b), b = g.map((l) => l.y1).sort((a, b) => a - b), k = Math.floor(g.length * 0.12);
    return { x0: Math.min(...g.map((l) => l.x0)), x1: Math.max(...g.map((l) => l.x1)), y0: t[k], y1: b[b.length - 1 - k], n: g.length };
  });
  // trozos del mismo renglón separados por un espacio ancho (texto justificado)
  rs.sort((a, b) => a.x0 - b.x0);
  for (let i = 0; i < rs.length; i++) for (let j = 0; j < rs.length; j++) {
    const a = rs[i], b = rs[j]; if (!a || !b || a === b || b.x0 < a.x0) continue;
    const ha = a.y1 - a.y0, hb = b.y1 - b.y0, o = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0), g = b.x0 - a.x1;
    if (o > Math.min(ha, hb) * 0.55 && g < Math.max(ha, hb) * 1.35 && Math.max(ha, hb) < Math.min(ha, hb) * 2.2) { a.x1 = Math.max(a.x1, b.x1); a.y0 = Math.min(a.y0, b.y0); a.y1 = Math.max(a.y1, b.y1); a.n += b.n; rs[j] = null; j = -1; }
  }
  rs = rs.filter((r) => r && (r.x1 - r.x0 > H * 1.2 || r.n > 1) && r.y1 - r.y0 < H * 5);
  return rs.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0).map((r) => ({ x0: r.x0 / w, x1: r.x1 / w, y0: r.y0 / h, y1: r.y1 / h, n: r.n }));
}

/** Recuadros cuadrados que se separan del papel: ahí suele haber un diagrama. En fracciones de la página. */
export function recuadros(pagina) {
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

/** Quita las filas de los tableros que el lector aún no ubica: llevan a lo más 8 piezas, y un renglón igual de ancho, muchas más letras. */
export function sinTableros(rs, cajas) {
  let out = rs;
  for (const b of cajas) {
    const m = (b.x1 - b.x0) * 0.03, d = out.filter((r) => r.x0 > b.x0 - m && r.x1 < b.x1 + m && r.y0 > b.y0 - m && r.y1 < b.y1 + m);
    if (d.length && d.reduce((s, r) => s + r.n, 0) / d.length < 9.5) out = out.filter((r) => !d.includes(r));
  }
  return out;
}

/** Renglones de la página ya dibujada en `lienzo`. */
export function renglonesDe(lienzo, evitar) {
  const w = Math.min(ANCHO, lienzo.width), h = Math.round(lienzo.height * w / lienzo.width), c = document.createElement('canvas');
  c.width = w; c.height = h; const p = c.getContext('2d', { willReadFrequently: true }); p.imageSmoothingQuality = 'high'; p.drawImage(lienzo, 0, 0, w, h);
  const r = sinTableros(buscarRenglones(p.getImageData(0, 0, w, h).data, w, h, evitar), recuadros(lienzo)); c.width = 0; return r;
}

const alto = (r) => r.y1 - r.y0, cy = (r) => (r.y0 + r.y1) / 2;
const cruce = (a, b) => (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) / Math.min(a.x1 - a.x0, b.x1 - b.x0);

/** El renglón bajo un punto, o el más cercano a menos de un renglón de distancia. */
export function renglonEn(rs, x, y) {
  let mejor = null, d = Infinity;
  for (const r of rs) {
    const a = alto(r), dx = Math.max(r.x0 - x, 0, x - r.x1), dy = Math.max(r.y0 - y, 0, y - r.y1);
    if (dy > a * 0.9 || dx > a * 1.5) continue;
    const q = dy + dx * 0.7; if (q < d) { d = q; mejor = r; }
  }
  return mejor;
}

/** La columna de texto de un renglón: los que siguen hacia arriba y hacia abajo, sin cambio de ancho ni de letra. */
function columna(rs, r) {
  const col = [r];
  for (const s of [-1, 1]) {
    let a = r;
    for (;;) {
      let sig = null;
      for (const q of rs) {
        if (q === a || (cy(q) - cy(a)) * s <= alto(a) * 0.4 || cruce(q, a) < 0.5) continue;
        if (!sig || (cy(q) - cy(sig)) * s < 0) sig = q;
      }
      if (!sig || col.includes(sig)) break;
      col[s < 0 ? 'unshift' : 'push'](sig); a = sig;
    }
  }
  return col;
}

/** El párrafo que contiene a un renglón: corta en espacios mayores, sangrías, renglones cortos y cambios de letra. */
export function parrafo(rs, r) {
  const col = columna(rs, r), i = col.indexOf(r);
  const pasos = col.slice(1).map((q, k) => cy(q) - cy(col[k])).filter((d) => d < alto(r) * 3), paso = pasos.length ? mediana(pasos) : alto(r) * 1.4;
  const seguidos = (a, b) => cy(b) - cy(a) < paso * 1.45 && Math.max(alto(a), alto(b)) < Math.min(alto(a), alto(b)) * 1.7;
  // bloque sin saltos: de ahí salen los márgenes de la columna
  let d = i, h = i; while (d > 0 && seguidos(col[d - 1], col[d])) d--; while (h < col.length - 1 && seguidos(col[h], col[h + 1])) h++;
  const bloque = col.slice(d, h + 1), izq = mediana(bloque.map((q) => q.x0)), der = Math.max(...bloque.map((q) => q.x1)), ancho = der - izq;
  const corta = (a, b) => b.x0 - izq > ancho * 0.035 && b.x0 - izq < ancho * 0.3 || der - a.x1 > ancho * 0.14;   // b abre párrafo, o a lo cierra
  let p = i - d, q = p; while (p > 0 && !corta(bloque[p - 1], bloque[p])) p--; while (q < bloque.length - 1 && !corta(bloque[q], bloque[q + 1])) q++;
  return bloque.slice(p, q + 1).map((l) => ({ ...l }));
}

/** Selección de un trazo de `a` a `b` (puntos), como al seleccionar texto, sin salir de la columna donde empezó. */
export function tramo(rs, ini, a, b) {
  const col = columna(rs, ini); let fin = ini;
  for (const r of col) if (Math.abs(cy(r) - b.y) < Math.abs(cy(fin) - b.y)) fin = r;
  let i = col.indexOf(ini), j = col.indexOf(fin), pa = a, pb = b;
  if (i > j || (i === j && b.x < a.x)) { [i, j] = [j, i]; [pa, pb] = [b, a]; }
  const out = col.slice(i, j + 1).map((r) => ({ ...r })), lim = (r, x) => Math.max(r.x0, Math.min(r.x1, x));
  // cerca del borde se toma el renglón completo: con el dedo es difícil partir justo en la primera letra
  const p = out[0], u = out[out.length - 1], x0 = lim(p, pa.x), x1 = lim(u, pb.x), t = (r) => alto(r) * 1.6;
  if (x0 - p.x0 > t(p)) p.x0 = x0; if (u.x1 - x1 > t(u)) u.x1 = x1;
  return out.filter((r) => r.x1 - r.x0 > 0.004);
}
