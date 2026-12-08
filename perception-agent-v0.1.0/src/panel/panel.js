import { detectRegions, changeRatio } from '../perception/vision.js';
import { loadDetector, runDetector, runOcr } from '../perception/models.js';
import { fuse, ambiguity } from '../perception/fusion.js';
import { sanitize, redactText, isSensitive } from '../perception/privacy.js';
import { validatePassengers, understandTask } from '../agent/parser.js';
import {
  DEFAULT_DEMO_ORIGIN,
  YOUTUBE_ORIGIN,
  normalizeLocalOrigin,
  resolveDemoOrigin,
  isExactOrigin,
  isHttpWebUrl,
  explainRestrictedUrl,
  isTrainPassengerStage,
  formatPageOutput,
  plan,
  planYouTube,
  planShop,
  planWeb,
  gate,
  verifyAction,
  revalidateApprovedTarget,
  signature
} from '../agent/planner.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const fixedTab = Number(params.get('tabId')) || null; // used by tests
const queryOrigin = normalizeLocalOrigin(params.get('origin'));
$('origin').value = queryOrigin || $('origin').value.trim() || DEFAULT_DEMO_ORIGIN;

let running = false;
let runId = 0;
let activeTabId = null;
let lastShot = null;
let decide = null;
let chooseResolve = null;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const safeOrigin = url => {
  try { return new URL(url).origin; } catch { return url || 'unknown'; }
};

function demoStartCommand(origin) {
  try {
    const u = new URL(origin);
    const port = u.port || '8000';
    return `py -m http.server ${port} --bind ${u.hostname} -d demo`;
  } catch {
    return 'py -m http.server 8000 --bind localhost -d demo';
  }
}

function speakResultText(text) {
  if (!$('speakResult').checked || !('speechSynthesis' in window) || !text) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(redactText(text));
    u.lang = 'en-US';
    window.speechSynthesis.speak(u);
  } catch {}
}

function setProgress(text) {
  $('progress').textContent = redactText(text);
}

function showOutput(text) {
  $('outputText').textContent = redactText(text);
  $('copyOutput').hidden = !text;
}

$('copyOutput').onclick = async () => {
  const txt = $('outputText').textContent;
  if (!txt) return;
  try {
    await navigator.clipboard?.writeText(txt);
    $('copyOutput').textContent = 'Copied';
    setTimeout(() => { $('copyOutput').textContent = 'Copy output'; }, 1200);
  } catch {}
};

function clearNotice() {
  const box = $('notice');
  box.hidden = true;
  box.replaceChildren();
}

function showNotice(message, { hint = '', command = '', openUrl = '', openLabel = '' } = {}) {
  const box = $('notice');
  const main = document.createElement('div');
  main.textContent = redactText(message);
  const nodes = [main];
  if (hint) {
    const p = document.createElement('p');
    p.className = 'notice-sub';
    p.textContent = hint;
    nodes.push(p);
  }
  if (command) {
    const code = document.createElement('code');
    code.textContent = command;
    nodes.push(code);
  }
  if (openUrl) {
    const row = document.createElement('div');
    row.className = 'notice-actions';
    const btn = document.createElement('button');
    btn.id = 'openDemo';
    btn.type = 'button';
    btn.className = 'secondary';
    btn.textContent = openLabel || 'Open site';
    btn.onclick = () => {
      chrome.tabs.create({ url: openUrl, active: true }).catch(err => log('Could not open tab', err.message));
    };
    row.append(btn);
    nodes.push(row);
  }
  box.replaceChildren(...nodes);
  box.hidden = false;
}

function setStatus(s, text = s) {
  $('status').dataset.s = s;
  $('status').textContent = text;
}

function log(msg, detail = '') {
  const li = document.createElement('li');
  li.append(redactText(msg));
  const s = document.createElement('small');
  s.textContent = `${new Date().toLocaleTimeString()}${detail ? ' ' + redactText(detail) : ''}`;
  li.append(s);
  $('log').append(li);
  li.scrollIntoView({ block: 'nearest' });
}

