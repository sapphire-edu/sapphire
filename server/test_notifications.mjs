#!/usr/bin/env node
// Exercise the bell and verify saved subjects and incoming titles stay literal text.
//     node server/test_notifications.mjs [--keep] [--debug]
//
// The app is served from this checkout on an ephemeral loopback port. No packages are needed:
// the browser is driven over the DevTools protocol with Node's own HTTP and WebSocket clients,
// in real time, waiting on explicit page conditions instead of a clock.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STORAGE_KEY = 'nsw-grade-tracker-v1';
const PAYLOAD = '<img src=x onerror="window.__xss=1">';
const BENIGN = 'Physics Extension';
const STEP_TIMEOUT_MS = 30000;

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function gradebook() {
  return {
    userName: 'QA',
    subjects: [
      { id: 'xss-subject', name: PAYLOAD, color: '#123456', icon: '', assessments: [], upcoming: [] },
      { id: 'benign-subject', name: BENIGN, color: '#abcdef', icon: '', assessments: [], upcoming: [] },
    ],
  };
}

function startServer() {
  const server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    if (pathname === '/__blank') {
      response.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      response.end('<!doctype html><html><head><meta charset="utf-8"><title>seed</title></head><body></body></html>');
      return;
    }
    const target = resolve(ROOT, `.${pathname}`);
    if (target !== ROOT && !target.startsWith(ROOT + sep)) {
      response.writeHead(403, { 'Content-Type': MIME['.txt'] });
      response.end('forbidden');
      return;
    }
    try {
      const info = await stat(target);
      const file = info.isDirectory() ? join(target, 'index.html') : target;
      const body = await readFile(file);
      response.writeHead(200, {
        'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404, { 'Content-Type': MIME['.txt'] });
      response.end('not found');
    }
  });
  return new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ready(server));
  });
}

async function findChromium() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
  for (const cache of ['Library/Caches/ms-playwright', '.cache/ms-playwright']) {
    const base = join(homedir(), cache);
    const entries = await readdir(base).catch(() => []);
    for (const entry of entries.filter((name) => name.startsWith('chromium-')).sort().reverse()) {
      for (const layout of ['chrome-mac-arm64', 'chrome-mac', 'chrome-linux']) {
        candidates.push(
          join(base, entry, layout, 'Chromium.app/Contents/MacOS/Chromium'),
          join(base, entry, layout, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
          join(base, entry, layout, 'chrome'),
          join(base, entry, layout, 'headless_shell'),
        );
      }
    }
  }
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

class Devtools {
  constructor(socket, debug) {
    this.socket = socket;
    this.debug = debug;
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();
    socket.addEventListener('message', (event) => this.receive(JSON.parse(event.data)));
    socket.addEventListener('close', () => this.abandon(new Error('the browser closed the DevTools socket')));
  }

  static async connect(url, debug) {
    const socket = new WebSocket(url);
    const client = new Devtools(socket, debug);
    await new Promise((ready, fail) => {
      socket.addEventListener('open', ready, { once: true });
      socket.addEventListener('error', () => fail(new Error(`could not open ${url}`)), { once: true });
    });
    return client;
  }

  receive(message) {
    if (message.id) {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.error) waiting.fail(new Error(`${waiting.method}: ${message.error.message}`));
      else waiting.ready(message.result ?? {});
      return;
    }
    if (this.debug) {
      const text = message.params?.args?.map((arg) => arg.value ?? arg.description).join(' ');
      if (text) process.stderr.write(`  browser ${message.method}: ${text}\n`);
    }
    for (const listener of this.events.get(message.method) || []) listener(message.params ?? {});
  }

  abandon(error) {
    for (const waiting of this.pending.values()) waiting.fail(error);
    this.pending.clear();
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((ready, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`${method} did not answer within ${STEP_TIMEOUT_MS}ms`));
      }, STEP_TIMEOUT_MS);
      this.pending.set(id, {
        method,
        ready: (result) => {
          clearTimeout(timer);
          ready(result);
        },
        fail: (error) => {
          clearTimeout(timer);
          fail(error);
        },
      });
      this.socket.send(JSON.stringify(message));
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {}
    this.abandon(new Error('the harness closed the DevTools socket'));
  }
}

async function launchBrowser(chromium, profile, debug) {
  const child = spawn(
    chromium,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--mute-audio',
      '--window-size=1200,900',
      // No virtual time: the flow runs in real time and the harness waits on page state.
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      // Only this checkout is reachable, so font and icon CDNs fail fast instead of hanging.
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', debug ? 'inherit' : 'pipe'] },
  );
  let spawnError = null;
  child.once('error', (error) => {
    spawnError = error;
  });

  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`could not start ${chromium}: ${spawnError.message}`);
    const contents = await readFile(portFile, 'utf8').catch(() => null);
    if (contents && contents.includes('\n')) {
      const [port, path] = contents.trim().split('\n');
      const socket = await Devtools.connect(`ws://127.0.0.1:${port}${path}`, debug);
      return { child, socket };
    }
    await new Promise((tick) => setTimeout(tick, 50));
  }
  child.kill('SIGKILL');
  throw new Error('the browser did not open a DevTools port');
}

class Page {
  constructor(client, session) {
    this.client = client;
    this.session = session;
    this.console = [];
  }

  static async open(client) {
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(client, sessionId);
    await client.send('Page.enable', {}, sessionId);
    await client.send('Runtime.enable', {}, sessionId);
    client.events.set('Runtime.consoleAPICalled', [
      ...(client.events.get('Runtime.consoleAPICalled') || []),
      (params) => page.console.push(`${params.type}: ${params.args.map((arg) => arg.value ?? arg.description).join(' ')}`),
    ]);
    client.events.set('Runtime.exceptionThrown', [
      ...(client.events.get('Runtime.exceptionThrown') || []),
      (params) => page.console.push(`exception: ${params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text}`),
    ]);
    return page;
  }

  async evaluate(expression) {
    const answer = await this.client.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      this.session,
    );
    if (answer.exceptionDetails) {
      throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
    }
    return answer.result?.value;
  }

  async navigate(url) {
    await this.client.send('Page.navigate', { url }, this.session);
  }

  // Waits on a fact about the page, in real time. A navigation in flight makes evaluation
  // throw, which only means "not yet" here.
  async waitFor(step, expression) {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    let last = 'never evaluated';
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression)) return;
        last = 'condition is still false';
      } catch (error) {
        last = error.message;
      }
      await new Promise((tick) => setTimeout(tick, 50));
    }
    throw new Error(`timed out at ${step} after ${STEP_TIMEOUT_MS}ms (${last})`);
  }
}

