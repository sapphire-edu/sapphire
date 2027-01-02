// Friends: add someone by their exact username, accept or decline, and remove or block. The list a
// student appears on is the only place their marks are compared, so everything here is deliberate:
// no search, no suggestions, no directory.

const friends = {
  loaded: false,
  loading: false,
  error: false,
  friends: [],
  incoming: [],
  outgoing: [],
  blocked: [],
};

let friendsBusy = false;
let friendsLoadId = 0;
let friendsView = 'friends';
let friendsOpener = null;

function friendCounts() {
  return {
    friends: friends.friends.length,
    requests: friends.incoming.length,
  };
}

// A friend's name arrives only once the friendship is accepted, so it leads there and the username
// stays the handle. A request has no name to show and does not need one: it is still a stranger.
function friendRowHtml(name, actions, options = {}) {
  const username = String(name || '');
  const shown = String(options.name || '').trim();
  const status = String(options.status || '').trim();
  const letters = usernameInitials(shown || username);
  const display = shown || `@${username}`;
  const identity = `<span class="friend-line"><span class="friend-name">${escapeHtml(display)}</span>
    ${options.badges?.length ? `<span class="friend-badges" id="friend-pins-${escapeAttr(username)}"></span>` : ''}</span>` + (shown
    ? `<span class="friend-handle">@${escapeHtml(username)}</span>`
    : '');
  return `
    <div class="friend-row${options.pending ? ' friend-row--pending' : ''}" data-username="${escapeAttr(username)}">
      <span class="friend-avatar" aria-hidden="true">${escapeHtml(letters || '?')}</span>
      <span class="friend-identity">
        ${identity}
        ${status ? `<span class="friend-status">${escapeHtml(status)}</span>` : ''}
      </span>
      <span class="friend-actions">${actions}</span>
    </div>
  `;
}

function friendSectionHtml(title, list, rowHtml, options = {}) {
  if (!list.length) return '';
  return `
    <section class="friend-section${options.attention ? ' friend-section--attention' : ''}">
      <div class="friend-section-head">
        <h3 class="friend-section-title">${escapeHtml(title)}</h3>
        <span class="friend-section-count">${list.length}</span>
      </div>
      ${rowHtml}
    </section>
  `;
}

