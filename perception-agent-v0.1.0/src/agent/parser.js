// Rule-based instruction parser and task router. Runs locally.
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const CLASSES = [
  [/\b(ac\s*3[- ]?tier|3\s*ac|3a)\b/i, '3A'], [/\b(ac\s*2[- ]?tier|2\s*ac|2a)\b/i, '2A'],
  [/\b(ac\s*(1st|first)\s*class|first\s*ac|1a)\b/i, '1A'], [/\b(sleeper|sl)\b/i, 'SL'], [/\b(chair\s*car|cc)\b/i, 'CC']
];
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

export function parseRequest(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const route = t.match(/\bfrom\s+([a-z .]+?)\s+to\s+([a-z .]+?)(?=\s+(?:on|for|in|at|with)\b|[,.]|$)/i);
  let date = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)?.[0] || null;
  if (!date) {
    const m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(\d{4})\b/i);
    const month = m ? MONTHS.findIndex(x => x.startsWith(m[2].toLowerCase())) : -1;
    if (month >= 0) {
      const d = new Date(Date.UTC(+m[3], month, +m[1]));
      if (d.getUTCDate() === +m[1]) date = d.toISOString().slice(0, 10);
    }
  }
  const p = t.match(/\b(\d+|one|two|three|four|five|six)\s+(?:passengers?|people|persons?|adults?|tickets?)\b/i);
  const req = {
    from: route?.[1].trim() || null, to: route?.[2].trim() || null, date,
    passengers: p ? WORDS[p[1].toLowerCase()] || +p[1] : null,
    travelClass: CLASSES.find(([re]) => re.test(t))?.[1] || null,
    preference: /\bcheap(est)?\b|lowest fare/i.test(t) ? 'cheapest' : 'fastest'
  };
  req.missing = ['from', 'to', 'date', 'passengers', 'travelClass'].filter(k => !req[k]);
  return req;
}

const GENDERS = { female: 'Female', male: 'Male', other: 'Other' };
const PAX_EXAMPLE = 'Example: Asha Test, 21, Female.';

export function validatePassengers(rawText, requiredCount = null) {
  const lines = String(rawText || '').split(/\r?\n/);
  const passengers = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const lineNo = i + 1;
    const parts = trimmed.split(',').map(s => s.trim());
    if (parts.length !== 3) {
      return {
        ok: false,
        statusText: 'Needs input',
        error: `Line ${lineNo}: use Name, Age, Gender. ${PAX_EXAMPLE}`,
        passengers: []
      };
    }
    const [name, ageText, genderText] = parts;
    const age = Number(ageText);
    const gender = GENDERS[genderText.toLowerCase()];
    if (!name || !/^\d+$/.test(ageText) || age < 1 || age > 120 || !gender) {
      return {
        ok: false,
        statusText: 'Needs input',
        error: `Line ${lineNo}: use Name, Age, Gender. ${PAX_EXAMPLE}`,
        passengers: []
      };
    }
    passengers.push({ name, age: String(age), gender });
  }
  if (requiredCount && passengers.length < requiredCount) {
    return {
      ok: false,
      statusText: 'Needs input',
      error: `Enter ${requiredCount} passenger${requiredCount === 1 ? '' : 's'} (found ${passengers.length}). Use Name, Age, Gender. ${PAX_EXAMPLE}`,
      passengers
    };
  }
  if (requiredCount && passengers.length > requiredCount) {
    return {
      ok: false,
      statusText: 'Needs input',
      error: `Expected ${requiredCount} passenger${requiredCount === 1 ? '' : 's'}, found ${passengers.length}. Keep ${requiredCount} line${requiredCount === 1 ? '' : 's'} using Name, Age, Gender.`,
      passengers
    };
  }
  return { ok: true, passengers };
}

const VAGUE_SONG = /^(?:play\s+)?(?:my\s+favou?rite\s+song|favou?rite\s+song|(?:a|some|any)\s+song|music|something(?:\s+good)?)(?:\s+on\s+youtube)?[.!?]*$/i;

