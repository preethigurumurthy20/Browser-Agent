import { iou } from './models.js';

const inside = (inner, outer) => {
  const cx = inner.x + inner.w / 2, cy = inner.y + inner.h / 2;
  return cx >= outer.x && cx <= outer.x + outer.w && cy >= outer.y && cy <= outer.y + outer.h;
};

// All boxes must already be in CSS pixels.
export function fuse(dom, vision = [], words = []) {
  const used = new Set();
  const elements = dom.map(el => {
    let best = -1, score = 0;
    vision.forEach((v, i) => { const s = iou(el.box, v.box); if (s > score) { score = s; best = i; } });
    const seen = score >= 0.4;
    if (seen) used.add(best);
    const ocrText = words.filter(w => inside(w.box, el.box)).map(w => w.text).join(' ');
    const label = el.label || ocrText;
    let confidence = 0.6;
    if (el.label) confidence += 0.25; else if (ocrText) confidence += 0.1; else confidence -= 0.2;
    if (seen) confidence += 0.1;
    if (el.occluded) confidence -= 0.3;
    return {
      ...el, label, ocrText, source: seen ? 'dom+vision' : 'dom',
      visible: el.inViewport && !el.occluded,
      confidence: +Math.max(0, Math.min(0.99, confidence)).toFixed(2)
    };
  });
  let k = 1;
  vision.forEach((v, i) => {
    if (used.has(i) || v.type === 'region') return;
    // Ignore detections that merely sit inside (or wrap) an element the DOM already explains.
    if (dom.some(el => inside(v.box, el.box) || inside(el.box, v.box))) return;
    elements.push({
      id: 'v' + k++, type: v.type, label: words.filter(w => inside(w.box, v.box)).map(w => w.text).join(' '),
      box: v.box, source: 'vision', visible: true, enabled: null, context: '', confidence: +v.confidence.toFixed(2)
    });
  });
  return elements;
}

// Which elements are too unclear to act on without help.
export function ambiguity(elements, threshold = 0.7) {
  const issues = [];
  for (const e of elements) {
    if (!e.visible) continue;
    if (e.source === 'vision') issues.push({ id: e.id, reason: 'Seen on screen but not in the DOM' });
    else if (e.confidence < threshold) issues.push({ id: e.id, reason: e.occluded ? 'Covered by another element' : 'No clear label' });
  }
  return issues;
}