async function checkAchievements(page) {
  await page.evaluate(`(async () => {
    const open = document.getElementById('achievements-open');
    const dialog = document.getElementById('achievements');
    const gallery = document.getElementById('achievement-gallery');
    const toast = document.getElementById('achievement-toast');
    open.click();
    if (!dialog.open || gallery.querySelectorAll('article').length !== 20 || gallery.textContent.includes('Déjà Vu'))
      throw Error('Missing badges or unrevealed secrets exposed');
    dialog.close();
    openAssessmentModal('benign-subject');
    const form = elements.assessmentForm;
    form.elements.assessment.value = 'Test';
    form.elements.score.value = '20';
    form.elements.total.value = '20';
    form.elements.date.value = schoolDate();
    form.requestSubmit();
    if (!toast.textContent.includes('Flawless')) throw Error('New achievement not announced');
    open.click();
    if (gallery.querySelectorAll('.earned').length !== 2 || gallery.querySelector('[data-pin]'))
      throw Error('Unexpected guest achievements or pin controls');
    await document.fonts.ready;
    const glyph = gallery.querySelector('.earned .lu');
    if (!getComputedStyle(glyph, '::before').fontFamily.includes('lucide') || !document.fonts.check('22px lucide'))
      throw Error('Badge icon did not use Lucide');
    dialog.querySelector('[data-period="' + state.data.schoolYear + '"]').click();
    if (gallery.querySelectorAll('.earned').length !== 1) throw Error('Lifetime badge in annual list');
    dialog.close();
    const slides = buildWrappedSlides(buildWrappedStats(state.data.schoolYear));
    if (!slides.find(s => s.id === 'achievements')?.html.includes('Flawless')) throw Error('Missing Wrapped badges');
    state.data.subjects[1].target = 100;
    cloudState.user = { id: 'test' };
    socialProfile.username = 'tester';
    const writes = [];
    backend.profile.pin = async ids => writes.push(ids);
    open.click();
    for (const pin of Array.from(gallery.querySelectorAll('[data-pin]'))) pin.click();
    if (writes.length || gallery.querySelectorAll('[data-pin][aria-pressed=true]').length !== 3)
      throw Error('Pins not opt-in or cap missing');
    document.getElementById('save-pins').click();
    await Promise.resolve();
    if (writes.length !== 1 || writes[0].length !== 3 || !friendBadgesHtml(writes[0]).includes('Flawless'))
      throw Error('Badge showcase did not save');
    dialog.close();
    open.click();
    if (dialog.querySelectorAll('.badge-pins button').length !== 3) throw Error('Missing saved pins');
    for (let i = 0; i < 3; i++) dialog.querySelector('.badge-pins button').click();
    backend.profile.pin = async () => { throw Error('Offline'); };
    document.getElementById('save-pins').click();
    await Promise.resolve();
    if (!dialog.textContent.includes('Could not save') || socialProfile.badges.length !== 3)
      throw Error('Failed unpin changed the saved profile');
    backend.profile.pin = async ids => writes.push(ids);
    document.getElementById('save-pins').click();
    await Promise.resolve();
    if (writes[1].length !== 0 || socialProfile.badges.length) throw Error('Unable to clear pins');
    clearProfile();
    cloudState.user = null;
    if (dialog.open || socialProfile.badges.length) throw Error('Pins survived sign-out');
  })()`);
}

// Exercise real slide changes, including a motion change before a reveal completes.
async function checkWrapped(page) {
  await page.evaluate(`(() => {
    const open = document.getElementById('wrapped-open');
    open.focus();
    open.click();
    const root = document.getElementById('wrapped');
    const current = () => root.querySelector('.w-slide.is-current');
    if (!current().querySelector('.w-jewel')) throw Error('Missing Wrapped cover');
    current().querySelector('[data-wrapped="next"]').click();
    const motion = root.querySelector('.w-motion');
    motion.click();
    const count = current().querySelector('[data-count]');
    if (count.textContent !== count.dataset.count) throw Error('Motion off left an unfinished counter');
    motion.click();
    root.querySelector('.w-nav [data-wrapped="next"]').click();
    if (!current().querySelector('.w-beam') || current().dataset.slide !== 'average') throw Error('Missing average spotlight');
    motion.click();
    const result = current().querySelector('.w-big');
    if (getComputedStyle(result.parentElement).opacity !== '1' || result.textContent !== '100%')
      throw Error('Interrupted reveal did not show the final result');
    document.dispatchEvent(new KeyboardEvent('keydown', {key:'End'}));
    if (current().dataset.slide !== 'card' || !root.querySelector('.w-nav [data-wrapped="next"]').disabled)
      throw Error('Last slide navigation still enabled');
    current().querySelector('[data-wrapped="restart"]').click();
    if (current().dataset.slide !== 'cover' || current().querySelector('[data-wrapped="next"]').disabled)
      throw Error('Could not replay Wrapped');
    motion.click();
    root.querySelector('.w-close').click();
    if (document.activeElement !== open) throw Error('Lost focus on exit');
  })()`);
  await page.client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  }, page.session);
  await page.evaluate(`(() => {
    openWrapped({ slide: 3 });
    const root = document.getElementById('wrapped');
    if (!root.classList.contains('is-still') || root.querySelector('.w-slide.is-current').getAnimations({subtree:true}).length)
      throw Error('Reduced motion did not bypass the spotlight sequence');
    closeWrapped();
  })()`);
}

