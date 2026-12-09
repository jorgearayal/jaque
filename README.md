# Jaque ♞

Ajedrez para el celular (PWA instalable, sin servidor propio).

- **Contra el computador**: Stockfish 19 (lite, WASM) con 10 niveles (≈450 a ≈3000 Elo).
- **Cuenta con Google** (Supabase): rating y partidas en la nube, misma cuenta que Chess Learning.
- **Online**: desafíos a amigos o por link, partidas en vivo con reloj controlado por el servidor y **correspondencia** (1, 3 o 7 días por jugada). Revancha, tablas, abandono.
- **Amigos y ranking** entre amigos.
- **Chess Learning**: tus partidas de Jaque alimentan los cursos, botón «Entrenar esta apertura» desde el análisis y práctica de líneas contra el bot.
- **Reloj**: sin reloj, 3+2, 5+0, 10+0, 15+10, 30+0.
- **Análisis post-partida**: evaluación por jugada, gráfico, barra de evaluación, imprecisiones/errores/errores graves, mejor jugada sugerida y precisión de cada jugador.
- **Historial** con export PGN (una partida o todas).
- **Rating propio (Elo)**, separado vs bot y online.

Sin cuenta, todo queda en el teléfono. Configuración de la nube: ver `supabase/README.md`.

## Créditos y licencias
- Stockfish 19 vía [stockfish.js](https://github.com/nmrugg/stockfish.js) — GPLv3
- [chessground](https://github.com/lichess-org/chessground) (lichess) — GPLv3; piezas cburnett — CC BY-SA 3.0
- [chess.js](https://github.com/jhlywa/chess.js) — BSD-2
- [supabase-js](https://github.com/supabase/supabase-js) — MIT
- Nombres de aperturas: [lichess chess-openings](https://github.com/lichess-org/chess-openings) — CC0

Por incluir componentes GPLv3, este repositorio se distribuye bajo GPLv3 (ver `LICENSE`).
