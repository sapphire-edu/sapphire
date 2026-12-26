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
].map(([id, name, icon, rarity, description, goal]) => ({ id, name, icon, rarity, description, goal }));

const lifetimeIds = new Set(['first', 'ten', 'fifty', 'centurion', 'veteran']);

function achievementBook(data) {
  const lifetime = new Map();
  const years = new Map();
  let total = 0;
  let markedYears = 0;
  let previous = null;
  const epsilon = 1e-9; // Ratios such as 29/50 need a little tolerance at exact boundaries.

  function record(collection, id, date, value = 1) {
    const badge = collection.get(id);
    if (badge.date) return;
    badge.best = Math.max(badge.best, value);
    if (badge.best >= (badge.goal || 1)) badge.date = date;
  }

  for (const badge of achievementList) {
    if (lifetimeIds.has(badge.id)) lifetime.set(badge.id, { ...badge, best: 0 });
  }
  for (const year of [...pastSchoolYears(data).reverse(), data.schoolYear]) {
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
      for (const id of lifetimeIds) record(lifetime, id, date, id === 'veteran' ? markedYears : total);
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
