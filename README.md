# AndesChess

Ajedrez para el celular (PWA instalable, sin servidor propio).

- **Contra el computador**: Stockfish 19 (lite, WASM) con 10 niveles (≈450 a ≈3000 Elo).
- **Cuenta con Google o correo** (Supabase): rating y partidas en la nube.
- **Online**: búsqueda de rival al azar (por ritmo y rating), desafíos a amigos o por link, partidas en vivo con reloj controlado por el servidor y **correspondencia** (1, 3 o 7 días por jugada). Revancha, tablas, abandono.
- **Amigos y ranking** entre amigos.
- **Notificaciones push**: desafíos, solicitudes de amistad, partida lista y «te toca» en correspondencia.
- **Jugadas validadas en el servidor** (Edge Function `jugar`), límites anti-spam y borrado de cuenta desde la app.
- **Entrenador contra el bot** (opcional): el bot explica cada jugada suya, te detiene cuando te equivocas (por qué y cuál era mejor, con opción de retroceder) y responde pista, qué está en peligro, planes y quién va mejor. Sin reloj ni rating. Todo sale de Stockfish y de las reglas (`js/teach.js`), sin texto generado por IA.
- **Partidas como historia**: una partida analizada (de maestros o tuya) se divide en capítulos con nombre —sacrificios, ataques al rey, piezas que se instalan, errores—; eliges a quién sigues, adivinas sus jugadas y cada una viene explicada. Desde Estudiar o con «Estudiar como historia» en el análisis.
- **El relato de tus partidas**: cada partida tuya se cuenta por tramos (el plan que mostró cada bando y lo que pedía la estructura). En las 2 o 3 jugadas que más te costaron pregunta «¿qué buscabas?» antes de mostrar nada, compara tu idea con lo que pasaba y nombra la causa (no viste la amenaza, plan equivocado, buena idea a destiempo…). Las causas se guardan y se muestra cuáles se repiten. Sale de Stockfish y de las reglas (`js/ideas.js`, `js/relato.js`), sin texto generado por IA.
- **Las ideas de la partida** (al final de cada relato, también en las partidas sin errores graves): repasa por tema lo que intentó cada bando y si funcionó. Temas: cadenas de peones, ataques, actividad de las piezas, cambios, sacrificios, rupturas, columnas abiertas y séptima, casillas fuertes, peones pasados y bloqueo, peones débiles, desarrollo, iniciativa, temas tácticos, rey en el final e ideas que pudiste usar. Sale de la posición y de la evaluación guardada, sin IA generativa (`js/temas.js`).
- **Probar jugadas en el relato**: el tablero se puede mover desde cualquier posición; Stockfish dice cómo cambia la probabilidad de ganar y puede responder. Con una pregunta abierta no opina, para no adelantar la respuesta.
- **Entrenar | Estudiar**: la pestaña separa la práctica con resultado de lo que se aprende a tu ritmo.
- **Plan semanal**: 5 sesiones de 10 minutos por semana, con foco en los errores que más repites (tus errores pendientes, problemas del foco y dos desafíos).
- **Mis aperturas**: los errores que repites en tus primeras 12 jugadas, agrupados por posición o por idea; en cada uno puedes retroceder hasta el inicio, resolver y comparar tu jugada con la buena, con repetición espaciada (`js/opfix.js`).
- **Cálculo**: problemas contra el reloj (3 minutos) y problemas a ciegas (memorizas la posición y resuelves sin ver las piezas).
- **Lecciones**: estructuras de peones, planes típicos y finales teóricos (cuadrado, oposición, Lucena, Philidor), con ejercicios verificados con Stockfish (`vendor/lessons.json`).
- **Mis estudios**: capítulos con variantes, comentarios y flechas; importar y exportar PGN (compatible con Lichess), guardado en la cuenta y link para compartir en modo lectura.
- **Mis libros**: abre un PDF de ajedrez, marca sus diagramas y arma en un tablero con Stockfish el que pinches; corrige lecturas y guarda posiciones, que quedan en Mis estudios y se repasan en Entrenar (`js/libros.js`, `js/libros-worker.js`, `vendor/libros`; el PDF nunca se sube). Marcador con tres colores y notas, también en escaneos (`js/libros-renglones.js` reconoce los renglones en la imagen); los destacados quedan en el equipo.
- **Cursos de aperturas y práctica**: aprende líneas y practícalas contra el bot desde la propia app.
- **Reloj**: bala (1+0, 1+1, 2+1), blitz (3+0, 3+2, 5+0, 5+3), rápidas (10+0, 10+5, 15+10, 30+0), sin reloj y correspondencia (1, 3 o 7 días por jugada).
- **Análisis post-partida**: evaluación por jugada, gráfico, barra de evaluación, imprecisiones/errores/errores graves, mejor jugada sugerida y precisión de cada jugador.
- **Historial** con export PGN (una partida o todas).
- **Partidas de maestros**: Ajedrez chileno 2026 (Cerro Guido, Chess Boss Magistral A, Chess Master Centenario Club Chile, Copa Ignacio Cortés), Candidatos 2024 y 2026, Mundial 2024, Tata Steel 2026, Norway Chess 2025, Sinquefield 2025, Nueva York 1924, Capablanca comentado y clásicos del siglo XIX; análisis con Stockfish, modo «Adivina la jugada» y práctica de la apertura contra el bot.
- **Rating propio (Elo)** separado por ritmo (bala, blitz, rápidas y correspondencia/sin reloj), tanto online como vs computador, como Lichess. La categoría se define por la duración estimada: base + 40 × incremento (< 3 min bala, < 8 min blitz).

Sin cuenta, todo queda en el teléfono. Configuración de la nube: ver `supabase/README.md`.

## Créditos y licencias
- Stockfish 19 vía [stockfish.js](https://github.com/nmrugg/stockfish.js) — GPLv3
- [chessground](https://github.com/lichess-org/chessground) (lichess) — GPLv3; piezas cburnett — CC BY-SA 3.0
- [Fenshot](https://github.com/scoriiu/fenshot) y `@kibitzo/chess-book-reader` — MIT (lectura de diagramas); [PDF.js](https://github.com/mozilla/pdf.js) — Apache-2.0. Detalle en `vendor/libros/LICENCIAS.txt`
- [chess.js](https://github.com/jhlywa/chess.js) — BSD-2
- [Lucide](https://lucide.dev) — ISC (íconos)
- [chessops](https://github.com/niklasf/chessops) — GPLv3 (variantes: Chess960, Rey de la colina, Tres jaques)
- [Sentry JavaScript SDK](https://github.com/getsentry/sentry-javascript) — MIT (registro de errores, solo en la app publicada)
- [supabase-js](https://github.com/supabase/supabase-js) — MIT
- Partidas de torneos modernos: transmisiones de [lichess.org](https://lichess.org/broadcast) — CC BY-SA 4.0 (`data/broadcasts.txt`, `vendor/famous.json`)
- Partidas clásicas (Nueva York 1924, Capablanca «Chess Fundamentals», Manual de Lasker) — dominio público
- Nombres de aperturas: [lichess chess-openings](https://github.com/lichess-org/chess-openings) — CC0
- Problemas: [base de problemas de Lichess](https://database.lichess.org/#puzzles) — CC0 (`supabase/data/puzzles-lichess.json`, 15.711 elegidos por calidad; `vendor/puzzles.json` es un subconjunto para usar sin conexión)

Por incluir componentes GPLv3, este repositorio se distribuye bajo GPLv3 (ver `LICENSE`).