function renderFriends() {
  const body = elements.friendsList;
  if (!body) return;
  const button = (action, label, variant, username) =>
    `<button class="${variant} friend-action" type="button" data-friend-action="${escapeAttr(action)}" data-username="${escapeAttr(username)}">${escapeHtml(label)}</button>`;

  const tabs = document.getElementById('friends-tabs');
  const views = [
    ['friends', 'Friends', friends.friends.length],
    ['classes', 'Classes', 0],
    ['requests', 'Requests', friends.incoming.length + friends.outgoing.length],
    ['blocked', 'Blocked', friends.blocked.length],
  ];
  const focused = tabs.contains(document.activeElement);
  tabs.innerHTML = views.map(([key, title, count]) => `
    <button type="button" data-view-friends="${key}" aria-pressed="${friendsView === key}">
      ${title}${count ? ` <span>${count}</span>` : ''}
    </button>`).join('');
  if (focused) tabs.querySelector('[aria-pressed=true]').focus();
  elements.friendsModal.classList.toggle('show-classes', friendsView === 'classes');
  if (friendsView === 'classes') {
    renderFriendSummary();
    renderLeaderboardBadges();
    classReveal.open();
    return;
  }
  classReveal.close();
  body.setAttribute('aria-busy', String(friends.loading && !friends.loaded));
  if (!friends.loaded && friends.loading) {
    body.innerHTML = `<p class="friends-state" role="status"><span class="friends-spinner" aria-hidden="true"></span>Loading friends…</p>`;
    renderFriendSummary();
    renderLeaderboardBadges();
    return;
  }
  if (!friends.loaded && friends.error) {
    body.innerHTML = `
      <div class="friends-state friends-state--error" role="alert">
        <p class="friends-state-title">Couldn’t load friends</p>
        <p class="friends-state-hint">Check your connection and try again.</p>
        <button type="button" class="ghost-button ghost-button--small" data-friend-action="retry">Try again</button>
      </div>`;
    renderFriendSummary();
    renderLeaderboardBadges();
    return;
  }
  const sections = [
    friendSectionHtml(
      'Received',
      friends.incoming,
      friends.incoming
        .map((friend) =>
          friendRowHtml(
            friend.username,
            button('accept', 'Accept', 'primary-button primary-button--small', friend.username) +
              button('decline', 'Decline', 'ghost-button ghost-button--small', friend.username),
            { pending: true },
          ),
        )
        .join(''),
      { attention: true },
    ),
    friendSectionHtml(
      'Friends',
      friends.friends,
      friends.friends
        .map((friend) =>
          friendRowHtml(
            friend.username,
            `<details name="manage-friend"><summary aria-label="Manage @${escapeAttr(friend.username)}">${iconHtml('lucide:ellipsis')}</summary>
              <span class="friend-dropdown">${button('remove', 'Remove', 'ghost-button ghost-button--small', friend.username)}
              ${button('block', 'Block', 'ghost-button ghost-button--small is-danger', friend.username)}</span></details>`,
            { name: friend.name, badges: friend.badges },
          ),
        )
        .join(''),
    ),
    friendSectionHtml(
      'Sent',
      friends.outgoing,
      friends.outgoing
        .map((friend) =>
          friendRowHtml(
            friend.username,
            button('cancel', 'Cancel', 'ghost-button ghost-button--small', friend.username),
            { status: 'Pending', pending: true },
          ),
        )
        .join(''),
    ),
    friendSectionHtml(
      'Blocked',
      friends.blocked,
      friends.blocked
        .map((friend) =>
          friendRowHtml(
            friend.username,
            button('unblock', 'Unblock', 'ghost-button ghost-button--small', friend.username),
            { status: 'Cannot find you or your marks', pending: true },
          ),
        )
        .join(''),
    ),
  ];

  body.innerHTML = friendsView === 'requests' ? sections[0] + sections[2] || '<p class="muted">No pending requests.</p>'
    : friendsView === 'blocked' ? sections[3] || '<p class="muted">No blocked accounts.</p>'
    : sections[1] || `
    <div class="friends-empty">
      <span class="friends-empty-mark" aria-hidden="true"><i class="ph ph-users-three"></i></span>
      <p class="friends-empty-title">No friends yet</p>
      <p class="friends-empty-hint">Send a request or give a classmate your username. Once you’re friends, you can share assessments.</p>
    </div>
  `;
  for (const friend of friends.friends) {
    const pins = document.getElementById(`friend-pins-${friend.username}`);
    if (pins) renderProfilePins(pins, friend.badges);
  }
  renderFriendSummary();
  renderLeaderboardBadges();
}

function renderFriendSummary() {
  renderNotices();
  const counts = friendCounts();
  if (elements.settingsFriendsSummary) {
    const parts = [];
    parts.push(`${counts.friends} friend${counts.friends === 1 ? '' : 's'}`);
    if (counts.requests) parts.push(`${counts.requests} request${counts.requests === 1 ? '' : 's'}`);
    elements.settingsFriendsSummary.textContent = parts.join(' · ');
  }
  elements.headerFriendsOpen.setAttribute('aria-label', counts.requests
    ? `Friends, ${counts.requests} pending request${counts.requests === 1 ? '' : 's'}`
    : 'Friends');
  for (const badge of [elements.headerFriendsBadge, elements.friendsBadge, elements.leaderboardFriendsBadge]) {
    if (!badge) continue;
    badge.hidden = counts.requests === 0;
    badge.textContent = String(counts.requests);
  }
}

const FRIENDS_NOTE = 'Use their exact username. Only friends can see the averages you share.';