async function checkBoardBadges(page) {
  await page.evaluate(`(async () => {
    document.getElementById('nav-leaderboard').click();
    Object.assign(cloudState, { enabled: true, ready: true, user: { id: 'viewer' }, cloudReady: true });
    backend.available = true;
    Object.assign(socialProfile, { username: 'viewer', loaded: true, badges: ['ten'] });
    renderProfileSurfaces();
    if (!document.querySelector('#profile-pins:not([hidden]) .achievement-icon')) throw Error('Missing account pins');
    const docs = ['viewer', 'river', 'alex'].map((username, i) => ({
      id: 'task' + i, username, subjectName: 'Science', assessmentName: 'Exam', score: 90 - i, total: 100,
      percent: 90 - i, weight: 1,
    }));
    renderLeaderboardBoard(docs);
    const row = name => document.querySelector('.leaderboard-entry[data-username="' + name + '"]');
    row('river').click();
    const shelf = document.getElementById('lb-popup-badges');
    if (!shelf.hidden) throw Error('Empty pin shelf should be hidden');
    friends.friends = [{username:'River', badges:['roll', 'flawless']}];
    friends.incoming = [{username:'alex', badges:['veteran']}];
    renderFriends();
    if (shelf.hidden || !shelf.textContent.includes('On a Roll') || shelf.querySelectorAll('.achievement-icon').length !== 2)
      throw Error('An open profile missed late-arriving pins');
    const pin = shelf.querySelector('button');
    pin.focus();
    const tip = pin.querySelector('[role=tooltip]:popover-open');
    if (!tip || !tip.textContent.includes('Uncommon') || !tip.textContent.includes('three rising marks'))
      throw Error('Focused badge did not explain rarity and criteria');
    if (row('alex').querySelector('.achievement-icon') || row('river').querySelectorAll('.achievement-icon').length !== 2)
      throw Error('Leaderboard previews must use accepted friends only');
    friends.friends = [];
    renderFriends();
    if (tip.matches(':popover-open') || !shelf.hidden || shelf.textContent || row('river').querySelector('.achievement-icon')) throw Error('Stale friend pins');
    closeLeaderboardPopup();
    row('viewer').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}));
    if (!document.getElementById('lb-popup-badges').textContent.includes('Getting Started')) throw Error('Missing own pins on keyboard open');
    closeLeaderboardPopup();
    elements.leaderboardSubjectSelect.value = 'Science';
    elements.leaderboardSubjectSelect.dispatchEvent(new Event('change'));
    await Promise.resolve();
    const filters = [...document.querySelectorAll('.leaderboard-filters .choice-button')];
    if (filters.length !== 2 || filters.some(button => button.offsetHeight !== 44)) throw Error('Oversized leaderboard filters');
    clearProfile();
    if (document.querySelector('#profile-pins .achievement-icon, .leaderboard-entry .achievement-icon')) throw Error('Sign-out retained pins');
  })()`);
}

async function checkButtonColours(page) {
  await page.evaluate(`(() => {
    const accent = () => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    };
    const assertAccent = (selector, label, expected) => {
      const el = document.querySelector(selector);
      if (!el) throw Error('Missing ' + label);
      const actual = getComputedStyle(el).backgroundColor;
      if (actual !== expected) throw Error(label + ' is ' + actual + ', expected ' + expected);
    };
    for (const mode of ['light', 'dark']) {
      setTheme(mode);
      const expected = accent();
      assertAccent('#quick-add-button', mode + ' primary button', expected);
      assertAccent('#study-join .primary-button', mode + ' dialog primary button', expected);
      assertAccent('#study-invites', mode + ' study invite badge', expected);
      if (getComputedStyle(document.querySelector('#study-join .ghost-button')).backgroundColor === expected)
        throw Error(mode + ' ghost button lost its secondary fill');
    }
    setTheme('light');
  })()`);
}

