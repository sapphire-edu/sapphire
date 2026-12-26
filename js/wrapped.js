// Sapphire Wrapped: the year in marks, a few spotlight moments between the quieter pages.

const WRAPPED_YEAR_KEY = 'sapphire-wrapped-year';

const WRAPPED_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const WRAPPED_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

const WRAPPED_BANDS = [
  { key: 'a', label: '85 and above', min: 85 },
  { key: 'b', label: '70 to 84', min: 70 },
  { key: 'c', label: '50 to 69', min: 50 },
  { key: 'd', label: 'under 50', min: 0 },
];

// A "run" is consecutive marks in date order at or above this percentage.
const WRAPPED_RUN_FLOOR = 75;

const wrappedUi = {
  open: false,
  index: 0,
  stats: null,
  slides: [],
  root: null,
  track: null,
  lastFocus: null,
  drag: null,
  animToken: 0,
  motionOff: false,
  deckBound: false,
};

function wrappedReducedMotion() {
  return wrappedUi.motionOff || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Canvas normalises any CSS colour it understands to hex or rgb(), which is what the
// rest of this file needs to reason about it.
function wrappedCanvasColor(color) {
  const probe = document.createElement('canvas').getContext('2d');
  if (!probe) return '';
  probe.fillStyle = '#000000';
  probe.fillStyle = color;
  return probe.fillStyle;
}

// The app colours its grade pills by grade band, so the deck carries only the band.
function wrappedGradeBand(grade) {
  const letter = String(grade || '').trim().charAt(0).toUpperCase();
  return ['A', 'B', 'C', 'D', 'E'].includes(letter) ? letter : '';
}

// One decimal at most, and no trailing ".0", so 92 reads as 92 and 92.44 as 92.4.
function wrappedNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return '--';
  const rounded = Number(value.toFixed(digits));
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(digits);
}

function wrappedLongDate(dateKey) {
  const parsed = parseDateKeyLocal(dateKey);
  if (!parsed) return String(dateKey || '');
  return parsed.toLocaleDateString('en-AU', { day: 'numeric', month: 'long' });
}

function wrappedYearOf(dateKey) {
  const year = Number(String(dateKey || '').slice(0, 4));
  return Number.isFinite(year) ? year : null;
}

function wrappedYears() {
  const counts = new Map();
  getAllAssessments([...state.data.subjects, ...Object.values(state.data.otherYears).flat()]).forEach((assessment) => {
    if (!(assessment.total > 0)) return;
    const year = wrappedYearOf(assessment.date);
    if (!year) return;
    counts.set(year, (counts.get(year) || 0) + 1);
  });
  return [...counts.entries()]
    .sort((left, right) => right[0] - left[0])
    .map(([year, count]) => ({ year, count }));
}

function wrappedTargetYear(explicit) {
  const years = wrappedYears();
  const has = (year) => years.some((entry) => entry.year === year);
  if (Number.isFinite(explicit) && has(explicit)) return explicit;
  const stored = Number(safeGetItem(WRAPPED_YEAR_KEY));
  if (Number.isFinite(stored) && has(stored)) return stored;
  const current = state.data.schoolYear;
  if (has(current)) return current;
  return years.length ? years[0].year : current;
}

