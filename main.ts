// A quiet margin before the machinery starts.
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const pixels = new Float32Array(W * H * 3);

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function mixColor(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function blend(x, y, color, alpha) {
  if (x < 0 || x >= W || y < 0 || y >= H || alpha <= 0) return;
  const i = (y * W + x) * 3;
  const a = clamp01(alpha);
  pixels[i] = pixels[i] * (1 - a) + color[0] * a;
  pixels[i + 1] = pixels[i + 1] * (1 - a) + color[1] * a;
  pixels[i + 2] = pixels[i + 2] * (1 - a) + color[2] * a;
}

function coverage(distance, feather = 2.4) {
  return clamp01(0.5 - distance / feather);
}

function drawShape(minX, minY, maxX, maxY, distanceAt, color, alpha = 1, clipAt = null) {
  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(W - 1, Math.ceil(maxX));
  const y1 = Math.min(H - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let a = coverage(distanceAt(x, y)) * alpha;
      if (clipAt) a *= coverage(clipAt(x, y), 3);
      if (a > 0) blend(x, y, typeof color === "function" ? color(x, y) : color, a);
    }
  }
}

function ellipseDistance(x, y, cx, cy, rx, ry) {
  const q = Math.hypot((x - cx) / rx, (y - cy) / ry);
  return (q - 1) * Math.min(rx, ry);
}

function rotatedEllipseDistance(x, y, cx, cy, rx, ry, angle) {
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return ellipseDistance(c * dx + s * dy, -s * dx + c * dy, 0, 0, rx, ry);
}

function drawEllipse(cx, cy, rx, ry, color, alpha = 1, clipAt = null) {
  drawShape(
    cx - rx - 4,
    cy - ry - 4,
    cx + rx + 4,
    cy + ry + 4,
    (x, y) => ellipseDistance(x, y, cx, cy, rx, ry),
    color,
    alpha,
    clipAt,
  );
}

function drawRotatedEllipse(cx, cy, rx, ry, angle, color, alpha = 1, clipAt = null) {
  const r = Math.max(rx, ry) + 5;
  drawShape(
    cx - r,
    cy - r,
    cx + r,
    cy + r,
    (x, y) => rotatedEllipseDistance(x, y, cx, cy, rx, ry, angle),
    color,
    alpha,
    clipAt,
  );
}

function roundedRectDistance(x, y, left, top, width, height, radius) {
  const cx = left + width / 2;
  const cy = top + height / 2;
  const qx = Math.abs(x - cx) - (width / 2 - radius);
  const qy = Math.abs(y - cy) - (height / 2 - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - radius;
}

function drawRoundedRect(left, top, width, height, radius, color, alpha = 1, clipAt = null) {
  drawShape(
    left - 4,
    top - 4,
    left + width + 4,
    top + height + 4,
    (x, y) => roundedRectDistance(x, y, left, top, width, height, radius),
    color,
    alpha,
    clipAt,
  );
}

function segmentDistance(x, y, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = x - ax;
  const wy = y - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : clamp01((wx * vx + wy * vy) / len2);
  return Math.hypot(wx - vx * t, wy - vy * t);
}

function drawCapsule(ax, ay, bx, by, radius, color, alpha = 1, clipAt = null) {
  drawShape(
    Math.min(ax, bx) - radius - 4,
    Math.min(ay, by) - radius - 4,
    Math.max(ax, bx) + radius + 4,
    Math.max(ay, by) + radius + 4,
    (x, y) => segmentDistance(x, y, ax, ay, bx, by) - radius,
    color,
    alpha,
    clipAt,
  );
}

function polygonDistance(x, y, points) {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j];
    const [bx, by] = points[i];
    best = Math.min(best, segmentDistance(x, y, ax, ay, bx, by));
    const crosses = ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax;
    if (crosses) inside = !inside;
  }
  return inside ? -best : best;
}

function drawPolygon(points, color, alpha = 1, clipAt = null) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  drawShape(minX - 4, minY - 4, maxX + 4, maxY + 4, (x, y) => polygonDistance(x, y, points), color, alpha, clipAt);
}

function quadraticPoints(p0, p1, p2, steps = 28) {
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    points.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return points;
}

function drawPolyline(points, radius, color, alpha = 1, clipAt = null) {
  for (let i = 0; i < points.length - 1; i++) {
    drawCapsule(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1], radius, color, alpha, clipAt);
  }
}

function paintBackground() {
  const top = [255, 238, 205];
  const middle = [255, 214, 166];
  const bottom = [244, 174, 126];
  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    const base = v < 0.55 ? mixColor(top, middle, v / 0.55) : mixColor(middle, bottom, (v - 0.55) / 0.45);
    for (let x = 0; x < W; x++) {
      const glow = Math.exp(-(((x - 512) / 520) ** 2 + ((y - 390) / 470) ** 2));
      const warm = mixColor(base, [255, 246, 219], glow * 0.42);
      const i = (y * W + x) * 3;
      pixels[i] = warm[0];
      pixels[i + 1] = warm[1];
      pixels[i + 2] = warm[2];
    }
  }
  drawEllipse(512, 430, 438, 398, [255, 244, 214], 0.34);
  drawEllipse(512, 944, 540, 150, [231, 151, 102], 0.34);
  drawEllipse(512, 958, 398, 58, [151, 85, 48], 0.24);
}