function finishRun(statusKey, statusLabel, reason, { output = '', notice = null, speak = true } = {}) {
  setStatus(statusKey, statusLabel);
  setProgress(reason);
  if (notice) showNotice(notice.message || reason, notice);
  showOutput(output || `Status: ${statusLabel}\n${reason}`);
  if (speak) speakResultText(reason);
}

function getFixtureOrigin() {
  const configured = resolveDemoOrigin($('origin').value);
  if (!configured) {
    throw new Error(`Local fixture origin must be a local HTTP origin (for example ${DEFAULT_DEMO_ORIGIN}).`);
  }
  $('origin').value = configured;
  return configured;
}

function demoUnavailableError(allowedOrigin) {
  const err = new Error(`Local demo is unavailable at ${allowedOrigin}.`);
  err.userMessage = `Local demo is unavailable at ${allowedOrigin}.`;
  err.hint = 'Start the local demo in PowerShell, reload the tab, and try again:';
  err.command = demoStartCommand(allowedOrigin);
  err.openUrl = `${allowedOrigin}/`;
  err.openLabel = 'Open local demo';
  return err;
}

function matchesPolicy(url, allowedOrigin) {
  return allowedOrigin === 'ANY_HTTP' ? isHttpWebUrl(url) : isExactOrigin(url, allowedOrigin);
}

async function ensureTabAllowed(tabId, allowedOrigin) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url?.startsWith('chrome-error://')) {
    if (allowedOrigin !== YOUTUBE_ORIGIN && allowedOrigin !== 'ANY_HTTP') {
      throw demoUnavailableError(allowedOrigin);
    }
    throw new Error('This page failed to load in the active tab.');
  }
  if (!matchesPolicy(tab.url, allowedOrigin)) {
    if (allowedOrigin === 'ANY_HTTP') {
      throw new Error(explainRestrictedUrl(tab.url));
    }
    throw new Error(`Tab moved away from ${allowedOrigin} (${safeOrigin(tab.url)}). Stopped.`);
  }
  return tab;
}

async function targetTab() {
  if (fixedTab) return chrome.tabs.get(fixedTab);
  const [cur] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (cur && !cur.url?.startsWith('chrome-extension://')) return cur;
  const [last] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (last && !last.url?.startsWith('chrome-extension://')) return last;
  const normalTabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
  const webTab = normalTabs.find(t => !t.url?.startsWith('chrome-extension://'));
  if (webTab) return webTab;
  throw new Error('No active web tab found');
}

async function waitForTabLoad(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === 'complete' && t.url && t.url !== 'about:blank') {
      await sleep(600);
      return chrome.tabs.get(tabId);
    }
    await sleep(250);
  }
  return chrome.tabs.get(tabId);
}

async function inPage(tabId, fn, ...args) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/content.js'] });
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: fn, args });
  return result;
}

