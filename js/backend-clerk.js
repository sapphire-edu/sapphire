// The same user/document interface as the Appwrite adapter, using Clerk session tokens.
function createClerkBackend(apiBase) {
  const api = apiBase === '/api' ? apiBase : new URL(apiBase).origin;
  const pageSize = 100;
  let clerk = null;
  let sessionId = null;
  const signInRequired = () => Object.assign(new Error('Sign in to access cloud data.'), { code: 401 });

  async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
    const session = clerk?.session;
    // A sign-in in a different tab must not write this page's gradebook to the new account.
    const sameSession = () => session?.status === 'active' && session.id === sessionId
      && clerk.session?.id === sessionId && clerk.session.status === 'active';
    async function send(token) {
      if (!token || !sameSession()) throw signInRequired();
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
    // A cached Clerk token may have expired or been issued for another Sapphire origin.
    if (!token || (response.status === 401 && method === 'GET')) {
      if (!sameSession()) throw signInRequired();
      if (signal?.aborted) throw signal.reason;
      response = await send(await session.getToken({ skipCache: true }));
    }
    if (!sameSession()) throw signInRequired();
    if (!response.ok) {
      throw Object.assign(new Error(`Sapphire API: ${response.status} ${response.statusText}`), { code: response.status });
    }
    return response;
  }

  async function restoreSession(recheck) {
    if (sessionId === null && !clerk.session && clerk.client && (recheck || clerk.status === 'degraded')) {
      const client = await clerk.client.reload();
      const active = client.signedInSessions.filter((session) => session.status === 'active');
      const previous = active.find((session) => session.id === client.lastActiveSessionId);
      if (!clerk.session && sessionId === null) {
        const session = previous ?? (active.length === 1 ? active[0] : null);
        if (session) await clerk.setActive({ session: session.id });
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

  // One authenticated SSE connection serves both views. On disconnect, refetch on the next
  // connection's initial refresh; when streaming is unavailable, refetch every 30 seconds.
  const listeners = { leaderboard: new Set(), presence: new Set() };
  let connection = null;
  let retry = null;

  function notify(topic) {
    for (const [name, callbacks] of Object.entries(listeners)) {
      if (topic === name || topic === 'refresh') callbacks.forEach((callback) => callback({ refresh: true }));
    }
  }

  async function connect() {
    connection = new AbortController();
    const { signal } = connection;
    let delay = 1000;
    try {
      const response = await request('/events', { signal });
      if (!response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
        throw new Error('Live updates unavailable');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (pending + decoder.decode(value, { stream: true })).split('\n');
        pending = lines.pop();
        // /events emits a single ASCII data line per event, plus keepalive comments.
        for (const line of lines) {
          if (line.startsWith('data:')) notify(line.slice(5).trim());
        }
      }
    } catch (_) {
      if (!signal.aborted) notify('refresh');
      delay = 30000;
    } finally {
      if (!signal.aborted) retry = setTimeout(connect, delay);
    }
  }

  function subscribe(topic, callback) {
    listeners[topic].add(callback);
    if (!connection) connect();
    return () => {
      listeners[topic].delete(callback);
      if (listeners.leaderboard.size || listeners.presence.size) return;
      connection?.abort();
      connection = null;
      clearTimeout(retry);
    };
  }

  const markPath = (id) => `/leaderboard/${encodeURIComponent(id)}`;
  return {
    get available() { return Boolean(clerk); },
    async init(onSessionAvailable) {
      if (clerk) return true;
      if (!window.Clerk) return false;
      await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
      if (!window.Clerk.loaded) return false;
      clerk = window.Clerk;
      sessionId = clerk.session?.status === 'active' ? clerk.session.id : null;
      clerk.addListener(({ session }) => {
        if (session === undefined) return;
        if (sessionId === null) {
          if (session?.status === 'active') onSessionAvailable?.();
        } else if (session?.id !== sessionId || session.status !== 'active') {
          window.location.reload();
        }
      }, { skipInitialEmit: true });
      return true;
    },
    auth: {
      async currentUser({ recheck = false } = {}) {
        await restoreSession(recheck);
        const me = await get('/me');
        return { ...me, avatarUrl: clerk.user?.imageUrl };
      },
      signIn(redirect) {
        return clerk.redirectToSignIn({ signInForceRedirectUrl: redirect, signUpForceRedirectUrl: redirect });
      },
      signOut() { return clerk.signOut(); },
    },
    data: {
      get() { return get('/me/data'); },
      save(_userId, fields) { return request('/me/data', { method: 'PUT', body: fields }); },
      remove() { return request('/me/data', { method: 'DELETE' }); },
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
      listAll() { return listAll('/presence'); },
      subscribe(callback) { return subscribe('presence', callback); },
    },
    schedules: {
      list(limit = 50) { return get(`/schedules?limit=${encodeURIComponent(limit)}`); },
    },
  };
}
