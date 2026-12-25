// Friends: add someone by their exact username, accept or decline, and remove or block. The list a
// student appears on is the only place their marks are compared, so everything here is deliberate:
// no search, no suggestions, no directory.

const friends = {
  loaded: false,
  friends: [],
  incoming: [],
  outgoing: [],
  blocked: [],
};

let friendsBusy = false;
let friendsLoadId = 0;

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
  const identity = shown
    ? `<span class="friend-name">${escapeHtml(shown)}</span><span class="friend-handle">@${escapeHtml(username)}</span>`
    : `<span class="friend-name">@${escapeHtml(username)}</span>`;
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

  const sections = [
    friendSectionHtml(
      'Requests',
      friends.incoming,
      friends.incoming
        .map((friend) =>
          friendRowHtml(
            friend.username,
            button('accept', 'Accept', 'primary-button primary-button--small', friend.username) +
              button('decline', 'Decline', 'ghost-button ghost-button--small', friend.username),
            { status: 'Wants to compare marks', pending: true },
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
            button('remove', 'Remove', 'ghost-button ghost-button--small', friend.username) +
              button('block', 'Block', 'ghost-button ghost-button--small is-danger', friend.username),
            { name: friend.name },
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
            { status: 'Waiting for them to accept', pending: true },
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
  ].join('');

  body.innerHTML = sections || `
    <div class="friends-empty">
      <span class="friends-empty-mark" aria-hidden="true"><i class="ph ph-users-three"></i></span>
      <p class="friends-empty-title">No friends yet</p>
      <p class="friends-empty-hint">Add someone by their exact username above. Your averages appear side by side once they accept.</p>
    </div>
  `;
  renderFriendSummary();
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
  for (const badge of [elements.friendsBadge, elements.leaderboardFriendsBadge]) {
    if (!badge) continue;
    badge.hidden = counts.requests === 0;
    badge.textContent = String(counts.requests);
  }
}

const FRIENDS_NOTE = 'Exact username. They accept before either of you shares anything.';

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
    friends.friends = [];
    friends.incoming = [];
    friends.outgoing = [];
    friends.blocked = [];
    renderFriends();
    return null;
  }
  const loadId = ++friendsLoadId;
  refreshInvitations();
  refreshCalendars();
  try {
    const value = await backend.friends.list();
    if (loadId !== friendsLoadId) return null;
    friends.loaded = true;
    friends.friends = Array.isArray(value?.friends) ? value.friends : [];
    friends.incoming = Array.isArray(value?.incoming) ? value.incoming : [];
    friends.outgoing = Array.isArray(value?.outgoing) ? value.outgoing : [];
    friends.blocked = Array.isArray(value?.blocked) ? value.blocked : [];
    renderFriends();
    return friends;
  } catch (error) {
    if (loadId === friendsLoadId && noticePanel.matches(':popover-open')) {
      noticeStatus.textContent = 'Could not refresh friend requests. Reopen to retry.';
    }
    if (!quiet) console.error('Friends fetch failed:', error);
    return null;
  }
}

// Signing out must not leave the previous account's friends in memory on a shared computer.
function clearFriends() {
  friendsLoadId++;
  clearNotices();
  clearInvitations();
  clearCalendars();
  friends.loaded = false;
  friends.friends = [];
  friends.incoming = [];
  friends.outgoing = [];
  friends.blocked = [];
  renderFriends();
}

function openFriendsEditor() {
  if (!elements.friendsModal) return;
  if (!cloudState.user || !backend.available) return;
  setFriendsMessage('');
  if (elements.friendsAddInput) elements.friendsAddInput.value = '';
  renderFriends();
  openModal(elements.friendsModal);
  elements.friendsAddInput?.focus();
  loadFriends();
}

async function sendFriendRequest() {
  const input = elements.friendsAddInput;
  if (!input || friendsBusy) return;
  const username = input.value.trim().replace(/^@/, '');
  if (!username) {
    setFriendsMessage('Type a username to add someone.', { error: true });
    elements.friendsAddInput?.focus();
    return;
  }
  if (usernameKey(username) === usernameKey(profileUsername())) {
    setFriendsMessage('That is your own username.', { error: true });
    elements.friendsAddInput?.focus();
    return;
  }
  friendsBusy = true;
  if (elements.friendsAddButton) elements.friendsAddButton.disabled = true;
  try {
    const result = await backend.friends.request(username);
    input.value = '';
    setFriendsMessage(result?.state === 'accepted' ? 'You are friends now.' : 'Request sent.');
    await loadFriends({ quiet: true });
    onFriendsChanged();
  } catch (error) {
    setFriendsMessage(friendErrorMessage(error), { error: true });
    elements.friendsAddInput?.focus();
  } finally {
    friendsBusy = false;
    if (elements.friendsAddButton) elements.friendsAddButton.disabled = false;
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

async function friendAction(action, username) {
  if (!username || friendsBusy) return;
  const user = cloudState.user;
  friendsBusy = true;
  try {
    if (action === 'accept') await backend.friends.accept(username);
    else if (action === 'decline') await backend.friends.decline(username);
    else if (action === 'cancel') await backend.friends.remove(username);
    else if (action === 'remove') await backend.friends.remove(username);
    else if (action === 'block') await backend.friends.block(username);
    else if (action === 'unblock') await backend.friends.unblock(username);
    else return;
    if (user !== cloudState.user) return;
    if (action === 'accept' || action === 'decline') {
      friends.incoming = friends.incoming.filter(friend => friend.username !== username);
      renderFriends();
    }
    await loadFriends({ quiet: true });
    if (user !== cloudState.user) return;
    onFriendsChanged();
    setFriendsMessage(
      action === 'accept'
        ? `You and @${username} are friends now.`
        : action === 'block'
          ? `Blocked @${username}. They cannot find you.`
          : '',
    );
  } catch (error) {
    if (user !== cloudState.user) return;
    setFriendsMessage(friendErrorMessage(error), { error: true });
    return friendErrorMessage(error);
  } finally {
    friendsBusy = false;
  }
}

// Any change to the graph changes what the leaderboard may show, so re-read it.
function onFriendsChanged() {
  if (typeof fetchLeaderboard === 'function') fetchLeaderboard();
}

function initFriends() {
  for (const button of [elements.settingsFriendsOpen, elements.leaderboardFriendsOpen]) {
    if (button) button.addEventListener('click', openFriendsEditor);
  }
  if (elements.friendsModal) {
    elements.friendsModal.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="close-friends"]')) {
        closeModal(elements.friendsModal);
        return;
      }
      const action = event.target.closest('[data-friend-action]');
      if (action) friendAction(action.dataset.friendAction, action.dataset.username);
    });
  }
  if (elements.friendsAddForm) {
    elements.friendsAddForm.addEventListener('submit', (event) => {
      event.preventDefault();
      sendFriendRequest();
    });
  }
  if (typeof cloudState !== 'undefined') renderFriendSummary();
}
