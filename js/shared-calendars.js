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

function clearCalendars() {
  sharedLoad++;
  sharedPage++;
  sharedList = [];
  sharedCurrent = null;
  sharedDialog.close();
  sharedContent.replaceChildren();
  document.getElementById('shared-title').textContent = 'Shared calendars';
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
    if (load !== sharedLoad || user !== cloudState.user) return;
    sharedList = list;
    renderNotices();
    if (sharedDialog.open && sharedCurrent &&
        !list.some(c => c.id === sharedCurrent.id && c.role === sharedCurrent.role)) {
      showSharedList();
      sharedStatus.textContent = 'Your access changed. Open the calendar again to check.';
    }
    return list;
  } catch {
    if (load === sharedLoad && noticePanel.matches(':popover-open')) {
      noticeStatus.textContent = 'Could not refresh shared calendars.';
    }
  }
}

function sharedButton(action, label, primary = false, value = '', icon = '') {
  const style = primary ? 'primary-button' : 'ghost-button';
  return `<button type="button" class="${style} ${style}--small" data-shared="${action}"
    value="${escapeAttr(value)}">${icon ? iconHtml(`lucide:${icon}`) : ''}${escapeHtml(label)}</button>`;
}

function renderCalendarNotices() {
  sharedOpen.hidden = !cloudState.user || !cloudState.cloudReady;
  const notices = sharedOpen.hidden ? [] : sharedList.filter(c => c.role === 'pending' || c.revision);
  const invites = sharedList.filter(c => c.role === 'pending').length;
  const count = sharedList.length - invites;
  sharedOpen.classList.toggle('has-invites', invites > 0);
  sharedOpen.title = [
    count ? `${count} calendar${count === 1 ? '' : 's'}` : '',
    invites ? `${invites} invitation${invites === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' · ') || 'Plan with friends';
  const html = notices.map(c => `
    <div class="notice-row">
      <i class="ph lu lu-calendar-plus" aria-hidden="true"></i>
      <div><strong>${escapeHtml(c.name)}</strong>
        ${c.role === 'pending' ? `
          <small>@${escapeHtml(c.host)} invited you · ${sharedRoles[c.access]}</small>
          <div class="invite-actions">${sharedButton('join', 'Join', true, c.id)}
            ${sharedButton('decline', 'Decline', false, c.id)}</div>` : `
          <small>${c.title ? `Updated: ${escapeHtml(c.title)} · ${escapeHtml(formatDate(c.date))}` : 'An assessment was removed'}</small>
          <div class="invite-actions">${sharedButton('open', 'View calendar', false, c.id)}</div>`}
      </div>
    </div>`).join('');
  if (calendarInbox.innerHTML !== html) calendarInbox.innerHTML = html;
  return notices.map(c => `calendar:${c.id}:${c.role}:${c.access}:${c.revision}`);
}

function sharedScreen(title, html, back = '') {
  sharedPage++;
  const heading = document.getElementById('shared-title');
  heading.textContent = title;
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

function showSharedList() {
  sharedCurrent = null;
  const joined = sharedList.filter(c => c.role !== 'pending');
  const pending = sharedList.filter(c => c.role === 'pending');
  const create = sharedButton('create', 'New calendar', true, '', 'plus');
  sharedScreen('Shared calendars', `
    ${pending.length ? `<h3>Invitations</h3>${pending.map(c => `<div class="shared-row">
      <span><strong>${escapeHtml(c.name)}</strong><small>From @${escapeHtml(c.host)} · ${sharedRoles[c.access]}</small></span>
      <div class="invite-actions">${sharedButton('join', 'Join', true, c.id)}${sharedButton('decline', 'Decline', false, c.id)}</div>
    </div>`).join('')}` : ''}
    ${joined.length ? `<div class="shared-tools"><h3>Your calendars</h3>${create}</div>` : `
      <div class="shared-empty">${iconHtml('lucide:calendar-days', '')}
        <h3>Plan assessments together</h3>
        <p>Create a calendar and invite friends. Choose which assessments to add to your own planner.</p>
        ${create}</div>`}
    ${joined.map(c => `<button type="button" class="shared-row shared-link" data-shared="open" value="${escapeAttr(c.id)}">
      ${iconHtml('lucide:calendar-days', '')}
      <span><strong>${escapeHtml(c.name)}</strong>
        <small>${c.role === 'host' ? 'You host' : `${sharedRoles[c.role]} · Hosted by @${escapeHtml(c.host)}`}</small>
      </span>${iconHtml('lucide:chevron-right', '')}</button>`).join('')}`);
}

function showSharedCreate() {
  sharedScreen('New calendar', `
    <form data-form="create">
      <label class="field">Calendar name<input name="name" required maxlength="80" placeholder="Year 12 science" /></label>
      <p>Only you can invite friends. You can give them read-only or editor access after you create the calendar.</p>
      <button class="primary-button">Create calendar</button>
    </form>`, 'list');
}

function roleOptions(role) {
  return Object.entries(sharedRoles).filter(([key]) => key !== 'host')
    .map(([key, label]) => `<option value="${key}" ${key === role ? 'selected' : ''}>${label}</option>`).join('');
}

function showPeople() {
  const { name, members } = sharedCurrent;
  sharedScreen('People', `
    <div class="shared-tools"><h3>${escapeHtml(name)}</h3>
      ${sharedButton('invite-friend', 'Invite friend', true, '', 'user-plus')}</div>
    <p>Readers can copy assessments. Editors can also add, edit and remove them.</p>
    <div class="shared-member"><span class="friend-avatar">${iconHtml('lucide:crown')}</span><strong>You</strong><small>Host</small></div>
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
    }).join('')}`, 'detail');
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

async function openCalendarPicker({ title, subject, date, weight }) {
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
    if (current()) status.textContent = 'Could not load calendars. Reopen to retry.';
    return;
  }
  if (!current()) return;
  status.textContent = '';
  if (!calendars.length) {
    submit.closest('footer').hidden = true;
    list.innerHTML = '<p>Create a shared calendar in Schedule or ask a host for editor access.</p>';
    return;
  }
  list.innerHTML = calendars.map(c => `<label>
    ${iconHtml('lucide:calendar-days')}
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
    status.textContent = 'Adding…';
    try {
      await backend.calendars.change(calendar.id, { action: 'save', title, subject, date, weight });
      if (!current()) return;
      status.textContent = `Added to ${calendar.name}. Your planner hasn’t changed.`;
      refreshCalendars();
    } catch (error) {
      if (!current()) return;
      status.textContent = error.code === 404 || error.code === 403
        ? 'Your access changed. Reopen to choose another calendar.'
        : error.code === 400 ? 'Check the assessment details and due date.'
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
  sharedScreen(item ? 'Edit assessment' : 'New assessment', `
    <p>Everyone in ${escapeHtml(sharedCurrent.name)} can see these details. Your marks and notes stay private.</p>
    <form data-form="save" data-id="${escapeAttr(item?.id || '')}">
      <label class="field">Assessment<input name="title" required maxlength="200" value="${escapeAttr(item?.title || '')}"></label>
      <label class="field">Subject<input name="subject" list="shared-subjects" required pattern=".*\\S.*" maxlength="200"
        placeholder="Choose or type a subject" value="${escapeAttr(calendarSubjectName(item?.subject))}"></label>
      <datalist id="shared-subjects">${Array.from(courses.values(), s => `<option value="${escapeAttr(s.name)}"></option>`).join('')}</datalist>
      <div class="shared-fields">
        <label class="field">Due date<input name="date" type="date" required min="${schoolDate()}" value="${escapeAttr(item?.date)}"></label>
        <label class="field">Weight (%)<input name="weight" placeholder="Optional" type="number" min="0" max="100" step="any" value="${escapeAttr(item?.weight)}"></label>
      </div>
      <div class="invite-actions"><button class="primary-button primary-button--small">Save assessment</button>
      ${item ? sharedButton('erase', 'Remove', false, item.id) : ''}</div>
    </form>`, 'detail');
}

