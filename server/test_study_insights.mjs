import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

function app(subjects = []) {
  const context = createContext({ state: { data: { subjects } }, document: { addEventListener() {} } });
  for (const name of ['constants', 'utils', 'school-year', 'ui', 'subjects', 'analytics', 'study-insights']) {
    runInContext(readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8'), context, { filename: name });
  }
  return context;
}

const segment = (date, seconds, subject = 'Maths', assessmentId) =>
  ({ subject, assessmentId, startedAt: Date.parse(date), seconds });

test('Study and Analytics both expose their own renderer', () => {
  const a = app();
  assert.equal(a.renderStudyInsights.length, 3);
  assert.equal(a.renderInsights.length, 0);
});

test('splits Sydney midnight across a Monday and counts only elapsed study', () => {
  const a = app();
  const now = Date.parse('2026-12-28T00:15:00+11:00');
  const summary = a.studySummary([
    segment('2026-12-27T23:50:00+11:00', 1200, '  mAtHs ', 'paper'),
    segment('2026-12-28T00:14:00+11:00', 120, 'Maths', 'paper'),
    segment('2026-12-28T00:16:00+11:00', 120),
    segment('2026-12-28T00:10:00+11:00', 0),
  ], [{ name: 'Maths', color: '#efffff' }], now);
  assert.equal(summary.days.get(summary.today - 1).seconds, 600);
  assert.equal(summary.monday, summary.today);
  assert.equal(summary.week.seconds, 660);
  assert.equal(summary.week.courses.get('maths'), 660);
  assert.equal(summary.linked.get('paper'), 1260);
  assert.equal(summary.streak, 2);
  assert.equal(summary.best, 2);
  assert.match(a.studyWeekHtml(summary, null), /background:#efffff/);
});

test('transitions into and out of daylight saving do not add or lose an hour', () => {
  const a = app();
  for (const date of ['2026-10-03T23:30:00+10:00', '2026-04-04T23:30:00+11:00']) {
    const summary = a.studySummary([segment(date, 14400)], [], Date.parse(date) + 15000000);
    assert.equal(summary.days.get(summary.today - 1).seconds, 1800);
    assert.equal(summary.days.get(summary.today).seconds, 12600);
  }
});

test('a streak continues through yesterday but expires after a missed day', () => {
  const a = app();
  const history = [3, 5, 2, 1].map(day => segment(`2026-05-0${day}T00:00:00Z`, 60));
  const current = a.studySummary(history, [], Date.parse('2026-05-06'));
  assert.equal(current.best, 3);
  assert.equal(current.streak, 1);
  assert.equal(a.studySummary(history, [], Date.parse('2026-05-07')).streak, 0);
  const heatmap = a.studyActivityHtml(current);
  assert.equal(heatmap.match(/<button/g).length, 365);
  assert.equal(heatmap.match(/tabindex="0"/g).length, 1);
  assert.equal(heatmap.match(/aria-pressed="true"/g).length, 1);
  assert.match(heatmap, /aria-label="[^"]+ 2026: /);
  assert.match(heatmap, /<h2>Past year<\/h2>/);
  assert.match(heatmap, /4 days studied/);
});

test('deadlines use this week’s subject time; actual marks use only explicitly linked time', () => {
  const subjects = [{
    name: 'Maths', assessments: [{ id: 'm', name: 'Test', date: '2026-05-07', score: 0, total: 30 }],
    upcoming: [
      { date: '2026-05-08', name: 'Next <test>' },
      { date: '2026-05-07', name: 'Test' },
      { date: '2026-05-06', name: 'Past' },
    ],
  }, { name: 'Maths Advanced', assessments: [], upcoming: [{ date: '2026-05-09', name: 'Exam' }] }];
  const a = app(subjects);
  const summary = a.studySummary([
    segment('2026-04-23', 1200, 'Maths', 'm'),
    segment('2026-05-06', 600),
    segment('2026-05-07', 900, 'Maths', 'm'),
  ], subjects, Date.parse('2026-05-07T01:00:00Z'));
  const html = a.studyAssessmentsHtml(summary);
  assert.match(html, /35m linked/);
  assert.match(html, /25m this week/);
  assert.match(html, />0m this week/);
  assert.match(html, /Next &lt;test&gt;/);
  assert.match(html, /data-insight-mark="m"/);
  assert.match(html, /data-insight-upcoming="/);
  assert.match(html, />0%</);
  assert.doesNotMatch(html, /Past|<test>/);
  assert.equal(html.match(/>Test</g).length, 1);
});

test('empty histories and removed subjects retain useful labels without adding markup', () => {
  const a = app();
  const now = Date.parse('2026-03-03T01:00:00Z');
  const empty = a.studySummary([], [], now);
  assert.equal(empty.streak, 0);
  assert.match(a.studyWeekHtml(empty, null), /Start a session/);
  assert.match(a.studyAssessmentsHtml(empty), /Log a mark/);
  const summary = a.studySummary([segment('2026-03-03', 45, '<removed>')], [], now);
  const day = a.studyWeekHtml(summary, summary.today);
  assert.match(day, /&lt;removed&gt;/);
  assert.match(day, /45s/);
});

test('week reset exposes its action and section headings start at h2', () => {
  const a = app();
  const now = Date.parse('2026-05-06T01:00:00Z');
  const summary = a.studySummary([segment('2026-05-06', 900)], [], now);
  const html = a.studyWeekHtml(summary, summary.today);
  assert.match(html, /aria-label="Show all of this week"/);
  assert.match(html, /<h2>This week<\/h2>/);
  assert.match(html, /<h2>By subject<\/h2>/);
});
