import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

function app(instant = '2027-03-23T03:00:00Z') {
  const store = new Map();
  const context = createContext({
    state: {}, window: {}, document: { addEventListener() {} },
    localStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [instant])); }
    },
  });
  for (const name of ['constants', 'storage', 'school-year', 'year-setup', 'utils', 'ui', 'timetable', 'sync', 'achievements', 'achievement-gallery', 'wrapped', 'leaderboard', 'subjects', 'analytics', 'report', 'study-insights']) {
    runInContext(readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8'), context, { filename: name });
  }
  return context;
}

const now = Date.parse('2027-03-23T03:00:00Z');
const segment = (date, seconds, subject = 'Maths', assessmentId) =>
  ({ subject, assessmentId, startedAt: Date.parse(date), seconds });
const mark = (date, score) => ({ id: date, name: date, date, score, total: 100, weight: 30 });

test('study time and streaks unlock from persisted focus history at real thresholds', () => {
  const a = app();
  const data = a.normalizeData({ subjects: [{ name: 'Maths', assessments: [mark('2027-02-02', 100)] }] });
  const history = Array.from({ length: 30 }, (_, i) =>
    segment(`2027-01-${String(i + 1).padStart(2, '0')}T01:00:00Z`, 18000));
  const book = a.achievementBook(data, { history, circles: [], goal: 30, now });
  for (const id of ['study-first', 'study-hour']) {
    assert.equal(book.lifetime.get(id).date, '2027-01-01', id);
  }
  assert.equal(book.lifetime.get('study-ten').date, '2027-01-02');
  assert.equal(book.lifetime.get('study-fifty').date, '2027-01-10');
  assert.equal(book.lifetime.get('study-hundred').date, '2027-01-20');
  assert.equal(book.lifetime.get('study-streak-three').date, '2027-01-03');
  assert.equal(book.lifetime.get('study-streak-week').date, '2027-01-07');
  assert.equal(book.lifetime.get('study-streak-month').date, '2027-01-30');
  assert.equal(book.lifetime.get('first').date, '2027-02-02');
  assert.equal(a.achievementBook(data, { history, circles: [], goal: 30, now }).lifetime.get('study-hundred').date, '2027-01-20');
});

test('study subjects and linked assessment time unlock annual badges without touching marks', () => {
  const a = app();
  const data = a.normalizeData({ subjects: [{ name: 'Maths', assessments: [mark('2027-02-02', 100)] }] });
  const history = [
    segment('2027-02-01T01:00:00Z', 900, 'Maths', 'test-a'),
    segment('2027-02-02T01:00:00Z', 900, 'Maths', 'test-a'),
    segment('2027-02-03T01:00:00Z', 1800, 'English', 'test-b'),
    segment('2027-02-04T01:00:00Z', 1800, 'Music'),
    segment('2027-02-05T01:00:00Z', 1800, 'Physics'),
    segment('2027-02-06T01:00:00Z', 1800, 'Chemistry'),
    segment('2027-02-07T01:00:00Z', 7200, 'History', 'test-c'),
    segment('2027-02-08T01:00:00Z', 3600, 'History', 'test-d'),
    segment('2027-02-09T01:00:00Z', 3600, 'History', 'test-c'),
  ];
  const year = a.achievementBook(data, { history, circles: [], goal: 0, now }).years.get(2027);
  assert.equal(year.get('study-subjects-three').date, '2027-02-04');
  assert.equal(year.get('study-subjects-five').date, '2027-02-06');
  assert.equal(year.get('study-assessments').date, '2027-02-02');
  assert.equal(year.get('study-assessments-deep').date, '2027-02-09');
  assert.equal(year.get('flawless').date, '2027-02-02');
});

test('accepted Study Circles unlock with their persisted join date and empty Study data stays locked', () => {
  const a = app();
  const data = a.normalizeData({ subjects: [] });
  const empty = a.achievementBook(data, { history: [], circles: [], goal: 0, now });
  for (const badge of empty.lifetime.values()) if (badge.id.startsWith('study-')) assert.equal(badge.date, undefined, badge.id);
  const book = a.achievementBook(data, {
    history: [], now,
    circles: [
      { id: 'pending', status: 'pending', joinedAt: Date.parse('2027-01-01T00:00:00Z') },
      { id: 'joined', status: 'accepted', joinedAt: Date.parse('2027-02-05T05:00:00+11:00') },
    ],
  });
  assert.equal(book.lifetime.get('study-circle').date, '2027-02-05');
  assert.equal(a.achievementBook(data, { history: [], circles: [], goal: 0, now }).lifetime.get('study-circle').date, undefined);
});
