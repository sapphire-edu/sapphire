const NOTIFY_KEY = 'sapphire-notifications';

const NOTIFY_SENT_KEY = 'sapphire-notifications-sent';

const NOTIFY_SEEN_KEY = 'sapphire-notifications-seen';

const NOTIFY_DEFAULT_LEADS = [1, 0];

const noticePanel = document.getElementById('notifications');
const noticeBell = document.getElementById('notifications-open');
const noticeStatus = document.getElementById('notice-status');
const requestList = document.getElementById('request-inbox');
const reminderList = document.getElementById('reminder-inbox');
let seenNotices = new Set();

function noticeOwner() {
  return cloudState.user?.id || 'local';
}

function loadSeenNotices() {
  try {
    const parsed = JSON.parse(safeGetItem(NOTIFY_SEEN_KEY) || '{}');
    const keys = parsed && parsed[noticeOwner()];
    return new Set(Array.isArray(keys) ? keys : []);
  } catch (error) {
    return new Set();
  }
}

function saveSeenNotices(keys) {
  try {
    const parsed = JSON.parse(safeGetItem(NOTIFY_SEEN_KEY) || '{}');
    const store = parsed && typeof parsed === 'object' ? parsed : {};
    store[noticeOwner()] = Array.from(keys);
    safeSetItem(NOTIFY_SEEN_KEY, JSON.stringify(store));
  } catch (error) {
    // storage is optional; unread still works for this session
  }
}

function clearNotices() {
  noticePanel.hidePopover();
  requestList.replaceChildren();
  reminderList.replaceChildren();
  noticeStatus.textContent = '';
  seenNotices.clear();
}

function renderNotices() {
  const calendarKeys = renderCalendarNotices();
  const requests = cloudState.cloudReady ? friends.incoming : [];
  const reminders = upcomingReminders(loadNotifySettings().leads, dateStringValue(schoolDate()));
  const keys = [
    ...calendarKeys,
    ...requests.map(friend => `friend:${friend.username}:${friend.at}`),
    ...invitations.map(invite => `invite:${invite.id}`),
    ...reminders.map(({ key, reached }) => `due:${key}:${reached[0]}`),
  ];
  const open = noticePanel.matches(':popover-open');
  const persisted = loadSeenNotices();
  const unread = !open && keys.some(key => !persisted.has(key));
  noticeBell.classList.toggle('has-unread', unread);
  noticeBell.setAttribute('aria-label', unread ? 'Notifications, unread' : 'Notifications');
  if (!open) return;
  seenNotices = new Set(keys);
  saveSeenNotices(seenNotices);
  document.getElementById('notice-empty').hidden = keys.length > 0;
  const requestHtml = requests.map(({ username }) => `
    <div class="notice-row" data-username="${escapeAttr(username)}">
      <span class="friend-avatar" style="--tone:${hashString(username) % 360}" aria-hidden="true">${escapeHtml(usernameInitials(username))}</span>
      <div>
        <strong>@${escapeHtml(username)}</strong>
        <small>Friend request</small>
        <div class="invite-actions">
          <button type="button" class="primary-button primary-button--small" data-response="accept">Accept</button>
          <button type="button" class="ghost-button ghost-button--small" data-response="decline">Decline</button>
        </div>
      </div>
    </div>`).join('');
  if (requestList.innerHTML !== requestHtml) requestList.innerHTML = requestHtml;
  const reminderHtml = reminders.map(({ subject, item, days }) => `
    <button type="button" class="notice-row" data-subject="${escapeAttr(subject.id)}" data-item="${escapeAttr(item.id)}">
      <i class="ph lu lu-clock" aria-hidden="true"></i>
      <span><strong>${escapeHtml(item.name || (item.type === 'homework' ? 'Homework' : 'Assessment'))}</strong>
        <small>${escapeHtml(subject.name)} · Due ${describeNotifyDays(days)}</small>
      </span>
      <i class="ph lu lu-chevron-right" aria-hidden="true"></i>
    </button>`).join('');
  if (reminderList.innerHTML !== reminderHtml) reminderList.innerHTML = reminderHtml;
}

function initNoticePanel() {
  noticePanel.addEventListener('toggle', () => {
    if (!noticePanel.matches(':popover-open')) return;
    noticeStatus.textContent = '';
    noticePanel.scrollTop = 0;
    renderNotices();
    if (cloudState.cloudReady) loadFriends({ quiet: true });
  });
  noticePanel.addEventListener('click', async event => {
    const reminder = event.target.closest('[data-item]');
    if (reminder) {
      noticePanel.hidePopover();
      openUpcomingEditor(reminder.dataset.subject, reminder.dataset.item);
      return;
    }
    const button = event.target.closest('[data-response]');
    if (!button || friendsBusy || !cloudState.cloudReady) return;
    const user = cloudState.user;
    const row = button.closest('[data-username]');
    const label = button.textContent;
    row.querySelectorAll('button').forEach(control => { control.disabled = true; });
    button.textContent = button.dataset.response === 'accept' ? 'Accepting…' : 'Declining…';
    noticeStatus.textContent = '';
    const error = await friendAction(button.dataset.response, row.dataset.username);
    if (cloudState.user !== user) return;
    button.textContent = label;
    row.querySelectorAll('button').forEach(control => { control.disabled = false; });
    noticeStatus.textContent = error || '';
    if (!row.isConnected && noticePanel.matches(':popover-open')) noticePanel.querySelector('.icon-button').focus();
  });
  window.addEventListener('focus', () => {
    renderNotices();
    if (cloudState.cloudReady) loadFriends({ quiet: true });
  });
}

