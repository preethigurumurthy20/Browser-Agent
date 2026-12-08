// Loads the real extension in Chromium and tests the single task-driven assistant end to end.
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const root = path.resolve(import.meta.dirname, '..');
const extRoot = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : root;

function startDemoServer() {
  return new Promise(resolve => {
    const server = http.createServer((q, r) => {
      const f = q.url === '/' ? 'index.html' : q.url.slice(1);
      if (!['index.html', 'demo.js', 'shop.html', 'shop.js'].includes(f)) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'content-type': f.endsWith('js') ? 'text/javascript' : 'text/html; charset=utf-8' });
      r.end(fs.readFileSync(path.join(extRoot, 'demo', f)));
    }).listen(0, 'localhost', () => resolve(server));
  });
}

async function checkPanelLayout(panel, width, height, { checkApproval = false, checkPax = false } = {}) {
  await panel.setViewportSize({ width, height });
  const metrics = await panel.evaluate(({ checkApp, checkPaxArg }) => {
    const doc = document.documentElement;
    const ids = ['run', 'stop', 'mic', 'task', 'outputText'];
    if (checkApp) ids.push('approve', 'reject', 'approvalText');
    if (checkPaxArg) ids.push('pax', 'paxContinue');
    const rects = Object.fromEntries(ids.map(id => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return [id, { left: r.left, right: r.right, width: r.width, height: r.height, fontSize: parseFloat(cs.fontSize) }];
    }));
    const wrap = document.querySelector('.table-wrap').getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      scrollWidth: doc.scrollWidth,
      rects,
      tableWrapRight: wrap.right
    };
  }, { checkApp: checkApproval, checkPaxArg: checkPax });
  assert.ok(
    metrics.scrollWidth <= metrics.innerWidth,
    `Horizontal page overflow at ${width}px: scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}`
  );
  for (const [id, r] of Object.entries(metrics.rects)) {
    assert.ok(r.left >= 0 && r.right <= metrics.innerWidth + 1, `#${id} overflows at ${width}px: ${JSON.stringify(r)}`);
    assert.ok(r.height > 0 && r.width > 0, `#${id} has zero size at ${width}px`);
    assert.ok(r.fontSize >= 12, `#${id} text too small (${r.fontSize}px) at ${width}px`);
  }
  assert.ok(metrics.tableWrapRight <= metrics.innerWidth + 1, `.table-wrap overflows page at ${width}px`);
}

const server = await startDemoServer();
const demoOrigin = `http://localhost:${server.address().port}`;

const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pa-')), {
  channel: 'chromium',
  args: [`--disable-extensions-except=${extRoot}`, `--load-extension=${extRoot}`],
  viewport: { width: 1000, height: 800 }
});

