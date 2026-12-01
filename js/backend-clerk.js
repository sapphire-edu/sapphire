// The same user/document interface as the Appwrite adapter, using Clerk session tokens.
function createClerkBackend(apiBase) {
  const api = apiBase === '/api' ? apiBase : new URL(apiBase).origin;
  const pageSize = 100;
  let clerk = null;
  let sessionId = null;

  async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
    const session = clerk?.session;
    // A sign-in in a different tab must not write this page's gradebook to the new account.
    const token = session && session.id === sessionId ? await session.getToken() : null;
    if (!token) throw Object.assign(new Error('Sign in to access cloud data.'), { code: 401 });
    const response = await fetch(api + path, {
      method, signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Sapphire API: ${response.status} ${response.statusText}`), { code: response.status });
    }
    return response;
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
    async init() {
      if (!window.Clerk) return false;
      await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
      clerk = window.Clerk;
      sessionId = clerk.session?.id ?? null;
      clerk.addListener(({ session }) => {
        if ((session?.id ?? null) !== sessionId) window.location.reload();
      });
      return true;
    },
    auth: {
      async currentUser() {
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
