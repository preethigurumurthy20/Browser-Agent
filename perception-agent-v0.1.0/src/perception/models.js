// Optional local models. Everything is loaded from inside the extension; nothing is fetched remotely.
const url = p => chrome.runtime.getURL(p);
const exists = async p => { try { return (await fetch(url(p))).ok; } catch { return false; } };

// ONNX detector: expects a YOLOv8-style export, input [1,3,640,640], output [1,4+classes,N].
const CLASSES = ['button', 'input', 'dropdown', 'checkbox', 'icon', 'link'];
let session, ort, status;

export async function loadDetector() {
  if (status) return status;
  if (!(await exists('vendor/ort.webgpu.min.mjs')) || !(await exists('models/ui-detector.onnx')))
    return (status = { ready: false, backend: 'built-in CV' });
  ort = await import(url('vendor/ort.webgpu.min.mjs'));
  ort.env.wasm.wasmPaths = url('vendor/');
  ort.env.wasm.numThreads = 1;
  for (const ep of navigator.gpu ? ['webgpu', 'wasm'] : ['wasm']) {
    try {
      session = await ort.InferenceSession.create(url('models/ui-detector.onnx'), { executionProviders: [ep] });
      return (status = { ready: true, backend: 'ONNX ' + ep });
    } catch (e) { console.warn(ep, e); }
  }
  return (status = { ready: false, backend: 'built-in CV (model failed to load)' });
}

export function decodeYolo(data, dims, scale, minScore = 0.4) {
  const [, rows, n] = dims, out = [];
  for (let i = 0; i < n; i++) {
    let best = 0, cls = 0;
    for (let c = 4; c < rows; c++) if (data[c * n + i] > best) { best = data[c * n + i]; cls = c - 4; }
    if (best < minScore) continue;
    const [cx, cy, w, h] = [0, 1, 2, 3].map(r => data[r * n + i] / scale);
    out.push({ box: { x: cx - w / 2, y: cy - h / 2, w, h }, type: CLASSES[cls] || 'control', confidence: best });
  }
  const kept = [];
  for (const d of out.sort((a, b) => b.confidence - a.confidence))
    if (!kept.some(k => iou(k.box, d.box) > 0.5)) kept.push(d);
  return kept;
}
export function iou(a, b) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (w * h) / (a.w * a.h + b.w * b.h - w * h || 1);
}
export async function runDetector(canvas) {
  const S = 640, scale = Math.min(S / canvas.width, S / canvas.height);
  const c = new OffscreenCanvas(S, S), g = c.getContext('2d');
  g.fillStyle = 'rgb(114,114,114)'; g.fillRect(0, 0, S, S);
  g.drawImage(canvas, 0, 0, canvas.width * scale, canvas.height * scale);
  const px = g.getImageData(0, 0, S, S).data, input = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let k = 0; k < 3; k++) input[k * S * S + i] = px[4 * i + k] / 255;
  const res = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) });
  const o = res[session.outputNames[0]];
  return decodeYolo(o.data, o.dims, scale);
}

// OCR: Chrome's Shape Detection TextDetector where the platform provides it.
// Swap this function for a bundled OCR engine to get text on every platform.
export async function runOcr(canvas) {
  if (!('TextDetector' in self)) return { available: false, words: [] };
  try {
    const found = await new self.TextDetector().detect(canvas);
    return {
      available: true,
      words: found.map(f => ({ text: f.rawValue, box: { x: f.boundingBox.x, y: f.boundingBox.y, w: f.boundingBox.width, h: f.boundingBox.height } }))
    };
  } catch { return { available: false, words: [] }; }
}