function loadNotifySettings() {
  try {
    const parsed = JSON.parse(safeGetItem(NOTIFY_KEY) || 'null');
    if (parsed && typeof parsed === 'object') {
      const leads = Array.isArray(parsed.leads)
        ? parsed.leads.filter((n) => [0, 1, 3, 7].includes(n))
        : NOTIFY_DEFAULT_LEADS;
      return { enabled: Boolean(parsed.enabled), leads };
    }
  } catch (error) {
    // fall through to defaults
  }
  return { enabled: false, leads: [...NOTIFY_DEFAULT_LEADS] };
}

function saveNotifySettings(settings) {
  safeSetItem(NOTIFY_KEY, JSON.stringify(settings));
}

function loadNotifySent() {
  try {
    const parsed = JSON.parse(safeGetItem(NOTIFY_SENT_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    return {};
  }
}

function notificationsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function describeNotifyDays(days) {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

function upcomingReminders(leads, todayUtc) {
  const due = [];

  (state.data.subjects || []).forEach((subject) => {
    pendingSubjectItems(subject).forEach((item) => {
      const dateValue = dateStringValue(item.date);
      if (!dateValue) return;
      const days = Math.round((dateValue - todayUtc) / 86400000);
      if (days < 0) return;
      // The nearest lead time that has been reached (e.g. 1 day beats 1 week).
      const reached = leads.filter((lead) => days <= lead).sort((a, b) => a - b);
      if (!reached.length) return;
      const key = `${subject.id}:${item.id || item.name}:${item.date}`;
      due.push({ subject, item, days, key, reached });
    });
  });

  return due.sort((a, b) => a.days - b.days);
}

function checkReminders() {
  renderNotices();
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  const settings = loadNotifySettings();
  if (!settings.enabled || !settings.leads.length) return;
  const nowDate = new Date();
  const todayUtc = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const sent = loadNotifySent();
  const due = upcomingReminders(settings.leads, todayUtc).filter(({ key, reached }) => {
    const already = new Set(sent[key] || []);
    if (already.has(reached[0])) return false;
    reached.forEach((lead) => already.add(lead));
    sent[key] = Array.from(already);
    return true;
  });
  Object.keys(sent).forEach((key) => {
    const date = key.slice(key.lastIndexOf(':') + 1);
    if (dateStringValue(date) < todayUtc) delete sent[key];
  });
  safeSetItem(NOTIFY_SENT_KEY, JSON.stringify(sent));
  if (!due.length) return;

  const label = (entry) => {
    const kind = normalizeUpcomingType(entry.item.type) === 'homework' ? 'Homework' : 'Assessment';
    return `${entry.subject.name}: ${entry.item.name || kind} (${describeNotifyDays(entry.days)})`;
  };
  try {
    if (due.length === 1) {
      new Notification('Sapphire reminder', { body: label(due[0]), icon: 'favicon.png', tag: 'sapphire-reminder' });
    } else {
      new Notification(`${due.length} things coming up`, {
        body: due.slice(0, 4).map(label).join('\n') + (due.length > 4 ? `\n+${due.length - 4} more` : ''),
        icon: 'favicon.png',
        tag: 'sapphire-reminder',
      });
    }
  } catch (error) {
    // Some mobile browsers only allow notifications from a service worker.
  }
}

function syncNotifyUI() {
  const toggle = document.getElementById('notify-enabled');
  const leadsBox = document.getElementById('notify-leads');
  const messageEl = document.getElementById('notify-message');
  if (!toggle || !leadsBox) return;
  const settings = loadNotifySettings();
  const supported = notificationsSupported();
  const blocked = supported && Notification.permission === 'denied';
  toggle.checked = supported && settings.enabled && Notification.permission === 'granted';
  toggle.disabled = !supported || blocked;
  leadsBox.querySelectorAll('[data-notify-lead]').forEach((input) => {
    input.checked = settings.leads.includes(Number(input.dataset.notifyLead));
    input.disabled = !toggle.checked;
  });
  if (messageEl) {
    messageEl.textContent = !supported ? 'This browser does not support notifications.'
      : blocked ? 'Notifications are blocked. Allow them in your browser site settings.'
      : '';
  }
}

function initNotifications() {
  initNoticePanel();
  const toggle = document.getElementById('notify-enabled');
  const leadsBox = document.getElementById('notify-leads');
  if (!toggle || !leadsBox) return;

  toggle.addEventListener('change', async () => {
    const settings = loadNotifySettings();
    if (toggle.checked) {
      let permission = Notification.permission;
      if (permission === 'default') permission = await Notification.requestPermission();
      settings.enabled = permission === 'granted';
      saveNotifySettings(settings);
      syncNotifyUI();
      if (settings.enabled) {
        toast.success('Reminders on');
        checkReminders();
      } else {
        toast.warning('Permission was not granted', { description: 'Allow notifications in your browser site settings.' });
      }
    } else {
      settings.enabled = false;
      saveNotifySettings(settings);
      syncNotifyUI();
      toast.info('Reminders off');
    }
  });

  leadsBox.addEventListener('change', () => {
    const settings = loadNotifySettings();
    settings.leads = Array.from(leadsBox.querySelectorAll('[data-notify-lead]'))
      .filter((input) => input.checked)
      .map((input) => Number(input.dataset.notifyLead));
    saveNotifySettings(settings);
    checkReminders();
  });

  syncNotifyUI();
  checkReminders();
  setInterval(() => {
    checkReminders();
    if (!document.hidden && cloudState.cloudReady) loadFriends({ quiet: true });
  }, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkReminders();
  });
}
