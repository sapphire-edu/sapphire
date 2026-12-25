function setupChoices(data) {
  const selected = yearSubjects(data, 2027);
  const courses = nextCourses(data);
  const choices = courses.map((course) => {
    const locked = Boolean(course.assessments.length || course.upcoming.length ||
      data.subjects.find((item) => item.id === course.id)?.upcoming.some((item) => item.date >= '2027-01-01'));
    return { course, locked, keep: true, selected: locked || data.reviewedYear !== 2027 || selected.includes(course) };
  });
  for (const name of [...CORE_SUBJECTS, ...ELECTIVE_SUBJECTS]) {
    if (!courses.some((course) => normalizeSubjectNameKey(course.name) === normalizeSubjectNameKey(name))) {
      choices.push({ course: setupCourse(name, choices.length), selected: false });
    }
  }
  return choices;
}

function setupCourse(name, index) {
  return emptyCourse({
    id: cryptoRandomId(), name, icon: resolveSubjectIcon('', name),
    color: palette[(index * 7 + 10) % palette.length],
  });
}

function bindYearSetup() {
  const modal = document.getElementById('year-setup');
  const title = document.getElementById('setup-title');
  const search = document.getElementById('setup-search');
  const input = search.querySelector('input');
  const options = document.getElementById('setup-options');
  const next = modal.querySelector('[data-setup="next"]');
  const back = modal.querySelector('[data-setup="back"]');
  const note = document.getElementById('setup-note');
  let choices, source, step, firstStep;
  const selected = () => choices.filter((choice) => choice.selected);
  const query = () => normalizeSubjectNameKey(input.value);
  const updateCount = () => {
    const count = selected().length;
    document.getElementById('setup-count').textContent = `${count} selected`;
    next.disabled = step > 0 && !count;
  };

  function renderOptions() {
    let html = '';
    const text = query();
    const exact = choices.some(({ course }) => normalizeSubjectNameKey(course.name) === text);
    choices.forEach(({ course, keep, locked, selected }, index) => {
      if (step === 0 && !keep) return;
      if (step === 1 && (text ? !normalizeSubjectNameKey(course.name).includes(text) : keep)) return;
      if (step === 2 && !selected) return;
      const icon = locked ? 'lock-keyhole' : selected ? 'circle-check' : 'plus';
      const content = `${subjectMarkHtml(course.icon, course.name, course.color)}
        <span>${escapeHtml(course.name)}</span>${iconHtml(`lucide:${icon}`, 'setup-state')}`;
      html += step === 2 ? `<div class="setup-final">${content}</div>` :
        `<button type="button" data-choice="${index}" aria-pressed="${selected}" ${locked ? 'disabled' : ''}>${content}</button>`;
    });
    if (step === 1 && text && !exact) {
      html += `<button type="submit" form="setup-search" class="setup-custom">${iconHtml('lucide:plus', '')}Add “${escapeHtml(input.value.trim())}”</button>`;
    }
    options.innerHTML = html || '<p>Search for another subject or add your own.</p>';
    updateCount();
  }

  function showStep(index) {
    step = index;
    const count = selected().length;
    const headings = ['What are you keeping?', 'Add subjects and electives', 'Your 2027 subjects'];
    const descriptions = [
      'Deselect anything you’re dropping. Your 2026 marks stay in Analytics.',
      'Pick from the list or type a subject your school offers.',
      `${count} ${count === 1 ? 'subject' : 'subjects'}${source.schoolYear === 2026 ? ' starting on 1 January' : ' selected'}. You can change your mind later.`,
    ];
    title.textContent = headings[index];
    document.getElementById('setup-description').textContent = descriptions[index];
    modal.querySelectorAll('li').forEach((item, i) => {
      item.classList.toggle('complete', i < step);
      if (i === step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    note.textContent = step === 2 ? 'Your 2026 results stay separate. Existing 2027 marks and tasks are kept.' :
      choices.some((choice) => choice.locked) ? 'Subjects with 2027 entries are locked to protect your work.' : '';
    search.hidden = step !== 1;
    input.value = '';
    back.textContent = step === firstStep ? 'Cancel' : 'Back';
    next.innerHTML = step === 2 ? `${iconHtml('lucide:check')}Save subjects` :
      `${step === 0 ? 'Continue' : 'Review'}${iconHtml('lucide:arrow-right')}`;
    renderOptions();
    modal.querySelector('.setup-body').scrollTop = 0;
    title.focus({ preventScroll: true });
  }

  function start() {
    source = state.data;
    choices = setupChoices(source);
    firstStep = choices.some((choice) => choice.keep) ? 0 : 1;
    if (!modal.open) modal.showModal();
    showStep(firstStep);
  }

  document.getElementById('year-review').addEventListener('click', start);
  modal.querySelector('[data-setup="close"]').addEventListener('click', () => modal.close());
  back.addEventListener('click', () => step === firstStep ? modal.close() : showStep(step - 1));
  options.addEventListener('click', (event) => {
    const button = event.target.closest('[data-choice]');
    if (!button || button.disabled) return;
    const choice = choices[button.dataset.choice];
    choice.selected = !choice.selected;
    button.setAttribute('aria-pressed', String(choice.selected));
    button.querySelector('.setup-state').outerHTML = iconHtml(choice.selected ? 'lucide:circle-check' : 'lucide:plus', 'setup-state');
    updateCount();
  });
  input.addEventListener('input', renderOptions);
  search.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!query()) return;
    const match = choices.find(({ course }) => normalizeSubjectNameKey(course.name) === query());
    if (match) match.selected = true;
    else choices.unshift({ course: setupCourse(input.value.trim(), choices.length), selected: true });
    input.value = '';
    renderOptions();
    input.focus();
  });
  next.addEventListener('click', () => {
    if (step < 2) return showStep(step + 1);
    if (source !== state.data) {
      start();
      note.textContent = 'Your synced subjects changed. Please review the latest list before saving.';
      return;
    }
    const courses = selected().map(({ course }) => course);
    if (!courses.length) return;
    if (source.schoolYear === 2027) source.subjects = courses;
    else source.otherYears[2027] = courses;
    source.reviewedYear = 2027;
    saveData(source);
    modal.close();
    render();
  });
}

