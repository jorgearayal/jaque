// @scoriiu/fenshot y @kibitzo/chess-book-reader (MIT, ver LICENCIAS.txt). Generado: scripts/libros/README.md

// ../repo/packages/fenshot/dist/detect.js
var PEAK_KEEP_RATIO = 0.2;
var MIN_SEQ_LEN = 7;
var ERR_PX = 5;
function max(arr, from, to) {
  let m = -Infinity;
  for (let i = from; i < to; i++)
    if (arr[i] > m)
      m = arr[i];
  return m;
}
function gradientRows(img) {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let x = 0; x < width; x++) {
    out[x] = data[width + x] - data[x];
    const last = (height - 1) * width;
    out[last + x] = data[last + x] - data[last - width + x];
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 0; x < width; x++) {
      out[y * width + x] = (data[(y + 1) * width + x] - data[(y - 1) * width + x]) / 2;
    }
  }
  return out;
}
function gradientCols(img) {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    out[row] = data[row + 1] - data[row];
    out[row + width - 1] = data[row + width - 1] - data[row + width - 2];
    for (let x = 1; x < width - 1; x++) {
      out[row + x] = (data[row + x + 1] - data[row + x - 1]) / 2;
    }
  }
  return out;
}
function houghResponse(grad, width, height, axis) {
  const n = axis === "rows" ? height : width;
  const pos = new Float64Array(n);
  const neg = new Float64Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const g = grad[y * width + x];
      const i = axis === "rows" ? y : x;
      if (g > 0)
        pos[i] += g;
      else
        neg[i] -= g;
    }
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++)
    out[i] = pos[i] * neg[i];
  return out;
}
function nonmaxSuppress(arr, winsize = 5) {
  const out = Float64Array.from(arr);
  const n = arr.length;
  for (let i = 0; i < n; i++) {
    const left = i === 0 ? 0 : max(arr, Math.max(0, i - winsize), i);
    const right = i >= n - 2 ? 0 : max(arr, i + 1, Math.min(n - 1, i + winsize));
    if (arr[i] < left || arr[i] <= right)
      out[i] = 0;
  }
  return out;
}
function getAllSequences(seq) {
  if (seq.length < MIN_SEQ_LEN)
    return [];
  const seqs = [];
  for (let i = 0; i < seq.length - 1; i++) {
    for (let j = i + 1; j < seq.length; j++) {
      let duplicate = false;
      for (const prev of seqs) {
        for (let k = 0; k < prev.length - 1; k++) {
          if (seq[i] === prev[k] && seq[j] === prev[k + 1])
            duplicate = true;
        }
      }
      if (duplicate)
        continue;
      const d = seq[j] - seq[i];
      if (d < ERR_PX)
        continue;
      const s = [seq[i], seq[j]];
      let n = s[s.length - 1] + d;
      for (; ; ) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let k = 0; k < seq.length; k++) {
          const dist = Math.abs(seq[k] - n);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = k;
          }
        }
        if (bestDist >= ERR_PX)
          break;
        n = seq[bestIdx];
        s.push(n);
        n = s[s.length - 1] + d;
      }
      if (s.length >= MIN_SEQ_LEN)
        seqs.push(s);
    }
  }
  return seqs;
}
function trimSequence(seq, vals) {
  let s = seq.slice();
  let v = vals.slice();
  if (s.length > 9) {
    while (s.length > 7) {
      if (v[0] > v[v.length - 1]) {
        s = s.slice(0, -1);
        v = v.slice(0, -1);
      } else {
        s = s.slice(1);
        v = v.slice(1);
      }
    }
  }
  return { seq: s, vals: v };
}
function median(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function checkerboardScore(img, x0, y0, x1, y1) {
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0)
    return 0;
  let score = 0;
  for (let ty = 0; ty < 64; ty++) {
    const sy = y0 + Math.floor(ty * h / 64);
    for (let tx = 0; tx < 64; tx++) {
      const sx = x0 + Math.floor(tx * w / 64);
      let px = 0;
      if (sx >= 0 && sx < img.width && sy >= 0 && sy < img.height) {
        px = img.data[sy * img.width + sx];
      }
      const parity = (Math.floor(tx / 8) + Math.floor(ty / 8)) % 2 === 0 ? 1 : -1;
      score += parity * px / 64;
    }
  }
  return score;
}
var MAX_CANDIDATE_SEQS = 5;
function rankedPeakSequences(hough) {
  const suppressed = nonmaxSuppress(hough);
  const peak = max(suppressed, 0, suppressed.length);
  if (peak <= 0)
    return [];
  const positions = [];
  const values = [];
  for (let i = 0; i < suppressed.length; i++) {
    const v = suppressed[i] / peak;
    if (v >= PEAK_KEEP_RATIO) {
      positions.push(i);
      values.push(v);
    }
  }
  const seqs = getAllSequences(positions);
  if (seqs.length === 0)
    return [];
  const valueAt = new Map(positions.map((p, i) => [p, values[i]]));
  const scored = seqs.map((seq) => {
    const vals = seq.map((p) => valueAt.get(p) ?? 0);
    const trimmed = trimSequence(seq, vals);
    return {
      candidate: { trimmed: trimmed.seq, full: seq },
      score: trimmed.vals.reduce((a, b) => a + b, 0) / trimmed.vals.length
    };
  });
  scored.sort((a, b) => b.score - a.score);
  const unique = [];
  for (const { candidate } of scored) {
    if (!unique.some((u) => u.full.length === candidate.full.length && u.full.every((v, i) => v === candidate.full[i]))) {
      unique.push(candidate);
    }
    if (unique.length >= MAX_CANDIDATE_SEQS)
      break;
  }
  return unique;
}
function snapCorners(img, box) {
  const tile = (box.x1 - box.x0) / 8;
  const radius = Math.max(2, Math.round(tile / 3));
  let bestDx = 0;
  let bestDy = 0;
  let bestScore = -Infinity;
  const evalAt = (dx, dy) => {
    const score = checkerboardScore(img, box.x0 + dx, box.y0 + dy, box.x1 + dx, box.y1 + dy);
    if (score > bestScore) {
      bestScore = score;
      bestDx = dx;
      bestDy = dy;
    }
  };
  for (let dy = -radius; dy <= radius; dy += 2) {
    for (let dx = -radius; dx <= radius; dx += 2) {
      evalAt(dx, dy);
    }
  }
  const cx = bestDx;
  const cy = bestDy;
  for (let dy = cy - 2; dy <= cy + 2; dy++) {
    for (let dx = cx - 2; dx <= cx + 2; dx++) {
      evalAt(dx, dy);
    }
  }
  return { x0: box.x0 + bestDx, y0: box.y0 + bestDy, x1: box.x1 + bestDx, y1: box.y1 + bestDy };
}
function reconstructSquareBoard(img, good, axis) {
  const tile = median(good.slice(1).map((v, i) => v - good[i]));
  if (!(tile > 0))
    return null;
  const gA = Math.round(good[0]);
  const gB = Math.round(good[good.length - 1]);
  if (gB - gA <= 0)
    return null;
  const pad = Math.round(tile);
  const extents = [[gA, gB]];
  for (let k = 0; k + 7 <= good.length; k++) {
    const e = [Math.round(good[k]) - pad, Math.round(good[k + 6]) + pad];
    if (!extents.some(([a, b]) => Math.abs(a - e[0]) <= 2 && Math.abs(b - e[1]) <= 2)) {
      extents.push(e);
    }
  }
  const limit = axis === "x" ? img.height : img.width;
  let best = null;
  let bestScore = -Infinity;
  for (const [eA, eB] of extents) {
    const span = eB - eA;
    const step = Math.max(2, Math.round(tile / 8));
    for (let start = -span; start <= limit; start += step) {
      const wA = start;
      const wB = start + span;
      const box = axis === "x" ? { x0: eA, y0: wA, x1: eB, y1: wB } : { x0: wA, y0: eA, x1: wB, y1: eB };
      const score = checkerboardScore(img, box.x0, box.y0, box.x1, box.y1);
      if (score > bestScore) {
        bestScore = score;
        best = box;
      }
    }
  }
  return best ? { box: best, score: bestScore } : null;
}
function reconstructFromCandidates(img, candidates, axis) {
  let best = null;
  let bestScore = -Infinity;
  for (const { full } of candidates) {
    const r = reconstructSquareBoard(img, full, axis);
    if (r && r.score > bestScore) {
      bestScore = r.score;
      best = r.box;
    }
  }
  return best;
}
function repairParity(img, box) {
  const score = checkerboardScore(img, box.x0, box.y0, box.x1, box.y1);
  if (score >= 0)
    return box;
  const tile = Math.round((box.x1 - box.x0) / 8);
  let best = box;
  let bestScore = score;
  const shifts = [
    [tile, 0],
    [-tile, 0],
    [0, tile],
    [0, -tile]
  ];
  for (const [sx, sy] of shifts) {
    const c = { x0: box.x0 + sx, y0: box.y0 + sy, x1: box.x1 + sx, y1: box.y1 + sy };
    const s = checkerboardScore(img, c.x0, c.y0, c.x1, c.y1);
    if (s > bestScore) {
      bestScore = s;
      best = c;
    }
  }
  return best;
}
function boxBlur(img, radius) {
  const { width: w, height: h, data } = img;
  const span = 2 * radius + 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -radius; x <= radius; x++)
      acc += data[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / span;
      acc += data[row + Math.min(w - 1, x + radius + 1)] - data[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -radius; y <= radius; y++)
      acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / span;
      acc += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
    }
  }
  return { data: out, width: w, height: h };
}
var BACKGROUND_SAMPLES = [
  [0.16, 0.16],
  [0.84, 0.16],
  [0.16, 0.84],
  [0.84, 0.84]
];
function tileBackground(img, x, y, tw, th, patch) {
  const vals = [];
  for (const [fx, fy] of BACKGROUND_SAMPLES) {
    const cx = Math.round(x + fx * tw);
    const cy = Math.round(y + fy * th);
    let sum = 0;
    let n = 0;
    for (let py = Math.max(0, cy - patch); py <= Math.min(img.height - 1, cy + patch); py++) {
      for (let px = Math.max(0, cx - patch); px <= Math.min(img.width - 1, cx + patch); px++) {
        sum += img.data[py * img.width + px];
        n++;
      }
    }
    if (n)
      vals.push(sum / n);
  }
  return vals.length < 2 ? null : median(vals);
}
function boardness(img, box) {
  const tw = (box.x1 - box.x0) / 8;
  const th = (box.y1 - box.y0) / 8;
  if (tw < 6 || th < 6)
    return -1;
  const patch = Math.max(1, Math.round(tw / 10));
  const backgrounds = [];
  const colours = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const bg = tileBackground(img, box.x0 + c * tw, box.y0 + r * th, tw, th, patch);
      if (bg === null)
        continue;
      backgrounds.push(bg);
      colours.push((r + c) % 2 === 0 ? 1 : -1);
    }
  }
  if (backgrounds.length < 48)
    return -1;
  const meanBg = backgrounds.reduce((a, b) => a + b, 0) / backgrounds.length;
  const meanCol = colours.reduce((a, b) => a + b, 0) / colours.length;
  let cov = 0;
  let varBg = 0;
  let varCol = 0;
  for (let i = 0; i < backgrounds.length; i++) {
    cov += (backgrounds[i] - meanBg) * (colours[i] - meanCol);
    varBg += (backgrounds[i] - meanBg) ** 2;
    varCol += (colours[i] - meanCol) ** 2;
  }
  return varBg > 0 && varCol > 0 ? cov / Math.sqrt(varBg * varCol) : 0;
}
var BLUR_RADII = [1, 2, 3, 4];
var HALF_RES_ABOVE = 1e3;
var HALF_RES_BLUR_RADII = [0, 1, 2];
var MAX_ASPECT_ERROR = 0.08;
var MIN_BOARDNESS = 0.5;
function sameBox(a, b) {
  return Math.abs(a.x0 - b.x0) <= 1 && Math.abs(a.y0 - b.y0) <= 1 && Math.abs(a.x1 - b.x1) <= 1 && Math.abs(a.y1 - b.y1) <= 1;
}
function halve(img) {
  const w = img.width >> 1;
  const h = img.height >> 1;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const top = 2 * y * img.width;
    const bottom = top + img.width;
    for (let x = 0; x < w; x++) {
      out[y * w + x] = (img.data[top + 2 * x] + img.data[top + 2 * x + 1] + img.data[bottom + 2 * x] + img.data[bottom + 2 * x + 1]) / 4;
    }
  }
  return { data: out, width: w, height: h };
}
function findBlurredBoardCandidates(img, known = []) {
  const found = [];
  const consider = (box) => {
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    if (w <= 0 || Math.abs(w - h) / w > MAX_ASPECT_ERROR)
      return;
    if (known.some((k) => sameBox(k, box)) || found.some((f) => sameBox(f, box)))
      return;
    if (boardness(img, box) < MIN_BOARDNESS)
      return;
    found.push(box);
  };
  const half = Math.max(img.width, img.height) > HALF_RES_ABOVE;
  const base = half ? halve(img) : img;
  const scale = half ? 2 : 1;
  const up = (b) => ({ x0: b.x0 * scale, y0: b.y0 * scale, x1: b.x1 * scale, y1: b.y1 * scale });
  for (const radius of half ? HALF_RES_BLUR_RADII : BLUR_RADII) {
    const blurred = radius > 0 ? boxBlur(base, radius) : base;
    const box = findChessboardCorners(blurred);
    if (!box)
      continue;
    consider(up(box));
    consider(up(snapCorners(blurred, box)));
  }
  return found;
}
function findChessboardCorners(img) {
  const gradY = gradientRows(img);
  const gradX = gradientCols(img);
  const houghRows = houghResponse(gradY, img.width, img.height, "rows");
  const houghCols = houghResponse(gradX, img.width, img.height, "cols");
  const candidatesY = rankedPeakSequences(houghRows);
  const candidatesX = rankedPeakSequences(houghCols);
  const linesY = candidatesY[0]?.trimmed ?? null;
  const linesX = candidatesX[0]?.trimmed ?? null;
  if (linesX && !linesY) {
    const r = reconstructFromCandidates(img, candidatesX, "x");
    return r ? repairParity(img, r) : null;
  }
  if (linesY && !linesX) {
    const r = reconstructFromCandidates(img, candidatesY, "y");
    return r ? repairParity(img, r) : null;
  }
  if (!linesX || !linesY)
    return null;
  const dx = median(linesX.slice(1).map((v, i) => v - linesX[i]));
  const dy = median(linesY.slice(1).map((v, i) => v - linesY[i]));
  const subX = [];
  for (let k = 0; k + 7 <= linesX.length; k++)
    subX.push(linesX.slice(k, k + 7));
  const subY = [];
  for (let k = 0; k + 7 <= linesY.length; k++)
    subY.push(linesY.slice(k, k + 7));
  let best = null;
  let bestScore = -Infinity;
  for (const sx of subX) {
    for (const sy of subY) {
      const x0 = Math.round(sx[0] - dx);
      const x1 = Math.round(sx[6] + dx);
      const y0 = Math.round(sy[0] - dy);
      const y1 = Math.round(sy[6] + dy);
      const score = checkerboardScore(img, x0, y0, x1, y1);
      if (score > bestScore) {
        bestScore = score;
        best = { x0, y0, x1, y1 };
      }
    }
  }
  return best ? repairParity(img, best) : null;
}

