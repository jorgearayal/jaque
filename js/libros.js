// Mis libros: abre un PDF de ajedrez, encuentra sus diagramas y arma en un tablero el que pinches.
// Se carga solo al entrar (app.js pasa lo que necesita en `X`). El PDF y las lecturas quedan en IndexedDB, en este
// equipo; las posiciones guardadas las maneja app.js (capítulos de Mis estudios) y van a la cuenta.
import { Chess } from '../vendor/chess.js';
import { openPdf, configurePdf, diagramPictures, wordsOf, turnNear, sideBelow, placementToFen, flipPlacement } from '../vendor/libros/lector.js';

const $ = (s) => document.querySelector(s);
const aqui = (r) => new URL(r, import.meta.url).href;
configurePdf({ workerSrc: aqui('../vendor/libros/pdf.worker.min.mjs'), assets: aqui('../vendor/libros/') });
const PIEZA = { k: ['king', 'rey'], q: ['queen', 'dama'], r: ['rook', 'torre'], b: ['bishop', 'alfil'], n: ['knight', 'caballo'], p: ['pawn', 'peón'] };
const chico = matchMedia('(max-width: 699px)');
const el = (t, clase, texto) => { const e = document.createElement(t); if (clase) e.className = clase; if (texto != null) e.textContent = texto; return e; };
let X = null;

/* ---------------------------------------------------------------- guardado en este equipo */
const base = new Promise((ok) => {
  try {
    const r = indexedDB.open('jaque-libros', 1);
    r.onupgradeneeded = () => { for (const n of ['libros', 'lecturas']) r.result.createObjectStore(n, { keyPath: 'id' }); };
    r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ok(null);
  } catch { ok(null); }
});
async function bd(tabla, modo, f) {
  const b = await base; if (!b) return null;
  return new Promise((ok) => { try { const q = f(b.transaction(tabla, modo).objectStore(tabla)); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); } catch { ok(null); } });
}
const poner = (t, v) => bd(t, 'readwrite', (s) => s.put(v));
const guardarLibro = (l) => poner('libros', { id: l.id, nombre: l.nombre, archivo: l.archivo, pagina: actual, total: l.total, abierto: Date.now() });
// El mismo PDF se reconoce aunque cambie de nombre, y en cualquier dispositivo: así calzan sus posiciones guardadas.
async function idDe(f) {
  const partes = [f.slice(0, 262144), f.slice(-65536), String(f.size)];
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob(partes).arrayBuffer()));
  return [...h.slice(0, 10)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ---------------------------------------------------------------- lectores (uno para los clics, otro busca en segundo plano) */
function crearLector() {
  const w = new Worker(aqui('./libros-worker.js'), { type: 'module' }), espera = new Map(); let n = 0;
  w.onmessage = ({ data: m }) => { const e = espera.get(m.id); espera.delete(m.id); if (e) m.error ? e[1](new Error(m.error)) : e[0](m.valor); };
  w.onerror = (ev) => { for (const e of espera.values()) e[1](new Error(ev.message || 'lector')); espera.clear(); };
  return (m, imagen) => new Promise((ok, no) => { const id = ++n; espera.set(id, [ok, no]); w.postMessage({ ...m, id, imagen }, [imagen]); });
}
let clics = null, fondo = null;

/* ---------------------------------------------------------------- lista de libros (Estudiar > Mis libros) */
export async function abrirLista(ctx) {
  X = ctx;
  const cuerpo = $('#booksBody');
  if (!$('#lbArchivo')) {
    cuerpo.innerHTML = `<h2 style="margin-bottom:2px">Mis libros</h2>
      <p class="muted small" style="margin-top:0">Abre un libro de ajedrez en PDF, pincha un diagrama y juégalo en el tablero con Stockfish.</p>
      <input type="file" id="lbArchivo" accept="application/pdf,.pdf"><label class="lb-soltar" for="lbArchivo"><b class="btn primary">Abrir PDF</b><span class="muted small">El libro no sale de tu equipo: no lo subimos a ninguna parte.</span></label>
      <p class="lgerr small" id="lbErr" role="alert"></p><div id="lbLista"></div>`;
    $('#lbArchivo').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) abrir(f); };
    const z = cuerpo.querySelector('.lb-soltar');
    z.ondragover = (e) => { e.preventDefault(); z.classList.add('encima'); };
    z.ondragleave = () => z.classList.remove('encima');
    z.ondrop = (e) => { e.preventDefault(); z.classList.remove('encima'); const f = e.dataTransfer.files[0]; if (f) abrir(f); };
  }
  const ls = ((await bd('libros', 'readonly', (s) => s.getAll())) || []).sort((a, b) => b.abierto - a.abierto);
  const porLibro = new Map();
  for (const p of X.guardadas()) porLibro.set(p.bk, (porLibro.get(p.bk) || []).concat(p));
  $('#lbLista').innerHTML = ls.length ? '<h3 style="margin:20px 0 2px">Tus libros</h3>' : '';
  for (const l of ls) {
    const n = porLibro.get(l.id)?.length || 0, f = el('div', 'lb-fila'), a = el('button', 'ccard'), t = el('b', '', l.nombre), x = el('button', 'btn small ghost', 'Quitar');
    a.append(t, el('div', 'muted small', `Página ${l.pagina} de ${l.total}${n ? ` · ${n} ${n === 1 ? 'posición guardada' : 'posiciones guardadas'}` : ''}`));
    a.onclick = () => abrir(l.archivo, l);
    x.setAttribute('aria-label', `Quitar ${l.nombre}`);
    x.onclick = async () => {
      if (!confirm(`¿Quitar «${l.nombre}» de este equipo?${n ? ' Tus posiciones guardadas se conservan en Mis estudios.' : ''}`)) return;
      await bd('libros', 'readwrite', (s) => s.delete(l.id));
      await bd('lecturas', 'readwrite', (s) => s.delete(IDBKeyRange.bound(l.id + '|', l.id + '|\uffff')));
      abrirLista(X);
    };
    const r = el('button', 'btn small ghost', 'Renombrar'); r.setAttribute('aria-label', `Renombrar ${l.nombre}`);
    r.onclick = async () => {
      const v = prompt('Nombre del libro', l.nombre)?.trim().slice(0, 72); if (!v || v === l.nombre) return;
      await poner('libros', { ...l, nombre: v }); await X.renombrar(l.id, v); abrirLista(X);
    };
    f.append(a, r, x); $('#lbLista').append(f);
  }
}

