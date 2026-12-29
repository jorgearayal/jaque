// Lo que usa js/libros-worker.js y js/libros.js de los paquetes abiertos de fenshot. Se empaqueta con esbuild (ver README de esta carpeta).
export { extractTiles, recognizeGray, rgbaToGray, readTogether, placementToFen, flipPlacement } from "@scoriiu/fenshot";
export { findDiagrams, readAt, readPicture } from "FIND";
export { diagramPictures, wordsOf, turnNear, sideBelow, openPdf, configurePdf } from "PDF";