export function parseYouTubeRequest(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || VAGUE_SONG.test(t)) {
    return {
      mode: 'youtube',
      query: null,
      title: null,
      artist: null,
      missing: ['song'],
      reason: 'Please tell me the song title or artist to play on YouTube.'
    };
  }
  const cleaned = t
    .replace(/^(?:please\s+)?(?:play|search(?:\s+for)?|find|open|watch|listen\s+to)\s+/i, '')
    .replace(/\s+(?:on|in)\s+youtube[.!?]*$/i, '')
    .replace(/^["']|["'.!?]+$/g, '')
    .trim();
  if (!cleaned || /^youtube$/i.test(cleaned) || VAGUE_SONG.test(cleaned)) {
    return {
      mode: 'youtube',
      query: null,
      title: null,
      artist: null,
      missing: ['song'],
      reason: 'Please tell me the song title or artist to play on YouTube.'
    };
  }
  const byMatch = cleaned.match(/^(.+?)\s+by\s+(.+)$/i);
  const title = (byMatch ? byMatch[1] : cleaned).trim();
  const artist = byMatch ? byMatch[2].trim() : null;
  const query = artist ? `${title} ${artist}` : title;
  return { mode: 'youtube', query, title, artist, missing: [] };
}

export function parseShopRequest(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) {
    return { mode: 'shop', query: null, maxPrice: null, preference: 'cheapest', placeOrder: false, missing: ['product'] };
  }
  const budget = t.match(/\b(?:under|below|max|less than)\s*₹?\s*([\d,]+)/i);
  const maxPrice = budget ? Number(budget[1].replace(/,/g, '')) : null;
  const preference = /\b(best|top|highest|rated)\b/i.test(t) ? 'best' : 'cheapest';
  const placeOrder = /\b(order|checkout|buy|purchase|place test order|place order)\b/i.test(t);
  const productMatch = t.match(/\b(laptops?|headphones?|earbuds?)\b/i) ||
    t.replace(/^(?:please\s+)?(?:search|find|buy|order|add)\s+(?:the\s+)?(?:cheapest|best|top)?\s*/i, '')
      .replace(/\s+(?:under|below|and\s+add|to\s+cart|on\s+(?:the\s+)?shop(?:\s+demo)?).*$/i, '').trim();
  const rawQuery = Array.isArray(productMatch) ? productMatch[1] : productMatch;
  const query = rawQuery ? rawQuery.replace(/s$/i, '').trim() : null;
  const missing = query && !/^(shop(?:\s+demo)?|demo)$/i.test(query) ? [] : ['product'];
  return { mode: 'shop', query: missing.length ? null : query, maxPrice, preference, placeOrder, missing };
}

const KNOWN_SITES = [
  [/\bwikipedia\b/i, 'https://en.wikipedia.org/'],
  [/\bduckduckgo\b/i, 'https://duckduckgo.com/'],
  [/\bgoogle\b/i, 'https://www.google.com/'],
  [/\bbing\b/i, 'https://www.bing.com/'],
  [/\bgithub\b/i, 'https://github.com/']
];