// ../repo/packages/fenshot/dist/tiles.js
var BOARD_PX = 256;
var TILE_PX = 32;
var TILE_INPUT_SIZE = TILE_PX * TILE_PX;
function sampleClamped(img, x, y) {
  const cx = Math.min(img.width - 1, Math.max(0, x));
  const cy = Math.min(img.height - 1, Math.max(0, y));
  return img.data[cy * img.width + cx];
}
function extractBoardImage(img, corners) {
  const { x0, y0, x1, y1 } = corners;
  const cw = x1 - x0;
  const ch = y1 - y0;
  const out = new Float32Array(BOARD_PX * BOARD_PX);
  for (let ty = 0; ty < BOARD_PX; ty++) {
    const sy = y0 + (ty + 0.5) * ch / BOARD_PX - 0.5;
    const fy = Math.floor(sy);
    const wy = sy - fy;
    for (let tx = 0; tx < BOARD_PX; tx++) {
      const sx = x0 + (tx + 0.5) * cw / BOARD_PX - 0.5;
      const fx = Math.floor(sx);
      const wx = sx - fx;
      const v = sampleClamped(img, fx, fy) * (1 - wx) * (1 - wy) + sampleClamped(img, fx + 1, fy) * wx * (1 - wy) + sampleClamped(img, fx, fy + 1) * (1 - wx) * wy + sampleClamped(img, fx + 1, fy + 1) * wx * wy;
      out[ty * BOARD_PX + tx] = v / 255;
    }
  }
  return out;
}
function boardToTiles(board) {
  const out = new Float32Array(64 * TILE_INPUT_SIZE);
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const tile = rank * 8 + file;
      const srcY0 = (7 - rank) * TILE_PX;
      const srcX0 = file * TILE_PX;
      for (let y = 0; y < TILE_PX; y++) {
        const srcRow = (srcY0 + y) * BOARD_PX + srcX0;
        const dstRow = tile * TILE_INPUT_SIZE + y * TILE_PX;
        for (let x = 0; x < TILE_PX; x++) {
          out[dstRow + x] = board[srcRow + x];
        }
      }
    }
  }
  return out;
}
function extractTiles(img, corners) {
  return boardToTiles(extractBoardImage(img, corners));
}
function rgbaToGray(rgba, width, height) {
  const data = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    data[i] = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
  }
  return { data, width, height };
}

