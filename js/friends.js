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
function friendRowHtml(name, actions, displayName) {
  const username = String(name || '');
  const shown = String(displayName || '').trim();
  const letters = usernameInitials(shown || username);
  const identity = shown
    ? `<span class="friend-name">${escapeHtml(shown)}</span><span class="friend-handle">@${escapeHtml(username)}</span>`
    : `<span class="friend-name">@${escapeHtml(username)}</span>`;
  return `
    <div class="friend-row" data-username="${escapeAttr(username)}">
      <span class="lb-avatar v2-only" aria-hidden="true">${escapeHtml(letters || '?')}</span>
      <span class="friend-identity">${identity}</span>
      <span class="friend-actions">${actions}</span>
    </div>
  `;
}

function renderFriends() {
  const body = elements.friendsList;
  if (!body) return;
  const button = (action, label, variant, username) =>
    `<button class="${variant} friend-action" type="button" data-friend-action="${escapeAttr(action)}" data-username="${escapeAttr(username)}">${escapeHtml(label)}</button>`;

  const sections = [];
  if (friends.incoming.length) {
    sections.push(`
      <section class="friend-section">
        <div class="friend-section-title">Requests</div>
        ${friends.incoming
          .map((friend) =>
            friendRowHtml(
              friend.username,
              button('accept', 'Accept', 'primary-button primary-button--small', friend.username) +
                button('decline', 'Decline', 'ghost-button ghost-button--small', friend.username),
            ),
          )
          .join('')}
      </section>
    `);
  }
  if (friends.friends.length) {
    sections.push(`
      <section class="friend-section">
        <div class="friend-section-title">Friends</div>
        ${friends.friends
          .map((friend) =>
            friendRowHtml(
              friend.username,
              button('remove', 'Remove', 'ghost-button ghost-button--small', friend.username) +
                button('block', 'Block', 'ghost-button ghost-button--small is-danger', friend.username),
              friend.name,
            ),
          )
          .join('')}
      </section>
    `);
  }
  if (friends.outgoing.length) {
    sections.push(`
      <section class="friend-section">
        <div class="friend-section-title">Sent</div>
        ${friends.outgoing
          .map((friend) =>
            friendRowHtml(
              friend.username,
              `<span class="friend-pending">Waiting</span>` +
                button('cancel', 'Cancel', 'ghost-button ghost-button--small', friend.username),
            ),
          )
          .join('')}
      </section>
    `);
  }
  if (friends.blocked.length) {
    sections.push(`
      <section class="friend-section">
        <div class="friend-section-title">Blocked</div>
        ${friends.blocked
          .map((friend) =>
            friendRowHtml(
              friend.username,
              button('unblock', 'Unblock', 'ghost-button ghost-button--small', friend.username),
            ),
          )
          .join('')}
      </section>
    `);
  }
  body.innerHTML = sections.length
    ? sections.join('')
    : `<div class="empty-state friend-empty">
        <strong>No friends yet</strong>
        <span>Add someone by their exact username and they'll appear on your leaderboard once they accept.</span>
      </div>`;
  renderFriendSummary();
}

function renderFriendSummary() {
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

function setFriendsMessage(message) {
  setInlineMessage(elements.friendsMessage, message);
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
    if (!quiet) console.error('Friends fetch failed:', error);
    return null;
  }
}

// Signing out must not leave the previous account's friends in memory on a shared computer.
function clearFriends() {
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
    setFriendsMessage('Type a username.');
    return;
  }
  if (usernameKey(username) === usernameKey(profileUsername())) {
    setFriendsMessage('That is your own username.');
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
    setFriendsMessage(friendErrorMessage(error));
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
  friendsBusy = true;
  try {
    if (action === 'accept') await backend.friends.accept(username);
    else if (action === 'decline') await backend.friends.decline(username);
    else if (action === 'cancel') await backend.friends.remove(username);
    else if (action === 'remove') await backend.friends.remove(username);
    else if (action === 'block') await backend.friends.block(username);
    else if (action === 'unblock') await backend.friends.unblock(username);
    else return;
    await loadFriends({ quiet: true });
    onFriendsChanged();
    setFriendsMessage(
      action === 'accept'
        ? `You and @${username} are friends now.`
        : action === 'block'
          ? `Blocked @${username}. They cannot find you.`
          : '',
    );
  } catch (error) {
    setFriendsMessage(friendErrorMessage(error));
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
