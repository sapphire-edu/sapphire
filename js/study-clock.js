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
  const segments = session.segments.slice();
  if (elapsed > session.elapsed) segments.push({ subject: session.subject, assessmentId: session.assessmentId,
    startedAt: data.now, seconds: elapsed - session.elapsed });
  if (body.action === 'finish') {
    return { ...data, now, session: null, history: data.history.concat(segments) };
  }
  if (body.action === 'pause' || body.action === 'resume') {
    return { ...data, now, session: { ...session, elapsed, segments, paused: body.action === 'pause' } };
  }
  return data;
}
