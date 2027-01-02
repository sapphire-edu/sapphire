const sharedDialog = document.getElementById('shared-calendars');
const sharedOpen = document.getElementById('shared-open');
const sharedContent = document.getElementById('shared-content');
const sharedStatus = document.getElementById('shared-status');
const calendarInbox = document.getElementById('calendar-inbox');
const sharedRoles = { reader: 'Read only', editor: 'Editor', host: 'Host' };
let sharedList = [];
let sharedLoad = 0;
let sharedPage = 0;
let sharedCurrent = null;
let sharedView = {};
let sharedListOwner = null;
const sharedWritesInFlight = new Map();
const sharedConfirm = document.getElementById('shared-confirm');

function clearCalendars() {
  sharedLoad++;
  sharedPage++;
  sharedList = [];
  sharedCurrent = null;
  sharedListOwner = null;
  sharedWritesInFlight.clear();
  sharedConfirm.close();
  sharedDialog.close();
  sharedContent.replaceChildren();
  document.getElementById('shared-title').textContent = 'Shared calendars';
  document.getElementById('shared-subtitle').textContent = '';
  sharedView = {};
  sharedStatus.textContent = '';
  calendarInbox.replaceChildren();
  sharedOpen.hidden = true;
  renderNotices();
}

async function refreshCalendars() {
  const user = cloudState.user;
  if (!user || !cloudState.cloudReady) return;
  const load = ++sharedLoad;
  sharedOpen.hidden = false;
  try {
    const list = await backend.calendars.list();
    if (load !== sharedLoad || user !== cloudState.user || !cloudState.cloudReady) return;
    sharedListOwner = user;
    sharedList = list;
    renderNotices();
    if (sharedDialog.open && sharedCurrent &&
        !list.some(c => c.id === sharedCurrent.id && c.role === sharedCurrent.role)) {
      showSharedList();
      sharedStatus.textContent = 'Your access changed. Open the calendar again to check.';
    }
    return list;
  } catch (error) {
    if (load !== sharedLoad || user !== cloudState.user || !cloudState.cloudReady) return;
    if ([401, 403].includes(error.code)) {
      clearCalendars();
      return;
    }
    if (noticePanel.matches(':popover-open')) {
      noticeStatus.textContent = 'Could not refresh shared calendars.';
    }
  }
}

function sharedButton(action, label, primary = false, value = '', icon = '') {
  const style = primary ? 'primary-button' : 'ghost-button';
  return `<button type="button" class="${style} ${style}--small" data-shared="${action}"
    value="${escapeAttr(value)}">${icon ? iconHtml(`lucide:${icon}`) : ''}${escapeHtml(label)}</button>`;
}

function plannerDateChanges() {
  const copies = new Map();
  for (const subject of state.data.subjects) {
    for (const item of subject.upcoming) {
      if (typeof item.id === 'string' && item.id.startsWith('shared-')) {
        copies.set(item.id, copies.has(item.id) ? null : item);
      }
    }
  }
  const changes = [];
  for (const calendar of sharedList) {
    if (!['reader', 'editor', 'host'].includes(calendar.role)) continue;
    for (const change of calendar.dateChanges || []) {
      const copy = copies.get(`shared-${change.id}`);
      if (!copy) continue;
      const key = `date:${calendar.id}:${change.id}:${change.revision}:${change.date}:${copy.date}:${copy.createdAt}`;
      const pending = change.revision > (copy.sharedDateRevision || 0) && change.date !== copy.date;
      changes.push({ calendar, change, copy, key, pending });
    }
  }
  return changes;
}

function dateChangeRow({ calendar, change, copy, key }) {
  const crossYear = copy.date.slice(0, 4) !== change.date.slice(0, 4);
  const label = date => formatDate(date) + (crossYear ? ` ${date.slice(0, 4)}` : '');
  return `<div class="notice-row">
    <i class="ph lu lu-calendar" aria-hidden="true"></i>
    <div><strong>${escapeHtml(copy.name)}</strong>
      <small>${escapeHtml(calendar.name)} · Due ${escapeHtml(label(copy.date))} → ${escapeHtml(label(change.date))}</small>
      <div class="invite-actions">${sharedButton('update-date', 'Update my planner', true, key)}
        ${sharedButton('keep-date', 'Keep my date', false, key)}</div>
    </div>
  </div>`;
}

function resolvePlannerDate(key, update) {
  const original = plannerDateChanges().find(row => row.key === key && row.pending);
  if (!original) return renderNotices();
  return sharedTask(async (current, active, tracker) => {
    const list = await refreshCalendars();
    if (!current()) return;
    if (!list) {
      noticeStatus.textContent = 'Could not check the latest date. Try again.';
      tracker?.dismiss();
      return;
    }
    const fresh = plannerDateChanges().find(row => row.key === key && row.pending);
    if (fresh?.copy !== original.copy) {
      noticeStatus.textContent = 'This item changed. Your planner hasn’t been updated.';
      tracker?.dismiss();
      return;
    }
    if (update) fresh.copy.date = fresh.change.date;
    fresh.copy.sharedDateRevision = fresh.change.revision;
    saveData(state.data, { skipLeaderboardSync: true });
    if (update) render();
    renderNotices();
    noticeStatus.textContent = '';
    if (update) tracker?.success('Planner date updated');
    else tracker?.info('Your date was kept');
    if (noticePanel.matches(':popover-open')) noticePanel.querySelector('.icon-button').focus();
  }, 'Checking the latest date…');
}

