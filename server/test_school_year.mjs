import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

function app(instant) {
  const store = new Map();
  const context = createContext({
    state: {}, window: {}, document: { addEventListener() {} },
    localStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [instant])); }
    },
  });
  for (const name of ['constants', 'storage', 'school-year', 'year-setup', 'utils', 'ui', 'timetable', 'sync', 'achievements', 'achievement-gallery', 'wrapped', 'leaderboard', 'subjects', 'analytics', 'report']) {
    runInContext(readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8'), context, { filename: name });
  }
  return context;
}

const mark = (date, score, weight = 30) => ({ id: date, name: date, date, score, total: 100, weight });

test('class averages survive private gradebook sync without affecting marks or shared results', () => {
  const a = app('2026-12-25T01:00:00Z');
  const result = { ...mark('2026-02-01', 19), total: 25 };
  a.state.data = a.normalizeData({ subjects: [{ name: 'Maths', assessments: [result] }] });
  const subject = a.state.data.subjects[0];
  const saved = subject.assessments[0];
  assert.equal(a.classComparison(saved), '');
  const shared = a.leaderboardPayload(subject, saved);
  const summary = a.leaderboardSummaryPayload(subject);
  for (const [unit, value, expected] of [
    ['marks', 15.5, '14 pts above'], ['percent', 76, 'At average'],
    ['percent', 82.5, '6.5 pts below'], ['marks', 0, '76 pts above'],
  ]) {
    saved.classAverage = { unit, value };
    const copy = a.normalizeData(JSON.parse(JSON.stringify(a.buildCloudPayload())));
    const restored = copy.subjects[0].assessments[0];
    assert.equal(restored.classAverage.value, value);
    assert.ok(a.classComparison(restored).includes(expected));
    assert.equal(a.weightedAverage([restored]), 76);
    assert.deepEqual(a.leaderboardPayload(subject, restored), shared);
    assert.deepEqual(a.leaderboardSummaryPayload(subject), summary);
  }
  assert.equal(a.normalizeClassAverage({ unit: 'marks', value: 26 }, 25), null);
  assert.equal(a.normalizeClassAverage({ unit: 'percent', value: 101 }, 25), null);
  assert.equal(a.normalizeClassAverage({ unit: 'percent', value: -1 }, 25), null);
});

test('a logged result suppresses only the matching assessment reminder without deleting it', () => {
  const a = app('2026-12-26T01:00:00Z');
  const reminder = { date: '2026-12-09', name: 'Topic Test 7', type: 'assessment' };
  const homework = { ...reminder, type: 'homework' };
  const later = { ...reminder, date: '2026-12-10' };
  const result = { ...mark(reminder.date, 72), name: ' topic  test 7 ' };
  const subject = { assessments: [result], upcoming: [reminder, homework, later] };
  assert.deepEqual(a.pendingSubjectItems(subject), [homework, later]);
  assert.equal(subject.upcoming.length, 3);
  subject.assessments = [];
  assert.deepEqual(a.pendingSubjectItems(subject), [reminder, homework, later]);
});
const legacy = {
  subjects: [
    { name: 'English', id: 'english', target: 90, assessments: [
      mark('2025-09-01', 43), mark('2026-02-28', 70), mark('2026-11-01', 90, 70), mark('2027-03-01', 75),
    ], upcoming: [{ date: '2027-05-01', id: 'later', name: 'Speech', weight: 70 }] },
    { name: 'Music', id: 'music', assessments: [mark('2026-12-12', 100, 0)] },
  ],
};

test('setup drafts are isolated, protect existing entries and restore saved selections', () => {
  const a = app('2026-12-25T01:00:00Z');
  const data = a.normalizeData(legacy);
  data.subjects.push({ id: 'geo', name: 'Geography', assessments: [], upcoming: [{ date: '2027-03-15' }] });
  const snapshot = JSON.stringify(data);
  const choices = a.setupChoices(data);
  const find = (name) => choices.find((item) => item.course.name === name);
  assert.equal(find('English').locked, true);
  assert.equal(find('Geography').locked, true);
  assert.equal(find('Music').locked, false);
  assert.equal(choices.filter((item) => item.course.name === 'Music').length, 1);
  find('Music').selected = false;
  find('Drama').selected = true;
  assert.equal(JSON.stringify(data), snapshot);
  data.otherYears[2027] = choices.filter((item) => item.selected).map((item) => item.course);
  data.reviewedYear = 2027;
  const reopened = a.setupChoices(a.normalizeData(data));
  assert.equal(reopened.find((item) => item.course.name === 'Music').selected, false);
  assert.equal(reopened.find((item) => item.course.name === 'Drama').selected, true);
});

