import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const period = (dateKey, weekType, startMinutes, classCode = 'ma') => ({
  dateKey, weekType, startMinutes, endMinutes: startMinutes + 50, classCode,
  dayIndex: new Date(`${dateKey}T12:00`).getDay() - 1,
  subject: classCode, period: '', room: 'B12',
});

function app(extra = []) {
  const timetable = {
    anchorMonday: '2027-03-01', classProfiles: { ma: { subjectId: 'maths' } },
    lessons: [
      period('2027-03-01', 'A', 540), period('2027-03-01', 'A', 590),
      period('2027-03-08', 'B', 600), ...extra,
    ],
  };
  const data = { subjects: [{ id: 'maths', name: 'Mathematics' }], timetable, schoolYear: 2027 };
  const context = createContext({
    state: { data }, window: {}, document: { addEventListener() {} },
    localStorage: { getItem: () => 'Eastern' },
  });
  for (const name of ['constants', 'storage', 'school-year', 'utils', 'ui', 'timetable', 'subjects', 'lesson-focus']) {
    runInContext(readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8'), context, { filename: name });
  }
  return context;
}

test('rotation, doubles, in-progress periods and date-only cutoff', () => {
  const a = app();
  const plan = a.assessmentLessons('maths', '2027-03-22', new Date(2027, 2, 1, 9, 10));
  assert.equal(plan.count, 4);
  assert.equal(plan.lastDouble.key, '2027-03-15');
  assert.equal(plan.days.map(d => d.week).join(''), 'ABA');
  assert.equal(a.assessmentLessons('maths', '2027-03-01', new Date(2027, 2, 1, 7)).count, 0);
});

test('explicit exceptions replace templates; duplicate periods count once', () => {
  const a = app([period('2027-03-15', 'A', 540, 'art'), period('2027-03-08', 'B', 600)]);
  assert.equal(a.assessmentLessons('maths', '2027-03-16', new Date(2027, 2, 7)).count, 1);
});

test('skips NSW breaks, public holidays, weekends and development days', () => {
  const a = app([period('2027-03-06', 'A', 540)]);
  const plan = a.assessmentLessons('maths', '2027-05-04', new Date(2027, 2, 23));
  assert.equal(plan.days.map(d => d.key).join(), '2027-04-05,2027-05-03');
  for (const day of ['01-25', '03-26', '04-28', '06-14', '07-19', '10-08', '12-20']) {
    assert.equal(a.lessonSchoolDay(`2027-${day}`), false);
  }
});

test('missing or unlinked data is not zero; tied auto matches stay unlinked', () => {
  const a = app();
  const now = new Date(2027, 2, 1);
  assert.equal(a.assessmentLessons('unknown', '2027-03-05', now), null);
  a.state.data.subjects.push({ id: 'extension', name: 'Mathematics Extension' });
  assert.equal(a.findBestSubjectMatchForClass('MAT'), null);
  a.state.data.timetable = { ...a.state.data.timetable, classProfiles: { ma: { subjectId: '__none__' } } };
  assert.equal(a.assessmentLessons('maths', '2027-03-05', now), null);
  a.state.data.timetable = null;
  assert.equal(a.assessmentLessons('maths', '2027-03-05', now), null);
});