/* ---------------------------------------------------------------- pantalla del libro */
let libro = null, hojas = [], zoom = 1, actual = 1, carga = 0;
const ANCHO_LECTURA = 1424;   // ancho con el que se lee cada página
const bi = (id, icono, label) => `<button class="btn ghost lb-i" id="${id}" aria-label="${label}">${X.ico(icono)}</button>`;

function armarPantalla() {
  if ($('#lbHojas')) return;
  $('#book').innerHTML = `<header class="topbar lb-cab"><button class="btn ghost" id="lbVolver">‹ Libros</button><div class="lb-titulo" id="lbTitulo"></div>
      <div class="lb-nav">${bi('lbAntes', 'prev', 'Página anterior')}<input id="lbPag" inputmode="numeric" aria-label="Página"><span class="muted small" id="lbTotal"></span>${bi('lbDespues', 'next', 'Página siguiente')}
      <button class="btn ghost lb-i lb-zoom" id="lbMenos" aria-label="Alejar">−</button><button class="btn ghost lb-i lb-zoom" id="lbMas" aria-label="Acercar">+</button></div></header>
    <div class="lb-main"><div id="lbLector" tabindex="0" aria-label="Libro"><div id="lbHojas"></div></div>
      <aside id="lbPanel" aria-label="Tablero de análisis">
        <div class="lb-origen"><b id="lbDonde">Pincha un diagrama</b><button class="btn small" id="lbEditar">Corregir</button>${bi('lbCerrar', 'x', 'Cerrar tablero')}</div>
        <p class="lb-aviso hidden" id="lbAviso" role="status"></p>
        <div class="lb-mesa"><div class="lb-barra" id="lbBarra"><i></i></div><div class="lb-tablero"><div id="lbBoard" class="board"></div><div class="promo hidden" id="lbPromo"></div></div></div>
        <div id="lbEditor" class="hidden"><canvas id="lbRecorte"></canvas><p class="muted small">Elige una pieza y toca las casillas. Con la misma pieza, la borras.</p>
          <div class="lb-paleta" id="lbPaleta"></div><div class="row gap lb-fila2"><button class="btn small" id="lbVuelta">Dar vuelta</button><button class="btn small" id="lbVaciar">Vaciar</button><button class="btn small primary" id="lbHecho">Listo</button></div></div>
        <div class="lb-mandos"><div class="seg" id="lbTurno" role="group" aria-label="Quién juega"><button data-v="w">Blancas</button><button data-v="b">Negras</button></div>
          ${bi('lbGirar', 'flip', 'Girar tablero')}${bi('lbCero', 'first', 'Volver al diagrama')}${bi('lbAtras', 'prev', 'Jugada anterior')}${bi('lbSigue', 'next', 'Jugada siguiente')}</div>
        <div class="lb-jugadas hidden" id="lbJugadas"></div>
        <div id="lbEval"><div class="lb-nota"><b id="lbNota">–</b><span class="muted small" id="lbProf"></span><button class="btn small ghost" id="lbMotor" aria-pressed="true">Ocultar motor</button></div><div id="lbLineas"></div></div>
        <button class="btn primary big" id="lbGuardar">Guardar para repasar</button>
        <div id="lbGuardadas"></div></aside></div>`;
  enlazar();
}

