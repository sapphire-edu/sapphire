function lessonSchoolDay(key) {
  if (summerBreak(key)) return false;
  if (!key.startsWith('2027-')) return true;
  return key <= '2027-12-17' &&
    !(key >= '2027-04-10' && key < '2027-04-29') &&
    !(key >= '2027-07-03' && key < '2027-07-20') &&
    !(key >= '2027-09-25' && key < '2027-10-11') &&
    !['2027-03-26', '2027-03-29', '2027-06-14'].includes(key);
}

let lessonIndex;

function indexLessonDates(timetable, year) {
  const dates = new Map();
  const subjects = new Set();
  for (const lesson of timetable.lessons) {
    if (!lesson.dateKey.startsWith(`${year}-`) || lesson.dayIndex > 4) continue;
    if (!dates.has(lesson.dateKey)) dates.set(lesson.dateKey, []);
    dates.get(lesson.dateKey).push(lesson);
    const subject = resolveMappedSubjectForLesson(lesson, timetable);
    if (subject) subjects.add(subject.id);
  }
  return { timetable, year, dates, subjects, weeks: buildTimetableTemplates(timetable).weeks };
}

function assessmentLessons(subjectId, due, clock = schoolClock()) {
  const { timetable, schoolYear } = state.data;
  const start = schoolDate(clock);
  if (!timetable?.lessons.length || !normalizeDateKey(due).startsWith(`${schoolYear}-`) || due < start ||
      !timetable.anchorMonday || clock.getFullYear() !== schoolYear) return null;
  if (lessonIndex?.timetable !== timetable || lessonIndex.year !== schoolYear) {
    lessonIndex = indexLessonDates(timetable, schoolYear);
  }
  const { dates, subjects, weeks } = lessonIndex;
  if (!subjects.has(subjectId)) return null;
  const days = [];
  let count = 0;
  let lastDouble;
  const date = new Date(clock);
  const deadline = parseDateKeyLocal(due);
  date.setHours(0, 0, 0, 0);
  for (; date < deadline; date.setDate(date.getDate() + 1)) {
    const index = (date.getDay() + 6) % 7;
    const key = schoolDate(date);
    if (index > 4 || !lessonSchoolDay(key)) continue;
    const monday = getMondayOfWeek(date);
    const week = getWeekTypeForMonday(monday, timetable);
    if (!dates.has(key) && !weeks[week].some(day => day.length)) return null;
    const periods = [...(dates.get(key) || weeks[week][index])]
      .sort((a, b) => a.startMinutes - b.startMinutes)
      .filter((p, i, all) => !i || p.startMinutes !== all[i - 1].startMinutes);
    const matches = periods.filter(p => (key !== start || p.startMinutes > getTimeMinutesWithSeconds(clock)) &&
      resolveMappedSubjectForLesson(p, timetable)?.id === subjectId);
    if (!matches.length) continue;
    const day = { key, monday: schoolDate(monday), week, periods, matches };
    days.push(day);
    count += matches.length;
    if (matches.some((p, i) => i && matches[i - 1].endMinutes === p.startMinutes)) lastDouble = day;
  }
  const columns = Math.max(1, ...days.map(day => day.periods.length));
  return { count, days, lastDouble, columns };
}

function lessonCountText(count) {
  return `${count} ${count === 1 ? 'lesson' : 'lessons'} left`;
}

function lessonLink(item) {
  const plan = assessmentLessons(item.subjectId, item.date);
  return `<button type="button" class="lesson-link" ${plan ? '' : 'hidden'} aria-haspopup="dialog"
    data-subject-id="${escapeAttr(item.subjectId)}" data-upcoming-id="${escapeAttr(item.id)}"
    style="--lesson-color:${safeColor(item.subjectColor)}" title="View timetable for ${escapeAttr(item.name)}">
    ${iconHtml('lucide:calendar-days', '')}<b>${plan ? lessonCountText(plan.count) : ''}</b>${iconHtml('lucide:chevron-right', '')}
  </button>`;
}

