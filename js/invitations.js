const assessmentPicker = document.getElementById('assessment-picker');
const assessmentInbox = document.getElementById('assessment-inbox');
let invitations = [];
let inboxLoad = 0;

function setupAssessmentPicker(subject, item) {
  const picker = assessmentPicker;
  picker.open = false;
  picker.hidden = !cloudState.user || !cloudState.cloudReady || !item || !item.date ||
    isPastDate(item.date) || normalizeUpcomingType(item.type) !== 'assessment';
  const list = picker.querySelector('#assessment-recipients');
  const status = picker.querySelector('[role="status"]');
  const send = picker.querySelector('button');
  list.replaceChildren();
  status.textContent = '';
  send.disabled = true;
  picker.ontoggle = null;
  send.onclick = null;
  if (picker.hidden) return;

  const user = cloudState.user;
  const current = () => user === cloudState.user && pendingUpcomingEdit?.upcomingId === item.id &&
    pendingUpcomingEdit.subjectId === subject.id && !picker.hidden;
  const selected = () => [...list.querySelectorAll('input:checked')].map(input => input.value);
  list.onchange = () => {
    const count = selected().length;
    send.disabled = !count || count > 50;
    status.textContent = count > 50 ? 'Choose up to 50 friends at a time.' : '';
  };
  picker.ontoggle = async () => {
    if (!picker.open || !current()) return;
    send.disabled = true;
    list.replaceChildren();
    status.textContent = 'Loading friends…';
    const graph = await loadFriends({ quiet: true });
    if (!current() || !picker.open) return;
    if (!graph) {
      status.textContent = 'Could not load friends. Close and reopen to retry.';
      return;
    }
    status.textContent = graph.friends.length ? '' : 'Add friends on the Leaderboard first.';
    list.innerHTML = graph.friends.map(friend => `
      <label>
        <input type="checkbox" value="${escapeAttr(friend.username)}">
        <i class="ph lu lu-check" aria-hidden="true"></i>
        <span>${escapeHtml(friend.name || friend.username)} <span class="muted">@${escapeHtml(friend.username)}</span></span>
      </label>`).join('');
  };
  send.onclick = async () => {
    if (!current()) return;
    const form = new FormData(elements.upcomingForm);
    if (form.get('subjectId') !== subject.id || form.get('upcomingType') !== 'assessment' ||
        form.get('upcomingName').trim() !== item.name || form.get('upcomingDate') !== item.date ||
        form.get('upcomingWeight') !== String(item.weight ?? '')) {
      status.textContent = 'Save your changes before sharing.';
      return;
    }
    const recipients = selected();
    send.disabled = true;
    list.querySelectorAll('input').forEach(input => { input.disabled = true; });
    status.textContent = 'Sending…';
    try {
      await backend.invitations.send({
        recipients, title: item.name, subject: subject.name, date: item.date, weight: item.weight ?? null,
      });
      if (!current()) return;
      list.replaceChildren();
      status.textContent = `Sent to ${recipients.length} ${recipients.length === 1 ? 'friend' : 'friends'}.`;
    } catch (error) {
      if (!current()) return;
      status.textContent = error.code === 404 ? 'Friend list changed. Reopen to refresh.' : 'Could not send. Try again.';
      if (error.code !== 404) {
        list.querySelectorAll('input').forEach(input => { input.disabled = false; });
        send.disabled = false;
      }
    }
  };
}

function clearInvitations() {
  inboxLoad++;
  invitations = [];
  setupAssessmentPicker(null, null);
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
    normalizeUpcomingType(item.type) === 'assessment' && item.date === invite.date &&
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
      const button = event.target.closest('button');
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
        row.querySelector('[role="status"]').textContent = 'Could not update. Try again.';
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