// ../repo/packages/fenshot/dist/fen.js
var LABELS = "1KQRBNPkqrbnp";
function probsToPlacement(probs) {
  const names = [];
  const confidences = [];
  for (let i = 0; i < 64; i++) {
    let best = -1;
    let bestIdx = 0;
    for (let c = 0; c < 13; c++) {
      const p = probs[i * 13 + c];
      if (p > best) {
        best = p;
        bestIdx = c;
      }
    }
    names.push(LABELS[bestIdx]);
    confidences.push(best);
  }
  const ranks = [];
  for (let r = 7; r >= 0; r--) {
    ranks.push(names.slice(r * 8, r * 8 + 8).join(""));
  }
  const placement = ranks.join("/").replace(/1{2,}/g, (m) => String(m.length));
  return {
    placement,
    confidences,
    minConfidence: Math.min(...confidences),
    meanConfidence: confidences.reduce((a, b) => a + b, 0) / confidences.length,
    probs
  };
}
function placementOfTiles(tiles) {
  const ranks = [];
  for (let r = 7; r >= 0; r--) {
    ranks.push(tiles.slice(r * 8, r * 8 + 8).map((c) => LABELS[c]).join(""));
  }
  return ranks.join("/").replace(/1{2,}/g, (m) => String(m.length));
}
function flipPlacement(placement) {
  return placement.split("/").reverse().map((rank) => rank.split("").reverse().join("")).join("/");
}

// ../repo/packages/fenshot/dist/queens.js
var WHITE_QUEEN = LABELS.indexOf("Q");
var BLACK_QUEEN = LABELS.indexOf("q");
var QUEEN_SEEN = 0.1;
var QUEEN_GLIMPSED = 0.03;
var QUEEN_CLEARER = 3;
function queenToTurn(tiles, probs) {
  for (const [mine, other] of [[WHITE_QUEEN, BLACK_QUEEN], [BLACK_QUEEN, WHITE_QUEEN]]) {
    const on = [];
    for (let i = 0; i < 64; i++)
      if (tiles[i] === mine)
        on.push(i);
    if (on.length !== 2 || tiles.includes(other))
      continue;
    const seen = (i) => probs[i * 13 + other];
    const [turn, stay] = seen(on[0]) > seen(on[1]) ? on : [on[1], on[0]];
    if (seen(turn) >= QUEEN_SEEN || seen(turn) >= QUEEN_GLIMPSED && seen(turn) >= seen(stay) * QUEEN_CLEARER) {
      return { at: turn, to: other };
    }
  }
  return null;
}
function withQueenTurned(read2) {
  const { probs } = read2;
  if (!probs || read2.queenTurned !== void 0)
    return read2;
  const tiles = [];
  for (let i = 0; i < 64; i++) {
    let top = 0;
    for (let c = 1; c < 13; c++)
      if (probs[i * 13 + c] > probs[i * 13 + top])
        top = c;
    tiles.push(top);
  }
  if (placementOfTiles(tiles) !== read2.placement)
    return read2;
  const turned = queenToTurn(tiles, probs);
  if (!turned)
    return read2;
  tiles[turned.at] = turned.to;
  const confidences = [...read2.confidences];
  confidences[turned.at] = probs[turned.at * 13 + WHITE_QUEEN] + probs[turned.at * 13 + BLACK_QUEEN];
  return {
    ...read2,
    placement: placementOfTiles(tiles),
    confidences,
    minConfidence: Math.min(...confidences),
    meanConfidence: confidences.reduce((a, b) => a + b, 0) / confidences.length,
    queenTurned: turned.at
  };
}