function buildWrappedStats(year) {
  const subjectsForYear = yearSubjects(state.data, year);
  const assessments = getAllAssessments(subjectsForYear)
    .filter((assessment) => assessment.total > 0 && wrappedYearOf(assessment.date) === year)
    .map((assessment) => ({
      ...assessment,
      pct: (assessment.score / assessment.total) * 100,
      when: assessmentDateValue(assessment),
    }))
    .sort((left, right) => left.when - right.when);

  if (!assessments.length) return null;

  const bySubject = new Map();
  assessments.forEach((assessment) => {
    if (!bySubject.has(assessment.subjectId)) {
      bySubject.set(assessment.subjectId, {
        id: assessment.subjectId,
        name: assessment.subjectName,
        color: assessment.subjectColor,
        icon: assessment.subjectIcon,
        items: [],
      });
    }
    bySubject.get(assessment.subjectId).items.push(assessment);
  });

  const subjectRows = [...bySubject.values()]
    .map((subject) => {
      const best = subject.items.reduce(
        (top, item) => (item.pct > top.pct ? item : top),
        subject.items[0]
      );
      const average = weightedAverage(subject.items);
      return {
        id: subject.id,
        name: subject.name,
        color: subject.color,
        icon: subject.icon,
        average,
        grade: getLetterGrade(average),
        count: subject.items.length,
        best,
        items: subject.items,
      };
    })
    .sort((left, right) => right.average - left.average || right.count - left.count);

  const overall = weightedAverage(assessments);
  const best = assessments.reduce((top, item) => (item.pct > top.pct ? item : top), assessments[0]);
  const bestItems = assessments.filter((assessment) => Math.abs(assessment.pct - best.pct) < 0.05);

  const headToHead =
    subjectRows.length >= 2 && Number.isFinite(subjectRows[1].average)
      ? {
          leader: subjectRows[0],
          chaser: subjectRows[1],
          gap: subjectRows[0].average - subjectRows[1].average,
        }
      : null;

  // The mark whose presence moves its subject's average the most, with or without it.
  const influences = [];
  subjectRows.forEach((row) => {
    if (row.items.length < 3) return;
    row.items.forEach((item) => {
      const without = weightedAverage(row.items.filter((entry) => entry.id !== item.id));
      if (without === null) return;
      influences.push({
        item,
        subjectName: row.name,
        subjectColor: row.color,
        average: row.average,
        without,
        delta: row.average - without,
      });
    });
  });
  influences.sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta));
  // The slide leads with the best thing a single mark did; only a year without a lift shows a drag.
  const influence = influences.find((entry) => entry.delta > 0.05) || influences[0] || null;

  // Where the year climbed: the second half of a subject's marks against its first half.
  const climbs = subjectRows
    .filter((subject) => subject.count >= 3)
    .map((subject) => {
      const half = Math.ceil(subject.items.length / 2);
      const from = weightedAverage(subject.items.slice(0, half));
      const to = weightedAverage(subject.items.slice(half));
      return { subject, from, to, gain: Number.isFinite(from) && Number.isFinite(to) ? to - from : null };
    })
    .filter((entry) => Number.isFinite(entry.gain) && entry.gain >= 1)
    .sort((left, right) => right.gain - left.gain);
  const improved = climbs[0] || null;

  const tough =
    subjectRows.length >= 3
      ? [...subjectRows].filter((subject) => subject.count >= 2).sort((left, right) => left.average - right.average)[0] || null
      : null;

  const months = WRAPPED_MONTHS.map((name, index) => ({
    name,
    short: name.slice(0, 3),
    index,
    count: 0,
  }));
  assessments.forEach((assessment) => {
    const month = Number(String(assessment.date).slice(5, 7)) - 1;
    if (months[month]) months[month].count += 1;
  });
  const peakCount = Math.max(...months.map((month) => month.count));
  const peakMonths = peakCount > 0 ? months.filter((month) => month.count === peakCount) : [];
  const peakMonth = peakMonths[0] || null;

  const bands = WRAPPED_BANDS.map((band) => ({
    ...band,
    count: assessments.filter((assessment) => {
      const ceiling = band.key === 'a' ? Infinity : WRAPPED_BANDS[WRAPPED_BANDS.indexOf(band) - 1].min;
      return assessment.pct >= band.min && assessment.pct < ceiling;
    }).length,
  }));

  const weightedMarked = assessments.filter((assessment) => Number.isFinite(assessment.weight));
  const heaviest = weightedMarked.length
    ? weightedMarked.reduce((top, item) => (item.weight > top.weight ? item : top), weightedMarked[0])
    : null;

  let run = 0;
  let runStart = 0;
  let bestRun = 0;
  let bestRunSubjects = [];
  assessments.forEach((assessment, index) => {
    if (assessment.pct >= WRAPPED_RUN_FLOOR) {
      if (run === 0) runStart = index;
      run += 1;
      if (run > bestRun) {
        bestRun = run;
        bestRunSubjects = [...new Set(assessments.slice(runStart, index + 1).map((item) => item.subjectName))];
      }
    } else {
      run = 0;
    }
  });

  const spanDays = Math.max(
    0,
    Math.round((assessments[assessments.length - 1].when - assessments[0].when) / 86400000)
  );
  const gapDays = assessments.length > 1 ? Math.round(spanDays / (assessments.length - 1)) : 0;
  const activeMonths = months.filter((month) => month.count > 0).length;
  const aboveAverage = assessments.filter((assessment) => assessment.pct >= overall).length;

  const targets = subjectsForYear
    .map((subject) => {
      if (subject.target === null || subject.target === undefined) return null;
      const row = subjectRows.find((item) => item.id === subject.id);
      if (!row) return null;
      return {
        name: subject.name,
        target: subject.target,
        average: row.average,
        hit: row.average >= subject.target,
      };
    })
    .filter(Boolean);

  const timetable = state.data.timetable && Array.isArray(state.data.timetable.lessons)
    ? state.data.timetable.lessons.filter((lesson) => wrappedYearOf(lesson.dateKey) === year)
    : [];
  const weekly = new Map();
  timetable.forEach((lesson) => {
    const key = `${lesson.weekType}-${lesson.dayIndex}-${lesson.startMinutes}-${lesson.classCode}-${lesson.subject}`;
    if (!weekly.has(key)) weekly.set(key, lesson);
  });
  const weekLessons = [...weekly.values()];
  const rotation = new Set(weekLessons.map((lesson) => lesson.weekType)).size > 1;
  const dayCounts = WRAPPED_DAYS.map((name, index) => ({
    name,
    count: weekLessons.filter((lesson) => Number(lesson.dayIndex) === index + 1).length,
  }));
  const busiestDay = dayCounts.reduce(
    (top, day) => (day.count > top.count ? day : top),
    { name: '', count: 0 }
  );

  // A term is 10 teaching weeks and a year is four terms, so the timetable's weekly minutes
  // become hours per term and per year. Classes are grouped by the subject they are linked to
  // in the timetable, so "Maths" and "Maths Accelerated" count as one subject.
  const minutesBySubject = new Map();
  weekLessons.forEach((lesson) => {
    const minutes = Math.max(0, Number(lesson.endMinutes) - Number(lesson.startMinutes));
    if (!minutes) return;
    const presentation = resolveTimetableLessonPresentation(lesson, state.data.timetable);
    const key = presentation.subject ? `subject:${presentation.subject.id}` : `class:${presentation.displayName}`;
    const entry = minutesBySubject.get(key) || {
      name: presentation.displayName,
      color: presentation.color,
      minutes: 0,
    };
    entry.minutes += minutes;
    minutesBySubject.set(key, entry);
  });
  const weeksInTimetable = rotation ? 2 : 1;
  const lessonsPerWeek = Math.round(weekLessons.length / weeksInTimetable);
  const subjectHours = [...minutesBySubject.values()]
    .map((entry) => {
      const weekly = entry.minutes / weeksInTimetable;
      return {
        name: entry.name,
        color: entry.color,
        term: (weekly * 10) / 60,
        year: (weekly * 40) / 60,
        weekly,
      };
    })
    .sort((left, right) => right.year - left.year);
  const totalTermHours = subjectHours.reduce((sum, subject) => sum + subject.term, 0);

  const yearEnd = dateStringValue(`${year}-12-31`);
  const ahead = getUpcomingAssessments()
    .filter((item) => normalizeUpcomingType(item.type) === 'assessment')
    .filter((item) => {
      const value = dateStringValue(item.date);
      return value >= todayValue && value <= yearEnd;
    })
    .sort((left, right) => dateStringValue(left.date) - dateStringValue(right.date));

  return {
    year,
    name: (loadUserName() || state.data.userName || '').trim(),
    assessments,
    marks: assessments.length,
    subjectCount: subjectRows.length,
    subjectRows,
    overall,
    grade: getLetterGrade(overall),
    best,
    bestItems,
    headToHead,
    influence,
    improved,
    tough,
    months,
    peakCount,
    peakMonth,
    peakMonths,
    bands,
    heaviest,
    bestRun,
    bestRunSubjects,
    gapDays,
    activeMonths,
    aboveAverage,
    targets,
    weekLessons,
    weekRotation: rotation,
    dayCounts,
    busiestDay,
    subjectHours,
    lessonsPerWeek,
    totalTermHours,
    totalYearHours: totalTermHours * 4,
    ahead,
    next: ahead[0] || null,
  };
}

function wrappedHead(text) {
  return `<h2 class="w-head">${escapeHtml(text)}</h2>`;
}

function wrappedRise(html, index) {
  return `<div class="w-rise" style="--i:${index}">${html}</div>`;
}

function wrappedFigure(value, label, options = {}) {
  const digits = Number.isFinite(options.decimals) ? options.decimals : 0;
  return `
    <div class="w-figure">
      <span class="w-figure-value" data-count="${value}" data-decimals="${digits}">${wrappedNumber(value, digits)}</span>
      <span class="w-figure-label">${escapeHtml(label)}</span>
    </div>`;
}

// A brilliant cut, drawn once on the cover. The facets and glints scale with the year.
function wrappedSapphire() {
  return `<svg class="w-jewel" viewBox="0 0 240 212" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="w-ice" x2=".35" y2="1">
        <stop stop-color="#fff"/><stop offset=".42" stop-color="#81f3ff"/><stop offset="1" stop-color="#246aff"/>
      </linearGradient>
      <linearGradient id="w-blue" x1=".1" x2=".75" y2="1">
        <stop stop-color="#5eeaff"/><stop offset=".34" stop-color="#265bff"/><stop offset=".73" stop-color="#0c1cb7"/><stop offset="1" stop-color="#aaebff"/>
      </linearGradient>
      <linearGradient id="w-violet" x1="1" y1="1" x2="0" y2="0">
        <stop stop-color="#8aefff"/><stop offset=".45" stop-color="#6752ff"/><stop offset="1" stop-color="#13137a"/>
      </linearGradient>
      <path id="w-flare" d="M0-23 Q1-2 17 0 Q1 1 0 23 Q-1 1-17 0 Q-1-2 0-23" fill="white"/>
    </defs>
    <g stroke="#c4f9ff" stroke-opacity=".45" stroke-width=".7" stroke-linejoin="round">
      <path fill="url(#w-blue)" d="M12 78 60 22H180L228 78 120 196Z"/>
      <path fill="url(#w-ice)" d="M12 78 60 22 72 78 120 22 168 78 180 22 228 78Z"/>
      <path fill="#228fff" d="M60 22 120 22 72 78Z"/>
      <path fill="url(#w-violet)" d="M120 22H180L168 78Z"/>
      <path fill="url(#w-ice)" d="M60 22H180L120 42Z"/>
      <path fill="url(#w-blue)" d="M12 78H72L120 196Z"/>
      <path fill="url(#w-violet)" d="M168 78H228L120 196Z"/>
      <path fill="url(#w-ice)" opacity=".8" d="M12 78 49 91 120 196Z M228 78 191 91 120 196Z"/>
      <path fill="url(#w-blue)" d="M72 78H168L120 196Z"/>
      <path fill="url(#w-violet)" d="M72 78 120 104 168 78 120 196Z"/>
      <path fill="url(#w-ice)" opacity=".65" d="M72 78 120 104V196Z M120 104 168 78 120 86Z"/>
      <path fill="none" stroke="white" stroke-width="1.8" d="M12 78H228M60 22H180"/>
    </g>
    <g transform="translate(60 22)"><use href="#w-flare"/></g>
    <g transform="translate(168 78)"><use href="#w-flare"/></g>
  </svg>`;
}