test('year menu offers only saved prior years and does not change active sharing or cloud saves', () => {
  const a = app('2027-03-05T01:00:00Z');
  a.state.data = a.normalizeData(legacy);
  a.state.data.otherYears[2028] = [{ name: 'Future' }];
  a.state.data.otherYears[2024] = [];
  assert.equal(a.pastSchoolYears(a.state.data).join(), '2026,2025');
  a.state.viewYear = 2026;
  assert.equal(a.buildCloudPayload().subjects.flatMap(s => s.assessments).length, 1);
  assert.equal(a.buildDesiredLeaderboardEntries().length, 0);
  assert.equal(a.buildCloudPayload().schoolYear, 2027);
});

test('Sydney holiday and return boundaries do not assume a division', () => {
  const a = app('2026-12-17T13:00:00Z');
  assert.equal(a.schoolDate(), '2026-12-18');
  assert.equal(a.summerBreak('2026-12-17'), false);
  assert.equal(a.summerBreak(a.schoolDate()), true);
  assert.equal(a.summerBreak('2027-02-03'), true);
  a.today = '2027-02-03';
  const title = {};
  const list = { classList: { add() {} } };
  a.renderSummerBreak([{ title, list }]);
  assert.equal(title.textContent, 'When does your school return?');
  assert.match(list.innerHTML, /Choose division to resume/);
  a.safeSetItem('sapphire-nsw-division', 'Eastern');
  assert.equal(a.summerBreak('2027-02-02'), true);
  assert.equal(a.summerBreak('2027-02-03'), false);
  a.safeSetItem('sapphire-nsw-division', 'Western');
  assert.equal(a.summerBreak('2027-02-09'), true);
  assert.equal(a.summerBreak('2027-02-10'), false);
  a.today = '2027-02-10';
  a.state.data = { schoolYear: 2027 };
  const timetable = { lessons: [{ dateKey: '2026-12-09', subject: 'Music', dayIndex: 2 }] };
  assert.equal(a.templatesOnly(timetable), true);
  timetable.lessons.push({ dateKey: '2027-02-10', subject: 'Art', dayIndex: 2 });
  assert.equal(a.templatesOnly(timetable), false);
  assert.equal(a.buildTimetableTemplates(timetable).weeks.A[2][0].subject, 'Art');
});

test('guest rollover keeps older and future marks, separates weights and uses the same cutoff', () => {
  const dec = app('2026-12-31T12:59:59Z');
  const data = dec.normalizeData(legacy);
  assert.equal(data.schoolYear, 2026);
  assert.equal(dec.weightedAverage(data.subjects[0].assessments), 84);
  const jan = app('2026-12-31T13:00:00Z');
  const next = jan.normalizeData(data);
  assert.equal(next.schoolYear, 2027);
  assert.equal(next.subjects[0].upcoming.length, 1);
  assert.equal(next.subjects[0].target, null);
  assert.equal(next.otherYears[2026][0].target, 90);
  assert.equal(next.otherYears[2025][0].assessments.length, 1);
  assert.equal(jan.compareYears(next, '2027-02-28').period, null);
  assert.equal(jan.compareYears(next, '2027-03-01').period, 5);
  assert.equal(jan.compareYears(next, '2027-03-01').overall, -9);
  jan.saveData(next, { skipSync: true, skipLeaderboardSync: true });
  assert.deepEqual(structuredClone(jan.loadData()), structuredClone(next));
});