async function checkPhone(page, origin) {
  async function resize(width, height = 800) {
    await page.client.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: true,
    }, page.session);
    await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  }
  await page.navigate(`${origin}/__blank`);
  await page.waitFor('phone seed', 'document.title === "seed"');
  await page.evaluate(`localStorage.clear(); localStorage.setItem('${STORAGE_KEY}', ${JSON.stringify(JSON.stringify(gradebook()))})`);
  await resize(390);
  await page.client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  }, page.session);
  await page.navigate(`${origin}/index.html`);
  await page.waitFor('phone launch', 'document.readyState === "complete" && document.body.dataset.phonePage === "today"');
  await page.evaluate(`(async () => {
    const heading = document.querySelector('#phone-work h2');
    for (const mode of ['dark', 'light']) {
      setTheme(mode);
      const expected = getComputedStyle(document.body).getPropertyValue('--text-primary').trim();
      const probe = document.createElement('span');
      probe.style.color = expected;
      heading.append(probe);
      if (getComputedStyle(heading).color !== getComputedStyle(probe).color)
        throw Error('Stale phone text colour after switching to ' + mode);
      probe.remove();
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      probe.style.color = accent;
      heading.append(probe);
      const nav = document.querySelector('#phone-nav [aria-current]');
      if (getComputedStyle(nav).color !== getComputedStyle(probe).color)
        throw Error('Phone navigation accent stayed dark in ' + mode);
      probe.remove();
    }
    document.querySelector('#phone-nav [data-phone-go="subjects"]').click();
    document.getElementById('add-subject-open').click();
    const panel = document.querySelector('#add-subject-modal .modal-panel');
    await new Promise(requestAnimationFrame);
    if (document.activeElement !== panel.querySelector('h2'))
      throw Error('Opening a phone editor selected a control instead of its heading');
    if (panel.offsetWidth !== innerWidth || panel.offsetHeight !== innerHeight || !document.querySelector('.layout').inert)
      throw Error('Subject creation did not take over the phone screen');
    panel.querySelector('.modal-header button').click();
    if (document.querySelector('.layout').inert) throw Error('Phone screen still inert after returning');
    document.querySelector('[data-action="open-subject"][data-id="benign-subject"]').click();
    document.querySelector('[data-action="phone-add-mark"]').click();
    const form = elements.assessmentForm;
    form.elements.assessment.value = 'Practical';
    form.elements.score.value = 8;
    form.elements.total.value = 10;
    form.requestSubmit();
    if (!document.querySelector('.phone-mark')?.textContent.includes('80.0%')) throw Error('Missing phone mark');
    cloudState.user = { id: 'qa' };
    cloudState.cloudReady = true;
    document.querySelector('[data-phone-menu="add"]').click();
    document.querySelectorAll('#phone-options button')[1].click();
    const fields = elements.upcomingForm.elements;
    if (!assessmentPicker.hidden || fields.subjectId.value !== 'benign-subject' || fields.upcomingType.value !== 'homework')
      throw Error('Incorrect homework defaults or sharing enabled');
    cloudState.user = null;
    cloudState.cloudReady = false;
    fields.upcomingName.value = 'Read chapter 2';
    elements.upcomingForm.requestSubmit();
    history.back();
  })()`);
  await page.waitFor('back to subjects', `document.body.dataset.phonePage === 'subjects' && !phoneSubjectId()`);
  await page.evaluate(`(() => {
    document.querySelector('[data-phone-go="today"]').click();
    document.querySelector('.phone-task [aria-label="Complete homework: Read chapter 2"]').click();
    elements.confirmAccept.click();
  })()`);
  await page.waitFor('completed homework', `!document.querySelector('.phone-task') && !state.data.subjects[1].upcoming.length`);
  await page.evaluate(`(() => {
    document.querySelector('[data-phone-go="planner"]').click();
    selectCalendarDay('2099-12-30');
    elements.calendarNext.click();
    if (calendarState.selected !== '2100-01-06') throw Error('Week navigation failed at year boundary');
    document.querySelector('#phone-week button').click();
    if (elements.calendarGrid.closest('.is-phone-week')) throw Error('Month did not expand');
    document.querySelector('#phone-week button').click();
    document.querySelector('[data-phone-menu="add"]').click();
    document.querySelectorAll('#phone-options button')[2].click();
    elements.upcomingForm.elements.upcomingName.value = 'Project';
  })()`);
  await resize(701, 390);
  await resize(320, 480);
  await page.evaluate(`(() => {
    const form = elements.upcomingForm;
    if (!elements.upcomingModal.classList.contains('is-open') || form.elements.upcomingName.value !== 'Project' ||
        form.elements.upcomingDate.value !== '2100-01-06') throw Error('Lost selected date or editor on resize');
    form.requestSubmit();
    if (!calendarAgenda.textContent.includes('Project')) throw Error('Missing scheduled assessment');
  })()`);
  for (const width of [320, 390, 430, 700, 701, 1280]) {
    await resize(width);
    await page.evaluate(`(() => {
      const mobile = innerWidth <= 700;
      if (Boolean(document.querySelector('#phone-nav').offsetHeight) !== mobile) throw Error('Wrong navigation at ' + innerWidth);
      if (mobile) {
        for (const route of ['today', 'subjects', 'calendar', 'timetable', 'analytics', 'leaderboard']) {
          navigatePhone(route);
          if (document.documentElement.scrollWidth > innerWidth) throw Error(route + ' overflow at ' + innerWidth);
          if (route === 'analytics') {
            const row = document.querySelector('#assessment-table .v2-an-row');
            const bounds = row.getBoundingClientRect();
            for (const button of row.querySelectorAll('button:not([hidden])')) {
              const rect = button.getBoundingClientRect();
              if (!rect.width || rect.left < bounds.left || rect.right > bounds.right)
                throw Error('Assessment action outside its row at ' + innerWidth);
            }
          }
        }
      }
    })()`);
  }
  await page.navigate(`${origin}/__blank`);
  await page.waitFor('desktop reload seed', 'document.title === "seed"');
  await page.navigate(`${origin}/index.html`);
  await page.waitFor('desktop reload', 'document.readyState === "complete" && document.title === "Sapphire"');
  await page.evaluate(`(() => {
    const marks = state.data.subjects.flatMap(subject => subject.assessments);
    const work = getUpcomingAssessments();
    if (marks.length !== 1 || marks[0].name !== 'Practical' || work.length !== 1 || work[0].name !== 'Project' ||
        work[0].type !== 'assessment' || !document.querySelector('[data-view="dashboard"].is-active'))
      throw Error('Phone edits or desktop tab not preserved');
  })()`);
}

async function checkPlannerDates(page) {
  await page.evaluate(`(async () => {
    const subject = state.data.subjects[1];
    const copy = subject.upcoming[1];
    delete copy.sharedDateRevision;
    Object.assign(copy, {name:'My draft', notes:'Private', weight:17, date:'2099-03-05'});
    const unrelated = {...copy, id:'unlinked'};
    subject.upcoming.push(unrelated);
    const button = () => calendarInbox.querySelector('[data-shared=update-date]');
    if (button()) throw Error('Title edit offered a date change');
    sharedFixture = {...sharedFixture, revision:3, dateChanges:[{id:'first', revision:3, date:'2099-03-12'}]};
    await refreshCalendars();
    if (!calendarInbox.textContent.includes('5 Mar → 12 Mar') || copy.date !== '2099-03-05')
      throw Error('Legacy copy not offered the right dates');
    calendarInbox.querySelector('[data-shared=keep-date]').click();
  })()`);
  await page.waitFor('date kept', 'noticeStatus.textContent.includes("kept") || [...document.querySelectorAll(".s-toast")].some(toast => toast.textContent.includes("date was kept"))');
  await page.evaluate(`(async () => {
    state.data = normalizeData(JSON.parse(localStorage.getItem('${STORAGE_KEY}')));
    const subject = state.data.subjects[1];
    const copy = subject.upcoming.find(item => item.id === 'shared-first');
    const button = () => calendarInbox.querySelector('[data-shared=update-date]');
    sharedFixture = {...sharedFixture, revision:4, title:'Renamed'};
    await refreshCalendars();
    if (button() || copy.date !== '2099-03-05') throw Error('Keep did not survive reload and title edit');
    noticePanel.hidePopover();
    openUpcomingEditor(subject.id, copy.id);
    const fields = elements.upcomingForm.elements;
    fields.upcomingName.value = 'My report';
    fields.upcomingDate.value = '2099-03-07';
    fields.upcomingNotes.value = 'Keep my notes';
    fields.upcomingWeight.value = '12';
    fields.subjectId.value = state.data.subjects[0].id;
    elements.upcomingForm.requestSubmit();
    const moved = state.data.subjects[0].upcoming.find(item => item.id === copy.id);
    if (moved?.sharedDateRevision !== 3 || moved.name !== 'My report' || moved.notes !== 'Keep my notes' ||
        moved.weight !== 12 || moved.date !== '2099-03-07') throw Error('Local edit lost copied data');
    noticeBell.click();
  })()`);
  await page.waitFor('edited copy', 'noticePanel.matches(":popover-open") && !calendarInbox.querySelector("[data-shared=update-date]")');
  await page.evaluate(`(async () => {
    const copy = state.data.subjects[0].upcoming.find(item => item.id === 'shared-first');
    const button = () => calendarInbox.querySelector('[data-shared=update-date]');
    const change = (revision, date) => {
      sharedFixture = {...sharedFixture, revision, date, dateChanges:[{id:'first', revision, date}]};
    };
    change(5, '2099-03-19');
    await refreshCalendars();
    change(6, '2099-03-12');
    await resolvePlannerDate(button().value, true);
    if (!button() || copy.date !== '2099-03-07') throw Error('Stale date accepted');
    const current = sharedFixture;
    for (const list of [[], [{...current, dateChanges:[]}], [{...current, role:'pending'}]]) {
      backend.calendars.list = async () => list;
      await resolvePlannerDate(button().value, true);
      if (button() || copy.date !== '2099-03-07') throw Error('Unavailable assessment changed planner');
      backend.calendars.list = async () => [sharedFixture];
      await refreshCalendars();
    }
    const before = structuredClone(state.data.subjects);
    Object.assign(before[0].upcoming.find(item => item.id === copy.id), {date:'2099-03-12', sharedDateRevision:6});
    button().click();
    window.expectedPlanner = before;
  })()`);
  await page.waitFor('planner updated', 'noticeStatus.textContent.includes("Planner date updated") || [...document.querySelectorAll(".s-toast")].some(toast => toast.textContent.includes("Planner date updated"))');
  await page.evaluate(`(() => {
    const saved = JSON.parse(localStorage.getItem('${STORAGE_KEY}'));
    if (JSON.stringify(saved.subjects) !== JSON.stringify(expectedPlanner) ||
        calendarInbox.querySelector('[data-shared=update-date]')) throw Error('Wrong planner mutation');
  })()`);
}

