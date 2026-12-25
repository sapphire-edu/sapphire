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

function sharedButton(action, label, primary = false, value = '') {
  const style = primary ? 'primary-button' : 'ghost-button';
  return `<button type="button" class="${style} ${style}--small" data-shared="${action}"
    value="${escapeAttr(value)}">${escapeHtml(label)}</button>`;
}

function renderCalendarNotices() {
  sharedOpen.hidden = !cloudState.user || !cloudState.cloudReady;
  const notices = sharedOpen.hidden ? [] : sharedList.filter(c => c.role === 'pending' || c.revision);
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
  sharedScreen('Shared calendars', `
    <p>Invite friends to plan assessments together. Only the assessments you choose go into your planner.</p>
    ${joined.map(c => `<button type="button" class="shared-row shared-link" data-shared="open" value="${escapeAttr(c.id)}">
      <i class="ph lu lu-users" aria-hidden="true"></i>
      <span><strong>${escapeHtml(c.name)}</strong>
        <small>${c.role === 'host' ? 'You host' : `${sharedRoles[c.role]} · Hosted by @${escapeHtml(c.host)}`}</small>
      </span><i class="ph lu lu-chevron-right" aria-hidden="true"></i></button>`).join('')}
    ${sharedList.length > joined.length ? '<p>Respond to invitations in Notifications.</p>' : ''}
    <form data-form="create">
      <label class="field">New calendar<input name="name" required maxlength="80" placeholder="Year 12 science" /></label>
      <button class="primary-button primary-button--small">Create calendar</button>
    </form>`);
}

function showPeople() {
  const members = sharedCurrent.members;
  const available = friends.friends.filter(f => f.friendship && !members.some(m => m.friendship === f.friendship));
  const options = role => Object.entries(sharedRoles).filter(([key]) => key !== 'host')
    .map(([key, label]) => `<option value="${key}" ${key === role ? 'selected' : ''}>${label}</option>`).join('');
  sharedScreen('People', `
    <p>Editors can add, change and remove assessments. Only you can manage access.</p>
    ${available.length ? `<form data-form="invite">
      <label class="field">Friend<select name="friendship" required>
        <option value="">Choose a friend</option>
        ${available.map(f => `<option value="${escapeAttr(f.friendship)}">@${escapeHtml(f.username)}</option>`).join('')}
      </select></label>
      <label class="field">Access<select name="role">${options('reader')}</select></label>
      <button class="primary-button primary-button--small">Send invite</button>
    </form>` : '<p>Add friends on the Leaderboard to invite more people.</p>'}
    ${members.map(m => `<div class="shared-row">
      <span><strong>@${escapeHtml(m.username)}</strong><small>${m.joined ? 'Joined' : 'Invited'}</small></span>
      <label class="field"><select data-permission="${escapeAttr(m.friendship)}" aria-label="Access for @${escapeAttr(m.username)}">
        ${options(m.role)}</select></label>
      ${sharedButton('remove', 'Remove', false, m.friendship)}
    </div>`).join('')}`, 'detail');
}

function showSharedEditor(item) {
  sharedScreen(item ? 'Edit assessment' : 'New assessment', `
    <p>Everyone in ${escapeHtml(sharedCurrent.name)} can see these details. Your marks and notes stay private.</p>
    <form data-form="save" data-id="${escapeAttr(item?.id || '')}">
      <label class="field">Assessment<input name="title" required maxlength="200" value="${escapeAttr(item?.title || '')}"></label>
      <label class="field">Subject<input name="subject" required maxlength="200" value="${escapeAttr(item?.subject || '')}"></label>
      <label class="field">Due date<input name="date" type="date" required min="${schoolDate()}" value="${escapeAttr(item?.date)}"></label>
      <label class="field">Weight (%) · optional<input name="weight" type="number" min="0" max="100" step="any" value="${escapeAttr(item?.weight)}"></label>
      <div class="invite-actions"><button class="primary-button primary-button--small">Save assessment</button>
      ${item ? sharedButton('erase', 'Remove', false, item.id) : ''}</div>
    </form>`, 'detail');
}