test('automatic rollover persists the new school year and queues cloud sync', () => {
  const a = app('2026-12-31T12:00:00Z');
  let instant = '2026-12-31T12:00:00Z';
  const NativeDate = a.Date;
  a.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [instant])); }
  };
  a.state.data = a.normalizeData(legacy);
  a.now = a.schoolClock();
  a.today = a.schoolDate(a.now);
  a.todayValue = a.dateStringValue(a.today);
  let refresh;
  let cloudSyncs = 0;
  let leaderboardSyncs = 0;
  a.document.hidden = false;
  a.document.getElementById = () => ({ addEventListener() {} });
  a.document.querySelector = () => null;
  a.document.addEventListener = () => {};
  a.window.setInterval = callback => { refresh = callback; };
  a.getTodayPanelTargets = () => [];
  a.render = () => {};
  a.queueCloudSync = () => { cloudSyncs++; };
  a.queueLeaderboardSync = () => { leaderboardSyncs++; };
  a.bindSchoolYear();

  instant = '2026-12-31T13:00:00Z';
  refresh();

  assert.equal(a.state.data.schoolYear, 2027);
  assert.equal(JSON.parse(a.localStorage.getItem('nsw-grade-tracker-v1')).schoolYear, 2027);
  assert.equal(cloudSyncs, 1);
  assert.equal(leaderboardSyncs, 1);
});

test('reviewed roster survives stale cloud merge, reload, Wrapped and selective sharing', () => {
  const a = app('2027-03-01T01:00:00Z');
  const old = a.normalizeData(legacy);
  const current = a.normalizeData(old);
  current.reviewedYear = 2027;
  current.subjects.pop();
  current.subjects.push({ name: 'Art', id: 'art', assessments: [], upcoming: [] });
  current.lastUpdatedAt = 5;
  current.leaderboardAutoShare = true;
  const merged = a.mergeLocalAndRemote(old, current);
  a.state.data = a.mergeLocalAndRemote(merged, old);
  assert.equal(a.state.data.subjects.map(s => s.name).join(), 'English,Art');
  assert.equal(a.getAllAssessments().length, 1);
  assert.equal(a.wrappedYears().find(y => y.year === 2026).count, 3);
  const copy = a.normalizeData(JSON.parse(JSON.stringify(a.buildCloudPayload())));
  assert.equal(copy.otherYears[2026][1].assessments[0].score, 100);
  assert.equal(a.buildCloudPayload().subjects.flatMap(s => s.assessments).length, 1);
  assert.equal(a.buildDesiredLeaderboardEntries().length, 1);
  assert.equal(a.buildDesiredLeaderboardEntries()[0].payload.score, 75);
  const report = a.buildReportData('year');
  assert.equal(report.overallLastYear.average, 84);
  assert.equal(report.subjects[0].lastYear.average, 84);
  a.state.data.leaderboardPrivacy.subjectIds = [];
  assert.equal(a.buildDesiredLeaderboardEntries().length, 0);
});

test('a signed-in pull merges an older book without restoring a dropped elective or duplicating marks', async () => {
  const a = app('2027-02-01T01:00:00Z');
  const dec = app('2026-12-20T01:00:00Z');
  const plan = dec.normalizeData(legacy);
  plan.reviewedYear = 2027;
  plan.lastUpdatedAt = 42;
  plan.otherYears[2027].push({ id: 'art', name: 'Art', assessments: [], upcoming: [] });
  a.safeSetItem('nsw-grade-tracker-v1', JSON.stringify(plan));
  let remote = JSON.stringify(legacy);
  a.backend = { data: { get: async () => ({ payload: remote }) } };
  for (const name of ['render', 'updateGreeting', 'updateSyncStatus', 'maybeCompleteOnboardingFromCloud', 'renderLeaderboardControls']) {
    a[name] = () => {};
  }
  runInContext(`cloudState.user = { id: 'student' }`, a);
  for (let i = 0; i < 3; i++) {
    assert.equal(await a.pullOrSeedCloudData('student'), true);
    remote = JSON.stringify(a.buildCloudPayload());
    assert.equal(a.state.data.subjects.map(s => s.name).join(), 'English,Art');
    assert.equal(a.getUpcomingAssessments().length, 1);
    assert.equal(a.getAllAssessments().length, 1);
    assert.equal(a.getAllAssessments(a.state.data.otherYears[2026]).length, 3);
  }
});