// ../repo/packages/fenshot/dist/pattern.js
var PATTERN_FIT = 0.88;
function summed(img, most) {
  const k = Math.min(1, most / Math.max(img.width, img.height));
  const w = Math.max(8, Math.round(img.width * k)), h = Math.max(8, Math.round(img.height * k));
  const small = new Float32Array(w * h), n = new Uint32Array(w * h), sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < img.height; y++) {
    const row = Math.min(h - 1, Math.floor(y * k)) * w;
    for (let x = 0; x < img.width; x++) {
      const i = row + Math.min(w - 1, Math.floor(x * k));
      small[i] += img.data[y * img.width + x];
      n[i]++;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = n[y * w + x] ? small[y * w + x] / n[y * w + x] : 255;
      sum[(y + 1) * (w + 1) + x + 1] = v + sum[y * (w + 1) + x + 1] + sum[(y + 1) * (w + 1) + x] - sum[y * (w + 1) + x];
    }
  }
  const mean = (x0, y0, x1, y1) => {
    const a = Math.max(0, Math.round(x0)), b = Math.max(0, Math.round(y0));
    const c = Math.min(w, Math.max(a + 1, Math.round(x1))), d = Math.min(h, Math.max(b + 1, Math.round(y1)));
    return (sum[d * (w + 1) + c] - sum[b * (w + 1) + c] - sum[d * (w + 1) + a] + sum[b * (w + 1) + a]) / ((c - a) * (d - b));
  };
  return { w, h, k, mean };
}
function fitAt(mean, v, x0, y0, side) {
  const t = side / 8, e = t * 0.3, in0 = t * 0.06, in1 = t * 0.94;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cx = x0 + c * t, cy = y0 + r * t;
      v[r * 8 + c] = (mean(cx + in0, cy + in0, cx + e, cy + e) + mean(cx + t - e, cy + in0, cx + in1, cy + e) + mean(cx + in0, cy + t - e, cx + e, cy + in1) + mean(cx + t - e, cy + t - e, cx + in1, cy + in1)) / 4;
    }
  }
  let good = 0, gap = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sign = (r + c) % 2 === 0 ? 1 : -1;
      if (c < 7) {
        const d = sign * (v[r * 8 + c] - v[r * 8 + c + 1]);
        if (d > 2.5)
          good++;
        gap += Math.max(-20, Math.min(20, d));
      }
      if (r < 7) {
        const d = sign * (v[r * 8 + c] - v[(r + 1) * 8 + c]);
        if (d > 2.5)
          good++;
        gap += Math.max(-20, Math.min(20, d));
      }
    }
  }
  return good / 112 + gap / 112 / 200;
}
function findBoardByPattern(img) {
  const v = new Float32Array(64);
  const coarse = summed(img, 110);
  let best = { fit: -Infinity, x: 0, y: 0, side: 0 };
  const least = Math.max(40, Math.min(coarse.w, coarse.h) * 0.28);
  for (let side = Math.min(coarse.w, coarse.h); side >= least; side *= 0.95) {
    const step = Math.max(1, side / 32);
    for (let y = 0; y + side <= coarse.h; y += step) {
      for (let x = 0; x + side <= coarse.w; x += step) {
        const fit = fitAt(coarse.mean, v, x, y, side);
        if (fit > best.fit)
          best = { fit, x, y, side };
      }
    }
  }
  if (best.fit < 0.7)
    return null;
  const fine = summed(img, 330), f = fine.k / coarse.k;
  const at = { x: best.x * f, y: best.y * f, side: best.side * f };
  best = { fit: -Infinity, x: at.x, y: at.y, side: at.side };
  const reach = at.side / 8 / 3;
  for (let side = at.side * 0.93; side <= at.side * 1.07; side *= 1.01) {
    for (let y = at.y - reach; y <= at.y + reach; y += 1) {
      for (let x = at.x - reach; x <= at.x + reach; x += 1) {
        if (x < 0 || y < 0 || x + side > fine.w || y + side > fine.h)
          continue;
        const fit = fitAt(fine.mean, v, x, y, side);
        if (fit > best.fit)
          best = { fit, x, y, side };
      }
    }
  }
  if (best.fit === -Infinity)
    return null;
  const box = { x0: best.x / fine.k, y0: best.y / fine.k, x1: (best.x + best.side) / fine.k, y1: (best.y + best.side) / fine.k };
  return { box: onTheEdges(img, box), fit: best.fit };
}
function onTheEdges(img, box) {
  const { mean, k } = summed(img, 800);
  const x0 = box.x0 * k, y0 = box.y0 * k, side = (box.x1 - box.x0) * k, reach = side / 8 / 10, strip = Math.max(1, side / 8 / 16);
  const sharp = (x, y, s) => {
    const t = s / 8;
    let sum = 0;
    for (let i = 0; i <= 8; i++) {
      for (let j = 0; j < 8; j++) {
        for (const [from, to] of [[0.06, 0.3], [0.7, 0.94]]) {
          const a = j * t + from * t, b = j * t + to * t;
          sum += Math.abs(mean(x + i * t - strip, y + a, x + i * t, y + b) - mean(x + i * t, y + a, x + i * t + strip, y + b));
          sum += Math.abs(mean(x + a, y + i * t - strip, x + b, y + i * t) - mean(x + a, y + i * t, x + b, y + i * t + strip));
        }
      }
    }
    return sum;
  };
  let best = { score: sharp(x0, y0, side), x: x0, y: y0, side };
  for (let s = side * 0.98; s <= side * 1.02; s += side * 5e-3) {
    for (let y = y0 - reach; y <= y0 + reach; y += 1) {
      for (let x = x0 - reach; x <= x0 + reach; x += 1) {
        const score = sharp(x, y, s);
        if (score > best.score)
          best = { score, x, y, side: s };
      }
    }
  }
  return { x0: best.x / k, y0: best.y / k, x1: (best.x + best.side) / k, y1: (best.y + best.side) / k };
}
var FRAME_MOST = 480;
function findBoardByFrame(img) {
  const k = Math.max(1, Math.ceil(Math.max(img.width, img.height) / FRAME_MOST));
  const w = Math.floor(img.width / k), h = Math.floor(img.height / k), least = Math.min(w, h) * 0.28;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h * k; y++) {
    for (let x = 0; x < w * k; x++)
      if (img.data[y * img.width + x] < 140)
        ink[Math.floor(y / k) * w + Math.floor(x / k)] = 1;
  }
  const runs = (len, other, at) => {
    const out = [];
    for (let i = 0; i < len; i++) {
      let best = 0, bestFrom = 0, from = -1, gap = 0, last = -1;
      for (let j = 0; j <= other; j++) {
        if (j < other && at(i, j)) {
          if (from < 0)
            from = j;
          last = j;
          gap = 0;
        } else if (from >= 0 && (++gap > 2 || j === other)) {
          if (last - from > best) {
            best = last - from;
            bestFrom = from;
          }
          from = -1;
        }
      }
      if (best >= least)
        out.push({ i, from: bestFrom, to: bestFrom + best });
    }
    return out;
  };
  const wide = (x, y) => ink[y * w + x] | (x > 0 ? ink[y * w + x - 1] : 0) | (x < w - 1 ? ink[y * w + x + 1] : 0);
  const tall = (x, y) => ink[y * w + x] | (y > 0 ? ink[(y - 1) * w + x] : 0) | (y < h - 1 ? ink[(y + 1) * w + x] : 0);
  const rows = runs(h, w, (y, x) => tall(x, y)), cols = runs(w, h, (x, y) => wide(x, y));
  const near = Math.max(2, Math.round(4 / k));
  const byStart = /* @__PURE__ */ new Map(), rowAt = /* @__PURE__ */ new Map(), colAt = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const key = Math.round(r.from / near);
    byStart.set(key, [...byStart.get(key) ?? [], r]);
    rowAt.set(r.i, r);
  }
  for (const c of cols)
    colAt.set(c.i, c);
  const covers = (run, from, to) => !!run && run.from <= from + near && run.to >= to - near;
  const edge = (x, outward, top, bottom, reach) => {
    for (let i = x - outward * reach; i !== x + outward * (reach + 1); i += outward)
      if (covers(colAt.get(i), top, bottom))
        return i;
    return null;
  };
  let found = null, size = 0;
  for (const top of rows) {
    if (covers(rowAt.get(top.i + 1), top.from, top.to))
      continue;
    const key = Math.round(top.from / near);
    for (const bottom of [-3, -2, -1, 0, 1, 2, 3].flatMap((d) => byStart.get(key + d) ?? [])) {
      const side = bottom.i - top.i;
      if (side < least || side <= size)
        continue;
      const beside = Math.max(near, side * 0.018);
      if (Math.abs(top.from - bottom.from) > beside || Math.abs(top.to - bottom.to) > beside || Math.abs(top.to - top.from - side) > side * 0.06)
        continue;
      if (covers(rowAt.get(bottom.i - 1), bottom.from, bottom.to))
        continue;
      const reach = Math.ceil(beside);
      const left = edge(Math.max(top.from, bottom.from), -1, top.i, bottom.i, reach), right = edge(Math.min(top.to, bottom.to), 1, top.i, bottom.i, reach);
      if (left === null || right === null)
        continue;
      found = { x0: left * k, y0: top.i * k, x1: (right + 1) * k, y1: (bottom.i + 1) * k };
      size = side;
    }
  }
  return found;
}