async function observe(tabId, allowedOrigin) {
  const t0 = performance.now();
  const tab = await ensureTabAllowed(tabId, allowedOrigin);
  let dom;
  try {
    await inPage(tab.id, () => window.__perceptionAgent.clearOverlay());
    dom = await inPage(tab.id, () => window.__perceptionAgent.extract());
  } catch (e) {
    const msg = e.message || '';
    if (/error page|showing error/i.test(msg) && allowedOrigin !== YOUTUBE_ORIGIN && allowedOrigin !== 'ANY_HTTP') {
      throw demoUnavailableError(allowedOrigin);
    }
    if (/cannot access|extensions gallery|chrome-error|permission/i.test(msg)) {
      throw new Error(explainRestrictedUrl(tab.url));
    }
    throw e;
  }
  if (!dom || !matchesPolicy(dom.url, allowedOrigin)) {
    throw new Error(`Observed page (${safeOrigin(dom?.url)}) does not match allowed scope (${allowedOrigin}).`);
  }
  if (allowedOrigin !== YOUTUBE_ORIGIN && allowedOrigin !== 'ANY_HTTP' && /\b(ERR_CONNECTION_REFUSED|this site can.?t be reached|unable to connect)\b/i.test(dom.text || '')) {
    throw demoUnavailableError(allowedOrigin);
  }

  let vision = [], words = [], canvas = null, change = null, scale = 1, backend = 'DOM only', ocr = false;
  const front = (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0];
  if (front?.id === tab.id) {
    try {
      const png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const bmp = await createImageBitmap(await fetchData(png));
      scale = Math.min(1, dom.viewport.w / bmp.width);
      canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const pixels = g.getImageData(0, 0, canvas.width, canvas.height);
      change = lastShot ? changeRatio(lastShot, pixels) : null;
      lastShot = pixels;
      const status = await loadDetector();
      backend = status.backend;
      vision = status.ready ? await runDetector(canvas) : detectRegions(pixels);
      const o = await runOcr(canvas);
      ocr = o.available; words = o.words;
    } catch (e) { log('Screenshot unavailable, using DOM only', e.message); }
  }
  const elements = sanitize(fuse(dom.elements, vision, words));
  const state = { ...dom, text: redactText(dom.text), elements };
  const unclear = ambiguity(elements);
  render(state, canvas, unclear, `${elements.length} elements, ${unclear.length} unclear. Vision: ${backend}. OCR: ${ocr ? 'on' : 'not available'}. ${change === null ? '' : `Screen change ${(change * 100).toFixed(1)}%. `}${Math.round(performance.now() - t0)} ms`);
  await inPage(tab.id, items => window.__perceptionAgent.overlay(items), elements.filter(e => e.visible).map(({ id, box, source, confidence }) => ({ id, box, source, confidence })));
  return state;
}

function fetchData(dataUrl) {
  const bin = atob(dataUrl.split(',')[1]), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return Promise.resolve(new Blob([bytes], { type: 'image/png' }));
}

function render(state, canvas, unclear, summary) {
  $('summary').textContent = summary;
  const view = $('shot');
  view.hidden = !canvas;
  if (canvas) {
    view.width = canvas.width; view.height = canvas.height;
    const g = view.getContext('2d');
    g.drawImage(canvas, 0, 0);
    for (const e of state.elements) {
      const { x, y, w, h } = e.box;
      if (e.sensitive) { g.fillStyle = '#111'; g.fillRect(x, y, w, h); }
      g.strokeStyle = e.source === 'vision' ? '#d97706' : e.confidence >= 0.7 ? '#1d4ed8' : '#dc2626';
      g.lineWidth = 2; g.strokeRect(x, y, w, h);
    }
  }
  const bad = new Map(unclear.map(u => [u.id, u.reason]));
  $('elements').replaceChildren(...state.elements.map(e => {
    const tr = document.createElement('tr');
    for (const v of [e.id, e.type, [e.label, e.value && `= ${e.value}`].filter(Boolean).join(' '), e.source, e.confidence]) {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    }
    if (bad.has(e.id)) tr.title = bad.get(e.id);
    return tr;
  }));
}

function showMatchedVideo(matched) {
  if (!matched?.title) return;
  const box = $('matchedInfo');
  box.textContent = `Matched video: "${matched.title}"${matched.channel ? ` — ${matched.channel}` : ''}`;
  box.hidden = false;
}

function askApproval(text) {
  setStatus('waiting', 'Waiting for approval');
  setProgress('Waiting for your approval…');
  $('approvalText').textContent = text;
  $('approval').hidden = false;
  return new Promise(r => {
    decide = outcome => {
      $('approval').hidden = true;
      decide = null;
      r(outcome);
    };
  });
}

function askChoice(text, choices) {
  setStatus('waiting', 'Needs input');
  setProgress('Choose a video to continue…');
  $('choiceText').textContent = text;
  const list = $('choiceList');
  list.replaceChildren();
  return new Promise(r => {
    const finish = picked => {
      $('choice').hidden = true;
      chooseResolve = null;
      r(picked);
    };
    chooseResolve = finish;
    for (const ch of choices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary choice-btn';
      const t = document.createElement('strong');
      t.textContent = ch.title;
      const c = document.createElement('span');
      c.textContent = ch.channel || 'YouTube channel';
      btn.append(t, c);
      btn.onclick = () => finish(ch);
      list.append(btn);
    }
    $('choice').hidden = false;
  });
}