test('a fresh year with no comparable marks does not invent a delta', () => {
  const a = app('2027-02-03T00:00:00Z');
  const data = a.normalizeData({ subjects: [{ name: 'Maths', assessments: [mark('2026-02-01', 82)] }] });
  assert.equal(data.subjects.length, 1);
  assert.equal(data.subjects[0].assessments.length, 0);
  assert.equal(a.compareYears(data, '2027-02-03').period, null);
  assert.equal(a.compareYears(data, '2027-02-03').overall, null);
});

test('reports open the latest marked school year until the first new mark', () => {
  const a = app('2027-01-02T01:00:00Z');
  a.state.data = a.normalizeData({
    subjects: [{ id: 's1', name: 'Science', target: 80, assessments: [
      mark('2025-04-01', 68), mark('2026-04-01', 78), mark('2028-04-01', 91),
    ] }],
  });
  a.state.data.subjects = [];
  const report = a.buildReportData('year');
  assert.equal(report.year, 2026);
  assert.equal(report.overall[0].average, 78);
  assert.equal(report.overallLastYear.average, 68);
  assert.equal(report.subjects[0].live.target, 80);
  assert.equal(a.buildReportData('term').year, 2026);
  a.state.data.subjects.push({ id: 's2', name: 'Art', assessments: [mark('2027-01-01', 83)] });
  assert.equal(a.buildReportData('year').year, 2027);
});

function leaderboardApp() {
  const a = app('2027-03-05T01:00:00Z');
  a.state.data = a.normalizeData(legacy);
  a.profileUsername = () => 'student';
  a.usernameKey = (name) => name;
  a.fetchLeaderboard = a.render = a.queueCloudSync = () => {};
  a.elements = {};
  const docs = new Map();
  a.backend = { available: true, leaderboard: {
    listAll: async () => [...docs.values()],
    remove: async (id) => docs.delete(id),
    update: async (id, payload) => docs.set(id, { ...docs.get(id), ...payload }),
  } };
  runInContext(`Object.assign(cloudState, { enabled: true, cloudReady: true, user: { id: 'account' } })`, a);
  return { a, docs };
}

test('normal sync retires only the owner’s archived marks and preserves the private record', async () => {
  const { a, docs } = leaderboardApp();
  const [first, second] = a.state.data.otherYears[2026][0].assessments;
  first.leaderboardDocId = 'old-doc';
  const derived = a.leaderboardDocIdFor(second);
  for (const id of ['old-doc', derived, 'unknown']) docs.set(id, { id, username: 'student', subjectName: 'English' });
  const friend = a.leaderboardDocIdFor(a.state.data.otherYears[2026][1].assessments[0]);
  docs.set(friend, { id: friend, username: 'friend' });
  const result = await a.syncMyLeaderboardEntries();
  assert.equal(result.removed, 2);
  assert.deepEqual([...docs.keys()], ['unknown', friend]);
  assert.equal(first.leaderboardDocId, null);
  assert.equal(first.score, 70);
  assert.equal((await a.syncMyLeaderboardEntries()).removed, 0);
});

test('averages-only sync retires dropped subjects but refreshes a reused summary with current marks', async () => {
  const { a, docs } = leaderboardApp();
  a.state.data.leaderboardPrivacy.averagesOnly = true;
  a.state.data.subjects = a.state.data.subjects.filter((course) => course.id === 'english');
  a.state.data.subjects[0].assessments[0].leaderboardDocId = 'shared';
  const [english, music] = a.state.data.otherYears[2026];
  const kept = a.leaderboardSummaryDocIdFor(english);
  const dropped = a.leaderboardSummaryDocIdFor(music);
  for (const id of [kept, dropped]) docs.set(id, { id, username: 'student', score: 90 });
  const result = await a.syncMyLeaderboardEntries();
  assert.equal(result.removed, 1);
  assert.equal(result.updated, 1);
  assert.equal(docs.has(dropped), false);
  assert.equal(docs.get(kept).score, 75);
});