// ../repo/packages/fenshot/dist/models.js
function together(seen) {
  if (seen.length === 1)
    return seen[0];
  const out = new Float32Array(seen[0].length);
  for (const probs of seen)
    for (let i = 0; i < out.length; i++)
      out[i] += probs[i] / seen.length;
  return out;
}
function readTogether(seen) {
  const read2 = probsToPlacement(together(seen));
  if (seen.length === 1)
    return read2;
  const first = probsToPlacement(seen[0]);
  if (first.minConfidence < CONFIDENCE_FLOOR || first.placement !== read2.placement)
    return read2;
  if (seen.slice(1).some((probs) => probsToPlacement(probs).placement !== first.placement))
    return read2;
  return { ...read2, minConfidence: Math.max(read2.minConfidence, first.minConfidence) };
}

// ../repo/packages/fenshot/dist/recognize.js
var CONFIDENCE_FLOOR = 0.7;
var EMPTY_PLACEMENT = "8/8/8/8/8/8/8/8";
function isPlausiblePosition(placement) {
  let white = 0;
  let black = 0;
  for (const ch of placement) {
    if (ch === "K")
      white++;
    else if (ch === "k")
      black++;
  }
  return white === 1 && black === 1;
}
var MAX_SCAN_PASSES = 3;
var SETTLED_BOARDNESS = 0.8;
var CONTEST_MARGIN = 0.03;
async function readAll(boxes, classify) {
  const reads = [];
  for (const corners of boxes)
    reads.push({ result: await classify(corners), corners });
  return reads;
}
function mostConfident(reads) {
  let best = null;
  for (const r of reads) {
    if (!best || r.result.meanConfidence > best.result.meanConfidence)
      best = r;
  }
  return best;
}
function firstLookBoxes(gray) {
  const corners = findChessboardCorners(gray);
  if (!corners)
    return [];
  const snapped = snapCorners(gray, corners);
  const same = snapped.x0 === corners.x0 && snapped.y0 === corners.y0 && snapped.x1 === corners.x1 && snapped.y1 === corners.y1;
  return same ? [corners] : [corners, snapped];
}
var SLID_MARGIN = 0.1;
function aSquareAway(gray, box) {
  const like = boardness(gray, box);
  if (like >= SETTLED_BOARDNESS)
    return [];
  const tw = (box.x1 - box.x0) / 8, th = (box.y1 - box.y0) / 8, out = [];
  for (const dy of [-1, 0, 1]) {
    for (const dx of [-1, 0, 1]) {
      if (!dx && !dy)
        continue;
      const there = { x0: box.x0 + dx * tw, y0: box.y0 + dy * th, x1: box.x1 + dx * tw, y1: box.y1 + dy * th };
      if (there.x0 < -tw / 2 || there.y0 < -th / 2 || there.x1 > gray.width + tw / 2 || there.y1 > gray.height + th / 2)
        continue;
      const likeThere = boardness(gray, there);
      if (likeThere >= like + SLID_MARGIN)
        out.push({ box: there, like: likeThere });
    }
  }
  return out.sort((a, b) => b.like - a.like).slice(0, 2).map((o) => o.box);
}
function toScan(read2, reliable) {
  return {
    ...read2.result,
    corners: read2.corners,
    reliable,
    plausible: isPlausiblePosition(read2.result.placement)
  };
}
function lastLookBoxes(gray) {
  const out = [];
  const pattern = findBoardByPattern(gray);
  if (pattern && pattern.fit >= PATTERN_FIT)
    out.push(pattern.box);
  const frame = findBoardByFrame(gray);
  if (frame)
    out.push(frame);
  return out;
}
async function scanOnce(gray, classify, lastLook) {
  const boxes = firstLookBoxes(gray);
  const reads = await readAll(boxes, classify);
  const first = mostConfident(reads);
  if (first && first.result.minConfidence >= CONFIDENCE_FLOOR && isPlausiblePosition(first.result.placement) && boardness(gray, first.corners) >= SETTLED_BOARDNESS) {
    return toScan(first, true);
  }
  reads.push(...await readAll(findBlurredBoardCandidates(gray, boxes), classify));
  const misplaced = (r) => !r || !isPlausiblePosition(r.result.placement) && boardness(gray, r.corners) < SETTLED_BOARDNESS;
  if (lastLook && misplaced(mostConfident(reads)))
    reads.push(...await readAll(lastLook(), classify));
  let best = mostConfident(reads);
  if (!best)
    return null;
  const nearer = aSquareAway(gray, best.corners);
  if (nearer.length) {
    reads.push(...await readAll(nearer, classify));
    best = mostConfident(reads) ?? best;
  }
  const contested = reads.some((r) => r.result.placement !== best.result.placement && r.result.meanConfidence >= best.result.meanConfidence - CONTEST_MARGIN);
  return toScan(best, best.result.minConfidence >= CONFIDENCE_FLOOR && !contested);
}
function maskRegion(gray, box) {
  const data = Float32Array.from(gray.data);
  const x0 = Math.max(0, Math.floor(box.x0));
  const y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(gray.width, Math.ceil(box.x1));
  const y1 = Math.min(gray.height, Math.ceil(box.y1));
  for (let y = y0; y < y1; y++) {
    data.fill(128, y * gray.width + x0, y * gray.width + x1);
  }
  return { data, width: gray.width, height: gray.height };
}
async function recognizeGray(gray, classify, options = {}) {
  let working = gray;
  let fallback = null;
  let looked = false;
  const lastLook = options.thorough ? () => looked ? [] : (looked = true, lastLookBoxes(gray)) : null;
  for (let pass = 0; pass < MAX_SCAN_PASSES; pass++) {
    const result = await scanOnce(working, classify, lastLook);
    if (!result)
      break;
    const lessSure = fallback !== null && fallback.placement !== EMPTY_PLACEMENT && !result.reliable && result.meanConfidence < fallback.meanConfidence;
    if (result.plausible && !lessSure)
      return settled(result);
    const fallbackIsEmpty = !fallback || fallback.placement === EMPTY_PLACEMENT;
    if (fallbackIsEmpty && (!fallback || result.placement !== EMPTY_PLACEMENT)) {
      fallback = result;
    }
    working = maskRegion(working, result.corners);
  }
  return fallback && settled(fallback);
}
function settled(result) {
  const turned = withQueenTurned(result);
  return turned === result ? result : { ...turned, reliable: false };
}