function wrappedMonthsChart(stats) {
  const peak = Math.max(1, stats.peakCount);
  return `
    <div class="w-months" role="img" aria-label="Marks logged each month, from January to December. ${escapeHtml(
      wrappedPeakSentence(stats)
    )}">
      ${stats.months
        .map(
          (month, index) => `
        <div class="w-month${month.count === peak && month.count > 1 ? ' is-peak' : ''}" style="--i:${index}">
          <span class="w-month-count">${month.count || ''}</span>
          <span class="w-bar" style="--h:${Math.max(month.count / peak, month.count ? 0.08 : 0.02)}"><i></i></span>
          <span class="w-month-name">${month.short}</span>
        </div>`
        )
        .join('')}
    </div>`;
}

function wrappedPeakSentence(stats) {
  if (!stats.peakMonths.length) return '';
  const names = stats.peakMonths.map((month) => month.name);
  const marks = `${stats.peakCount} ${stats.peakCount === 1 ? 'mark' : 'marks'}`;
  if (names.length === 1) return `${names[0]} carried ${marks}, your busiest month.`;
  if (names.length === 2) return `${names[0]} and ${names[1]} tied at ${marks} each.`;
  const last = names[names.length - 1];
  return `${names.slice(0, -1).join(', ')} and ${last} shared the top, ${marks} each.`;
}

function wrappedScatter(stats) {
  const width = 1000;
  const height = 260;
  const padX = 26;
  const padY = 26;
  const values = stats.assessments.map((assessment) => assessment.pct);
  const floor = Math.max(0, Math.floor((Math.min(...values) - 4) / 5) * 5);
  const ceiling = Math.min(100, Math.ceil((Math.max(...values) + 4) / 5) * 5);
  const spread = Math.max(10, ceiling - floor);
  const start = stats.assessments[0].when;
  const end = stats.assessments[stats.assessments.length - 1].when;
  const xFor = (when) =>
    end === start ? width / 2 : padX + ((when - start) / (end - start)) * (width - padX * 2);
  const yFor = (value) => height - padY - ((value - floor) / spread) * (height - padY * 2);
  const dots = stats.assessments
    .map((assessment, index) => {
      const cx = xFor(assessment.when).toFixed(1);
      const cy = yFor(assessment.pct).toFixed(1);
      return `<circle class="w-dot" style="--i:${index}" cx="${cx}" cy="${cy}" r="7.5" fill="${safeColor(assessment.subjectColor)}" />`;
    })
    .join('');
  const averageY = yFor(stats.overall).toFixed(1);
  const legend = stats.subjectRows
    .map(
      (subject) => `
      <li><span class="w-key-swatch" style="--subject-color:${safeColor(subject.color)}"></span>${escapeHtml(subject.name)}</li>`
    )
    .join('');
  return `
    <svg class="w-scatter" viewBox="0 0 ${width} ${height}" role="img" aria-label="Each mark of ${stats.year} plotted in date order, coloured by subject. The dashed line is the year average, ${wrappedNumber(
      stats.overall
    )} percent.">
      <line class="w-scatter-rule" x1="0" x2="${width}" y1="${averageY}" y2="${averageY}" />
      ${dots}
    </svg>
    <p class="w-scatter-ends"><span>${escapeHtml(wrappedLongDate(stats.assessments[0].date))}</span><span>${escapeHtml(
      wrappedLongDate(stats.assessments[stats.assessments.length - 1].date)
    )}</span></p>
    <ul class="w-key">${legend}</ul>`;
}

function wrappedRunSentence(stats) {
  if (stats.bestRun >= stats.marks && stats.marks > 1) {
    return 'Not one mark underneath 75. Nothing slipped all year.';
  }
  const names = stats.bestRunSubjects;
  if (stats.bestRun < 2 || !names.length) {
    return 'The next streak starts with the next mark you log.';
  }
  if (names.length > 2) return `That run crossed ${names.length} subjects without a break.`;
  return `That run ran through ${names.map(escapeHtml).join(' and ')}.`;
}

