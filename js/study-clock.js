function studyElapsed(session, since, now) {
  const delta = session.paused ? 0 : Math.max(0, (now - since) / 1000);
  return Math.min(session.duration || 28800, session.elapsed + delta);
}

function studyTime(seconds) {
  seconds = Math.floor(seconds);
  const two = value => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return `${hours ? hours + ':' : ''}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

function changeLocalStudy(data, body, now) {
  const session = data.session;
  if (body.action === 'goal') return { ...data, goal: body.goal };
  if (body.action === 'start' && !session) {
    const { subject, assessmentId, mode, duration } = body;
    return { ...data, now, session: { subject, assessmentId, mode, duration, startedAt: now,
      paused: false, elapsed: 0, segments: [] } };
  }
  if (!session || body.startedAt !== session.startedAt) return data;
  const elapsed = studyElapsed(session, data.now, now);
  const segments = session.segments?.slice() || [];
  if (elapsed > session.elapsed) segments.push({ subject: session.subject, assessmentId: session.assessmentId,
    startedAt: data.now, seconds: elapsed - session.elapsed });
  if (body.action === 'finish') {
    return { ...data, now, session: null, history: data.history?.concat(segments) };
  }
  if (body.action === 'pause' || body.action === 'resume') {
    return { ...data, now, session: { ...session, elapsed, credited: elapsed, segments, paused: body.action === 'pause' } };
  }
  return data;
}

function studyJournal(userId) {
  const key = `sapphire-study:${userId}`;
  const read = () => JSON.parse(localStorage.getItem(key));
  const lock = work => navigator.locks ? navigator.locks.request(key, work) : Promise.resolve().then(work);

  function write(clock, offset, pending) {
    const { studyVersion, now, goal, session } = clock;
    if (session?.circleId || session?.hostId || !studyVersion) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify({ studyVersion, now, goal, session, offset, pending }));
  }

  function append(data, change, offset) {
    const saved = read();
    if (saved && saved.studyVersion !== data.studyVersion) return null;
    const pending = saved?.pending || [];
    const at = Math.max(Math.round(Date.now() + offset), data.now, pending.at(-1)?.at || 0);
    const next = changeLocalStudy(data, change, at);
    if (next === data) return null;
    const id = crypto.randomUUID();
    pending.push({ action: 'record', id, base: data.studyVersion, at, change });
    next.studyVersion = id;
    write(next, offset, pending);
    return next;
  }

  function acknowledge(id, response, offset) {
    const saved = read();
    if (saved?.pending[0]?.id !== id) return false;
    if (!response) {
      localStorage.removeItem(key);
      return true;
    }
    saved.pending.shift();
    if (saved.pending.length) {
      write(saved, saved.offset, saved.pending);
      return false;
    }
    write(response, offset, []);
    return true;
  }

  return { key, read, lock, write, append, acknowledge };
}
