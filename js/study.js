const study = (() => {
  const root = document.getElementById('study');
  const panel = document.getElementById('study-panel');
  const mini = document.getElementById('study-mini');
  const zen = document.getElementById('study-zen');
  const join = document.getElementById('study-join');
  const status = document.getElementById('study-status');
  const invites = document.getElementById('study-invites');
  const localKey = 'sapphire-study-local';
  const restKey = 'sapphire-study-break';
  const modes = { stopwatch: 'Stopwatch', countdown: 'Countdown', pomodoro: 'Pomodoro' };
  const icon = name => `<i class="ph lu lu-${name}" aria-hidden="true"></i>`;
  const button = (action, text, glyph, value = '', style = 'ghost-button') =>
    `<button class="${style}" data-study="${action}" value="${escapeAttr(value)}">${glyph ? icon(glyph) : ''}${text}</button>`;
  const picker = (key, label, items, value, disabled = false) =>
    `<select data-setting="${key}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${items.map(([id, name]) =>
      `<option value="${escapeAttr(id)}" ${id === value ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select>`;
  let account, data, unsubscribe, busy, ticker, pendingRefresh;
  let revision = 0;
  let view = 'focus';
  let visible = false;
  let offset = 0;
  let mode = 'pomodoro', minutes = 30, subjectId = '', assessmentId = '', circleId = '';
  let breakEnd = 0, retryAfter = 0;
  let notice = '';
  const now = () => Date.now() + offset;
  const elapsed = session => studyElapsed(session, data.now, now());
  const expired = session => elapsed(session) >= (session.duration || 28800);
  const time = session => studyTime(session.duration ? Math.ceil(session.duration - elapsed(session)) : elapsed(session));
  const subjects = () => state.data.subjects;
  const selected = () => subjects().find(s => s.id === subjectId);
  const assessments = subject => (subject?.upcoming || []).filter(item => item.type !== 'homework');
  const memberCircles = () => data.circles.filter(c => c.status === 'accepted');
  const active = () => data?.session || breakEnd;

  function setBreak(until) {
    breakEnd = until > Date.now() ? until : 0;
    try {
      if (breakEnd) sessionStorage.setItem(restKey, JSON.stringify({ id: account?.id, until }));
      else sessionStorage.removeItem(restKey);
    } catch {}
  }

  function disconnect() {
    if (account !== undefined) setBreak(0);
    revision++;
    unsubscribe?.();
    clearInterval(ticker);
    clearTimeout(pendingRefresh);
    account = data = unsubscribe = busy = undefined;
    offset = breakEnd = retryAfter = 0;
    subjectId = assessmentId = circleId = notice = '';
    view = 'focus';
    zen.close();
    join.close('cancel');
    delete join.dataset.user;
    join.querySelector('h2').textContent = '';
    zen.replaceChildren();
    panel.replaceChildren();
    mini.hidden = invites.hidden = true;
    mini.querySelector('span').textContent = '';
    mini.querySelector('strong').textContent = '';
    invites.textContent = '';
    status.textContent = '';
  }

  function readLocal() {
    try {
      const saved = JSON.parse(safeGetItem(localKey));
      if (Array.isArray(saved?.history)) return saved;
    } catch {}
    return { session: null, goal: 0, history: [], circles: [], live: [] };
  }

  function connect() {
    const user = cloudState.user;
    if (account === user && data) return;
    disconnect();
    account = user;
    try {
      const rest = JSON.parse(sessionStorage.getItem(restKey));
      if (rest && rest.id === user?.id) setBreak(rest.until);
    } catch {}
    if (!user) {
      data = readLocal();
      render();
    } else {
      unsubscribe = backend.study.subscribe(scheduleRefresh);
      request();
    }
  }

  function scheduleRefresh() {
    if (document.hidden || !account || (!visible && !data?.session?.circleId)) return;
    clearTimeout(pendingRefresh);
    pendingRefresh = setTimeout(() => request(), 250);
  }

  function message(text) {
    status.textContent = text;
    if (zen.open) zen.querySelector('[role=status]').textContent = text;
  }

  async function request(body) {
    if (busy || account !== cloudState.user || account === undefined) return false;
    const token = ++revision;
    const started = Date.now();
    busy = !!body;
    if (busy) message('Saving…');
    try {
      const history = visible && view === 'insights';
      const next = !account ? changeLocalStudy(readLocal(), body, started)
        : body ? await backend.study.change(body, history) : await backend.study.list(history);
      if (token !== revision || account !== cloudState.user) return false;
      if (!account) {
        const json = JSON.stringify(next);
        safeSetItem(localKey, json);
        if (safeGetItem(localKey) !== json) throw new Error('storage');
      }
      offset = account ? next.now - (started + Date.now()) / 2 : 0;
      const previous = data?.session;
      const sameClock = previous?.startedAt === next.session?.startedAt &&
        previous?.paused === next.session?.paused && previous?.circleId === next.session?.circleId &&
        previous?.hostId === next.session?.hostId;
      const sameCircles = JSON.stringify(data?.circles) === JSON.stringify(next.circles);
      const credit = previous && (previous.credited ?? previous.elapsed) + (elapsed(previous) - previous.elapsed);
      if (body?.action === 'finish' && previous?.mode === 'pomodoro' && !previous.paused &&
          !next.session && expired(previous)) {
        setBreak(data.now + (previous.duration - previous.elapsed + 300) * 1000 - offset);
      }
      data = next;
      if (data.session && breakEnd) setBreak(0);
      if (body?.action === 'finish' && previous && !data.session) {
        notice = `Saved ${studyDuration(credit)} of study.`;
      }
      if (body?.action === 'start' || body?.action === 'join') {
        circleId = notice = '';
        view = 'focus';
      }
      busy = false;
      message(notice);
      if (!body && view === 'insights' && panel.querySelector('.si-goal form:not([hidden])')) {
        tick();
        return true;
      }
      if (!body && sameClock && sameCircles && visible && panel.querySelector('#study-live')) {
        renderLive();
        if (data.live.length && !ticker) ticker = setInterval(tick, 500);
        tick();
      } else render();
      return true;
    } catch (error) {
      if (token !== revision) return;
      busy = false;
      retryAfter = Date.now() + 30000;
      if (data) {
        data.live = [];
        renderLive();
      }
      if (!data || (view === 'insights' && !data.history)) panel.innerHTML = button('retry', 'Try again', 'refresh-cw');
      message(!account ? 'Could not save on this device. Check your browser storage.'
        : [400, 403, 404, 409].includes(error.code) ? 'That session or circle changed. Refresh to check your access.'
        : 'Study could not connect. Check your connection and try again.');
      if (body && account && [403, 404, 409].includes(error.code)) scheduleRefresh();
      return false;
    }
  }

  function dial(session) {
    const duration = session?.duration ?? (mode === 'pomodoro' ? 1500 : mode === 'countdown' ? minutes * 60 : 0);
    const title = breakEnd ? 'Break' : session?.paused ? 'Paused' : session ? modes[session.mode]
      : mode === 'pomodoro' ? '25 min focus · 5 min break' : mode === 'stopwatch' ? 'Open session' : '';
    const done = session && expired(session);
    const subject = session ? subjects().find(s => s.name === session.subject) : selected();
    const ticks = Array.from({ length: 61 }, (_, i) =>
      `<path transform="rotate(${(i - 30) * 4.5})" d="M0 -148v${i % 5 ? 6 : 12}" />`).join('');
    const arc = 'M-113.14 113.14 A160 160 0 1 1 113.14 113.14';
    return `<div class="study-face" style="--dial:${safeColor(subject?.color)}">
      <svg aria-hidden="true" viewBox="-170 -170 340 300">
        <g>${ticks}</g>
        <path class="study-track" d="${arc}"/>
        <path class="study-progress" pathLength="1" stroke-dasharray="1" d="${arc}"/>
      </svg>
      <div class="study-readout">
        ${session || subject ? `<strong>${escapeHtml(session?.subject || subject.name)}</strong>` : ''}
        <div class="study-digits" role="timer">${studyTime(duration)}</div>
        ${title ? `<span>${title}</span>` : picker('minutes', 'Countdown duration',
          [1,5,10,15,20,25,30,40,45,50,60,75,90,120,180].map(n => [n, `${n} min`]), minutes)}
      </div>
      <div class="study-actions">
        ${breakEnd ? button('skip', 'End break', 'skip-forward') : !session ? button('start', 'Start focus', 'play', '', 'primary-button')
          : done ? button('finish', 'Save session', 'check', '', 'primary-button')
          : `${session.hostId ? '' : session.paused ? button('resume', 'Resume', 'play', '', 'primary-button')
            : button('pause', 'Pause', 'pause', '', 'primary-button')}${button('finish', 'Finish', 'square')}`}
      </div></div>`;
  }

  function timer(full) {
    const session = data.session;
    const circle = memberCircles().find(c => c.id === (session ? session.circleId : circleId));
    const link = session && assessments(subjects().find(s => s.name === session.subject)).find(a => a.id === session.assessmentId);
    return `<div class="study-instrument">
      <button class="study-expand" data-study="expand" aria-label="${full ? 'Exit full screen' : 'Full screen'}">${icon(full ? 'minimize' : 'maximize')}</button>
      ${!active() ? `<div class="study-switch study-modes" role="group" aria-label="Timer mode">
        ${Object.entries(modes).map(([key, name]) => `<button data-study="mode" value="${key}" aria-pressed="${mode === key}">${name}</button>`).join('')}
      </div>` : ''}
      ${dial(session)}
      ${session ? `<div class="study-running">
        ${link ? `<span>${icon('notebook-pen')}${escapeHtml(link.name)}</span>` : ''}
        ${circle ? `<span>${icon('users')}${escapeHtml(circle.name)}</span>${button('private', 'Go private', 'lock')}` : `<span>${icon('lock')}Private</span>`}
        ${session.hostId ? `<span>Synced with @${escapeHtml(session.hostId)} · <b data-credit></b> studied</span>` : ''}
        </div>` : breakEnd ? '<p>Breaks don’t count towards study time.</p>' : settings(circle)}
      ${full ? '<p role="status"></p>' : ''}
    </div>`;
  }

  function settings(circle) {
    const subject = selected();
    const links = subject ? assessments(subject).map(a => [a.id, a.name])
      : subjects().flatMap(s => assessments(s).map(a => [a.id, `${s.name}: ${a.name}`]));
    if (!links.some(([id]) => id === assessmentId)) assessmentId = '';
    if (!circle) circleId = '';
    return `<div class="study-settings">
      <div style="--course:${safeColor(subject?.color)}">${icon('book-open')}${picker('subject', 'Subject', [['', 'General study'], ...subjects().map(s => [s.id, s.name])], subjectId, !subjects().length)}</div>
      <div>${icon('link-2')}${picker('assessment', 'Linked assessment', [['', 'No assessment'], ...links], assessmentId, !links.length)}</div>
      <div>${icon(circle ? 'users' : 'lock')}${picker('circle', 'Share session with', [['', 'Private'],
        ...memberCircles().map(c => [c.id, c.name])], circleId, !memberCircles().length)}</div>
    </div>${circle ? '<p>Friends in this circle will see your subject and timer, not your assessment.</p>' : ''}`;
  }

  function renderLive() {
    const list = panel.querySelector('#study-live');
    if (!list || !data) return;
    const people = data.live.filter(person => !expired(person));
    if (join.open && !people.some(p => p.userId === join.dataset.user && !p.paused)) join.close('cancel');
    list.hidden = view === 'circles' && !people.length;
    list.innerHTML = `<div class="study-row"><h2>Studying now</h2>${view === 'focus' ? button('circles', 'My circles', 'users') : ''}</div>
      ${people.map(p => `<div class="study-row study-person">
        <span class="study-avatar ${p.paused ? '' : 'studying'}">${escapeHtml(usernameInitials(p.name || p.userId))}</span>
        <div><strong>${escapeHtml(p.name || p.userId)}</strong><small>${escapeHtml(p.subject)}${p.paused ? ' · Paused' : ''}</small></div>
        <b data-live="${escapeAttr(p.userId)}">${time(p)}</b>
        ${active() || p.hostId || p.paused ? '' : button('join', 'Join', 'play', p.userId)}
        </div>`).join('') || `<p>${memberCircles().length ? 'No friends are sharing a session right now.' : 'Study alongside friends in a private circle.'}</p>`}`;
  }

  function circles() {
    if (!account) return `<div class="study-paper"><h2>Study with friends</h2><p>Sign in to create or join a private circle. Solo sessions stay on this device.</p>
      ${cloudState.enabled ? button('signin', 'Sign in', 'log-in') : ''}</div>`;
    if (!data.userId) return `<div class="study-paper"><h2>Study with friends</h2>
      <p>Choose a username before inviting friends to a circle.</p>${button('profile', 'Set up profile', 'user-plus')}</div>`;
    return `<div class="study-paper"><h2>Private circles</h2>
      <p>Invite friends to study together. Your timer stays private unless you share a session.</p>
      <form id="study-new"><input required maxlength="48" aria-label="Circle name" placeholder="Circle name">${button('create', 'Create', 'plus', '', 'primary-button')}</form>
      ${[...data.circles].sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending')).map(c => {
        const owner = c.ownerId === data.userId;
        const choices = friends.friends.filter(f => !c.members.some(m => m.id === f.username));
        return `<section class="study-circle" data-circle="${escapeAttr(c.id)}">
          <div class="study-row"><h3>${escapeHtml(c.name)}</h3>
          ${c.status === 'pending' ? `${button('decline', 'Decline')}${button('accept', 'Accept', 'check')}`
            : owner ? button('delete', 'Delete', 'trash-2') : button('leave', 'Leave', 'log-out')}</div>
          ${c.status === 'pending' ? `<p>Invitation from @${escapeHtml(c.ownerId)}</p>` :
          `${c.members.map(m => `<div class="study-row study-person">
            <span class="study-avatar">${escapeHtml(usernameInitials(m.name || m.id))}</span>
            <div><strong>${escapeHtml(m.name || m.id)}</strong><small>@${escapeHtml(m.id)}${m.id === c.ownerId ? ' · Owner' : m.status === 'pending' ? ' · Invited' : ''}</small></div>
            ${owner && m.id !== data.userId ? button('remove', m.status === 'pending' ? 'Revoke' : 'Remove', '', m.friendship) : ''}
          </div>`).join('')}
          ${owner && choices.length ? `<div class="study-row study-invite">${picker('friend', 'Invite a friend',
            [['', 'Choose a friend'], ...choices.map(f => [f.friendship, `${f.name || f.username} (@${f.username})`])])}
            <button class="ghost-button" data-study="invite" disabled>${icon('user-plus')}Invite</button></div>` : ''}
          ${!active() ? button('alongside', 'Study with this circle', 'timer', c.id) : ''}`}
          </section>`;
      }).join('')}
      ${button('friends', 'Manage friends', 'users')}
    </div>`;
  }

  function render() {
    clearInterval(ticker);
    ticker = null;
    if (!data) {
      if (visible && !panel.firstChild) message('Loading Study…');
      return;
    }
    for (const tab of root.querySelectorAll('[data-panel]')) tab.setAttribute('aria-pressed', String(tab.dataset.panel === view));
    const count = data.circles.filter(c => c.status === 'pending').length;
    invites.hidden = !count;
    invites.textContent = count;
    if (visible) {
      if (view === 'focus') {
        panel.innerHTML = `${timer(false)}<section id="study-live"></section>`;
        renderLive();
      } else if (view === 'circles') {
        const draft = panel.querySelector('#study-new input')?.value;
        panel.innerHTML = `<section id="study-live"></section>${circles()}`;
        if (draft) panel.querySelector('#study-new input').value = draft;
        renderLive();
      } else if (data.history) renderStudyInsights(panel, data, goal => request({ action: 'goal', goal }));
      else panel.innerHTML = '<p>Loading study history…</p>';
    }
    if (zen.open) {
      zen.innerHTML = timer(true);
      zen.querySelector('.study-actions button').focus({ preventScroll: true });
    }
    if (active() || data.live.length && visible) ticker = setInterval(tick, 500);
    message(notice);
    tick();
  }

  function tick() {
    if (!data) return;
    const session = data.session;
    const rest = Math.max(0, Math.ceil((breakEnd - Date.now()) / 1000));
    if (breakEnd && !rest) {
      setBreak(0);
      notice = 'Break complete. Ready for another round?';
      return render();
    }
    const reading = session ? time(session) : rest ? studyTime(rest) : null;
    mini.hidden = !reading || (visible && view === 'focus');
    if (!mini.hidden) {
      mini.querySelector('span').textContent = rest ? 'Break' : session.paused ? 'Paused' : session.subject;
      mini.querySelector('strong').textContent = reading;
    }
    for (const face of document.querySelectorAll('.study-face')) {
      const digits = face.querySelector('.study-digits');
      if (reading) digits.textContent = reading;
      digits.classList.toggle('long', digits.textContent.length > 5);
      const fraction = rest ? rest / 300 : !session ? (mode === 'stopwatch' ? 0 : 1)
        : session.duration ? 1 - elapsed(session) / session.duration : elapsed(session) % 3600 / 3600;
      face.querySelector('.study-progress').style.strokeDashoffset = 1 - fraction;
    }
    if (session?.hostId) for (const label of document.querySelectorAll('[data-credit]')) {
      label.textContent = studyTime(session.credited + elapsed(session) - session.elapsed);
    }
    for (const label of panel.querySelectorAll('[data-live]')) {
      const person = data.live.find(p => p.userId === label.dataset.live);
      if (!person || expired(person)) return renderLive();
      label.textContent = time(person);
    }
    if (session && expired(session) && !busy && !document.hidden && Date.now() >= retryAfter) finish();
  }

  function finish() {
    const session = data.session;
    return request({ action: 'finish', startedAt: session.startedAt });
  }

  function setting(event) {
    const field = event.target;
    const key = field.dataset.setting;
    if (key === 'friend') {
      field.closest('.study-invite').querySelector('[data-study=invite]').disabled = !field.value;
      return;
    }
    if (key === 'subject') {
      subjectId = field.value;
      assessmentId = '';
    } else if (key === 'assessment') {
      assessmentId = field.value;
      if (assessmentId) subjectId = subjects().find(s => assessments(s).some(a => a.id === assessmentId))?.id || '';
    } else if (key === 'minutes') minutes = Number(field.value);
    else if (key === 'circle') circleId = field.value;
    else return;
    render();
    queueMicrotask(() => (zen.open ? zen : panel).querySelector(`[data-setting="${key}"] + button`)?.focus({ preventScroll: true }));
  }

  async function click(event) {
    const target = event.target.closest('[data-study],[data-panel]');
    if (!target || busy) return;
    const action = target.dataset.study;
    const value = target.value;
    const circle = target.closest('[data-circle]');
    const id = circle?.dataset.circle;
    if (target.dataset.panel || action === 'circles') {
      view = target.dataset.panel || 'circles';
      notice = '';
      render();
      if (view === 'insights' && account) request();
      if (view === 'circles' && account) loadFriends({ quiet: true });
    } else if (action === 'retry') request();
    else if (action === 'signin') handleAuthAction();
    else if (action === 'profile') openProfileEditor({ required: true });
    else if (action === 'friends') openFriendsEditor();
    else if (action === 'expand') {
      if (zen.open) return zen.close();
      zen.innerHTML = timer(true);
      zen.showModal();
      tick();
    } else if (action === 'mode') {
      mode = value;
      render();
      (zen.open ? zen : panel).querySelector(`[value="${mode}"]`).focus({ preventScroll: true });
    } else if (action === 'alongside') {
      circleId = value;
      view = 'focus';
      render();
      root.scrollIntoView({ block: 'start' });
    } else if (action === 'start') {
      await request({ action, mode, duration: mode === 'pomodoro' ? 1500 : mode === 'countdown' ? minutes * 60 : 0,
        subject: selected()?.name || 'General study', assessmentId: assessmentId || undefined, circleId: circleId || undefined });
    } else if (action === 'finish') await finish();
    else if (action === 'skip') {
      setBreak(0);
      render();
    } else if (['pause', 'resume', 'private'].includes(action)) {
      await request({ action, startedAt: data.session.startedAt });
    } else if (action === 'join') {
      const person = data.live.find(p => p.userId === value);
      if (!person) return;
      join.querySelector('h2').textContent = `Study with ${person.name || value}?`;
      join.dataset.user = value;
      join.returnValue = '';
      join.showModal();
      await new Promise(resolve => join.addEventListener('close', resolve, { once: true }));
      if (!data?.live.some(p => p.userId === value && p.startedAt === person.startedAt && p.circleId === person.circleId)) return;
      if (join.returnValue === 'own') {
        circleId = person.circleId;
        view = 'focus';
        render();
        root.scrollIntoView({ block: 'start' });
      } else if (join.returnValue === 'sync') {
        await request({ action, circleId: person.circleId, userId: value, startedAt: person.startedAt });
      }
    } else if (action === 'invite') {
      await request({ action, circleId: id, friendship: circle.querySelector('select').value });
    } else if (action === 'accept' || action === 'decline') await request({ action, circleId: id });
    else if (['delete', 'leave', 'remove'].includes(action)) {
      const verb = target.textContent.trim();
      if (await showConfirm({ title: `${verb} ${action === 'remove' ? 'access' : 'circle'}?`,
        message: 'This ends access to shared timers. Personal study history stays private.', confirmLabel: verb, danger: true })
        && circle.isConnected) await request({ action, circleId: id, friendship: value || undefined });
    }
    if (['start','pause','resume','finish','skip','private','join','alongside'].includes(action) && !zen.open && visible) {
      panel.querySelector('.study-actions button')?.focus();
    }
  }

  panel.addEventListener('submit', event => {
    if (event.target.id !== 'study-new') return;
    event.preventDefault();
    const name = event.target.querySelector('input').value.trim();
    if (name) {
      event.target.reset();
      request({ action: 'create', name });
    }
  });
  for (const area of [root, zen]) {
    area.addEventListener('click', click);
    area.addEventListener('change', setting);
  }
  zen.addEventListener('close', () => {
    zen.replaceChildren();
    panel.querySelector('.study-expand')?.focus({ preventScroll: true });
  });
  mini.onclick = () => {
    view = 'focus';
    if (phoneMedia.matches) navigatePhone('study');
    else setActiveTab('study');
    window.scrollTo(0, 0);
  };
  window.addEventListener('storage', event => {
    if (event.key === localKey && account === null) {
      data = readLocal();
      render();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (account) request();
    else tick();
  });
  window.addEventListener('online', scheduleRefresh);
  return {
    connect,
    disconnect() { if (account) disconnect(); },
    reset() { disconnect(); safeRemoveItem(localKey); setBreak(0); },
    friendsChanged() {
      if (visible && account) {
        if (view === 'circles' && !panel.querySelector('input:focus')) render();
        scheduleRefresh();
      }
    },
    navigate(tab) {
      visible = tab === 'study';
      if (visible) view = 'focus';
      render();
      if (visible && account) scheduleRefresh();
    },
  };
})();
