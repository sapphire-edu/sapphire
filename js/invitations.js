const assessmentPicker = document.getElementById('assessment-picker');
const assessmentInbox = document.getElementById('assessment-inbox');
let invitations = [];
let inboxLoad = 0;

const peoplePicker = document.getElementById('people-picker');

function setupAssessmentPicker(subject, item) {
  const form = elements.upcomingForm;
  const share = document.getElementById('assessment-share');
  const date = form.elements.upcomingDate;
  const saved = () => item && form.elements.subjectId.value === subject.id && item.date === date.value &&
    item.name === form.elements.upcomingName.value.trim() && normalizeUpcomingType(item.type) === 'assessment' &&
    String(item.weight ?? '') === form.elements.upcomingWeight.value;
  function refresh() {
    share.hidden = form.elements.upcomingType.value !== 'assessment';
    assessmentPicker.hidden = !cloudState.user || !cloudState.cloudReady ||
      (date.value && isPastDate(date.value));
    share.querySelector('span').textContent = saved() ? 'Share' : 'Save & share';
  }
  form.oninput = refresh;
  refresh();
  share.onclick = () => {
    if (saved()) shareAssessment(subject, item);
    else form.requestSubmit(document.getElementById('save-to-share'));
  };
  document.getElementById('assessment-add').onclick = () => {
    if (!form.reportValidity() || isPastDate(date.value)) return;
    const title = form.elements.upcomingName.value.trim();
    const course = state.data.subjects.find(s => s.id === form.elements.subjectId.value);
    const weight = form.elements.upcomingWeight;
    if (!course) return setUpcomingMessage('Choose a subject first.');
    if (!title || [...title].length > 200) return setUpcomingMessage('Enter a title of up to 200 characters.');
    if (weight.valueAsNumber > 100) return setUpcomingMessage('Shared assessments can weigh up to 100%.');
    setUpcomingMessage('');
    openCalendarPicker({
      title, type: normalizeUpcomingType(form.elements.upcomingType.value), subject: calendarSubjectName(course.name), date: date.value,
      weight: form.elements.upcomingType.value === 'homework' || weight.value === '' ? null : weight.valueAsNumber,
    });
  };
}

function shareAssessment(subject, item) {
  if (!item || isPastDate(item.date) || normalizeUpcomingType(item.type) !== 'assessment') return;
  const details = { title: item.name, subject: subject.name, date: item.date, weight: item.weight ?? null };
  openPeoplePicker({
    title: item.name, date: item.date,
    detail: subject.name + (item.weight == null ? '' : ` · ${item.weight}%`),
    send: async recipients => {
      const current = getUpcomingItem(subject.id, item.id);
      if (!current || current.subject.name !== details.subject || current.upcoming.name !== details.title ||
          current.upcoming.date !== details.date || isPastDate(details.date) ||
          normalizeUpcomingType(current.upcoming.type) !== 'assessment' || (current.upcoming.weight ?? null) !== details.weight) {
        throw new Error('Assessment changed');
      }
      await backend.invitations.send({ recipients, ...details });
    },
  });
}

function showSharingPicker(heading, title, detail, date, content) {
  const due = date && calendarDateFromKey(date);
  peoplePicker.innerHTML = `
    <header><h2 id="people-title">${heading}</h2>
      <button class="icon-button" aria-label="Close">${iconHtml('lucide:x')}</button></header>
    <div class="people-context">
      <div>${due ? `<strong>${due.getDate()}</strong>${due.toLocaleString('en-AU', { month: 'short' })}` : iconHtml('lucide:calendar-days')}</div>
      <span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(detail)}${due ? ` · ${due.getFullYear()}` : ''}</small></span>
    </div>
    ${content}
    <p class="people-status" role="status"></p>`;
  peoplePicker.querySelector('header button').onclick = () => peoplePicker.close();
  peoplePicker.onclose = () => { if (!peoplePicker.open) peoplePicker.replaceChildren(); };
  peoplePicker.showModal();
}