function setRunningUi(active) {
  running = active;
  $('run').disabled = active;
  $('observe').disabled = active;
  $('origin').disabled = active;
  $('paxContinue').disabled = active;
  $('stop').disabled = !active;
}

// Voice assistant
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let listening = false;

function setVoiceStatus(text, state = '') {
  const box = $('voiceStatus');
  if (!text) { box.hidden = true; box.textContent = ''; box.dataset.v = ''; return; }
  box.textContent = text;
  box.dataset.v = state;
  box.hidden = false;
}

$('voiceDisclosure').textContent = SpeechRecognition
  ? 'Voice uses browser SpeechRecognition (en-US), which may process audio via a remote speech service. Type above for strictly offline input.'
  : 'Speech recognition is unavailable in this browser. Type your task above.';

function resetMicUi() {
  listening = false;
  $('micText').textContent = 'Speak';
  $('mic').setAttribute('aria-label', 'Speak task');
  $('mic').setAttribute('aria-pressed', 'false');
  recognition = null;
}

$('mic').onclick = async () => {
  if (running) return;
  if (!SpeechRecognition) {
    setVoiceStatus('Speech recognition is unavailable in this browser. Type your task instead.', 'error');
    return;
  }
  if (listening && recognition) {
    try { recognition.stop(); } catch { resetMicUi(); }
    return;
  }

  setVoiceStatus('Requesting microphone permission…', 'listening');
  if (navigator.mediaDevices?.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(t => t.stop());
    } catch (e) {
      resetMicUi();
      const name = e?.name || 'Error';
      setVoiceStatus(`Microphone access failed (${name}). Type your task instead.`, 'error');
      return;
    }
  }

  let startTimer = null;
  try {
    recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    listening = true;
    $('micText').textContent = 'Stop listening';
    $('mic').setAttribute('aria-label', 'Stop listening');
    $('mic').setAttribute('aria-pressed', 'true');
    startTimer = setTimeout(() => {
      if (listening && recognition) {
        try { recognition.abort?.(); } catch {}
        resetMicUi();
        setVoiceStatus('Microphone did not start. Check Chrome mic permission or type your task instead.', 'error');
      }
    }, 4000);

    recognition.onstart = () => {
      clearTimeout(startTimer);
      listening = true;
      $('micText').textContent = 'Stop listening';
      $('mic').setAttribute('aria-label', 'Stop listening');
      $('mic').setAttribute('aria-pressed', 'true');
      setVoiceStatus('Listening… speak your English task.', 'listening');
    };
    recognition.onresult = ev => {
      clearTimeout(startTimer);
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim() || '';
      if (!transcript) {
        setVoiceStatus('No speech detected (empty transcript). Try again or type your task.', 'error');
        return;
      }
      $('task').value = transcript;
      setVoiceStatus('Transcription ready — review the task box and click Run.', 'ready');
    };
    recognition.onerror = ev => {
      clearTimeout(startTimer);
      const code = ev.error || 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        setVoiceStatus(`Microphone access denied or unavailable (${code}). Type your task instead.`, 'error');
      } else if (code === 'no-speech') {
        setVoiceStatus('No speech detected (empty transcript). Try again or type your task.', 'error');
      } else {
        setVoiceStatus(`Speech recognition failed (${code}). Type your task instead.`, 'error');
      }
    };
    recognition.onend = () => {
      clearTimeout(startTimer);
      resetMicUi();
    };
    recognition.start();
  } catch (e) {
    clearTimeout(startTimer);
    resetMicUi();
    setVoiceStatus(`Microphone unavailable (${e?.message || 'error'}). Type your task instead.`, 'error');
  }
};

function tabFitsIntent(url, intent) {
  if (!url) return false;
  if (intent.workflow === 'youtube') return isExactOrigin(url, YOUTUBE_ORIGIN);
  if (intent.workflow === 'train') return isExactOrigin(url, intent.targetOrigin) && !/shop\.html/i.test(url);
  if (intent.workflow === 'shop') return isExactOrigin(url, intent.targetOrigin) && /shop\.html/i.test(url);
  if (intent.targetOrigin) return isExactOrigin(url, intent.targetOrigin);
  return isHttpWebUrl(url);
}

