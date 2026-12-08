// Classical computer vision in pure JS: gradient edges -> dilation -> connected components -> boxes.
// Works on {data,width,height} (ImageData shape) so it is testable without a browser.
export function detectRegions({ data, width, height }, opts = {}) {
  const { threshold = 24, minW = 18, minH = 18, maxAreaRatio = 0.25 } = opts;
  const n = width * height;
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) gray[i] = 0.299 * data[4 * i] + 0.587 * data[4 * i + 1] + 0.114 * data[4 * i + 2];
  const edge = new Uint8Array(n);
  for (let y = 0; y < height - 1; y++)
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      if (Math.abs(gray[i] - gray[i + 1]) + Math.abs(gray[i] - gray[i + width]) > threshold) edge[i] = 1;
    }
  const dil = new Uint8Array(n);
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (edge[i]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dil[i + dy * width + dx] = 1;
    }
  const seen = new Uint8Array(n), stack = new Int32Array(n), boxes = [];
  for (let s = 0; s < n; s++) {
    if (!dil[s] || seen[s]) continue;
    let top = 0, x0 = width, y0 = height, x1 = 0, y1 = 0;
    stack[top++] = s; seen[s] = 1;
    const pixels = [];
    while (top) {
      const i = stack[--top], x = i % width, y = (i - x) / width;
      pixels.push(i);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width])
        if (j >= 0 && j < n && dil[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < minW || h < minH || w * h > n * maxAreaRatio) continue;
    // Rectangularity: a control outline has a long straight run along all four sides; words do not.
    const mine = new Set(pixels);
    const longest = (len, at) => { let run = 0, best = 0; for (let k = 0; k < len; k++) { run = mine.has(at(k)) ? run + 1 : 0; if (run > best) best = run; } return best / len; };
    const side = (len, at) => Math.max(...[0, 1, 2, 3].map(d => longest(len, k => at(k, d))));
    const coverage = Math.min(
      side(w, (k, d) => (y0 + d) * width + x0 + k), side(w, (k, d) => (y1 - d) * width + x0 + k),
      side(h, (k, d) => (y0 + k) * width + x0 + d), side(h, (k, d) => (y0 + k) * width + x1 - d));
    if (coverage < 0.65) continue;
    const type = h <= 28 && w <= 28 ? 'icon' : h <= 70 && w / h >= 1.5 ? 'control' : 'region';
    boxes.push({ box: { x: x0, y: y0, w, h }, type, confidence: +(0.35 + 0.35 * coverage).toFixed(2) });
  }
  return boxes;
}

// Fraction of pixels that changed between two same-sized screenshots.
export function changeRatio(a, b, tol = 30) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1;
  let diff = 0;
  for (let i = 0; i < a.data.length; i += 4)
    if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > tol) diff++;
  return diff / (a.width * a.height);
}