// One line under the field: the format at rest, the failure in place of it when a lookup fails, so
// the message is attached to the control it is about rather than floating as prose.
function setFriendsMessage(message, { error = false } = {}) {
  const node = elements.friendsMessage;
  if (!node) return;
  const text = String(message || '').trim();
  node.textContent = text || FRIENDS_NOTE;
  node.classList.toggle('is-error', Boolean(text) && error);
  const input = elements.friendsAddInput;
  const field = input?.closest('.friends-add-field');
  if (field) field.classList.toggle('is-error', Boolean(text) && error);
  if (input) {
    if (text && error) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

async function loadFriends({ quiet = false } = {}) {
  if (!cloudState.user || !backend.available || !cloudState.cloudReady) {
    friends.loaded = false;
    friends.loading = false;
    friends.error = false;
    friends.friends = [];
    friends.incoming = [];
    friends.outgoing = [];
    friends.blocked = [];
    renderFriends();
    return null;
  }
  const loadId = ++friendsLoadId;
  friends.loading = true;
  friends.error = false;
  renderFriends();
  refreshInvitations();
  refreshCalendars();
  try {
    const value = await backend.friends.list();
    if (loadId !== friendsLoadId) return null;
    friends.loaded = true;
    friends.loading = false;
    friends.error = false;
    friends.friends = Array.isArray(value?.friends) ? value.friends : [];
    friends.incoming = Array.isArray(value?.incoming) ? value.incoming : [];
    friends.outgoing = Array.isArray(value?.outgoing) ? value.outgoing : [];
    friends.blocked = Array.isArray(value?.blocked) ? value.blocked : [];
    study.friendsChanged();
    renderFriends();
    return friends;
  } catch (error) {
    if (loadId === friendsLoadId) {
      friends.loading = false;
      friends.error = true;
      renderFriends();
      if (noticePanel.matches(':popover-open')) {
        noticeStatus.textContent = 'Could not refresh friend requests. Reopen to retry.';
      }
    }
    if (!quiet) console.error('Friends fetch failed:', error);
    return null;
  }
}

// Signing out must not leave the previous account's friends in memory on a shared computer.
function clearFriends() {
  document.getElementById('class-intro').close();
  friendsView = 'friends';
  study.disconnect();
  friendsLoadId++;
  closeModal(elements.friendsModal);
  friendsOpener = null;
  elements.friendsModal.querySelector('.handle-copy').replaceChildren();
  elements.friendsAddInput.value = '';
  setFriendsMessage('');
  clearNotices();
  clearInvitations();
  clearCalendars();
  friends.loaded = false;
  friends.loading = false;
  friends.error = false;
  friends.friends = [];
  friends.incoming = [];
  friends.outgoing = [];
  friends.blocked = [];
  renderFriends();
}

function closeFriendsEditor() {
  if (!elements.friendsModal) return;
  classReveal.close();
  closeModal(elements.friendsModal);
  const opener = friendsOpener;
  friendsOpener = null;
  if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
}

function maybeIntroduceClasses() {
  const id = cloudState.user?.id;
  if (!id || !cloudState.cloudReady || !backend.available || !socialProfile.loaded) return;
  const key = `sapphire-class-intro:${id}`;
  if (safeGetItem(key) || wrappedUi.open || document.querySelector('.modal.is-open, dialog[open]')) return;
  if (CSS.supports('selector(:popover-open)') && document.querySelector('#notifications:popover-open')) return;
  const dialog = document.getElementById('class-intro');
  dialog.returnValue = '';
  dialog.showModal();
  safeSetItem(key, 'seen');
  dialog.onclose = () => {
    if (dialog.returnValue === 'open' && cloudState.user?.id === id) openFriendsEditor('classes');
  };
}

function openFriendsEditor(view) {
  if (!elements.friendsModal) return;
  if (!cloudState.user || !backend.available) return;
  const opener = document.activeElement;
  friendsOpener = opener && opener !== document.body && elements.friendsModal.contains(opener) === false ? opener : null;
  setFriendsMessage('');
  friendsView = view === 'classes' ? 'classes' : friends.incoming.length ? 'requests' : 'friends';
  const copy = elements.friendsModal.querySelector('.handle-copy');
  const handle = `@${profileUsername()}`;
  copy.hidden = !profileUsername();
  copy.innerHTML = `${escapeHtml(handle)} ${iconHtml('lucide:copy')}`;
  copy.setAttribute('aria-label', `Copy your username ${handle}`);
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(handle);
      toast.success('Username copied');
    } catch {
      toast.error('Could not copy', { description: 'Select your username instead.' });
    }
  };
  if (elements.friendsAddInput) elements.friendsAddInput.value = '';
  renderFriends();
  openModal(elements.friendsModal);
  elements.friendsModal.querySelector('.modal-body').scrollTop = 0;
  if (phoneMedia.matches || friendsView === 'classes') {
    document.querySelector('#friends-tabs [aria-pressed=true]').focus({ preventScroll: true });
  } else if (!friends.incoming.length) elements.friendsAddInput?.focus();
  else elements.friendsList.querySelector('button')?.focus();
  loadFriends();
}