export function parseWebRequest(text) {
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || /^(?:summarize|read|inspect|extract|show\s+output|what.?s\s+on\s+(?:this\s+)?page)\b/i.test(t)) {
    return { mode: 'web', intent: 'summarize', query: null, targetLabel: null, missing: [] };
  }
  const urlMatch = t.match(/\bhttps?:\/\/[^\s]+/i);
  const explicitUrl = urlMatch ? urlMatch[0].replace(/[.,!?;:]+$/, '') : null;
  let targetSite = explicitUrl;
  if (!targetSite) {
    const found = KNOWN_SITES.find(([re]) => re.test(t));
    if (found) targetSite = found[1];
  }

  if (/^scroll\s+(up|down|top|bottom)/i.test(t)) {
    return { mode: 'web', intent: 'scroll', direction: /up|top/i.test(t) ? 'up' : 'down', targetSite, missing: [] };
  }

  // Strip "on Wikipedia" / "search Wikipedia for ..."
  let cleanBody = t;
  for (const [re] of KNOWN_SITES) {
    cleanBody = cleanBody
      .replace(new RegExp(`^(?:please\\s+)?search\\s+${re.source.replace(/\\b/g, '')}\\s+for\\s+`, 'i'), 'search for ')
      .replace(new RegExp(`\\s+(?:on|in)\\s+${re.source.replace(/\\b/g, '')}[.!?]*$`, 'i'), '');
  }

  const searchMatch = cleanBody.match(/^(?:please\s+)?(?:search(?:\s+for)?|look\s*up|find|query)\s+(.+?)[.!?]*$/i);
  if (searchMatch) {
    return { mode: 'web', intent: 'search', query: searchMatch[1].replace(/^["']|["']$/g, '').trim(), targetSite, missing: [] };
  }
  const clickMatch = cleanBody.match(/^(?:please\s+)?(?:click|press|select)\s+(?:on\s+)?(?:the\s+)?(.+?)[.!?]*$/i);
  if (clickMatch) {
    return { mode: 'web', intent: 'click', targetLabel: clickMatch[1].replace(/^["']|["']$/g, '').trim(), targetSite, missing: [] };
  }
  const openOnly = /^(?:please\s+)?(?:open|go\s+to|visit)\s+(.+?)[.!?]*$/i.exec(t);
  if (openOnly) {
    if (targetSite) {
      return { mode: 'web', intent: 'summarize', query: null, targetLabel: null, targetSite, missing: [] };
    }
    return { mode: 'web', intent: 'click', targetLabel: openOnly[1].replace(/^["']|["']$/g, '').trim(), targetSite: null, missing: [] };
  }
  if (/^(?:please\s+)?play\b/i.test(t)) {
    return { mode: 'web', intent: 'play', query: t, targetSite, missing: [] };
  }
  return { mode: 'web', intent: 'search', query: cleanBody.replace(/[.!?]+$/, ''), targetSite, missing: [] };
}

const RESTRICTED_AUTH_OR_PAY = /\b(log\s*in|sign\s*in|enter\s+(?:my\s+)?password|solve\s+captcha|enter\s+(?:the\s+)?otp|credit\s*card|debit\s*card|real\s+payment|pay\s+with\s+upi)\b/i;
const UNSUPPORTED_EXTERNAL = /\b(book\s+(?:a\s+)?flight|book\s+(?:a\s+)?hotel|send\s+(?:an?\s+)?e-?mail|compose\s+e-?mail|post\s+(?:a\s+)?tweet|delete\s+my\s+account)\b/i;
const INTERNAL_BROWSER_URL = /\b(?:chrome|edge|about):\/\//i;
const AMBIGUOUS_PROMPT = /^(?:help|help me|do it|go|start|run|book|shop|open|click|play|search)[.!?]*$/i;

export function understandTask(text, activeTabUrl = '', fixtureOrigin = 'http://localhost:8000') {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) {
    return {
      workflow: 'ask',
      status: 'Needs input',
      reason: 'Enter a task first (for example: "Play Blinding Lights by The Weeknd on YouTube" or "Summarize this page").'
    };
  }
  if (RESTRICTED_AUTH_OR_PAY.test(t)) {
    return {
      workflow: 'unsupported',
      status: 'Unsupported',
      reason: 'Login, credentials, OTP, CAPTCHA, and real payments must be completed directly by you on the page.'
    };
  }
  if (INTERNAL_BROWSER_URL.test(t)) {
    return {
      workflow: 'unsupported',
      status: 'Unsupported',
      reason: 'Chrome restricts extensions from accessing or automating internal browser pages (chrome:// or edge://).'
    };
  }
  if (UNSUPPORTED_EXTERNAL.test(t)) {
    return {
      workflow: 'unsupported',
      status: 'Unsupported',
      reason: 'That workflow is unsupported. Supported tasks include YouTube search & playback, the local Train/Shop demos, and reading or searching open http/https pages.'
    };
  }
  if (AMBIGUOUS_PROMPT.test(t)) {
    return {
      workflow: 'ask',
      status: 'Needs input',
      reason: 'What would you like me to do? Specify a song for YouTube, train details for the local demo, or a search/summary on the open page.'
    };
  }

  let activeOrigin = '';
  let activePath = '';
  try {
    const u = new URL(activeTabUrl);
    activeOrigin = u.origin;
    activePath = u.pathname;
  } catch {}

  const onYouTube = activeOrigin === 'https://www.youtube.com';
  const onFixture = activeOrigin === fixtureOrigin;
  const onShopDemo = onFixture && /shop\.html/i.test(activePath);

  const isYouTubeTask = /\byoutube\b/i.test(t) ||
    (/\b(play|listen\s+to)\b/i.test(t) && (onYouTube || /\b(by|song|music|track)\b/i.test(t)));
  if (isYouTubeTask) {
    const yt = parseYouTubeRequest(t);
    if (yt.missing.length) {
      return { workflow: 'ask', status: 'Needs input', reason: yt.reason };
    }
    return {
      workflow: 'youtube',
      targetOrigin: 'https://www.youtube.com',
      startUrl: 'https://www.youtube.com/',
      req: yt
    };
  }

  const isTrainTask = /\b(train|rail|ticket|pnr|ac\s*[123]\s*-?\s*tier|sleeper|chair\s*car)\b/i.test(t) ||
    (onFixture && !onShopDemo && /\bfrom\s+.+\s+to\s+/i.test(t));
  if (isTrainTask) {
    const req = parseRequest(t);
    if (req.missing.length) {
      return {
        workflow: 'ask',
        status: 'Needs input',
        reason: `Please add the missing train details (${req.missing.join(', ')}). Example: "Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably AC 3-tier."`
      };
    }
    return {
      workflow: 'train',
      targetOrigin: fixtureOrigin,
      startUrl: `${fixtureOrigin}/`,
      req
    };
  }

  const isShopTask = onShopDemo ||
    /\bshop\s+demo\b/i.test(t) ||
    (/\b(laptop|headphones|earbuds)\b/i.test(t) && /\b(cart|under\s*₹|place\s+(?:test\s+)?order)\b/i.test(t) && (!activeOrigin || onFixture));
  if (isShopTask) {
    const req = parseShopRequest(t);
    if (req.missing.length) {
      return {
        workflow: 'ask',
        status: 'Needs input',
        reason: 'Which product should I search for in the local shop demo (for example: laptop or headphones)?'
      };
    }
    return {
      workflow: 'shop',
      targetOrigin: fixtureOrigin,
      startUrl: `${fixtureOrigin}/shop.html`,
      req
    };
  }

  const webReq = parseWebRequest(t);
  return {
    workflow: 'web',
    targetOrigin: webReq.targetSite ? (() => { try { return new URL(webReq.targetSite).origin; } catch { return null; } })() : null,
    startUrl: webReq.targetSite || null,
    req: webReq
  };
}