test('the newest sharing choice wins independently of device and reviewed roster', () => {
  const a = app('2027-03-05T01:00:00Z');
  for (const latestIsRemote of [true, false]) {
    for (const reviewed of ['older', 'newer', 'both', 'neither']) {
      for (const marker of [null, 'shared']) {
        const older = a.normalizeData(legacy);
        const newer = a.normalizeData(legacy);
        older.lastUpdatedAt = 1;
        newer.lastUpdatedAt = 2;
        older.reviewedYear = ['older', 'both'].includes(reviewed) ? 2027 : null;
        newer.reviewedYear = ['newer', 'both'].includes(reviewed) ? 2027 : null;
        older.subjects[0].assessments[0].leaderboardDocId = marker ? null : 'stale';
        newer.subjects[0].assessments[0].leaderboardDocId = marker;
        newer.leaderboardPrivacy.averagesOnly = true;
        a.state.data = latestIsRemote ? a.mergeLocalAndRemote(older, newer) : a.mergeLocalAndRemote(newer, older);
        assert.equal(a.getAllAssessments().length, 1);
        assert.equal(a.getAllAssessments()[0].leaderboardDocId, marker);
        assert.equal(a.buildDesiredLeaderboardEntries().length, marker ? 1 : 0);
        assert.equal(older.subjects[0].assessments[0].leaderboardDocId, marker ? null : 'stale');
      }
    }
  }
});

test('cloud merge preserves local and remote sharing markers', () => {
  const a = app('2027-03-05T01:00:00Z');
  const local = a.normalizeData(legacy);
  const remote = a.normalizeData(legacy);
  local.subjects[0].assessments[0].leaderboardDocId = 'local';
  remote.subjects[0].assessments.push({ ...mark('2027-03-03', 77), leaderboardDocId: 'foreign' });
  a.state.data = a.mergeGradebooks(local, remote, false);
  assert.equal(a.getAllAssessments()[0].leaderboardDocId, 'local');
  assert.equal(a.getAllAssessments()[1].leaderboardDocId, 'foreign');
});

test('renaming and editing a mark while unsharing does not restore the old shared copy', () => {
  const a = app('2027-03-05T01:00:00Z');
  const older = a.normalizeData(legacy);
  older.reviewedYear = 2027;
  older.subjects[0].assessments[0].leaderboardDocId = 'old';
  const newer = a.normalizeData(legacy);
  newer.lastUpdatedAt = 2;
  newer.subjects[0].name = 'Advanced English';
  newer.subjects[0].assessments[0].score = 82;
  a.state.data = a.mergeLocalAndRemote(older, newer);
  assert.equal(a.getAllAssessments().length, 1);
  assert.equal(a.getAllAssessments()[0].score, 82);
  assert.equal(a.buildDesiredLeaderboardEntries().length, 0);
});

test('year results count genuine zeros and repeated marks, not blanks or matched reminders', () => {
  const a = app('2027-01-02T01:00:00Z');
  const result = { name: 'Topic Test 7', date: '2026-12-09', score: 32, total: 44, weight: 5 };
  const data = a.normalizeData({ schoolYear: 2026, subjects: [{
    id: 'math', name: 'Mathematics',
    assessments: [result, { ...result, score: 0 }, { ...result, name: 'Blank', score: null, date: '2026-03-01' }],
    upcoming: [{ date: result.date, name: 'topic  test 7' }, { date: '2026-11-02', name: 'Project' }],
  }] });
  const courses = data.otherYears[2026];
  a.state.data = data;
  assert.equal(a.yearMetrics(a.periodCourses(courses, 'term2')).count, 1);
  assert.equal(a.leaderboardSummaryPayload(courses[0]).weight, 10);
  const saved = JSON.stringify(courses);
  const stats = a.yearMetrics(courses);
  assert.equal(stats.count, 2);
  assert.equal(stats.average.toFixed(1), '36.4');
  assert.equal(a.compareYears(data, '2027-01-02').baseline, stats.average);
  const html = a.yearHistoryHtml(2026, courses);
  assert.equal(html.match(/Topic Test 7/gi).length, 2);
  assert.doesNotMatch(html, /Blank|topic  test 7/);
  assert.match(html, /0\/44/);
  assert.ok(html.indexOf('Project') >= 0 && html.indexOf('Project') < html.indexOf('Topic Test 7'));
  assert.equal(JSON.stringify(courses), saved);
  assert.match(a.comparisonTable(data, 'same', '2027-01-02'), /No marks through 2 Jan in either year/);
  assert.match(a.comparisonTable(data, 'all', '2027-01-02'), /36.4%/);
});