function buildWrappedSlides(stats) {
  const slides = [];
  const first = stats.assessments[0];
  const last = stats.assessments[stats.assessments.length - 1];
  const years = wrappedYears();

  slides.push({
    id: 'cover',
    label: `Sapphire Wrapped ${stats.year}`,
    html: `
      <div class="w-frame w-frame--cover">
        <div class="w-marquee" aria-hidden="true">
          <span>${String(stats.year).slice(0, 2)}</span>${wrappedSapphire()}<span>${String(stats.year).slice(2)}</span>
        </div>
        <h2 class="w-title">Sapphire Wrapped<span class="w-sr"> ${stats.year}</span></h2>
        <p class="w-dedication">${stats.name ? `Made for ${escapeHtml(stats.name)}` : 'Your year in marks'}</p>
        <div class="w-actions">
          <button class="w-btn w-btn--primary" type="button" data-wrapped="next">Start the show ${iconHtml('lucide:play', '')}</button>
          <button class="w-btn" type="button" data-wrapped="card">Report card</button>
        </div>
        ${years.length > 1 ? `<div class="w-years" role="group" aria-label="Choose a year">
          ${years.map(({ year }) => `<button class="w-year" type="button" aria-pressed="${year === stats.year}" data-wrapped="year" data-year="${year}">${year}</button>`).join('')}
        </div>` : ''}
      </div>`,
  });

  slides.push({
    id: 'counted',
    label: 'The year, counted',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead('The year, counted.'), 0)}
        ${wrappedRise(
          `<div class="w-figures">
            ${wrappedFigure(stats.marks, 'marks logged')}
            ${wrappedFigure(stats.subjectCount, stats.subjectCount === 1 ? 'subject' : 'subjects')}
            ${wrappedFigure(stats.activeMonths, 'months with a mark')}
          </div>`,
          1
        )}
        ${wrappedRise(
          `<p class="w-line">From ${wrappedLongDate(first.date)} to ${wrappedLongDate(
            last.date
          )}${stats.gapDays > 1 ? `, a mark roughly every ${stats.gapDays} days` : ''}.</p>`,
          2
        )}
      </div>`,
  });

  slides.push({
    id: 'average',
    label: 'Your average for the year',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead('Your weighted average'), 0)}
        ${wrappedRise(`<p class="w-big">${wrappedNumber(stats.overall)}<span class="w-unit">%</span></p>`, 1)}
        ${wrappedRise(`<div class="w-grade-line">
          <span class="w-stamp">${escapeHtml(stats.grade || '–')}</span>
          <p class="w-line">${stats.marks === 1 ? 'Based on one mark.' : `${stats.aboveAverage} of your ${stats.marks} marks were at or above your average.`}</p>
        </div>`, 2)}
      </div>`,
  });

  slides.push({
    id: 'months',
    label: 'Your year, month by month',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead('Your year, month by month.'), 0)}
        ${wrappedRise(wrappedMonthsChart(stats), 1)}
        ${stats.peakMonths.length ? wrappedRise(`<p class="w-line">${wrappedPeakSentence(stats)}</p>`, 2) : ''}
      </div>`,
  });

  slides.push({
    id: 'order',
    label: 'Every mark, in order',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead('Every mark, in order.'), 0)}
        ${wrappedRise(
          `<p class="w-line">The dashed line is your year average. ${stats.aboveAverage} of ${
            stats.marks
          } marks finished above it.</p>`,
          1
        )}
        ${wrappedRise(wrappedScatter(stats), 2)}
      </div>`,
  });

  const top = stats.subjectRows[0];
  slides.push({
    id: 'top',
    label: 'Where you were strongest',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead(stats.subjectCount === 1 ? 'Your subject this year' : 'Your strongest subject'), 0)}
        ${wrappedRise(`<p class="w-winner">${escapeHtml(top.name)}</p>`, 1)}
        ${wrappedRise(`<div class="w-grade-line"><span class="w-stamp">${escapeHtml(top.grade || '–')}</span>
          <strong>${wrappedNumber(top.average)}%</strong> across ${top.count} ${top.count === 1 ? 'mark' : 'marks'}</div>`, 2)}
        ${wrappedRise(`<p class="w-line">Best result: ${escapeHtml(top.best.name)} (${wrappedNumber(top.best.pct)}%).</p>`, 3)}
      </div>`,
  });

  if (stats.improved) {
    const climb = stats.improved;
    slides.push({
      id: 'climb',
      label: 'Where you climbed',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead('Where you climbed.'), 0)}
          ${wrappedRise(`<p class="w-subject-name">${escapeHtml(climb.subject.name)}</p>`, 1)}
          ${wrappedRise(
            `<div class="w-shift">
              <span class="w-shift-from">${wrappedNumber(climb.from)}%</span>
              <span class="w-shift-arrow" aria-hidden="true"></span>
              <span class="w-shift-to">${wrappedNumber(climb.to)}%</span>
            </div>`,
            2
          )}
          ${wrappedRise(
            `<p class="w-line">Up ${wrappedNumber(climb.gain)} points between the first half of its marks and the second.</p>`,
            3
          )}
        </div>`,
    });
  }

  if (stats.tough) {
    const tough = stats.tough;
    slides.push({
      id: 'tough',
      label: 'The one that pushed back',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead('The one that pushed back.'), 0)}
          ${wrappedRise(`<p class="w-subject-name">${escapeHtml(tough.name)}</p>`, 1)}
          ${wrappedRise(
            `<p class="w-big w-big--mid"><span data-count="${tough.average}" data-decimals="1">${wrappedNumber(
              tough.average
            )}</span><span class="w-unit">%</span></p>`,
            2
          )}
          ${wrappedRise(
            `<p class="w-line">${tough.count} ${
              tough.count === 1 ? 'mark' : 'marks'
            } logged. Still counted, still moving.</p>`,
            3
          )}
        </div>`,
    });
  }

  const bestItems = stats.bestItems;
  const shownBest = bestItems.slice(0, 6);
  slides.push({
    id: 'best',
    label: bestItems.length > 1 ? 'Your best marks of the year' : 'Your best mark of the year',
    html: `
      <div class="w-frame">
        ${wrappedRise(
          wrappedHead(bestItems.length > 1 ? 'Your best marks of the year' : 'Your best mark of the year'),
          0
        )}
        ${wrappedRise(
          `<p class="w-big">${wrappedNumber(stats.best.pct)}<span class="w-unit">%</span></p>`,
          1
        )}
        ${
          bestItems.length > 1
            ? wrappedRise(
                `<ul class="w-best-list">
                  ${shownBest
                    .map(
                      (item) => `
                    <li class="w-best-item">
                      <span class="w-best-name"><span class="w-card-mark" style="--subject-color:${
                        safeColor(item.subjectColor)
                      }"></span>${escapeHtml(item.name)}</span>
                      <span class="w-best-meta">${escapeHtml(item.subjectName)}, ${wrappedLongDate(item.date)}</span>
                    </li>`
                    )
                    .join('')}
                  ${
                    bestItems.length > shownBest.length
                      ? `<li class="w-best-more">and ${bestItems.length - shownBest.length} more</li>`
                      : ''
                  }
                </ul>`,
                2
              )
            : wrappedRise(
                `<p class="w-lead-name">${escapeHtml(stats.best.name)}</p>
                 <p class="w-line">${escapeHtml(stats.best.subjectName)}, ${wrappedLongDate(stats.best.date)}.</p>`,
                2
              )
        }
      </div>`,
  });

  if (stats.headToHead) {
    const { leader, chaser, gap } = stats.headToHead;
    slides.push({
      id: 'versus',
      label: 'Your top two, head to head',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead('Your top two, head to head.'), 0)}
          ${wrappedRise(
            `<p class="w-line">${escapeHtml(leader.name)} leads ${escapeHtml(chaser.name)} by ${wrappedNumber(
              gap
            )} ${Math.abs(gap) < 1 ? 'of a point' : 'points'}.</p>`,
            1
          )}
          ${wrappedRise(
            `<div class="w-h2h">
              ${[leader, chaser]
                .map(
                  (subject, index) => `
                <div class="w-h2h-row${index === 0 ? ' is-leader' : ''}" style="--i:${index}">
                  <span class="w-h2h-name"><span class="w-card-mark" style="--subject-color:${
                    safeColor(subject.color)
                  }"></span>${escapeHtml(subject.name)}</span>
                  <span class="w-h2h-value">${wrappedNumber(subject.average)}%${
                    index === 0 ? `<span class="w-h2h-gap">+${wrappedNumber(gap)}</span>` : ''
                  }</span>
                  <span class="w-h2h-bar" style="--subject-color:${safeColor(subject.color)};--v:${clamp(
                    subject.average,
                    0,
                    100
                  ).toFixed(1)}%"><i></i></span>
                </div>`
                )
                .join('')}
            </div>`,
            2
          )}
          ${wrappedRise(
            `<p class="w-note">${leader.count + chaser.count} marks between them.</p>`,
            3
          )}
        </div>`,
    });
  }

  if (stats.influence) {
    const { item, subjectName, subjectColor, average, without, delta } = stats.influence;
    const lift = delta >= 0;
    slides.push({
      id: 'needle',
      label: 'The mark that moved the needle',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead('The mark that moved the needle.'), 0)}
          ${wrappedRise(`<p class="w-lead-name">${escapeHtml(item.name)}</p>`, 1)}
          ${wrappedRise(
            `<p class="w-note"><span class="w-card-mark" style="--subject-color:${subjectColor}"></span>${escapeHtml(
              subjectName
            )}, ${wrappedLongDate(item.date)}</p>`,
            2
          )}
          ${wrappedRise(
            `<p class="w-big w-big--mid"><span data-count="${Math.abs(delta)}" data-decimals="1">${wrappedNumber(
              Math.abs(delta)
            )}</span><span class="w-unit">points ${lift ? 'of lift' : 'of drag'}</span></p>`,
            3
          )}
          ${wrappedRise(
            `<p class="w-line">${
              lift
                ? `Without it, ${escapeHtml(subjectName)} would sit at ${wrappedNumber(without)}% instead of ${wrappedNumber(
                    average
                  )}%.`
                : `It held ${escapeHtml(subjectName)} back: the average would be ${wrappedNumber(
                    without
                  )}% without it.`
            }</p>`,
            4
          )}
        </div>`,
    });
  }

  slides.push({
    id: 'run',
    label: 'Your longest run',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead('Your longest run.'), 0)}
        ${wrappedRise(
          `<p class="w-big w-big--mid"><span data-count="${stats.bestRun}" data-decimals="0">${stats.bestRun}</span><span class="w-unit">${
            stats.bestRun === 1 ? 'mark' : 'marks'
          } in a row</span></p>`,
          1
        )}
        ${wrappedRise(
          `<div class="w-ticks" role="img" aria-label="${stats.bestRun} marks in a row at 75 or above.">
            ${Array.from({ length: Math.min(stats.bestRun, 24) }, (_, index) => `<i class="is-fill" style="--i:${index}"></i>`).join('')}
            ${stats.bestRun > 24 ? '<span class="w-ticks-more">and more</span>' : ''}
          </div>`,
          2
        )}
        ${wrappedRise(`<p class="w-line">${wrappedRunSentence(stats)}</p>`, 3)}
      </div>`,
  });

  if (stats.targets.length) {
    const hits = stats.targets.filter((target) => target.hit).length;
    slides.push({
      id: 'targets',
      label: 'Your targets',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead(`You set ${stats.targets.length} ${stats.targets.length === 1 ? 'target' : 'targets'}.`), 0)}
          ${wrappedRise(
            `<ul class="w-targets">
              ${stats.targets
                .map(
                  (target) => `
                <li class="w-target">
                  <span class="w-target-name">${escapeHtml(target.name)}<span class="w-target-target">target ${wrappedNumber(
                    target.target,
                    0
                  )}%</span></span>
                  <span class="w-target-value">${wrappedNumber(target.average)}%</span>
                  <span class="w-target-state${target.hit ? ' is-hit' : ''}">${
                    target.hit ? 'Hit' : 'Chasing'
                  }</span>
                </li>`
                )
                .join('')}
            </ul>`,
            1
          )}
          ${wrappedRise(
            `<p class="w-line">${
              hits === stats.targets.length ? 'Every target met.' : `${hits} of ${stats.targets.length} met so far.`
            }</p>`,
            2
          )}
        </div>`,
    });
  }

  if (stats.subjectHours.length) {
    const maxYear = Math.max(...stats.subjectHours.map((subject) => subject.year), 1);
    slides.push({
      id: 'hours',
      label: 'Where the hours go',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead('Where the hours go.'), 0)}
          ${wrappedRise(
            `<p class="w-line">${stats.lessonsPerWeek} lessons a week${
              stats.busiestDay.name ? `, heaviest on ${escapeHtml(stats.busiestDay.name)}` : ''
            }. At 10 weeks a term and four terms, that is ${wrappedNumber(
              stats.totalYearHours,
              0
            )} hours in class this year.</p>`,
            1
          )}
          ${wrappedRise(
            `<table class="w-card-table w-hours">
              <caption class="w-sr">Teaching hours per subject in ${stats.year}</caption>
              <thead>
                <tr>
                  <th scope="col">Subject</th>
                  <th scope="col" class="w-right">A term</th>
                  <th scope="col" class="w-right">A year</th>
                </tr>
              </thead>
              <tbody>
                ${stats.subjectHours
                  .map(
                    (subject) => `
                  <tr>
                    <th scope="row">
                      <span class="w-hours-name"><span class="w-card-mark" style="--subject-color:${
                        safeColor(subject.color)
                      }"></span>${escapeHtml(subject.name)}</span>
                      <span class="w-hours-bar" style="--subject-color:${
                        safeColor(subject.color)
                      };--w:${((subject.year / maxYear) * 100).toFixed(1)}%"><i></i></span>
                    </th>
                    <td class="w-right">${wrappedNumber(subject.term, 0)} h</td>
                    <td class="w-right">${wrappedNumber(subject.year, 0)} h</td>
                  </tr>`
                  )
                  .join('')}
                <tr class="w-hours-total">
                  <th scope="row">All subjects</th>
                  <td class="w-right">${wrappedNumber(stats.totalTermHours, 0)} h</td>
                  <td class="w-right">${wrappedNumber(stats.totalYearHours, 0)} h</td>
                </tr>
              </tbody>
            </table>`,
            2
          )}
        </div>`,
    });
  }

  if (stats.next) {
    const days = Math.max(0, Math.round((dateStringValue(stats.next.date) - todayValue) / 86400000));
    slides.push({
      id: 'ahead',
      label: 'Still to come',
      html: `
        <div class="w-frame">
          ${wrappedRise(wrappedHead('Still to come.'), 0)}
          ${wrappedRise(`<p class="w-lead-name">${escapeHtml(stats.next.name)}</p>`, 1)}
          ${wrappedRise(
            `<p class="w-big w-big--mid"><span data-count="${days}" data-decimals="0">${days}</span><span class="w-unit">${
              days === 1 ? 'day away' : 'days away'
            }</span></p>`,
            2
          )}
          ${wrappedRise(
            `<p class="w-line">${escapeHtml(stats.next.subjectName)}, ${wrappedLongDate(stats.next.date)}. ${
              stats.ahead.length
            } ${stats.ahead.length === 1 ? 'assessment is' : 'assessments are'} still on the calendar this year.</p>`,
            3
          )}
        </div>`,
    });
  }

  const badges = earnedInYear(achievementBook(state.data), stats.year);
  if (badges.length) {
    const highlights = badges.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
    slides.push({
      id: 'achievements',
      label: 'Achievements',
      html: `<div class="w-frame">
        ${wrappedRise(wrappedHead(`Badges you earned in ${stats.year}`), 0)}
        ${wrappedRise(`<p class="w-big">${badges.length}</p>`, 1)}
        ${wrappedRise(`<div class="wrapped-badges">${highlights.map((b, index) => `<div style="--badge:${index}">${achievementIcon(b)}${b.name}</div>`).join('')}</div>`, 2)}
      </div>`,
    });
  }

  slides.push({
    id: 'card',
    label: 'Your report card',
    html: `
      <div class="w-frame w-frame--card">
        ${wrappedRise(
          `<div class="w-card">
            <div class="w-card-head">
              <div>
                <p class="w-card-title">Sapphire Wrapped</p>
                <p class="w-card-name">${escapeHtml(stats.name || 'Your year')}</p>
              </div>
              <span class="w-sticker w-sticker--small">${stats.year}</span>
            </div>
            <table class="w-card-table">
              <caption class="w-sr">Subject averages for ${stats.year}</caption>
              <thead>
                <tr>
                  <th scope="col">Subject</th>
                  <th scope="col" class="w-right">Marks</th>
                  <th scope="col" class="w-right">Average</th>
                  <th scope="col" class="w-right">Grade</th>
                </tr>
              </thead>
              <tbody>
                ${stats.subjectRows
                  .map(
                    (subject) => `
                  <tr>
                    <th scope="row"><span class="w-card-mark" style="--subject-color:${safeColor(subject.color)}" aria-hidden="true"></span>${escapeHtml(
                      subject.name
                    )}</th>
                    <td class="w-right">${subject.count}</td>
                    <td class="w-right w-tabular">${wrappedNumber(subject.average)}%</td>
                    <td class="w-right">${escapeHtml(subject.grade || '--')}</td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
            <div class="w-card-foot">
              <div>
                <span class="w-card-overall">${wrappedNumber(stats.overall)}%</span>
                <span class="w-card-overall-label">weighted average</span>
              </div>
              <span class="w-stamp w-stamp--small" data-grade="${wrappedGradeBand(stats.grade)}">${escapeHtml(stats.grade || '--')}</span>
            </div>
          </div>`,
          0
        )}
        ${wrappedRise(
          `<div class="w-actions w-actions--card">
            <button class="w-btn w-btn--primary" type="button" data-wrapped="save">Save the card</button>
            <button class="w-btn" type="button" data-wrapped="copy">Copy summary</button>
            <button class="w-btn" type="button" data-wrapped="restart">Read it again</button>
          </div>`,
          1
        )}
        <p class="w-status" role="status" aria-live="polite"></p>
      </div>`,
  });

  return slides;
}

function wrappedEmptySlide(year) {
  return {
    id: 'empty',
    label: 'Nothing logged yet',
    html: `
      <div class="w-frame">
        ${wrappedRise(wrappedHead(`No marks logged for ${year}.`), 0)}
        ${wrappedRise(
          `<p class="w-line">Log a few assessments and this deck fills itself in from your own marks.</p>`,
          1
        )}
        ${wrappedRise(
          `<div class="w-actions">
            <button class="w-btn w-btn--primary" type="button" data-wrapped="close">Back to the app</button>
          </div>`,
          2
        )}
      </div>`,
  };
}

function ensureWrappedRoot() {
  if (wrappedUi.root) return wrappedUi.root;
  const root = document.createElement('div');
  root.className = 'wrapped';
  root.id = 'wrapped';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Sapphire Wrapped');
  root.innerHTML = `
    <div class="w-stage" id="wrapped-stage" tabindex="-1">
      <div class="w-track" id="wrapped-track"></div>
    </div>
    <div class="w-chrome">
      <div class="w-progress" id="wrapped-progress" role="group" aria-label="Slides"></div>
      <button class="w-close" type="button" data-wrapped="close" aria-label="Close Wrapped">
        <i class="ph ph-x" aria-hidden="true"></i>
      </button>
      <button class="w-motion" type="button" data-wrapped="motion" aria-label="Motion" aria-pressed="true"></button>
      <div class="w-nav">
        <span class="w-position" aria-live="polite" aria-atomic="true"></span>
        <button class="w-nav-btn" type="button" data-wrapped="prev" aria-label="Previous slide">
          <i class="ph ph-arrow-left" aria-hidden="true"></i>
        </button>
        <button class="w-nav-btn" type="button" data-wrapped="next" aria-label="Next slide">
          <i class="ph ph-arrow-right" aria-hidden="true"></i>
        </button>
      </div>
    </div>`;
  document.body.appendChild(root);
  wrappedUi.root = root;
  wrappedUi.track = root.querySelector('#wrapped-track');
  return root;
}

function renderWrappedDeck(startIndex = 0) {
  const root = wrappedUi.root;
  if (!root) return;
  const stats = wrappedUi.stats;
  const slides = stats ? buildWrappedSlides(stats) : [wrappedEmptySlide(wrappedTargetYear())];
  wrappedUi.slides = slides;
  const spotlight = new Set(['cover', 'average', 'top', 'best', 'achievements']);
  const lights = `<div class="w-rig" aria-hidden="true">
    <div class="w-beam"></div><div class="w-beam w-beam--right"></div>
    <div class="w-dust"></div><div class="w-pool"></div>
    <div class="w-cue"><i></i><i></i><i></i></div>
  </div>`;
  wrappedUi.track.innerHTML = slides.map(slide => `
    <section class="w-slide${spotlight.has(slide.id) ? ' w-spotlit' : ''}" data-slide="${slide.id}" aria-label="${escapeHtml(slide.label)}">
      ${spotlight.has(slide.id) ? lights : ''}
      <div class="w-page">${slide.html}</div>
    </section>`).join('');
  root.querySelector('#wrapped-progress').innerHTML = slides
    .map(
      (slide, index) => `
      <button class="w-seg" type="button" data-wrapped="go" data-index="${index}" aria-label="Go to slide ${index + 1} of ${
        slides.length
      }: ${escapeHtml(slide.label)}"><i aria-hidden="true"></i></button>`
    )
    .join('');
  goToWrappedSlide(startIndex, { instant: true });
}

