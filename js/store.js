// Persistencia local: perfil, ratings, historial y partida en curso.
const KEY = 'jaque.v1';

const DEFAULT = {
  name: 'Jugador',
  sound: true,
  ratings: {
    bot: { r: 1200, games: 0, w: 0, d: 0, l: 0 },
    online: { r: 1200, games: 0, w: 0, d: 0, l: 0 },
  },
  lastSetup: { level: 4, color: 'w', tc: '10+0' },
  games: [],
};

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT);
    const d = JSON.parse(raw);
    return { ...structuredClone(DEFAULT), ...d, ratings: { ...structuredClone(DEFAULT).ratings, ...(d.ratings || {}) } };
  } catch { return structuredClone(DEFAULT); }
}

export const state = load();

export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
}

export function setSession(key, val) {
  try { val == null ? localStorage.removeItem('jaque.' + key) : localStorage.setItem('jaque.' + key, JSON.stringify(val)); } catch {}
}
export function getSession(key) {
  try { return JSON.parse(localStorage.getItem('jaque.' + key)); } catch { return null; }
}

// Elo: score = 1 gana, 0.5 tablas, 0 pierde
// Rating vs bot por categoría de ritmo (sin cuenta). Cada categoría parte del rating único anterior.
export function botCat(cat) {
  state.ratings.botc ||= {};
  return (state.ratings.botc[cat] ||= { r: state.ratings.bot.r, games: 0 });
}

export function applyElo(pool, oppRating, score, cat) {
  const p = state.ratings[pool];
  const c = pool === 'bot' && cat ? botCat(cat) : p;
  const exp = 1 / (1 + Math.pow(10, (oppRating - c.r) / 400));
  const k = c.games < 20 ? 40 : 20;
  const delta = Math.round(k * (score - exp));
  c.r = Math.max(100, c.r + delta);
  if (c !== p) c.games++;
  p.games++;
  if (score === 1) p.w++; else if (score === 0) p.l++; else p.d++;
  save();
  return delta;
}

export function addGame(g) {
  state.games.unshift(g);
  if (state.games.length > 300) state.games.length = 300;
  save();
}
