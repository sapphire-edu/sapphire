import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

function app(store = new Map(), id = 'alice') {
  const nodes = new Map();
  const timers = new Map();
  const document = {
    querySelectorAll: () => [],
    getElementById(key) {
      if (!nodes.has(key)) nodes.set(key, {
        open: false, addEventListener() {}, replaceChildren() {}, focus() {}, querySelector() { return {}; },
        close() { this.open = false; }, showModal() { this.open = true; },
      });
      return nodes.get(key);
    },
  };
  const state = { data: JSON.parse(store.get(id) || 'null') || {
    schoolYear: 2027, otherYears: {}, leaderboardPrivacy: { subjectIds: null },
    subjects: [{ id: 's', name: 'Science', assessments: [
      { id: 'a', name: 'Private test', score: 7, total: 9 }, { id: 'b', name: 'Essay', score: 6, total: 8 },
    ] }],
  }};
  const a = createContext({
    state, document, timers, store, signingOut: false, elements: {}, friends: { loaded: false },
    cloudState: { user: { id }, enabled: true, cloudReady: true },
    backend: { available: true, leaderboard: {}, calendars: {} },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    profileUsername: () => a.cloudState.user.id, usernameKey: name => name,
    normalizeLeaderboardPrivacy: value => value, setInlineMessage() {}, renderNotices() {},
    safeGetItem: key => store.get(key), safeSetItem: (key, value) => store.set(key, value),
    safeRemoveItem: key => store.delete(key), showConfirm: async () => true,
    saveData(data, options) {
      store.set(a.cloudState.user.id, JSON.stringify(data));
      if (!options?.skipLeaderboardSync) a.queueLeaderboardSync();
    },
    noticeStatus: {}, noticePanel: { matches: () => false, hidePopover() {} },
    escapeHtml: String, escapeAttr: String, iconHtml: String,
  });
  for (const name of ['leaderboard', 'shared-calendars']) {
    runInContext(readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8'), a, { filename: name });
  }
  a.normalizeSubjectNameForLeaderboard = String;
  a.mark = state.data.subjects[0].assessments[0];
  return a;
}

test('offline share saves intent immediately, retries after reload and uses the latest privacy', async () => {
  const a = app();
  a.backend.leaderboard.listAll = async () => { throw Error('offline'); };
  await a.shareAssessmentToLeaderboard('s', 'a');
  assert.equal(a.leaderboardSharePending(a.mark), true);
  assert.equal((await a.syncMyLeaderboardEntries()).failed, 1);
  assert.deepEqual([...a.timers.values()], [2000]);
  assert.doesNotMatch(a.store.get('sapphire-leaderboard-pending:alice'), /Private test/);
  const b = app(a.store);
  b.updateLeaderboardPrivacy({ hideRawMarks: true });
  const writes = [];
  b.backend.leaderboard.listAll = async () => [];
  b.backend.leaderboard.upsert = async (id, body) => writes.push([id, body]);
  assert.equal((await b.syncMyLeaderboardEntries()).created, 1);
  assert.equal(writes[0][1].total, 100);
  assert.equal(writes[0][1].score, 78);
  assert.equal(b.leaderboardSharePending(b.mark), false);
});

test('offline removal survives reload, ignores a stale copy and never removes a friend’s mark', async () => {
  const a = app();
  a.mark.leaderboardDocId = 'alice_a';
  await a.shareAssessmentToLeaderboard('s', 'a');
  assert.equal(a.mark.leaderboardDocId, null);
  const b = app(a.store);
  const removed = [];
  b.backend.leaderboard.listAll = async () => [{ id: 'alice_a', username: 'alice' }, { id: 'bob_b', username: 'bob' }];
  b.backend.leaderboard.remove = async id => removed.push(id);
  await b.syncMyLeaderboardEntries();
  assert.deepEqual(removed, ['alice_a']);
  assert.equal(b.mark.leaderboardDocId, null);
  assert.equal(b.leaderboardSharePending(b.mark), false);
});

test('a rejected publication rolls back without spinning or claiming success', async () => {
  const a = app();
  a.backend.leaderboard.listAll = async () => [];
  a.backend.leaderboard.upsert = async () => { throw { code: 403 }; };
  await a.shareAssessmentToLeaderboard('s', 'a');
  a.timers.clear();
  assert.equal((await a.syncMyLeaderboardEntries()).failed, 1);
  assert.equal(a.mark.leaderboardDocId, null);
  assert.equal(a.leaderboardSharePending(a.mark), false);
  assert.equal(a.timers.size, 0);
});

test('a missing marker with a pending removal is not recreated by auto-share', async () => {
  const a = app();
  a.state.data.leaderboardAutoShare = true;
  a.queueLeaderboardRemoval('alice_a');
  const writes = [];
  a.backend.leaderboard.listAll = async () => [];
  a.backend.leaderboard.upsert = async id => writes.push(id);
  await a.syncMyLeaderboardEntries();
  assert.deepEqual(writes, ['alice_b']);
});

test('another tab’s newer unshare fences stale batch writes even after acknowledgement', async () => {
  const a = app();
  await a.shareAssessmentToLeaderboard('s', 'a');
  const read = Promise.withResolvers();
  const writes = [];
  a.backend.leaderboard.listAll = () => read.promise;
  a.backend.leaderboard.upsert = async id => writes.push(id);
  const sync = a.syncMyLeaderboardEntries();
  const b = app(a.store);
  await b.shareAssessmentToLeaderboard('s', 'a');
  b.backend.leaderboard.listAll = async () => [];
  await b.syncMyLeaderboardEntries();
  read.resolve([]);
  assert.equal(await sync, null);
  assert.equal(await a.syncMyLeaderboardEntries(), null);
  assert.deepEqual(writes, []);
});

test('unshare during a slow batch stops remaining writes and removes the in-flight publication', async () => {
  const a = app();
  const write = Promise.withResolvers();
  const started = Promise.withResolvers();
  const writes = [];
  a.backend.leaderboard.listAll = async () => [];
  a.backend.leaderboard.upsert = id => { writes.push(id); started.resolve(); return write.promise; };
  await a.shareAllAssessmentsToLeaderboard();
  const sync = a.syncMyLeaderboardEntries();
  await started.promise;
  await a.unshareEverythingFromLeaderboard();
  write.resolve();
  assert.equal(await sync, null);
  assert.deepEqual(writes, ['alice_a']);
  const b = app(a.store);
  b.backend.leaderboard.listAll = async () => [{ id: 'alice_a', username: 'alice' }];
  b.backend.leaderboard.remove = async id => writes.push('removed:' + id);
  await b.syncMyLeaderboardEntries();
  assert.deepEqual(writes, ['alice_a', 'removed:alice_a']);
});

test('account switches invalidate in-flight reads and do not replay another student’s work', async () => {
  const a = app();
  const read = Promise.withResolvers();
  a.backend.leaderboard.listAll = () => read.promise;
  const writes = [];
  a.backend.leaderboard.upsert = async id => writes.push(id);
  await a.shareAssessmentToLeaderboard('s', 'a');
  const sync = a.syncMyLeaderboardEntries();
  a.cloudState.user = { id: 'bob' };
  read.resolve([]);
  assert.equal(await sync, null);
  const b = app(a.store, 'bob');
  b.backend.leaderboard = a.backend.leaderboard;
  await b.syncMyLeaderboardEntries();
  assert.deepEqual(writes, []);
  assert.equal(b.leaderboardSharePending(b.mark), false);
});

test('a calendar write leaves navigation live, deduplicates submissions and never replays a rejection', async () => {
  const a = app();
  const request = Promise.withResolvers();
  let count = 0;
  a.backend.calendars.change = () => { count++; return request.promise; };
  a.backend.calendars.list = async () => [];
  const pending = a.changeShared({ action: 'join' }, 'calendar');
  await a.changeShared({ action: 'join' }, 'calendar');
  assert.equal(a.noticeStatus.textContent, '');
  assert.deepEqual([...a.timers.values()], [1200]);
  assert.equal(count, 1);
  assert.ok(!a.document.getElementById('calendar-inbox').inert);
  request.reject({ code: 403 });
  await pending;
  assert.match(a.noticeStatus.textContent, /no longer available/);
  assert.equal(a.timers.size, 0);
});

test('a same-session calendar list opens immediately and slow refresh cannot replace a new screen', async () => {
  const a = app();
  a.backend.calendars.list = async () => [{ id: 'one', name: 'Science', role: 'host' }];
  await a.refreshCalendars();
  const request = Promise.withResolvers();
  a.backend.calendars.list = () => request.promise;
  const opening = a.openSharedCalendars();
  const content = a.document.getElementById('shared-content');
  assert.match(content.innerHTML, /Science/);
  a.sharedScreen('New calendar', 'Draft');
  request.resolve([]);
  await opening;
  assert.equal(content.innerHTML, 'Draft');
});
