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
  const button = (action, text, glyph, value = '', style = 'ghost-button', label = '') =>
    `<button class="${style}" data-study="${action}" value="${escapeAttr(value)}"${label ? ` aria-label="${escapeAttr(label)}"` : ''}>${glyph ? icon(glyph) : ''}${text}</button>`;
  const picker = (key, label, items, value, disabled = false) =>
    `<select data-setting="${key}" aria-label="${label}" ${disabled ? 'disabled' : ''}>${items.map(([id, name]) =>
      `<option value="${escapeAttr(id)}" ${id === value ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select>`;
  const insightsState = (title, text, retry = false) =>
    `<div class="study-insights-state" role="${retry ? 'alert' : 'status'}"${retry ? '' : ' aria-live="polite"'}>
      <h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p>
      ${retry ? button('retry', 'Try again', 'refresh-cw') : ''}
    </div>`;
  let account, data, unsubscribe, busy, ticker, pendingRefresh;
  let journal, sending, retryTimer, pendingTimer, noticeTimer, syncNotice = '', failures = 0;
  let revision = 0;
  let view = 'focus';
  let creating = false, manageId = '';
  let pendingAction = '', connectionNotice = false;
  let visible = false;
  let offset = 0;
  let mode = 'pomodoro', minutes = 30, subjectId = '', assessmentId = '', circleId = '';
  let breakEnd = 0, retryAfter = 0;
  let notice = '';
  let achievementReady = false, achievementLoad;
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
      if (breakEnd) sessionStorage.setItem(restKey, JSON.stringify({ id: account?.id || plannerOwner || undefined, until }));
      else sessionStorage.removeItem(restKey);
    } catch {}
  }

  function disconnect() {
    revision++;
    unsubscribe?.();
    clearInterval(ticker);
    clearTimeout(pendingRefresh);
    clearTimeout(retryTimer);
    clearTimeout(pendingTimer);
    clearTimeout(noticeTimer);
    journal = sending = retryTimer = pendingTimer = undefined;
    failures = 0;
    syncNotice = '';
    account = data = unsubscribe = busy = undefined;
    offset = breakEnd = retryAfter = 0;
    subjectId = assessmentId = circleId = notice = '';
    view = 'focus';
    creating = false;
    manageId = '';
    pendingAction = '';
    connectionNotice = false;
    achievementReady = false;
    achievementLoad = undefined;
    setStudyAchievementData(null);
    zen.close();
    join.close('cancel');
    delete join.dataset.user;
    join.querySelector('h2').textContent = '';
    zen.replaceChildren();
    panel.replaceChildren();
    panel.removeAttribute('aria-busy');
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

  function rememberAchievements(next) {
    if (!next) return;
    const current = studyAchievementData();
    const local = !account;
    setStudyAchievementData({
      history: Array.isArray(next.history) ? next.history : current.history,
      circles: Array.isArray(next.circles) ? next.circles : current.circles,
      goal: Number(next.goal) || 0,
      now: local ? Date.now() : (next.now || current.now || Date.now()),
    });
    if (Array.isArray(next.history) || local) achievementReady = true;
  }

  async function loadAchievementHistory() {
    if (!account) {
      const local = readLocal();
      achievementReady = true;
      setStudyAchievementData({ history: local.history, circles: local.circles, goal: local.goal, now: Date.now() });
      return;
    }
    if (achievementLoad) return achievementLoad;
    const user = account;
    achievementLoad = (async () => {
      try {
        const full = await backend.study.list(true);
        if (account !== user) return;
        achievementReady = true;
        setStudyAchievementData({
          history: Array.isArray(full.history) ? full.history : [],
          circles: Array.isArray(full.circles) ? full.circles : studyAchievementData().circles,
          goal: Number(full.goal) || 0,
          now: full.now || Date.now(),
        });
      } catch {}
      finally { achievementLoad = undefined; }
    })();
    return achievementLoad;
  }

  async function announceStudy(before, wasReady) {
    if (!wasReady) return;
    await loadAchievementHistory();
    notifyAchievements(before);
  }

  function connect() {
    const user = cloudState.user;
    if (account === user && data) return;
    disconnect();
    account = user;
    try {
      const rest = JSON.parse(sessionStorage.getItem(restKey));
      if (rest && rest.id === (user?.id || plannerOwner || undefined)) setBreak(rest.until);
    } catch {}
    if (!user && plannerOwner) {
      journal = studyJournal(plannerOwner);
      restore();
      if (data) {
        if (data.pending.length) pending();
        return;
      }
      journal = undefined;
    }
    if (!user) {
      data = readLocal();
      rememberAchievements(data);
      render();
    } else {
      journal = studyJournal(user.id);
      restore();
      unsubscribe = backend.study.subscribe(scheduleRefresh);
      request().then(() => loadAchievementHistory());
    }
  }

  function restore() {
    try {
      const saved = journal.read();
      if (!saved) return;
      offset = saved.offset;
      data = { ...saved, live: [], circles: [] };
      mode = saved.session?.mode || mode;
      render();
    } catch {
      message('Study needs browser storage to save offline.');
    }
  }

  function scheduleRefresh() {
    if (document.hidden || !account || (!visible && !data?.session?.circleId)) return;
    clearTimeout(pendingRefresh);
    pendingRefresh = setTimeout(() => request(), 250);
  }

  function message(text) {
    text = syncNotice || text;
    status.textContent = text;
    if (zen.open) zen.querySelector('[role=status]').textContent = text;
  }

  function pending() {
    syncNotice = 'Saved on this device. Waiting to sync.';
    message('');
  }

  function retry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => request(), Math.min(60000, 1500 * 2 ** failures++));
  }

  async function flush(store) {
    if (sending || store !== journal) return;
    if (!account || !navigator.onLine) return pending();
    sending = true;
    clearTimeout(retryTimer);
    pendingTimer ??= setTimeout(pending, 2500);
    try {
      while (journal === store && account === cloudState.user) {
        const item = store.read()?.pending[0];
        if (!item) break;
        if (!navigator.onLine) return pending();
        const started = Date.now();
        let result;
        try {
          result = await backend.study.change(item, visible && view === 'insights', AbortSignal.timeout?.(20000));
          if (result.studyVersion !== item.id) throw new Error('Unconfirmed study record');
        } catch (error) {
          if (journal !== store) return;
          if (![400, 403, 404, 409, 422].includes(error.code)) throw error;
          if (await store.lock(() => journal === store && store.acknowledge(item.id, null))) {
            if (journal !== store) return;
            notice = 'Study changed elsewhere or rejected these edits. Not synced. Reloading the saved timer.';
            setBreak(0);
            data = null;
            mini.hidden = true;
            zen.close();
            panel.replaceChildren();
          }
          break;
        }
        const delta = result.now - (started + Date.now()) / 2;
        const done = await store.lock(() => journal === store && store.acknowledge(item.id, result, delta));
        if (journal !== store) return;
        if (done) {
          failures = 0;
          syncNotice = '';
          message(notice);
          if (view !== 'insights' || result.history) {
            applyState(result, null, delta);
            return;
          }
          break;
        }
      }
      if (journal === store) {
        syncNotice = '';
        message(notice);
        setTimeout(() => journal === store && request(), 0);
      }
    } catch {
      if (journal === store) {
        pending();
        retry();
      }
    } finally {
      if (journal === store) {
        sending = false;
        clearTimeout(pendingTimer);
        pendingTimer = undefined;
      }
    }
  }

  async function request(body) {
    if (account !== cloudState.user || account === undefined) return false;
    if (busy) {
      if (body) message('Waiting for the server to confirm the previous change.');
      return false;
    }
    const started = Date.now();
    const store = journal;
    const local = store && data?.studyVersion && !data.session?.circleId && !data.session?.hostId &&
      !body?.circleId && ['start', 'pause', 'resume', 'finish', 'goal'].includes(body?.action);
    if (local) {
      const current = data;
      try {
        return await store.lock(() => {
          if (journal !== store || account !== cloudState.user) return false;
          const next = current.studyVersion === data?.studyVersion && store.append(data, body, offset);
          if (!next) {
            restore();
            message('Timer changed in another tab. Check it and try again.');
            return false;
          }
          revision++;
          applyState(next, body, offset);
          flush(store);
          return true;
        });
      } catch {
        if (store === journal) message('Could not save on this device. Check your browser storage.');
        return false;
      }
    }
    if (store && !account) return false;
    let saved;
    try { saved = store?.read(); } catch {}
    if (saved?.pending.length || sending) {
      if (body) message('Wait for your private study to sync before sharing.');
      flush(store);
      return false;
    }
    const token = ++revision;
    busy = !!body;
    if (busy) panel.setAttribute('aria-busy', 'true');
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
      const delta = account ? next.now - (started + Date.now()) / 2 : 0;
      if (store) {
        try {
          const applied = await store.lock(() => {
            if (token !== revision || store.read()?.studyVersion !== saved?.studyVersion) return false;
            store.write(next, delta, []);
            return true;
          });
          if (token !== revision || !applied) {
            if (token === revision) { busy = false; restore(); scheduleRefresh(); }
            return false;
          }
        } catch {
          if (token !== revision) return false;
        }
      }
      clearTimeout(retryTimer);
      failures = 0;
      syncNotice = '';
      return applyState(next, body, delta);
    } catch (error) {
      if (token !== revision) return;
      busy = false;
      retryAfter = Date.now() + 30000;
      if (account && data) {
        connectionNotice = true;
        clearLive();
      }
      const rejected = [400, 403, 404, 409, 422].includes(error.code);
      const errorText = !account ? 'Could not save on this device. Check your browser storage.'
        : rejected ? 'That session or circle changed. Refresh to check your access.'
        : body ? 'Could not confirm the change. Check Study before trying again.'
        : 'Study is offline. Live updates are unavailable.';
      if (!data || (view === 'insights' && !data.history)) {
        if (view === 'insights') {
          panel.removeAttribute('aria-busy');
          panel.innerHTML = insightsState('Couldn’t load Study insights', errorText, true);
          message('');
        } else {
          const offline = !navigator.onLine;
          panel.innerHTML = `<div class="study-error"><span class="study-error-art" aria-hidden="true">${icon('wifi-off')}</span><div><strong>${offline ? 'Study is offline' : 'Couldn’t load Study'}</strong><p>${offline ? 'Reconnect to load your circles and live sessions.' : 'Check your connection, then try again.'}</p></div>${button('retry', 'Try again', 'refresh-cw')}</div>`;
          message(errorText);
        }
      } else message(errorText);
      if (account && !rejected) retry();
      if (body && account && rejected) scheduleRefresh();
      return false;
    } finally {
      if (!busy) panel.removeAttribute('aria-busy');
    }
  }

  function clearLive() {
    if (!data) return;
    data.live = [];
    join.close('cancel');
    if (view === 'insights' && panel.querySelector('.si-goal form:not([hidden])')) return;
    render();
  }

  function applyState(next, body, delta) {
    offset = delta;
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
    rememberAchievements(next);
    retryAfter = 0;
    const hadConnectionNotice = connectionNotice;
    connectionNotice = false;
    if (data.session && breakEnd) setBreak(0);
    if (body?.action === 'finish' && previous && !data.session) {
      notice = `${studyDuration(credit)} of study completed.`;
      clearTimeout(noticeTimer);
      const summary = notice;
      noticeTimer = setTimeout(() => {
        if (summary === notice) message(notice = '');
      }, 3500);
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
    if (!body && !hadConnectionNotice && sameClock && sameCircles && visible && panel.querySelector('#study-live')) {
      renderLive();
      if (data.live.length && !ticker) ticker = setInterval(tick, 500);
      tick();
    } else render();
    return true;
  }

  function dial(session) {
    const duration = session?.duration ?? (mode === 'pomodoro' ? 1500 : mode === 'countdown' ? minutes * 60 : 0);
    const title = breakEnd ? 'Break' : session?.paused ? 'Paused' : session ? modes[session.mode]
      : mode === 'pomodoro' ? '25 min focus · 5 min break' : mode === 'stopwatch' ? 'Open session' : '';
    const done = session && expired(session);
    const subject = session ? subjects().find(s => s.name === session.subject) : selected();
    const ticks = duration || breakEnd ? Array.from({ length: 61 }, (_, i) =>
      `<path transform="rotate(${(i - 30) * 4.5})" d="M0 -148v${i % 5 ? 6 : 12}" />`).join('') : '';
    const arc = 'M-113.14 113.14 A160 160 0 1 1 113.14 113.14';
    return `<div class="study-face" style="--dial:${safeColor(subject?.color)}">
      <div class="study-dial">
        ${ticks ? `<svg aria-hidden="true" viewBox="-170 -170 340 340">
          <g>${ticks}</g>
          <path class="study-track" d="${arc}"/>
          <path class="study-progress" pathLength="1" stroke-dasharray="1" d="${arc}"/>
        </svg>` : ''}
        <div class="study-readout">
          ${session || subject ? `<strong>${escapeHtml(session?.subject || subject.name)}</strong>` : ''}
          <div class="study-digits" role="timer">${studyTime(duration)}</div>
          ${title ? `<span>${title}</span>` : picker('minutes', 'Countdown duration',
            [1,5,10,15,20,25,30,40,45,50,60,75,90,120,180].map(n => [n, `${n} min`]), minutes)}
        </div>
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
      <div class="study-switch study-modes" ${active() ? 'inert' : ''} role="group" aria-label="Timer mode">
        ${Object.entries(modes).map(([key, name]) => `<button data-study="mode" value="${key}" aria-pressed="${mode === key}">${name}</button>`).join('')}
      </div>
      ${dial(session)}
      ${session ? `<div class="study-running">
        ${link ? `<span>${icon('notebook-pen')}${escapeHtml(link.name)}</span>` : ''}
        ${session.circleId ? `<span>${icon('users')}${circle ? escapeHtml(circle.name) : 'Sharing status unavailable'}</span>${button('private', 'Go private', 'lock')}` : `<span>${icon('lock')}Private</span>`}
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
    </div>${circle ? '<p>Friends in this circle will see your subject and timer, not your assessment.</p>'
      : !subjects().length ? '<p class="study-settings-hint">Add a subject in Subjects to link study sessions.</p>' : ''}`;
  }

  function renderLive() {
    const list = panel.querySelector('#study-live');
    if (!list || !data) return;
    const people = data.live.filter(person => person.userId !== data.userId && !expired(person));
    if (data.session && !expired(data.session)) {
      const name = socialProfile.realName || cloudState.user?.name || state.data.userName || data.userId || 'Private session';
      people.unshift({ ...data.session, self: true, name });
    }
    if (join.open && !people.some(p => p.userId === join.dataset.user && !p.paused)) join.close('cancel');
    list.hidden = view === 'circles' && !people.length;
    list.innerHTML = `<div class="study-row"><h2>Studying now</h2>${view === 'focus' ? button('circles', 'My circles', 'users') : ''}</div>
      ${people.map(p => `<div class="study-row study-person">
        <span class="study-avatar ${p.paused ? '' : 'studying'}">${escapeHtml(usernameInitials(p.name || p.userId))}</span>
        <div><strong>${escapeHtml(p.name || p.userId)}${p.self ? '<span class="study-you">You</span>' : ''}</strong><small>${escapeHtml(p.subject)}${p.paused ? ' · Paused' : ''}</small></div>
        <b data-live="${p.self ? '' : escapeAttr(p.userId)}">${time(p)}</b>
        ${active() || p.hostId || p.paused ? '' : button('join', 'Join', 'play', p.userId)}
        </div>`).join('') || `<p>${memberCircles().length ? 'No friends are sharing a session right now.' : 'Study alongside friends in a private circle.'}</p>`}`;
  }

  const circleGlyphs = ['book-open', 'flask-conical', 'graduation-cap', 'atom', 'music', 'palette',
    'globe', 'brain', 'leaf', 'coffee', 'library', 'code', 'calculator', 'languages', 'compass',
    'dumbbell', 'pen-tool', 'camera'];

  const circleThemes = [
    ['library', 'library'], ['book', 'book-open'], ['read', 'book-open'], ['english', 'book-open'],
    ['physic', 'atom'], ['chem', 'flask-conical'], ['biolog', 'leaf'], ['math', 'calculator'],
    ['art', 'palette'], ['music', 'music'], ['band', 'music'], ['code', 'code'], ['comput', 'code'],
    ['language', 'languages'], ['history', 'library'], ['geo', 'globe'], ['world', 'globe'],
    ['school', 'graduation-cap'], ['exam', 'graduation-cap'], ['revis', 'brain'], ['study', 'brain'],
    ['cafe', 'coffee'], ['coffee', 'coffee'], ['gym', 'dumbbell'], ['sport', 'dumbbell'],
    ['photo', 'camera'], ['design', 'pen-tool'], ['drama', 'palette'], ['debate', 'compass'],
  ];

  function circleIdentity(circle) {
    let hash = 17;
    for (const ch of `${circle.name}:${circle.id}`) hash = (Math.imul(hash, 31) + ch.codePointAt(0)) >>> 0;
    const name = circle.name.toLowerCase();
    const match = circleThemes.find(([word]) => name.includes(word));
    return { glyph: match ? match[1] : circleGlyphs[hash % circleGlyphs.length], hue: hash % 360 };
  }

  function circlePeople(circle, liveCount) {
    const shown = circle.members.slice(0, 4);
    const extra = circle.members.length - shown.length;
    const invited = circle.members.filter(m => m.status === 'pending').length;
    const accepted = circle.members.filter(m => m.status !== 'pending').length;
    const names = circle.members.map(m => m.name || m.id).join(', ');
    return `<div class="circle-people">
      <div class="circle-stack" role="group" aria-label="Members: ${escapeAttr(names || 'None yet')}">
        ${shown.map(m => `<span class="circle-stack-avatar${m.status === 'pending' ? ' is-pending' : ''}" aria-hidden="true">${m.status === 'pending' ? icon('mail') : escapeHtml(usernameInitials(m.name || m.id))}</span>`).join('')}
        ${extra > 0 ? `<span class="circle-stack-avatar is-extra" aria-hidden="true">+${extra}</span>` : ''}
      </div>
      <div class="circle-people-meta">
        <strong>${accepted} ${accepted === 1 ? 'member' : 'members'}</strong>
        ${invited ? `<small>${invited} invited</small>` : liveCount ? `<small class="is-live">${liveCount} studying now</small>` : ''}
      </div>
    </div>`;
  }

  function circleCard(c) {
    const owner = c.ownerId === data.userId;
    const open = owner && manageId === c.id;
    const choices = owner ? friends.friends.filter(f => !c.members.some(m => m.id === f.username)) : [];
    const liveCount = data.live.filter(p => p.circleId === c.id && !expired(p)).length;
    const { glyph, hue } = circleIdentity(c);
    const drawerId = `circle-manage-${c.id}`;
    return `<article class="study-circle${open ? ' is-managing' : ''}" data-circle="${escapeAttr(c.id)}" style="--circle-hue:${hue}">
      <header class="circle-head">
        <span class="circle-mark" aria-hidden="true">${icon(glyph)}</span>
        <div class="circle-name">
          <h4>${escapeHtml(c.name)}</h4>
          <p>${owner ? 'Private study circle' : `Owned by @${escapeHtml(c.ownerId)}`}</p>
        </div>
        <span class="circle-role${owner ? ' is-owner' : ''}">${owner ? `${icon('crown')}Owner` : `${icon('users')}Member`}</span>
      </header>
      ${circlePeople(c, liveCount)}
      <div class="circle-actions">
        ${!active() ? button('alongside', 'Study together', 'timer', c.id, 'primary-button circle-study', `Study together: ${c.name}`) : ''}
        ${owner ? `<button type="button" class="ghost-button circle-manage" data-study="manage" value="${escapeAttr(c.id)}" aria-expanded="${open}" aria-controls="${escapeAttr(drawerId)}" aria-label="Manage ${escapeAttr(c.name)}">${icon('settings-2')}Manage${icon('chevron-down')}</button>`
          : button('leave', 'Leave', 'log-out', '', 'ghost-button', `Leave ${c.name}`)}
      </div>
      ${owner ? `<div class="circle-drawer" id="${escapeAttr(drawerId)}" ${open ? '' : 'hidden'}>
        ${choices.length ? `<div class="study-row study-invite">
          <div class="circle-invite-field">${picker('friend', `Invite a friend to ${c.name}`,
            [['', 'Choose a friend to invite'], ...choices.map(f => [f.friendship, `${f.name || f.username} (@${f.username})`])])}</div>
          <button type="button" class="primary-button" data-study="invite" aria-label="Invite to ${escapeAttr(c.name)}" disabled>${icon('user-plus')}Invite</button>
        </div>` : `<div class="circle-all-in"><p>${friends.friends.length ? 'Everyone you’re friends with is already here.' : 'Add friends to invite them to this circle.'}</p>
          ${button('friends', friends.friends.length ? 'Manage friends' : 'Find friends', 'users')}</div>`}
        <ul class="circle-roster">
          ${c.members.map(m => `<li class="circle-member">
            <span class="study-avatar" aria-hidden="true">${escapeHtml(usernameInitials(m.name || m.id))}</span>
            <div><strong>${escapeHtml(m.name || m.id)}</strong><small>@${escapeHtml(m.id)}</small></div>
            ${m.id === c.ownerId ? '<span class="circle-tag">Owner</span>' : m.status === 'pending' ? '<span class="circle-tag is-pending">Invited</span>' : ''}
            ${m.id !== data.userId ? button('remove', m.status === 'pending' ? 'Revoke' : 'Remove', '', m.friendship, 'ghost-button circle-remove', `${m.status === 'pending' ? 'Revoke invitation for' : 'Remove'} ${m.name || m.id} from ${c.name}`) : ''}
          </li>`).join('')}
        </ul>
        <div class="circle-danger">${button('delete', 'Delete circle', 'trash-2', '', 'danger-button', `Delete ${c.name}`)}</div>
      </div>` : ''}
    </article>`;
  }

  function circleInviteCard(c) {
    const { hue } = circleIdentity(c);
    return `<article class="study-circle study-invitation" data-circle="${escapeAttr(c.id)}" style="--circle-hue:${hue}">
      <header class="circle-head">
        <span class="circle-mark" aria-hidden="true">${icon('mail')}</span>
        <div class="circle-name">
          <h4>${escapeHtml(c.name)}</h4>
          <p>@${escapeHtml(c.ownerId)} invited you to join</p>
        </div>
        <span class="circle-role is-invite">Invitation</span>
      </header>
      <p class="circle-invite-note">Only sessions you choose to share will be visible to this circle.</p>
      <div class="circle-actions">
        ${button('decline', 'Decline', 'x', '', 'ghost-button', `Decline invitation to ${c.name}`)}
        ${button('accept', 'Accept', 'check', '', 'primary-button', `Accept invitation to ${c.name}`)}
      </div>
    </article>`;
  }

  function circles() {
    if (!account) return `<div class="study-paper"><h2>Study with friends</h2><p>Sign in to create or join a private circle. Solo sessions stay on this device.</p>
      ${cloudState.enabled ? button('signin', 'Sign in', 'log-in') : ''}</div>`;
    if (!data.userId) return `<div class="study-paper"><h2>Study with friends</h2>
      <p>Choose a username before inviting friends to a circle.</p>${button('profile', 'Set up profile', 'user-plus')}</div>`;
    const pending = data.circles.filter(c => c.status === 'pending');
    const mine = data.circles.filter(c => c.status !== 'pending');
    return `<section class="circles-shell">
      <header class="circles-head">
        <div class="circles-title">
          <h2>Private circles</h2>
          <p>Small rooms for you and the friends you study with. Only sessions you share are visible inside.</p>
        </div>
        <div class="circles-tools">
          ${button('friends', 'Manage friends', 'users')}
          <button type="button" class="primary-button" data-study="new-circle" aria-expanded="${creating}" aria-controls="study-new"${pendingAction === 'create' ? ' disabled' : ''}>${icon(creating ? 'x' : 'plus')}${creating ? 'Close' : 'New circle'}</button>
        </div>
      </header>
      ${connectionNotice ? `<div class="circles-notice" role="status">
        <span>${icon(navigator.onLine ? 'cloud-off' : 'wifi-off')}${navigator.onLine ? 'Couldn’t refresh. Showing your saved circles.' : 'You’re offline. Showing your saved circles.'}</span>
        ${button('retry', 'Try again', 'refresh-cw')}
      </div>` : ''}
      ${creating ? `<form id="study-new" class="circle-composer" aria-label="Create a circle">
        <div class="circle-composer-row">
          <label><span class="circle-composer-mark" aria-hidden="true">${icon('users-round')}</span><input required maxlength="48" aria-label="Circle name" placeholder="Circle name" autocomplete="off"${pendingAction === 'create' ? ' readonly' : ''}></label>
          <button type="submit" class="primary-button"${pendingAction === 'create' ? ' disabled aria-busy="true"' : ''}>${icon(pendingAction === 'create' ? 'loader-circle' : 'plus')}${pendingAction === 'create' ? 'Creating…' : 'Create circle'}</button>
          <button type="button" class="ghost-button" data-study="create-cancel"${pendingAction === 'create' ? ' disabled' : ''}>Cancel</button>
        </div>
        <p>Pick a name you and your friends will recognise. You can invite people once it exists.</p>
      </form>` : ''}
      ${pending.length ? `<section class="circles-group" aria-labelledby="circle-invites-title">
        <h3 class="circles-group-title" id="circle-invites-title">Invitations<span>${pending.length}</span></h3>
        <div class="circle-list">${pending.map(circleInviteCard).join('')}</div>
      </section>` : ''}
      ${mine.length ? `<section class="circles-group" aria-labelledby="circle-mine-title">
        <h3 class="circles-group-title" id="circle-mine-title">Your circles<span>${mine.length}</span></h3>
        <div class="circle-list">${mine.map(circleCard).join('')}</div>
      </section>` : ''}
      ${!data.circles.length ? `<section class="circle-empty">
        <span class="circle-empty-art" aria-hidden="true">${icon('users-round')}</span>
        <h3>No circles yet</h3>
        <p>Start a private circle for the friends you revise with. Share a timer when you want company, stay private when you don’t.</p>
        <button type="button" class="primary-button" data-study="new-circle">${icon('plus')}Create a circle</button>
      </section>` : ''}
    </section>`;
  }

  function render() {
    clearInterval(ticker);
    ticker = null;
    for (const tab of root.querySelectorAll('[data-panel]')) tab.setAttribute('aria-pressed', String(tab.dataset.panel === view));
    if (!data) {
      if (visible) {
        if (view === 'insights') {
          panel.setAttribute('aria-busy', 'true');
          panel.innerHTML = insightsState('Loading study history…', 'Getting your saved sessions and goals.');
          message('');
        } else if (view === 'circles') {
          if (!panel.firstChild) {
            panel.innerHTML = `<section class="circles-loading" role="status" aria-live="polite">
              <p class="circles-loading-label">${icon('loader-circle')}Loading circles…</p>
              <div class="circle-list" aria-hidden="true">
                <div class="study-circle circles-skeleton"><span></span><span></span><span></span></div>
                <div class="study-circle circles-skeleton"><span></span><span></span><span></span></div>
              </div>
            </section>`;
          }
        } else if (!panel.firstChild) message('Loading Study…');
      }
      return;
    }
    panel.removeAttribute('aria-busy');
    const count = data.circles.filter(c => c.status === 'pending').length;
    invites.hidden = !count;
    invites.textContent = count;
    if (visible) {
      if (view === 'focus') {
        panel.innerHTML = `${timer(false)}<section id="study-live"></section>`;
        renderLive();
      } else if (view === 'circles') {
        const draft = panel.querySelector('#study-new input')?.value;
        const typing = document.activeElement?.matches('#study-new input');
        panel.innerHTML = `<section id="study-live"></section>${circles()}`;
        const field = panel.querySelector('#study-new input');
        if (draft && field) field.value = draft;
        if (typing && field) field.focus({ preventScroll: true });
        renderLive();
      } else if (data.history) renderStudyInsights(panel, { ...data, now: now() }, goal => request({ action: 'goal', goal }));
      else if (!navigator.onLine || syncNotice) {
        panel.innerHTML = insightsState('Study history unavailable', 'Reconnect to load your study history. Your saved sessions stay on this device.', true);
      } else {
        panel.innerHTML = insightsState('Loading study history…', 'Getting your saved sessions and goals.');
      }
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
    mini.classList.toggle('pending', Boolean(syncNotice));
    mini.title = syncNotice || '';
    if (!mini.hidden) {
      mini.querySelector('span').textContent = rest ? 'Break' : session.paused ? 'Paused' : session.subject;
      mini.querySelector('strong').textContent = reading;
    }
    for (const face of document.querySelectorAll('.study-face')) {
      const digits = face.querySelector('.study-digits');
      if (reading) digits.textContent = reading;
      digits.classList.toggle('long', digits.textContent.length > 5);
      const progress = face.querySelector('.study-progress');
      if (progress) progress.style.strokeDashoffset = rest ? 1 - rest / 300 : session ? elapsed(session) / session.duration : 0;
    }
    if (session?.hostId) for (const label of document.querySelectorAll('[data-credit]')) {
      label.textContent = studyTime(session.credited + elapsed(session) - session.elapsed);
    }
    for (const label of panel.querySelectorAll('[data-live]')) {
      const person = label.dataset.live ? data.live.find(p => p.userId === label.dataset.live) : session;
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

  function focusCircleControl(id, selector = 'alongside') {
    if (!id) return false;
    const control = panel.querySelector(`[data-study="${selector}"][value="${CSS.escape(id)}"]`);
    if (!control) return false;
    control.focus({ preventScroll: true });
    return true;
  }

  function focusCirclesFallback() {
    const next = panel.querySelector('.study-circle [data-study="accept"]') ||
      panel.querySelector('.study-circle [data-study="alongside"]') ||
      panel.querySelector('.circle-empty [data-study="new-circle"]') ||
      panel.querySelector('.circles-tools [data-study="new-circle"]');
    if (next) return next.focus({ preventScroll: true });
    const heading = panel.querySelector('.circles-title h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  function focusCircleAfterChange(id) {
    if (focusCircleControl(id, 'alongside')) return;
    if (focusCircleControl(id, 'manage')) return;
    focusCirclesFallback();
  }

  function setButtonPending(button, label) {
    if (!button) return () => {};
    const original = button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = `${icon('loader-circle')}${label}`;
    return () => {
      if (!button.isConnected) return;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.innerHTML = original;
      button.focus({ preventScroll: true });
    };
  }

  async function click(event) {
    const target = event.target.closest('[data-study],[data-panel]');
    if (!target) return;
    const action = target.dataset.study;
    const value = target.value;
    const circle = target.closest('[data-circle]');
    const id = circle?.dataset.circle;
    if (target.dataset.panel || action === 'circles') {
      view = target.dataset.panel || 'circles';
      notice = '';
      creating = false;
      manageId = '';
      render();
      if (view === 'insights' && account) request();
      if (view === 'circles' && account) loadFriends({ quiet: true });
    } else if (action === 'new-circle') {
      if (pendingAction === 'create') return;
      creating = !creating;
      render();
      queueMicrotask(() => {
        const field = panel.querySelector('#study-new input');
        (field || panel.querySelector('[data-study="new-circle"]'))?.focus({ preventScroll: true });
      });
    } else if (action === 'create-cancel') {
      if (pendingAction === 'create') return;
      creating = false;
      render();
      panel.querySelector('[data-study="new-circle"]')?.focus({ preventScroll: true });
    } else if (action === 'manage') {
      manageId = manageId === value ? '' : value;
      render();
      panel.querySelector(`[data-study="manage"][value="${CSS.escape(value)}"]`)?.focus({ preventScroll: true });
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
      if (mode === value || active()) return;
      mode = value;
      render();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        (zen.open ? zen : panel).querySelector('.study-dial').animate([
          { opacity: .45, transform: 'scale(.98)' }, { opacity: 1, transform: 'scale(1)' },
        ], { duration: 210, easing: 'ease-out' });
      }
      (zen.open ? zen : panel).querySelector(`[value="${mode}"]`).focus({ preventScroll: true });
    } else if (action === 'alongside') {
      circleId = value;
      view = 'focus';
      manageId = '';
      render();
      root.scrollIntoView({ block: 'start' });
    } else if (action === 'start') {
      await request({ action, mode, duration: mode === 'pomodoro' ? 1500 : mode === 'countdown' ? minutes * 60 : 0,
        subject: selected()?.name || 'General study', assessmentId: assessmentId || undefined, circleId: circleId || undefined });
    } else if (action === 'finish') {
      const ready = achievementReady;
      const before = currentAchievementIds();
      if (await finish()) await announceStudy(before, ready);
    }
    else if (action === 'skip') {
      setBreak(0);
      render();
    } else if (['pause', 'resume', 'private'].includes(action)) {
      const ready = action === 'pause' && achievementReady;
      const before = ready ? currentAchievementIds() : null;
      if (await request({ action, startedAt: data.session.startedAt }) && ready) await announceStudy(before, ready);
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
      if (pendingAction) return;
      const field = circle.querySelector('[data-setting="friend"]');
      const friendship = field?.value;
      if (!friendship) return;
      pendingAction = `invite:${id}`;
      const restore = setButtonPending(target, 'Inviting…');
      if (field?.nextElementSibling) field.nextElementSibling.disabled = true;
      const ok = await request({ action, circleId: id, friendship });
      pendingAction = '';
      if (ok) {
        const drawer = panel.querySelector(`#circle-manage-${CSS.escape(id)}`);
        (drawer?.querySelector('.choice-button') || panel.querySelector(`[data-study="manage"][value="${CSS.escape(id)}"]`))?.focus({ preventScroll: true });
      } else restore();
    } else if (action === 'accept' || action === 'decline') {
      if (pendingAction) return;
      const beforeIds = new Set((data?.circles || []).map(c => c.id));
      const ready = action === 'accept' && achievementReady;
      const beforeAchievements = ready ? currentAchievementIds() : null;
      pendingAction = `${action}:${id}`;
      const controls = [...circle.querySelectorAll('[data-study="accept"], [data-study="decline"]')];
      controls.forEach(button => { button.disabled = true; });
      const restore = setButtonPending(target, action === 'accept' ? 'Accepting…' : 'Declining…');
      const ok = await request({ action, circleId: id });
      pendingAction = '';
      if (ok) {
        if (action === 'accept') {
          const added = data?.circles.find(c => !beforeIds.has(c.id));
          focusCircleAfterChange(added?.id || id);
          if (ready) await announceStudy(beforeAchievements, ready);
        } else focusCirclesFallback();
      } else {
        controls.forEach(button => { if (button.isConnected) button.disabled = false; });
        restore();
      }
    } else if (['delete', 'leave', 'remove'].includes(action)) {
      if (pendingAction) return;
      const verb = target.textContent.trim();
      const title = action === 'remove' ? `${verb} access?` : action === 'leave' ? 'Leave circle?' : `${verb}?`;
      if (await showConfirm({ title,
        message: 'This ends access to shared timers. Personal study history stays private.', confirmLabel: verb, danger: true })
        && circle.isConnected) {
        pendingAction = `${action}:${id}`;
        const restore = setButtonPending(target, action === 'delete' ? 'Deleting…' : action === 'leave' ? 'Leaving…' : verb === 'Revoke' ? 'Revoking…' : 'Removing…');
        const ok = await request({ action, circleId: id, friendship: value || undefined });
        pendingAction = '';
        if (ok) {
          if (action === 'remove') {
            const drawer = panel.querySelector(`#circle-manage-${CSS.escape(id)}`);
            const next = drawer?.querySelector('.circle-member button, .choice-button') || panel.querySelector(`[data-study="manage"][value="${CSS.escape(id)}"]`);
            if (next) next.focus({ preventScroll: true });
            else focusCirclesFallback();
          } else focusCirclesFallback();
        } else restore();
      }
    }
    if (['start','pause','resume','finish','skip','private','join','alongside'].includes(action) && !zen.open && visible) {
      panel.querySelector('.study-actions button')?.focus({ preventScroll: true });
    }
  }

  panel.addEventListener('submit', async event => {
    if (event.target.id !== 'study-new') return;
    event.preventDefault();
    if (pendingAction) return;
    const input = event.target.querySelector('input');
    const name = input.value.trim();
    if (!name) return;
    const beforeIds = new Set((data?.circles || []).map(c => c.id));
    const ready = achievementReady;
    const beforeAchievements = ready ? currentAchievementIds() : null;
    pendingAction = 'create';
    const submit = event.target.querySelector('button[type=submit]');
    const restore = setButtonPending(submit, 'Creating…');
    input.readOnly = true;
    const ok = await request({ action: 'create', name });
    pendingAction = '';
    if (ok) {
      creating = false;
      const added = data?.circles.find(c => !beforeIds.has(c.id));
      render();
      focusCircleAfterChange(added?.id);
      if (ready) await announceStudy(beforeAchievements, ready);
    } else if (event.target.isConnected) {
      restore();
      input.readOnly = false;
    } else {
      render();
      const field = panel.querySelector('#study-new input');
      if (field) {
        field.value = name;
        field.focus({ preventScroll: true });
      }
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
    if (journal && event.key === journal.key && journal.read()?.studyVersion !== data?.studyVersion) {
      if (!busy) {
        revision++;
        restore();
        request();
      }
    }
    if (event.key === localKey && account === null && !journal) {
      data = readLocal();
      render();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (account) request();
    else tick();
  });
  window.addEventListener('online', () => { if (account) request(); });
  window.addEventListener('offline', () => {
    if (!account) return;
    connectionNotice = true;
    clearLive();
  });
  return {
    connect,
    refreshAchievements: loadAchievementHistory,
    disconnect() { if (account || journal) disconnect(); },
    reset() { if (journal) safeRemoveItem(journal.key); disconnect(); safeRemoveItem(localKey); setBreak(0); },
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
