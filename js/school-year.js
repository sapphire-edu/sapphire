const sydneyTime = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function schoolClock(instant = new Date()) {
  const parts = Object.fromEntries(sydneyTime.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function schoolDate(date = schoolClock()) {
  return dateKeyFromParts(date.getFullYear(), date.getMonth(), date.getDate());
}

function yearSubjects(data, year) {
  return Number(year) === data.schoolYear ? data.subjects : data.otherYears[year] || [];
}

function emptyCourse(subject) {
  return { ...subject, assessments: [], upcoming: [], target: null };
}

function partitionSchoolYears(data) {
  for (const subject of data.subjects) {
    for (const field of ['assessments', 'upcoming']) {
      subject[field] = (subject[field] || []).filter((item) => {
        const year = Number(/^(\d{4})-/.exec(item.date)?.[1]);
        if (!year || year === data.schoolYear || (field === 'upcoming' && year > data.schoolYear)) return true;
        const courses = data.otherYears[year] ??= [];
        let course = courses.find((other) => other.id === subject.id);
        if (!course) {
          course = emptyCourse(subject);
          courses.push(course);
        }
        course[field].push(item);
        return false;
      });
    }
  }
}

function normalizeSchoolYears(parsed) {
  const date = schoolDate();
  const current = Number(date.slice(0, 4));
  const saved = Number.isInteger(parsed.schoolYear) ? parsed.schoolYear : Math.min(current, 2026);
  const data = {
    schoolYear: saved,
    reviewedYear: parsed.reviewedYear === 2027 ? 2027 : null,
    subjects: normalizeSubjects(Array.isArray(parsed.subjects) ? parsed.subjects : [], saved === current ? date : `${saved}-12-31`),
    otherYears: {},
  };
  for (const [year, courses] of Object.entries(parsed.otherYears || {})) {
    if (/^\d{4}$/.test(year) && Array.isArray(courses) && Number(year) !== saved) {
      data.otherYears[year] = normalizeSubjects(courses, `${year}-12-31`);
    }
  }
  partitionSchoolYears(data);
  if (saved !== current) {
    const previous = data.subjects;
    const next = data.otherYears[current] || [];
    delete data.otherYears[current];
    if (previous.length) data.otherYears[saved] = previous;
    data.schoolYear = current;
    data.subjects = next;
    for (const course of previous) {
      const pending = course.upcoming.filter((item) => item.date >= `${current}-01-01`);
      course.upcoming = course.upcoming.filter((item) => !pending.includes(item));
      let target = next.find((subject) => subject.id === course.id);
      if (!target && (data.reviewedYear !== current || pending.length)) {
        target = emptyCourse(course);
        next.push(target);
      }
      if (target) target.upcoming.push(...pending);
    }
    partitionSchoolYears(data);
  }
  return data;
}

function mergeGradebooks(local, remote, preferRemote) {
  const importing = preferRemote === undefined;
  const primary = preferRemote ? remote : local;
  const secondary = preferRemote ? local : remote;
  const reviewedYear = importing ? local.reviewedYear : primary.reviewedYear || secondary.reviewedYear;
  const mergeYear = (year) => {
    const first = yearSubjects(primary, year);
    const second = yearSubjects(secondary, year);
    const reviewed = !importing && Number(year) === reviewedYear;
    const keepEntries = (course) => course.assessments.length || course.upcoming.length;
    const olderRoster = reviewed && primary.reviewedYear !== reviewedYear;
    const subjects = olderRoster ? first.filter(keepEntries) : first;
    const incoming = reviewed && !olderRoster ? second.filter(keepEntries) : second;
    return mergeSubjects(subjects, incoming, { importing });
  };
  const otherYears = {};
  for (const year of new Set([...Object.keys(local.otherYears), ...Object.keys(remote.otherYears)])) {
    otherYears[year] = mergeYear(year);
  }
  return {
    ...local, reviewedYear, otherYears, subjects: mergeYear(local.schoolYear),
    timetable: mergeTimetableData(local.timetable, remote.timetable),
  };
}

function nextCourses(data) {
  if (data.schoolYear === 2027) return data.subjects;
  const courses = [...yearSubjects(data, 2027)];
  for (const subject of data.subjects) {
    if (!courses.some((course) => course.id === subject.id)) courses.push(emptyCourse(subject));
  }
  return courses;
}

function renderYearReview() {
  const data = state.data;
  const review = document.getElementById('year-review');
  review.hidden = today < '2026-12-18' || today > '2027-02-28';
  if (review.hidden) return;
  review.querySelector('summary span').textContent = data.reviewedYear === 2027
    ? 'Subjects saved. Review again' : 'Review subjects and electives';
  const courses = nextCourses(data);
  const selected = yearSubjects(data, 2027);
  document.getElementById('year-form').innerHTML = `
    <p>${data.schoolYear === 2026 ? 'Your new subjects start on 1 January. ' : ''}Your 2026 marks stay in Analytics.</p>
    <div class="year-options">${courses.map((course) => {
      const locked = course.assessments.length || course.upcoming.length ||
        data.subjects.find((s) => s.id === course.id)?.upcoming.some((item) => item.date >= '2027-01-01');
      const checked = locked || data.reviewedYear !== 2027 || selected.includes(course);
      return `<label><input type="checkbox" name="keep" value="${escapeAttr(course.id)}"
        ${checked ? 'checked' : ''} ${locked ? 'disabled' : ''}>${escapeHtml(course.name)}${locked ? ' (has entries)' : ''}</label>`;
    }).join('')}</div>
    <label>New subjects or electives<input name="add" placeholder="Physics, Music" maxlength="300"></label>
    <button type="submit" class="primary-button">Save 2027 subjects</button>
    <span role="status"></span>`;
}

function saveYearReview(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = state.data;
  const keep = new Set([...form.querySelectorAll('input:checked')].map((input) => input.value));
  const courses = nextCourses(data).filter((course) => keep.has(course.id) || course.assessments.length || course.upcoming.length);
  for (const name of form.elements.add.value.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!courses.some((course) => normalizeSubjectNameKey(course.name) === normalizeSubjectNameKey(name))) {
      courses.push(emptyCourse({ id: cryptoRandomId(), name, color: palette[courses.length % palette.length], icon: resolveSubjectIcon('', name) }));
    }
  }
  if (!courses.length) {
    form.querySelector('[role="status"]').textContent = 'Choose or add at least one subject.';
    return;
  }
  if (data.schoolYear === 2027) data.subjects = courses;
  else data.otherYears[2027] = courses;
  data.reviewedYear = 2027;
  saveData(data);
  document.getElementById('year-review').open = false;
  render();
}

function previousCourse(data, subject) {
  return yearSubjects(data, data.schoolYear - 1).find((course) =>
    course.id === subject.id && normalizeSubjectNameKey(course.name) === normalizeSubjectNameKey(subject.name)
  );
}

function yearDelta(value, unit = ' pp') {
  if (!Number.isFinite(value)) return '';
  const rounded = Number(value.toFixed(1));
  const dir = rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat';
  const icon = dir === 'flat' ? 'minus' : `trending-${dir}`;
  return `<span class="year-delta" data-dir="${dir}">${iconHtml(`lucide:${icon}`, '')}${rounded > 0 ? '+' : ''}${rounded}${unit}</span>`;
}

function difference(current, previous) {
  return Number.isFinite(current) && Number.isFinite(previous) ? current - previous : null;
}

function compareYears(data, date, subject = null) {
  const current = subject ? subject.assessments : getAllAssessments(data.subjects);
  const previous = subject ? previousCourse(data, subject)?.assessments || [] : getAllAssessments(yearSubjects(data, data.schoolYear - 1));
  const throughToday = (item) => normalizeDateKey(item.date) && item.date.slice(5) <= date.slice(5);
  const baseline = weightedAverage(previous);
  return {
    period: difference(weightedAverage(current.filter(throughToday)), weightedAverage(previous.filter(throughToday))),
    overall: difference(weightedAverage(current), baseline),
    previousGrade: getLetterGrade(baseline),
    baseline,
  };
}

function subjectYearHint(subject) {
  const { baseline, previousGrade, period, overall } = compareYears(state.data, today, subject);
  if (overall === null) return '';
  const prior = state.data.schoolYear - 1;
  const detail = `${prior}: ${baseline.toFixed(1)}% (${previousGrade})` +
    (period === null ? '' : `. Same time last year: ${period > 0 ? '+' : ''}${period.toFixed(1)} pp`);
  return `<span class="year-hint" title="${detail}">${yearDelta(overall)}<span>vs ${prior}</span></span>`;
}

function periodCourses(courses, range, date) {
  const marked = courses.filter((course) => course.assessments.some((item) => item.total > 0));
  const plans = range.startsWith('term') ? termPlansBySubject(marked) : null;
  return courses.map((course) => {
    const plan = plans?.get(course.id);
    const placed = plan && assignMarksToTerms(course, plan);
    const assessments = course.assessments.filter((item) => {
      if (!(item.total > 0)) return false;
      if (range === 'all') return true;
      if (range === 'same') return normalizeDateKey(item.date) && item.date.slice(5) <= date.slice(5);
      return placed?.get(item.id)?.term === Number(range.slice(-1)) - 1;
    });
    return { ...course, assessments };
  });
}

function yearMetrics(courses) {
  const marks = courses.flatMap((course) => course.assessments);
  const scores = marks.map((item) => item.score / item.total * 100).sort((a, b) => a - b);
  const count = scores.length;
  const middle = Math.floor(count / 2);
  return {
    average: weightedAverage(marks),
    best: count ? scores[count - 1] : null,
    median: count ? (scores[middle] + scores[Math.floor((count - 1) / 2)]) / 2 : null,
    high: count ? scores.filter((score) => score >= 85).length / count * 100 : null,
    count,
  };
}

function comparisonRow(label, previous, current, options = {}) {
  const change = difference(current, previous);
  const format = (value) => value === null ? '—' : options.count ? value : `${Number(value.toFixed(1))}%`;
  const direction = change === null || Math.abs(change) < 0.05 ? 'flat' : change > 0 ? 'up' : 'down';
  const meter = options.subject && change !== null ? `
    <span aria-hidden="true" class="year-meter" data-dir="${direction}">
      <span style="width:${clamp(current, 0, 100)}%"></span><i style="left:${clamp(previous, 0, 100)}%"></i>
    </span>` : '';
  const delta = options.count ? current - previous : yearDelta(change);
  return `<tr>
    <th scope="row">${label}${meter}</th>
    <td>${format(previous)}</td><td>${format(current)}</td>
    <td>${options.count ? `${delta > 0 ? '+' : ''}${delta}` : delta || options.missing || '—'}</td>
  </tr>`;
}

function comparisonTable(data, range, date) {
  const year = data.schoolYear;
  const current = periodCourses(data.subjects, range, date);
  const previous = periodCourses(yearSubjects(data, year - 1), range, date);
  const before = yearMetrics(previous);
  const after = yearMetrics(current);
  const rows = current.map((course) => {
    const match = previousCourse(data, course);
    const past = match && previous.find((other) => other.id === match.id);
    const left = past ? weightedAverage(past.assessments) : null;
    const right = weightedAverage(course.assessments);
    return { course, left, right, change: difference(right, left), isNew: !match };
  });
  const ranked = rows.filter((row) => row.change !== null).sort((a, b) => b.change - a.change);
  const lift = ranked.find((row) => row.change >= 0.05);
  const fall = ranked.slice().reverse().find((row) => row.change <= -0.05);
  const highlights = [
    lift && `<span>Biggest gain: <b>${escapeHtml(lift.course.name)}</b> ${yearDelta(lift.change)}</span>`,
    fall && `<span>Biggest drop: <b>${escapeHtml(fall.course.name)}</b> ${yearDelta(fall.change)}</span>`,
  ].filter(Boolean);
  const header = (title) => `<tr><th scope="col">${title}</th><th scope="col">${year - 1}</th><th scope="col">${year}</th><th scope="col">Change</th></tr>`;
  const summary = range === 'same' ? `Through ${formatDate(date)} in both years` : range === 'all' ? 'All recorded marks in each year' : 'Terms follow the By term table';
  return `<p class="year-caption">${summary}. Changes in percentage points (pp).</p>
    ${highlights.length ? `<div class="year-highlights">${highlights.join('')}</div>` : ''}
    <div class="year-tables">
    <table class="year-table" aria-label="Year comparison">
      <thead>${header('Results')}</thead>
      <tbody>
        ${comparisonRow('Weighted average', before.average, after.average)}
        ${comparisonRow('Median mark', before.median, after.median)}
        ${comparisonRow('Best mark', before.best, after.best)}
        ${comparisonRow('A range (85%+)', before.high, after.high)}
        ${comparisonRow('Marks recorded', before.count, after.count, { count: true })}
      </tbody>
    </table>
    ${rows.length ? `<table class="year-table" aria-label="Subject averages">
      <thead>${header('Subjects')}</thead>
      <tbody>${rows.map(({ course, left, right, isNew }) => comparisonRow(
        `<button type="button" data-action="open-subject" data-id="${escapeAttr(course.id)}">${subjectMarkHtml(course.icon, course.name, course.color)}${escapeHtml(course.name)}</button>`,
        left, right, { subject: true, missing: isNew ? 'New' : '—' }
      )).join('')}</tbody>
    </table>` : ''}
    </div>
    ${!after.count || !before.count ? `<p class="year-caption">No marks for this period in ${!after.count ? year : year - 1}. Try another period or add a mark.</p>` : ''}
    <p class="year-caption">${ranked.length ? `The line marks your ${year - 1} average. ` : ''}Overall results include all subjects, even if your electives changed.</p>`;
}

function yearHistoryHtml(year, courses) {
  const average = weightedAverage(getAllAssessments(courses));
  return `<details class="year-archive">
    <summary>${iconHtml('lucide:book-open', '')}${year} subjects and marks${average === null ? '' : ` (${average.toFixed(1)}%)`}${iconHtml('lucide:chevron-down', '')}</summary>
    ${courses.map((course) => `<div class="year-course"><strong>${escapeHtml(course.name)}</strong>
      ${course.assessments.map((item) => `<div>${escapeHtml(formatDate(item.date))} — ${escapeHtml(item.name)}: ${item.score}/${item.total}${item.weight == null ? '' : ` (${escapeHtml(String(item.weight))}% weight)`}</div>`).join('')}
      ${course.upcoming.map((item) => `<div>${escapeHtml(formatDate(item.date))} — ${escapeHtml(item.name)}</div>`).join('')}</div>`).join('')}
  </details>`;
}

function renderSchoolYear() {
  renderYearReview();
  const data = state.data;
  const history = document.getElementById('year-history');
  const years = Object.keys(data.otherYears).filter((year) => data.otherYears[year].length).sort().reverse();
  history.hidden = !years.length;
  if (history.hidden) return;
  const range = history.querySelector('select')?.value || 'same';
  const prior = data.schoolYear - 1;
  const compare = yearSubjects(data, prior).some((course) => course.assessments.length);
  const changes = compareYears(data, today);
  history.innerHTML = `${compare ? `
    <div class="year-head">
      <h2>${iconHtml('lucide:trending-up-down', '')}${prior} vs ${data.schoolYear}</h2>
      <select aria-label="Comparison period">
        <option value="same">Same time last year</option>
        <option value="all">Overall</option>
        ${[1, 2, 3, 4].map((term) => `<option value="term${term}">Term ${term}</option>`).join('')}
      </select>
    </div>
    ${changes.overall === null ? '' : `<div class="year-totals">
      <span>Same time last year ${yearDelta(changes.period) || '—'}</span>
      <span>Overall ${yearDelta(changes.overall)}</span>
    </div>`}
    <div class="year-comparison" aria-live="polite"></div>` : ''}
    ${years.map((year) => yearHistoryHtml(year, data.otherYears[year])).join('')}`;
  if (compare) {
    const control = history.querySelector('select');
    const update = () => { history.querySelector('.year-comparison').innerHTML = comparisonTable(data, control.value, today); };
    control.value = range;
    control.addEventListener('change', update);
    update();
  }
}

function bindSchoolYear() {
  document.getElementById('year-form').addEventListener('submit', saveYearReview);
  const refresh = () => {
    if (document.hidden || today === schoolDate() || document.querySelector('.modal.is-open, #year-review[open]')) return;
    now = schoolClock();
    today = schoolDate(now);
    todayValue = dateStringValue(today);
    if (state.data.schoolYear !== now.getFullYear()) {
      state.data = normalizeData(state.data);
      queueLeaderboardSync();
    }
    getTodayPanelTargets().forEach(({ list }) => list.classList.remove('summer-break'));
    render();
  };
  document.addEventListener('visibilitychange', refresh);
  window.setInterval(refresh, 30000);
}