function goToWrappedSlide(index, options = {}) {
  const slides = wrappedUi.slides;
  if (!slides.length) return;
  const target = clamp(index, 0, slides.length - 1);
  const previous = wrappedUi.index;
  const changed = target !== previous || options.instant;
  wrappedUi.index = target;
  if (changed) wrappedUi.animToken += 1;

  // A jump across the deck shouldn't flash every intervening scene.
  const jump = options.instant || Math.abs(target - previous) > 1;
  if (jump) wrappedUi.track.classList.add('is-instant');
  wrappedUi.track.style.transform = `translate3d(${-target * 100}%, 0, 0)`;
  if (jump) {
    // Force a reflow so the instant jump is not animated on the next frame.
    void wrappedUi.track.offsetWidth;
    wrappedUi.track.classList.remove('is-instant');
  }

  const nodes = wrappedUi.track.querySelectorAll('.w-slide');
  nodes.forEach((node, nodeIndex) => {
    const current = nodeIndex === target;
    node.classList.toggle('is-current', current);
    node.toggleAttribute('inert', !current);
    if (current && changed) node.querySelector('.w-page').scrollTop = 0;
  });

  wrappedUi.root.querySelectorAll('.w-seg').forEach((segment, segmentIndex) => {
    const current = segmentIndex === target;
    segment.classList.toggle('is-done', segmentIndex < target);
    segment.classList.toggle('is-current', current);
    if (current) segment.setAttribute('aria-current', 'step');
    else segment.removeAttribute('aria-current');
  });

  wrappedUi.root.classList.toggle('on-stage', nodes[target].classList.contains('w-spotlit'));
  wrappedUi.root.querySelector('.w-position').textContent = `${target + 1} / ${slides.length}`;
  const prev = wrappedUi.root.querySelector('.w-nav [data-wrapped="prev"]');
  const next = wrappedUi.root.querySelector('.w-nav [data-wrapped="next"]');
  if (prev) prev.disabled = target === 0;
  if (next) next.disabled = target === slides.length - 1;

  if (changed) {
    // A slide action can become inert (or a navigation button disabled) under focus.
    // Keep the next Tab inside Wrapped, not on the gradebook behind it.
    if (document.activeElement.closest('[inert], :disabled') || document.activeElement === document.body) {
      wrappedUi.root.querySelector('#wrapped-stage').focus({ preventScroll: true });
    }
    animateWrappedNumbers(nodes[target]);
  }
}

