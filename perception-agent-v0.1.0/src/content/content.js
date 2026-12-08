// Injected on demand. Extracts the DOM, executes validated actions, draws overlays.
(() => {
  if (window.__perceptionAgent) return;
  const SELECTOR = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=combobox],[role=searchbox],[role=textbox],[role=tab],[onclick],[contenteditable=""],[contenteditable=true]';
  const registry = new Map();
  const ids = new WeakMap();
  let nextId = 1;
  const clean = (s, n = 160) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);

  function visible(el) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  }
  function occluded(el, r) {
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    return !!top && top !== el && !el.contains(top) && !top.contains(el) && !(el.labels && [...el.labels].some(l => l.contains(top)));
  }
  function labelOf(el) {
    if (el.tagName === 'A' && el.id === 'video-title') {
      const t = clean(el.getAttribute('title') || el.innerText);
      if (t) return t;
    }
    const by = el.getAttribute('aria-labelledby');
    const parts = [
      el.getAttribute('aria-label'),
      by && by.split(/\s+/).map(i => document.getElementById(i)?.textContent).join(' '),
      el.labels && [...el.labels].map(l => {
        const c = l.cloneNode(true); c.querySelectorAll('select,input,textarea').forEach(n => n.remove()); return c.textContent;
      }).join(' '),
      ['BUTTON', 'A', 'SUMMARY'].includes(el.tagName) || el.getAttribute('role') ? el.innerText : '',
      ['submit', 'button'].includes(el.type) && el.tagName === 'INPUT' ? el.value : '',
      el.getAttribute('placeholder'), el.getAttribute('title'), el.querySelector('img[alt]')?.alt
    ];
    return clean(parts.find(p => p && p.trim()));
  }
  function typeOf(el) {
    const role = el.getAttribute('role');
    if (el.tagName === 'INPUT') return ['submit', 'button', 'reset'].includes(el.type) ? 'button' : ['checkbox', 'radio'].includes(el.type) ? el.type : 'input';
    if (el.tagName === 'SELECT') return 'dropdown';
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) return 'input';
    if (el.tagName === 'A') return 'link';
    return ['combobox', 'searchbox', 'textbox'].includes(role) ? 'input' : role || 'button';
  }
  function extract() {
    registry.clear();
    const elements = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (!visible(el)) continue;
      if (!ids.has(el)) ids.set(el, 'e' + nextId++);
      const id = ids.get(el), r = el.getBoundingClientRect();
      registry.set(id, el);
      const container = el.closest('tr,li,article,[data-row],.card,fieldset,ytd-video-renderer,ytd-rich-item-renderer,ytd-compact-video-renderer,yt-lockup-view-model,[role="listitem"]');
      const isField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
      const sensitiveType = el.type === 'password';
      const channelEl = container?.querySelector?.('#channel-name #text, ytd-channel-name #text, #channel-name a, ytd-channel-name a, [data-channel]');
      const label = labelOf(el);
      const channel = clean(channelEl?.textContent, 80);
      elements.push({
        id, type: typeOf(el), label,
        attrs: {
          name: el.name || '', id: el.id || '', inputType: el.type || '',
          autocomplete: el.getAttribute('autocomplete') || '', placeholder: el.getAttribute('placeholder') || '',
          href: el.tagName === 'A' ? (el.getAttribute('href') || '') : '',
          ...(el.tagName === 'A' && el.id === 'video-title' ? { isVideoTitle: true } : {}),
          ...(channel && channel !== label ? { channel } : {})
        },
        // Password values are never read at all.
        value: isField && !sensitiveType ? clean(el.value) : '',
        filled: isField ? !!el.value : false,
        checked: !!el.checked,
        options: el.tagName === 'SELECT' ? [...el.options].map(o => ({ value: o.value, text: clean(o.text) })) : undefined,
        context: container ? clean(container.innerText, 400) : '',
        box: { x: r.left, y: r.top, w: r.width, h: r.height },
        inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
        enabled: !el.disabled && el.getAttribute('aria-disabled') !== 'true',
        occluded: occluded(el, r)
      });
    }
    const vid = document.querySelector('video');
    const media = vid ? {
      present: true,
      paused: !!vid.paused,
      ended: !!vid.ended,
      readyState: vid.readyState,
      currentTime: Math.round((vid.currentTime || 0) * 10) / 10,
      duration: Number.isFinite(vid.duration) ? Math.round(vid.duration * 10) / 10 : 0,
      title: clean(document.querySelector('h1.ytd-watch-metadata, #title h1, ytd-watch-metadata h1')?.innerText || document.title.replace(/\s*-\s*YouTube$/i, ''), 160),
      channel: clean(document.querySelector('ytd-watch-metadata #channel-name a, #owner #channel-name a, ytd-video-owner-renderer #channel-name a, [data-watch-channel]')?.innerText, 100)
    } : { present: false };
    const headings = [...document.querySelectorAll('h1, h2')].slice(0, 6).map(h => clean(h.innerText, 120)).filter(Boolean);
    return {
      origin: location.origin,
      url: location.origin + location.pathname + (location.search || ''),
      title: document.title,
      headings,
      viewport: { w: innerWidth, h: innerHeight, scrollX, scrollY, scrollHeight: document.documentElement.scrollHeight },
      text: clean(document.body?.innerText, 6000),
      media,
      elements
    };
  }
  function execute(action) {
    if (action.expectedOrigin && location.origin !== action.expectedOrigin) {
      return { ok: false, error: `Origin mismatch: expected ${action.expectedOrigin}, got ${location.origin}` };
    }
    if (action.type === 'scroll') { window.scrollBy(0, action.dy ?? innerHeight * 0.8); return { ok: true }; }
    const el = registry.get(action.target);
    if (!el || !el.isConnected) return { ok: false, error: 'Target no longer exists' };
    if (!visible(el)) return { ok: false, error: 'Target is not visible' };
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { ok: false, error: 'Target is disabled' };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    if (occluded(el, el.getBoundingClientRect())) return { ok: false, error: 'Target is covered by another element' };
    if (el.type === 'password') return { ok: false, error: 'The agent does not type into password fields' };
    if (action.type === 'click') {
      if (typeof el.click === 'function') el.click();
      else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return { ok: true };
    }
    if (action.type === 'submit') {
      if (el.form?.requestSubmit) { el.form.requestSubmit(); return { ok: true }; }
      if (el.form?.submit) { el.form.submit(); return { ok: true }; }
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      return { ok: true };
    }
    if (action.type === 'type' || action.type === 'select') {
      el.focus?.();
      const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
      if (el.isContentEditable) el.textContent = action.value;
      else Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, action.value);
      try { el.dispatchEvent(new InputEvent('input', { bubbles: true, data: action.value })); } catch { el.dispatchEvent(new Event('input', { bubbles: true })); }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      const got = el.isContentEditable ? el.textContent : el.value;
      return got === action.value ? { ok: true } : { ok: false, error: 'Field rejected the value' };
    }
    return { ok: false, error: 'Unsupported action' };
  }
  function check(action) {
    const el = registry.get(action.target);
    return !!el && el.isConnected && (el.isContentEditable ? el.textContent : el.value) === action.value;
  }
  function clearOverlay() { document.getElementById('__pa_overlay')?.remove(); }
  function overlay(items) {
    clearOverlay();
    const root = document.createElement('div');
    root.id = '__pa_overlay';
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    for (const it of items) {
      const d = document.createElement('div'), b = it.box;
      const color = it.source === 'vision' ? '#d97706' : it.confidence >= 0.7 ? '#1d4ed8' : '#dc2626';
      d.style.cssText = `position:absolute;left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px;border:2px solid ${color};box-sizing:border-box`;
      const t = document.createElement('span');
      t.textContent = it.id;
      t.style.cssText = `position:absolute;top:-2px;right:-2px;background:${color};color:#fff;font:10px monospace;padding:0 3px`;
      d.append(t); root.append(d);
    }
    document.documentElement.append(root);
  }
  window.__perceptionAgent = { extract, execute, check, overlay, clearOverlay };
})();
