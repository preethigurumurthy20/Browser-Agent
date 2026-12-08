import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest, validatePassengers, parseYouTubeRequest, parseShopRequest, parseWebRequest, understandTask } from '../src/agent/parser.js';
import { detectRegions, changeRatio } from '../src/perception/vision.js';
import { decodeYolo } from '../src/perception/models.js';
import { fuse, ambiguity } from '../src/perception/fusion.js';
import { sanitize, redactText } from '../src/perception/privacy.js';
import {
  plan,
  planYouTube,
  planShop,
  planWeb,
  formatPageOutput,
  isHttpWebUrl,
  explainRestrictedUrl,
  isTrainPassengerStage,
  rankYouTubeResults,
  YOUTUBE_ORIGIN,
  gate,
  rankTrains,
  normalizeLocalOrigin,
  resolveDemoOrigin,
  isExactOrigin,
  verifyAction,
  revalidateApprovedTarget
} from '../src/agent/planner.js';

const image = (w, h, rect) => {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  if (rect) for (let y = rect[1]; y < rect[1] + rect[3]; y++) for (let x = rect[0]; x < rect[0] + rect[2]; x++) data.set([20, 60, 200, 255], (y * w + x) * 4);
  return { data, width: w, height: h };
};
const el = o => ({ id: 'e1', type: 'button', label: '', attrs: {}, enabled: true, visible: true, occluded: false, confidence: 0.9, box: { x: 0, y: 0, w: 50, h: 20 }, context: '', ...o });

