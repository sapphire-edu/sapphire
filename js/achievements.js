// Reconstruct first unlocks from real marks, including archives. No second gradebook
// to sync, and correcting an entry also corrects its achievements.
const achievementList = [
  ['first', 'First Steps', 'sprout', 'Common', 'Record your first mark.', 1],
  ['ten', 'Getting Started', 'book-open-check', 'Common', 'Record 10 marks.', 10],
  ['fifty', 'Dedicated', 'feather', 'Uncommon', 'Record 50 marks.', 50],
  ['centurion', 'Centurion', 'medal', 'Epic', 'Record 100 marks.', 100],
  ['veteran', 'Veteran', 'graduation-cap', 'Rare', 'Record marks in two school years.', 2],
  ['rounded', 'Well Rounded', 'shapes', 'Uncommon', 'Record marks in eight subjects this year.', 8],
  ['growth', 'Personal Growth', 'trending-up', 'Rare', 'Finish the year above the previous year’s weighted average.'],
  ['bullseye', 'Bullseye', 'target', 'Common', 'Reach a subject target with your weighted average.'],
  ['flawless', 'Flawless', 'badge-check', 'Rare', 'Score 100% on an assessment.'],
  ['roll', 'On a Roll', 'flame', 'Uncommon', 'Get three rising marks in a row in one subject.', 3],
  ['comeback', 'The Comeback', 'mountain', 'Rare', 'Improve by 15 percentage points on the next mark in a subject.'],
  ['locked-in', 'Locked In', 'focus', 'Epic', 'Score at least 90% five times in a row.', 5],
  ['straight-as', 'Straight A’s', 'crown', 'Epic', 'Average 90% or more in every marked subject, with at least five subjects.'],
  ['scholar', 'Sapphire Scholar', 'gem', 'Legendary', 'Reach a 90% weighted average with at least 20 marks.'],
  ['untouchable', 'Untouchable', 'trophy', 'Legendary', 'Get three perfect scores in a row.', 3],
  ['deja-vu', 'Déjà Vu', 'repeat-2', 'Secret', 'Get the same percentage three times in a row.'],
  ['answer', 'The Answer', 'orbit', 'Secret', 'Score exactly 42%.'],
  ['thread', 'By a Thread', 'crosshair', 'Secret', 'Match a subject target exactly with your weighted average.'],
  ['armour', 'Plot Armour', 'shield-check', 'Secret', 'Go from below 50% to above 80% on the next mark in a subject.'],
  ['ending', 'Perfect Ending', 'flag', 'Secret', 'Finish the school year with a perfect last mark.'],
  ['study-first', 'First Focus', 'timer', 'Common', 'Study for 10 minutes in total.', 600],
  ['study-hour', 'Full Hour', 'hourglass', 'Uncommon', 'Study for 1 hour in total.', 3600],
  ['study-ten', 'Ten Hours Deep', 'book-marked', 'Rare', 'Study for 10 hours in total.', 36000],
  ['study-fifty', 'Fifty Hours Strong', 'flame', 'Epic', 'Study for 50 hours in total.', 180000],
  ['study-hundred', 'Hundred Hours', 'trophy', 'Legendary', 'Study for 100 hours in total.', 360000],
  ['study-streak-three', 'Three-Day Streak', 'calendar-check', 'Common', 'Study on three days in a row.', 3],
  ['study-streak-week', 'Week of Focus', 'calendar-days', 'Rare', 'Study on seven days in a row.', 7],
  ['study-streak-month', 'Unbroken Month', 'calendar-heart', 'Epic', 'Study on 30 days in a row.', 30],
  ['study-circle', 'Circle Up', 'users-round', 'Common', 'Create or join a private Study Circle.'],
  ['study-subjects-three', 'Subject Sampler', 'library', 'Common', 'Study three different subjects in one school year.', 3],
  ['study-subjects-five', 'Broad Horizons', 'compass', 'Rare', 'Study five different subjects in one school year.', 5],
  ['study-assessments', 'Assessment Prep', 'notebook-pen', 'Uncommon', 'Spend 30 minutes studying for linked assessments in one school year.', 1800],
  ['study-assessments-deep', 'Deep Prep', 'clipboard-check', 'Epic', 'Spend 5 hours studying for linked assessments in one school year.', 18000],
].map(([id, name, icon, rarity, description, goal]) => ({ id, name, icon, rarity, description, goal }));

const markLifetimeIds = new Set(['first', 'ten', 'fifty', 'centurion', 'veteran']);
const studyLifetimeIds = new Set([
  'study-first', 'study-hour', 'study-ten', 'study-fifty', 'study-hundred',
  'study-streak-three', 'study-streak-week', 'study-streak-month', 'study-circle',
]);
const lifetimeIds = new Set([...markLifetimeIds, ...studyLifetimeIds]);

let studySnapshot = { history: [], circles: [], goal: 0, now: 0 };
function setStudyAchievementData(data) {
  studySnapshot = {
    history: Array.isArray(data?.history) ? data.history : [],
    circles: Array.isArray(data?.circles) ? data.circles : [],
    goal: Number(data?.goal) || 0,
    now: Number(data?.now) || 0,
  };
}
function studyAchievementData() {
  return studySnapshot;
}
function studyDayKey(day) {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}
function studyInstantDate(ms) {
  return schoolDate(schoolClock(new Date(ms)));
}