function renderCalendarNotices() {
  sharedOpen.hidden = !cloudState.user || !cloudState.cloudReady;
  const changes = sharedOpen.hidden ? [] : plannerDateChanges();
  const pending = changes.filter(row => row.pending);
  const notices = sharedOpen.hidden ? [] : sharedList.filter(c => c.role === 'pending' ||
    (c.revision && !changes.some(row => row.calendar === c && row.change.revision === c.revision)));
  const invites = sharedList.filter(c => c.role === 'pending').length;
  const count = sharedList.length - invites;
  sharedOpen.classList.toggle('has-invites', invites > 0);
  sharedOpen.title = [
    count ? `${count} calendar${count === 1 ? '' : 's'}` : '',
    invites ? `${invites} invitation${invites === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' · ') || 'Plan with friends';
  const html = pending.map(dateChangeRow).join('') + notices.map(c => `
    <div class="notice-row">
      <i class="ph lu lu-calendar-plus" aria-hidden="true"></i>
      <div><strong>${escapeHtml(c.name)}</strong>
        ${c.role === 'pending' ? `
          <small>@${escapeHtml(c.host)} invited you · ${sharedRoles[c.access]}</small>
          <div class="invite-actions">${sharedButton('decline', 'Decline', false, c.id)}
            ${sharedButton('join', 'Join', true, c.id)}</div>` : `
          <small>${c.title ? `Updated: ${escapeHtml(c.title)} · ${escapeHtml(formatDate(c.date))}` : 'An item was removed'}</small>
          <div class="invite-actions">${sharedButton('open', 'View calendar', false, c.id)}</div>`}
      </div>
    </div>`).join('');
  if (calendarInbox.innerHTML !== html) calendarInbox.innerHTML = html;
  return [...pending.map(row => row.key), ...notices.map(c => `calendar:${c.id}:${c.role}:${c.access}:${c.revision}`)];
}

function sharedScreen(title, html, back = '', subtitle = '') {
  sharedPage++;
  if (sharedConfirm.open) sharedConfirm.close();
  const heading = document.getElementById('shared-title');
  heading.textContent = title;
  document.getElementById('shared-subtitle').textContent = subtitle;
  const previous = sharedDialog.querySelector('header [data-shared="back"]');
  previous.hidden = !back;
  previous.value = back;
  sharedContent.innerHTML = html;
  sharedContent.scrollTop = 0;
  sharedStatus.textContent = '';
  noticePanel.hidePopover();
  if (!sharedDialog.open) sharedDialog.showModal();
  heading.focus();
}

function sharedEmpty(icon, title, text, action = '') {
  return `<div class="shared-empty">${iconHtml('lucide:' + icon, '')}
    <h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>${action}</div>`;
}

function sharedCalendarIcon() {
  return `<span class="shared-calendar-icon">${iconHtml('lucide:calendar-days', '')}</span>`;
}

function showSharedList() {
  sharedCurrent = null;
  const joined = sharedList.filter(c => c.role !== 'pending');
  const pending = sharedList.filter(c => c.role === 'pending');
  const create = sharedButton('create', 'New calendar', true, '', 'plus');
  sharedScreen('Shared calendars', `
    ${pending.length ? `<section class="shared-invites"><h3>Invitations (${pending.length})</h3>${pending.map(c => `<div class="shared-row">
      <span><strong>${escapeHtml(c.name)}</strong><small>@${escapeHtml(c.host)} invited you · ${sharedRoles[c.access]}</small></span>
      <div class="shared-actions">${sharedButton('decline', 'Decline', false, c.id)}${sharedButton('join', 'Join', true, c.id)}</div>
    </div>`).join('')}</section>` : ''}
    ${joined.length ? `<div class="shared-tools"><h3>Your calendars</h3>${create}</div>` :
      sharedEmpty('calendar-plus', 'Plan assessments and homework together', 'Invite friends to share due dates. Choose what goes in your own planner.', create)}
    ${joined.map(c => `<button type="button" class="shared-row shared-link" data-shared="open" value="${escapeAttr(c.id)}">
      ${sharedCalendarIcon()}
      <span><strong>${escapeHtml(c.name)}</strong><small>${c.role === 'host' ? 'Hosted by you' : `Hosted by @${escapeHtml(c.host)}`}</small></span>
      <span class="shared-role">${sharedRoles[c.role]}</span>${iconHtml('lucide:chevron-right', '')}</button>`).join('')}`);
}

function showSharedCreate() {
  sharedScreen('New calendar', `
    <form data-form="create">
      <label class="field">Calendar name<input name="name" required pattern=".*\\S.*" maxlength="80" placeholder="Year 12 science" /></label>
      <p class="shared-note">${iconHtml('lucide:lock')}Only you have access until you invite friends. You choose who can edit.</p>
      <div class="shared-actions">${sharedButton('back', 'Cancel', false, 'list')}<button class="primary-button">Create calendar</button></div>
    </form>`, 'list');
  sharedContent.querySelector('input').focus();
}

function roleOptions(role) {
  return Object.entries(sharedRoles).filter(([key]) => key !== 'host')
    .map(([key, label]) => `<option value="${key}" ${key === role ? 'selected' : ''}>${label}</option>`).join('');
}

function showPeople() {
  const { name, members } = sharedCurrent;
  sharedScreen('People', `
    <div class="shared-tools"><h3>Members (${1 + members.length})</h3>
      ${sharedButton('invite-friend', 'Invite friend', true, '', 'user-plus')}</div>
    <div class="shared-member"><span class="friend-avatar">${iconHtml('lucide:crown')}</span><strong>You</strong><span class="shared-role">Host</span></div>
    ${members.map(m => {
      const friend = friends.friends.find(f => f.friendship === m.friendship);
      const display = friend?.name || `@${m.username}`;
      return `<div class="shared-member">
        <span class="friend-avatar" aria-hidden="true">${escapeHtml(usernameInitials(display))}</span>
        <span class="friend-identity"><strong>${escapeHtml(display)}</strong>
          <small>${friend?.name ? `@${escapeHtml(m.username)} · ` : ''}${m.joined ? 'Joined' : 'Pending'}</small></span>
        <select data-permission="${escapeAttr(m.friendship)}" aria-label="Access for @${escapeAttr(m.username)}">${roleOptions(m.role)}</select>
        <button type="button" class="icon-button" data-shared="remove" value="${escapeAttr(m.friendship)}" aria-label="Remove @${escapeAttr(m.username)}">${iconHtml('lucide:x')}</button>
      </div>`;
    }).join('')}
    <p class="shared-note">${iconHtml('lucide:users')}Everyone can copy assessments and homework. Editors can also add, edit and remove them. Only you can manage access.</p>`, 'detail', name);
}

function sharedSubjects(items) {
  const courses = new Map();
  for (const { subject } of items) {
    const key = invitationKey(subject);
    if (courses.has(key)) continue;
    const matches = state.data.subjects.filter(s => invitationKey(s.name) === key);
    const match = matches.length === 1 ? matches[0] : null;
    courses.set(key, { name: calendarSubjectName(match?.name || subject), match });
  }
  return courses;
}

async function openCalendarPicker({ title, subject, date, weight, type }) {
  const user = cloudState.user;
  if (!user || !cloudState.cloudReady) return;
  showSharingPicker('Add to shared calendar', title, subject + (weight == null ? '' : ` · ${weight}%`), date, `
    <div class="people-list" role="radiogroup" aria-label="Choose a calendar"></div>
    <footer><small>Everyone on the calendar can see these details. Notes and marks stay private.</small>
      <button class="primary-button" disabled>Add</button></footer>`);
  const list = peoplePicker.querySelector('.people-list');
  const status = peoplePicker.querySelector('.people-status');
  const submit = peoplePicker.querySelector('footer button');
  const current = () => user === cloudState.user && cloudState.cloudReady && peoplePicker.open && peoplePicker.contains(list);
  status.textContent = 'Loading calendars…';
  let calendars;
  try {
    calendars = (await backend.calendars.list()).filter(c => c.role === 'host' || c.role === 'editor');
  } catch {
    if (!current()) return;
    status.textContent = 'Could not load calendars.';
    submit.disabled = false;
    submit.textContent = 'Retry';
    submit.onclick = () => { if (current()) openCalendarPicker({ title, subject, date, weight, type }); };
    return;
  }
  if (!current()) return;
  status.textContent = '';
  if (!calendars.length) {
    submit.closest('footer').hidden = true;
    list.innerHTML = sharedEmpty('calendar-plus', 'No calendars to edit', 'Open Shared calendars in the Calendar tab to create one, or ask a host for editor access.');
    return;
  }
  list.innerHTML = calendars.map(c => `<label>
    ${sharedCalendarIcon()}
    <span class="friend-identity"><strong>${escapeHtml(c.name)}</strong>
      <small>${c.role === 'host' ? 'You host' : `Editor · Hosted by @${escapeHtml(c.host)}`}</small></span>
    <input type="radio" name="calendar" value="${escapeAttr(c.id)}">
  </label>`).join('');
  list.onchange = () => { submit.disabled = false; };
  submit.onclick = async () => {
    const calendar = calendars.find(c => c.id === list.querySelector(':checked')?.value);
    if (!current() || !calendar || submit.disabled) return;
    list.onchange = null;
    list.inert = submit.disabled = true;
    const adding = toast.progress('shared-add', 'Adding to shared calendar…');
    try {
      await backend.calendars.change(calendar.id, { action: 'save', title, subject, date, weight, type });
      if (!current()) return adding.dismiss();
      status.textContent = '';
      adding.success('Added to shared calendar', { description: `${calendar.name} · your planner hasn’t changed.` });
      refreshCalendars();
    } catch (error) {
      adding.dismiss();
      if (!current()) return;
      status.textContent = error.code === 404 || error.code === 403
        ? 'Your access changed. Reopen to choose another calendar.'
        : error.code === 400 ? 'Check the item details and due date.'
          : 'Could not confirm the addition. Check the calendar before trying again.';
    }
    submit.textContent = 'Done';
    submit.disabled = false;
    submit.onclick = () => peoplePicker.close();
    submit.focus();
  };
}

function showSharedEditor(item) {
  const courses = sharedSubjects(sharedCurrent.items);
  for (const subject of state.data.subjects) {
    const key = invitationKey(subject.name);
    if (!courses.has(key)) courses.set(key, { name: calendarSubjectName(subject.name) });
  }
  sharedScreen(item ? 'Edit item' : 'Create', `
    <form data-form="save" data-id="${escapeAttr(item?.id || '')}">
      <div class="shared-kind" role="radiogroup" aria-label="Item type">
        ${['assessment', 'homework'].map(type => `<label><input type="radio" name="type" value="${type}" ${normalizeUpcomingType(item?.type) === type ? 'checked' : ''}>${type === 'assessment' ? 'Assessment' : 'Homework'}</label>`).join('')}
      </div>
      <label class="field">Title<input name="title" placeholder="e.g. Depth study" required pattern=".*\\S.*" maxlength="200" value="${escapeAttr(item?.title || '')}"></label>
      <label class="field">Subject<input name="subject" list="shared-subjects" required pattern=".*\\S.*" maxlength="200"
        placeholder="Choose or type a subject" value="${escapeAttr(calendarSubjectName(item?.subject))}"></label>
      <datalist id="shared-subjects">${Array.from(courses.values(), s => `<option value="${escapeAttr(s.name)}"></option>`).join('')}</datalist>
      <div class="shared-fields">
        <label class="field">Due date<input name="date" type="date" required min="${schoolDate()}" value="${escapeAttr(item?.date)}"></label>
        <label class="field">Weight (%)<input name="weight" placeholder="Optional" type="number" min="0" max="100" step="any" value="${escapeAttr(item?.weight)}"></label>
      </div>
      <p class="shared-note">${iconHtml('lucide:users')}Everyone on this calendar sees these details. Marks and notes stay private.</p>
      <div class="shared-actions">${item ? sharedButton('erase', 'Remove', false, item.id, 'trash-2') : sharedButton('back', 'Cancel', false, 'detail')}
        <button class="primary-button">${item ? 'Save changes' : 'Create'}</button></div>
    </form>`, 'detail', sharedCurrent.name);
  const form = sharedContent.querySelector('form');
  const syncKind = () => {
    const homework = form.elements.type.value === 'homework';
    form.elements.weight.disabled = homework;
    form.elements.weight.closest('label').hidden = homework;
    form.elements.title.placeholder = homework ? 'e.g. Chapter 4 exercises' : 'e.g. Depth study';
  };
  form.querySelector('.shared-kind').onchange = syncKind;
  syncKind();
  form.elements.title.focus();
}

function plannerCopy(item) {
  const source = `shared-${item.id}`;
  return state.data.subjects.some(s => s.upcoming.some(a => a.id === source) ||
    s.assessments.some(a => a.sharedSource === source));
}

function sharedAgenda(items, courses, edit, past) {
  return items.map((item, index) => {
    const date = calendarDateFromKey(item.date);
    const key = invitationKey(item.subject);
    const { name, match } = courses.get(key);
    const color = match?.color || palette[hashString(key) % palette.length];
    const added = plannerCopy(item);
    const copy = !added && !past;
    const row = `
      ${subjectMarkHtml(match?.icon, name, color)}
      <span class="shared-name"><strong>${escapeHtml(item.title)}</strong>
        <small>${item.type === 'homework' ? 'Homework' : 'Assessment'} · ${escapeHtml(name)}${item.weight == null ? '' : ` · ${Number(item.weight)}%`}</small>
        ${added ? `<small class="shared-added">${iconHtml('lucide:check')} In your planner</small>` : ''}</span>`;
    const heading = item.date === items[index - 1]?.date ? '' : `<h3 class="shared-day">
      <time datetime="${escapeAttr(item.date)}">${date.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</time>
      <span>${calendarRelativeDayLabel(item.date)}</span></h3>`;
    const id = escapeAttr(item.id);
    if (!edit && !copy) return `${heading}<div class="shared-event" data-entry="${id}">${row}</div>`;
    const subjects = state.data.subjects;
    return `${heading}<details name="shared-assessment" data-entry="${id}">
      <summary class="shared-event">${row}${iconHtml('lucide:chevron-down')}</summary>
      <div class="shared-copy">
        ${copy ? `<p>${subjects.length ? 'If the due date changes, you can choose whether to update your private copy in Notifications.' : 'Create a subject on your dashboard to add this to your planner.'}</p>
          ${subjects.length ? `<label class="field">Your subject<select aria-label="Your subject for ${escapeAttr(item.title)}">
            <option value="">Choose a subject</option>
            ${subjects.map(s => `<option value="${escapeAttr(s.id)}" ${s === match ? 'selected' : ''}>${escapeHtml(calendarSubjectName(s.name))}</option>`).join('')}
          </select></label>${sharedButton('copy', 'Add to planner', true, item.id)}` : ''}` : ''}
        ${edit ? sharedButton('edit', 'Edit', false, item.id, 'pencil') : ''}
      </div></details>`;
  }).join('');
}

// Jump between months with assessments, skipping holidays and empty terms.
function sharedMonth(items, month) {
  const months = [...new Set(items.map(item => item.date.slice(0, 7)))].sort();
  const index = months.indexOf(month);
  const counts = new Map();
  for (const { date } of items) counts.set(date, (counts.get(date) || 0) + 1);
  const first = calendarDateFromKey(month + '-01');
  const year = first.getFullYear();
  const m = first.getMonth();
  const arrow = (target, label, icon) => `<button type="button" data-shared="month" value="${escapeAttr(target)}"
    aria-label="${label} month with deadlines" ${target ? '' : 'disabled'}>${iconHtml('lucide:chevron-' + icon)}</button>`;
  return `<div class="shared-month-head">
      ${arrow(months[index - 1], 'Previous', 'left')}<strong>${formatMonthYear(year, m)}</strong>${arrow(months[index + 1], 'Next', 'right')}
    </div>
    <div class="shared-grid">
      ${['Mo','Tu','We','Th','Fr','Sa','Su'].map(day => `<small>${day}</small>`).join('')}
      ${'<span></span>'.repeat((first.getDay() + 6) % 7)}
      ${Array.from({ length: new Date(year, m + 1, 0).getDate() }, (_, i) => {
        const key = dateKeyFromParts(year, m, i + 1);
        const count = counts.get(key);
        const todayAttr = key === today ? 'aria-current="date"' : '';
        if (!count) return `<span ${todayAttr}>${i + 1}</span>`;
        return `<button type="button" data-shared="day" value="${key}" ${todayAttr} aria-pressed="${key === sharedView.range}"
          aria-label="${formatDate(key)}, ${count} item${count === 1 ? '' : 's'}">${i + 1}</button>`;
      }).join('')}
    </div>`;
}

function showSharedDetail(calendar) {
  if (calendar.id !== sharedCurrent?.id) sharedView = { filter: '', past: false, range: '', expanded: false };
  sharedCurrent = calendar;
  const host = calendar.role === 'host';
  const edit = host || calendar.role === 'editor';
  const courses = sharedSubjects(calendar.items);
  if (!courses.has(sharedView.filter) || courses.size < 2) sharedView.filter = '';
  const { filter, past, expanded } = sharedView;
  const items = calendar.items.filter(item => !filter || invitationKey(item.subject) === filter);
  const upcoming = items.filter(item => !isPastDate(item.date));
  const history = items.filter(item => isPastDate(item.date)).reverse();
  const period = past ? history : upcoming;
  if (!period.some(item => item.date.startsWith(sharedView.range))) sharedView.range = '';
  const range = sharedView.range;
  const month = (range || period[0]?.date || '').slice(0, 7);
  const visible = period.filter(item => item.date.startsWith(range));
  const owner = sharedList.find(c => c.id === calendar.id)?.host;
  const subtitle = host ? 'You host this calendar' : `${sharedRoles[calendar.role]}${owner ? ` · Hosted by @${owner}` : ''}`;
  sharedScreen(calendar.name, `
    <div class="shared-workspace">
      <div class="shared-tools">
        <div class="shared-period" role="group" aria-label="Due dates">
          <button type="button" data-shared="period" value="upcoming" aria-pressed="${!past}">Upcoming <span>${upcoming.length}</span></button>
          <button type="button" data-shared="period" value="past" aria-pressed="${past}">Past <span>${history.length}</span></button>
        </div>
        <div class="shared-actions">
          ${host ? sharedButton('people', 'People', false, '', 'users') : ''}
          ${edit ? sharedButton('edit', 'Create', true, '', 'plus') : ''}
        </div>
      </div>
      <div class="shared-layout">
        <aside class="shared-dates" aria-label="Calendar filters">
          <div class="shared-filters">
            ${courses.size > 1 ? `<label class="field"><select aria-label="Filter by subject" id="shared-filter">
              <option value="">All subjects</option>
              ${Array.from(courses, ([key, s]) => `<option value="${escapeAttr(key)}" ${filter === key ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}
            </select></label>` : ''}
            ${month ? `<button class="ghost-button" type="button" data-shared="dates" aria-expanded="${expanded}" aria-controls="shared-month">${iconHtml('lucide:calendar-days')}Dates</button>` : ''}
          </div>
          ${month ? `<div id="shared-month" class="${expanded ? 'is-expanded' : ''}">${sharedMonth(period, month)}</div>` : ''}
          <div class="shared-footer">${sharedButton(host ? 'delete' : 'leave', host ? 'Delete calendar' : 'Leave calendar', false, '', host ? 'trash-2' : 'log-out')}</div>
        </aside>
        <section class="shared-agenda" aria-label="Assessments and homework">
          ${range ? `<div class="shared-range">${visible.length} ${visible.length === 1 ? 'item' : 'items'}${sharedButton('reset-dates', 'All dates', false, '', 'x')}</div>` : ''}
          ${visible.length ? sharedAgenda(visible, courses, edit, past) : sharedEmpty('calendar-days',
            past ? 'No past items' : 'No upcoming items',
            filter ? 'Try another subject or show all subjects.' : past ? 'Items move here after their due date.' :
              edit ? 'Add a due date to share it with everyone on this calendar.' : 'New due dates will appear here when an editor adds them.')}
        </section>
      </div>
    </div>`, 'list', subtitle);
  sharedContent.querySelectorAll('[data-entry] select').forEach(updateCopyButton);
}

function updateSharedView(changes, focus) {
  Object.assign(sharedView, changes);
  showSharedDetail(sharedCurrent);
  queueMicrotask(() => sharedContent.querySelector(focus)?.focus({ preventScroll: true }));
}

function updateCopyButton(select) {
  const row = select.closest('[data-entry]');
  const item = sharedCurrent.items.find(i => i.id === row.dataset.entry);
  const subject = state.data.subjects.find(s => s.id === select.value);
  const duplicate = subject && alreadyScheduled(subject, item);
  const button = row.querySelector('button[data-shared="copy"]');
  button.disabled = !subject || duplicate;
  button.textContent = duplicate ? 'Already added' : 'Add to planner';
}

async function sharedTask(work, message, key = '', invalid = 'Check the details and due date.') {
  const user = cloudState.user;
  if (!user || !cloudState.cloudReady) return;
  const status = sharedDialog.open ? sharedStatus : noticeStatus;
  if (key && sharedWritesInFlight.has(key)) return;
  const page = ++sharedPage;
  const active = () => cloudState.user === user && cloudState.cloudReady;
  const current = () => active() && page === sharedPage && sharedDialog.open === (status === sharedStatus);
  if (key) sharedWritesInFlight.set(key, page);
  status.textContent = '';
  const tracker = toast.progress(key ? `shared-${key}` : 'shared-task', message, { delay: 220 });
  try {
    await work(current, active, tracker);
  } catch (error) {
    tracker.dismiss();
    if (!active()) return;
    if ([403, 404].includes(error.code)) refreshCalendars();
    if (!current()) return;
    if (error.code === 404 || error.code === 403) {
      if (status === noticeStatus) status.textContent = 'This invitation is no longer available.';
      else {
        sharedCurrent = null;
        sharedScreen('Shared calendars', sharedEmpty('lock', 'Access changed', 'Refresh to see your available calendars.', sharedButton('retry', 'Refresh', false, '', 'refresh-cw')));
      }
    } else {
      status.textContent = error.code === 400 ? invalid :
        key ? 'Could not confirm the change. Check the calendar before trying again.' : 'Could not load calendars. Try again.';
    }
  } finally {
    tracker.dismiss();
    if (key && sharedWritesInFlight.get(key) === page) sharedWritesInFlight.delete(key);
  }
}

async function afterSharedChange(current, id, action, body = {}, tracker = null) {
  const notify = (method, title, options) => {
    if (tracker) tracker[method](title, options);
    else toast[method](title, options);
  };
  if (!current()) return refreshCalendars();
  if (['delete', 'leave'].includes(action)) sharedCurrent = null;
  try {
    const removed = ['decline', 'delete', 'leave'].includes(action);
    const [list, detail] = await Promise.all([refreshCalendars(), removed ? null : backend.calendars.detail(id)]);
    if (!current()) return;
    if (!list) throw new Error('Refresh failed');
    if (action === 'decline') {
      if (sharedDialog.open) {
        showSharedList();
        notify('info', 'Invitation declined');
        return;
      }
      noticeStatus.textContent = '';
      notify('info', 'Invitation declined');
      if (noticePanel.matches(':popover-open')) {
        (calendarInbox.querySelector('[data-shared]') || noticePanel.querySelector('.icon-button')).focus();
      }
      return;
    }
    if (['delete', 'leave'].includes(action)) {
      showSharedList();
      notify('success', action === 'delete' ? 'Calendar deleted' : 'Left calendar');
      return;
    }
    if (!list.some(c => c.id === id && c.role === detail.role)) {
      showSharedList();
      notify('info', 'Calendar updated');
      return;
    }
    if (['invite', 'permission', 'remove'].includes(action) && detail.role === 'host') {
      const scroll = sharedContent.scrollTop;
      const index = action === 'remove' ? sharedCurrent.members.findIndex(m => m.friendship === body.friendship) : -1;
      const removed = action === 'remove' ? sharedCurrent.members[index]?.username : '';
      const updated = action === 'permission' ? detail.members.find(m => m.friendship === body.friendship)?.username : '';
      sharedCurrent = detail;
      showPeople();
      if (action === 'invite') {
        notify('success', 'Invitation sent');
      } else {
        notify('success', action === 'permission' ? `Access updated for @${updated}` : `@${removed} removed`);
        requestAnimationFrame(() => {
          sharedContent.scrollTop = scroll;
          const next = action === 'permission'
            ? sharedContent.querySelector(`select[data-permission="${CSS.escape(body.friendship)}"] + .choice-button`)
            : sharedContent.querySelectorAll('.shared-member .choice-button')[index] || sharedContent.querySelector('[data-shared="invite-friend"]');
          next?.focus({ preventScroll: true });
        });
      }
    } else {
      if (action === 'save') sharedView = { filter: '', past: false, range: '', expanded: false };
      showSharedDetail(detail);
      if (action === 'save') notify('success', body.type === 'homework' ? 'Homework saved' : 'Assessment saved');
      else if (action === 'join') notify('success', 'Joined calendar');
    }
  } catch {
    if (!current()) return;
    const message = 'Saved. Refresh to see the latest calendars.';
    if (sharedDialog.open) {
      sharedCurrent = null;
      sharedScreen('Shared calendars', sharedEmpty('check', 'Changes saved', 'Refresh to see the latest calendars.', sharedButton('retry', 'Refresh', false, '', 'refresh-cw')));
    } else noticeStatus.textContent = message;
  }
}

function changeShared(body, id = sharedCurrent.id) {
  return sharedTask(async (current, active, tracker) => {
    try {
      await backend.calendars.change(id, body);
    } catch (error) {
      if (!current() || error.code !== 404 || !body.friendship) throw error;
      const [detail, graph] = await Promise.all([backend.calendars.detail(id), loadFriends({ quiet: true })]);
      if (!current()) return;
      if (!graph || detail.role !== 'host') throw error;
      sharedCurrent = detail;
      showPeople();
      if (tracker) tracker.warning('The people on this calendar changed', { description: 'Check the refreshed list.' });
      else toast.warning('The people on this calendar changed', { description: 'Check the refreshed list.' });
      return;
    }
    if (active()) await afterSharedChange(current, id, body.action, body, tracker);
  }, 'Saving changes…', id);
}

function copyShared(id, subjectId) {
  const subject = state.data.subjects.find(s => s.id === subjectId);
  const item = sharedCurrent.items.find(i => i.id === id);
  sharedTask(async (current, active, tracker) => {
    const detail = await backend.calendars.detail(sharedCurrent.id);
    if (!current()) return;
    const fresh = detail.items.find(i => i.id === id);
    if (!subject || !state.data.subjects.includes(subject) || !fresh || isPastDate(fresh.date) ||
        JSON.stringify(fresh) !== JSON.stringify(item)) {
      showSharedDetail(detail);
      tracker?.warning('Details changed', { description: 'Check before adding.' });
      return;
    }
    const added = !plannerCopy(item) && !alreadyScheduled(subject, item);
    if (added) {
      subject.upcoming.push({ id: `shared-${id}`, name: item.title, type: normalizeUpcomingType(item.type), date: item.date,
        weight: item.weight, notes: '', createdAt: Date.now(), sharedDateRevision: item.dateRevision || 0 });
      saveData(state.data, { skipLeaderboardSync: true });
      render();
    }
    const scrollTop = sharedContent.scrollTop;
    const agendaTop = sharedContent.querySelector('.shared-agenda').scrollTop;
    showSharedDetail(detail);
    sharedContent.scrollTop = scrollTop;
    sharedContent.querySelector('.shared-agenda').scrollTop = agendaTop;
    const entry = sharedContent.querySelector(`[data-entry="${CSS.escape(id)}"]`);
    const target = entry.querySelector('summary') || entry;
    if (target === entry) target.tabIndex = -1;
    requestAnimationFrame(() => target.focus());
    if (added) tracker?.success('Added to your planner');
    else tracker?.info('Already in your planner');
  }, 'Checking the item…');
}

function handleSharedClick(event) {
  const button = event.target.closest('[data-shared]');
  if (!button) return;
  const { value, dataset: { shared: action } } = button;
  if (action === 'update-date' || action === 'keep-date') return resolvePlannerDate(value, action === 'update-date');
  if (action === 'close') return sharedDialog.close();
  if (action === 'create') return showSharedCreate();
  if (action === 'retry') return openSharedCalendars();
  if (action === 'period') return updateSharedView({ past: value === 'past', range: '' }, '[data-shared="period"][aria-pressed="true"]');
  if (action === 'dates') {
    sharedView.expanded = !sharedView.expanded;
    button.setAttribute('aria-expanded', String(sharedView.expanded));
    document.getElementById('shared-month').classList.toggle('is-expanded', sharedView.expanded);
    return;
  }
  if (action === 'month') return updateSharedView({ range: value }, '[data-shared="day"]');
  if (action === 'day') {
    const compact = sharedContent.querySelector('[data-shared="dates"]').offsetWidth > 0;
    const range = sharedView.range === value ? value.slice(0, 7) : value;
    return updateSharedView({ range, expanded: false }, compact ? '[data-shared="dates"]' : `[data-shared="day"][value="${value}"]`);
  }
  if (action === 'reset-dates') return updateSharedView({ range: '' }, '[data-shared="period"][aria-pressed="true"]');
  if (action === 'back') return value === 'list' ? showSharedList() : showSharedDetail(sharedCurrent);
  if (action === 'open') return sharedTask(async current => {
    const previous = sharedList;
    const detail = await backend.calendars.detail(value);
    if (!current()) return;
    if (previous !== sharedList && !sharedList.some(c => c.id === value && c.role === detail.role)) {
      throw Object.assign(new Error('Access changed'), { code: 403 });
    }
    showSharedDetail(detail);
  }, 'Opening calendar…');
  if (action === 'join' || action === 'decline') {
    const label = button.textContent;
    const controls = Array.from(button.closest('.invite-actions, .shared-actions')?.querySelectorAll('button') || [button]);
    controls.forEach(control => { control.disabled = true; });
    button.textContent = action === 'join' ? 'Joining…' : 'Declining…';
    const restore = () => {
      if (!button.isConnected) return;
      button.textContent = label;
      controls.forEach(control => { control.disabled = false; });
    };
    return Promise.resolve(changeShared({ action }, value)).finally(restore);
  }
  if (action === 'invite-friend' && sharedCurrent?.role === 'host') {
    return openPeoplePicker({ title: sharedCurrent.name, detail: 'Shared calendar', calendar: sharedCurrent });
  }
  if (action === 'people' && sharedCurrent?.role === 'host') {
    showPeople();
    loadFriends({ quiet: true });
    return;
  }
  if (action === 'edit') return showSharedEditor(sharedCurrent.items.find(i => i.id === value));
  if (action === 'copy') return copyShared(value, button.parentElement.querySelector('select').value);
  if (!sharedCurrent) return;
  const prompts = {
    delete: ['Delete calendar', 'Everyone will lose access to this calendar. Personal copies will stay in each planner.'],
    leave: ['Leave calendar', 'You’ll need another invitation to rejoin. Your personal copies will stay in your planner.'],
    remove: ['Remove member', `@${sharedCurrent.members.find(m => m.friendship === value)?.username} will lose access to this calendar.`],
    erase: ['Remove item', 'This removes the item for everyone. Personal copies will stay in each planner.'],
  };
  if (!prompts[action]) return;
  const [label, message] = prompts[action];
  const page = sharedPage;
  sharedConfirm.querySelector('h2').textContent = label + '?';
  sharedConfirm.querySelector('p').textContent = message;
  sharedConfirm.querySelector('[value="confirm"]').textContent = label;
  sharedConfirm.returnValue = '';
  sharedConfirm.onclose = () => {
    if (sharedConfirm.returnValue !== 'confirm' || page !== sharedPage || !sharedDialog.open) return;
    changeShared({ action, ...(action === 'remove' ? { friendship: value } : action === 'erase' ? { item: value } : {}) });
  };
  sharedConfirm.showModal();
}

async function openSharedCalendars() {
  if (!cloudState.user || !cloudState.cloudReady) return;
  const previous = sharedListOwner === cloudState.user ? sharedList : null;
  if (previous) showSharedList();
  else sharedScreen('Shared calendars', '<p class="shared-loading" role="status">Loading calendars…</p>');
  const page = sharedPage;
  const user = cloudState.user;
  const list = await refreshCalendars();
  if (page !== sharedPage || !sharedDialog.open || user !== cloudState.user || !cloudState.cloudReady) return;
  if (list && JSON.stringify(previous) === JSON.stringify(list)) return;
  if (list) showSharedList();
  else if (previous) sharedStatus.textContent = 'Could not refresh calendars. Showing your last update.';
  else sharedScreen('Shared calendars', sharedEmpty('calendar-days', 'Could not load calendars',
    'Check your connection and try again.', sharedButton('retry', 'Try again', false, '', 'refresh-cw')));
}
sharedOpen.onclick = openSharedCalendars;
sharedDialog.onclose = () => {
  if (sharedDialog.open) return;
  sharedPage++;
  sharedCurrent = null;
  sharedContent.replaceChildren();
};
sharedDialog.onclick = calendarInbox.onclick = handleSharedClick;
sharedContent.addEventListener('toggle', event => {
  const row = event.target;
  if (row.matches('details[data-entry][open]')) row.scrollIntoView({ block: 'nearest' });
}, true);
sharedContent.onchange = event => {
  const select = event.target;
  if (select.id === 'shared-filter') {
    updateSharedView({ filter: select.value, range: '' }, '#shared-filter + .choice-button');
    return;
  }
  if (select.dataset.permission) {
    const friendship = select.dataset.permission;
    const role = select.value;
    select.value = sharedCurrent.members.find(m => m.friendship === friendship).role;
    changeShared({ action: 'permission', friendship, role });
  }
  else if (select.closest('[data-entry]')) updateCopyButton(select);
};
sharedContent.onsubmit = event => {
  event.preventDefault();
  const form = event.target;
  const body = Object.fromEntries(new FormData(form));
  const action = form.dataset.form;
  if (action === 'create') return sharedTask(async (current, active) => {
    const { id } = await backend.calendars.create(body.name);
    if (active()) await afterSharedChange(current, id, action);
  }, 'Creating calendar…', 'create', 'Check the calendar name.');
  if (action === 'save') {
    body.subject = calendarSubjectName(body.subject);
    body.item = form.dataset.id || null;
    body.weight = body.type === 'homework' || body.weight === '' ? null : Number(body.weight);
  }
  changeShared({ action, ...body });
};