function updateWrappedMotion() {
  const still = wrappedReducedMotion();
  const root = wrappedUi.root;
  root.classList.toggle('is-still', still);
  const button = root.querySelector('.w-motion');
  button.setAttribute('aria-pressed', String(!still));
  button.innerHTML = `${iconHtml(still ? 'lucide:play' : 'lucide:pause', '')} Motion ${still ? 'off' : 'on'}`;
  if (still && wrappedUi.open) {
    wrappedUi.animToken++;
    animateWrappedNumbers(root.querySelector('.is-current.w-slide'));
  }
}

function animateWrappedNumbers(slide) {
  if (!slide) return;
  const numbers = slide.querySelectorAll('[data-count]');
  if (!numbers.length) return;
  const token = wrappedUi.animToken;
  numbers.forEach((element) => {
    const target = parseFloat(element.dataset.count);
    const decimals = Number(element.dataset.decimals || 0);
    if (!Number.isFinite(target)) return;
    if (wrappedReducedMotion()) {
      element.textContent = wrappedNumber(target, decimals);
      return;
    }
    const duration = 1150;
    const started = performance.now() + 180;
    element.textContent = '0';
    const step = (now) => {
      if (token !== wrappedUi.animToken) return;
      const progress = Math.min(1, Math.max(0, (now - started) / duration));
      const eased = 1 - Math.pow(1 - progress, 4);
      element.textContent = (target * eased).toFixed(decimals);
      if (progress < 1) requestAnimationFrame(step);
      else element.textContent = wrappedNumber(target, decimals);
    };
    requestAnimationFrame(step);
  });
}

