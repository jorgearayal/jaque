// Partidas online entre amigos por WebRTC (PeerJS, sin servidor propio).
// El anfitrión crea un código; el invitado se conecta con el link.
const PREFIX = 'jaque-v1-';
// ?peer=localhost:9000 permite probar con un servidor PeerJS local
const PQ = new URLSearchParams(location.search).get('peer');
const PEER_OPTS = PQ ? { host: PQ.split(':')[0], port: +PQ.split(':')[1], path: '/', secure: false, debug: 0 } : { debug: 0 };
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHA[Math.floor(Math.random() * ALPHA.length)];
  return s;
}

export class Link {
  constructor(handlers) {
    this.h = handlers; // onOpen, onData, onClose, onError, onStatus
    this.peer = null;
    this.conn = null;
    this.role = null;
    this.code = null;
    this.closed = false;
  }

  host(code) {
    this.role = 'host';
    this.code = code;
    this._makePeer(PREFIX + code, () => {
      this.h.onStatus && this.h.onStatus('waiting');
    });
    this.peer.on('connection', (conn) => {
      // si el rival recargó la página, la conexión vieja puede seguir "abierta" un rato: gana la nueva
      const old = this.conn;
      this._bind(conn);
      conn.on('open', () => { if (old && old !== conn) { this._stale = old; try { old.close(); } catch {} } });
    });
  }

  join(code) {
    this.role = 'guest';
    this.code = code;
    this._makePeer(undefined, () => this._connect());
  }

  _connect() {
    if (this.closed || this.connected) return;
    this.h.onStatus && this.h.onStatus('connecting');
    const conn = this.peer.connect(PREFIX + this.code, { reliable: true, serialization: 'json' });
    this._bind(conn);
    // si no abre en 12 s, reintentar
    clearTimeout(this._t);
    this._t = setTimeout(() => {
      if (!conn.open && !this.closed) { try { conn.close(); } catch {} this._connect(); }
    }, 12000);
  }

  _makePeer(id, onOpen, tries = 0) {
    const peer = id ? new window.Peer(id, PEER_OPTS) : new window.Peer(PEER_OPTS);
    this.peer = peer;
    let first = true;
    peer.on('open', () => { if (first) { first = false; onOpen(); } });
    peer.on('disconnected', () => { if (!this.closed) setTimeout(() => { try { peer.reconnect(); } catch {} }, 1500); });
    peer.on('error', (err) => {
      if (this.closed) return;
      const type = err && err.type;
      if (type === 'unavailable-id' && tries < 8) {
        // el id del anfitrión sigue tomado (p. ej. recargó la página): reintentar
        peer.destroy();
        setTimeout(() => this._makePeer(id, onOpen, tries + 1), 2500);
        return;
      }
      if (type === 'peer-unavailable') {
        this.h.onStatus && this.h.onStatus('not-found');
        setTimeout(() => this._connect(), 4000);
        return;
      }
      if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        this.h.onStatus && this.h.onStatus('network');
        return;
      }
      this.h.onError && this.h.onError(err);
    });
  }

  _bind(conn) {
    conn.on('open', () => {
      clearTimeout(this._t);
      this.conn = conn;
      this.h.onOpen && this.h.onOpen();
    });
    conn.on('data', (d) => this.h.onData && this.h.onData(d));
    conn.on('close', () => {
      if (this.conn !== conn || this._stale === conn) return;
      this.conn = null;
      if (this.closed) return;
      this.h.onClose && this.h.onClose();
      if (this.role === 'guest') setTimeout(() => this._connect(), 2000);
    });
    conn.on('error', () => {});
  }

  send(msg) {
    if (this.conn && this.conn.open) { this.conn.send(msg); return true; }
    return false;
  }

  get connected() { return !!(this.conn && this.conn.open); }

  destroy() {
    this.closed = true;
    clearTimeout(this._t);
    try { this.conn && this.conn.close(); } catch {}
    try { this.peer && this.peer.destroy(); } catch {}
  }
}