async function sendFriendRequest(input, button, message) {
  if (!input || friendsBusy) return;
  const user = cloudState.user;
  if (!user || !cloudState.cloudReady) return;
  const username = input.value.trim().replace(/^@/, '');
  if (!username) {
    message('Type a username to add someone.', { error: true });
    input.focus();
    return;
  }
  if (usernameKey(username) === usernameKey(profileUsername())) {
    message('That is your own username.', { error: true });
    input.focus();
    return;
  }
  friendsBusy = true;
  button.disabled = true;
  input.readOnly = true;
  message('');
  const sending = toast.progress('friend-request', 'Sending request…');
  try {
    const result = await backend.friends.request(username);
    if (user !== cloudState.user) return sending.dismiss();
    input.value = '';
    const accepted = result?.state === 'accepted';
    if (input === elements.friendsAddInput) friendsView = accepted ? 'friends' : 'requests';
    sending.success(accepted ? `You and @${username} are friends now` : `Request sent to @${username}`);
    const graph = await loadFriends({ quiet: true });
    if (user !== cloudState.user) return;
    onFriendsChanged();
    return { graph };
  } catch (error) {
    sending.dismiss();
    if (user !== cloudState.user) return;
    message(friendErrorMessage(error), { error: true });
    input.focus();
  } finally {
    friendsBusy = false;
    button.disabled = false;
    input.readOnly = false;
  }
}

function friendErrorMessage(error) {
  switch (error?.code) {
    case 404:
      return 'No one has that username.';
    case 409:
      return 'You are already friends, or already asked.';
    case 400:
      return 'That username is not valid.';
    case 429:
      return 'Too many lookups. Wait a minute and try again.';
    default:
      return 'Could not do that. Try again in a moment.';
  }
}