function openWrapped(options = {}) {
  const root = ensureWrappedRoot();
  const year = wrappedTargetYear(options.year);
  setWrappedYear(year);
  const stats = buildWrappedStats(year);
  wrappedUi.stats = stats;
  if (!wrappedUi.open) wrappedUi.lastFocus = document.activeElement;
  updateWrappedMotion();
  wrappedUi.open = true;
  wrappedUi.index = 0;
  root.hidden = false;
  root.classList.add('is-open');
  document.body.classList.add('modal-open');
  renderWrappedDeck(Math.max(0, (options.slide || 1) - 1));
  const stage = root.querySelector('#wrapped-stage');
  if (stage) stage.focus({ preventScroll: true });
}

function setWrappedYear(year) {
  if (Number.isFinite(year)) safeSetItem(WRAPPED_YEAR_KEY, String(year));
}

function closeWrapped() {
  if (!wrappedUi.open) return;
  wrappedUi.open = false;
  wrappedUi.drag = null;
  wrappedUi.track.classList.remove('is-dragging');
  const root = wrappedUi.root;
  if (!root) return;
  root.classList.remove('is-open');
  document.body.classList.remove('modal-open');
  wrappedUi.animToken += 1;
  const hide = () => {
    if (!wrappedUi.open) root.hidden = true;
  };
  if (wrappedReducedMotion()) hide();
  else setTimeout(hide, 240);
  if (wrappedUi.lastFocus && typeof wrappedUi.lastFocus.focus === 'function') {
    wrappedUi.lastFocus.focus({ preventScroll: true });
  }
}

function wrappedSummaryText(stats) {
  if (!stats) return '';
  const lines = [
    `Sapphire Wrapped ${stats.year}`,
    `${wrappedNumber(stats.overall)}% weighted average across ${stats.marks} marks and ${stats.subjectCount} subjects`,
    `Top subject: ${stats.subjectRows[0].name} at ${wrappedNumber(stats.subjectRows[0].average)}%`,
    `Best mark: ${stats.best.name} (${stats.best.subjectName}) at ${wrappedNumber(stats.best.pct)}%`,
  ];
  if (stats.bestRun > 1) lines.push(`Longest run at 75 or above: ${stats.bestRun} marks in a row`);
  return lines.join('\n');
}

async function copyWrappedSummary() {
  const text = wrappedSummaryText(wrappedUi.stats);
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch (copyError) {
      copied = false;
    }
    field.remove();
    return copied;
  }
}

function wrappedCardCanvas(stats) {
  const width = 1080;
  const height = 1350;
  const pad = 80;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;

  const styles = getComputedStyle(wrappedUi.root || document.body);
  const token = (name, fallback) => wrappedCanvasColor(styles.getPropertyValue(name).trim()) || fallback;
  const paper = token('--bg-secondary', '#ffffff');
  const ink = token('--text-primary', '#171717');
  const muted = token('--text-secondary', '#5e5e5e');
  const rule = token('--card-border', '#e6e6e6');
  const accent = token('--accent', '#0a84ff');
  const onAccent = token('--text-on-accent', '#ffffff');
  const display = '"Space Grotesk", sans-serif';
  const columns = { marks: width - pad - 320, average: width - pad - 190, grade: width - pad };

  context.fillStyle = paper;
  context.fillRect(0, 0, width, height);

  context.fillStyle = ink;
  context.font = `600 32px ${display}`;
  context.fillText('Sapphire Wrapped', pad, 116);

  context.font = `600 150px ${display}`;
  context.fillText(String(stats.year), pad - 4, 268);

  context.fillStyle = muted;
  context.font = `500 40px ${display}`;
  context.fillText(stats.name || 'Your year', pad, 330);

  // Grade sticker, the one loud mark on the sheet.
  context.save();
  context.translate(width - pad - 96, 224);
  context.rotate(-0.09);
  context.fillStyle = accent;
  context.beginPath();
  context.arc(0, 0, 108, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = onAccent;
  context.font = `600 88px ${display}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(String(stats.grade || '--'), 0, 4);
  context.restore();

  const rows = stats.subjectRows.slice(0, 10);
  const tableTop = 452;
  const footerTop = height - 300;
  const rowHeight = Math.min(82, Math.floor((footerTop - tableTop - 48) / Math.max(rows.length, 1)));

  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillStyle = muted;
  context.font = `500 27px ${display}`;
  context.fillText('Subject', pad, tableTop);
  context.textAlign = 'right';
  context.fillText('Marks', columns.marks, tableTop);
  context.fillText('Average', columns.average, tableTop);
  context.fillText('Grade', columns.grade, tableTop);
  context.fillStyle = ink;
  context.fillRect(pad, tableTop + 22, width - pad * 2, 2);

  let y = tableTop + 22 + rowHeight;
  rows.forEach((subject) => {
    const baseline = y - 14;
    context.textAlign = 'left';
    context.fillStyle = subject.color || ink;
    context.beginPath();
    context.arc(pad + 5, baseline - 10, 5, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = ink;
    context.font = `600 ${Math.min(36, rowHeight - 22)}px ${display}`;
    context.fillText(String(subject.name).slice(0, 24), pad + 24, baseline);
    context.font = `500 ${Math.min(34, rowHeight - 24)}px ${display}`;
    context.textAlign = 'right';
    context.fillText(String(subject.count), columns.marks, baseline);
    context.fillText(`${wrappedNumber(subject.average)}%`, columns.average, baseline);
    context.fillText(String(subject.grade || '--'), columns.grade, baseline);
    context.strokeStyle = rule;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(pad, y);
    context.lineTo(width - pad, y);
    context.stroke();
    y += rowHeight;
  });

  context.textAlign = 'left';
  context.fillStyle = ink;
  context.font = `600 96px ${display}`;
  context.fillText(`${wrappedNumber(stats.overall)}%`, pad, height - 190);
  context.fillStyle = muted;
  context.font = `500 30px ${display}`;
  context.fillText('weighted average', pad, height - 148);

  context.fillStyle = muted;
  context.font = `500 26px ${display}`;
  context.fillText(
    `${stats.marks} marks across ${stats.subjectCount} subjects. Best mark ${wrappedNumber(stats.best.pct)}%.`,
    pad,
    height - 88
  );
  context.fillStyle = ink;
  context.font = `600 26px ${display}`;
  context.fillText('sapphire.neonxsl.dev', pad, height - 48);

  return canvas;
}

function saveWrappedCard() {
  const stats = wrappedUi.stats;
  if (!stats) return;
  const status = wrappedUi.root?.querySelector('.w-status');
  const draw = () => {
    const canvas = wrappedCardCanvas(stats);
    if (!canvas) {
      if (status) status.textContent = 'This browser could not draw the card.';
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        if (status) status.textContent = 'The card could not be saved.';
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `sapphire-wrapped-${stats.year}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      if (status) status.textContent = 'Card saved as a PNG.';
    }, 'image/png');
  };
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(draw).catch(draw);
  } else {
    draw();
  }
}

