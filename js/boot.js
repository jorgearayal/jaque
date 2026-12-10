// Arranque: si llegan datos de la mudanza (desde la dirección antigua de la app), se guardan
// antes de que la app lea lo almacenado; después se carga la app.
const NEW_HOST = 'andeschess.cl';
const OLD_BRIDGE = 'https://jorgearayal.github.io/chess-learning/mudanza.html';

async function unpack(b64) {
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}
function hasLocalData() {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('jaque.') && k !== 'jaque.mudanza') return true;
  }
  return false;
}

const m = location.hash.match(/^#mudanza=([A-Za-z0-9_-]+)$/);
if (m) {
  history.replaceState(null, '', location.pathname + location.search);   // no dejar los datos en la dirección
  let note = 'empty';
  if (m[1] !== 'vacia') {
    try {
      const pkg = await unpack(m[1]);
      const keys = pkg && pkg.v === 1 && pkg.data && typeof pkg.data === 'object' ? Object.keys(pkg.data).filter((k) => /^jaque\.[a-z0-9_]+$/i.test(k)) : [];
      if (keys.length && (!hasLocalData() || confirm('Ya hay datos de AndesChess en este navegador. ¿Reemplazarlos por los de la dirección anterior?'))) {
        for (const k of keys) if (typeof pkg.data[k] === 'string' && pkg.data[k].length < 4e6) localStorage.setItem(k, pkg.data[k]);
        note = 'ok';
      } else note = keys.length ? 'kept' : 'empty';
    } catch { note = 'error'; }
  }
  try { localStorage.setItem('jaque.mudanza', JSON.stringify({ done: true, note, at: Date.now() })); } catch {}
}

// aviso para traer los datos (solo en la dirección nueva, una vez, y si este navegador no tiene datos)
window.__mudanza = {
  offer: location.hostname === NEW_HOST && !localStorage.getItem('jaque.mudanza') && !hasLocalData(),
  url: OLD_BRIDGE,
  result: (() => { try { return JSON.parse(localStorage.getItem('jaque.mudanza'))?.note; } catch { return null; } })(),
  dismiss() { try { localStorage.setItem('jaque.mudanza', JSON.stringify({ done: true, note: 'dismissed', at: Date.now() })); } catch {} },
};

await import('./app.js');
