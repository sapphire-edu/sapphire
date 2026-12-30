// The cloud backend: Clerk session tokens over the Rust API, behind a document-shaped interface.
function createClerkBackend(apiBase) {
  const api = apiBase === '/api' ? apiBase : new URL(apiBase).origin;
  const pageSize = 100;
  let clerk = null;
  let sessionId = null;
  const signInRequired = () => Object.assign(new Error('Sign in to access cloud data.'), { code: 401 });
  const sessionUnavailable = () => Object.assign(new Error('Waiting for a fresh sign-in token.'), { code: 503 });
  const signInParam = 'sapphire-sign-in';
  let callbackHandled = false;
  let explicitlySignedOut = false;

  function signInUrl(redirect, step) {
    const url = new URL(redirect);
    url.searchParams.set(signInParam, step);
    return url.href;
  }

  async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
    const session = clerk?.session;
    const owner = cloudState.user?.id;
    // A sign-in in a different tab must not write this page's gradebook to the new account.
    const sameSession = () => !explicitlySignedOut && session?.status === 'active' && session.id === sessionId
      && clerk.session?.id === sessionId && clerk.session.status === 'active'
      && (method === 'GET' || (owner && cloudState.user?.id === owner));
    async function send(token) {
      if (!sameSession()) throw signInRequired();
      if (!token) throw sessionUnavailable();
      return fetch(api + path, {
        method, signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }
    if (!sameSession()) throw signInRequired();
    const token = await session.getToken();
    let response;
    if (token) response = await send(token);
    // The API rejects invalid tokens before running any read or write handler.
    if (!token || response.status === 401) {
      if (!sameSession()) throw signInRequired();
      if (signal?.aborted) throw signal.reason;
      response = await send(await session.getToken({ skipCache: true }));
    }
    if (!sameSession()) throw signInRequired();
    if (response.status === 401) throw sessionUnavailable();
    if (!response.ok) {
      throw Object.assign(new Error(`Sapphire API: ${response.status} ${response.statusText}`), { code: response.status });
    }
    return response;
  }

  async function restoreSession(recheck) {
    if (!explicitlySignedOut && !clerk.session && clerk.client && (recheck || clerk.status === 'degraded')) {
      const client = await clerk.client.reload();
      const active = client.signedInSessions.filter((session) => session.status === 'active');
      const previous = active.find((session) => session.id === (sessionId ?? client.lastActiveSessionId));
      if (!explicitlySignedOut && !clerk.session) {
        const session = previous ?? (sessionId === null && active.length === 1 ? active[0] : null);
        if (session) await clerk.setActive({ session: session.id });
        else if (sessionId !== null && active.length) window.location.reload();
      }
    }
    if (sessionId === null && clerk.session?.status === 'active') sessionId = clerk.session.id;
  }

  async function get(path) {
    return (await request(path)).json();
  }

  async function listAll(path) {
    const docs = [];
    const query = new URLSearchParams({ limit: pageSize });
    while (true) {
      const page = await get(`${path}?${query}`);
      docs.push(...page);
      if (page.length < pageSize) return docs;
      query.set('cursor', page[page.length - 1].id);
    }
  }

  // One authenticated SSE connection serves leaderboard, Study and presence. Each new stream
  // starts with a refresh so changes during token renewal or a network outage aren't missed.
  const listeners = { leaderboard: new Set(), presence: new Set(), study: new Set() };
  let connection = null;
  let retry = null;
  let failures = 0;
  let liveStatus = '';
  let onLiveStatusChange;

  function setLiveStatus(status) {
    if (liveStatus === status) return;
    liveStatus = status;
    onLiveStatusChange?.(status);
  }

  function hasListeners() {
    return Object.values(listeners).some(group => group.size);
  }

  function notify(topic) {
    for (const [name, callbacks] of Object.entries(listeners)) {
      if (topic === name || topic === 'refresh') callbacks.forEach((callback) => callback({ refresh: true }));
    }
  }

  async function connect() {
    if (connection || !hasListeners()) return;
    if (!navigator.onLine) {
      setLiveStatus('Offline');
      return;
    }
    const controller = new AbortController();
    connection = controller;
    const { signal } = controller;
    if (!liveStatus || liveStatus === 'Offline') setLiveStatus('Connecting…');
    let lastFrame = 0;
    let openedAt = 0;
    let watchdog;
    let delay = 800;
    function timedOut() {
      // Detach the old attempt even if the SDK was still waiting for a token.
      controller.abort();
      if (connection !== controller) return;
      connection = null;
      retry = setTimeout(connect, liveFallback());
    }
    try {
      watchdog = setTimeout(timedOut, 25000);
      const response = await request('/events', { signal, headers: { Accept: 'text/event-stream' } });
      if (!response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
        throw new Error('Live updates unavailable');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) break;
        if (!lastFrame) openedAt = Date.now();
        lastFrame = Date.now();
        clearTimeout(watchdog);
        watchdog = setTimeout(timedOut, 25000);
        setLiveStatus('Live updates on');
        const lines = (pending + decoder.decode(value, { stream: true })).split('\n');
        pending = lines.pop();
        // /events emits a single ASCII data line per event, plus keepalive comments.
        for (const line of lines) {
          if (line.startsWith('data:')) notify(line.slice(5).trim());
        }
      }
      if (!signal.aborted && (!openedAt || lastFrame - openedAt < 3000)) delay = liveFallback();
      else if (!signal.aborted) failures = 0;
    } catch (_) {
      if (!signal.aborted) delay = liveFallback();
    } finally {
      clearTimeout(watchdog);
      controller.abort();
      if (connection === controller) {
        connection = null;
        retry = setTimeout(connect, delay);
      }
    }
  }

  function liveFallback() {
    setLiveStatus('Reconnecting live updates…');
    notify('refresh');
    const delay = Math.min(30000, 2000 * 2 ** failures);
    failures = Math.min(failures + 1, 4);
    return delay;
  }

  function stopLiveUpdates() {
    connection?.abort();
    connection = null;
    clearTimeout(retry);
    failures = 0;
    setLiveStatus('');
  }

  function bindLiveUpdates(statusChanged) {
    onLiveStatusChange = statusChanged;
    window.addEventListener('offline', () => {
      stopLiveUpdates();
      if (hasListeners()) setLiveStatus('Offline');
    });
    window.addEventListener('online', () => {
      clearTimeout(retry);
      connect();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || connection) return;
      clearTimeout(retry);
      connect();
    });
  }

  function subscribe(topic, callback) {
    listeners[topic].add(callback);
    if (!connection) {
      clearTimeout(retry);
      connect();
    }
    return () => {
      listeners[topic].delete(callback);
      if (!hasListeners()) stopLiveUpdates();
    };
  }

  const markPath = (id) => `/leaderboard/${encodeURIComponent(id)}`;
  const friendPath = (username) => `/friends/${encodeURIComponent(username)}`;
  return {
    get available() { return Boolean(clerk); },
    async init(onSessionChange, onLiveStatusChange) {
      if (clerk) return true;
      if (!window.Clerk) return false;
      await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
      if (!window.Clerk.loaded) return false;
      clerk = window.Clerk;
      sessionId = clerk.session?.status === 'active' ? clerk.session.id : null;
      let lastActive = sessionId;
      clerk.addListener(({ session }) => {
        if (session === undefined) return;
        const active = session?.status === 'active' ? session.id : null;
        if (active === lastActive) return;
        lastActive = active;
        if (active && sessionId !== null && active !== sessionId) {
          window.location.reload();
        } else {
          onSessionChange?.(Boolean(active));
        }
      }, { skipInitialEmit: true });
      bindLiveUpdates(onLiveStatusChange);
      return true;
    },
    auth: {
      get returning() { return new URL(window.location.href).searchParams.has(signInParam); },
      get hasSession() { return clerk?.session?.status === 'active'; },
      async completeSignIn() {
        const url = new URL(window.location.href);
        if (callbackHandled || url.searchParams.get(signInParam) !== 'callback') return;
        // Let Clerk complete the Google OAuth exchange and transfer first-time users to sign-up.
        // Clerk's hosted flow remains available for any additional verification it requires.
        const redirect = signInUrl(url, 'return');
        await clerk.handleRedirectCallback({
          signInUrl: redirect,
          signUpUrl: redirect,
          signInForceRedirectUrl: redirect,
          signUpForceRedirectUrl: redirect,
        });
        callbackHandled = true;
      },
      clearSignInReturn() {
        const url = new URL(window.location.href);
        if (!url.searchParams.has(signInParam)) return;
        url.searchParams.delete(signInParam);
        window.history.replaceState(window.history.state, '', url);
      },
      async currentUser({ recheck = false } = {}) {
        await restoreSession(recheck);
        const me = await get('/me');
        return { ...me, avatarUrl: clerk.user?.imageUrl };
      },
      async signIn(redirect) {
        explicitlySignedOut = false;
        const complete = signInUrl(redirect, 'return');
        try {
          await clerk.client.signIn.authenticateWithRedirect({
            strategy: 'oauth_google',
            redirectUrl: signInUrl(redirect, 'callback'),
            redirectUrlComplete: complete,
          });
        } catch (error) {
          if (!navigator.onLine) throw error;
          await clerk.redirectToSignIn({ signInForceRedirectUrl: complete, signUpForceRedirectUrl: complete });
        }
      },
      async signOut() {
        const url = new URL(window.location.href);
        url.searchParams.delete(signInParam);
        explicitlySignedOut = true;
        try {
          safeRemoveItem(plannerOwnerKey);
          await clerk.signOut({ redirectUrl: url.href });
        } catch (error) {
          explicitlySignedOut = false;
          if (plannerOwner) safeSetItem(plannerOwnerKey, plannerOwner);
          throw error;
        }
      },
    },
    data: {
      get() { return get('/me/data'); },
      save(_userId, fields) { return request('/me/data', { method: 'PUT', body: fields }); },
      remove() { return request('/me/data', { method: 'DELETE' }); },
    },
    study: {
      subscribe(callback) { return subscribe('study', callback); },
      list(history) { return get(history ? '/study' : '/study?compact=true'); },
      async change(body, history, signal) {
        return (await request(history ? '/study' : '/study?compact=true', { method: 'POST', body, signal })).json();
      },
    },
    calendars: {
      list() { return get('/calendars'); },
      detail(id) { return get(`/calendars/${encodeURIComponent(id)}`); },
      async create(name) { return (await request('/calendars', { method: 'POST', body: { name } })).json(); },
      change(id, body) { return request(`/calendars/${encodeURIComponent(id)}`, { method: 'POST', body }); },
    },
    invitations: {
      list() { return get('/assessment-shares'); },
      send(body) { return request('/assessment-shares', { method: 'POST', body }); },
      resolve(id) { return request(`/assessment-shares/${encodeURIComponent(id)}`, { method: 'DELETE' }); },
    },
    friends: {
      classes() { return get('/classes'); },
      shareClasses(body) { return request('/classes', { method: 'PUT', body }); },
      confirmClass(body) { return request('/classes', { method: 'POST', body }); },
      list() { return get('/friends'); },
      async request(username) {
        const response = await request('/friends', { method: 'POST', body: { username } });
        return response.json();
      },
      accept(username) { return request(friendPath(username) + '/accept', { method: 'POST' }); },
      decline(username) { return request(friendPath(username) + '/decline', { method: 'POST' }); },
      remove(username) { return request(friendPath(username), { method: 'DELETE' }); },
      block(username) { return request(friendPath(username) + '/block', { method: 'PUT' }); },
      unblock(username) { return request(friendPath(username) + '/block', { method: 'DELETE' }); },
    },
    profile: {
      get() { return get('/me/profile'); },
      pin(badges) { return request('/me/badges', { method: 'PUT', body: badges }); },
      async save(fields) {
        const response = await request('/me/profile', { method: 'PUT', body: fields });
        return response.json();
      },
    },
    leaderboard: {
      listAll() { return listAll('/leaderboard'); },
      get(id) { return get(markPath(id)); },
      upsert(id, fields) { return request(markPath(id), { method: 'PUT', body: fields }); },
      update(id, fields) { return request(markPath(id), { method: 'PUT', body: fields, headers: { 'If-Match': '*' } }); },
      remove(id) { return request(markPath(id), { method: 'DELETE' }); },
      subscribe(callback) { return subscribe('leaderboard', callback); },
    },
    presence: {
      beat() { return request('/presence', { method: 'PUT' }); },
      // One row per student who is online, so the whole list arrives in a single response.
      listAll() { return get('/presence'); },
      subscribe(callback) { return subscribe('presence', callback); },
    },
    schedules: {
      list(limit = 50) { return get(`/schedules?limit=${encodeURIComponent(limit)}`); },
    },
  };
}
