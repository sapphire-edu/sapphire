const studyDayMs = 86400000;

function studyDay(instant) {
  return dateStringValue(schoolDate(schoolClock(new Date(instant)))) / studyDayMs;
}

function studyMidnight(day) {
  const utc = day * studyDayMs;
  const previousNoon = schoolClock(new Date(utc - studyDayMs / 2));
  return utc - (previousNoon.getHours() - 12) * 3600000;
}

function studyDuration(seconds) {
  if (seconds > 0 && seconds < 1) return 'Under 1s';
  if (seconds > 0 && seconds < 60) return `${Math.floor(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;
}

function studySubjectKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function studySummary(history, subjects, now = Date.now()) {
  const today = studyDay(now);
  const monday = today - (new Date(today * studyDayMs).getUTCDay() + 6) % 7;
  const courses = new Map(subjects.map(subject => [studySubjectKey(subject.name), subject]));
  const days = new Map();
  const linked = new Map();
  const week = { seconds: 0, courses: new Map() };
  function add(bucket, key, seconds) {
    bucket.seconds += seconds;
    bucket.courses.set(key, (bucket.courses.get(key) || 0) + seconds);
  }
  for (const segment of history) {
    const { subject, assessmentId, startedAt, seconds } = segment;
    if (!Number.isFinite(startedAt) || !Number.isFinite(seconds) || seconds <= 0 || seconds > 28800 || startedAt >= now) continue;
    const key = studySubjectKey(subject);
    if (!courses.has(key)) courses.set(key, { name: subject || 'General study' });
    const end = Math.min(now, startedAt + seconds * 1000);
    const last = studyDay(Math.max(startedAt, end - 1));
    let start = startedAt;
    for (let day = studyDay(start); start < end; day++) {
      const until = day === last ? end : studyMidnight(day + 1);
      const elapsed = (until - start) / 1000;
      if (!days.has(day)) days.set(day, { seconds: 0, courses: new Map(), linked: new Map() });
      const bucket = days.get(day);
      add(bucket, key, elapsed);
      if (day >= monday) add(week, key, elapsed);
      if (assessmentId) {
        bucket.linked.set(assessmentId, (bucket.linked.get(assessmentId) || 0) + elapsed);
        linked.set(assessmentId, (linked.get(assessmentId) || 0) + elapsed);
      }
      start = until;
    }
  }
  let best = 0;
  let streak = 0;
  let previous;
  for (const day of [...days.keys()].sort((a, b) => a - b)) {
    streak = day === previous + 1 ? streak + 1 : 1;
    best = Math.max(best, streak);
    previous = day;
  }
  if (previous < today - 1) streak = 0;
  return { days, today, monday, week, courses, linked, streak, best };
}

function studyWeekHtml(summary, selected) {
  const { days, monday, today, week, courses } = summary;
  const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const weekDays = labels.map((_, index) => days.get(monday + index));
  const peak = Math.max(1, ...weekDays.map(day => day?.seconds || 0));
  const order = [...week.courses.keys()].sort((a, b) => week.courses.get(b) - week.courses.get(a));
  const bars = labels.map((label, index) => {
    const date = monday + index;
    const day = weekDays[index];
    const parts = order.filter(key => day?.courses.has(key)).map(key =>
      `<span style="background:${safeColor(courses.get(key).color)};flex:${day.courses.get(key)}"></span>`).join('');
    const duration = day ? studyDuration(day.seconds) : '–';
    return `<button type="button" data-day="${date}" aria-pressed="${selected === date}"
      aria-label="${label} ${formatDate(date * studyDayMs)}, ${day ? duration : 'no study'}"
      ${date === today ? 'aria-current="date"' : ''} ${!day ? 'disabled' : ''}>
        <span class="si-duration">${duration}</span>
        <span class="si-track"><span class="si-stack" style="height:${(day?.seconds || 0) / peak * 100}%">${parts}</span></span>
        <span>${label}</span>
      </button>`;
  }).join('');
  const period = selected == null ? week : days.get(selected);
  const rows = [...period.courses].sort((a, b) => b[1] - a[1]).map(([key, seconds]) => {
    const course = courses.get(key);
    return `<div class="si-subject">
      <i style="background:${safeColor(course.color)}"></i><span>${escapeHtml(course.name)}</span>
      <strong>${studyDuration(seconds)}</strong>
    </div>`;
  }).join('');
  return `<div>
      <div class="si-line"><h2>This week</h2><strong>${studyDuration(week.seconds)}</strong></div>
      <div class="si-bars">${bars}</div>
    </div>
    <div>
      <div class="si-line"><h2>By subject</h2>
        ${selected == null ? '<span>This week</span>' : `<button type="button" data-reset aria-label="Show all of this week">${formatDate(selected * studyDayMs)} ${iconHtml('lucide:x')}</button>`}
      </div>
      ${rows || '<p>Start a session in Focus to see your study time by subject.</p>'}
    </div>`;
}

function studyActivityHtml({ days, today, streak, best }) {
  const start = today - 364;
  const firstMonday = start - (new Date(start * studyDayMs).getUTCDay() + 6) % 7;
  const weeks = Math.ceil((today - firstMonday + 1) / 7);
  const month = new Intl.DateTimeFormat('en-AU', { month: 'short', timeZone: 'UTC' });
  let grid = '';
  let count = 0;
  for (let week = 0; week < weeks; week++) {
    const monday = firstMonday + week * 7;
    const date = new Date(monday * studyDayMs);
    const label = date.getUTCDate() <= 7 && week < weeks - 2 ? month.format(date) : '';
    grid += `<div class="si-week"><span>${label}</span>`;
    for (let day = monday; day < monday + 7; day++) {
      if (day < start || day > today) {
        grid += '<span></span>';
        continue;
      }
      const seconds = days.get(day)?.seconds || 0;
      if (seconds) count++;
      const level = seconds >= 3600 ? 4 : seconds >= 1800 ? 3 : seconds >= 900 ? 2 : seconds > 0 ? 1 : 0;
      const text = `${formatDate(day * studyDayMs)} ${new Date(day * studyDayMs).getUTCFullYear()}: ${studyDuration(seconds)}`;
      grid += `<button type="button" aria-label="${text}" aria-pressed="${day === today}" data-date="${day}" data-level="${level}" tabindex="${day === today ? 0 : -1}"></button>`;
    }
    grid += '</div>';
  }
  return `<div class="si-line"><h2>Past year</h2><span>${count} ${count === 1 ? 'day' : 'days'} studied</span></div>
    <div class="si-grid-wrap"><div class="si-grid" role="group" aria-label="Daily study time. Use arrow keys to explore." style="--weeks:${weeks}">${grid}</div></div>
    <div class="si-line si-key"><span data-detail></span><span>Less ${[0, 1, 2, 3, 4].map(level => `<i data-level="${level}"></i>`).join('')} More</span></div>
    <div class="si-streak">${iconHtml('lucide:flame')}<strong>${streak}-day streak</strong><span>Best: ${best} ${best === 1 ? 'day' : 'days'}</span></div>`;
}

function studyAssessmentsHtml({ week, linked, today }) {
  const upcoming = sortUpcoming(getUpcomingAssessments().filter(item => dateStringValue(item.date) >= today * studyDayMs));
  const results = sortAssessments(getAllAssessments().filter(item => item.total > 0 && Number.isFinite(item.score))).reverse();
  function group(title, items, marks, empty) {
    const rows = items.map(item => {
      const time = marks ? linked.get(item.id) : week.courses.get(studySubjectKey(item.subjectName));
      const date = dateStringValue(item.date) / studyDayMs;
      const due = date === today ? 'Today' : date === today + 1 ? 'Tomorrow' : formatDate(item.date);
      const result = marks ? `${formatPercentValue(item.score / item.total * 100)}%` : due;
      const action = marks
        ? `data-insight-mark="${escapeAttr(item.id)}" data-insight-subject="${escapeAttr(item.subjectId)}"`
        : `data-insight-upcoming="${escapeAttr(item.id)}" data-insight-subject="${escapeAttr(item.subjectId)}"`;
      return `<button type="button" class="si-item si-item-action" aria-haspopup="dialog" ${action}>
        ${subjectMarkHtml(item.subjectIcon, item.subjectName, item.subjectColor)}
        <span class="si-item-copy"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.subjectName)}</span></span>
        <span class="si-item-stat"><strong>${result}</strong><span>${marks && !time ? 'No linked time' : `${studyDuration(time || 0)} ${marks ? 'linked' : 'this week'}`}</span></span>
      </button>`;
    });
    return `<div><h2>${title}</h2>${rows.slice(0, 3).join('') || `<p>${empty}</p>`}
      ${rows.length > 3 ? `<details><summary>${iconHtml('lucide:chevron-down')}<span>Show ${rows.length - 3} more</span><span>Show fewer</span></summary>${rows.slice(3).join('')}</details>` : ''}</div>`;
  }
  return group('Coming up', upcoming, false, 'Add a deadline in Calendar to compare it with your study time this week.') +
    group('Recent marks', results, true, 'Log a mark in Subjects to see it alongside time linked to that assessment.');
}

function renderStudyInsights(root, data, saveGoal) {
  const summary = studySummary(data.history, state.data.subjects, data.now ?? Date.now());
  const seconds = summary.days.get(summary.today)?.seconds || 0;
  const goal = Number(data.goal) || 0;
  const percent = goal ? Math.min(100, seconds / (goal * 60) * 100) : 0;
  root.innerHTML = `<div class="study-insights">
    <section class="si-goal">
      <div class="si-line"><h2>Today</h2><button type="button" data-edit>${goal ? `${iconHtml('lucide:pencil')} Edit goal` : `${iconHtml('lucide:target')} Set daily goal`}</button></div>
      <div class="si-total"><strong>${studyDuration(seconds)}</strong>${goal ? ` of ${studyDuration(goal * 60)}` : ' studied'}</div>
      ${goal ? `<div class="si-progress" role="progressbar" aria-label="Daily study goal" aria-valuenow="${Math.floor(percent)}"><div style="width:${percent}%"></div></div>` : ''}
      <form hidden>
        <label>Daily goal <input name="minutes" type="number" inputmode="numeric" value="${goal || 30}" min="0" max="1440" required> min</label>
        <div class="si-goal-actions"><button type="submit">Save</button><button type="button" data-cancel>Cancel</button></div>
        ${goal ? '<small>Set to 0 to remove your goal.</small>' : ''}
        <span role="alert"></span>
      </form>
    </section>
    <section class="si-pair" data-week>${studyWeekHtml(summary, null)}</section>
    <section class="si-activity">${studyActivityHtml(summary)}</section>
    <section class="si-pair" data-assessments>${studyAssessmentsHtml(summary)}</section>
  </div>`;
  const form = root.querySelector('form');
  const edit = root.querySelector('[data-edit]');
  const input = form.elements.minutes;
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-cancel]');
  const alert = form.querySelector('[role=alert]');
  let saving = false;
  const close = () => {
    if (saving) return;
    form.hidden = true;
    edit.hidden = false;
    edit.focus();
  };
  edit.onclick = () => {
    form.reset();
    alert.textContent = '';
    form.hidden = false;
    edit.hidden = true;
    input.focus();
    input.select();
  };
  cancel.onclick = close;
  form.onkeydown = event => {
    if (event.key === 'Escape') close();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    saving = true;
    const minutes = input.valueAsNumber;
    input.readOnly = true;
    submit.setAttribute('aria-disabled', 'true');
    cancel.setAttribute('aria-disabled', 'true');
    form.setAttribute('aria-busy', 'true');
    alert.textContent = '';
    const savingGoal = toast.progress('study-goal', 'Saving daily goal…');
    try {
      if (await saveGoal(minutes) === false) throw new Error('Goal not saved');
    } catch {
      savingGoal.dismiss();
      saving = false;
      input.readOnly = false;
      submit.removeAttribute('aria-disabled');
      cancel.removeAttribute('aria-disabled');
      form.removeAttribute('aria-busy');
      alert.textContent = 'Couldn’t save your goal. Try again.';
      input.focus();
      return;
    }
    savingGoal.success(minutes > 0 ? 'Daily goal saved' : 'Daily goal cleared');
    if (root.contains(form)) {
      renderStudyInsights(root, { ...data, goal: minutes }, saveGoal);
    }
    root.querySelector('[data-edit]')?.focus();
  };
  const week = root.querySelector('[data-week]');
  week.onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    const selected = button.getAttribute('aria-pressed') === 'false' ? Number(button.dataset.day) : null;
    const focus = button.dataset.day || week.querySelector('[aria-pressed=true]').dataset.day;
    week.innerHTML = studyWeekHtml(summary, selected);
    week.querySelector(`[data-day="${focus}"]`).focus();
  };
  const grid = root.querySelector('.si-grid');
  const cells = [...grid.querySelectorAll('button')];
  const detail = root.querySelector('[data-detail]');
  let picked = cells.at(-1);
  const show = cell => {
    if (picked && picked !== cell) picked.setAttribute('aria-pressed', 'false');
    picked = cell;
    cell.setAttribute('aria-pressed', 'true');
    detail.textContent = cell.getAttribute('aria-label');
  };
  show(picked);
  const scroller = grid.closest('.si-grid-wrap');
  if (scroller && scroller.scrollWidth > scroller.clientWidth) {
    const column = parseFloat(getComputedStyle(grid).gridTemplateColumns);
    const step = column + (parseFloat(getComputedStyle(grid).columnGap) || 0);
    const max = scroller.scrollWidth - scroller.clientWidth;
    scroller.scrollLeft = step ? Math.max(0, Math.floor(max / step) * step) : max;
  }
  const inspect = event => {
    if (event.target.matches('button')) show(event.target);
  };
  grid.onpointermove = grid.onclick = inspect;
  grid.addEventListener('focusin', inspect);
  grid.onkeydown = event => {
    const offset = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!offset) return;
    event.preventDefault();
    const day = Number(event.target.dataset.date);
    const next = grid.querySelector(`[data-date="${day + offset}"]`);
    if (!next) return;
    grid.querySelector('[tabindex="0"]').tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  };
  root.querySelector('[data-assessments]').onclick = event => {
    const target = event.target.closest('[data-insight-mark], [data-insight-upcoming]');
    if (!target) return;
    const subjectId = target.dataset.insightSubject;
    if (target.dataset.insightMark) {
      const subject = state.data.subjects.find(item => item.id === subjectId);
      const assessment = subject?.assessments.find(item => item.id === target.dataset.insightMark);
      if (assessment) openAssessmentModal(subjectId, { edit: assessment });
    } else {
      openUpcomingEditor(subjectId, target.dataset.insightUpcoming);
    }
  };
}