const fur = [247, 176, 101];
const furLight = [255, 205, 142];
const furDark = [216, 126, 62];
const cream = [255, 238, 205];
const pink = [255, 171, 174];
const blush = [255, 145, 143];
const ink = [54, 32, 24];
const cardboard = [207, 137, 78];
const cardboardLight = [226, 161, 96];
const cardboardDark = [164, 102, 54];

function headClip(x, y) {
  const main = ellipseDistance(x, y, 512, 438, 312, 278);
  const leftCheek = ellipseDistance(x, y, 255, 525, 100, 132);
  const rightCheek = ellipseDistance(x, y, 769, 525, 100, 132);
  const chin = ellipseDistance(x, y, 512, 650, 190, 82);
  return Math.min(main, leftCheek, rightCheek, chin);
}

function drawBoxBackAndFlaps() {
  drawPolygon([[196, 652], [98, 560], [238, 516], [344, 626]], cardboardLight, 1);
  drawPolygon([[828, 652], [926, 560], [786, 516], [680, 626]], cardboardLight, 1);
  drawCapsule(112, 562, 238, 526, 5, cardboardDark, 0.28);
  drawCapsule(912, 562, 786, 526, 5, cardboardDark, 0.28);
  drawRoundedRect(178, 604, 668, 116, 36, [143, 86, 46], 1);
  drawEllipse(512, 650, 330, 56, [116, 67, 36], 0.88);
}

function drawTail() {
  const tail = quadraticPoints([758, 826], [936, 758], [904, 584], 34);
  drawPolyline(tail, 45, fur, 1);
  drawEllipse(904, 584, 48, 48, fur, 1);
  drawRotatedEllipse(894, 610, 38, 13, -0.45, furDark, 0.42);
  drawRotatedEllipse(876, 654, 42, 15, -0.72, furDark, 0.48);
  drawRotatedEllipse(908, 716, 42, 15, -0.95, furDark, 0.42);
  drawRotatedEllipse(872, 782, 42, 15, -0.55, furDark, 0.38);
}

function drawBodyAndHead() {
  drawEllipse(512, 700, 258, 196, fur, 1);
  drawEllipse(512, 694, 166, 132, cream, 0.92);

  const leftEar = [[242, 316], [272, 205], [330, 100], [390, 150], [470, 232], [438, 330]];
  const rightEar = leftEar.map(([x, y]) => [1024 - x, y]).reverse();
  drawPolygon(leftEar, fur, 1);
  drawPolygon(rightEar, fur, 1);
  drawPolygon([[296, 282], [322, 180], [348, 142], [392, 190], [424, 238]], pink, 0.95);
  drawPolygon([[728, 282], [702, 180], [676, 142], [632, 190], [600, 238]], pink, 0.95);
  drawRotatedEllipse(335, 205, 14, 48, -0.18, furDark, 0.36);
  drawRotatedEllipse(689, 205, 14, 48, 0.18, furDark, 0.36);

  drawEllipse(512, 452, 318, 284, [205, 117, 58], 0.30);
  drawEllipse(512, 438, 312, 278, fur, 1);
  drawEllipse(255, 525, 100, 132, fur, 1);
  drawEllipse(769, 525, 100, 132, fur, 1);
  drawEllipse(512, 650, 190, 82, fur, 1);
  drawEllipse(512, 470, 252, 222, furLight, 0.50, headClip);
  drawEllipse(390, 292, 170, 104, [255, 222, 166], 0.34, headClip);
  drawEllipse(512, 650, 205, 80, [238, 145, 77], 0.22, headClip);

  drawRotatedEllipse(430, 252, 15, 58, -0.14, furDark, 0.52, headClip);
  drawRotatedEllipse(512, 238, 16, 66, 0, furDark, 0.55, headClip);
  drawRotatedEllipse(594, 252, 15, 58, 0.14, furDark, 0.52, headClip);
  drawRotatedEllipse(270, 455, 13, 48, 0.62, furDark, 0.36, headClip);
  drawRotatedEllipse(754, 455, 13, 48, -0.62, furDark, 0.36, headClip);
  drawRotatedEllipse(292, 535, 11, 38, 0.92, furDark, 0.28, headClip);
  drawRotatedEllipse(732, 535, 11, 38, -0.92, furDark, 0.28, headClip);
}

