(async () => {
  if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark';
  const status = document.querySelector('[role="status"]');
  const button = document.querySelector('button');
  if (window.top !== window || location.origin !== 'https://app.sapphire.neonxsl.dev') {
    status.textContent = 'Open this page directly on the Sapphire app domain.';
    return;
  }

  const routes = [
    ['Current', 'https://sapphire.neonxsl.dev/api'],
    ['New', 'https://sapphire-origin.neonxsl.dev/api'],
    ['Worker', 'https://api.sapphire.neonxsl.dev'],
  ];
  const checks = [];
  for (const [name, base] of routes) {
    const row = document.querySelector('tbody').insertRow();
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = name;
    row.append(label);
    for (const path of ['/me', '/me/data', '/events']) {
      const cell = row.insertCell();
      cell.textContent = '—';
      checks.push({ cell, url: base + path, live: path === '/events' });
    }
  }

  async function probe({ url, live }, token) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, Accept: live ? 'text/event-stream' : 'application/json' },
      });
      if (response.status !== 200) return String(response.status);
      const type = response.headers.get('content-type') || '';
      if (!live) {
        if (!type.startsWith('application/json')) return 'Invalid';
        await response.json();
        return '200';
      }
      if (!type.startsWith('text/event-stream')) return 'Invalid';
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let frame = '';
      while (frame.length < 4096) {
        const { done, value } = await reader.read();
        if (done) break;
        frame += decoder.decode(value, { stream: true });
        if (/^data: ?refresh\r?\n\r?\n/.test(frame)) return '200';
      }
      return 'No event';
    } catch {
      return controller.signal.aborted ? 'Timeout' : 'Failed';
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  try {
    await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
  } catch {
    status.textContent = 'Could not load sign-in. Reload to retry.';
    return;
  }
  function offerSignIn() {
    button.textContent = 'Sign in to Sapphire';
    status.textContent = 'Sign in first, then tap Run checks.';
    button.onclick = async () => {
      const back = 'https://app.sapphire.neonxsl.dev/route-check.html';
      try {
        await window.Clerk.redirectToSignIn({ signInForceRedirectUrl: back, signUpForceRedirectUrl: back });
      } catch {
        status.textContent = 'Sign in from the Sapphire home page, then reopen this link.';
      }
    };
  }

  if (window.Clerk.session?.status !== 'active') {
    offerSignIn();
  } else {
    status.textContent = 'Live passes only when a refresh event arrives.';
    button.onclick = async () => {
      const session = window.Clerk.session;
      if (session?.status !== 'active') return offerSignIn();
      button.disabled = true;
      status.textContent = 'Checking all three routes…';
      for (const { cell } of checks) {
        cell.textContent = '…';
        delete cell.dataset.pass;
      }
      try {
        const token = await session.getToken({ skipCache: true });
        if (!token) throw new Error();
        await Promise.all(checks.map(async check => {
          const result = await probe(check, token);
          check.cell.textContent = result;
          check.cell.dataset.pass = String(result === '200');
        }));
        const passed = checks.filter(({ cell }) => cell.dataset.pass === 'true').length;
        status.textContent = `${passed} of 9 passed. Share only this table.`;
      } catch {
        for (const { cell } of checks) cell.textContent = '—';
        status.textContent = 'Could not confirm sign-in. Reload to retry.';
      } finally {
        button.disabled = false;
      }
    };
  }
  button.disabled = false;
})();
