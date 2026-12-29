# Lector de libros: cómo se generan los archivos de `vendor/libros`

- `red.wasm`: `sh compilar.sh` (código en `red.c`).
- `red.bin`: `python3 pesos.py chess-tiles-v2.onnx chess-tiles-print-v1.onnx ../../vendor/libros/red.bin`, con los modelos de https://github.com/scoriiu/fenshot (`packages/fenshot/model`, MIT).
- `lector.js`: `lector-entrada.js` empaquetado con esbuild desde fenshot (repositorio, commit bd13c28) y `@kibitzo/chess-book-reader` 0.3.2 (npm). `FIND` es `dist/find.js` con `readPicture` exportada y `PDF` es `dist/pdf.js`, con `pdfjs-dist` apuntando a `./pdf.min.mjs`.
- `pdf.min.mjs`, `pdf.worker.min.mjs`, `wasm/`, `standard_fonts/`: `pdfjs-dist` 5 (`legacy/build`).
