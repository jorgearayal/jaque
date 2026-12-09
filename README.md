# Jaque ♞

Ajedrez para el celular (PWA instalable, sin servidor propio).

- **Contra el computador**: Stockfish 19 (lite, WASM) con 10 niveles (≈450 a ≈3000 Elo).
- **Online con amigos**: crea una partida, comparte el link y juegan en vivo por conexión directa entre teléfonos (WebRTC vía PeerJS). Revancha, tablas, abandono y reconexión si alguien recarga.
- **Reloj**: sin reloj, 3+2, 5+0, 10+0, 15+10, 30+0.
- **Análisis post-partida**: evaluación por jugada, gráfico, barra de evaluación, imprecisiones/errores/errores graves, mejor jugada sugerida y precisión de cada jugador.
- **Historial** con export PGN (una partida o todas).
- **Rating propio (Elo)**, separado vs bot y online.

Todo se guarda en el teléfono (localStorage).

## Créditos y licencias
- Stockfish 19 vía [stockfish.js](https://github.com/nmrugg/stockfish.js) — GPLv3
- [chessground](https://github.com/lichess-org/chessground) (lichess) — GPLv3; piezas cburnett — CC BY-SA 3.0
- [chess.js](https://github.com/jhlywa/chess.js) — BSD-2
- [PeerJS](https://peerjs.com) — MIT

Por incluir componentes GPLv3, este repositorio se distribuye bajo GPLv3 (ver `LICENSE`).
