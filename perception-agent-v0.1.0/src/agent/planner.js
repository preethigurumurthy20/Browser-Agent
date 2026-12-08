// Chooses ONE next action from the fused UI state. Deterministic and local.
const SECURITY = /captcha|enter (the )?otp|one[- ]time password|verification code|i'?m not a robot|sign in to confirm you.?re not a bot/i;
export const IRREVERSIBLE = /\b(pay|payment|confirm|book now|place\s+(?:test\s+)?order|purchase|buy|submit|delete|cancel booking|transfer)\b/i;
export const DEFAULT_DEMO_ORIGIN = 'http://localhost:8000';
export const YOUTUBE_ORIGIN = 'https://www.youtube.com';
const KNOWN_ACTIONS = new Set(['done', 'ask', 'click', 'type', 'select', 'submit', 'scroll', 'choose', 'wait']);

const hay = e => [e.label, e.attrs?.name, e.attrs?.id, e.attrs?.placeholder].filter(Boolean).join(' ').trim().toLowerCase();
const find = (els, types, re) => els.filter(e => types.includes(e.type) && e.enabled && e.source !== 'vision' && re.test(hay(e)));
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const tokens = s => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];

export function normalizeLocalOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:') return null;
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    if (u.pathname !== '/' && u.pathname !== '') return null;
    if (u.search || u.hash || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function resolveDemoOrigin(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return normalizeLocalOrigin(trimmed || DEFAULT_DEMO_ORIGIN);
}

export function isExactOrigin(url, allowedOrigin) {
  if (!allowedOrigin || !url || typeof url !== 'string') return false;
  try {
    const allowed = new URL(allowedOrigin);
    if (allowed.origin !== allowedOrigin) return false;
    return new URL(url).origin === allowed.origin;
  } catch {
    return false;
  }
}

export function isHttpWebUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (/^(?:chromewebstore\.google\.com|chrome\.google\.com)$/i.test(u.hostname) && (/webstore/i.test(u.pathname) || u.hostname === 'chromewebstore.google.com')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function explainRestrictedUrl(url) {
  if (!url) return 'No active web tab is available. Open an http:// or https:// web page and try again.';
  if (/^(chrome|edge|brave|opera):\/\//i.test(url)) {
    return 'Chrome blocks extensions from reading or acting on internal browser pages (like chrome://). Open a regular website or enter a task such as a YouTube song or local train demo.';
  }
  if (/^chrome-extension:\/\//i.test(url)) {
    return 'Switch to a regular website tab (http:// or https://) or enter a task that opens a supported site.';
  }
  if (/chrome(?:webstore)?\.google\.com/i.test(url)) {
    return 'Chrome blocks extensions from scripting the Chrome Web Store. Open another website or enter a supported task.';
  }
  if (/^file:\/\//i.test(url)) {
    return 'Local file:// URLs require "Allow access to file URLs" in chrome://extensions, or serve the page over http://localhost.';
  }
  return `This page (${url}) cannot be observed by the extension. Open a standard http:// or https:// web page.`;
}

export function isTrainPassengerStage(state) {
  return find(state?.elements || [], ['input'], /passenger.*name|pax.*name/).length > 0;
}

function fill(el, wanted) {
  if (el.type === 'dropdown') {
    const w = String(wanted).toLowerCase();
    const o = (el.options || []).find(o => same(o.value, w) || same(o.text, w)) || (el.options || []).find(o => o.text.toLowerCase().includes(w));
    if (!o) return { type: 'ask', reason: `"${wanted}" is not an option in "${el.label}"` };
    return same(el.value, o.value) ? null : { type: 'select', target: el.id, value: o.value, why: `Set ${el.label} to ${o.text}` };
  }
  return same(el.value, wanted) ? null : { type: 'type', target: el.id, value: String(wanted), why: `Fill ${el.label}` };
}

export function rankTrains(buttons, req) {
  return buttons.map(b => {
    const c = b.context || '';
    const dur = c.match(/(\d+)\s*h(?:rs?)?\s*(\d+)?\s*m?/i);
    const fare = c.match(/₹\s*([\d,]+)/);
    const seats = c.match(/(\d+)\s*(?:seats?|available)/i);
    return {
      button: b, text: c,
      minutes: dur ? +dur[1] * 60 + +(dur[2] || 0) : Infinity,
      fare: fare ? +fare[1].replace(/,/g, '') : Infinity,
      seats: seats ? +seats[1] : null,
      hasClass: new RegExp(`\\b${req.travelClass}\\b`, 'i').test(c)
    };
  }).filter(r => r.hasClass && r.seats !== null && r.seats >= req.passengers)
    .sort((a, b) => req.preference === 'cheapest' ? a.fare - b.fare || a.minutes - b.minutes : a.minutes - b.minutes || a.fare - b.fare);
}

export function plan(state, req, passengers = []) {
  const els = state.elements || [];
  const text = state.text || '';
  if (SECURITY.test(text)) return { type: 'ask', reason: 'A security check (CAPTCHA or OTP) is on screen. Complete it yourself, then resume.' };
  const done = text.match(/\bPNR\s*[:#-]?\s*([A-Z0-9-]*\d[A-Z0-9-]*)/i);
  if (done) return { type: 'done', why: `Booking confirmation shown. PNR ${done[1]}` };

  const names = find(els, ['input'], /passenger.*name|pax.*name/);
  if (names.length) {
    if (names.length < req.passengers) {
      const add = find(els, ['button'], /add passenger/)[0];
      return add ? { type: 'click', target: add.id, expect: 'more_passengers', why: 'Add another passenger row' } : { type: 'ask', reason: 'Not enough passenger rows' };
    }
    if (passengers.length < req.passengers) return { type: 'ask', statusText: 'need passengers', reason: `Enter details for ${req.passengers} passengers in the panel, then resume.` };
    const ages = find(els, ['input'], /\bage/), genders = find(els, ['dropdown'], /gender/);
    for (let i = 0; i < req.passengers; i++) {
      for (const [el, v] of [[names[i], passengers[i].name], [ages[i], passengers[i].age], [genders[i], passengers[i].gender]]) {
        const a = el && fill(el, v);
        if (a) return a;
      }
    }
  }

  const fields = [
    [/\b(from|source|origin)\b/, req.from], [/\b(to|destination)\b/, req.to], [/date/, req.date],
    [/passengers|travellers/, req.passengers], [/class/, req.travelClass]
  ];
  const search = find(els, ['button'], /search|find trains/)[0];
  if (search) {
    for (const [re, v] of fields) {
      const el = find(els, ['input', 'dropdown'], re)[0];
      const a = el && v && fill(el, v);
      if (a) return a;
    }
  }

  const selects = find(els, ['button'], /\bselect\b|\bchoose\b/).filter(b => b.context);
  if (selects.length) {
    const ranked = rankTrains(selects, req);
    if (!ranked.length) return { type: 'ask', statusText: 'no eligible trains', reason: `No listed train shows ${req.travelClass} with ${req.passengers} seats.` };
    const top = ranked[0];
    return {
      type: 'click',
      target: top.button.id,
      needsApproval: true,
      expect: 'passengers',
      why: `Select ${req.preference} suitable train: ${top.text.slice(0, 140)}`
    };
  }
  if (search) return { type: 'click', target: search.id, expect: 'results', why: 'Search trains' };

  const next = find(els, ['button', 'link'], /continue|next|proceed|review|confirm|pay/)[0];
  if (next) {
    const isConfirm = IRREVERSIBLE.test(`${next.label} ${next.attrs?.name} ${next.attrs?.id}`);
    const reviewSummary = isConfirm ? text.match(/\bReview\s+(.+?)\s+(?=Confirm|Pay|Book|Submit|$)/i)?.[1]?.trim() : '';
    return {
      type: 'click',
      target: next.id,
      ...(isConfirm ? { needsApproval: true, expect: 'confirmed' } : { expect: 'review' }),
      why: reviewSummary
        ? `Confirm booking (${reviewSummary.slice(0, 140)}): press "${next.label || next.id}"`
        : `Press "${next.label || next.id}"`
    };
  }
  return { type: 'ask', reason: 'No safe next step recognised on this page.' };
}

function inferChannel(el) {
  if (el.attrs?.channel) return el.attrs.channel;
  const ctx = (el.context || '').replace(el.label || '', '').trim();
  const lines = ctx.split(/\s*[·•\n]\s*/).map(s => s.trim()).filter(Boolean);
  return lines[0] || '';
}

export function rankYouTubeResults(elements, req) {
  const titleToks = tokens(req.title);
  const artistToks = tokens(req.artist);
  const hasVideoTitleLinks = elements.some(e => e.type === 'link' && e.enabled && e.source !== 'vision' && (e.attrs?.id === 'video-title' || e.attrs?.isVideoTitle));
  const byVideoId = new Map();

  for (const el of elements) {
    if (el.type !== 'link' || !el.enabled || el.source === 'vision') continue;
    const href = el.attrs?.href || '';
    if (!href.startsWith('/watch?')) continue;
    if (el.attrs?.id === 'thumbnail') continue;
    if (hasVideoTitleLinks && el.attrs?.id !== 'video-title' && !el.attrs?.isVideoTitle) continue;
    const rawLabel = (el.label || '').trim();
    if (!rawLabel || /^(?:true|false|mix|now playing|watch later|add to queue)$/i.test(rawLabel) || /^(?:\d{1,2}:)?\d{1,2}:\d{2}\b/.test(rawLabel) || /^mix\s*-/i.test(rawLabel)) {
      continue;
    }

    const vidMatch = href.match(/[?&]v=([^&]+)/);
    const key = vidMatch ? vidMatch[1] : href.split('&')[0];
    const title = rawLabel;
    const channel = inferChannel(el);
    const titleLow = title.toLowerCase();
    const channelLow = channel.toLowerCase();
    const combinedLow = `${titleLow} ${channelLow} ${(el.context || '').toLowerCase()}`;

    const titleHits = titleToks.filter(t => titleLow.includes(t)).length;
    const artistHits = artistToks.filter(t => combinedLow.includes(t)).length;
    if (titleToks.length && titleHits === 0 && artistHits === 0) continue;

    let score = (titleToks.length ? (titleHits / titleToks.length) * 5 : 0);
    if (artistToks.length) score += (artistHits / artistToks.length) * 4;
    if (titleToks.length && titleHits === titleToks.length) score += 2;
    if (artistToks.length && artistHits === artistToks.length) score += 1.5;
    if (/\bofficial\b/.test(titleLow) || / - topic$/i.test(channelLow)) score += 0.75;
    if (/\b(cover|karaoke|reaction|8d|slowed|reverb|nightcore)\b/.test(titleLow) && !/\b(cover|karaoke|reaction|8d|slowed|reverb|nightcore)\b/.test(req.query?.toLowerCase() || '')) {
      score -= 1.5;
    }
    const prev = byVideoId.get(key);
    if (!prev || score > prev.score || (score === prev.score && title.length > prev.title.length)) {
      byVideoId.set(key, { el, title, channel, href: key, score });
    }
  }
  return [...byVideoId.values()].sort((a, b) => b.score - a.score);
}

export function planYouTube(state, req, ctx = {}) {
  const els = state.elements || [];
  const text = state.text || '';
  if (SECURITY.test(text)) {
    return { type: 'ask', reason: 'YouTube is showing a security or sign-in check. Complete it yourself, then resume.' };
  }
  if (!req || req.missing?.length || !req.query) {
    return { type: 'ask', statusText: 'need song', reason: req?.reason || 'Please specify the song title or artist to play on YouTube.' };
  }

  const urlStr = state.url || '';
  const onWatch = /\/watch\b/i.test(urlStr);
  if (onWatch && !state.media?.present) {
    return { type: 'wait', why: 'Waiting for YouTube player to load' };
  }
  if (onWatch && state.media?.present) {
    const m = state.media;
    const titleWords = tokens(req.chosenTitle || req.title);
    const mediaHay = `${m.title || ''} ${m.channel || ''}`.toLowerCase();
    const matchesIntended = !titleWords.length || titleWords.some(t => mediaHay.includes(t));
    if (matchesIntended) {
      if (!m.paused && !m.ended) {
        if (m.currentTime > 0 || m.readyState >= 2) {
          return {
            type: 'done',
            why: `Playing "${m.title}"${m.channel ? ` by ${m.channel}` : ''}.`,
            matched: { title: m.title, channel: m.channel }
          };
        }
        return {
          type: 'wait',
          matched: { title: m.title, channel: m.channel },
          why: `Waiting for "${m.title}" playback to start`
        };
      }
      if (m.paused) {
        if (!ctx.triedPlay) {
          const playBtn = els.find(e =>
            e.type === 'button' && e.enabled && e.source !== 'vision' &&
            !/autoplay|playlist|google/i.test(hay(e)) &&
            (/^play(\s*\(k\))?$/i.test((e.label || '').trim()) || /ytp-play-button/i.test(hay(e)))
          );
          if (playBtn) {
            return {
              type: 'click',
              target: playBtn.id,
              expect: 'yt_playing',
              matched: { title: m.title, channel: m.channel },
              why: `Start playback for "${m.title}"`
            };
          }
        }
        return {
          type: 'ask',
          statusText: 'Click Play to continue',
          matched: { title: m.title, channel: m.channel },
          reason: `Click Play to continue "${m.title}"${m.channel ? ` by ${m.channel}` : ''}.`
        };
      }
    }
  }

  const searchInput = els.find(e =>
    e.type === 'input' && e.enabled && e.source !== 'vision' && e.label &&
    !/voice/i.test(hay(e)) &&
    (/search_query/i.test(hay(e)) || /^search$/i.test((e.label || '').trim()) || /^search$/i.test((e.attrs?.placeholder || '').trim()))
  );
  const searchBtn = els.find(e =>
    e.type === 'button' && e.enabled && e.source !== 'vision' && e.label &&
    !/voice/i.test(hay(e)) &&
    (/^search$/i.test((e.label || '').trim()) || /search-icon-legacy|ytsearchboxcomponentsearchbutton/i.test(hay(e)))
  );
  const onResults = /\/results\b/i.test(urlStr);
  if (!searchInput && !onWatch && !onResults && (ctx.waitCount || 0) < 6) {
    return { type: 'wait', why: 'Waiting for YouTube controls to finish loading' };
  }

  if (!onResults || (searchInput && !same(searchInput.value, req.query) && !ctx.searchedQuery)) {
    if (searchInput && !same(searchInput.value, req.query)) {
      return { type: 'type', target: searchInput.id, value: req.query, why: `Type "${req.query}" in YouTube search` };
    }
    if (searchBtn) {
      return { type: 'click', target: searchBtn.id, expect: 'yt_results', why: `Search YouTube for "${req.query}"` };
    }
    if (searchInput) {
      return { type: 'submit', target: searchInput.id, expect: 'yt_results', why: `Submit YouTube search for "${req.query}"` };
    }
    return { type: 'ask', reason: 'Could not find the YouTube search box on this page.' };
  }

  if (ctx.chosenTargetId) {
    const chosenEl = els.find(e => e.id === ctx.chosenTargetId && e.enabled);
    if (chosenEl) {
      const ch = inferChannel(chosenEl);
      return {
        type: 'click',
        target: chosenEl.id,
        expect: 'yt_watch',
        matched: { title: chosenEl.label, channel: ch },
        why: `Play "${chosenEl.label}"${ch ? ` by ${ch}` : ''}`
      };
    }
  }

  const ranked = rankYouTubeResults(els, req);
  if (!ranked.length) {
    return { type: 'ask', statusText: 'no matching video', reason: `No matching YouTube video found for "${req.query}".` };
  }
  if (ranked.length > 1 && ranked[0].score - ranked[1].score <= 1.5) {
    return {
      type: 'choose',
      statusText: 'choose video',
      reason: `Multiple plausible YouTube videos matched "${req.query}". Choose one to play:`,
      choices: ranked.slice(0, 3).map(r => ({
        target: r.el.id,
        title: r.title,
        channel: r.channel || 'Unknown channel'
      }))
    };
  }
  const top = ranked[0];
  return {
    type: 'click',
    target: top.el.id,
    expect: 'yt_watch',
    matched: { title: top.title, channel: top.channel },
    why: `Open "${top.title}"${top.channel ? ` by ${top.channel}` : ''}`
  };
}

// Safety gate, applied to every planned action regardless of who planned it.
export function gate(action, state) {
  if (!action || typeof action !== 'object' || !KNOWN_ACTIONS.has(action.type)) {
    return { type: 'ask', reason: `Paused on unknown action "${action?.type ?? 'none'}". Do this step yourself, then resume.` };
  }
  if (action.type === 'done' || action.type === 'ask' || action.type === 'scroll' || action.type === 'choose' || action.type === 'wait') return action;
  if (!action.target) return { type: 'ask', reason: `Action "${action.type}" is missing a target.` };
  const el = (state.elements || []).find(e => e.id === action.target);
  if (!el) return { type: 'ask', reason: 'Planned target is not in the current page state.' };
  if (el.sensitive && action.type !== 'click') return { type: 'ask', reason: `"${el.label}" is sensitive. Fill it yourself, then resume.` };
  if (el.confidence < 0.7) return { type: 'ask', reason: `Unsure about "${el.label || el.id}" (confidence ${el.confidence}). Do this step yourself.` };
  if (action.type === 'click' && IRREVERSIBLE.test(`${el.label} ${el.attrs?.name} ${el.attrs?.id}`))
    return { ...action, needsApproval: true };
  return action;
}

// Verifies that an executed action reached the expected stage.
export function verifyAction(action, before, after) {
  if (!action || !after) return false;
  if (action.type === 'type' || action.type === 'select') {
    const el = (after.elements || []).find(e => e.id === action.target);
    return !!el && String(el.value ?? '') === String(action.value ?? '');
  }
  if (action.type !== 'click' && action.type !== 'submit') return signature(after) !== signature(before);
  const afterEls = after.elements || [];
  const beforeEls = before?.elements || [];
  const afterText = after.text || '';
  switch (action.expect) {
    case 'results':
      return find(afterEls, ['button'], /\bselect\b|\bchoose\b/).some(b => b.context);
    case 'passengers':
      return find(afterEls, ['input'], /passenger.*name|pax.*name/).length > 0;
    case 'more_passengers':
      return find(afterEls, ['input'], /passenger.*name|pax.*name/).length >
        find(beforeEls, ['input'], /passenger.*name|pax.*name/).length;
    case 'review':
      return find(afterEls, ['button', 'link'], IRREVERSIBLE).length > 0 || /\breview\b/i.test(afterText);
    case 'confirmed':
      return /\bPNR\s*[:#-]?\s*TEST-[A-Z0-9-]+\b/i.test(afterText);
    case 'yt_results':
      return /\/results\b/i.test(after.url || '') ||
        afterEls.some(e => e.type === 'link' && (e.attrs?.href || '').startsWith('/watch?'));
    case 'yt_watch':
      return /\/watch\b/i.test(after.url || '') || !!after.media?.present;
    case 'yt_playing':
      return !!after.media?.present && !after.media?.paused && !after.media?.ended &&
        (after.media.currentTime > 0 || after.media.readyState >= 2);
    case 'shop_results':
      return find(afterEls, ['button'], /add to cart/i).length > 0 || /matching products/i.test(afterText);
    case 'shop_cart':
      return /cart total:/i.test(afterText) || find(afterEls, ['button'], /place test order/i).length > 0;
    case 'shop_ordered':
      return /\border confirmed:\s*SHOP-[A-Z0-9-]+\b/i.test(afterText);
    case 'web_results':
      return after.url !== before?.url || after.text !== before?.text;
    case 'web_nav':
      return after.url !== before?.url || signature(after) !== signature(before);
    default:
      return signature(after) !== signature(before);
  }
}

export function rankShopProducts(buttons, req) {
  return buttons.map(b => {
    const c = b.context || '';
    const price = c.match(/₹\s*([\d,]+)/);
    const rating = c.match(/rating\s*([\d.]+)/i);
    return {
      button: b,
      text: c,
      price: price ? Number(price[1].replace(/,/g, '')) : Infinity,
      rating: rating ? Number(rating[1]) : 0
    };
  })
    .filter(p => req.maxPrice == null || p.price <= req.maxPrice)
    .sort((a, b) => req.preference === 'best' ? b.rating - a.rating || a.price - b.price : a.price - b.price || b.rating - a.rating);
}

export function planShop(state, req) {
  const els = state.elements || [];
  const text = state.text || '';
  if (SECURITY.test(text)) {
    return { type: 'ask', reason: 'A security check is on screen. Complete it yourself, then resume.' };
  }
  const done = text.match(/\border confirmed:\s*(SHOP-[A-Z0-9-]+)\b/i);
  if (done) return { type: 'done', why: `Test order placed (${done[1]}).` };

  if (/cart total:/i.test(text)) {
    if (req.placeOrder) {
      const orderBtn = find(els, ['button'], /place test order|place order/i)[0];
      if (orderBtn) {
        return { type: 'click', target: orderBtn.id, needsApproval: true, expect: 'shop_ordered', why: `Place test order for ${req.query}` };
      }
    }
    return { type: 'done', why: `Verified "${req.query}" item added to cart.` };
  }

  const searchInput = find(els, ['input'], /search|shopquery/i)[0];
  const searchBtn = find(els, ['button'], /^search$|shopsearch/i)[0];
  const addBtns = find(els, ['button'], /add to cart/i).filter(b => b.context);
  if (!addBtns.length || (searchInput && req.query && !same(searchInput.value, req.query))) {
    if (searchInput && req.query && !same(searchInput.value, req.query)) {
      return { type: 'type', target: searchInput.id, value: req.query, why: `Search shop for "${req.query}"` };
    }
    if (searchBtn) {
      return { type: 'click', target: searchBtn.id, expect: 'shop_results', why: `Submit shop search for "${req.query}"` };
    }
  }

  if (addBtns.length) {
    const ranked = rankShopProducts(addBtns, req);
    if (!ranked.length) {
      return { type: 'ask', statusText: 'no matching item', reason: `No product matched "${req.query}" within budget.` };
    }
    const top = ranked[0];
    return { type: 'click', target: top.button.id, expect: 'shop_cart', why: `Add ${req.preference} match to cart: ${top.text.slice(0, 120)}` };
  }

  return { type: 'ask', reason: 'No shop search or product controls found on this page.' };
}

export function formatPageOutput(state, note = '') {
  const lines = [];
  if (note) lines.push(note);
  if (state.title) lines.push(`Title: ${state.title}`);
  if (state.url) lines.push(`URL: ${state.url}`);
  if (state.headings?.length) lines.push(`Headings: ${state.headings.join(' | ')}`);
  if (state.media?.present) {
    lines.push(`Media: ${state.media.title || 'Video'} (${state.media.paused ? 'paused' : 'playing'}, ${state.media.currentTime}s)`);
  }
  const visibleControls = (state.elements || []).filter(e => e.visible && e.label);
  lines.push(`Visible controls: ${visibleControls.length}`);
  if (state.text) {
    lines.push(`Page summary: ${state.text.slice(0, 420)}${state.text.length > 420 ? '…' : ''}`);
  }
  return lines.join('\n');
}

export function planWeb(state, req, ctx = {}) {
  const els = state.elements || [];
  const text = state.text || '';
  if (SECURITY.test(text)) {
    return { type: 'ask', reason: 'A security check (CAPTCHA, OTP, or sign-in gate) is on screen. Complete it yourself, then resume.' };
  }
  if (!req || req.intent === 'summarize') {
    return { type: 'done', why: `Captured output from "${state.title || state.url}".`, output: formatPageOutput(state) };
  }
  if (req.intent === 'scroll') {
    if (ctx.scrolled) {
      return { type: 'done', why: `Scrolled ${req.direction} on "${state.title || state.url}".`, output: formatPageOutput(state) };
    }
    return { type: 'scroll', dy: req.direction === 'up' ? -600 : 600, why: `Scroll ${req.direction}` };
  }
  if (req.intent === 'play' && state.media?.present) {
    if (!state.media.paused && !state.media.ended) {
      return { type: 'done', why: `Playing "${state.media.title || state.title}".`, output: formatPageOutput(state) };
    }
    const playBtn = els.find(e =>
      e.type === 'button' && e.enabled && e.source !== 'vision' &&
      !/autoplay|playlist/i.test(hay(e)) && /^play\b/i.test((e.label || '').trim())
    );
    if (playBtn && !ctx.triedPlay) {
      return { type: 'click', target: playBtn.id, expect: 'yt_playing', why: 'Click Play' };
    }
    return { type: 'ask', statusText: 'Click Play to continue', reason: 'Click Play to continue on the page.' };
  }
  if (req.intent === 'search') {
    if (ctx.searched) {
      return { type: 'done', why: `Search results shown for "${req.query}".`, output: formatPageOutput(state, `Search: "${req.query}"`) };
    }
    const searchInput = els.find(e =>
      e.type === 'input' && e.enabled && e.source !== 'vision' && !e.sensitive &&
      !/voice/i.test(hay(e)) &&
      (e.attrs?.inputType === 'search' || /\b(q|search|search_query|query|keywords?)\b/i.test(hay(e)))
    ) || els.find(e => e.type === 'input' && e.enabled && e.source !== 'vision' && !e.sensitive);

    if (!searchInput) {
      return { type: 'ask', reason: `Could not find a search input on "${state.title || state.url}".` };
    }
    if (!same(searchInput.value, req.query)) {
      return { type: 'type', target: searchInput.id, value: req.query, why: `Type "${req.query}" into ${searchInput.label || 'search'}` };
    }
    const searchBtn = els.find(e =>
      e.type === 'button' && e.enabled && e.source !== 'vision' &&
      !/voice/i.test(hay(e)) &&
      (/\b(search|go|submit|find)\b/i.test((e.label || '').trim()) || /search/i.test(e.attrs?.id || ''))
    );
    if (searchBtn) {
      return { type: 'click', target: searchBtn.id, expect: 'web_results', why: `Search for "${req.query}"` };
    }
    return { type: 'submit', target: searchInput.id, expect: 'web_results', why: `Submit search for "${req.query}"` };
  }
  if (req.intent === 'click' && req.targetLabel) {
    if (ctx.clickedTarget) {
      return { type: 'done', why: `Opened "${req.targetLabel}" on "${state.title || state.url}".`, output: formatPageOutput(state) };
    }
    const wanted = req.targetLabel.toLowerCase();
    const wantToks = tokens(wanted);
    const scored = els
      .filter(e => ['button', 'link'].includes(e.type) && e.enabled && e.source !== 'vision' && (e.label || e.context))
      .map(e => {
        const lbl = (e.label || '').toLowerCase();
        let score = 0;
        if (lbl === wanted) score += 10;
        else if (lbl.includes(wanted)) score += 6;
        else if (wantToks.length) {
          const hits = wantToks.filter(t => lbl.includes(t)).length;
          if (hits > 0) score += (hits / wantToks.length) * 4;
        }
        return { el: e, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);

    if (!scored.length) {
      return { type: 'ask', reason: `No visible button or link matching "${req.targetLabel}" was found.` };
    }
    return {
      type: 'click',
      target: scored[0].el.id,
      expect: 'web_nav',
      why: `Click "${scored[0].el.label || scored[0].el.id}"`
    };
  }
  return { type: 'done', why: `Observed "${state.title || state.url}".`, output: formatPageOutput(state) };
}

export function revalidateApprovedTarget(action, approvedElement, latestState, allowedOrigin, approvedState = null) {
  if (!latestState || !isExactOrigin(latestState.url, allowedOrigin)) {
    return { ok: false, reason: 'Tab left the configured origin during approval.' };
  }
  if (approvedState && latestState.text !== approvedState.text) {
    return { ok: false, reason: 'Train details or booking summary changed while approval was open.' };
  }
  const latestEl = (latestState.elements || []).find(e => e.id === action.target);
  if (!latestEl || !latestEl.enabled || latestEl.visible === false || latestEl.occluded) {
    return { ok: false, reason: 'Approved target is no longer available or clickable.' };
  }
  if (approvedElement && (latestEl.type !== approvedElement.type || latestEl.label !== approvedElement.label || latestEl.context !== approvedElement.context)) {
    return { ok: false, reason: 'Approved target changed while waiting for confirmation.' };
  }
  const rechecked = gate(action, latestState);
  if (rechecked.type !== action.type || rechecked.target !== action.target) {
    return { ok: false, reason: rechecked.reason || 'Approved target failed safety revalidation.' };
  }
  return { ok: true, element: latestEl };
}

export const signature = s => JSON.stringify([
  s.url,
  s.text,
  s.media ? [s.media.present, s.media.paused, s.media.title] : null,
  (s.elements || []).filter(e => e.source !== 'vision').map(e => [e.id, e.value, e.checked, e.enabled])
]);