let lessonLinkMinute;
function refreshLessonLinks(clock, force = false) {
  const minute = Math.floor(clock.getTime() / 60000);
  if (!force && minute === lessonLinkMinute) return;
  lessonLinkMinute = minute;
  for (const button of document.querySelectorAll('.lesson-link')) {
    const { subjectId, upcomingId } = button.dataset;
    const item = getUpcomingItem(subjectId, upcomingId);
    const plan = item && assessmentLessons(subjectId, item.upcoming.date, clock);
    button.hidden = !plan;
    if (plan) button.querySelector('b').textContent = lessonCountText(plan.count);
  }
}

function focusedLessonDay(day, plan, previous) {
  const { key, monday, week, periods, matches } = day;
  const heading = previous?.monday === monday ? '' :
    `<h3>Week ${week} <span>· ${formatShortDate(monday)}</span></h3>`;
  const cells = periods.map((p, i) => {
    const active = matches.includes(p);
    const label = p.period.replace(/^period\s*/i, 'P') || `P${i + 1}`;
    const title = `${p.subject} · ${formatMinutesLabel(p.startMinutes)}–${formatMinutesLabel(p.endMinutes)}`;
    return `<span class="${active ? 'is-match' : ''}" title="${escapeAttr(title)}">${escapeHtml(label)}</span>`;
  }).join('');
  const ranges = [];
  for (const period of matches) {
    const previousRange = ranges.at(-1);
    if (previousRange?.endMinutes === period.startMinutes && previousRange.room === period.room) {
      previousRange.endMinutes = period.endMinutes;
    } else {
      ranges.push({ ...period });
    }
  }
  const times = ranges.map(p => `${formatMinutesLabel(p.startMinutes)}–${formatMinutesLabel(p.endMinutes)}${p.room ? ` · ${escapeHtml(p.room)}` : ''}`);
  const tag = day === plan.lastDouble ? 'Last double' : day === plan.days.at(-1) ? 'Last lesson' : '';
  return `${heading}<div class="focus-day">
    <div><strong>${TIMETABLE_DAYS[parseDateKeyLocal(key).getDay() - 1].slice(0, 3)}</strong>${formatShortDate(key)}</div>
    <div><div class="focus-periods">${cells}</div>
    <div class="focus-times">${times.join('<br>')}</div></div>
    ${tag ? `<b>${tag}</b>` : ''}
  </div>`;
}

document.addEventListener('click', event => {
  const button = event.target.closest('.lesson-link');
  if (!button) return;
  const { subjectId, upcomingId } = button.dataset;
  const item = getUpcomingItem(subjectId, upcomingId);
  const plan = item && assessmentLessons(subjectId, item.upcoming.date);
  if (!plan) return;
  const { subject, upcoming } = item;
  const dialog = document.createElement('dialog');
  dialog.className = 'lesson-focus';
  dialog.style.setProperty('--lesson-color', safeColor(subject.color));
  dialog.style.setProperty('--columns', Math.min(plan.columns, 7));
  dialog.setAttribute('aria-labelledby', 'focus-title');
  dialog.innerHTML = `<header>
    ${subjectMarkHtml(subject.icon, subject.name, subject.color, 'focus-mark')}
    <div>${escapeHtml(subject.name)}<h2 id="focus-title">${lessonCountText(plan.count)}</h2></div>
    <button type="button" aria-label="Close timetable">${iconHtml('lucide:x', '')}</button>
  </header>
  <section>${plan.days.map((day, i) => focusedLessonDay(day, plan, plan.days[i - 1])).join('') ||
    '<p>No more scheduled lessons before the due date.</p>'}</section>
  <footer>${iconHtml('lucide:flag', '')}<strong>${escapeHtml(upcoming.name)}</strong>
    <b>Due ${formatDate(upcoming.date)}</b></footer>`;
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
});