function achievementBook(data, study = studyAchievementData()) {
  const lifetime = new Map();
  const years = new Map();
  let total = 0;
  let markedYears = 0;
  let previous = null;
  const epsilon = 1e-9; // Ratios such as 29/50 need a little tolerance at exact boundaries.
  let studyBook = null;
  if (study && Array.isArray(study.history) && study.history.length && typeof studySummary === 'function') {
    studyBook = studySummary(study.history, data.subjects, study.now || Date.now());
  }
  const studyDays = studyBook ? [...studyBook.days.entries()].sort((a, b) => a[0] - b[0]) : [];

  function record(collection, id, date, value = 1) {
    const badge = collection.get(id);
    if (badge.date) return;
    badge.best = Math.max(badge.best, value);
    if (badge.best >= (badge.goal || 1)) badge.date = date;
  }

  for (const badge of achievementList) {
    if (lifetimeIds.has(badge.id)) lifetime.set(badge.id, { ...badge, best: 0 });
  }
  if (studyDays.length) {
    let cumulative = 0;
    let streak = 0;
    let previousDay;
    for (const [day, item] of studyDays) {
      const date = studyDayKey(day);
      cumulative += item.seconds;
      record(lifetime, 'study-first', date, cumulative);
      record(lifetime, 'study-hour', date, cumulative);
      record(lifetime, 'study-ten', date, cumulative);
      record(lifetime, 'study-fifty', date, cumulative);
      record(lifetime, 'study-hundred', date, cumulative);
      streak = previousDay + 1 === day ? streak + 1 : 1;
      previousDay = day;
      record(lifetime, 'study-streak-three', date, streak);
      record(lifetime, 'study-streak-week', date, streak);
      record(lifetime, 'study-streak-month', date, streak);
    }
  }
  const circleDates = (study?.circles || [])
    .filter(circle => circle?.status === 'accepted' && Number.isFinite(circle.joinedAt) && circle.joinedAt > 0)
    .map(circle => studyInstantDate(circle.joinedAt))
    .filter(Boolean)
    .sort();
  if (circleDates.length) record(lifetime, 'study-circle', circleDates[0]);
  const yearList = [...pastSchoolYears(data).reverse(), data.schoolYear];
  for (const [day] of studyDays) {
    const year = Number(studyDayKey(day).slice(0, 4));
    if (!yearList.includes(year)) yearList.push(year);
  }
  yearList.sort((a, b) => a - b);
  for (const year of yearList) {
    const annual = new Map();
    years.set(year, annual);
    for (const badge of achievementList) {
      if (!lifetimeIds.has(badge.id)) annual.set(badge.id, { ...badge, best: 0 });
    }
    const courses = yearSubjects(data, year);
    const marks = sortAssessments(courses.flatMap(course => course.assessments
      .filter(mark => Number.isFinite(mark.score) && mark.total > 0 && normalizeDateKey(mark.date).startsWith(`${year}-`))
      .map(mark => ({ ...mark, course }))));
    if (marks.length) markedYears++;
    const subjects = new Map();
    let high = 0, perfect = 0, identical = 0, last = null;
    const overall = { sum: 0, weight: 0 };

    marks.forEach((mark, index) => {
      const { date, course } = mark;
      const pct = (mark.score / mark.total) * 100;
      const earn = (id, value) => record(annual, id, date, value);
      total++;
      for (const id of markLifetimeIds) record(lifetime, id, date, id === 'veteran' ? markedYears : total);
      const subject = subjects.get(course) || { weight: 0, sum: 0, last: null, rising: 0 };
      subjects.set(course, subject);
      earn('rounded', subjects.size);
      const average = includeInAverage(overall, mark);
      includeInAverage(subject, mark);
      if (Number.isFinite(course.target) && subject.average !== null) {
        if (subject.average >= course.target - epsilon) earn('bullseye');
        if (Math.abs(subject.average - course.target) < epsilon) earn('thread');
      }
      if (subjects.size >= 5 && [...subjects.values()].every(s => s.average >= 90 - epsilon)) earn('straight-as');
      if (index >= 19 && average >= 90 - epsilon) earn('scholar');
      subject.rising = subject.last !== null && pct > subject.last + epsilon ? subject.rising + 1 : 1;
      earn('roll', subject.rising);
      if (subject.last !== null) {
        if (pct - subject.last >= 15 - epsilon) earn('comeback');
        if (subject.last < 50 && pct > 80) earn('armour');
      }
      subject.last = pct;
      if (pct === 100) earn('flawless');
      if (pct === 42) earn('answer');
      high = pct >= 90 - epsilon ? high + 1 : 0;
      perfect = pct === 100 ? perfect + 1 : 0;
      identical = last !== null && Math.abs(pct - last) < epsilon ? identical + 1 : 1;
      earn('locked-in', high);
      earn('untouchable', perfect);
      if (identical >= 3) earn('deja-vu');
      last = pct;
    });
    if (studyDays.length) {
      const seen = new Set();
      let linked = 0;
      for (const [day, item] of studyDays) {
        const date = studyDayKey(day);
        if (!date.startsWith(`${year}-`)) continue;
        for (const key of item.courses.keys()) seen.add(key);
        record(annual, 'study-subjects-three', date, seen.size);
        record(annual, 'study-subjects-five', date, seen.size);
        for (const seconds of item.linked?.values() || []) linked += seconds;
        record(annual, 'study-assessments', date, linked);
        record(annual, 'study-assessments-deep', date, linked);
      }
    }
    const final = overall.average ?? null;
    if (year < data.schoolYear) {
      const end = `${year}-12-31`;
      if (last === 100) record(annual, 'ending', end);
      if (previous?.year === year - 1 && previous.final !== null && final !== null && final > previous.final + epsilon) {
        record(annual, 'growth', end);
      }
    }
    previous = { year, final };
  }
  return { lifetime, years };
}

function earnedInYear(book, year) {
  return [...book.lifetime.values(), ...(book.years.get(year)?.values() || [])]
    .filter(badge => badge.date?.startsWith(`${year}-`));
}