async function run({ chromium, debug, keep }) {
  const server = await startServer();
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const profile = await mkdtemp(join(tmpdir(), 'sapphire-notifications-test-'));
  let browser = null;
  let page = null;
  try {
    browser = await launchBrowser(chromium, profile, debug);
    page = await Page.open(browser.socket);

    // A stored gradebook means the app boots straight into the dashboard, no onboarding.
    await page.navigate(`${origin}/__blank`);
    await page.waitFor('seed page', 'document.readyState === "complete" && typeof localStorage !== "undefined"');
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(
        JSON.stringify(gradebook()),
      )})`,
    );

    await page.navigate(`${origin}/index.html`);
    await page.waitFor('app boot', 'document.readyState === "complete" && typeof initNotifications === "function"');
    await page.evaluate(`(() => {
      if (document.querySelector('#export-open, #import-input, #onboarding-import-open') ||
          typeof decodeExportString !== 'undefined') throw Error('Share codes still available');
      noticeBell.click();
    })()`);
    await page.waitFor('guest empty state', 'noticePanel.matches(":popover-open") && !document.getElementById("notice-empty").hidden');
    await page.evaluate(`(async () => {
      noticePanel.hidePopover();
      window.actions = [];
      window.requests = [{ username: 'river', name: 'Not public' }, { username: 'alex' }];
      window.offers = ['first', 'second'].map(id => ({
        id, sender: 'morgan', title: ${JSON.stringify(PAYLOAD)}, subject: 'Science', date: schoolDate(), weight: 20,
      }));
      backend.available = true;
      backend.friends.list = async () => ({ incoming: requests });
      for (const action of ['accept', 'decline']) {
        backend.friends[action] = async username => {
          actions.push(action + ':' + username);
          requests = requests.filter(friend => friend.username !== username);
        };
      }
      backend.invitations.list = async () => offers;
      backend.calendars.list = async () => [];
      backend.invitations.resolve = async id => {
        actions.push(id);
        offers = offers.filter(offer => offer.id !== id);
      };
      cloudState.user = { id: 'first-user' };
      cloudState.cloudReady = true;
      await loadFriends();
      if (!noticeBell.classList.contains('has-unread')) throw Error('Missing unread indicator');
      noticeBell.click();
    })()`);
    await page.waitFor('requests and invitations', 'noticePanel.querySelectorAll(".notice-row").length === 4 && !noticeBell.classList.contains("has-unread")');
    await page.evaluate(`(() => {
      if (noticePanel.textContent.includes('Not public')) throw Error('Pending name exposed');
      if (!assessmentInbox.textContent.includes(${JSON.stringify(PAYLOAD)})) throw Error('Missing literal title');
      noticePanel.hidePopover();
      renderNotices();
      if (noticeBell.classList.contains('has-unread')) throw Error('Read items marked unread again');
      noticeBell.click();
    })()`);
    await page.waitFor('unresolved requests remain', 'noticePanel.matches(":popover-open") && !friendsBusy');
    for (const action of ['accept', 'decline']) {
      await page.evaluate(`noticePanel.querySelector('[data-response="${action}"]').click()`);
      await page.waitFor(action, '!friendsBusy');
    }
    await page.evaluate(`(() => {
      const select = assessmentInbox.querySelector('select');
      const add = assessmentInbox.querySelector('[data-add]');
      if (!add.disabled) throw Error('Missing subject mapping guard');
      select.nextElementSibling.click();
      document.querySelector('#choice-list [role=option]:last-child').click();
      if (add.disabled || actions.length !== 2) throw Error('Choosing a subject resolved the invitation');
      add.click();
    })()`);
    await page.waitFor('mapped reminder', 'document.querySelector("#reminder-inbox button") && assessmentInbox.children.length === 1');
    await page.evaluate(`(() => {
      const select = assessmentInbox.querySelector('select');
      select.value = 'benign-subject';
      select.dispatchEvent(new Event('change'));
      if (!assessmentInbox.querySelector('[data-add]').disabled) throw Error('Duplicate not guarded');
      assessmentInbox.querySelector('.ghost-button').click();
    })()`);
    await page.waitFor('dismissed invitation', 'assessmentInbox.hidden');
    await page.evaluate(`(() => {
      if (actions.join() !== 'accept:river,decline:alex,first,second') throw Error('Wrong actions: ' + actions);
      if (state.data.subjects[1].upcoming.length !== 1) throw Error('Incorrect mapping');
      if (!document.getElementById('reminder-inbox').textContent.includes(${JSON.stringify(PAYLOAD)})) throw Error('Missing reminder');
    })()`);

    await page.evaluate(`(async () => {
      window.sharedFixture = {id:'class', name:${JSON.stringify(PAYLOAD)}, role:'pending', host:'alex', access:'reader'};
      window.sharedItems = ['first','second'].map(id => ({
        id, title: 'Task ' + id, date: schoolDate(), subject:'English', weight:0
      }));
      backend.calendars.list = async () => [sharedFixture];
      backend.calendars.change = async (id, body) => {
        if (body.action !== 'join' || id !== 'class') throw Error('Wrong response');
        sharedFixture = {...sharedFixture, role:'reader', revision:1, title:'Task first', date:schoolDate()};
      };
      backend.calendars.detail = async () => ({...sharedFixture, items:sharedItems, members:[]});
      await refreshCalendars();
      if (!calendarInbox.textContent.includes(${JSON.stringify(PAYLOAD)})) throw Error('Missing calendar invite');
      calendarInbox.querySelector('[data-shared="join"]').click();
    })()`);
    await page.waitFor('joined calendar', 'sharedDialog.open && sharedContent.querySelectorAll("[data-entry]").length === 2');
    await page.evaluate(`(() => {
      if (sharedContent.querySelector('[data-shared="edit"],[data-shared="people"]') ||
          state.data.subjects[1].upcoming.length !== 1) throw Error('Reader gained edits or auto-imported');
      const select = sharedContent.querySelector('select');
      select.value = 'benign-subject';
      select.dispatchEvent(new Event('change', {bubbles:true}));
      sharedContent.querySelector('[data-shared="copy"]').click();
    })()`);
    await page.waitFor('personal calendar copy', 'sharedContent.textContent.includes("In your planner")');
    await page.evaluate(`(async () => {
      const upcoming = state.data.subjects[1].upcoming;
      if (upcoming.length !== 2 || upcoming[1].name !== 'Task first' || upcoming[1].weight !== 0 ||
          upcoming[1].notes !== '' || sharedContent.querySelectorAll('[data-shared="copy"]').length !== 1)
        throw Error('Shared copy was not selective');
      sharedDialog.close();
      noticeBell.click();
    })()`);
    await page.waitFor('read changes', 'noticePanel.matches(":popover-open") && !noticeBell.classList.contains("has-unread")');
    await page.evaluate(`(async () => {
      noticePanel.hidePopover();
      sharedFixture = {...sharedFixture, revision:2, title:'Changed'};
      sharedItems[0].title = 'Changed';
      await refreshCalendars();
      if (!noticeBell.classList.contains('has-unread') || state.data.subjects[1].upcoming[1].name !== 'Task first')
        throw Error('Update missed or copy changed');
      noticeBell.click();
    })()`);

    // If the payload did land as markup, its element has to finish loading before "did it run?"
    // means anything, so wait for every injected image to settle rather than on a clock.
    await page.evaluate(`new Promise((settle) => {
      const injected = Array.from(document.querySelectorAll('img[src="x"], [onerror], [onload]'));
      if (!injected.length) return settle(false);
      const images = injected.filter((node) => node.tagName === "IMG");
      if (!images.length) return settle(true);
      let pending = images.length;
      const done = () => { if (--pending === 0) settle(true); };
      for (const image of images) {
        if (image.complete) done();
        else {
          image.addEventListener("load", done, { once: true });
          image.addEventListener("error", done, { once: true });
        }
      }
    })`);

    const state = await page.evaluate(`(() => {
      const grid = document.getElementById("subjects-grid");
      return {
        ran: Boolean(window.__xss),
        injected: grid ? grid.querySelectorAll("img, script").length : -1,
        elsewhere: document.querySelectorAll('img[src="x"], [onerror], [onload]').length,
        names: Array.from(document.querySelectorAll("#subjects-grid .v2-subject-name")).map((node) => node.textContent.trim()),
        stored: localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "",
      };
    })()`);

    const storedSubjects = (JSON.parse(state.stored || '{}').subjects || []).map((subject) => subject.name);
    const problems = [];
    if (state.ran) problems.push('payload ran');
    if (state.injected !== 0) problems.push(`payload became ${state.injected} element(s) in the subject list`);
    if (state.elsewhere !== 0) problems.push(`payload became ${state.elsewhere} element(s) elsewhere in the page`);
    if (!state.names.includes(PAYLOAD)) problems.push('payload name did not render as literal text');
    if (!state.names.includes(BENIGN)) problems.push('benign subject missing');
    if (!storedSubjects.includes(PAYLOAD)) problems.push('payload was not the stored name');
    if (state.names.length !== 2 || storedSubjects.length !== 2) {
      problems.push(`expected 2 saved subjects, rendered ${state.names.length} and stored ${storedSubjects.length}`);
    }

    await checkPlannerDates(page);
    await page.evaluate(`(async () => {
      requests = [{ username: 'casey' }];
      offers = [{ id: 'late', sender: 'jordan', title: 'Private invite', subject: 'Science', date: schoolDate() }];
      await loadFriends();
      if (!noticePanel.textContent.includes('@casey') || !noticePanel.textContent.includes('Private invite')) {
        throw Error('Missing updates while open');
      }
      let finishFriends, finishInvites, finishCalendars;
      backend.calendars.list = () => new Promise(resolve => { finishCalendars = resolve; });
      backend.friends.list = () => new Promise(resolve => { finishFriends = resolve; });
      backend.invitations.list = () => new Promise(resolve => { finishInvites = resolve; });
      const pending = loadFriends();
      cloudState.user = null;
      cloudState.cloudReady = false;
      updateAuthUI();
      finishFriends({ incoming: requests });
      finishInvites(offers);
      finishCalendars([sharedFixture]);
      await pending;
      if (noticePanel.matches(':popover-open') || noticePanel.textContent.includes('@casey') ||
          noticePanel.textContent.includes('Private invite') || friends.incoming.length || invitations.length ||
          sharedList.length || calendarInbox.children.length || sharedDialog.open) {
        throw Error('Signed-out session retained a private notification');
      }
      backend.friends.list = async () => ({ incoming: requests });
      backend.invitations.list = async () => [];
      backend.calendars.list = async () => [];
      cloudState.user = { id: 'second-user' };
      cloudState.cloudReady = true;
      state.data.subjects[1].upcoming = [];
      await loadFriends();
      if (!noticeBell.classList.contains('has-unread')) throw Error('Read state crossed accounts');
    })()`);

    await page.evaluate(`(async () => {
      const calendar = {id:'editing', name:'Study group', role:'editor', members:[], items:[
        {id:'past', title:'Past assessment', date:'2000-01-05', subject:'Art', weight:null},
        {id:'one', title:'First task', date:'2099-01-01', subject:'Art', weight:0},
        {id:'two', title:'Second task', date:'2099-01-01', subject:'Science', weight:10},
        {id:'three', title:'Next term', date:'2099-04-20', subject:'Science', weight:null},
      ]};
      window.sharedWrites = [];
      backend.calendars.change = async (id, body) => sharedWrites.push({id, body});
      backend.calendars.detail = async () => calendar;
      backend.calendars.list = async () => [calendar];
      showSharedDetail(calendar);
      const click = selector => sharedContent.querySelector(selector).click();
      const entries = () => Array.from(sharedContent.querySelectorAll('[data-entry]'), row => row.dataset.entry).join();
      if (entries() !== 'one,two,three' || sharedContent.querySelectorAll('.shared-day').length !== 2 ||
          sharedContent.querySelector('[data-shared=people],[data-shared=delete]')) throw Error('Wrong editor agenda or access');
      click('[data-shared=day]');
      if (entries() !== 'one,two') throw Error('Day filter lost same-day tasks');
      click('[data-shared=month]:enabled');
      if (entries() !== 'three') throw Error('Calendar did not skip empty months');
      click('[data-shared=reset-dates]');
      click('[data-shared=period][value=past]');
      if (entries() !== 'past' || sharedContent.querySelector('[data-shared=copy]')) throw Error('Past tasks offered planner copies');
      click('[data-shared=period][value=upcoming]');
      const filter = document.getElementById('shared-filter');
      filter.selectedIndex = 1;
      filter.dispatchEvent(new Event('change', {bubbles:true}));
      if (entries() !== 'one') throw Error('Subject filter ignored');
      click('[data-entry] [data-shared=edit]');
      click('[data-shared=erase]');
      if (!sharedConfirm.open || sharedWrites.length) throw Error('Removal missing confirmation');
      sharedConfirm.querySelector('[value=cancel]').click();
      if (sharedConfirm.open || sharedWrites.length) throw Error('Cancel removed assessment');
      sharedDialog.querySelector('[data-shared=back]').click();
      if (entries() !== 'one') throw Error('Back discarded subject filter');
      click('[data-entry] [data-shared=edit]');
      const form = sharedContent.querySelector('form');
      form.elements.title.value = 'Rescheduled';
      form.requestSubmit();
    })()`);
    await page.waitFor('calendar edit saved', `sharedStatus.textContent.includes('Assessment saved') || [...document.querySelectorAll('.s-toast')].some(toast => toast.textContent.includes('Assessment saved'))`);
    await page.evaluate(`(async () => {
      if (sharedWrites.length !== 1 || sharedWrites[0].id !== 'editing' || sharedWrites[0].body.item !== 'one' ||
          sharedWrites[0].body.weight !== 0 || sharedWrites[0].body.title !== 'Rescheduled') throw Error('Wrong shared assessment edit');
      window.hostCalendar = {id:'class', name:'Science', role:'host', items:[], members:[]};
      backend.calendars.list = async () => [hostCalendar];
      backend.calendars.detail = async () => structuredClone(hostCalendar);
      backend.friends.list = async () => ({friends:[{username:'alex', friendship:'stable-edge'}]});
      backend.calendars.change = async (id, body) => {
        if (id !== 'class' || body.friendship !== 'stable-edge' || 'username' in body)
          throw Error('Calendar action did not use a stable friendship');
        if (body.action === 'invite') {
          hostCalendar.members = [{username:'renamed', friendship:body.friendship, role:body.role, joined:true}];
        } else if (body.action === 'permission') {
          hostCalendar.members = [];
          throw Object.assign(Error('No longer a member'), {code:404});
        }
      };
      showSharedDetail(await backend.calendars.detail());
      sharedContent.querySelector('[data-shared="people"]').click();
    })()`);
    await page.waitFor('host people', 'sharedContent.querySelector("[data-shared=invite-friend]")');
    await page.evaluate(`sharedContent.querySelector('[data-shared=invite-friend]').click()`);
    await page.waitFor('host friend picker', 'peoplePicker.querySelector("[name=recipient]")');
    await page.evaluate(`(() => {
      peoplePicker.querySelector('[value="stable-edge"]').click();
      peoplePicker.querySelector('footer .primary-button').click();
    })()`);
    await page.waitFor('renamed invitee', 'sharedContent.textContent.includes("@renamed") && sharedContent.querySelector("[data-permission]")');
    await page.evaluate(`(() => {
      const select = sharedContent.querySelector('[data-permission]');
      select.value = 'editor';
      select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await page.waitFor('stale membership refresh', `sharedDialog.open && (sharedStatus.textContent.includes('refreshed') ||
      [...document.querySelectorAll('.s-toast')].some(toast => toast.textContent.includes('refreshed list'))) &&
      sharedContent.querySelector('[data-shared=invite-friend]') && !sharedContent.querySelector('[data-permission]')`);

    await page.evaluate(`(() => {
      sharedDialog.close();
      window.sent = [];
      window.requested = [];
      backend.friends.request = async handle => { requested.push(handle); return {state:'pending'}; };
      backend.invitations.send = async payload => sent.push(payload);
      backend.friends.list = async () => ({
        friends: [{ username: 'alex' }, { username: 'li' }],
        outgoing: [{ username: 'waiting' }], blocked: [{ username: 'blocked' }]
      });
      openUpcomingModal();
      const form = elements.upcomingForm;
      form.querySelector('#upcoming-subject-select + .choice-button').click();
      document.querySelector('#choice-list [role=option]:last-child').click();
      form.elements.upcomingName.value = 'Revision';
      form.elements.upcomingNotes.value = 'Private';
      form.elements.upcomingDate.value = '2099-04-05';
      form.elements.upcomingWeight.value = '0';
      window.beforeAdd = JSON.stringify(state.data.subjects);
      window.calendarWrites = [];
      window.readOnly = [{role:'reader'}, {role:'pending', access:'editor'}];
      backend.calendars.list = async () => readOnly;
      backend.calendars.change = async (id, body) => {
        calendarWrites.push({id, body});
        if (id === 'class') throw Object.assign(Error('Revoked'), {code:404});
      };
      form.querySelector('#assessment-add').click();
    })()`);
    await page.waitFor('no writable calendars', 'peoplePicker.textContent.includes("editor access")');
    await page.evaluate(`(() => {
      if (peoplePicker.querySelector('input')) throw Error('Non-writable calendar offered');
      peoplePicker.close();
      backend.calendars.list = async () => [...readOnly, hostCalendar,
        {id:'study', name:'Study group', role:'editor', host:'alex'}];
      document.getElementById('assessment-add').click();
    })()`);
    await page.waitFor('writable calendars', 'peoplePicker.querySelectorAll("[name=calendar]").length === 2');
    await page.evaluate(`(() => {
      peoplePicker.querySelector('[value=study]').click();
      if (calendarWrites.length || peoplePicker.textContent.includes('Private')) throw Error('Unconfirmed or private data');
      const add = peoplePicker.querySelector('footer button');
      add.click();
      add.click();
    })()`);
    await page.waitFor('calendar addition', 'peoplePicker.textContent.includes("Added to Study group") || [...document.querySelectorAll(".s-toast")].some(toast => toast.textContent.includes("Added to shared calendar"))');
    await page.evaluate(`(() => {
      const [{id, body}] = calendarWrites;
      if (calendarWrites.length !== 1 || id !== 'study' || body.action !== 'save' ||
          Object.keys(body).sort().join() !== 'action,date,subject,title,weight' ||
          body.title !== 'Revision' || body.date !== '2099-04-05' || body.weight !== 0 ||
          body.subject !== ${JSON.stringify(BENIGN)} || JSON.stringify(state.data.subjects) !== beforeAdd)
        throw Error('Unexpected calendar write or planner mutation');
      peoplePicker.close();
      document.getElementById('assessment-share').click();
    })()`);
    await page.waitFor('direct share picker', 'peoplePicker.querySelector("[name=recipient]")');
    await page.evaluate(`(() => {
      peoplePicker.querySelector('.people-tools button').click();
      peoplePicker.querySelector('#people-handle').value = '@casey';
      peoplePicker.querySelector('form').requestSubmit();
    })()`);
    await page.waitFor('friend request without a share', 'requested.join() === "casey" && !friendsBusy');
    await page.evaluate(`(() => {
      peoplePicker.close();
      const form = elements.upcomingForm;
      if (sent.length || form.elements.upcomingNotes.value !== 'Private' || form.elements.upcomingName.value !== 'Revision')
        throw Error('Request shared or lost the draft');
      form.querySelector('#assessment-share').click();
    })()`);
    await page.waitFor('assessment recipients', 'peoplePicker.querySelectorAll("[name=recipient]").length === 2');
    await page.evaluate(`(() => {
      if (sent.length || peoplePicker.textContent.includes('waiting') || peoplePicker.textContent.includes('blocked'))
        throw Error('Unexpected send or non-friend recipient');
      peoplePicker.querySelector('[value="li"]').click();
      peoplePicker.querySelector('footer .primary-button').click();
    })()`);
    await page.waitFor('explicit share', 'sent.length === 1');
    await page.evaluate(`(() => {
      const payload = sent[0];
      if (Object.keys(payload).sort().join() !== 'date,recipients,subject,title,weight' ||
          payload.title !== 'Revision' || payload.subject !== ${JSON.stringify(BENIGN)} ||
          payload.date !== '2099-04-05' || payload.recipients.join() !== 'li')
        throw Error('Unexpected assessment payload');
      peoplePicker.close();
      window.savedPlanner = JSON.stringify(state.data.subjects);
      document.getElementById('assessment-add').click();
    })()`);
    await page.waitFor('saved calendar picker', 'peoplePicker.querySelector("[value=class]")');
    await page.evaluate(`(() => {
      peoplePicker.querySelector('[value=class]').click();
      peoplePicker.querySelector('footer button').click();
    })()`);
    await page.waitFor('revoked calendar', 'peoplePicker.textContent.includes("access changed") || [...document.querySelectorAll(".s-toast")].some(toast => toast.textContent.includes("access changed"))');
    await page.evaluate(`(() => {
      peoplePicker.querySelector('footer button').click();
      if (calendarWrites.length !== 2 || sent.length !== 1 || JSON.stringify(state.data.subjects) !== savedPlanner)
        throw Error('Revoked save retried or changed the planner');
    })()`);

    // Start a fresh local-only page for the badge UI and a simulated profile.
    await page.navigate(`${origin}/__blank`);
    await page.waitFor('badge seed page', 'document.title === "seed"');
    await page.evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify(gradebook()))})`);
    await page.navigate(`${origin}/index.html`);
    await page.waitFor('badge UI', 'document.readyState === "complete" && typeof bindAchievements === "function"');
    await checkAchievements(page);
    await checkWrapped(page);
    await checkBoardBadges(page);
    await checkButtonColours(page);
    await checkPhone(page, origin);

    if (problems.length) {
      process.stderr.write(`  rendered: ${JSON.stringify(state.names)}\n`);
      process.stderr.write(`  stored:   ${JSON.stringify(storedSubjects)}\n`);
      for (const line of page.console.slice(-10)) process.stderr.write(`  console ${line}\n`);
      return { code: 1, detail: problems.join('; ') };
    }
    return { code: 0, detail: `notifications, achievements, Wrapped and leaderboard passed, payload stayed text` };
  } catch (error) {
    for (const line of page?.console.slice(-10) ?? []) process.stderr.write(`  console ${line}\n`);
    return { code: 1, detail: `harness error: ${error.message}` };
  } finally {
    browser?.socket.close();
    if (browser?.child.kill('SIGKILL')) await new Promise(done => browser.child.once('exit', done));
    await new Promise((closed) => server.close(closed));
    if (keep) process.stderr.write(`  kept browser profile at ${profile}\n`);
    else await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

const args = process.argv.slice(2);
const debug = args.includes('--debug');
const keep = args.includes('--keep');
const chromium = await findChromium();
if (!chromium) {
  process.stderr.write('Could not find Chromium or Chrome. Set CHROME to a browser binary.\n');
  process.exit(2);
}

const { code, detail } = await run({ chromium, debug, keep }).catch((error) => ({
  code: 1,
  detail: `harness error: ${error.message}`,
}));
if (code === 0) {
  process.stdout.write(`Notification and XSS regression: PASS (${detail})\n`);
} else {
  process.stderr.write(`Notification and XSS regression: FAIL (${detail})\n`);
}
process.exit(code);