test('same-date, all-year and term comparisons use different real marks and never pair changed electives', () => {
  const a = app('2027-03-05T01:00:00Z');
  a.state.data = a.normalizeData(legacy);
  const data = a.state.data;
  const prior = data.otherYears[2026];
  const english = data.subjects[0];
  const { overall, period } = a.compareYears(data, '2027-03-05', english);
  assert.equal(period, 5);
  assert.equal(overall, -9);
  const stats = a.yearMetrics(prior);
  assert.equal(stats.median, 90);
  assert.equal(stats.count, 3);
  assert.equal(stats.best, 100);
  assert.equal(stats.high.toFixed(1), '66.7');
  prior[0].assessments[0].term = 3;
  assert.equal(a.yearMetrics(a.periodCourses(prior, 'term3', '2027-03-05')).average, 70);
  assert.equal(a.yearMetrics(a.periodCourses(prior, 'same', '2027-03-05')).average, 70);
  assert.equal(a.yearMetrics(a.periodCourses(prior, 'all', '2027-03-05')).average, 84);
  const music = data.subjects.find((course) => course.id === 'music');
  music.name = 'Drama';
  music.assessments.push(mark('2027-03-02', 80));
  assert.equal(a.compareYears(data, '2027-03-05', music).baseline, null);
  assert.match(a.comparisonTable(data, 'same', '2027-03-05'), /New/);
  assert.match(a.yearDelta(period), /lu-trending-up/);
  assert.match(a.yearDelta(overall), /lu-trending-down/);
  assert.match(a.yearDelta(0), /data-dir="flat"/);
  assert.equal(a.yearDelta(null), '');
});


test('achievement history counts real marks, keeps lifetime milestones and resets annual streaks', () => {
  const a = app('2027-03-23T03:00:00Z');
  const data = a.normalizeData({ subjects: [{ name: 'Music', id: 'music', assessments: [
    mark('2025-12-12', 60), mark('2026-12-12', 100), mark('2026-09-01', 100),
    mark('2027-02-02', 100), { ...mark('2027-02-01', 10), total: 0 }, mark('2028-02-02', 100),
  ] }] });
  const snapshot = JSON.stringify(data);
  const book = a.achievementBook(data);
  assert.equal(JSON.stringify(data), snapshot);
  assert.equal(book.lifetime.get('first').date, '2025-12-12');
  assert.equal(book.lifetime.get('veteran').date, '2026-09-01');
  assert.equal(book.lifetime.get('ten').best, 4);
  assert.equal(book.years.has(2028), false);
  const prior = book.years.get(2026), now = book.years.get(2027);
  assert.equal(prior.get('growth').date, '2026-12-31');
  assert.equal(prior.get('ending').date, '2026-12-31');
  assert.equal(now.get('ending').date, undefined);
  assert.equal(now.get('untouchable').best, 1);
  assert.equal(now.get('flawless').date, '2027-02-02');
  assert.deepEqual(Array.from(a.earnedInYear(book, 2027), b => b.id), ['flawless']);
  data.subjects[0].assessments[0].score = 50;
  assert.equal(a.achievementBook(data).years.get(2027).get('flawless').date, undefined);
});

test('subject achievements respect assessment order, percentages, targets and weights', () => {
  const a = app('2026-11-01T03:00:00Z');
  const data = a.normalizeData({ subjects: [
    { name: 'English', target: 78, assessments: [
      mark('2026-03-01', 95, 0), { ...mark('2026-02-01', 45, 75), total: 50 }, mark('2026-01-01', 42, 25),
    ] },
    { name: 'Music', assessments: [mark('2026-01-15', 80), mark('2026-02-14', 80)] },
  ] });
  const year = a.achievementBook(data).years.get(2026);
  assert.equal(year.get('answer').date, '2026-01-01');
  for (const id of ['comeback', 'bullseye', 'thread', 'armour']) assert.equal(year.get(id).date, '2026-02-01');
  assert.equal(year.get('roll').date, '2026-03-01');
  assert.equal(year.get('locked-in').best, 1);
  assert.equal(year.get('deja-vu').date, undefined);
});