async function openPeoplePicker({ title, detail, date, calendar, send }) {
  const user = cloudState.user;
  if (!user || !cloudState.cloudReady) return;
  const dialog = peoplePicker;
  const current = () => user === cloudState.user && cloudState.cloudReady && dialog.open && dialog.contains(list);
  showSharingPicker(calendar ? 'Invite a friend' : 'Share assessment', title, detail, date, `
    <div class="people-tools">
      <label class="field"><input type="search" autocomplete="off" aria-label="Search friends" placeholder="Search"></label>
      <button class="ghost-button with-icon" aria-expanded="false">${iconHtml('lucide:user-plus')}Add friend</button>
    </div>
    <form class="friends-add" autocomplete="off" hidden>
      <label class="friends-add-label" for="people-handle">Exact username</label>
      <div class="friends-add-row">
        <div class="profile-username-field friends-add-field"><span class="profile-username-prefix">@</span>
          <input id="people-handle" placeholder="Username" maxlength="21" autocapitalize="none" spellcheck="false"></div>
        <button class="primary-button">Send request</button>
      </div>
      <p role="status" class="friends-note">A request won’t share this ${calendar ? 'calendar' : 'assessment'}.</p>
    </form>
    <div class="people-list"></div>
    <button class="people-selection ghost-button" hidden></button>
    <footer>
      ${calendar ? `<label class="field">Access<select name="role">${roleOptions('reader')}</select></label>` : ''}
      <small>${calendar ? 'Readers can copy assessments. Editors can also add, edit and remove them.' : 'Notes and marks stay private.'}</small>
      <button class="primary-button" disabled>${calendar ? 'Send invite' : 'Send'}</button>
    </footer>`);
  const list = dialog.querySelector('.people-list');
  const status = dialog.querySelector('.people-status');
  const search = dialog.querySelector('input[type=search]');
  const add = dialog.querySelector('.people-tools button');
  const submit = dialog.querySelector('footer .primary-button');
  const selection = dialog.querySelector('.people-selection');
  const form = dialog.querySelector('form');
  const input = form.querySelector('input');
  const note = form.querySelector('p');
  const selected = () => [...list.querySelectorAll(':checked')].map(field => field.value);
  const showSelection = () => {
    const hidden = list.querySelectorAll('label[hidden] :checked').length;
    selection.hidden = !hidden;
    selection.textContent = `Show ${hidden} selected outside this search`;
  };
  let busy = false;
  const update = () => {
    const count = selected().length;
    submit.disabled = busy || !count || count > 50;
    showSelection();
    if (!calendar) submit.textContent = count ? `Send to ${count}` : 'Send';
    status.textContent = count > 50 ? 'Choose up to 50 friends.' : '';
  };
  const filter = () => {
    const query = usernameKey(search.value);
    list.querySelectorAll('label').forEach(row => { row.hidden = !usernameKey(row.textContent).includes(query); });
    const empty = list.querySelector('p');
    if (empty) empty.hidden = !!list.querySelector('label:not([hidden])');
    showSelection();
  };
  function renderRecipients(graph) {
    if (!current()) return;
    if (!graph) {
      list.replaceChildren();
      update();
      status.textContent = 'Could not load friends. Reopen to retry.';
      return;
    }
    const available = graph.friends.filter(f => !calendar || (f.friendship && !calendar.members.some(m => m.friendship === f.friendship)));
    const previous = selected();
    list.innerHTML = available.map(f => {
      const value = calendar ? f.friendship : f.username;
      return `<label>
        <span class="friend-avatar" aria-hidden="true">${escapeHtml(usernameInitials(f.name || f.username))}</span>
        <span class="friend-identity"><strong>${escapeHtml(f.name || `@${f.username}`)}</strong>
          ${f.name ? `<small>@${escapeHtml(f.username)}</small>` : ''}</span>
        <input type="${calendar ? 'radio' : 'checkbox'}" name="recipient" value="${escapeAttr(value)}" ${previous.includes(value) ? 'checked' : ''}>
      </label>`;
    }).join('') + `<p>${available.length ? 'No matching friends.' : calendar && graph.friends.length ?
      'Everyone has been invited.' : 'Add a friend to get started.'}</p>`;
    filter();
    update();
  }
  search.focus();
  add.onclick = () => {
    form.hidden = !form.hidden;
    add.setAttribute('aria-expanded', String(!form.hidden));
    (form.hidden ? search : input).focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    submit.disabled = true;
    const result = await sendFriendRequest(input, form.querySelector('button'), (text, { error = false } = {}) => {
      const value = String(text || '').trim();
      const invalid = Boolean(value) && error;
      note.textContent = value || `A request won’t share this ${calendar ? 'calendar' : 'assessment'}.`;
      note.classList.toggle('is-error', invalid);
      const field = form.querySelector('.friends-add-field');
      if (field) field.classList.toggle('is-error', invalid);
      if (invalid) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    });
    busy = false;
    if (current()) {
      if (result) renderRecipients(result.graph);
      else update();
    }
  };
  search.oninput = filter;
  selection.onclick = () => {
    search.value = '';
    filter();
    search.focus();
  };
  list.onchange = update;
  submit.onclick = async () => {
    const recipients = selected();
    if (!current() || !recipients.length || recipients.length > 50 || submit.disabled) return;
    if (calendar) {
      if (calendar !== sharedCurrent || calendar.role !== 'host') return;
      dialog.close();
      changeShared({ action: 'invite', friendship: recipients[0], role: dialog.querySelector('select').value });
      return;
    }
    busy = submit.disabled = true;
    list.inert = form.inert = add.disabled = search.disabled = true;
    status.textContent = '';
    const sending = toast.progress('share-send', 'Sending…');
    try {
      await send(recipients);
      if (!current()) return sending.dismiss();
      sending.success(`Sent to ${recipients.length} ${recipients.length === 1 ? 'friend' : 'friends'}`);
      dialog.querySelector('.people-tools').hidden = form.hidden = selection.hidden = true;
      list.querySelectorAll('label').forEach(row => { row.hidden = !row.querySelector(':checked'); });
      list.querySelector('p').hidden = true;
      submit.textContent = 'Done';
      submit.disabled = false;
      submit.onclick = () => dialog.close();
      submit.focus();
    } catch (error) {
      sending.dismiss();
      if (!current()) return;
      status.textContent = error.code === 404 ? 'Friend list changed. Reopen to refresh.' : 'Could not send. Check the assessment and try again.';
      if (error.code !== 404) {
        list.inert = form.inert = add.disabled = search.disabled = busy = submit.disabled = false;
      }
    }
  };
  status.textContent = 'Loading friends…';
  renderRecipients(await loadFriends({ quiet: true }));
}