async function run() {
  if (running) return;
  clearNotice();
  $('matchedInfo').hidden = true;
  $('approval').hidden = true;
  $('choice').hidden = true;

  let fixtureOrigin;
  try {
    fixtureOrigin = getFixtureOrigin();
  } catch (e) {
    return finishRun('failed', 'Failed', e.message, { notice: { message: e.message } });
  }

  let currentTab = null;
  try { currentTab = await targetTab(); } catch {}

  const intent = understandTask($('task').value, currentTab?.url || '', fixtureOrigin);
  if (intent.workflow === 'ask') {
    $('log').replaceChildren();
    log('Needs input', intent.reason);
    return finishRun('waiting', 'Needs input', intent.reason, { notice: { message: intent.reason } });
  }
  if (intent.workflow === 'unsupported') {
    $('log').replaceChildren();
    log('Unsupported', intent.reason);
    return finishRun('unsupported', 'Unsupported', intent.reason, { notice: { message: intent.reason } });
  }

  const myRun = ++runId;
  const stopped = () => !running || myRun !== runId;
  $('approvalText').textContent = '';
  decide = null;
  chooseResolve = null;
  lastShot = null;
  setRunningUi(true);
  setStatus('running', 'Searching');
  setProgress('Preparing target tab…');
  $('log').replaceChildren();
  log('Understood task', `${intent.workflow}: ${$('task').value.trim()}`);

  const ytCtx = { searchedQuery: false, chosenTargetId: null, triedPlay: false, waitCount: 0 };
  const webCtx = { searched: false, clickedTarget: false, scrolled: false, triedPlay: false };

  let lastState = null;
  try {
    let tab = currentTab;
    if (!tab || !tabFitsIntent(tab.url, intent)) {
      if (intent.startUrl) {
        setProgress(`Opening ${intent.startUrl}…`);
        log(`Opening ${intent.startUrl}`);
        if (fixedTab && tab) {
          await chrome.tabs.update(tab.id, { url: intent.startUrl, active: true });
          tab = await waitForTabLoad(tab.id);
        } else {
          const created = await chrome.tabs.create({ url: intent.startUrl, active: true });
          tab = await waitForTabLoad(created.id);
        }
      } else {
        throw new Error(explainRestrictedUrl(tab?.url || ''));
      }
    }
    if (stopped()) return;

    activeTabId = tab.id;
    const allowedOrigin = intent.workflow === 'web'
      ? (intent.targetOrigin || 'ANY_HTTP')
      : intent.targetOrigin;

    await ensureTabAllowed(tab.id, allowedOrigin);

    let failures = 0;
    for (let step = 0; step < 40 && !stopped(); step++) {
      setStatus('running', 'Searching');
      setProgress(`Observing page (step ${step + 1})…`);
      let state = await observe(tab.id, allowedOrigin);
      lastState = state;
      if (stopped()) return;

      let rawAction;
      if (intent.workflow === 'train') {
        if (isTrainPassengerStage(state)) {
          const paxCheck = validatePassengers($('pax').value, intent.req.passengers);
          if (!paxCheck.ok) {
            $('paxCard').hidden = false;
            $('paxPrompt').textContent = paxCheck.error;
            log('Needs input', paxCheck.error);
            return finishRun('waiting', 'Needs input', paxCheck.error, {
              notice: { message: paxCheck.error },
              output: `Status: Needs input\nBlocked at: Traveller details\n${paxCheck.error}`
            });
          }
          $('paxCard').hidden = true;
          rawAction = plan(state, intent.req, paxCheck.passengers);
        } else {
          rawAction = plan(state, intent.req, []);
        }
      } else if (intent.workflow === 'youtube') {
        rawAction = planYouTube(state, intent.req, ytCtx);
      } else if (intent.workflow === 'shop') {
        rawAction = planShop(state, intent.req);
      } else {
        rawAction = planWeb(state, intent.req, webCtx);
      }

      const action = gate(rawAction, state);
      if (action.matched) showMatchedVideo(action.matched);

      if (action.type === 'done') {
        log(action.why);
        return finishRun('completed', 'Completed', action.why, {
          output: `Status: Completed\n${action.output || formatPageOutput(state, action.why)}`
        });
      }
      if (action.type === 'wait') {
        ytCtx.waitCount++;
        setProgress(action.why);
        log(action.why);
        await sleep(500);
        continue;
      }
      if (action.type === 'ask') {
        const label = action.statusText === 'Unsupported' ? 'Unsupported' : 'Needs input';
        const key = label === 'Unsupported' ? 'unsupported' : 'waiting';
        log(`${label}: ${action.reason}`);
        return finishRun(key, label, action.reason, {
          notice: { message: action.reason },
          output: `Status: ${label}\n${action.reason}\n\n${formatPageOutput(state)}`
        });
      }
      if (action.type === 'choose') {
        const picked = await askChoice(action.reason, action.choices);
        if (stopped() || !picked) {
          if (myRun === runId) {
            log('Selection canceled.');
            finishRun('stopped', 'Stopped', 'Selection canceled by user.', {
              output: 'Status: Stopped\nUser canceled video selection.',
              speak: false
            });
          }
          await inPage(tab.id, () => window.__perceptionAgent?.clearOverlay?.()).catch(() => {});
          return;
        }
        ytCtx.chosenTargetId = picked.target;
        intent.req.chosenTitle = picked.title;
        showMatchedVideo(picked);
        log(`Selected video: "${picked.title}" by ${picked.channel}`);
        continue;
      }

      const stepOrigin = allowedOrigin === 'ANY_HTTP' ? safeOrigin(state.url) : allowedOrigin;
      let el = state.elements.find(e => e.id === action.target);
      if (action.needsApproval) {
        const outcome = await askApproval(`${action.why}\n\nClick "${el?.label || action.target}" on ${stepOrigin}?`);
        if (stopped() || outcome !== 'approved') {
          if (outcome === 'rejected') {
            log('Approval rejected. Action left unsubmitted.');
            finishRun('rejected', 'Stopped', 'Approval rejected; action left unsubmitted.', {
              output: `Status: Stopped\nApproval rejected before clicking "${el?.label || action.target}".`,
              speak: false
            });
          } else if (myRun === runId) {
            log('Stopped before approval.');
            finishRun('stopped', 'Stopped', 'Stopped by user before approval.', {
              output: 'Status: Stopped\nStopped by user before approval.',
              speak: false
            });
          }
          await inPage(tab.id, () => window.__perceptionAgent?.clearOverlay?.()).catch(() => {});
          return;
        }
        setStatus('running', 'Searching');
        setProgress('Revalidating approved target…');
        const latest = await observe(tab.id, allowedOrigin);
        lastState = latest;
        if (stopped()) return;

        const check = revalidateApprovedTarget(action, el, latest, stepOrigin, state);
        if (!check.ok) {
          log(check.reason + ' Fresh approval required.');
          continue;
        }
        if (signature(latest) !== signature(state)) {
          log('Page changed during approval, planning again');
          continue;
        }
        state = latest;
        el = check.element;
      }

      if (stopped()) return;
      await ensureTabAllowed(tab.id, allowedOrigin);
      if (stopped()) return;
      await inPage(tab.id, () => window.__perceptionAgent.clearOverlay());
      if (stopped()) return;

      setProgress(action.why);
      const execTab = await chrome.tabs.get(tab.id);
      const expectedExecOrigin = allowedOrigin === 'ANY_HTTP' ? safeOrigin(execTab.url) : allowedOrigin;
      const res = await inPage(
        tab.id,
        a => window.__perceptionAgent.execute(a),
        { ...action, expectedOrigin: expectedExecOrigin }
      );
      if (stopped()) return;

      const private_ = el && isSensitive(el);
      log(action.why, private_ ? '' : `(${action.type} ${action.target || 'page'}, confidence ${el?.confidence ?? '1.0'})`);

      if (action.expect === 'yt_results') ytCtx.searchedQuery = true;
      if (action.expect === 'yt_playing') { ytCtx.triedPlay = true; webCtx.triedPlay = true; }
      if (action.expect === 'web_results') webCtx.searched = true;
      if (action.expect === 'web_nav') webCtx.clickedTarget = true;
      if (action.type === 'scroll') webCtx.scrolled = true;

      let verified = false;
      for (let i = 0; res?.ok && i < 6 && !verified && !stopped(); i++) {
        await sleep(400);
        if (stopped()) return;
        const after = await observe(tab.id, allowedOrigin);
        lastState = after;
        if (stopped()) return;
        if (action.type === 'type' || action.type === 'select') {
          const domOk = await inPage(tab.id, a => window.__perceptionAgent.check(a), action);
          verified = domOk && verifyAction(action, state, after);
        } else {
          verified = verifyAction(action, state, after);
        }
      }
      if (stopped()) return;

      if (verified) {
        failures = 0;
        log(action.type === 'click' || action.type === 'submit' ? 'Verified: expected stage reached' : 'Verified: field holds the intended value');
        continue;
      }
      log('Not verified', res?.error || 'Expected stage not reached');
      if (action.expect === 'yt_playing') {
        const msg = `Click Play to continue${action.matched?.title ? ` "${action.matched.title}"` : ''}.`;
        log('Needs input: ' + msg);
        return finishRun('waiting', 'Needs input', msg, {
          notice: { message: msg },
          output: `Status: Needs input\n${msg}\n\n${formatPageOutput(lastState || state)}`
        });
      }
      if (action.needsApproval) {
        const msg = 'Irreversible action did not show expected confirmation. Check the page before retrying.';
        log(msg);
        return finishRun('waiting', 'Needs input', msg, {
          notice: { message: msg },
          output: `Status: Needs input\n${msg}`
        });
      }
      if (++failures >= 3) throw new Error(`Stopped after three failed attempts (${res?.error || action.why}).`);
    }
    if (!stopped()) {
      finishRun('failed', 'Failed', 'Stopped after maximum step limit (40) without reaching completion.', {
        output: `Status: Failed\nMaximum step limit reached.${lastState ? `\n\n${formatPageOutput(lastState)}` : ''}`
      });
    }
  } catch (e) {
    if (!stopped()) {
      log('Error: ' + e.message);
      finishRun('failed', 'Failed', e.userMessage || e.message, {
        notice: {
          message: e.userMessage || e.message,
          hint: e.hint || '',
          command: e.command || '',
          openUrl: e.openUrl || '',
          openLabel: e.openLabel || ''
        },
        output: `Status: Failed\n${e.userMessage || e.message}${e.command ? `\nRun: ${e.command}` : ''}`
      });
    }
  } finally {
    if (myRun === runId) {
      setRunningUi(false);
      activeTabId = null;
    }
  }
}