// ../repo/packages/fenshot/dist/compose.js
function expandRank(rank) {
  return rank.replace(/\d/g, (d) => ".".repeat(Number(d)));
}
function inferCastling(placement) {
  const rows = placement.split("/");
  if (rows.length !== 8)
    return "-";
  const white = expandRank(rows[7]);
  const black = expandRank(rows[0]);
  let rights = "";
  if (white[4] === "K") {
    if (white[7] === "R")
      rights += "K";
    if (white[0] === "R")
      rights += "Q";
  }
  if (black[4] === "k") {
    if (black[7] === "r")
      rights += "k";
    if (black[0] === "r")
      rights += "q";
  }
  return rights || "-";
}
function placementToFen(placement, turn) {
  return `${placement} ${turn} ${inferCastling(placement)} - 0 1`;
}

// node_modules/@kibitzo/chess-book-reader/dist/find2.js
var SURE = 0.6;
var MAX_LOOKS = 24;
var READABLE_MIN = 0.45;
var READABLE_MEAN = 0.85;
var readable = (r) => r.minConfidence >= READABLE_MIN && r.meanConfidence >= READABLE_MEAN && r.placement !== "8/8/8/8/8/8/8/8";
function blackMarked(page, x0, y0, x1, y1) {
  const side = x1 - x0, pen = page.getContext("2d", { willReadFrequently: true });
  const left = Math.round(x1 + side * 0.01), width = Math.min(page.width - left, Math.round(side * 0.2));
  if (!pen || width < 6)
    return false;
  const filledMark = (top, height) => {
    const y = Math.max(0, Math.round(top)), hgt = Math.min(page.height - y, Math.round(height));
    if (hgt < 6)
      return false;
    const px = pen.getImageData(left, y, width, hgt).data;
    const dark = (i) => px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11 < 110;
    const seen = new Uint8Array(width * hgt);
    for (let start = 0; start < width * hgt; start++) {
      if (seen[start] || !dark(start))
        continue;
      let minX = width, maxX = 0, minY = hgt, maxY = 0, ink = 0;
      const todo = [start];
      seen[start] = 1;
      while (todo.length) {
        const i = todo.pop(), cx = i % width, cy = (i - cx) / width;
        ink++;
        minX = Math.min(minX, cx);
        maxX = Math.max(maxX, cx);
        minY = Math.min(minY, cy);
        maxY = Math.max(maxY, cy);
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          const j = ny * width + nx;
          if (nx < 0 || ny < 0 || nx >= width || ny >= hgt || seen[j] || !dark(j))
            continue;
          seen[j] = 1;
          todo.push(j);
        }
      }
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      const sized = bw >= side * 0.03 && bh >= side * 0.03 && bw <= side * 0.14 && bh <= side * 0.14;
      if (sized && bw / bh > 0.62 && bw / bh < 1.6 && ink / (bw * bh) >= 0.42)
        return true;
    }
    return false;
  };
  return filledMark(y1 - side * 0.16, side * 0.2) || filledMark(y0 - side * 0.04, side * 0.2);
}
function plausible(x0, y0, x1, y1, pageW) {
  const w = x1 - x0, h = y1 - y0;
  return w > pageW * 0.12 && w < pageW * 0.85 && Math.abs(w - h) < w * 0.12;
}
function windowsAt(pageW, pageH, cx, cy) {
  const square = (share) => {
    const side = Math.min(pageW * share, pageH);
    const x = Math.min(Math.max(0, cx - side / 2), pageW - side), y = Math.min(Math.max(0, cy - side / 2), pageH - side);
    return [Math.round(x), Math.round(y), Math.round(side), Math.round(side)];
  };
  const band = Math.min(pageH, pageW * 1.2);
  const top = Math.min(Math.max(0, cy - band / 2), pageH - band);
  return [square(0.5), square(0.8), [0, Math.round(top), pageW, Math.round(band)], [0, 0, pageW, pageH]];
}
function inPixels(r, width) {
  const k = width / r.frame.width;
  return { x0: r.corners.x0 * k, y0: r.corners.y0 * k, x1: r.corners.x1 * k, y1: r.corners.y1 * k };
}
async function read(scanner, source, [x, y, w, h], pageW, pageH) {
  const part = new OffscreenCanvas(w, h);
  part.getContext("2d")?.drawImage(source, x, y, w, h, 0, 0, w, h);
  const r = await scanner.recognize(part);
  if (!r || !readable(r))
    return null;
  const { x0, y0, x1, y1 } = inPixels(r, w);
  if (!plausible(x0, y0, x1, y1, pageW))
    return null;
  const d = { x0: (x + x0) / pageW, y0: (y + y0) / pageH, x1: (x + x1) / pageW, y1: (y + y1) / pageH, placement: r.placement, flipped: false, min: r.minConfidence, mean: r.meanConfidence };
  return blackMarked(source, x + x0, y + y0, x + x1, y + y1) ? { ...d, turn: "b" } : d;
}
var holds = (d, fx, fy) => {
  const padX = (d.x1 - d.x0) * 0.06, padY = (d.y1 - d.y0) * 0.06;
  return fx >= d.x0 - padX && fx <= d.x1 + padX && fy >= d.y0 - padY && fy <= d.y1 + padY;
};
async function readAt(scanner, page, fx, fy) {
  const { width: w, height: h } = page;
  let best = null;
  for (const rect of windowsAt(w, h, fx * w, fy * h)) {
    const d = await read(scanner, page, rect, w, h);
    if (!d || !holds(d, fx, fy))
      continue;
    if (d.min >= SURE)
      return d;
    if (!best || d.mean > best.mean)
      best = d;
  }
  return best;
}
function possible(placement) {
  const ranks = placement.split("/");
  return placement.split("K").length === 2 && placement.split("k").length === 2 && !/[Pp]/.test(ranks[0] + ranks[7]);
}
var PICTURE_ROOMS = [0.08, 0, 0.04, 0.14, -0.02];
var OVER_EDGE = 0.03;
var LEAST_OF_PICTURE = 0.6;
var SETTLED = 0.7;
var SEARCH_WIDTH = 1300;
var cellsOf = (placement) => placement.split("/").flatMap((rank) => [...rank].flatMap((c) => c >= "1" && c <= "8" ? Array(Number(c)).fill("") : [c]));
var placementOf = (cells) => Array.from({ length: 8 }, (_, r) => cells.slice(r * 8, r * 8 + 8).map((c) => c || "1").join("").replace(/1+/g, (m) => String(m.length))).join("/");
async function lookAt(scanner, page, pic, room, size) {
  const bw = pic.x1 - pic.x0, bh = pic.y1 - pic.y0;
  const x = Math.max(0, Math.round(pic.x0 - bw * room)), y = Math.max(0, Math.round(pic.y0 - bh * room));
  const w = Math.min(page.width, Math.round(pic.x1 + bw * room)) - x, h = Math.min(page.height, Math.round(pic.y1 + bh * room)) - y;
  if (w < 16 || h < 16)
    return null;
  const part = new OffscreenCanvas(Math.round(w * size), Math.round(h * size));
  part.getContext("2d")?.drawImage(page, x, y, w, h, 0, 0, part.width, part.height);
  const r = await scanner.recognize(part);
  if (!r || r.meanConfidence < READABLE_MEAN || r.placement === "8/8/8/8/8/8/8/8")
    return null;
  const at = inPixels(r, w), box = { x0: x + at.x0, y0: y + at.y0, x1: x + at.x1, y1: y + at.y1 };
  const over = Math.max((pic.x0 - box.x0) / bw, (box.x1 - pic.x1) / bw, (pic.y0 - box.y0) / bh, (box.y1 - pic.y1) / bh);
  if (over > OVER_EDGE || box.x1 - box.x0 < Math.min(bw, bh) * LEAST_OF_PICTURE || !plausible(box.x0, box.y0, box.x1, box.y1, page.width))
    return null;
  const cells = cellsOf(r.placement), sure = cells.map((_, j) => r.confidences[(7 - (j >> 3)) * 8 + (j & 7)]);
  return { cells, sure, box, mean: r.meanConfidence };
}
var ahead = (a, b) => {
  const i = a.findIndex((v, k) => v !== b[k]);
  return i >= 0 && a[i] > b[i];
};
function agreed(looks) {
  const groups = [];
  for (const look of looks) {
    const near = (look.box.x1 - look.box.x0) / 8 / 4;
    const group = groups.find(([g]) => Math.abs(g.box.x0 - look.box.x0) < near && Math.abs(g.box.y0 - look.box.y0) < near && Math.abs(g.box.x1 - look.box.x1) < near && Math.abs(g.box.y1 - look.box.y1) < near);
    if (group)
      group.push(look);
    else
      groups.push([look]);
  }
  let best = null, bestOrder = [];
  for (const group of groups) {
    const cells = [], sure = [];
    for (let j = 0; j < 64; j++) {
      const weight = /* @__PURE__ */ new Map();
      for (const look of group)
        weight.set(look.cells[j], (weight.get(look.cells[j]) ?? 0) + look.sure[j]);
      const [piece, most] = [...weight].sort((x, y) => y[1] - x[1])[0];
      cells.push(piece);
      sure.push(most / group.length);
    }
    const said = { cells, min: Math.min(...sure), mean: sure.reduce((x, y) => x + y, 0) / 64, box: group[0].box, possible: possible(placementOf(cells)) };
    const order = [Number(said.possible), group.length, said.mean];
    if (!best || ahead(order, bestOrder)) {
      best = said;
      bestOrder = order;
    }
  }
  return best;
}
async function readPicture(scanner, page, hint) {
  const { width: w, height: h } = page;
  const pic = { x0: hint.x0 * w, y0: hint.y0 * h, x1: hint.x1 * w, y1: hint.y1 * h };
  const looks = [];
  let said = null;
  const small = Math.min(1, SEARCH_WIDTH / w);
  looking: for (const size of small < 1 ? [small, 1] : [1]) {
    for (const room of PICTURE_ROOMS) {
      const look = await lookAt(scanner, page, pic, room, size);
      if (!look)
        continue;
      looks.push(look);
      said = agreed(looks);
      if (said && said.possible && said.min >= SETTLED)
        break looking;
    }
  }
  if (!said || said.mean < READABLE_MEAN || said.min < READABLE_MIN && !said.possible)
    return null;
  const { box } = said;
  const d = { x0: box.x0 / w, y0: box.y0 / h, x1: box.x1 / w, y1: box.y1 / h, placement: placementOf(said.cells), flipped: false, min: said.min, mean: said.mean };
  return blackMarked(page, box.x0, box.y0, box.x1, box.y1) ? { ...d, turn: "b" } : d;
}
var BOARDLIKE = 0.6;
function greysOf(page, scratch) {
  const k = Math.min(1, 1600 / Math.max(page.width, page.height));
  scratch.width = Math.round(page.width * k);
  scratch.height = Math.round(page.height * k);
  const pen = scratch.getContext("2d", { willReadFrequently: true });
  if (!pen)
    return null;
  pen.drawImage(page, 0, 0, scratch.width, scratch.height);
  return { greys: rgbaToGray(pen.getImageData(0, 0, scratch.width, scratch.height).data, scratch.width, scratch.height), k };
}
function boardOn(page, scratch, pageW = page.width) {
  const seen = greysOf(page, scratch);
  if (!seen)
    return null;
  const { greys, k } = seen;
  const raw = findChessboardCorners(greys);
  let best = null, score = BOARDLIKE;
  for (const c of [...raw ? [raw, snapCorners(greys, raw)] : [], ...findBlurredBoardCandidates(greys, [])]) {
    if (!plausible(c.x0 / k, c.y0 / k, c.x1 / k, c.y1 / k, pageW))
      continue;
    const b = boardness(greys, c);
    if (b >= score) {
      best = c;
      score = b;
    }
  }
  return best && { x0: best.x0 / k, y0: best.y0 / k, x1: best.x1 / k, y1: best.y1 / k };
}
async function lookIn(scanner, page, [x, y, w, h], scratch, crop) {
  const whole = x === 0 && y === 0 && w === page.width && h === page.height;
  const region = whole ? page : crop;
  if (!whole) {
    crop.width = w;
    crop.height = h;
    crop.getContext("2d")?.drawImage(page, x, y, w, h, 0, 0, w, h);
  }
  const box = boardOn(region, scratch, page.width);
  if (!box)
    return null;
  const r = await scanner.recognize(region);
  const shift = (b) => ({ x0: b.x0 + x, y0: b.y0 + y, x1: b.x1 + x, y1: b.y1 + y });
  const read2 = r && shift(inPixels(r, w));
  if (!r || !read2 || !plausible(read2.x0, read2.y0, read2.x1, read2.y1, page.width) || r.minConfidence < SURE)
    return { cover: shift(box), diagram: null };
  const { width: pw, height: ph } = page;
  const d = { x0: read2.x0 / pw, y0: read2.y0 / ph, x1: read2.x1 / pw, y1: read2.y1 / ph, placement: r.placement, flipped: false, min: r.minConfidence, mean: r.meanConfidence };
  if (blackMarked(page, read2.x0, read2.y0, read2.x1, read2.y1))
    d.turn = "b";
  return { cover: read2, diagram: d };
}
function gapsIn(found, w, h) {
  if (found.length < 2)
    return [];
  const side = found.map((d) => (d.x1 - d.x0) * w).sort((a, b) => a - b)[found.length >> 1], near = side * 0.25;
  const lines = (values) => values.sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > near);
  const out = [];
  for (const top of lines(found.map((d) => d.y0 * h))) {
    for (const left of lines(found.map((d) => d.x0 * w))) {
      if (found.some((d) => Math.abs(d.x0 * w - left) <= near && Math.abs(d.y0 * h - top) <= near))
        continue;
      const room = side * 0.18, x = Math.max(0, Math.round(left - room)), y = Math.max(0, Math.round(top - room));
      out.push([x, y, Math.min(w - x, Math.round(side + 2 * room)), Math.min(h - y, Math.round(side + 2 * room))]);
    }
  }
  return out;
}
async function findDiagrams(scanner, page, onFound, hints = []) {
  const { width: w, height: h } = page;
  const pen = page.getContext("2d");
  if (!pen)
    return [];
  const scratch = new OffscreenCanvas(1, 1), crop = new OffscreenCanvas(1, 1);
  const found = [];
  const cover = (box) => {
    const pad = (box.x1 - box.x0) * 0.05;
    pen.fillStyle = "#fff";
    pen.fillRect(box.x0 - pad, box.y0 - pad, box.x1 - box.x0 + 2 * pad, box.y1 - box.y0 + 2 * pad);
  };
  for (const hint of hints) {
    const d = await readPicture(scanner, page, hint);
    if (!d || found.some((f) => overlap(f, d) > 0.5))
      continue;
    found.push(d);
    onFound?.(d);
  }
  const pictures = hints.map((p) => ({ x0: p.x0 * w, y0: p.y0 * h, x1: p.x1 * w, y1: p.y1 * h }));
  const offItsPicture = (d) => {
    const cx = (d.x0 + d.x1) / 2 * w, cy = (d.y0 + d.y1) / 2 * h, pic = pictures.find((p) => cx > p.x0 && cx < p.x1 && cy > p.y0 && cy < p.y1);
    if (!pic)
      return false;
    const bw = pic.x1 - pic.x0, bh = pic.y1 - pic.y0;
    return Math.max((pic.x0 - d.x0 * w) / bw, (d.x1 * w - pic.x1) / bw, (pic.y0 - d.y0 * h) / bh, (d.y1 * h - pic.y1) / bh) > OVER_EDGE;
  };
  for (const d of found)
    cover({ x0: d.x0 * w, y0: d.y0 * h, x1: d.x1 * w, y1: d.y1 * h });
  let looks = 0;
  const search = async (rect, tries) => {
    for (let i = 0; i < tries && looks < MAX_LOOKS; i++, looks++) {
      const seen = await lookIn(scanner, page, rect, scratch, crop);
      if (!seen)
        return;
      const d = seen.diagram;
      if (d && !offItsPicture(d) && !found.some((f) => overlap(f, d) > 0.5)) {
        found.push(d);
        onFound?.(d);
      }
      cover(seen.cover);
    }
  };
  await search([0, 0, w, h], MAX_LOOKS);
  for (let round = 0; round < 3; round++) {
    const before = found.length;
    for (const rect of gapsIn(found, w, h))
      await search(rect, 1);
    if (found.length === before)
      break;
  }
  return found.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}