async function abrir(archivo, guardado) {
  $('#lbErr').textContent = '';
  if (typeof OffscreenCanvas === 'undefined') { $('#lbErr').textContent = 'Tu navegador es muy antiguo para leer diagramas. En iPad y iPhone se necesita iOS 16.4 o posterior.'; return; }
  const mio = ++carga; let doc, id;
  X.toast('Abriendo el libro…');
  try { [doc, id] = await Promise.all([openPdf(archivo), guardado?.id ?? idDe(archivo)]); }
  catch (e) { $('#lbErr').textContent = e?.name === 'PasswordException' ? 'Este PDF tiene contraseña. Abre una copia sin contraseña.' : 'No pudimos abrir ese archivo. Revisa que sea un PDF.'; return; }
  if (mio !== carga) return doc.destroy();
  const previo = guardado ?? (await bd('libros', 'readonly', (s) => s.get(id)));
  armarPantalla();
  libro = { id, nombre: previo?.nombre ?? archivo.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim(), doc, archivo, total: doc.numPages };
  actual = Math.min(previo?.pagina ?? 1, libro.total); zoom = 1; sel = null; enPagina = null;
  guardarLibro(libro); X.track('book_open', { paginas: libro.total });
  X.show('book');
  $('#lbTitulo').textContent = libro.nombre; $('#lbTotal').textContent = `de ${libro.total}`; $('#lbPag').value = actual;
  $('#lbDonde').textContent = 'Pincha un diagrama'; aviso(''); if (editando) salirEditor();
  cargarFen(new Chess().fen()); pintarGuardadas();
  await armarHojas(); if (mio !== carga) return;
  irA(actual);
  clics ??= crearLector(); if (!chico.matches) fondo ??= crearLector();
}
function cerrar() {
  carga++; vista.disconnect(); parar(); $('#lbHojas').replaceChildren(); hojas = []; $('#lbPanel').classList.remove('ver');
  if (libro) { guardarLibro(libro); libro.doc.destroy(); libro = null; }
  X.volver();
}