function wrappedFocusable(root) {
  return [...root.querySelectorAll('button:not([disabled]), [href], input, select, textarea')].filter(
    (element) => !element.closest('[inert]') && element.offsetParent !== null
  );
}

function onWrappedKeydown(event) {
  if (!wrappedUi.open) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeWrapped();
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    wrappedUi.track.querySelector('.is-current .w-page').scrollTop += event.key === 'ArrowDown' ? 80 : -80;
    return;
  }
  if (event.key === 'ArrowRight' || event.key === 'PageDown' || (event.key === ' ' && !event.target.closest('button'))) {
    event.preventDefault();
    goToWrappedSlide(wrappedUi.index + 1);
    return;
  }
  if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
    event.preventDefault();
    goToWrappedSlide(wrappedUi.index - 1);
    return;
  }
  if (event.key === 'Home') {
    event.preventDefault();
    goToWrappedSlide(0);
    return;
  }
  if (event.key === 'End') {
    event.preventDefault();
    goToWrappedSlide(wrappedUi.slides.length - 1);
    return;
  }
  if (event.key === 'Tab') {
    const focusable = wrappedFocusable(wrappedUi.root);
    if (!focusable.length) return;
    const firstItem = focusable[0];
    const lastItem = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === firstItem || document.activeElement.id === 'wrapped-stage')) {
      event.preventDefault();
      lastItem.focus();
    } else if (!event.shiftKey && document.activeElement === lastItem) {
      event.preventDefault();
      firstItem.focus();
    }
  }
}

function onWrappedPointerDown(event) {
  if (!wrappedUi.open) return;
  if (event.target.closest('button, a, input, select, textarea')) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  wrappedUi.drag = {
    x: event.clientX,
    y: event.clientY,
    dx: 0,
    horizontal: event.pointerType === 'mouse',
    moved: false,
  };
}

function onWrappedPointerMove(event) {
  const drag = wrappedUi.drag;
  if (!drag || !wrappedUi.open) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (!drag.horizontal && Math.abs(dx) > Math.abs(dy) + 6 && Math.abs(dx) > 10) {
    drag.horizontal = true;
  }
  if (!drag.horizontal) return;
  const atStart = wrappedUi.index === 0 && dx > 0;
  const atEnd = wrappedUi.index === wrappedUi.slides.length - 1 && dx < 0;
  drag.dx = dx;
  drag.moved = true;
  const offset = atStart || atEnd ? dx / 3 : dx;
  wrappedUi.track.classList.add('is-dragging');
  wrappedUi.track.style.transform = `translate3d(calc(${-wrappedUi.index * 100}% + ${offset}px), 0, 0)`;
}

function onWrappedPointerUp() {
  const drag = wrappedUi.drag;
  wrappedUi.drag = null;
  if (!drag || !wrappedUi.open) return;
  wrappedUi.track.classList.remove('is-dragging');
  if (!drag.horizontal) return;
  const threshold = Math.min(120, Math.max(48, window.innerWidth * 0.08));
  if (drag.dx <= -threshold) goToWrappedSlide(wrappedUi.index + 1);
  else if (drag.dx >= threshold) goToWrappedSlide(wrappedUi.index - 1);
  else wrappedUi.track.style.transform = `translate3d(${-wrappedUi.index * 100}%, 0, 0)`;
}

function onWrappedTrackClick(event) {
  const action = event.target.closest('[data-wrapped]');
  if (!action) return;
  const kind = action.dataset.wrapped;
  if (kind === 'motion') {
    wrappedUi.motionOff = !wrappedUi.motionOff;
    updateWrappedMotion();
  } else if (kind === 'close') {
    closeWrapped();
  } else if (kind === 'next') {
    goToWrappedSlide(wrappedUi.index + 1);
  } else if (kind === 'prev') {
    goToWrappedSlide(wrappedUi.index - 1);
  } else if (kind === 'go') {
    goToWrappedSlide(Number(action.dataset.index));
  } else if (kind === 'card') {
    goToWrappedSlide(wrappedUi.slides.length - 1);
  } else if (kind === 'restart') {
    goToWrappedSlide(0);
  } else if (kind === 'year') {
    openWrapped({ year: Number(action.dataset.year) });
  } else if (kind === 'save') {
    saveWrappedCard();
  } else if (kind === 'copy') {
    copyWrappedSummary().then((copied) => {
      const status = wrappedUi.root?.querySelector('.w-status');
      if (status) status.textContent = copied ? 'Summary copied to your clipboard.' : 'Could not copy. Select the card and try again.';
    });
  }
}

function updateWrappedEntry() {
  const button = document.getElementById('wrapped-open');
  if (!button) return;
  const healthy = wrappedYears().length > 0;
  button.hidden = !healthy;
}

function bindWrappedEvents() {
  const button = document.getElementById('wrapped-open');
  if (button) {
    button.addEventListener('click', () => openWrapped());
  }
  updateWrappedEntry();

  const root = ensureWrappedRoot();
  if (!wrappedUi.deckBound) {
    wrappedUi.deckBound = true;
    root.addEventListener('click', onWrappedTrackClick);
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', updateWrappedMotion);
    const stage = root.querySelector('#wrapped-stage');
    stage.addEventListener('pointerdown', onWrappedPointerDown);
    stage.addEventListener('pointermove', onWrappedPointerMove);
    stage.addEventListener('pointerup', onWrappedPointerUp);
    stage.addEventListener('pointercancel', onWrappedPointerUp);
    document.addEventListener('keydown', onWrappedKeydown);
  }

  const params = new URLSearchParams(window.location.search);
  if (params.has('wrapped')) {
    const requested = Number.parseInt(params.get('wrapped'), 10);
    window.setTimeout(() => {
      openWrapped({ slide: Number.isFinite(requested) && requested > 0 ? requested : 1 });
    }, 260);
  }
}