try {
  // Route external test sites locally so E2E is fast & deterministic
  await ctx.route('https://www.youtube.com/**', route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/results') {
      const q = u.searchParams.get('search_query') || '';
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><title>${q} - YouTube</title>
          <form action="/results" method="get">
            <input name="search_query" aria-label="Search" value="${q.replace(/"/g, '&quot;')}">
            <button id="search-icon-legacy" aria-label="Search" type="submit">Search</button>
          </form>
          <ytd-video-renderer>
            <a id="video-title" href="/watch?v=fHI8X4OXluQ">The Weeknd - Blinding Lights (Official Audio)</a>
            <ytd-channel-name><a href="/@theweeknd">The Weeknd</a></ytd-channel-name>
          </ytd-video-renderer>
          <ytd-video-renderer>
            <a id="video-title" href="/watch?v=4NRXx6U8ABQ">The Weeknd - Blinding Lights (Official Video)</a>
            <ytd-channel-name><a href="/@theweeknd">The Weeknd</a></ytd-channel-name>
          </ytd-video-renderer>`
      });
    }
    if (u.pathname === '/watch') {
      const mode = u.searchParams.get('v') === '4NRXx6U8ABQ' ? 'blocked' : 'playable';
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><title>The Weeknd - Blinding Lights - YouTube</title>
          <ytd-watch-metadata><h1>The Weeknd - Blinding Lights (${mode === 'blocked' ? 'Official Video' : 'Official Audio'})</h1><div id="channel-name"><a>The Weeknd</a></div></ytd-watch-metadata>
          <canvas id="c" width="64" height="36"></canvas>
          <video id="v" muted playsinline width="160" height="90"></video>
          <button id="playBtn" aria-label="Play (k)">Play</button>
          <script>
            const c = document.getElementById('c');
            const g = c.getContext('2d');
            setInterval(() => { g.fillStyle = '#2563eb'; g.fillRect(0, 0, 64, 36); }, 100);
            const v = document.getElementById('v');
            v.srcObject = c.captureStream(10);
            document.getElementById('playBtn').onclick = () => {
              if (${JSON.stringify(mode)} === 'playable') v.play().catch(() => {});
            };
          </script>`
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><title>YouTube</title>
        <form action="/results" method="get">
          <input name="search_query" aria-label="Search" placeholder="Search">
          <button aria-label="Search with your voice" type="button">Voice</button>
          <button id="search-icon-legacy" aria-label="Search" type="submit">Search</button>
        </form>`
    });
  });

  await ctx.route('https://example.org/**', route => {
    const u = new URL(route.request().url());
    if (u.searchParams.get('q')) {
      const q = u.searchParams.get('q');
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><title>Results for ${q}</title>
          <h1>Search Results</h1><h2>${q} Overview</h2>
          <p>Showing verified output for ${q} on Example Portal.</p>`
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><title>Example Portal</title>
        <h1>Example Knowledge Portal</h1>
        <form action="/search" method="get">
          <input type="search" name="q" aria-label="Search" placeholder="Search articles">
          <button type="submit">Search</button>
        </form>`
    });
  });

  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const id = new URL(sw.url()).host;
  const site = ctx.pages()[0];
  await site.goto('https://www.youtube.com/');
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ active: true }))[0].id);

  const popup = ctx.waitForEvent('page');
  await sw.evaluate(
    u => chrome.windows.create({ url: u, width: 460, height: 900 }),
    `chrome-extension://${id}/src/panel/panel.html?tabId=${tabId}&origin=${encodeURIComponent(demoOrigin)}`
  );
  const panel = await popup;
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  await panel.waitForLoadState();

  // 1. Single task interface check (320px & 480px): no mode buttons or visible origin/pax initially; Speak task mic present
  assert.equal(await panel.locator('#modeTrain').count(), 0);
  assert.equal(await panel.isVisible('#origin'), false, 'origin must live inside collapsed Developer settings');
  assert.equal(await panel.isVisible('#paxCard'), false, 'passenger card must be hidden until needed');
  assert.equal(await panel.getAttribute('#mic', 'aria-label'), 'Speak task');
  assert.match(await panel.textContent('#voiceDisclosure'), /SpeechRecognition|Speech recognition/i);
  await checkPanelLayout(panel, 320, 800);
  await checkPanelLayout(panel, 480, 900);

  // 2. YouTube task with EMPTY passenger field uses already-active YouTube tab and never triggers "need passengers"
  await panel.fill('#task', 'Play Blinding Lights by The Weeknd on YouTube.');
  await panel.click('#run');
  await panel.waitForSelector('#choice', { state: 'visible', timeout: 20000 });
  assert.equal(await panel.isVisible('#paxCard'), false);
  await panel.click('#choiceList button:first-child');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'completed', null, { timeout: 30000 });
  assert.equal((await panel.textContent('#status')).trim(), 'Completed');
  assert.match(await panel.textContent('#outputText'), /Status: Completed/);
  assert.match(await panel.textContent('#outputText'), /Blinding Lights/);
  console.log('SCENARIO 1 PASSED: Single-task YouTube on active tab with empty passengers');

  // 3. Voice button click fallback & Review before Run
  await panel.click('#mic');
  await panel.waitForSelector('#voiceStatus', { state: 'visible', timeout: 10000 });
  await panel.waitForTimeout(250);
  if (await panel.getAttribute('#mic', 'aria-pressed') === 'true') await panel.click('#mic');
  console.log('SCENARIO 2 PASSED: Voice UI disclosure & fallback');

  // 4. Train workflow from unrelated active tab: searches first, validates passengers ONLY at Traveller details, handles Reject & Approval
  await site.goto('https://example.org/');
  await panel.reload();
  await panel.waitForLoadState();
  await panel.fill('#task', 'Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably AC 3-tier. Fastest train.');
  await panel.click('#run');

  // Should automatically open demoOrigin/, search trains, and ask approval for T1002 WITHOUT complaining about passengers yet
  await panel.waitForSelector('#approval', { state: 'visible', timeout: 30000 });
  assert.match(await panel.textContent('#approvalText'), /T1002/);
  assert.equal(await panel.isVisible('#paxCard'), false);
  await checkPanelLayout(panel, 320, 800, { checkApproval: true });
  await panel.locator('#approve').focus();
  await panel.keyboard.press('Tab');
  assert.equal(await panel.evaluate(() => document.activeElement?.id), 'reject');
  await panel.click('#approve');

  // Reaches Traveller details -> now #paxCard appears with Needs input
  await panel.waitForSelector('#paxCard', { state: 'visible', timeout: 30000 });
  assert.equal((await panel.textContent('#status')).trim(), 'Needs input');
  assert.match(await panel.textContent('#outputText'), /Status: Needs input/);
  await checkPanelLayout(panel, 320, 800, { checkPax: true });

  // Malformed line 2 preserves input and identifies line 2
  const badPax = 'Asha Test, 30, Female\nRavi Test 32 Male';
  await panel.fill('#pax', badPax);
  await panel.click('#paxContinue');
  await panel.waitForFunction(() => /Line 2:/.test(document.querySelector('#notice').textContent || ''));
  assert.equal(await panel.inputValue('#pax'), badPax);
  assert.equal((await panel.textContent('#notice')).trim(), 'Line 2: use Name, Age, Gender. Example: Asha Test, 21, Female.');

  // Fix passengers -> reaches Review -> Reject leaves booking unsubmitted -> Run again -> Approve -> TEST- PNR
  await panel.fill('#pax', 'Asha Test, 30, Female\nRavi Test, 32, Male');
  await panel.click('#paxContinue');
  await panel.waitForSelector('#approval', { state: 'visible', timeout: 30000 });
  assert.match(await panel.textContent('#approvalText'), /Confirm test booking/i);
  await panel.click('#reject');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'rejected');
  assert.equal(await site.isVisible('#s5'), false);
  assert.match(await panel.textContent('#outputText'), /Status: Stopped/);

  await panel.click('#run');
  await panel.waitForSelector('#approval', { state: 'visible', timeout: 30000 });
  await panel.click('#approve');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'completed', null, { timeout: 30000 });
  assert.match(await site.textContent('#ticket'), /PNR: TEST-/);
  assert.match(await panel.textContent('#outputText'), /PNR TEST-/);
  console.log('SCENARIO 3 PASSED: Train booking with late passenger validation, line-2 check, reject, and TEST- PNR');

  // 5. Ordinary website (already active tab) search + Unsupported / Restricted error reaching Output
  await site.goto('https://example.org/');
  await panel.reload();
  await panel.waitForLoadState();
  await panel.fill('#task', 'Search for quantum sensors');
  await panel.click('#run');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'completed', null, { timeout: 30000 });
  assert.match(await panel.textContent('#outputText'), /Results for quantum sensors/);

  await panel.fill('#task', 'Log in with my password');
  await panel.click('#run');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'unsupported');
  assert.match(await panel.textContent('#outputText'), /Status: Unsupported/);

  // Blocked action / no search box on page shows useful error in Output
  await site.evaluate(() => { document.title = 'Static Page'; document.body.innerHTML = '<p>Hello world</p>'; });
  await panel.fill('#task', 'Search for widgets');
  await panel.click('#run');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'waiting');
  assert.match(await panel.textContent('#outputText'), /Could not find a search input/i);
  console.log('SCENARIO 4 PASSED: Active-tab web search, Unsupported, and blocked action Output reporting');

  // 6. Stop during execution halts cleanly and shows Stopped in Output
  await site.goto(`${demoOrigin}/`);
  await panel.reload();
  await panel.waitForLoadState();
  await panel.fill('#task', 'Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably AC 3-tier. Fastest train.');
  await panel.click('#run');
  await panel.waitForSelector('#approval', { state: 'visible', timeout: 30000 });
  await panel.click('#stop');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'stopped');
  assert.equal((await panel.textContent('#status')).trim(), 'Stopped');
  assert.match(await panel.textContent('#outputText'), /Status: Stopped/);
  assert.equal(await panel.isDisabled('#stop'), true);
  assert.equal(await panel.isDisabled('#run'), false);
  console.log('SCENARIO 5 PASSED: Stop during execution');

  // 7. Shop demo via single task input
  await panel.reload();
  await panel.waitForLoadState();
  await panel.fill('#task', 'Find the cheapest laptop under ₹60000, add it to cart, and place order.');
  await panel.click('#run');
  await panel.waitForSelector('#approval', { state: 'visible', timeout: 30000 });
  assert.match(await panel.textContent('#approvalText'), /Place test order/i);
  await panel.click('#approve');
  await panel.waitForFunction(() => document.querySelector('#status').dataset.s === 'completed', null, { timeout: 30000 });
  assert.match(await site.textContent('#orderConfirm'), /Order confirmed: SHOP-/);
  assert.match(await panel.textContent('#outputText'), /Order confirmed: SHOP-/);
  console.log('SCENARIO 6 PASSED: Single-task Shop demo');

  assert.deepEqual(errors, []);
  console.log('E2E PASSED');
} finally {
  await ctx.close();
  server.close();
}