function pastSchoolYears(data) {
  return Object.keys(data.otherYears).map(Number)
    .filter((year) => year < data.schoolYear && data.otherYears[year].length)
    .sort((a, b) => b - a);
}

function renderGradebookYear() {
  const data = state.data;
  const years = pastSchoolYears(data);
  if (!years.includes(state.viewYear)) state.viewYear = null;
  const current = `Current year (${data.schoolYear})`;
  const year = state.viewYear;
  const trigger = document.getElementById('year-trigger');
  trigger.innerHTML = `${iconHtml('lucide:calendar-days', '')}${year || current}${iconHtml('lucide:chevrons-up-down', '')}`;
  document.getElementById('year-choices').innerHTML = [data.schoolYear, ...years].map((value) => `
    <button type="button" data-year-choice="${value}" aria-pressed="${value === (year || data.schoolYear)}">
      ${value === data.schoolYear ? current : value}
      ${value === (year || data.schoolYear) ? iconHtml('lucide:check', '') : ''}
    </button>`).join('');
  const past = document.getElementById('past-gradebook');
  past.hidden = !year;
  document.body.classList.toggle('past-year', Boolean(year));
  if (!year) {
    past.replaceChildren();
    return;
  }
  const courses = yearSubjects(data, year);
  const { average, count } = yearMetrics(courses);
  past.innerHTML = `
    <div class="year-head"><h2 tabindex="-1">${iconHtml('lucide:history', '')}${year} gradebook</h2>
      <button type="button" class="ghost-button" data-year-choice="${data.schoolYear}">Back to ${data.schoolYear}</button>
    </div>
    <p class="year-caption">Read-only. Your current subjects and sharing settings won’t change.</p>
    <section class="v2-stats">${[['Average', average === null ? '—' : `${average.toFixed(1)}%`], ['Grade', getLetterGrade(average) || '—'], ['Subjects', courses.length], ['Marks', count]]
      .map(([name, value]) => `<div class="v2-stat"><div class="v2-stat-label">${name}</div><div class="v2-stat-value">${value}</div></div>`).join('')}</section>
    <div class="v2-subject-list">${courses.map((course) => {
      const score = weightedAverage(course.assessments);
      return `<details><summary>${subjectMarkHtml(course.icon, course.name, course.color)}<strong>${escapeHtml(course.name)}</strong>
        <span>${score === null ? '—' : `${score.toFixed(1)}%`}</span>${iconHtml('lucide:chevron-down', '')}</summary>
        ${course.assessments.length ? sortAssessments(course.assessments).map((mark) => `<div class="past-mark">
          <span>${escapeHtml(mark.name)}<small>${formatDate(mark.date)}${mark.weight == null ? '' : `, ${escapeHtml(String(mark.weight))}% weight`}</small></span>
          <span>${mark.score}/${mark.total}</span></div>`).join('') : '<p class="year-caption">No marks recorded.</p>'}
      </details>`;
    }).join('')}</div>`;
}

function bindGradebookYear() {
  const picker = document.getElementById('year-picker');
  const trigger = document.getElementById('year-trigger');
  const choices = document.getElementById('year-choices');
  function toggle(open) {
    choices.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) choices.querySelector('[aria-pressed="true"]').focus();
  }
  trigger.addEventListener('click', () => toggle(choices.hidden));
  picker.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !choices.hidden) {
      event.stopPropagation();
      toggle(false);
      trigger.focus();
    }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      if (choices.hidden) return toggle(true);
      const buttons = [...choices.querySelectorAll('button')];
      buttons[(buttons.indexOf(document.activeElement) + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length].focus();
    }
  });
  document.addEventListener('focusin', (event) => {
    if (!choices.hidden && !picker.contains(event.target)) toggle(false);
  });
  document.addEventListener('click', (event) => {
    if (!choices.hidden && !picker.contains(event.target)) toggle(false);
    const button = event.target.closest('[data-year-choice]');
    if (!button) return;
    toggle(false);
    state.viewYear = Number(button.dataset.yearChoice);
    closeModal(elements.settingsModal);
    setActiveTab('dashboard');
    renderGradebookYear();
    window.scrollTo(0, 0);
    (document.querySelector('#past-gradebook h2') || elements.settingsOpen)?.focus({ preventScroll: true });
  });
}