test('parses the example request', () => {
  const r = parseRequest('Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably an AC 3-tier ticket.');
  assert.deepEqual([r.from, r.to, r.date, r.passengers, r.travelClass, r.missing], ['Chennai', 'Bangalore', '2026-12-15', 2, '3A', []]);
});
test('rejects an impossible date', () => assert.ok(parseRequest('from A to B on 31 February 2027').missing.includes('date')));
test('vision finds a button-like rectangle', () => {
  const found = detectRegions(image(200, 120, [40, 40, 90, 30]));
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'control');
  assert.ok(Math.abs(found[0].box.x - 40) <= 3 && Math.abs(found[0].box.w - 90) <= 5);
});
test('vision ignores a word-like row of separate strokes', () => {
  const img = image(200, 80);
  for (let k = 0; k < 8; k++) for (let y = 30; y < 44; y++) for (let x = 40 + k * 9; x < 43 + k * 9; x++) img.data.set([0, 0, 0, 255], (y * 200 + x) * 4);
  assert.equal(detectRegions(img).length, 0);
});
test('screen change ratio', () => {
  assert.equal(changeRatio(image(20, 20), image(20, 20)), 0);
  assert.ok(changeRatio(image(20, 20), image(20, 20, [0, 0, 10, 20])) > 0.4);
});
test('YOLO decoding with suppression', () => {
  const d = Float32Array.from([50, 51, 50, 50, 20, 20, 10, 10, 0.9, 0.8]); // [1,5,2]
  const out = decodeYolo(d, [1, 5, 2], 1);
  assert.equal(out.length, 1);
});
test('fusion keeps unmatched vision boxes and flags them', () => {
  const f = fuse([el({ label: 'Go', inViewport: true })], [{ box: { x: 200, y: 200, w: 60, h: 20 }, type: 'control', confidence: 0.6 }]);
  assert.equal(f.length, 2);
  assert.equal(ambiguity(f)[0].id, 'v1');
});
test('privacy masks sensitive data', () => {
  const [a, b] = sanitize([
    el({ type: 'input', label: 'Mobile number', value: '9876543210', filled: true }),
    el({ type: 'input', label: 'Search products', attrs: { placeholder: 'e.g. headphones' }, value: 'headphones', filled: true })
  ]);
  assert.equal(a.value, '••••');
  assert.equal(b.sensitive, false);
  assert.equal(b.value, 'headphones');
  assert.equal(redactText('mail a@b.com card 4111 1111 1111 1111'), 'mail [email] card [card]');
});
test('ranking skips trains without enough seats', () => {
  const rows = [['3A 4h 0m ₹900 1 seats', 'e1'], ['3A 6h 0m ₹500 9 seats', 'e2'], ['3A 5h 0m ₹800 9 seats', 'e3']].map(([context, id]) => el({ id, context }));
  assert.deepEqual(rankTrains(rows, { travelClass: '3A', passengers: 2, preference: 'fastest' }).map(r => r.button.id), ['e3', 'e2']);
});
test('stops at CAPTCHA', () => assert.equal(plan({ text: 'Enter the CAPTCHA', elements: [] }, {}).type, 'ask'));
test('payment needs approval; low confidence asks', () => {
  const a = { type: 'click', target: 'e1' };
  assert.equal(gate(a, { elements: [el({ label: 'Pay now' })] }).needsApproval, true);
  assert.equal(gate(a, { elements: [el({ label: 'Go', confidence: 0.4 })] }).type, 'ask');
});
test('pauses on unknown actions and missing targets', () => {
  const state = { elements: [el({ label: 'Go' })] };
  assert.equal(gate({ type: 'hover', target: 'e1' }, state).type, 'ask');
  assert.equal(gate(null, state).type, 'ask');
  assert.equal(gate({ type: 'click' }, state).type, 'ask');
});
test('enforces exact local demo origin matching', () => {
  assert.equal(normalizeLocalOrigin('http://localhost:8000/'), 'http://localhost:8000');
  assert.equal(normalizeLocalOrigin('https://example.com'), null);
  assert.equal(isExactOrigin('http://localhost:8000/index.html', 'http://localhost:8000'), true);
  assert.equal(isExactOrigin('http://localhost:8001/index.html', 'http://localhost:8000'), false);
  assert.equal(isExactOrigin('http://localhost.evil.com:8000/', 'http://localhost:8000'), false);
  assert.equal(isExactOrigin('https://localhost:8000/', 'http://localhost:8000'), false);
  assert.equal(isExactOrigin('http://127.0.0.1:8000/', 'http://localhost:8000'), false);
});
test('verifies clicks by expected booking stage and rejects unrelated changes', () => {
  const before = { url: 'http://localhost:8000/', text: 'Search', elements: [el({ id: 'e1', label: 'Search trains' })] };
  const unrelated = { url: 'http://localhost:8000/', text: 'Search banner updated', elements: [el({ id: 'e1', label: 'Search trains' })] };
  assert.equal(verifyAction({ type: 'click', target: 'e1', expect: 'results' }, before, unrelated), false);

  const results = { url: 'http://localhost:8000/', text: 'Available trains', elements: [el({ id: 'e2', label: 'Select', context: 'T1002 3A 5h 45m ₹910 18 seats' })] };
  assert.equal(verifyAction({ type: 'click', target: 'e1', expect: 'results' }, before, results), true);
  assert.equal(verifyAction({ type: 'click', target: 'e2', expect: 'passengers' }, results, unrelated), false);

  const pax = { url: 'http://localhost:8000/', text: 'Traveller details', elements: [el({ id: 'e3', type: 'input', label: 'Passenger name' })] };
  assert.equal(verifyAction({ type: 'click', target: 'e2', expect: 'passengers' }, results, pax), true);

  const nonTestPnr = { url: 'http://localhost:8000/', text: 'PNR: LIVE-999', elements: [] };
  const testPnr = { url: 'http://localhost:8000/', text: 'Booked (test) PNR: TEST-123456 (simulated)', elements: [] };
  assert.equal(verifyAction({ type: 'click', target: 'e4', expect: 'confirmed' }, pax, nonTestPnr), false);
  assert.equal(verifyAction({ type: 'click', target: 'e4', expect: 'confirmed' }, pax, testPnr), true);
});
test('revalidates approved target against origin, page summary, and element identity', () => {
  const targetEl = el({ id: 'e9', label: 'Confirm test booking', context: 'Review' });
  const action = { type: 'click', target: 'e9', needsApproval: true, expect: 'confirmed' };
  const okState = { url: 'http://localhost:8000/', text: 'Review T1002 Total ₹1820', elements: [targetEl] };
  assert.equal(revalidateApprovedTarget(action, targetEl, okState, 'http://localhost:8000', okState).ok, true);

  const wrongOrigin = { ...okState, url: 'http://localhost:9000/' };
  assert.equal(revalidateApprovedTarget(action, targetEl, wrongOrigin, 'http://localhost:8000', okState).ok, false);

  const changedSummary = { ...okState, text: 'Review T1002 Total ₹2999' };
  assert.equal(revalidateApprovedTarget(action, targetEl, changedSummary, 'http://localhost:8000', okState).ok, false);

  const changedLabel = { ...okState, elements: [el({ id: 'e9', label: 'Pay ₹99999', context: 'Review' })] };
  assert.equal(revalidateApprovedTarget(action, targetEl, changedLabel, 'http://localhost:8000', okState).ok, false);
});
test('planner shows clear statuses when eligible trains or passengers are missing', () => {
  const req = parseRequest('Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably AC 3-tier.');
  const noTrainsState = {
    url: 'http://localhost:8000/',
    text: 'Available trains',
    elements: [el({ id: 'e1', label: 'Select', context: 'T1003 Sample Superfast 4h 55m 3A ₹990 1 seats' })]
  };
  const noTrainAction = plan(noTrainsState, req, []);
  assert.equal(noTrainAction.type, 'ask');
  assert.equal(noTrainAction.statusText, 'no eligible trains');

  const paxState = {
    url: 'http://localhost:8000/',
    text: 'Traveller details',
    elements: [
      el({ id: 'e2', type: 'input', label: 'Passenger name' }),
      el({ id: 'e3', type: 'input', label: 'Passenger name' })
    ]
  };
  const missingPaxAction = plan(paxState, req, [{ name: 'Asha', age: '30', gender: 'Female' }]);
  assert.equal(missingPaxAction.type, 'ask');
  assert.equal(missingPaxAction.statusText, 'need passengers');
});
test('blank origin resolves to localhost default while non-local origins are rejected', () => {
  assert.equal(resolveDemoOrigin(''), 'http://localhost:8000');
  assert.equal(resolveDemoOrigin('   \t '), 'http://localhost:8000');
  assert.equal(resolveDemoOrigin('http://localhost:8080/'), 'http://localhost:8080');
  assert.equal(resolveDemoOrigin('https://www.irctc.co.in'), null);
});
test('validates passenger lines with line numbers, examples, and counts', () => {
  const valid = validatePassengers('Asha Test, 30, Female\n\nRavi Test, 32, male', 2);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.passengers, [
    { name: 'Asha Test', age: '30', gender: 'Female' },
    { name: 'Ravi Test', age: '32', gender: 'Male' }
  ]);

  const missingComma = validatePassengers('Asha Test, 30, Female\nRavi Test 32 Male', 2);
  assert.equal(missingComma.ok, false);
  assert.equal(missingComma.error, 'Line 2: use Name, Age, Gender. Example: Asha Test, 21, Female.');

  const badFields = validatePassengers('Asha Test, 30, Female\nRavi Test, 0, Robot', 2);
  assert.equal(badFields.ok, false);
  assert.equal(badFields.error, 'Line 2: use Name, Age, Gender. Example: Asha Test, 21, Female.');

  const shortCount = validatePassengers('Asha Test, 30, Female', 2);
  assert.equal(shortCount.ok, false);
  assert.equal(shortCount.statusText, 'Needs input');
  assert.match(shortCount.error, /Enter 2 passengers \(found 1\)/);
});
test('parses YouTube instructions and asks when favourite song is unknown', () => {
  const ok = parseYouTubeRequest('Play Blinding Lights by The Weeknd on YouTube.');
  assert.deepEqual([ok.title, ok.artist, ok.query, ok.missing], ['Blinding Lights', 'The Weeknd', 'Blinding Lights The Weeknd', []]);

  const vague = parseYouTubeRequest('play my favourite song');
  assert.deepEqual(vague.missing, ['song']);
  assert.match(vague.reason, /song title or artist/i);
});
test('plans YouTube search, choice on ambiguity, playback verification, and Play prompt', () => {
  assert.equal(isExactOrigin('https://www.youtube.com/results?search_query=test', YOUTUBE_ORIGIN), true);
  assert.equal(isExactOrigin('https://music.youtube.com/', YOUTUBE_ORIGIN), false);

  const req = parseYouTubeRequest('Play Blinding Lights by The Weeknd on YouTube.');
  const homeState = {
    url: 'https://www.youtube.com/',
    text: 'YouTube',
    elements: [
      el({ id: 'e1', type: 'input', label: 'Search', attrs: { name: 'search_query', placeholder: 'Search' }, value: '' }),
      el({ id: 'e2', type: 'button', label: 'Search with your voice' }),
      el({ id: 'e3', type: 'button', label: 'Search', attrs: { id: 'search-icon-legacy' } })
    ]
  };
  const typeStep = planYouTube(homeState, req);
  assert.deepEqual({ type: typeStep.type, target: typeStep.target, value: typeStep.value }, { type: 'type', target: 'e1', value: 'Blinding Lights The Weeknd' });

  const filledHome = { ...homeState, elements: [{ ...homeState.elements[0], value: 'Blinding Lights The Weeknd' }, homeState.elements[1], homeState.elements[2]] };
  const clickSearch = planYouTube(filledHome, req);
  assert.deepEqual({ type: clickSearch.type, target: clickSearch.target, expect: clickSearch.expect }, { type: 'click', target: 'e3', expect: 'yt_results' });

  const ambiguousResults = {
    url: 'https://www.youtube.com/results?search_query=Blinding+Lights+The+Weeknd',
    text: 'Results',
    elements: [
      el({ id: 'e1', type: 'input', label: 'Search', attrs: { name: 'search_query' }, value: 'Blinding Lights The Weeknd' }),
      el({ id: 'e4', type: 'link', label: 'The Weeknd - Blinding Lights (Official Audio)', attrs: { href: '/watch?v=fHI8X4OXluQ', channel: 'The Weeknd' } }),
      el({ id: 'e5', type: 'link', label: 'The Weeknd - Blinding Lights (Official Video)', attrs: { href: '/watch?v=4NRXx6U8ABQ', channel: 'The Weeknd' } })
    ]
  };
  const chooseStep = planYouTube(ambiguousResults, req, { searchedQuery: true });
  assert.equal(chooseStep.type, 'choose');
  assert.equal(chooseStep.choices.length, 2);

  const singleResult = {
    ...ambiguousResults,
    elements: [
      ambiguousResults.elements[0],
      el({ id: 'e8', type: 'link', label: '3:24 3:24 Now playing', attrs: { id: 'thumbnail', href: '/watch?v=fHI8X4OXluQ&list=RDfHI8X4OXluQ' } }),
      el({ id: 'e9', type: 'link', label: 'Mix - The Weeknd - Blinding Lights', attrs: { href: '/watch?v=fHI8X4OXluQ&list=RDfHI8X4OXluQ' } }),
      { ...ambiguousResults.elements[1], attrs: { ...ambiguousResults.elements[1].attrs, id: 'video-title', isVideoTitle: true } }
    ]
  };
  const pickStep = planYouTube(singleResult, req, { searchedQuery: true });
  assert.equal(pickStep.type, 'click');
  assert.equal(pickStep.target, 'e4');
  assert.equal(pickStep.matched.channel, 'The Weeknd');

  const pausedWatch = {
    url: 'https://www.youtube.com/watch?v=fHI8X4OXluQ',
    text: 'Watch',
    media: { present: true, paused: true, ended: false, readyState: 4, currentTime: 0, title: 'The Weeknd - Blinding Lights (Official Audio)', channel: 'The Weeknd' },
    elements: [el({ id: 'e9', type: 'button', label: 'Play (k)' })]
  };
  assert.equal(planYouTube(pausedWatch, req, { triedPlay: false }).target, 'e9');
  const askPlay = planYouTube(pausedWatch, req, { triedPlay: true });
  assert.equal(askPlay.type, 'ask');
  assert.equal(askPlay.statusText, 'Click Play to continue');

  const playingWatch = {
    ...pausedWatch,
    media: { ...pausedWatch.media, paused: false, currentTime: 3.2 }
  };
  const doneStep = planYouTube(playingWatch, req, { triedPlay: true });
  assert.equal(doneStep.type, 'done');
  assert.match(doneStep.why, /Blinding Lights/);
});
test('parses shop instructions, compares prices/specs, and requires approval to place order', () => {
  const req = parseShopRequest('Find the cheapest laptop under ₹60000, add it to cart, and place order.');
  assert.deepEqual([req.query, req.maxPrice, req.preference, req.placeOrder], ['laptop', 60000, 'cheapest', true]);

  const resultsState = {
    url: 'http://localhost:8000/shop.html',
    text: 'Demo Shop Matching products',
    elements: [
      el({ id: 'e1', type: 'input', label: 'Search products', value: 'laptop' }),
      el({ id: 'e2', type: 'button', label: 'Search' }),
      el({ id: 'e3', type: 'button', label: 'Add to cart', context: 'ProBook 15 16 GB RAM Rating 4.7 ₹54900' }),
      el({ id: 'e4', type: 'button', label: 'Add to cart', context: 'LiteBook 14 8 GB RAM Rating 4.3 ₹46500' }),
      el({ id: 'e5', type: 'button', label: 'Add to cart', context: 'UltraBook X 16 GB RAM Rating 4.8 ₹72000' })
    ]
  };
  const addAction = planShop(resultsState, req);
  assert.equal(addAction.type, 'click');
  assert.equal(addAction.target, 'e4');

  const cartState = {
    url: 'http://localhost:8000/shop.html',
    text: 'Cart LiteBook 14 Cart total: ₹46500',
    elements: [el({ id: 'e6', type: 'button', label: 'Place test order' })]
  };
  const orderAction = gate(planShop(cartState, req), cartState);
  assert.equal(orderAction.needsApproval, true);
  assert.equal(orderAction.expect, 'shop_ordered');
});
test('supports All websites mode parsing, search, click, output formatting, and URL check', () => {
  assert.equal(isHttpWebUrl('https://example.org/docs'), true);
  assert.equal(isHttpWebUrl('http://localhost:8000/'), true);
  assert.equal(isHttpWebUrl('chrome://extensions'), false);

  assert.equal(parseWebRequest('Summarize this page').intent, 'summarize');
  assert.deepEqual(parseWebRequest('Search for neural networks'), { mode: 'web', intent: 'search', query: 'neural networks', targetSite: null, missing: [] });
  assert.deepEqual(parseWebRequest('Click Documentation'), { mode: 'web', intent: 'click', targetLabel: 'Documentation', targetSite: null, missing: [] });

  const pageState = {
    url: 'https://example.org/',
    title: 'Example Portal',
    headings: ['Welcome', 'Docs'],
    text: 'Welcome to Example Portal',
    elements: [
      el({ id: 'e1', type: 'input', label: 'Search', attrs: { inputType: 'search' }, value: '' }),
      el({ id: 'e2', type: 'button', label: 'Go' }),
      el({ id: 'e3', type: 'link', label: 'Documentation' })
    ]
  };
  const sum = planWeb(pageState, parseWebRequest('Summarize this page'));
  assert.equal(sum.type, 'done');
  assert.match(sum.output, /Title: Example Portal/);
  assert.match(formatPageOutput(pageState), /Headings: Welcome \| Docs/);

  const typeSearch = planWeb(pageState, parseWebRequest('Search for AI agents'));
  assert.deepEqual({ type: typeSearch.type, target: typeSearch.target, value: typeSearch.value }, { type: 'type', target: 'e1', value: 'AI agents' });

  const clickLink = planWeb(pageState, parseWebRequest('Click Documentation'));
  assert.deepEqual({ type: clickLink.type, target: clickLink.target, expect: clickLink.expect }, { type: 'click', target: 'e3', expect: 'web_nav' });
});
test('routes single tasks automatically without running passenger checks on non-train tasks', () => {
  const yt = understandTask('Play Blinding Lights by The Weeknd on YouTube.', 'https://example.org/', 'http://localhost:8000');
  assert.equal(yt.workflow, 'youtube');
  assert.equal(yt.targetOrigin, 'https://www.youtube.com');

  const vagueYt = understandTask('play my favourite song', 'https://www.youtube.com/', 'http://localhost:8000');
  assert.equal(vagueYt.workflow, 'ask');
  assert.equal(vagueYt.status, 'Needs input');

  const train = understandTask('Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably AC 3-tier.', 'https://example.org/', 'http://localhost:8000');
  assert.equal(train.workflow, 'train');
  assert.equal(train.startUrl, 'http://localhost:8000/');

  const shop = understandTask('Find the cheapest laptop under ₹60000, add it to cart, and place order.', 'http://localhost:8000/shop.html', 'http://localhost:8000');
  assert.equal(shop.workflow, 'shop');

  const auth = understandTask('Log in with my password', 'https://example.org/', 'http://localhost:8000');
  assert.equal(auth.workflow, 'unsupported');
  assert.equal(auth.status, 'Unsupported');

  assert.equal(isHttpWebUrl('https://chromewebstore.google.com/detail/xyz'), false);
  assert.match(explainRestrictedUrl('chrome://extensions'), /internal browser pages/i);
  assert.equal(isTrainPassengerStage({ elements: [el({ type: 'input', label: 'Passenger name' })] }), true);
  assert.equal(isTrainPassengerStage({ elements: [el({ type: 'input', label: 'From' })] }), false);
});