function plannerCopy(item) {
  const source = `shared-${item.id}`;
  return state.data.subjects.some(s => s.upcoming.some(a => a.id === source) ||
    s.assessments.some(a => a.sharedSource === source));
}

function showSharedDetail(calendar) {
  sharedCurrent = calendar;
  const host = calendar.role === 'host';
  const edit = calendar.role !== 'reader';
  const subjects = state.data.subjects;
  sharedScreen(calendar.name, `
    <div class="shared-tools">
      <strong>${sharedRoles[calendar.role]}</strong>
      ${host ? sharedButton('people', 'People') : ''}
      ${edit ? sharedButton('edit', 'New assessment', true) : ''}
    </div>
    <p>Choose what to copy to your planner. Later changes won’t overwrite your copies.</p>
    ${calendar.items.length ? '' : '<p>No assessments yet.</p>'}
    ${calendar.items.map(item => {
      const matches = subjects.filter(s => invitationKey(s.name) === invitationKey(item.subject));
      const added = plannerCopy(item);
      const past = isPastDate(item.date);
      const weight = item.weight == null ? '' : ` · ${Number(item.weight)}%`;
      return `<div class="shared-row" data-entry="${escapeAttr(item.id)}">
        <time datetime="${escapeAttr(item.date)}">${escapeHtml(formatDate(item.date))}<small>${escapeHtml(item.date.slice(0, 4))}</small></time>
        <div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subject)}${weight}</small>
          <div class="shared-copy">
          ${added || past ? `<small>${added ? 'In your planner' : 'Past assessment'}</small>` : `
            <label class="field"><select aria-label="Your subject for ${escapeAttr(item.title)}">
              <option value="">${subjects.length ? 'Choose your subject' : 'Create a subject first'}</option>
              ${subjects.map(s => `<option value="${escapeAttr(s.id)}" ${matches.length === 1 && matches[0] === s ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}
            </select></label>${sharedButton('copy', 'Add to planner', false, item.id)}`}
          ${edit ? sharedButton('edit', 'Edit', false, item.id) : ''}</div>
        </div></div>`;
    }).join('')}
    ${sharedButton(host ? 'delete' : 'leave', host ? 'Delete calendar' : 'Leave calendar')}`, 'list');
  sharedContent.querySelectorAll('select').forEach(updateCopyButton);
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
    if (action === 'decline') return;
    if (['delete', 'leave'].includes(action)) return showSharedList();
    const detail = await backend.calendars.detail(id);
    if (!current()) return;
    if (['invite', 'permission', 'remove'].includes(action) && detail.role === 'host') {
      sharedCurrent = detail;
      showPeople();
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
    if (!plannerCopy(item) && !alreadyScheduled(subject, item)) {
      subject.upcoming.push({ id: `shared-${id}`, name: item.title, type: 'assessment', date: item.date,
        weight: item.weight, notes: '', createdAt: Date.now() });
      saveData(state.data, { skipLeaderboardSync: true });
      render();
    }
    showSharedDetail(detail);
  });
}

function handleSharedClick(event) {
  const button = event.target.closest('[data-shared]');
  if (!button) return;
  const { value, dataset: { shared: action } } = button;
  if (action === 'close') return sharedDialog.close();
  if (action === 'back') return value === 'list' ? showSharedList() : showSharedDetail(sharedCurrent);
  if (action === 'open') return sharedTask(async current => {
    const detail = await backend.calendars.detail(value);
    if (current()) showSharedDetail(detail);
  });
  if (action === 'join' || action === 'decline') return changeShared({ action }, value);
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
    body.item = form.dataset.id || null;
    body.weight = body.weight === '' ? null : Number(body.weight);
  }
  changeShared({ action, ...body });
};
