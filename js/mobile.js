// Phone navigation shares the desktop views, but never stores phone routes in TAB_KEY.
const phoneMedia = matchMedia('(max-width: 700px)');
const phoneSheet = document.getElementById('phone-sheet');
const phoneTitles = { today: 'Today', subjects: 'Subjects', calendar: 'Planner', timetable: 'Planner', study: 'Study', analytics: 'Analytics', leaderboard: 'Leaderboard' };
let phonePlanner = 'calendar';
let phoneWorkExpanded = false;
const phoneScreens = [];

function syncPhoneScreens() {
  const top = phoneMedia.matches ? phoneScreens.at(-1) : null;
  document.querySelector('.layout').inert = Boolean(top) || Boolean(document.querySelector('.modal.is-open'));
  for (const screen of phoneScreens) {
    screen.panel.inert = Boolean(top && screen !== top);
    if (screen !== top) {
      screen.watcher?.destroy();
      screen.watcher = null;
    }
  }
  if (top?.back && !top.watcher && window.CloseWatcher) {
    top.watcher = new CloseWatcher();
    top.watcher.onclose = () => top.back.click();
  }
}

function focusPhoneHeading(container) {
  const heading = container.querySelector('h1, h2');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function enterPhoneScreen(panel) {
  const back = panel.querySelector('.modal-header > .icon-button');
  phoneScreens.push({ panel, back, origin: document.activeElement });
  syncPhoneScreens();
  if (!phoneMedia.matches) return;
  panel.querySelector('.modal-panel').scrollTop = 0;
  focusPhoneHeading(panel);
}

function leavePhoneScreen(panel) {
  const index = phoneScreens.findIndex(screen => screen.panel === panel);
  if (index < 0) return;
  const [screen] = phoneScreens.splice(index, 1);
  screen.watcher?.destroy();
  panel.inert = false;
  syncPhoneScreens();
  if (phoneMedia.matches && index === phoneScreens.length) screen.origin?.focus({ preventScroll: true });
}

function syncPhonePage(tab, page) {
  const dashboard = page === 'subjects' || state.viewYear ? 'subjects' : 'today';
  const route = tab === 'dashboard' ? dashboard : tab;
  document.body.dataset.phonePage = route;
  const planner = route === 'calendar' || route === 'timetable';
  if (planner) phonePlanner = route;
  document.getElementById('phone-title').textContent = phoneTitles[route];
  document.getElementById('phone-planner').hidden = !planner;
  for (const button of document.querySelectorAll('#phone-planner button')) {
    button.setAttribute('aria-pressed', String(button.dataset.phoneGo === route));
  }
  for (const button of document.querySelectorAll('#phone-nav button')) {
    const active = button.dataset.phoneGo === (planner ? 'planner' : route) ||
      (button.dataset.phoneMenu === 'more' && ['analytics', 'study', 'leaderboard'].includes(route));
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function savePhoneHistory(replace = false) {
  const phone = { page: document.body.dataset.phonePage, subject: phoneSubjectId(), year: state.viewYear };
  const entry = { ...history.state, phone };
  if (replace) history.replaceState(entry, '');
  else history.pushState(entry, '');
}

function navigatePhone(page, restore = null) {
  if (page === 'planner') page = phonePlanner;
  if (!Object.hasOwn(phoneTitles, page)) return;
  const changed = page !== document.body.dataset.phonePage || phoneSubjectId() || state.viewYear;
  if (state.viewYear || restore?.year) {
    state.viewYear = restore?.year || null;
    renderGradebookYear();
  }
  setActiveTab(['today', 'subjects'].includes(page) ? 'dashboard' : page, page);
  showPhoneSubject(restore?.subject || null);
  if (changed && !restore) savePhoneHistory();
  window.scrollTo(0, 0);
  (document.getElementById('phone-subject-name') || document.getElementById('phone-title')).focus({ preventScroll: true });
}

function renderPhoneWork(upcoming) {
  if (!phoneMedia.matches) return;
  document.getElementById('phone-date').textContent = parseDateKeyLocal(today).toLocaleDateString('en-AU', {
    weekday: 'long', day: 'numeric', month: 'long',
  });
  const count = Math.max(3, upcoming.filter(item => item.date <= today).length);
  const visible = phoneWorkExpanded ? upcoming : upcoming.slice(0, count);
  const work = document.getElementById('phone-work');
  work.innerHTML = `<header><h2>Due work</h2>${upcoming.length > count ? `
    <button type="button" aria-expanded="${phoneWorkExpanded}">${phoneWorkExpanded ? 'Show less' : 'See all'}</button>` : ''}</header>`;
  if (!visible.length) {
    work.insertAdjacentHTML('beforeend', '<p>You’re all caught up.</p>');
  }
  for (const item of visible) {
    const homework = normalizeUpcomingType(item.type) === 'homework';
    const overdue = isPastDate(item.date);
    const due = item.date === today ? 'Today' : formatDate(item.date);
    const row = document.createElement('div');
    row.className = 'phone-task';
    row.style.setProperty('--task-color', safeColor(item.subjectColor));
    const action = document.createElement('button');
    action.type = 'button';
    action.setAttribute('aria-label', `${homework ? 'Complete homework' : 'Log mark'}: ${item.name}`);
    action.innerHTML = iconHtml(homework ? 'lucide:square' : 'lucide:graduation-cap', '');
    action.onclick = async () => {
      if (!homework) return openAssessmentForUpcoming(item.subjectId, item.id);
      const confirmed = await showConfirm({ title: 'Finish homework?', message: 'This removes the reminder from your planner.', confirmLabel: 'Mark done' });
      if (confirmed) removeUpcoming(item.subjectId, item.id);
    };
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.innerHTML = `<strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.subjectName)}</small>
      <span class="${overdue ? 'is-overdue' : ''}">${overdue ? 'Overdue' : escapeHtml(due)}</span>`;
    edit.onclick = () => openUpcomingEditor(item.subjectId, item.id);
    row.append(action);
    if (!homework) row.insertAdjacentHTML('beforeend', lessonLink(item));
    row.append(edit);
    work.append(row);
  }
}

function openPhoneMenu(menu) {
  const options = document.getElementById('phone-options');
  options.replaceChildren();
  const title = document.getElementById('phone-sheet-title');
  function option(label, icon, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = `${iconHtml('lucide:' + icon, '')}<span>${escapeHtml(label)}</span>${iconHtml('lucide:chevron-right', '')}`;
    button.onclick = () => {
      phoneSheet.close();
      run();
    };
    options.append(button);
  }
  if (menu === 'more') {
    title.textContent = 'More';
    option('Analytics', 'chart-line', () => navigatePhone('analytics'));
    option('Study', 'timer', () => navigatePhone('study'));
    option('Leaderboard', 'trophy', () => navigatePhone('leaderboard'));
    if (cloudState.user && backend.available) option('Friends', 'users', openFriendsEditor);
    for (const [id, label, icon] of [['achievements-open', 'Achievements', 'award'], ['wrapped-open', 'Wrapped', 'sparkles'], ['settings-open', 'Settings', 'settings']]) {
      const trigger = document.getElementById(id);
      if (!trigger.hidden) option(label, icon, () => trigger.click());
    }
  } else {
    if (state.viewYear) return;
    const subject = phoneSubjectId();
    const page = document.body.dataset.phonePage;
    const date = (page === 'calendar' ? calendarState.selected : page === 'timetable' ? phoneTimetableDate : null) || today;
    const mark = id => openAssessmentModal(id, { prefill: { date } });
    const schedule = type => openUpcomingModal({ subjectId: subject, date, type });
    title.textContent = 'Add';
    if (!state.data.subjects.length) {
      title.textContent = 'Add a subject first';
      option('New subject', 'book-open', () => document.getElementById('add-subject-open').click());
    } else if (menu === 'choose') {
      title.textContent = 'Log mark for';
      for (const course of state.data.subjects) option(course.name, 'book-open', () => mark(course.id));
    } else {
      option('Log mark', 'graduation-cap', () => subject ? mark(subject) : openPhoneMenu('choose'));
      option('Add homework', 'list-checks', () => schedule('homework'));
      option('Add assessment', 'clipboard-list', () => schedule('assessment'));
    }
  }
  phoneSheet.showModal();
  focusPhoneHeading(phoneSheet);
}

function bindPhone() {
  phoneSheet.querySelector('header button').onclick = () => phoneSheet.close();
  phoneSheet.onclick = event => {
    if (event.target === phoneSheet && event.clientY < phoneSheet.getBoundingClientRect().top) phoneSheet.close();
  };
  document.getElementById('phone-work').onclick = event => {
    if (!event.target.closest('header button')) return;
    phoneWorkExpanded = !phoneWorkExpanded;
    renderPhoneWork(sortUpcoming(getVisibleUpcomingItems()));
    document.querySelector('#phone-work header button')?.focus({ preventScroll: true });
  };
  document.addEventListener('click', event => {
    if (!phoneMedia.matches) return;
    const button = event.target.closest('[data-phone-go], [data-phone-menu], [data-year-choice]');
    if (!button) return;
    if (button.dataset.phoneGo) navigatePhone(button.dataset.phoneGo);
    else if (button.dataset.phoneMenu) openPhoneMenu(button.dataset.phoneMenu);
    else savePhoneHistory();
  });
  window.addEventListener('popstate', event => {
    if (!phoneMedia.matches) return;
    phoneSheet.close();
    const route = event.state?.phone;
    if (route) navigatePhone(route.page, route);
  });
  phoneMedia.addEventListener('change', () => {
    syncPhoneScreens();
    if (phoneMedia.matches) {
      const tab = document.querySelector('.view.is-active').dataset.view;
      syncPhonePage(tab, document.body.dataset.phonePage);
      renderPhoneWork(sortUpcoming(getVisibleUpcomingItems()));
      savePhoneHistory(true);
    } else {
      phoneSheet.close();
    }
    renderCalendar();
    renderTimetable();
    syncTimetableTodayProgressTicker();
  });
  if (phoneMedia.matches) savePhoneHistory(true);
}