test('high marks unlock at their exact thresholds and the badge catalogue matches the API and Lucide', () => {
  const a = app('2026-11-01T03:00:00Z');
  const data = a.normalizeData({ subjects: Array.from({ length: 8 }, (_, i) => ({
    name: `Course ${i}`, assessments: Array.from({ length: 13 }, (_, j) => mark(`2026-01-${String(j + 1).padStart(2, '0')}`, j ? 90 : 100)),
  })) });
  const book = a.achievementBook(data);
  const year = book.years.get(2026);
  for (const id of ['straight-as', 'locked-in', 'untouchable', 'deja-vu', 'rounded']) assert.equal(year.get(id).date, '2026-01-01');
  assert.equal(year.get('scholar').date, '2026-01-03');
  assert.equal(book.lifetime.get('centurion').date, '2026-01-13');
  const icons = readFileSync(new URL('../css/v2/lucide-icons.css', import.meta.url), 'utf8');
  const api = readFileSync(new URL('src/profile.rs', import.meta.url), 'utf8').split('const BADGES:')[1].split('];')[0];
  for (const badge of [...year.values(), ...book.lifetime.values()]) {
    assert.ok(icons.includes(`.lu-${badge.icon}::before`), badge.icon);
    assert.ok(api.includes(`"${badge.id}"`), badge.id);
  }
});

test('Wrapped counts individual A grades and only strict personal bests within a subject and year', () => {
  const a = app('2026-12-25T01:00:00Z');
  a.state.data = a.normalizeData({ subjects: [
    { id: 'art', name: 'Art', assessments: [
      mark('2025-11-01', 100), mark('2026-04-01', 95, 0), mark('2026-03-01', 90),
      mark('2026-02-01', 85), mark('2026-05-01', 95), mark('2026-06-01', 84.99),
    ] },
    { id: 'music', name: 'Music', assessments: [
      { ...mark('2026-03-02', 17), total: 20 }, mark('2026-06-02', 86),
    ] },
  ] });
  const stats = a.buildWrappedStats(2026);
  assert.deepEqual({ ...stats.aGrades }, { 'A-': 3, A: 1, 'A+': 2 });
  assert.equal(stats.aCount, 6);
  assert.equal(stats.marks, 7);
  assert.equal(stats.records.length, 3);
  assert.equal(stats.records.at(-1).previous.pct, 85);
  assert.equal(stats.records.at(-1).item.pct, 86);
  assert.match(a.wrappedSummaryText(stats), /6 of 7 marks/);
  assert.equal(a.buildWrappedStats(2025).records.length, 0);
});

test('Wrapped keeps estimated hours by subject for the selected year and skips empty highlights', () => {
  const a = app('2026-12-25T01:00:00Z');
  a.state.data = a.normalizeData({ subjects: [
    { id: 'art', name: 'Art', assessments: [mark('2026-04-01', 73)] },
  ] });
  const lesson = (subject, dayIndex, minutes, dateKey = '2026-02-02') => ({
    subject, dayIndex, dateKey, startMinutes: 540, endMinutes: 540 + minutes, weekType: 'A',
  });
  a.state.data.timetable = { classProfiles: {}, lessons: [
    lesson('Art', 1, 60), lesson('Art', 1, 60, '2026-02-09'),
    lesson('Music', 2, 45, '2026-02-03'), lesson('Drama', 3, 60, '2025-02-05'),
  ] };
  const stats = a.buildWrappedStats(2026);
  assert.deepEqual(Array.from(stats.subjectHours, row => [row.name, row.year]), [['Art', 40], ['Music', 30]]);
  const slides = a.buildWrappedSlides(stats);
  assert.match(slides.find(slide => slide.id === 'hours').html, /Music/);
  assert.ok(!slides.some(slide => ['records', 'run', 'a-range'].includes(slide.id)));
});