function clearInvitations() {
  inboxLoad++;
  invitations = [];
  assessmentPicker.hidden = true;
  peoplePicker.close();
  peoplePicker.replaceChildren();
  renderInvitations();
}

async function refreshInvitations() {
  if (!cloudState.user || !cloudState.cloudReady) return;
  const load = ++inboxLoad;
  try {
    const items = await backend.invitations.list();
    if (load !== inboxLoad) return;
    const next = items.filter(item => !isPastDate(item.date));
    if (JSON.stringify(next) === JSON.stringify(invitations)) return;
    invitations = next;
    renderInvitations();
  } catch {
    if (load === inboxLoad && noticePanel.matches(':popover-open')) {
      noticeStatus.textContent = 'Could not refresh shared assessments. Reopen to retry.';
    }
  }
}

function invitationKey(name) {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function alreadyScheduled(subject, invite) {
  return [...subject.upcoming, ...subject.assessments].some(item =>
    normalizeUpcomingType(item.type) === normalizeUpcomingType(invite.type) && item.date === invite.date &&
    invitationKey(item.name) === invitationKey(invite.title));
}

function renderInvitations() {
  invitations = invitations.filter(invite => !isPastDate(invite.date));
  renderNotices();
  assessmentInbox.hidden = !invitations.length;
  assessmentInbox.innerHTML = invitations.map(invite => {
    const subjects = state.data.subjects;
    const matches = subjects.filter(subject => invitationKey(subject.name) === invitationKey(invite.subject));
    const subject = matches.length === 1 ? matches[0] : null;
    const weight = invite.weight == null ? '' : ` · ${Number(invite.weight)}%`;
    return `<div class="notice-row" data-id="${escapeAttr(invite.id)}">
      <i class="ph lu lu-calendar-plus" aria-hidden="true"></i>
      <div>
      <strong>${escapeHtml(invite.title)}</strong>
      <small>Shared by @${escapeHtml(invite.sender)}</small>
      <small>${escapeHtml(invite.subject)} · ${escapeHtml(formatDate(invite.date))} ${escapeHtml(invite.date.slice(0, 4))}${weight}</small>
      ${subject ? '' : `<label class="field"><select aria-label="Your subject">
        <option value="">${subjects.length ? 'Choose your subject' : 'Create a subject first'}</option>
        ${subjects.map(s => `<option value="${escapeAttr(s.id)}">${escapeHtml(s.name)}</option>`).join('')}
      </select></label>`}
      <div class="invite-actions">
        <button type="button" class="primary-button primary-button--small" data-add>Add to calendar</button>
        <button type="button" class="ghost-button ghost-button--small">Dismiss</button>
      </div>
      <span role="status" class="muted"></span>
      </div>
    </div>`;
  }).join('');
  for (const row of assessmentInbox.children) {
    const invite = invitations.find(item => item.id === row.dataset.id);
    const select = row.querySelector('select');
    const target = () => state.data.subjects.find(subject => select
      ? subject.id === select.value : invitationKey(subject.name) === invitationKey(invite.subject));
    const add = row.querySelector('[data-add]');
    const update = () => {
      const subject = target();
      const duplicate = subject && alreadyScheduled(subject, invite);
      add.disabled = !subject || duplicate;
      add.textContent = duplicate ? 'Already added' : 'Add to calendar';
    };
    if (select) select.onchange = update;
    update();
    row.onclick = async event => {
      const button = event.target.closest('.invite-actions button');
      if (!button || !cloudState.cloudReady) return;
      const user = cloudState.user;
      const subject = target();
      row.querySelectorAll('button,select').forEach(control => { control.disabled = true; });
      try {
        await backend.invitations.resolve(invite.id);
      } catch (error) {
        if (user !== cloudState.user) return;
        if (error.code === 404) {
          invitations = invitations.filter(item => item.id !== invite.id);
          renderInvitations();
          return refreshInvitations();
        }
        toast.error('Could not update invitation', { description: 'Try again.' });
        row.querySelectorAll('button,select').forEach(control => { control.disabled = false; });
        update();
        return;
      }
      if (!user || user !== cloudState.user) return;
      inboxLoad++;
      invitations = invitations.filter(item => item.id !== invite.id);
      if (button === add && state.data.subjects.includes(subject) && !alreadyScheduled(subject, invite)) {
        subject.upcoming.push({
          id: cryptoRandomId(), name: invite.title, date: invite.date, type: 'assessment',
          weight: invite.weight, notes: '', createdAt: Date.now(),
        });
        saveData(state.data, { skipLeaderboardSync: true });
        render();
      } else {
        renderInvitations();
      }
      if (noticePanel.matches(':popover-open')) noticePanel.querySelector('.icon-button').focus();
    };
  }
}