function drawFace() {
  drawEllipse(455, 566, 98, 64, cream, 0.96, headClip);
  drawEllipse(569, 566, 98, 64, cream, 0.96, headClip);
  drawEllipse(512, 612, 94, 50, cream, 0.96, headClip);
  drawRotatedEllipse(326, 576, 60, 29, -0.18, blush, 0.34, headClip);
  drawRotatedEllipse(698, 576, 60, 29, 0.18, blush, 0.34, headClip);

  for (const side of [-1, 1]) {
    const cx = 512 + side * 128;
    drawEllipse(cx, 462, 64, 78, [119, 70, 42], 0.28, headClip);
    drawEllipse(cx, 455, 58, 72, [43, 27, 21], 1, headClip);
    drawEllipse(cx, 462, 43, 56, [112, 66, 35], 1, headClip);
    drawEllipse(cx, 466, 29, 42, [18, 11, 9], 1, headClip);
    drawEllipse(cx - 17, 430, 15, 20, [255, 255, 255], 0.98, headClip);
    drawEllipse(cx + 15, 482, 8, 10, [255, 244, 214], 0.82, headClip);
    const lash = quadraticPoints([cx - 58, 420], [cx, 386], [cx + 58, 420], 22);
    drawPolyline(lash, 7, ink, 0.72, headClip);
  }

  drawEllipse(512, 540, 37, 21, [244, 116, 132], 1, headClip);
  drawPolygon([[480, 536], [544, 536], [512, 574]], [244, 116, 132], 1, headClip);
  drawEllipse(498, 533, 13, 6, [255, 196, 201], 0.75, headClip);
  drawPolyline(quadraticPoints([512, 574], [492, 598], [466, 594], 18), 6, [138, 75, 61], 0.92, headClip);
  drawPolyline(quadraticPoints([512, 574], [532, 598], [558, 594], 18), 6, [138, 75, 61], 0.92, headClip);

  const whiskerColor = [255, 250, 238];
  drawCapsule(452, 558, 252, 530, 4, whiskerColor, 0.78);
  drawCapsule(456, 584, 264, 604, 4, whiskerColor, 0.72);
  drawCapsule(464, 608, 306, 650, 4, whiskerColor, 0.62);
  drawCapsule(572, 558, 772, 530, 4, whiskerColor, 0.78);
  drawCapsule(568, 584, 760, 604, 4, whiskerColor, 0.72);
  drawCapsule(560, 608, 718, 650, 4, whiskerColor, 0.62);
}

function drawBoxFrontAndPaws() {
  drawPolygon([[185, 675], [839, 675], [792, 956], [232, 956]], cardboard, 1);
  drawRoundedRect(164, 638, 696, 74, 30, cardboardLight, 1);
  drawRoundedRect(164, 638, 696, 22, 11, [242, 190, 124], 0.62);
  drawCapsule(300, 716, 286, 930, 5, cardboardDark, 0.30);
  drawCapsule(724, 716, 738, 930, 5, cardboardDark, 0.30);
  drawCapsule(238, 928, 786, 928, 5, cardboardDark, 0.22);
  drawEllipse(512, 820, 44, 34, cardboardDark, 0.38);
  drawEllipse(448, 778, 17, 24, cardboardDark, 0.34);
  drawEllipse(492, 760, 18, 26, cardboardDark, 0.34);
  drawEllipse(538, 760, 18, 26, cardboardDark, 0.34);
  drawEllipse(580, 780, 17, 24, cardboardDark, 0.34);

  for (const cx of [302, 722]) {
    drawEllipse(cx, 706, 86, 62, furLight, 1);
    drawEllipse(cx - 42, 674, 28, 24, furLight, 1);
    drawEllipse(cx, 664, 30, 26, furLight, 1);
    drawEllipse(cx + 42, 674, 28, 24, furLight, 1);
    drawEllipse(cx, 716, 62, 38, [255, 224, 178], 0.72);
    drawPolyline(quadraticPoints([cx - 28, 682], [cx - 30, 716], [cx - 24, 742], 14), 4, furDark, 0.42);
    drawPolyline(quadraticPoints([cx + 28, 682], [cx + 30, 716], [cx + 24, 742], 14), 4, furDark, 0.42);
    drawPolyline(quadraticPoints([cx, 676], [cx, 712], [cx, 744], 14), 4, furDark, 0.34);
  }
}

function addSoftFinish() {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x - 512) / 720;
      const dy = (y - 512) / 720;
      const vignette = clamp01((dx * dx + dy * dy - 0.72) * 0.22);
      if (vignette > 0) blend(x, y, [154, 91, 55], vignette);
    }
  }
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function encodePng() {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  let offset = 0;
  for (let y = 0; y < H; y++) {
    raw[offset++] = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      raw[offset++] = Math.round(Math.max(0, Math.min(255, pixels[i])));
      raw[offset++] = Math.round(Math.max(0, Math.min(255, pixels[i + 1])));
      raw[offset++] = Math.round(Math.max(0, Math.min(255, pixels[i + 2])));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

paintBackground();
drawBoxBackAndFlaps();
drawTail();
drawBodyAndHead();
drawFace();
drawBoxFrontAndPaws();
addSoftFinish();

mkdirSync("/output", { recursive: true });
writeFileSync("/output/entry.png", encodePng());
