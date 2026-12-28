import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

function fixture() {
  const disk = new Map();
  const localStorage = {
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, value),
    removeItem: key => disk.delete(key),
  };
  const clock = createContext({ localStorage, crypto, navigator: {}, Date: { now: () => 10000 } });
  runInContext(readFileSync(new URL('../js/study-clock.js', import.meta.url), 'utf8'), clock);
  return { open: clock.studyJournal, localStorage };
}

const empty = { studyVersion: '0', now: 10000, session: null, goal: 0,
  history: [{ subject: 'Old subject' }], circles: [{ name: 'Secret' }], live: [{ userId: 'Peer' }] };
const start = { action: 'start', subject: 'English', mode: 'stopwatch', duration: 0 };

test('reload keeps ordered private transitions, not live, circle, history or another owner’s data', () => {
  const { open } = fixture();
  const store = open('a');
  const active = store.append(empty, start, 0);
  store.append(active, { action: 'pause', startedAt: 10000 }, 12000);
  assert.equal(open('b').read(), null);
  const reloaded = open('a').read();
  assert.doesNotMatch(JSON.stringify(reloaded), /Secret|Peer|Old subject/);
  assert.equal(reloaded.session.elapsed, 12);
  const resumed = store.append(reloaded, { action: 'resume', startedAt: 10000 }, 18000);
  store.append(resumed, { action: 'finish', startedAt: 10000 }, 20000);
  const { pending, session } = store.read();
  assert.equal(session, null);
  assert.equal(pending.map(item => item.change.action).join(), 'start,pause,resume,finish');
  assert.equal(pending.map(item => item.at).join(), '10000,22000,28000,30000');
  for (const [i, item] of pending.entries()) {
    assert.equal(item.base, i === 0 ? '0' : pending[i - 1].id);
    assert.equal(store.acknowledge(item.id, { ...empty, studyVersion: item.id }, 0), i === 3);
    assert.equal(store.acknowledge(item.id, null), false);
  }
  assert.equal(store.read().pending.length, 0);
});

test('stale tabs, failed persistence and rejected writes cannot advance or replay a timer', () => {
  const { open, localStorage } = fixture();
  const store = open('a');
  const active = store.append(empty, start, 0);
  assert.equal(open('a').append(empty, start, 400), null);
  localStorage.setItem = () => { throw new Error('quota'); };
  assert.throws(() => store.append(active, { action: 'pause', startedAt: 10000 }, 500), /quota/);
  assert.equal(store.read().pending.length, 1);
  assert.equal(store.read().session.paused, false);
  assert.equal(store.acknowledge(active.studyVersion, null), true);
  assert.equal(store.read(), null);
});