function overlap(a, b) {
  const x = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)), y = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return x * y / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
}

// node_modules/@kibitzo/chess-book-reader/dist/pdf.js
var lib = null;
function pdfjs() {
  lib ??= import("./pdf.min.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = config.workerSrc;
    return m;
  });
  return lib;
}
var config = { workerSrc: "", assets: "/pdfjs/" };
function configurePdf(next) {
  config = { ...next, assets: next.assets.endsWith("/") ? next.assets : `${next.assets}/` };
}
var fetched = () => ({ wasmUrl: `${config.assets}wasm/`, cMapUrl: `${config.assets}cmaps/`, cMapPacked: true, standardFontDataUrl: `${config.assets}standard_fonts/`, iccUrl: `${config.assets}iccs/` });
async function openPdf(file) {
  const { getDocument } = await pdfjs();
  return getDocument({ data: await file.arrayBuffer(), ...fetched() }).promise;
}
var caption = (words) => new RegExp(`(${words})[\\s.!:]*$`);
var BLACK_MOVES = caption("black to (move|play)|black'?s move|schwarz am zug|schwarz zieht|trait aux noirs|les noirs jouent|juegan (las )?negras|negras juegan|mueven (las )?negras|negrul (muta|la mutare)|mut[a\u0103] negrul|il nero muove|muove il nero|tocca al nero|zwart aan zet|pretas jogam|jogam as pretas|\u0445\u043E\u0434 \u0447[\u0435\u0451]\u0440\u043D\u044B\u0445|\u0447[\u0435\u0451]\u0440\u043D\u044B\u0435 \u043D\u0430\u0447\u0438\u043D\u0430\u044E\u0442");
var WHITE_MOVES = caption("white to (move|play)|white'?s move|wei(ss|\xDF) am zug|wei(ss|\xDF) zieht|trait aux blancs|les blancs jouent|juegan (las )?blancas|blancas juegan|mueven (las )?blancas|albul (muta|la mutare)|mut[a\u0103] albul|il bianco muove|muove il bianco|tocca al bianco|wit aan zet|brancas jogam|jogam as brancas|\u0445\u043E\u0434 \u0431\u0435\u043B\u044B\u0445|\u0431\u0435\u043B\u044B\u0435 \u043D\u0430\u0447\u0438\u043D\u0430\u044E\u0442");
async function wordsOf(doc, n) {
  const page = await doc.getPage(n);
  const view = page.getViewport({ scale: 1 });
  const out = [];
  for (const item of (await page.getTextContent()).items) {
    if (!("str" in item) || !item.str.trim())
      continue;
    const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
    out.push({ text: item.str, fx: x / view.width, fy: y / view.height });
  }
  return out;
}
function turnNear(words, box) {
  const side = box.x1 - box.x0, height = box.y1 - box.y0;
  const near = [];
  for (const { text, fx, fy } of words) {
    if (fx < box.x0 - side * 0.6 || fx > box.x1 + side * 0.2)
      continue;
    const gap = fy > box.y1 ? fy - box.y1 : fy < box.y0 ? (box.y0 - fy) * 1.5 : null;
    if (gap !== null && gap < height * 0.7)
      near.push({ gap, text });
  }
  near.sort((a, b) => a.gap - b.gap);
  for (const { text } of near) {
    const line = text.toLowerCase().normalize("NFC").trim();
    if (BLACK_MOVES.test(line))
      return "b";
    if (WHITE_MOVES.test(line))
      return "w";
  }
  return null;
}
function sideBelow(words, box) {
  const side = box.x1 - box.x0, height = box.y1 - box.y0;
  const at = /* @__PURE__ */ new Map();
  for (const { text, fx, fy } of words) {
    const mark = text.trim().toLowerCase();
    if (!/^[a-h1-8]$/.test(mark))
      continue;
    const beside = fy > box.y0 - height * 0.05 && fy < box.y1 + height * 0.1 && (Math.abs(fx - box.x0) < side * 0.18 || Math.abs(fx - box.x1) < side * 0.18);
    const under = fx > box.x0 - side * 0.05 && fx < box.x1 + side * 0.05 && (Math.abs(fy - box.y1) < height * 0.18 || Math.abs(fy - box.y0) < height * 0.18);
    if (/[1-8]/.test(mark) ? beside : under)
      at.set(mark, { fx, fy });
  }
  const one = at.get("1"), eight = at.get("8"), a = at.get("a"), h = at.get("h");
  if (one && eight && Math.abs(one.fy - eight.fy) > height * 0.5)
    return one.fy > eight.fy ? "white" : "black";
  if (a && h && Math.abs(a.fx - h.fx) > side * 0.5)
    return a.fx < h.fx ? "white" : "black";
  return null;
}
var times = (m, t) => [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3], m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]];
async function diagramPictures(doc, n) {
  const { OPS } = await pdfjs();
  const page = await doc.getPage(n);
  const view = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const painted = /* @__PURE__ */ new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  const stack = [], out = [];
  let at = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save)
      stack.push(at);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd)
      at = stack.pop() ?? at;
    else if (fn === OPS.transform && args?.length === 6)
      at = times(at, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(at);
      if (args?.[0])
        at = times(at, Array.from(args[0]));
    } else if (painted.has(fn)) {
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => view.convertToViewportPoint(at[0] * x + at[2] * y + at[4], at[1] * x + at[3] * y + at[5]));
      const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), w = x1 - x0, h = y1 - y0;
      if (w > view.width * 0.12 && w < view.width * 0.85 && w / h > 0.75 && w / h < 1.35)
        out.push({ x0: x0 / view.width, y0: y0 / view.height, x1: x1 / view.width, y1: y1 / view.height });
    }
  }
  return out;
}
export {
  configurePdf,
  diagramPictures,
  extractTiles,
  findDiagrams,
  flipPlacement,
  openPdf,
  placementToFen,
  readAt,
  readPicture,
  readTogether,
  recognizeGray,
  rgbaToGray,
  sideBelow,
  turnNear,
  wordsOf
};