async function friendAction(action, username, trigger) {
  if (!username || friendsBusy) return;
  const user = cloudState.user;
  if (action === 'block') {
    const confirmed = await showConfirm({
      title: `Block @${username}?`,
      message: 'This removes your friendship. They can no longer find you or see your marks, and unblocking does not bring the friendship back.',
      confirmLabel: 'Block',
      danger: true,
    });
    if (!confirmed) {
      if (trigger) trigger.focus();
      return;
    }
  }
  friendsBusy = true;
  const row = trigger?.closest('.friend-row');
  const rowButtons = row ? [...row.querySelectorAll('button')] : [];
  rowButtons.forEach(control => { control.disabled = true; });
  const pending = {
    accept: `Accepting @${username}…`,
    decline: `Declining @${username}…`,
    cancel: `Cancelling request to @${username}…`,
    remove: `Removing @${username}…`,
    block: `Blocking @${username}…`,
    unblock: `Unblocking @${username}…`,
  };
  const updating = trigger && pending[action] ? toast.progress('friend-action', pending[action].replace('…', '')) : null;
  try {
    if (action === 'accept') await backend.friends.accept(username);
    else if (action === 'decline') await backend.friends.decline(username);
    else if (action === 'cancel') await backend.friends.remove(username);
    else if (action === 'remove') await backend.friends.remove(username);
    else if (action === 'block') await backend.friends.block(username);
    else if (action === 'unblock') await backend.friends.unblock(username);
    else return;
    if (user !== cloudState.user) return updating?.dismiss();
    if (action === 'accept' || action === 'decline') {
      friends.incoming = friends.incoming.filter(friend => friend.username !== username);
      renderFriends();
    }
    await loadFriends({ quiet: true });
    if (user !== cloudState.user) return;
    onFriendsChanged();
    if (action === 'accept') updating?.success(`You and @${username} are friends now`);
    else if (action === 'block') updating?.success(`Blocked @${username}`, { description: 'They cannot find you.' });
    else updating?.dismiss();
    if (trigger) {
      const next = elements.friendsList.querySelector('[data-friend-action]') || elements.friendsAddInput;
      if (next) next.focus();
    }
  } catch (error) {
    updating?.dismiss();
    if (user !== cloudState.user) return;
    setFriendsMessage(friendErrorMessage(error), { error: true });
    return friendErrorMessage(error);
  } finally {
    friendsBusy = false;
    rowButtons.forEach(control => { if (control.isConnected) control.disabled = false; });
  }
}

// Any change to the graph changes what the leaderboard may show, so re-read it.
function onFriendsChanged() {
  if (typeof fetchLeaderboard === 'function') fetchLeaderboard();
}

function initFriends() {
  document.getElementById('friends-tabs').onclick = event => {
    const tab = event.target.closest('button');
    if (!tab) return;
    friendsView = tab.dataset.viewFriends;
    elements.friendsModal.querySelector('.modal-body').scrollTop = 0;
    renderFriends();
  };
  for (const button of [elements.headerFriendsOpen, elements.settingsFriendsOpen, elements.leaderboardFriendsOpen]) {
    if (button) button.addEventListener('click', openFriendsEditor);
  }
  if (elements.friendsModal) {
    const manage = () => elements.friendsModal.querySelector('details[name=manage-friend][open]');
    elements.friendsModal.addEventListener('keydown', event => {
      const menu = manage();
      if (menu && event.key === 'Escape') {
        event.stopPropagation();
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    });
    elements.friendsModal.addEventListener('click', (event) => {
      const menu = manage();
      if (menu && !event.target.closest('summary')) menu.open = false;
      const trigger = event.target.closest('details[name=manage-friend] summary');
      if (trigger) {
        const bottom = elements.friendsModal.querySelector('.modal-body').getBoundingClientRect().bottom;
        trigger.parentElement.classList.toggle('above', bottom - trigger.getBoundingClientRect().bottom < 110);
      }
      if (event.target.closest('[data-action="close-friends"]')) {
        closeFriendsEditor();
        return;
      }
      const action = event.target.closest('[data-friend-action]');
      if (!action) return;
      if (action.dataset.friendAction === 'retry') {
        loadFriends();
        return;
      }
      friendAction(action.dataset.friendAction, action.dataset.username, action);
    });
    elements.friendsModal.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      event.stopPropagation();
      const focusable = [...elements.friendsModal.querySelectorAll('button, input, summary, select, textarea, [href]')]
        .filter(el => !el.disabled && !el.hidden && el.getClientRects().length);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!elements.friendsModal.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }
  if (elements.friendsAddForm) {
    elements.friendsAddForm.addEventListener('submit', (event) => {
      event.preventDefault();
      sendFriendRequest(elements.friendsAddInput, elements.friendsAddButton, setFriendsMessage);
    });
  }
  if (typeof cloudState !== 'undefined') renderFriendSummary();
}