function plannerCopy(item) {
  const source = `shared-${item.id}`;
  return state.data.subjects.some(s => s.upcoming.some(a => a.id === source) ||
    s.assessments.some(a => a.sharedSource === source));
}

function sharedAgenda(items, courses, edit, past = false) {
  const subjects = state.data.subjects;
  return items.map((item, index) => {
    const date = parseDateKeyLocal(item.date);
    const month = date.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
    const newMonth = item.date.slice(0, 7) !== items[index - 1]?.date.slice(0, 7);
    const key = invitationKey(item.subject);
    const { name, match } = courses.get(key);
    const color = match?.color || palette[hashString(key) % palette.length];
    const added = plannerCopy(item);
    const copy = !added && !past;
    const row = `
      <time datetime="${escapeAttr(item.date)}" aria-label="${date.toLocaleDateString('en-AU', { dateStyle: 'full' })}">
        ${date.toLocaleDateString('en-AU', { weekday: 'short' })}<strong>${date.getDate()}</strong>
      </time>
      ${subjectMarkHtml(match?.icon, name, color)}
      <span class="shared-name"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(name)}</small>
        ${added ? `<small class="shared-added">${iconHtml('lucide:check', '')} In your planner</small>` : ''}</span>
      ${item.weight == null ? '' : `<span class="shared-weight">${Number(item.weight)}%</span>`}`;
    const heading = newMonth ? `<h3 class="shared-month">${month}</h3>` : '';
    const id = escapeAttr(item.id);
    if (!edit && !copy) return `${heading}<div class="shared-event" data-entry="${id}">${row}</div>`;
    return `${heading}<details name="shared-assessment" data-entry="${id}">
      <summary class="shared-event">${row}${iconHtml('lucide:chevron-down', '')}</summary>
      <div class="shared-copy">
        ${copy ? `<p>${subjects.length ? 'Your copy stays private and won’t change if this assessment is updated.' : 'Create a subject in your dashboard before adding this to your planner.'}</p>
          ${subjects.length ? `<label class="field">Your subject<select aria-label="Your subject for ${escapeAttr(item.title)}">
            <option value="">Choose a subject</option>
            ${subjects.map(s => `<option value="${escapeAttr(s.id)}" ${s === match ? 'selected' : ''}>${escapeHtml(calendarSubjectName(s.name))}</option>`).join('')}
          </select></label>${sharedButton('copy', 'Add to planner', true, item.id)}` : ''}` : ''}
        ${edit ? sharedButton('edit', 'Edit', false, item.id, 'pencil') : ''}
      </div></details>`;
  }).join('');
}