let vista = { disconnect() {} };
async function armarHojas() {
  vista.disconnect(); $('#lbHojas').replaceChildren(); hojas = [];
  const l = libro, p1 = (await l.doc.getPage(1)).getViewport({ scale: 1 });
  if (libro !== l) return;
  for (let n = 1; n <= l.total; n++) {
    const e = el('div', 'lb-hoja'); e.dataset.n = n;
    hojas[n] = { n, e, razon: p1.height / p1.width, diagramas: null, cerca: false };
    e.onclick = (ev) => pinchar(hojas[n], ev);
    $('#lbHojas').append(e);
  }
  medir();
  vista = new IntersectionObserver((es) => { for (const x of es) { const h = hojas[x.target.dataset.n]; if (!h || h.e !== x.target) continue; h.cerca = x.isIntersecting; h.cerca ? dibujar(h) : soltar(h); } }, { root: $('#lbLector'), rootMargin: '60% 0px' });
  for (const h of hojas) if (h) vista.observe(h.e);
}
function medir() {
  const w = Math.round(Math.max(240, $('#lbLector').clientWidth - 24) * zoom);
  for (const h of hojas) if (h) { h.e.style.width = w + 'px'; h.e.style.height = Math.round(w * h.razon) + 'px'; }
}
function soltar(h) { h.tarea?.cancel?.(); h.tarea = null; h.ancho = 0; const c = h.e.querySelector('canvas'); if (c) { c.width = 0; c.remove(); } }
async function dibujar(h) {
  const ancho = Math.min(2600, Math.round(h.e.clientWidth * Math.min(2, devicePixelRatio || 1)));
  if (h.ancho === ancho) return; h.ancho = ancho;
  const l = libro, pg = await l.doc.getPage(h.n), v1 = pg.getViewport({ scale: 1 });
  if (libro !== l || !h.cerca || h.ancho !== ancho) return;
  const r = v1.height / v1.width; if (Math.abs(r - h.razon) > 0.002) { h.razon = r; h.e.style.height = Math.round(h.e.clientWidth * r) + 'px'; }
  const v = pg.getViewport({ scale: ancho / v1.width }), c = el('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
  h.tarea?.cancel?.(); const t = (h.tarea = pg.render({ canvas: c, viewport: v }));
  try { await t.promise; } catch { return; }
  if (libro !== l || h.ancho !== ancho) return;
  h.e.querySelector('canvas')?.remove(); h.e.prepend(c);
  leerPagina(h);
}
async function imagenDe(h) {
  const pg = await libro.doc.getPage(h.n), v = pg.getViewport({ scale: ANCHO_LECTURA / pg.getViewport({ scale: 1 }).width });
  const c = el('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
  await pg.render({ canvas: c, viewport: v }).promise;
  const b = await createImageBitmap(c); c.width = 0; return b;
}

let leyendo = false; const porLeer = new Set();
async function leerPagina(h) {
  if (h.diagramas) return pintarDiagramas(h);
  porLeer.add(h); if (leyendo) return; leyendo = true;
  try {
    while (porLeer.size) {
      const s = [...porLeer].sort((a, b) => Math.abs(a.n - actual) - Math.abs(b.n - actual))[0]; porLeer.delete(s);   // primero la que se está mirando
      if (!libro || !s.cerca || s.diagramas || hojas[s.n] !== s) continue;
      const l = libro, g = await bd('lecturas', 'readonly', (t) => t.get(`${l.id}|${s.n}`));
      if (libro !== l) continue;
      if (g) { s.diagramas = g.diagramas; pintarDiagramas(s); continue; }
      if (!fondo) continue;
      const pistas = await diagramPictures(l.doc, s.n).catch(() => []);
      if (libro !== l) continue;
      const ds = await fondo({ tipo: 'pagina', pistas }, await imagenDe(s));
      if (libro !== l) continue;
      const palabras = await wordsOf(l.doc, s.n).catch(() => []), ya = s.sueltos ?? [];
      if (libro !== l) continue;
      s.diagramas = [...ya, ...ds.map((d) => completar(d, palabras)).filter((d) => !ya.some((o) => encima(o, d)))];
      guardarLectura(s); pintarDiagramas(s);
    }
  } catch (e) { console.warn('libros', e); } finally { leyendo = false; }
}
const encima = (a, b) => { const x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2; return x > a.x0 && x < a.x1 && y > a.y0 && y < a.y1; };
const guardarLectura = (h) => { if (libro && h.diagramas) poner('lecturas', { id: `${libro.id}|${h.n}`, diagramas: h.diagramas }); };
// Lado y turno: lo que diga el texto o la marca del libro
function completar(d, palabras) {
  const placement = sideBelow(palabras, d) === 'black' ? flipPlacement(d.placement) : d.placement;
  return { ...d, placement, turno: turnNear(palabras, d) ?? d.turn ?? null };
}
function pintarDiagramas(h) {
  h.e.querySelectorAll('.lb-diag').forEach((e) => e.remove());
  for (const d of h.diagramas ?? h.sueltos ?? []) {
    const b = el('button', 'lb-diag' + (d.min < 0.6 && !d.corregido ? ' mal' : '') + (sel?.d === d ? ' sel' : ''));
    b.setAttribute('aria-label', `Abrir diagrama, página ${h.n}`);
    const m = (d.x1 - d.x0) * 0.02, my = m / h.razon;
    Object.assign(b.style, { left: (d.x0 - m) * 100 + '%', top: (d.y0 - my) * 100 + '%', width: (d.x1 - d.x0 + 2 * m) * 100 + '%', height: (d.y1 - d.y0 + 2 * my) * 100 + '%' });
    b.onclick = (ev) => { ev.stopPropagation(); mostrar(h, d); };
    h.e.append(b);
  }
}
async function pinchar(h, ev) {
  if (h.e.querySelector('.lb-gira')) return;
  const r = h.e.getBoundingClientRect(), fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height, l = libro;
  const g = el('div', 'lb-gira'); g.style.left = fx * 100 + '%'; g.style.top = fy * 100 + '%'; h.e.append(g);
  try {
    const d0 = await clics({ tipo: 'clic', fx, fy }, await imagenDe(h));
    if (libro !== l) return;
    if (!d0) return X.toast('No encontramos un diagrama ahí. Prueba al centro del tablero.', 3200);
    let d = completar(d0, await wordsOf(l.doc, h.n).catch(() => []));
    if (libro !== l) return;
    const ya = (h.diagramas ?? h.sueltos ?? []).find((o) => encima(o, d));
    if (ya) d = ya; else if (h.diagramas) { h.diagramas.push(d); guardarLectura(h); } else (h.sueltos ??= []).push(d);
    mostrar(h, d);
  } catch (e) { console.warn('libros', e); if (libro === l) X.toast('No pudimos leer esta página. Revisa tu conexión e inténtalo de nuevo.', 3500); } finally { g.remove(); }
}
function irA(n) { n = Math.max(1, Math.min(libro.total, n | 0 || 1)); $('#lbLector').scrollTop = hojas[n].e.offsetTop - 12; }
function remedir() {
  if (!libro || !hojas[actual] || !$('#book').classList.contains('active')) return;
  const L = $('#lbLector'), h = hojas[actual], f = (L.scrollTop - h.e.offsetTop) / h.e.offsetHeight;
  medir(); L.scrollTop = h.e.offsetTop + f * h.e.offsetHeight;
  for (const x of hojas) if (x?.cerca) dibujar(x);
}

/* ---------------------------------------------------------------- posición y tablero */
let sel = null, enPagina = null;             // diagrama abierto { h, d } y su página
let cg = null, inicio = new Chess().fen(), linea = [], pos = 0, juego = new Chess(), girado = false;
let editando = false, pieza = 'P', mapa = {}, turnoEd = 'w', enDiagrama = true;
const aviso = (t) => { $('#lbAviso').textContent = t; $('#lbAviso').classList.toggle('hidden', !t); };

// null si la posición sirve; si no, qué le falta
function problema(fen) {
  const p = fen.split(' ')[0], filas = p.split('/');
  if (p.split('K').length !== 2 || p.split('k').length !== 2) return 'Tiene que haber un rey de cada color.';
  if (/p/i.test(filas[0] + filas[7])) return 'Hay peones en la primera o la última fila.';
  try { new Chess(fen); } catch { return 'La posición no es válida.'; }
  return null;
}
// si el rey del que NO juega está en jaque, el turno es del otro
function turnoImposible(fen) {
  try { const c = new Chess(fen), t = c.turn(), rey = c.board().flat().find((x) => x && x.type === 'k' && x.color !== t); return c.isAttacked(rey.square, t); } catch { return false; }
}
const otro = (t) => (t === 'w' ? 'b' : 'w');
function mostrar(h, d) {
  sel = { h, d }; enPagina = h.n;
  document.querySelectorAll('.lb-diag.sel').forEach((e) => e.classList.remove('sel')); pintarDiagramas(h);
  $('#lbDonde').textContent = `Página ${h.n}`;
  if (editando) salirEditor();
  let t = d.turno ?? 'w', fen = placementToFen(d.placement, t); const mal = problema(fen);
  if (!mal && turnoImposible(fen)) { t = otro(t); fen = placementToFen(d.placement, t); }
  aviso(mal ? `${mal} Corrige el diagrama antes de analizarlo.` : d.min < 0.6 && !d.corregido ? 'No estamos seguros de esta lectura. Compárala con el libro.' : '');
  $('#lbPanel').classList.add('ver'); $('#lbPanel').scrollTop = 0;
  if (mal) { leerMapa(d.placement); turnoEd = t; enDiagrama = true; entrarEditor(); } else cargarFen(fen);
  requestAnimationFrame(() => cg?.redrawAll());
}
function cargarFen(fen) { inicio = fen; linea = []; pos = 0; rehacer(); }
function rehacer() { juego = new Chess(inicio); for (const m of linea.slice(0, pos)) juego.move(m); pintar(); analizar(); }
function jugar(m) {
  let r; try { r = juego.move(m); } catch { pintar(); return; }
  linea = linea.slice(0, pos); linea.push(r.san); pos++; X.moveSound(r, juego); pintar(); analizar();
}
async function alMover(from, to) {
  const ms = juego.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (ms.length < 2) return jugar({ from, to });
  const p = await coronar(juego.turn()); p ? jugar({ from, to, promotion: p }) : pintar();
}
function coronar(color) {
  return new Promise((ok) => {
    const e = $('#lbPromo'), g = color === 'w' ? '♕♖♗♘' : '♛♜♝♞';
    e.innerHTML = ['q', 'r', 'b', 'n'].map((k, i) => `<button data-p="${k}" aria-label="${PIEZA[k][1]}">${g[i]}</button>`).join('');
    e.classList.remove('hidden');
    e.onclick = (ev) => { const b = ev.target.closest('button'); e.classList.add('hidden'); ok(b ? b.dataset.p : null); };
  });
}
function pintar() {
  if (!cg) return;
  const t = editando ? turnoEd : juego.turn(), ult = !editando && pos ? juego.history({ verbose: true }).at(-1) : null;
  cg.set({ fen: editando ? aPlacement() : juego.fen(), orientation: girado ? 'black' : 'white', turnColor: t === 'w' ? 'white' : 'black',
    lastMove: ult ? [ult.from, ult.to] : undefined, check: !editando && juego.isCheck() ? (t === 'w' ? 'white' : 'black') : false,
    selectable: { enabled: !editando }, draggable: { enabled: !editando, showGhost: true },
    movable: { free: false, color: editando ? undefined : t === 'w' ? 'white' : 'black', dests: editando ? new Map() : X.dests(juego), showDests: true } });
  document.querySelectorAll('#lbTurno button').forEach((b) => { b.classList.toggle('on', b.dataset.v === t); b.setAttribute('aria-pressed', b.dataset.v === t); b.disabled = !editando && pos > 0; });
  $('#lbAtras').disabled = $('#lbCero').disabled = editando || !pos; $('#lbSigue').disabled = editando || pos >= linea.length;
  $('#lbBarra').classList.toggle('g', girado);
  const g = !editando && enPagina && X.guardadas().some((p) => p.bk === libro?.id && mismo(p.fen, juego.fen()));
  $('#lbGuardar').disabled = editando || !enPagina || g || juego.isGameOver(); $('#lbGuardar').textContent = g ? 'Guardada para repasar' : !editando && enPagina && juego.isGameOver() ? 'La partida ya terminó aquí' : 'Guardar para repasar';
  const [, turno, , , , num] = inicio.split(' '), J = $('#lbJugadas'); let n = +num || 1, negras = turno === 'b';
  J.replaceChildren(); J.classList.toggle('hidden', editando || !linea.length);
  linea.forEach((san, i) => {
    if (!negras || !i) J.append(`${n}${negras ? '…' : '.'} `);
    const b = el('button', i === pos - 1 ? 'ya' : ''); b.innerHTML = X.fig(X.esc(san)); b.onclick = () => { pos = i + 1; rehacer(); }; J.append(b);
    if (negras) n++; negras = !negras;
  });
}
const mismo = (a, b) => a.split(' ').slice(0, 2).join() === b.split(' ').slice(0, 2).join();

/* ---------------------------------------------------------------- corregir */
function leerMapa(p) { mapa = {}; p.split('/').forEach((fila, r) => { let f = 0; for (const x of fila) if (+x) f += +x; else mapa['abcdefgh'[f++] + (8 - r)] = x; }); }
const aPlacement = () => [8, 7, 6, 5, 4, 3, 2, 1].map((r) => { let s = '', n = 0; for (const f of 'abcdefgh') { const p = mapa[f + r]; if (p) { s += (n || '') + p; n = 0; } else n++; } return s + (n || ''); }).join('/');
function pintarPaleta() {
  $('#lbPaleta').replaceChildren(...[...'KQRBNP', 'x', ...'kqrbnp'].map((p) => {
    const v = p === 'x' ? null : p, b = el('button', pieza === v ? 'on' : ''); b.setAttribute('aria-pressed', pieza === v);
    if (v) { const [en, es] = PIEZA[v.toLowerCase()], w = v === v.toUpperCase(); b.setAttribute('aria-label', `${es} ${w ? 'blanco' : 'negro'}`); const g = el('span', 'cg-wrap'); g.append(el('piece', `${en} ${w ? 'white' : 'black'}`)); b.append(g); }
    else { b.setAttribute('aria-label', 'Borrar'); b.innerHTML = X.ico('x'); }
    b.onclick = () => { pieza = v; pintarPaleta(); }; return b;
  }));
}
function entrarEditor() {
  editando = true; parar(); $('#lbEditor').classList.remove('hidden'); $('#lbEditar').classList.add('hidden'); $('#lbEval').classList.add('hidden');
  // en el celular el panel tapa el libro: se muestra el recorte del diagrama para comparar
  const c = $('#lbRecorte'), o = sel?.h.e.querySelector('canvas'); c.classList.toggle('hidden', !o || !chico.matches);
  if (o && chico.matches) {
    const { d } = sel, m = (d.x1 - d.x0) * 0.07, x = Math.max(0, d.x0 - m) * o.width, w = (d.x1 - d.x0 + 2 * m) * o.width, y = Math.max(0, d.y0 * o.height - m * o.width), al = (d.y1 - d.y0) * o.height + 2 * m * o.width;
    c.width = 480; c.height = Math.round(480 * al / w); c.getContext('2d').drawImage(o, x, y, w, al, 0, 0, c.width, c.height);
  }
  pintarPaleta(); pintar();
}
function salirEditor() { editando = false; $('#lbEditor').classList.add('hidden'); $('#lbEditar').classList.remove('hidden'); $('#lbEval').classList.remove('hidden'); }
function listo() {
  const p = aPlacement(); let fen = placementToFen(p, turnoEd); const mal = problema(fen);
  if (mal) return aviso(mal);
  if (turnoImposible(fen)) { fen = placementToFen(p, otro(turnoEd)); if (turnoImposible(fen)) return aviso('Los dos reyes están en jaque.'); turnoEd = otro(turnoEd); }
  if (sel && enDiagrama) { Object.assign(sel.d, { placement: p, turno: turnoEd, corregido: true }); guardarLectura(sel.h); pintarDiagramas(sel.h); }
  aviso(''); salirEditor(); cargarFen(fen);
}
function ponerTurno(t) {
  if (editando) { turnoEd = t; return pintar(); }
  if (juego.turn() === t) return;
  const fen = placementToFen(inicio.split(' ')[0], t);
  if (turnoImposible(fen)) return X.toast(`No puede ser: el rey ${t === 'w' ? 'negro' : 'blanco'} está en jaque.`, 3000);
  if (sel) { sel.d.turno = t; guardarLectura(sel.h); }
  cargarFen(fen);
}

/* ---------------------------------------------------------------- Stockfish: el mismo motor del análisis */
let quiere = null, busca = false, analisis = null, lineas = [], activo = true, cuadro = 0;
async function analizar() {
  lineas = []; analisis = null; pintarEval();
  if (!activo || editando || !$('#book').classList.contains('active')) return;
  if (juego.isGameOver()) { quiere = null; if (busca) X.motor().stop(); const m = juego.isCheckmate(); $('#lbNota').textContent = m ? 'Mate' : 'Tablas'; $('#lbProf').textContent = m ? `Ganan las ${juego.turn() === 'w' ? 'negras' : 'blancas'}` : ''; altura(m ? (juego.turn() === 'w' ? 0 : 100) : 50); return; }
  quiere = juego.fen();
  if (busca) return X.motor().stop();
  busca = true;
  try {
    while (quiere) {
      const f = quiere; quiere = null; analisis = f;
      const ver = (ls) => { if (analisis === f && !quiere) { lineas = ls; cuadro ||= setTimeout(() => { cuadro = 0; pintarEval(); }, 120); } };
      const r = await X.motor().search(f, 'go depth 22 movetime 12000', 3, (_, todas) => ver(Object.keys(todas).sort().map((k) => todas[k])));
      if (r.multi.length) ver(r.multi);
    }
  } catch (e) { console.warn('libros: motor', e); } finally { busca = false; }
}
function parar() { quiere = null; analisis = null; lineas = []; if (busca) X.motor().stop(); if (cg) pintarEval(); }
const altura = (h) => { $('#lbBarra').firstElementChild.style.height = h + '%'; };
function pintarEval() {
  const fen = analisis, s = fen?.split(' ')[1] === 'b' ? -1 : 1, l = fen ? lineas[0] : null;
  const val = ({ score: x }) => (x.mate != null ? `${x.mate * s < 0 ? '−' : ''}M${Math.abs(x.mate)}` : `${x.cp * s > 0 ? '+' : x.cp * s < 0 ? '−' : ''}${(Math.abs(x.cp) / 100).toFixed(1).replace('.', ',')}`);
  $('#lbNota').textContent = l ? val(l) : '–'; $('#lbProf').textContent = l ? `Profundidad ${l.depth}` : activo && !editando ? 'Pensando…' : '';
  altura(l ? (l.score.mate != null ? (l.score.mate * s > 0 ? 100 : 0) : X.winPct(l.score.cp * s)) : 50);
  $('#lbLineas').replaceChildren(...(l ? lineas : []).map((x) => {
    const b = el('button', 'lb-lin'), c = new Chess(fen), sans = [];
    try { for (const u of x.pv.slice(0, 10)) sans.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { /* línea cortada */ }
    b.innerHTML = `<b>${val(x)}</b><span>${sans.map((y) => X.fig(X.esc(y))).join(' ')}</span>`; b.title = 'Jugar la primera jugada de esta línea';
    b.onclick = () => { if (juego.fen() === fen) jugar(sans[0]); }; return b;
  }));
  const u = l?.pv[0]; cg?.setAutoShapes(u ? [{ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: 'green' }] : []);
}

/* ---------------------------------------------------------------- posiciones guardadas de este libro */
function pintarGuardadas() {
  const G = $('#lbGuardadas'), ps = X.guardadas().filter((p) => p.bk === libro?.id).sort((a, b) => a.pg - b.pg);
  G.innerHTML = ps.length ? '<h3>Guardadas de este libro</h3>' : '';
  for (const p of ps) {
    const f = el('div', 'lb-fila'), a = el('button', 'lb-g'), x = el('button', 'btn ghost lb-i'); x.innerHTML = X.ico('x'); x.setAttribute('aria-label', `Borrar posición de la página ${p.pg}`);
    a.append(el('span', '', `Página ${p.pg}`), el('span', 'muted small', p.fen.split(' ')[1] === 'w' ? 'juegan blancas' : 'juegan negras'));
    a.onclick = () => { if (editando) salirEditor(); sel = null; enPagina = p.pg; document.querySelectorAll('.lb-diag.sel').forEach((e) => e.classList.remove('sel')); aviso(''); $('#lbDonde').textContent = `Página ${p.pg}`; if (p.pg <= libro.total) irA(p.pg); cargarFen(p.fen); $('#lbPanel').scrollTop = 0; };
    x.onclick = async () => { await X.borrar(p); pintarGuardadas(); pintar(); };
    f.append(a, x); G.append(f);
  }
}

/* ---------------------------------------------------------------- eventos */
// Zoom con dos dedos: mientras dura se estira lo dibujado; al soltar se redibuja nítido, con el mismo punto bajo los dedos
function pellizco() {
  const L = $('#lbLector'), H = $('#lbHojas'); let z = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  L.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2 || !libro) return;
    const r = L.getBoundingClientRect(), x = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, y = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
    // el punto se recuerda como fracción de su hoja: los márgenes entre hojas no crecen con el zoom
    const h = hojas.find((q) => q && q.e.offsetTop + q.e.offsetHeight + 12 > y + L.scrollTop) ?? hojas[libro.total];
    z = { d: dist(e.touches), k: 1, x, y, h, fx: (x + L.scrollLeft - h.e.offsetLeft) / h.e.offsetWidth, fy: (y + L.scrollTop - h.e.offsetTop) / h.e.offsetHeight };
    H.style.transformOrigin = `${x + L.scrollLeft}px ${y + L.scrollTop}px`;
  }, { passive: true });
  L.addEventListener('touchmove', (e) => {
    if (!z || e.touches.length !== 2) return;
    e.preventDefault(); z.k = Math.max(0.5 / zoom, Math.min(3 / zoom, dist(e.touches) / z.d)); H.style.transform = `scale(${z.k})`;
  }, { passive: false });
  const fin = () => {
    if (!z) return; const q = z; z = null; H.style.transform = '';
    if (!libro || Math.abs(q.k - 1) < 0.03) return;
    zoom *= q.k; if (Math.abs(zoom - 1) < 0.06) zoom = 1;
    medir(); L.scrollTop = q.h.e.offsetTop + q.fy * q.h.e.offsetHeight - q.y; L.scrollLeft = q.h.e.offsetLeft + q.fx * q.h.e.offsetWidth - q.x;
    for (const h of hojas) if (h?.cerca) dibujar(h);
  };
  L.addEventListener('touchend', fin); L.addEventListener('touchcancel', fin);
}
function enlazar() {
  cg = X.Chessground($('#lbBoard'), { animation: { duration: 180 }, highlight: { lastMove: true, check: true }, drawable: { enabled: true }, movable: { free: false, events: { after: alMover } } });
  $('#lbVolver').onclick = cerrar;
  $('#lbAntes').onclick = () => irA(actual - 1); $('#lbDespues').onclick = () => irA(actual + 1);
  $('#lbPag').onchange = () => { irA(+$('#lbPag').value); $('#lbPag').value = actual; $('#lbPag').blur(); };
  const acercar = (k) => { zoom = Math.max(0.5, Math.min(3, zoom * k)); remedir(); };
  $('#lbMas').onclick = () => acercar(1.2); $('#lbMenos').onclick = () => acercar(1 / 1.2);
  pellizco();
  let gp, tm;
  $('#lbLector').addEventListener('scroll', () => {
    if (!libro || !hojas.length) return;
    const L = $('#lbLector'), y = L.scrollTop + L.clientHeight * 0.4; let n = 1;
    while (n < libro.total && hojas[n + 1]?.e.offsetTop <= y) n++;
    if (n === actual) return; actual = n; if (document.activeElement !== $('#lbPag')) $('#lbPag').value = n;
    clearTimeout(gp); const l = libro; gp = setTimeout(() => { if (libro === l) guardarLibro(l); }, 1200);
  }, { passive: true });
  new ResizeObserver(() => { clearTimeout(tm); tm = setTimeout(() => { remedir(); cg.redrawAll(); }, 150); }).observe($('#lbLector'));
  new ResizeObserver(() => cg.redrawAll()).observe($('#lbBoard'));
  $('#lbBoard').addEventListener('pointerdown', (e) => {
    if (!editando) return;
    const k = cg.getKeyAtDomPos([e.clientX, e.clientY]); if (!k) return;
    e.preventDefault(); if (pieza && mapa[k] !== pieza) mapa[k] = pieza; else delete mapa[k]; pintar();
  }, true);
  $('#lbEditar').onclick = () => { leerMapa(juego.fen().split(' ')[0]); turnoEd = juego.turn(); enDiagrama = pos === 0; entrarEditor(); };
  $('#lbVaciar').onclick = () => { mapa = {}; pintar(); };
  $('#lbVuelta').onclick = () => { leerMapa(flipPlacement(aPlacement())); pintar(); };
  $('#lbHecho').onclick = listo;
  $('#lbTurno').onclick = (e) => { const b = e.target.closest('button'); if (b) ponerTurno(b.dataset.v); };
  $('#lbGirar').onclick = () => { girado = !girado; pintar(); };
  $('#lbCero').onclick = () => { pos = 0; rehacer(); };
  $('#lbAtras').onclick = () => { pos--; rehacer(); };
  $('#lbSigue').onclick = () => { pos++; rehacer(); };
  $('#lbCerrar').onclick = () => { if (editando) { salirEditor(); aviso(''); rehacer(); } $('#lbPanel').classList.remove('ver'); };
  $('#lbMotor').onclick = () => { activo = !activo; $('#lbMotor').setAttribute('aria-pressed', activo); $('#lbMotor').textContent = activo ? 'Ocultar motor' : 'Mostrar motor'; $('#lbBarra').classList.toggle('no', !activo); activo ? analizar() : parar(); };
  $('#lbGuardar').onclick = async () => {
    const b = $('#lbGuardar'); b.disabled = true;
    const u = analisis && mismo(analisis, juego.fen()) && lineas[0]?.depth >= 16 ? lineas[0].pv[0] : null;
    if (await X.guardar({ bk: libro.id, titulo: libro.nombre, pg: enPagina, fen: juego.fen(), best: u })) X.toast('Guardada. La repasas en Entrenar › Posiciones de tus libros', 3500);
    if (libro) { pintarGuardadas(); pintar(); }
  };
  document.addEventListener('keydown', (e) => {
    if (!$('#book').classList.contains('active') || /INPUT|TEXTAREA/.test(e.target.tagName) || editando) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); if (pos) $('#lbAtras').click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (pos < linea.length) $('#lbSigue').click(); }
    else if (e.key === 'Escape') $('#lbCerrar').click();
  });
}
