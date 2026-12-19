// Presence: friends write a lastSeen heartbeat while the app is open, and the leaderboard
// shows who's online within the heartbeat window or when they were last seen.

const PRESENCE_HEARTBEAT_MS = 25 * 1000;
const PRESENCE_ONLINE_MS = 60 * 1000;
const PRESENCE_REPAINT_MS = 5 * 1000;

let presenceByUser = {};
let presenceFetchId = 0;
let presenceRunning = false;
let presenceHeartbeatTimer = null;
let presenceRepaintTimer = null;
let presenceRefreshTimer = null;
let presenceUnsubscribe = null;
let presenceEventsBound = false;

function canUsePresence() {
  return Boolean(cloudState.enabled && cloudState.user?.isFriend && backend.available);
}

function startPresence() {
  if (presenceRunning || !canUsePresence()) return;
  presenceRunning = true;
  bindPresenceEvents();
  sendPresenceHeartbeat();
  fetchPresence();
  presenceHeartbeatTimer = setInterval(() => {
    if (document.visibilityState === 'visible') sendPresenceHeartbeat();
  }, PRESENCE_HEARTBEAT_MS);
  // Keeps "5m ago" ticking and lets stale online dots lapse without refetching.
  presenceRepaintTimer = setInterval(paintPresence, PRESENCE_REPAINT_MS);
  startPresenceLive();
}

function stopPresence() {
  presenceRunning = false;
  clearInterval(presenceHeartbeatTimer);
  clearInterval(presenceRepaintTimer);
  clearTimeout(presenceRefreshTimer);
  presenceHeartbeatTimer = null;
  presenceRepaintTimer = null;
  presenceRefreshTimer = null;
  if (presenceUnsubscribe) {
    try {
      presenceUnsubscribe();
    } catch (_) {}
    presenceUnsubscribe = null;
  }
  presenceByUser = {};
  paintPresence();
}

function bindPresenceEvents() {
  if (presenceEventsBound) return;
  presenceEventsBound = true;
  // Coming back refreshes everyone; leaving stamps one last heartbeat so "last seen" is accurate.
  document.addEventListener('visibilitychange', () => {
    if (!presenceRunning) return;
    sendPresenceHeartbeat();
    if (document.visibilityState === 'visible') fetchPresence();
  });
  window.addEventListener('online', () => {
    if (presenceRunning && document.visibilityState === 'visible') sendPresenceHeartbeat();
  });
}

async function sendPresenceHeartbeat() {
  if (!presenceRunning || !canUsePresence()) return;
  try {
    await backend.presence.beat();
  } catch (error) {
    console.error('Presence heartbeat failed:', error);
  }
}

async function fetchPresence() {
  if (!canUsePresence()) return;
  const fetchId = ++presenceFetchId;
  const next = {};
  try {
    (await backend.presence.listAll()).forEach((doc) => recordPresence(next, doc));
  } catch (err) {
    console.error('Presence fetch error:', err);
    return;
  }
  if (!presenceRunning || fetchId !== presenceFetchId) return;
  presenceByUser = next;
  paintPresence();
}

function recordPresence(target, doc) {
  // Keyed by username: the one identity another student is allowed to see.
  const time = Date.parse(doc?.lastSeen);
  const key = usernameKey(doc?.username);
  if (!key || Number.isNaN(time)) return;
  target[key] = time;
}

function startPresenceLive() {
  if (presenceUnsubscribe) return;
  try {
    presenceUnsubscribe = backend.presence.subscribe(({ refresh, deleted, doc }) => {
      if (refresh) {
        clearTimeout(presenceRefreshTimer);
        presenceRefreshTimer = setTimeout(fetchPresence, 200);
        return;
      }
      if (deleted) {
        delete presenceByUser[usernameKey(doc?.username)];
      } else {
        recordPresence(presenceByUser, doc);
      }
      paintPresence();
    });
  } catch (err) {
    console.error('Presence live updates unavailable:', err);
  }
}

// { online, label } for a student, or null when they've never sent a heartbeat.
function presenceFor(username, now = Date.now()) {
  const key = usernameKey(username);
  // You're online the moment you're looking, even before your first heartbeat lands.
  if (
    key &&
    key === usernameKey(profileUsername()) &&
    presenceRunning &&
    document.visibilityState === 'visible'
  ) {
    return { online: true, label: 'Online' };
  }
  const lastSeen = presenceByUser[key];
  if (!lastSeen) return null;
  if (now - lastSeen < PRESENCE_ONLINE_MS) return { online: true, label: 'Online' };
  return { online: false, label: `Seen ${formatLastSeen(lastSeen, now)}` };
}

function formatLastSeen(time, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const dayStart = (t) => new Date(new Date(t).toDateString()).getTime();
  const days = Math.round((dayStart(now) - dayStart(time)) / 86400000);
  if (days <= 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

// Fills the presence placeholders the leaderboard rows and popup render, in place.
function paintPresence() {
  const now = Date.now();
  document.querySelectorAll('[data-presence-for]').forEach((el) => {
    const presence = presenceFor(el.dataset.presenceFor, now);
    if (el.classList.contains('lb-presence-dot')) {
      el.hidden = !presence?.online;
      el.title = presence?.online ? 'Online' : '';
    } else {
      el.textContent = presence ? `${presence.label} · ` : '';
      el.classList.toggle('is-online', Boolean(presence?.online));
    }
  });
}