$('observe').onclick = async () => {
  if (running) return;
  clearNotice();
  $('observe').disabled = true;
  try {
    const tab = await targetTab();
    const state = await observe(tab.id, 'ANY_HTTP');
    finishRun('idle', 'Ready', `Observed ${state.title || state.url}.`, {
      output: formatPageOutput(state, `Observed ${state.title || state.url}`),
      speak: false
    });
  } catch (e) {
    log('Error: ' + e.message);
    finishRun('failed', 'Failed', e.userMessage || e.message, {
      notice: { message: e.userMessage || e.message },
      speak: false
    });
  } finally {
    if (!running) $('observe').disabled = false;
  }
};

$('run').onclick = run;
$('paxContinue').onclick = run;
$('stop').onclick = () => {
  if (!running) return;
  const tabToClear = activeTabId;
  running = false;
  runId++;
  decide?.('stopped');
  chooseResolve?.(null);
  setRunningUi(false);
  activeTabId = null;
  log('Stopped by user.');
  finishRun('stopped', 'Stopped', 'Stopped by user.', {
    output: 'Status: Stopped\nExecution stopped by user.',
    speak: false
  });
  if (tabToClear) {
    inPage(tabToClear, () => window.__perceptionAgent?.clearOverlay?.()).catch(() => {});
  }
};
$('approve').onclick = () => decide?.('approved');
$('reject').onclick = () => decide?.('rejected');
$('choiceCancel').onclick = () => chooseResolve?.(null);