function showSharedDetail(calendar, filter = '') {
  sharedCurrent = calendar;
  const host = calendar.role === 'host';
  const edit = host || calendar.role === 'editor';
  const courses = sharedSubjects(calendar.items);
  const items = filter && courses.has(filter) ? calendar.items.filter(item => invitationKey(item.subject) === filter) : calendar.items;
  const upcoming = items.filter(item => !isPastDate(item.date));
  const past = items.filter(item => isPastDate(item.date));
  sharedScreen(calendar.name, `
    <div class="shared-tools">
      <small>${sharedRoles[calendar.role]}</small>
      ${host ? sharedButton('people', 'People', false, '', 'users') : ''}
      ${edit ? sharedButton('edit', 'Add assessment', true) : ''}
    </div>
    ${courses.size > 1 ? `<div class="shared-filter">
      <strong>${upcoming.length} upcoming</strong>
      <label class="field"><select aria-label="Filter by subject" id="shared-filter">
      <option value="">All subjects</option>
      ${Array.from(courses, ([key, s]) => `<option value="${escapeAttr(key)}" ${filter === key ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}
    </select></label></div>` : ''}
    ${upcoming.length ? sharedAgenda(upcoming, courses, edit) : `
      <div class="shared-empty">${iconHtml('lucide:calendar-days', '')}
        <h3>No upcoming assessments</h3>
        <p>${edit ? 'Add an assessment to share its due date with everyone here.' : 'New assessments will appear here when the host or an editor adds them.'}</p>
      </div>`}
    ${past.length ? `<details class="shared-past"><summary>Past assessments (${past.length})</summary>${sharedAgenda(past, courses, edit, true)}</details>` : ''}
    <div class="shared-footer">${sharedButton(host ? 'delete' : 'leave', host ? 'Delete calendar' : 'Leave calendar')}</div>`, 'list');
  sharedContent.querySelectorAll('[data-entry] select').forEach(updateCopyButton);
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

async function sharedTask(work) {
  const user = cloudState.user;
  if (!user || !cloudState.cloudReady) return;
  const page = ++sharedPage;
  const current = () => page === sharedPage && cloudState.user === user && cloudState.cloudReady;
  const status = sharedDialog.open ? sharedStatus : noticeStatus;
  status.textContent = '';
  sharedContent.inert = calendarInbox.inert = true;
  try {
    await work(current);
  } catch (error) {
    if (!current()) return;
    if (error.code === 404) {
      refreshCalendars();
      if (status === noticeStatus) status.textContent = 'This invitation is no longer available.';
      else {
        sharedCurrent = null;
        sharedScreen('Shared calendars', '<p>This calendar or your access changed. Close and reopen to refresh.</p>');
      }
    } else {
      status.textContent = error.code === 400 ? 'Check the details and due date.' : 'Could not update calendars. Try again.';
    }
  } finally {
    sharedContent.inert = calendarInbox.inert = false;
  }
}

async function afterSharedChange(current, id, action) {
  if (!current()) return;
  if (['delete', 'leave'].includes(action)) sharedCurrent = null;
  try {
    const list = await refreshCalendars();
    if (!current()) return;
    if (!list) throw new Error('Refresh failed');
    if (action === 'decline') {
      if (sharedDialog.open) showSharedList();
      return;
    }
    if (['delete', 'leave'].includes(action)) return showSharedList();
    const detail = await backend.calendars.detail(id);
    if (!current()) return;
    if (['invite', 'permission', 'remove'].includes(action) && detail.role === 'host') {
      sharedCurrent = detail;
      showPeople();
      if (action === 'invite') sharedStatus.textContent = 'Invitation sent.';
    } else showSharedDetail(detail);
  } catch {
    if (!current()) return;
    const message = 'Saved. Close and reopen to refresh calendars.';
    if (sharedDialog.open) {
      sharedCurrent = null;
      sharedScreen('Shared calendars', `<p>${message}</p>`);
    } else noticeStatus.textContent = message;
  }
}

function changeShared(body, id = sharedCurrent.id) {
  sharedTask(async current => {
    try {
      await backend.calendars.change(id, body);
    } catch (error) {
      if (!current() || error.code !== 404 || !body.friendship) throw error;
      const [detail, graph] = await Promise.all([backend.calendars.detail(id), loadFriends({ quiet: true })]);
      if (!current()) return;
      if (!graph || detail.role !== 'host') throw error;
      sharedCurrent = detail;
      showPeople();
      sharedStatus.textContent = 'The people on this calendar changed. Check the refreshed list.';
      return;
    }
    await afterSharedChange(current, id, body.action);
  });
}

function copyShared(id, subjectId) {
  const subject = state.data.subjects.find(s => s.id === subjectId);
  const item = sharedCurrent.items.find(i => i.id === id);
  sharedTask(async current => {
    const detail = await backend.calendars.detail(sharedCurrent.id);
    if (!current()) return;
    const fresh = detail.items.find(i => i.id === id);
    if (!subject || !state.data.subjects.includes(subject) || !fresh || isPastDate(fresh.date) ||
        JSON.stringify(fresh) !== JSON.stringify(item)) {
      showSharedDetail(detail);
      sharedStatus.textContent = 'Details changed. Check before adding.';
      return;
    }
    const added = !plannerCopy(item) && !alreadyScheduled(subject, item);
    if (added) {
      subject.upcoming.push({ id: `shared-${id}`, name: item.title, type: 'assessment', date: item.date,
        weight: item.weight, notes: '', createdAt: Date.now() });
      saveData(state.data, { skipLeaderboardSync: true });
      render();
    }
    const scrollTop = sharedContent.scrollTop;
    showSharedDetail(detail, document.getElementById('shared-filter')?.value);
    sharedContent.scrollTop = scrollTop;
    const entry = sharedContent.querySelector(`[data-entry="${CSS.escape(id)}"]`);
    const target = entry.querySelector('summary') || entry;
    if (target === entry) target.tabIndex = -1;
    requestAnimationFrame(() => target.focus());
    sharedStatus.textContent = added ? 'Added to your planner.' : 'Already in your planner.';
  });
}

function handleSharedClick(event) {
  const button = event.target.closest('[data-shared]');
  if (!button) return;
  const { value, dataset: { shared: action } } = button;
  if (action === 'close') return sharedDialog.close();
  if (action === 'create') return showSharedCreate();
  if (action === 'back') return value === 'list' ? showSharedList() : showSharedDetail(sharedCurrent);
  if (action === 'open') return sharedTask(async current => {
    const detail = await backend.calendars.detail(value);
    if (current()) showSharedDetail(detail);
  });
  if (action === 'join' || action === 'decline') return changeShared({ action }, value);
  if (action === 'invite-friend' && sharedCurrent?.role === 'host') {
    return openPeoplePicker({ title: sharedCurrent.name, detail: 'Shared calendar', calendar: sharedCurrent });
  }
  if (action === 'people') return sharedTask(async current => {
    const graph = await loadFriends({ quiet: true });
    if (!graph) throw new Error('Friends unavailable');
    if (current()) showPeople();
  });
  if (action === 'edit') return showSharedEditor(sharedCurrent.items.find(i => i.id === value));
  if (action === 'copy') return copyShared(value, button.parentElement.querySelector('select').value);
  const prompts = {
    delete: 'Delete this calendar for everyone? Personal copies will stay.',
    leave: 'Leave this calendar? Your personal copies will stay.',
    remove: `Remove @${sharedCurrent.members.find(m => m.friendship === value)?.username} from this calendar?`,
    erase: 'Remove this shared assessment? Personal copies will stay.',
  };
  if (prompts[action] && window.confirm(prompts[action])) {
    changeShared({ action, ...(action === 'remove' ? { friendship: value } : action === 'erase' ? { item: value } : {}) });
  }
}

sharedOpen.onclick = () => {
  sharedScreen('Shared calendars', '<p>Loading calendars…</p>');
  sharedTask(async current => {
    const list = await refreshCalendars();
    if (current() && list) showSharedList();
    else if (current()) sharedContent.textContent = 'Could not load calendars. Close and reopen to retry.';
  });
};
sharedDialog.onclose = () => {
  sharedPage++;
  sharedCurrent = null;
  sharedContent.replaceChildren();
};
sharedDialog.onclick = calendarInbox.onclick = handleSharedClick;
sharedContent.onchange = event => {
  const select = event.target;
  if (select.id === 'shared-filter') {
    showSharedDetail(sharedCurrent, select.value);
    queueMicrotask(() => document.querySelector('#shared-filter + .choice-button')?.focus());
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
  if (action === 'create') return sharedTask(async current => {
    const { id } = await backend.calendars.create(body.name);
    await afterSharedChange(current, id, action);
  });
  if (action === 'save') {
    body.subject = calendarSubjectName(body.subject);
    body.item = form.dataset.id || null;
    body.weight = body.weight === '' ? null : Number(body.weight);
  }
  changeShared({ action, ...body });
};
