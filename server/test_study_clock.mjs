import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const clock = createContext({});
runInContext(readFileSync(new URL('../js/study-clock.js', import.meta.url), 'utf8'), clock);
const { studyElapsed, studyTime, changeLocalStudy } = clock;
const start = { action: 'start', mode: 'countdown', subject: 'Maths', assessmentId: 'paper', duration: 600 };

test('server snapshot uses fractional seconds, never extrapolates pauses or past the end', () => {
  const snapshot = { elapsed: 42.8, duration: 60 };
  assert.equal(studyTime(studyElapsed(snapshot, 1000, 1300)), '00:43');
  assert.equal(studyElapsed(snapshot, 1000, 100000), 60);
  assert.equal(studyElapsed({ ...snapshot, paused: true }, 1000, 100000), 42.8);
  assert.equal(studyElapsed(snapshot, 1000, 0), 42.8);
  assert.equal(studyTime(3661.25), '1:01:01');
});

test('local reload, paused gap, goal change and background expiry preserve actual segments', () => {
  const running = changeLocalStudy({ history: [] }, start, 5000);
  const paused = changeLocalStudy(running, { action: 'pause', startedAt: 5000 }, 20500);
  const reloaded = JSON.parse(JSON.stringify(paused));
  const changed = changeLocalStudy(reloaded, { action: 'goal', goal: 30 }, 50000);
  const resumed = changeLocalStudy(changed, { action: 'resume', startedAt: 5000 }, 60000);
  const done = changeLocalStudy(resumed, { action: 'finish', startedAt: 5000 }, 900000);
  assert.equal(done.goal, 30);
  assert.equal(done.session, null);
  assert.deepEqual(JSON.parse(JSON.stringify(done.history)), [
    { subject: 'Maths', assessmentId: 'paper', startedAt: 5000, seconds: 15.5 },
    { subject: 'Maths', assessmentId: 'paper', startedAt: 60000, seconds: 584.5 },
  ]);
});

test('a stale tab cannot finish a replacement stopwatch, duplicate time or exceed eight hours', () => {
  const first = changeLocalStudy({ history: [] }, { ...start, mode: 'stopwatch', duration: 0 }, 1000);
  assert.equal(changeLocalStudy(first, start, 2000), first);
  assert.equal(changeLocalStudy(first, { action: 'finish', startedAt: 0 }, 2000), first);
  const finish = { action: 'finish', startedAt: 1000 };
  const done = changeLocalStudy(first, finish, 1e9);
  assert.equal(done.history[0].seconds, 28800);
  assert.equal(changeLocalStudy(done, finish, 1e9), done);
});
