// Leaderboard sharing, privacy, ranking and rendering.

let leaderboardDocs = [];

let leaderboardFetchId = 0;

let leaderboardRankBaseline = null;

let leaderboardUnsubscribe = null;

let leaderboardRefreshTimer = null;

let leaderboardSyncTimer = null;

let leaderboardSyncRunning = false;

let leaderboardSyncQueued = false;

// True while a read is in flight, so an empty list can tell "nothing shared" from "not yet back".
let leaderboardLoading = false;

// The handle the board on screen belongs to: the live profile, or the cache's record of it while
// offline. '' means this device cannot say who "you" is.
let leaderboardViewer = '';

// The row a detail popup was opened from, so closing it puts the keyboard back where it started.
let leaderboardReturnFocus = null;

// The social layer is open to every signed-in student: what decides who appears on it is the
// friend graph, not a flag. A student without a username still sees the tab, pointing at the prompt.
async function syncSocialSurfaces() {
  const signedIn = Boolean(cloudState.enabled && cloudState.user && backend.available);
  // The tab is always there: signed out it explains how to sign in, signed in it is the board.
  if (elements.navLeaderboard) {
    elements.navLeaderboard.hidden = false;
  }
  const scheduleImportButton = document.getElementById('calendar-import');
  if (scheduleImportButton) scheduleImportButton.hidden = !signedIn;
  refreshShareGates();
  renderLeaderboardControls();

  if (signedIn) {
    startLeaderboardLive();
    startPresence();
    await fetchLeaderboard();
  } else {
    stopLeaderboardLive();
    stopPresence();
    leaderboardFetchId++;
    leaderboardDocs = [];
    // No session to read through, but the last board on this device is still the student's own:
    // show it, labelled, rather than an empty room.
    const cached = readLeaderboardCache();
    if (cached?.docs.length) {
      renderLeaderboardView(cached.docs, { cachedAt: cached.fetchedAt, cachedUsername: cached.username });
    } else {
      renderLeaderboardView([]);
    }
  }
}

async function shareAssessmentToLeaderboard(subjectId, assessmentId) {
  if (!cloudState.enabled || !cloudState.user || !backend.available) return;
  const subject = state.data.subjects.find(s => s.id === subjectId);
  if (!subject) return;
  if (!assessmentId) return;
  const assessment = subject.assessments.find(a => a.id === assessmentId);
  if (!assessment) return;

  // Averages-only: there is no per-mark entry, so sharing a mark just adds it to (or takes it
  // out of) the subject average, which sync then uploads.
  if (getLeaderboardPrivacy().averagesOnly) {
    const alreadyShared = Boolean(assessment.leaderboardDocId);
    const autoShareOn = Boolean(state.data.leaderboardAutoShare);
    if (alreadyShared) {
      const confirmed = await showConfirm({
        title: 'Remove from your average?',
        message: autoShareOn
          ? `This mark will stop counting towards your ${subject.name} average on the leaderboard, and "Keep everything shared" will be turned off.`
          : `This mark will stop counting towards your ${subject.name} average on the leaderboard.`,
        confirmLabel: 'Remove',
        danger: true,
      });
      if (!confirmed) return;
      assessment.leaderboardDocId = null;
      if (autoShareOn) {
        state.data.leaderboardAutoShare = false;
        renderLeaderboardControls();
      }
    } else {
      assessment.leaderboardDocId = leaderboardDocIdFor(assessment);
    }
    saveData(state.data, { skipLeaderboardSync: true });
    render();
    if (activeSubjectId === subjectId && elements.subjectModal?.classList.contains('is-open')) {
      openSubjectModal(subjectId);
    }
    await syncMyLeaderboardEntries();
    fetchLeaderboard();
    return;
  }

  // If already shared, ask to remove
  if (assessment.leaderboardDocId) {
    const autoShare = Boolean(state.data.leaderboardAutoShare);
    const confirmed = await showConfirm({
      title: 'Remove from leaderboard?',
      message: autoShare
        ? 'This will remove your mark from the shared leaderboard and turn off "Keep everything shared".'
        : 'This will remove your mark from the shared leaderboard.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await backend.leaderboard.remove(assessment.leaderboardDocId);
      assessment.leaderboardDocId = null;
      if (autoShare) {
        state.data.leaderboardAutoShare = false;
        renderLeaderboardControls();
      }
      saveData(state.data);
      renderAssessments();
      if (activeSubjectId === subjectId && elements.subjectModal?.classList.contains('is-open')) {
        openSubjectModal(subjectId);
      }
      fetchLeaderboard();
    } catch (err) {
      console.error('Error removing from leaderboard:', err);
      await showConfirm({ title: 'Error', message: 'Could not remove: ' + err.message, confirmLabel: 'OK', cancelLabel: '' });
    }
    return;
  }

  try {
    await createLeaderboardEntry(subject, assessment);
    saveData(state.data);
    renderAssessments();
    if (activeSubjectId === subjectId && elements.subjectModal?.classList.contains('is-open')) {
      openSubjectModal(subjectId);
    }
    await showConfirm({ title: 'Shared!', message: 'Your mark is now on the leaderboard.', confirmLabel: 'OK', cancelLabel: '' });
    fetchLeaderboard();
  } catch (err) {
    console.error('Error sharing to leaderboard:', err);
    await showConfirm({ title: 'Error', message: 'Failed to share: ' + err.message, confirmLabel: 'OK', cancelLabel: '' });
  }
}

function canUseLeaderboard() {
  return Boolean(cloudState.enabled && cloudState.user && backend.available);
}

// Derived from the assessment so two devices sharing the same mark can't create duplicates.
function leaderboardDocIdFor(assessment) {
  const userPart = String(cloudState.user?.id || '').slice(-12);
  return `${userPart}_${assessment.id}`.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 36);
}

// One entry per subject (instead of per assessment) when "averages only" is on.
function leaderboardSummaryDocIdFor(subject) {
  const userPart = String(cloudState.user?.id || '').slice(-12);
  return `${userPart}_s_${subject.id}`.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 36);
}

function isLeaderboardSummaryDoc(doc) {
  return /^[a-zA-Z0-9]+_s_/.test(String(doc?.id || ''));
}

// Friends can read every leaderboard document directly, so privacy settings must change
// what is uploaded, not just what the page shows.
function leaderboardPayload(subject, assessment) {
  const percent = (assessment.score / assessment.total) * 100;
  const hideRaw = getLeaderboardPrivacy().hideRawMarks;
  const rounded = Math.round(percent);
  return {
    subjectName: normalizeSubjectNameForLeaderboard(subject.name),
    assessmentName: assessment.name,
    score: hideRaw ? rounded : assessment.score,
    total: hideRaw ? 100 : assessment.total,
    percent: hideRaw ? rounded : percent,
    weight: assessment.weight ?? null,
  };
}

// Averages-only mode uploads one exact average per subject, worked out from only the
// marks you've shared (the ones carrying a leaderboardDocId marker). The doc carries the
// combined weight of those marks, so averaging the subject docs gives the same overall
// average as the dashboard instead of counting every subject equally.
function leaderboardSummaryPayload(subject, sharedAssessments = subject.assessments) {
  const average = weightedAverage(sharedAssessments);
  if (average === null) return null;
  const weight = sharedAssessments.reduce(
    (sum, a) => (Number(a.total) > 0 ? sum + (a.weight == null ? 1 : Number(a.weight)) : sum),
    0
  );
  return {
    subjectName: normalizeSubjectNameForLeaderboard(subject.name),
    assessmentName: LEADERBOARD_SUMMARY_NAME,
    score: average,
    total: 100,
    percent: average,
    weight,
  };
}

function getLeaderboardPrivacy() {
  return normalizeLeaderboardPrivacy(state.data.leaderboardPrivacy);
}

function isSubjectShareable(subjectId) {
  const { subjectIds } = getLeaderboardPrivacy();
  return subjectIds === null || subjectIds.includes(subjectId);
}

// Whether the per-assessment Share buttons apply to this subject (they also work in
// averages-only mode, where a shared mark counts towards the subject's uploaded average).
function canShareSubjectMarks(subjectId) {
  // Sharing publishes under a username, so an account without one has nothing to share as yet.
  return Boolean(profileUsername() && isSubjectShareable(subjectId));
}

// The gates above read the username, which arrives after the first paint, so anything already on
// screen has to be asked again when it lands (and when sign-out takes it away) rather than only on
// the next full render.
function refreshShareGates() {
  document.querySelectorAll('[data-action="share-assessment"]').forEach((button) => {
    button.hidden = !canShareSubjectMarks(button.dataset.subjectId);
  });
  renderShareAllButton();
}

// The leaderboard documents this user's settings say should exist right now.
function buildDesiredLeaderboardEntries() {
  const privacy = getLeaderboardPrivacy();
  const autoShare = Boolean(state.data.leaderboardAutoShare);
  const entries = [];
  for (const subject of state.data.subjects) {
    if (!isSubjectShareable(subject.id)) continue;
    if (privacy.averagesOnly) {
      const shared = subject.assessments.filter((a) => a.leaderboardDocId && Number(a.total) > 0);
      const payload = leaderboardSummaryPayload(subject, shared);
      if (payload) entries.push({ docId: leaderboardSummaryDocIdFor(subject), subject, payload });
      continue;
    }
    for (const assessment of subject.assessments) {
      if (!(Number(assessment.total) > 0)) continue;
      if (!autoShare && !assessment.leaderboardDocId) continue;
      entries.push({
        docId: assessment.leaderboardDocId || leaderboardDocIdFor(assessment),
        subject,
        assessment,
        payload: leaderboardPayload(subject, assessment),
      });
    }
  }
  return entries;
}

// Remote docs the privacy settings rule out: per-assessment docs while averages-only is on
// (and vice versa), and anything for a local subject that is no longer ticked. Docs for
// subjects this device doesn't know about yet are left for a Resync to judge.
function isLeaderboardDocBlockedByPrivacy(doc) {
  const privacy = getLeaderboardPrivacy();
  if (isLeaderboardSummaryDoc(doc) !== privacy.averagesOnly) return true;
  // A subject average nothing is sharing into any more (its last shared mark was removed).
  if (
    privacy.averagesOnly &&
    isLeaderboardSummaryDoc(doc) &&
    state.data.subjects.some((subject) => leaderboardSummaryDocIdFor(subject) === doc.id)
  ) {
    return true;
  }
  const localMatches = state.data.subjects.filter(
    (subject) => normalizeSubjectNameForLeaderboard(subject.name) === doc.subjectName
  );
  return localMatches.length > 0 && localMatches.every((subject) => !isSubjectShareable(subject.id));
}

function leaderboardEntryDiffers(doc, payload) {
  return Object.keys(payload).some((key) => {
    const a = doc[key] ?? null;
    const b = payload[key] ?? null;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) > 1e-6;
    return a !== b;
  });
}

async function createLeaderboardEntry(subject, assessment) {
  const docId = leaderboardDocIdFor(assessment);
  // Upsert: it may already be shared from another device.
  await backend.leaderboard.upsert(docId, leaderboardPayload(subject, assessment));
  assessment.leaderboardDocId = docId;
}

function queueLeaderboardSync() {
  if (!canUseLeaderboard() || !cloudState.cloudReady) return;
  clearTimeout(leaderboardSyncTimer);
  leaderboardSyncTimer = setTimeout(() => syncMyLeaderboardEntries(), 1500);
}

function archivedLeaderboardSubjects() {
  return Object.entries(state.data.otherYears)
    .filter(([year]) => Number(year) < state.data.schoolYear)
    .flatMap(([, subjects]) => subjects)
    .filter((subject) => subject.assessments.length);
}

// Brings this user's leaderboard entries in line with their local marks and privacy
// settings: pushes edits, subject renames and name changes, shares new marks when
// auto-share is on, removes entries the privacy settings rule out, and (when
// removeOrphans is set) deletes entries whose assessment no longer exists.
async function syncMyLeaderboardEntries({ removeOrphans = false } = {}) {
  if (!canUseLeaderboard() || !cloudState.cloudReady) return null;
  if (leaderboardSyncRunning) {
    leaderboardSyncQueued = true;
    return null;
  }
  leaderboardSyncRunning = true;
  const result = { created: 0, updated: 0, removed: 0, failed: 0 };
  let localChanged = false;

  try {
    const myName = usernameKey(profileUsername());
    const allDocs = await fetchAllLeaderboardDocs();
    if (!myName || usernameKey(profileUsername()) !== myName || !cloudState.cloudReady) return null;
    const remote = new Map(allDocs.filter((d) => usernameKey(d.username) === myName).map((d) => [d.id, d]));
    const archived = archivedLeaderboardSubjects();
    const historicalIds = new Set();
    for (const subject of archived) {
      historicalIds.add(leaderboardSummaryDocIdFor(subject));
      for (const assessment of subject.assessments) {
        historicalIds.add(leaderboardDocIdFor(assessment));
        if (assessment.leaderboardDocId) historicalIds.add(assessment.leaderboardDocId);
      }
    }
    const referenced = new Set();
    const autoShare = Boolean(state.data.leaderboardAutoShare);
    const privacy = getLeaderboardPrivacy();

    for (const subject of state.data.subjects) {
      const shareable = isSubjectShareable(subject.id);
      for (const assessment of subject.assessments) {
        if (!shareable) {
          // Hidden by privacy settings: its doc (if any) is removed below.
          if (assessment.leaderboardDocId) {
            assessment.leaderboardDocId = null;
            localChanged = true;
          }
          continue;
        }
        if (privacy.averagesOnly) {
          // No per-mark docs here: the marker just records that the mark counts towards the
          // subject average. "Keep everything shared" adds new marks to it automatically.
          if (autoShare && !assessment.leaderboardDocId && Number(assessment.total) > 0) {
            assessment.leaderboardDocId = leaderboardDocIdFor(assessment);
            localChanged = true;
          }
          continue;
        }
        // Shared from another device before this one synced.
        const derivedId = leaderboardDocIdFor(assessment);
        if (!assessment.leaderboardDocId && remote.has(derivedId) && !historicalIds.has(derivedId)) {
          assessment.leaderboardDocId = derivedId;
          localChanged = true;
        }
      }
    }

    for (const entry of buildDesiredLeaderboardEntries()) {
      const { docId, payload, assessment, subject } = entry;
      try {
        if (remote.has(docId)) {
          referenced.add(docId);
          if (leaderboardEntryDiffers(remote.get(docId), payload)) {
            await backend.leaderboard.update(docId, payload);
            result.updated += 1;
          }
          continue;
        }
        if (assessment?.leaderboardDocId && !autoShare) {
          // Not in the listing: either just created, or removed on another device.
          try {
            await backend.leaderboard.get(docId);
            referenced.add(docId);
          } catch (err) {
            if (err?.code !== 404) throw err;
            if (remote.has(leaderboardSummaryDocIdFor(subject))) {
              // Just switched away from averages-only: the marks were shared, so publish them.
              await createLeaderboardEntry(subject, assessment);
              referenced.add(assessment.leaderboardDocId);
              result.created += 1;
            } else {
              assessment.leaderboardDocId = null;
            }
            localChanged = true;
          }
          continue;
        }
        await backend.leaderboard.upsert(docId, payload);
        referenced.add(docId);
        result.created += 1;
        if (assessment && assessment.leaderboardDocId !== docId) {
          assessment.leaderboardDocId = docId;
          localChanged = true;
        }
      } catch (err) {
        console.error('Leaderboard sync error:', err);
        result.failed += 1;
      }
    }

    for (const [docId, doc] of remote) {
      if (referenced.has(docId)) continue;
      if (!removeOrphans && !historicalIds.has(docId) && !isLeaderboardDocBlockedByPrivacy(doc)) continue;
      try {
        await backend.leaderboard.remove(docId);
        remote.delete(docId);
        result.removed += 1;
      } catch (err) {
        console.error('Leaderboard orphan removal error:', err);
        result.failed += 1;
      }
    }
    for (const subject of archived) {
      for (const assessment of subject.assessments) {
        if (!assessment.leaderboardDocId || remote.has(assessment.leaderboardDocId)) continue;
        assessment.leaderboardDocId = null;
        localChanged = true;
      }
    }
  } catch (err) {
    console.error('Leaderboard sync error:', err);
    result.failed += 1;
  } finally {
    leaderboardSyncRunning = false;
  }

  if (localChanged) {
    saveData(state.data, { skipLeaderboardSync: true });
    render();
    if (elements.subjectModal?.classList.contains('is-open') && activeSubjectId) {
      openSubjectModal(activeSubjectId);
    }
  }
  if (result.created || result.updated || result.removed) {
    fetchLeaderboard();
  }
  if (leaderboardSyncQueued) {
    leaderboardSyncQueued = false;
    queueLeaderboardSync();
  }
  return result;
}

function startLeaderboardLive() {
  if (leaderboardUnsubscribe) return;
  try {
    leaderboardUnsubscribe = backend.leaderboard.subscribe(() => {
      clearTimeout(leaderboardRefreshTimer);
      leaderboardRefreshTimer = setTimeout(fetchLeaderboard, 400);
    });
  } catch (err) {
    console.error('Leaderboard live updates unavailable:', err);
  }
}

function stopLeaderboardLive() {
  clearTimeout(leaderboardRefreshTimer);
  if (!leaderboardUnsubscribe) return;
  try {
    leaderboardUnsubscribe();
  } catch (_) {}
  leaderboardUnsubscribe = null;
}

function renderLeaderboardControls() {
  const privacy = getLeaderboardPrivacy();
  if (elements.leaderboardAutoShare) {
    elements.leaderboardAutoShare.checked = Boolean(state.data.leaderboardAutoShare);
    const toggleLabel = elements.leaderboardAutoShare.closest('.lb-toggle');
    if (toggleLabel) {
      toggleLabel.title = privacy.averagesOnly
        ? 'Automatically count new marks towards your subject averages'
        : 'Automatically share new and edited marks';
    }
  }
  if (elements.leaderboardPrivacyModal?.classList.contains('is-open')) {
    renderLeaderboardPrivacyModal();
  }
}

function renderLeaderboardPrivacyModal() {
  const privacy = getLeaderboardPrivacy();
  if (elements.leaderboardPrivacySubjects) {
    elements.leaderboardPrivacySubjects.innerHTML = state.data.subjects.length
      ? state.data.subjects
          .map(
            (subject) => `
              <label class="lb-toggle privacy-subject">
                <input type="checkbox" data-privacy-subject-id="${escapeHtml(subject.id)}" ${isSubjectShareable(subject.id) ? 'checked' : ''} />
                <span class="privacy-subject-icon" style="background:${safeColor(subject.color)}">${subjectIconHtml(resolveSubjectIcon(subject.icon, subject.name))}</span>
                <span>${escapeHtml(subject.name)}</span>
              </label>
            `
          )
          .join('')
      : '<div class="empty-state">No subjects yet.</div>';
  }
  const privacyCount = document.getElementById('leaderboard-privacy-count');
  if (privacyCount) {
    const total = state.data.subjects.length;
    const shared = state.data.subjects.filter((subject) => isSubjectShareable(subject.id)).length;
    privacyCount.textContent = total ? `${shared} of ${total} shared` : '';
  }
  if (elements.leaderboardPrivacyNewNote) {
    elements.leaderboardPrivacyNewNote.hidden = privacy.subjectIds === null;
  }
  if (elements.leaderboardPrivacyHideRaw) {
    elements.leaderboardPrivacyHideRaw.checked = privacy.hideRawMarks;
    // Averages are always rounded, so this only matters for per-assessment sharing.
    elements.leaderboardPrivacyHideRaw.disabled = privacy.averagesOnly;
    elements.leaderboardPrivacyHideRaw.closest('.lb-toggle')?.classList.toggle('is-disabled', privacy.averagesOnly);
  }
  if (elements.leaderboardPrivacyAverages) {
    elements.leaderboardPrivacyAverages.checked = privacy.averagesOnly;
  }
}

function setLeaderboardPrivacyMessage(message) {
  setInlineMessage(elements.leaderboardPrivacyMessage, message);
}

function updateLeaderboardPrivacy(changes) {
  state.data.leaderboardPrivacy = { ...getLeaderboardPrivacy(), ...changes };
  saveData(state.data);
  render();
  renderShareAllButton();
  renderLeaderboardControls();
  if (elements.subjectModal?.classList.contains('is-open') && activeSubjectId) {
    openSubjectModal(activeSubjectId);
  }
  setLeaderboardPrivacyMessage('Saved. Updating the leaderboard…');
}

async function unshareEverythingFromLeaderboard() {
  if (!canUseLeaderboard()) return;
  const confirmed = await showConfirm({
    title: 'Unshare everything?',
    message: 'This removes all of your marks from the leaderboard and turns off auto-sharing. Your marks stay saved in Sapphire.',
    confirmLabel: 'Unshare',
    danger: true,
  });
  if (!confirmed) return;

  // Turn sharing off first so a queued sync can't put anything back.
  clearTimeout(leaderboardSyncTimer);
  state.data.leaderboardAutoShare = false;
  [...state.data.subjects, ...archivedLeaderboardSubjects()].forEach((subject) => {
    subject.assessments.forEach((assessment) => {
      assessment.leaderboardDocId = null;
    });
  });
  saveData(state.data, { skipLeaderboardSync: true });

  let removed = 0;
  let failed = 0;
  try {
    const myName = usernameKey(profileUsername());
    const mine = (await fetchAllLeaderboardDocs()).filter((doc) => usernameKey(doc.username) === myName);
    for (const doc of mine) {
      try {
        await backend.leaderboard.remove(doc.id);
        removed += 1;
      } catch (err) {
        console.error('Leaderboard unshare error:', err);
        failed += 1;
      }
    }
  } catch (err) {
    console.error('Leaderboard unshare error:', err);
    failed += 1;
  }

  render();
  renderLeaderboardControls();
  if (elements.subjectModal?.classList.contains('is-open') && activeSubjectId) {
    openSubjectModal(activeSubjectId);
  }
  fetchLeaderboard();
  setLeaderboardPrivacyMessage(
    failed
      ? 'Some marks could not be removed. Try again in a moment.'
      : `Removed ${removed} entr${removed === 1 ? 'y' : 'ies'} from the leaderboard.`
  );
}

async function shareAllAssessmentsToLeaderboard() {
  if (!cloudState.enabled || !cloudState.user || !backend.available) return;
  const pending = state.data.subjects
    .filter((subject) => canShareSubjectMarks(subject.id))
    .flatMap((subject) =>
      subject.assessments.filter((a) => !a.leaderboardDocId).map((assessment) => ({ subject, assessment }))
    );
  if (pending.length === 0) return;

  if (getLeaderboardPrivacy().averagesOnly) {
    const confirmedAverages = await showConfirm({
      title: 'Share everything?',
      message: `This will count ${pending.length} mark${pending.length !== 1 ? 's' : ''} towards your subject averages on the leaderboard.`,
      confirmLabel: 'Share all',
    });
    if (!confirmedAverages) return;
    pending.forEach(({ assessment }) => {
      assessment.leaderboardDocId = leaderboardDocIdFor(assessment);
    });
    saveData(state.data, { skipLeaderboardSync: true });
    render();
    if (elements.subjectModal?.classList.contains('is-open') && activeSubjectId) {
      openSubjectModal(activeSubjectId);
    }
    await syncMyLeaderboardEntries();
    fetchLeaderboard();
    return;
  }

  const confirmed = await showConfirm({
    title: 'Share everything?',
    message: `This will share ${pending.length} assessment${pending.length !== 1 ? 's' : ''} to the leaderboard.`,
    confirmLabel: 'Share all',
  });
  if (!confirmed) return;

  if (elements.shareAllAssessments) elements.shareAllAssessments.disabled = true;
  let failed = 0;
  for (const { subject, assessment } of pending) {
    try {
      await createLeaderboardEntry(subject, assessment);
    } catch (err) {
      console.error('Error sharing to leaderboard:', err);
      failed += 1;
    }
  }
  saveData(state.data);
  render();
  if (elements.subjectModal?.classList.contains('is-open') && activeSubjectId) {
    openSubjectModal(activeSubjectId);
  }
  fetchLeaderboard();

  const shared = pending.length - failed;
  await showConfirm({
    title: failed ? 'Partly shared' : 'Shared!',
    message: failed
      ? `Shared ${shared} of ${pending.length}. ${failed} failed — try again in a moment.`
      : `All ${shared} assessment${shared !== 1 ? 's are' : ' is'} now on the leaderboard.`,
    confirmLabel: 'OK',
    cancelLabel: '',
  });
}

function fetchAllLeaderboardDocs() {
  return backend.leaderboard.listAll();
}

// The cache holds what the student last saw, tied to the account it was read for. It is painted
// only when a read fails: nothing here satisfies a write or a friend action, and a fresh online
// read replaces the whole entry rather than merging into it, so a name never outlives a friendship.
// The handle rides along because offline there is no live profile to say which row is the caller's.
function saveLeaderboardCache(docs) {
  const owner = cloudState.user?.id;
  if (!owner) return;
  safeSetItem(
    LEADERBOARD_CACHE_KEY,
    JSON.stringify({
      owner,
      username: profileUsername() || null,
      fetchedAt: Date.now(),
      docs: docs.slice(-LEADERBOARD_CACHE_MAX_DOCS),
    })
  );
}

function readLeaderboardCache() {
  try {
    const value = JSON.parse(safeGetItem(LEADERBOARD_CACHE_KEY) || 'null');
    if (!value || !value.owner || !Array.isArray(value.docs)) return null;
    const owner = cloudState.user?.id;
    // The owner must match the account we can verify. Offline there is no verification to be had
    // — the session check needs the network — so the device's own session stands in for it; the
    // cache is dropped the moment that session ends.
    if (owner ? value.owner !== owner : !backend.auth?.hasSession) return null;
    return {
      fetchedAt: Number(value.fetchedAt) || 0,
      docs: value.docs,
      // '' when the board was cached before this device knew the handle: "you" is then unknown,
      // which the summary says by leaving the rank out rather than by printing a dash.
      username: typeof value.username === 'string' ? value.username : '',
    };
  } catch (_) {
    return null;
  }
}

function clearLeaderboardCache() {
  safeRemoveItem(LEADERBOARD_CACHE_KEY);
}

// Says plainly that this is not live, and since when.
function staleBoardHtml(fetchedAt) {
  const when = fetchedAt
    ? new Date(fetchedAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })
    : '';
  return `
    <div class="lb-stale" role="status">
      <i class="ph ph-cloud-slash" aria-hidden="true"></i>
      Showing your last update${when ? `, ${escapeHtml(when)}` : ''} · not live
    </div>
  `;
}

async function fetchLeaderboard() {
  if (!elements.leaderboardList) return;
  // Not signed in, or the session is still being decided: the view picks the one state that fits
  // and there is nothing to read yet.
  if (leaderboardPhase() !== 'ready') {
    renderLeaderboardView([]);
    return;
  }
  const fetchId = ++leaderboardFetchId;
  leaderboardLoading = true;
  if (leaderboardDocs.length === 0) renderLeaderboardView([]);

  try {
    const docs = await fetchAllLeaderboardDocs();
    // A newer fetch (e.g. from a live update) has already started.
    if (fetchId !== leaderboardFetchId) return;
    leaderboardLoading = false;
    saveLeaderboardCache(docs);
    renderLeaderboardView(docs);
  } catch (err) {
    if (fetchId !== leaderboardFetchId) return;
    leaderboardLoading = false;
    // Offline is not an error to report when there is a board to show instead.
    const cached = readLeaderboardCache();
    if (cached?.docs?.length) {
      renderLeaderboardBoard(cached.docs, { cachedAt: cached.fetchedAt, cachedUsername: cached.username });
      return;
    }
    console.error('Leaderboard fetch error:', err);
    if (leaderboardDocs.length === 0) {
      elements.leaderboardList.removeAttribute('aria-busy');
      elements.leaderboardList.innerHTML = leaderboardLoadErrorHtml(err);
    }
  }
}

// A throttle is a wait, not a fault, and the rest of the app already says so in those words; both
// reads offer the same way out, because a board that failed can always be asked for again.
function leaderboardLoadErrorHtml(error) {
  const throttled = error?.code === 429;
  return leaderboardStateHtml(
    throttled ? 'ph-hourglass' : 'ph-warning',
    throttled ? 'Too many refreshes' : 'Could not load leaderboard.',
    throttled ? 'Wait a minute and try again.' : 'Something went wrong on the way. Try again.',
    `<button class="ghost-button with-icon" type="button" data-action="leaderboard-retry">
      <i class="ph ph-arrows-clockwise button-icon" aria-hidden="true"></i>
      Try again
    </button>`,
  );
}
function loadLeaderboardRankBaseline() {
  try {
    leaderboardRankBaseline = JSON.parse(safeGetItem(LEADERBOARD_RANKS_KEY) || '{}') || {};
  } catch (_) {
    leaderboardRankBaseline = {};
  }
}

// Ranks are compared against what was saved the last time the tab was opened.
function updateLeaderboardRanks(filter, users) {
  if (!leaderboardRankBaseline) loadLeaderboardRankBaseline();
  const previous = leaderboardRankBaseline[filter] || null;
  const current = {};
  users.forEach((user) => {
    current[user.username] = user.rank;
    const before = previous?.[user.username];
    user.movement = !previous ? 0 : before ? before - user.rank : 'new';
  });
  // Only remember ranks the user has actually seen.
  if (!document.querySelector('[data-view="leaderboard"]')?.classList.contains('is-active')) return;
  let stored = {};
  try {
    stored = JSON.parse(safeGetItem(LEADERBOARD_RANKS_KEY) || '{}') || {};
  } catch (_) {}
  stored[filter] = current;
  safeSetItem(LEADERBOARD_RANKS_KEY, JSON.stringify(stored));
}

// Placeholders that paintPresence() fills in without rebuilding the list.
function presenceDotHtml(username) {
  return `<span class="lb-presence-dot" data-presence-for="${escapeHtml(username)}" hidden></span>`;
}

function presenceTextHtml(username) {
  return `<span class="lb-presence" data-presence-for="${escapeHtml(username)}"></span>`;
}

function leaderboardMovementHtml(movement) {
  if (movement === 'new') return '<span class="lb-move lb-move--new">New</span>';
  // The column stays lined up with a dash when there is no movement.
  if (!movement) return '<span class="lb-move lb-move--none v2-only" title="No change since you last looked">–</span>';
  const up = movement > 0;
  return `<span class="lb-move lb-move--${up ? 'up' : 'down'}" title="${up ? 'Up' : 'Down'} ${Math.abs(movement)} since you last looked"><i class="ph ph-bold ph-caret-${up ? 'up' : 'down'}"></i>${Math.abs(movement)}</span>`;
}

// Weighted the same way as the dashboard so the numbers line up.
function leaderboardAverage(docs) {
  return weightedAverage(docs.map((d) => ({ score: d.score, total: d.total, weight: d.weight ?? null }))) ?? 0;
}

// The name a student confirmed at sign-up, which the API returns only to their accepted friends
// and to themselves, falling back to the username for a record with no name on it. The username
// still identifies the row — it is what you type to add someone — so it rides beside it.
function studentName(user) {
  return String(user?.name || user?.username || '').trim() || 'Student';
}

// Fills the assessment filter for the chosen subject and returns the assessment it settled on.
// With "All Subjects" or the core set there is no single subject to rank inside, so it hides.
function renderAssessmentOptions(docs, selectedSubject) {
  const select = elements.leaderboardAssessmentSelect;
  if (!select) return 'all';
  if (selectedSubject === 'all' || selectedSubject === 'core') {
    select.hidden = true;
    select.innerHTML = '<option value="all">All assessments</option>';
    return 'all';
  }
  const names = Array.from(
    new Set(
      docs
        .map((doc) => doc.assessmentName)
        .filter((name) => name && name !== LEADERBOARD_SUMMARY_NAME)
    )
  ).sort((a, b) => a.localeCompare(b));
  const previous = select.value;
  select.hidden = names.length === 0;
  select.innerHTML =
    '<option value="all">All assessments</option>' +
    names
      .map((name) => `<option value="${escapeAttr(name)}">${escapeHtml(name)}</option>`)
      .join('');
  select.value = names.includes(previous) ? previous : 'all';
  return select.value;
}

function leaderboardHeadHtml() {
  return `
    <div class="lb-head v2-only" aria-hidden="true">
      <span>Rank</span>
      <span class="lb-head-student">Student</span>
      <span class="lb-head-grade">Grade</span>
      <span class="lb-head-average">Average</span>
    </div>
  `;
}

// The room a student is sharing: their own row and nobody else yet, so the board says so and
// points at the one thing that changes it.
function leaderboardAloneHtml() {
  return `
    <div class="lb-alone">
      <span class="lb-alone-text">You're the only one here so far. Add a friend by username to compare averages.</span>
      <button class="ghost-button with-icon" type="button" data-action="leaderboard-add-friend">
        <i class="ph ph-user-plus button-icon" aria-hidden="true"></i>
        Add a friend
      </button>
    </div>
  `;
}

// Every social surface waits on the same two facts — is there a session, and does that session
// have a profile — before it decides anything. Until both are in there is one holding state, so a
// returning student never watches a sign-in card or a username prompt go past on the way to their
// own board, and nothing is decided before the answer is known.
function leaderboardPhase() {
  if (!cloudState.decided) return 'holding';
  if (!cloudState.enabled) return 'signed-out';
  if (!cloudState.ready) return 'holding';
  if (!cloudState.user) return 'signed-out';
  if (!socialProfile.loaded) return 'holding';
  if (!profileUsername()) return 'no-username';
  return 'ready';
}

// Shaped like the board it stands in for — same head, same row height, same card — so nothing
// moves when the real rows arrive.
function leaderboardHoldingHtml() {
  return `
    ${leaderboardHeadHtml()}
    ${Array.from({ length: 3 }, () => '<div class="lb-hold-row" aria-hidden="true"></div>').join('')}
  `;
}

function leaderboardStateHtml(icon, title, hint, action) {
  return `
    <div class="lb-state">
      <div class="empty-state lb-empty">
        <span class="lb-empty-icon v2-only" aria-hidden="true"><i class="ph ${icon}"></i></span>
        <strong class="lb-empty-title v2-only">${title}</strong>
        <span class="lb-empty-hint v2-only">${hint}</span>
        ${action}
      </div>
    </div>
  `;
}

function clearLeaderboardSummary() {
  const summaryEl = document.getElementById('leaderboard-summary');
  if (!summaryEl) return;
  summaryEl.hidden = true;
  summaryEl.innerHTML = '';
}

function renderLeaderboardHolding() {
  const list = elements.leaderboardList;
  clearLeaderboardSummary();
  list.setAttribute('aria-busy', 'true');
  list.innerHTML = leaderboardHoldingHtml();
}

function renderLeaderboardView(docs, options = {}) {
  if (!elements.leaderboardList) return;
  const phase = leaderboardPhase();
  const cached = readLeaderboardCache();
  // Whichever state takes the list, it decides afresh who "you" is; only a board that painted
  // rows leaves a handle behind.
  leaderboardViewer = '';
  // A returning student's own board is already on the device: show it, labelled, instead of the
  // spinner while the session is still being decided. It never stands in for a signed-out answer —
  // a session that ended gets the sign-in state and no rows, whoever's cache is on the disk.
  if (phase === 'holding' && cached?.docs?.length) {
    renderLeaderboardBoard(cached.docs, { cachedAt: cached.fetchedAt, cachedUsername: cached.username });
    return;
  }
  if (phase === 'holding') {
    renderLeaderboardHolding();
    return;
  }
  if (phase === 'signed-out') {
    clearLeaderboardSummary();
    elements.leaderboardList.removeAttribute('aria-busy');
    elements.leaderboardList.innerHTML = leaderboardStateHtml(
      'ph-trophy',
      'Sign in to use the leaderboard',
      'Your marks stay on this device until you sign in. Friends compare averages only, and only with friends they accept.',
      `<button class="primary-button with-icon" type="button" data-action="leaderboard-sign-in">
        <i class="ph ph-sign-in button-icon" aria-hidden="true"></i>
        Sign in with Google
      </button>`,
    );
    return;
  }
  if (phase === 'no-username') {
    clearLeaderboardSummary();
    elements.leaderboardList.removeAttribute('aria-busy');
    elements.leaderboardList.innerHTML = leaderboardStateHtml(
      'ph-user-circle',
      'Choose a username',
      "Friends see your name and your username. Pick a username and you'll show up here.",
      `<button class="primary-button with-icon" type="button" data-action="open-profile">
        <i class="ph ph-pencil-simple button-icon" aria-hidden="true"></i>
        Choose username
      </button>`,
    );
    return;
  }
  renderLeaderboardBoard(docs, options);
}

function renderLeaderboardBoard(docs, options = {}) {
  // A cached board is read out, never written back: it drives no movement, no rank baseline.
  const cachedAt = options.cachedAt || 0;
  // Offline the profile read fails, so the caller's own row could not match "you" and the summary
  // above it read "Your rank —" over the student's own average. The cache records whose board it
  // is, and that stands in for the profile; with neither, "you" is unknown rather than absent.
  const viewer = profileUsername() || (cachedAt ? options.cachedUsername || '' : '');
  leaderboardViewer = viewer;
  elements.leaderboardList.removeAttribute('aria-busy');
  leaderboardDocs = docs;
  const summaryEl = document.getElementById('leaderboard-summary');
  const clearSummary = () => {
    if (!summaryEl) return;
    summaryEl.hidden = true;
    summaryEl.innerHTML = '';
  };
  const emptyHtml = (icon, title, hint) => `
    <div class="empty-state lb-empty">
      <span class="lb-empty-icon v2-only" aria-hidden="true"><i class="ph ${icon}"></i></span>
      <strong class="lb-empty-title v2-only">${title}</strong>
      <span class="lb-empty-hint v2-only">${hint}</span>
    </div>
  `;

  // An empty board is an empty room, not a locked one: the same board, with the way in. While the
  // first read is still in flight the same card holds the space instead.
  if (docs.length === 0) {
    clearSummary();
    if (!cachedAt && leaderboardLoading) {
      elements.leaderboardList.setAttribute('aria-busy', 'true');
      elements.leaderboardList.innerHTML = leaderboardHoldingHtml();
      return;
    }
    elements.leaderboardList.innerHTML =
      (cachedAt ? staleBoardHtml(cachedAt) : '') +
      leaderboardHeadHtml() +
      `
      <div class="empty-state lb-empty">
        <span class="lb-empty-icon v2-only" aria-hidden="true"><i class="ph ph-trophy"></i></span>
        <strong class="lb-empty-title v2-only">Nothing shared yet</strong>
        <span class="lb-empty-hint v2-only">Share a mark from any subject and it appears here — yours alone until you add a friend by username.</span>
        <button class="primary-button with-icon" type="button" data-action="leaderboard-add-friend">
          <i class="ph ph-user-plus button-icon" aria-hidden="true"></i>
          Add a friend
        </button>
      </div>
    `;
    return;
  }

  const selectedSubject = elements.leaderboardSubjectSelect?.value || 'all';

  // Update subject dropdown options
  const subjects = new Set(docs.map(d => d.subjectName));
  if (elements.leaderboardSubjectSelect) {
    const currentValue = elements.leaderboardSubjectSelect.value;
    elements.leaderboardSubjectSelect.innerHTML = '<option value="all">All Subjects</option>' +
      '<option value="core">Main 6 Subjects</option>' +
      Array.from(subjects).sort().map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
    elements.leaderboardSubjectSelect.value = currentValue === 'core' || subjects.has(currentValue) ? currentValue : 'all';
  }

  const subjectDocs = selectedSubject === 'all' ? docs
    : selectedSubject === 'core' ? docs.filter(d => CORE_LEADERBOARD_SUBJECTS.has(d.subjectName))
    : docs.filter(d => d.subjectName === selectedSubject);

  // Inside one subject the board can be read per assessment as well as per subject, so a single
  // task is a ranking in its own right.
  const selectedAssessment = renderAssessmentOptions(subjectDocs, selectedSubject);
  const filteredDocs = selectedAssessment === 'all'
    ? subjectDocs
    : subjectDocs.filter((doc) => doc.assessmentName === selectedAssessment);

  if (filteredDocs.length === 0) {
    clearSummary();
    elements.leaderboardList.innerHTML = emptyHtml(
      'ph-books',
      'Nothing shared here yet',
      'Nobody has shared marks for this filter. Try another subject or “All Subjects”.'
    );
    return;
  }

  // Group by username: it is the stable identity across a rename. The name rides along for display.
  const userMap = new Map();
  for (const doc of filteredDocs) {
    const key = doc.username;
    if (!userMap.has(key)) {
      userMap.set(key, { username: doc.username, name: doc.name || doc.username, assessments: [] });
    }
    userMap.get(key).assessments.push(doc);
  }

  // Calculate overall average for each user and sort
  const users = Array.from(userMap.values()).map(u => {
    u.average = leaderboardAverage(u.assessments);
    // Group assessments by subject for the detail view
    u.subjectGroups = {};
    for (const a of u.assessments) {
      if (!u.subjectGroups[a.subjectName]) {
        u.subjectGroups[a.subjectName] = [];
      }
      u.subjectGroups[a.subjectName].push(a);
    }
    return u;
  });
  // Compare at the precision shown so people who look tied are tied, then give tied
  // users the same rank (1, 1, 1, 4). Name order keeps ties from shuffling between fetches.
  const rankScore = (user) => Math.round(user.average * 10);
  users.sort((a, b) => rankScore(b) - rankScore(a) || String(a.username).localeCompare(String(b.username)));
  users.forEach((user, i) => {
    const prev = users[i - 1];
    user.rank = prev && rankScore(prev) === rankScore(user) ? prev.rank : i + 1;
  });
  // A shared rank is marked as a tie rather than left to look like a numbering bug.
  const sharing = new Map();
  users.forEach((user) => sharing.set(user.rank, (sharing.get(user.rank) || 0) + 1));
  users.forEach((user) => {
    user.tie = (sharing.get(user.rank) || 1) > 1;
  });
  // A cached board informs nothing: the baseline and the movement column stay as they were.
  if (!cachedAt) updateLeaderboardRanks(selectedSubject, users);

  const isCurrentUser = (name) => Boolean(viewer) && usernameKey(name) === usernameKey(viewer);
  const avatarInitials = (name) => {
    const letters = usernameInitials(name);
    return letters ? escapeHtml(letters) : '?';
  };
  const v2RankHtml = (user) => {
    if (user.tie) {
      const others = sharing.get(user.rank) - 1;
      return `<span class="lb-rank-v2 v2-only lb-rank-tied" title="Tied with ${others} other${others === 1 ? '' : 's'}">=${user.rank}</span>`;
    }
    return user.rank <= 3
      ? `<span class="lb-medal v2-only" data-place="${user.rank}" title="${user.rank === 1 ? '1st' : user.rank === 2 ? '2nd' : '3rd'}"><i class="ph ${user.rank === 1 ? 'ph-trophy' : 'ph-medal'}" aria-hidden="true"></i></span>`
      : `<span class="lb-rank-v2 v2-only">${user.rank}</span>`;
  };

  if (summaryEl) {
    const me = users.find((u) => isCurrentUser(u.username));
    const leaders = users.filter((u) => u.rank === 1);
    const top = users[0];
    const filterLabel = selectedSubject === 'all' ? 'All subjects'
      : selectedSubject === 'core' ? 'Main 6 subjects'
      : selectedAssessment !== 'all' ? `${selectedSubject} · ${selectedAssessment}`
      : selectedSubject;
    const meGrade = me ? getLetterGrade(me.average) : null;
    const gap = me && top ? top.average - me.average : 0;
    const meMove = me && typeof me.movement === 'number' && me.movement !== 0
      ? `<span class="lb-move lb-move--${me.movement > 0 ? 'up' : 'down'}"><i class="ph ph-caret-${me.movement > 0 ? 'up' : 'down'}" aria-hidden="true"></i>${Math.abs(me.movement)}</span> since you last looked`
      : me?.movement === 'new' ? 'New on this board' : 'No change since you last looked';
    const cell = (label, value, sub) => `
      <div class="lb-stat">
        <div class="lb-stat-label">${label}</div>
        <div class="lb-stat-value">${value}</div>
        <div class="lb-stat-sub">${sub}</div>
      </div>
    `;
    const cells = [
      // No known handle, no "you" at all: those two lines are left out rather than printed as
      // dashes that read like missing data over the student's own row.
      viewer ? cell('Your rank',
        me ? `${me.tie ? '=' : '#'}${me.rank}<span class="lb-stat-of"> of ${users.length}</span>` : '—',
        me ? (me.tie ? 'Tied — same score as another student' : meMove) : 'Share a mark to join') : '',
      viewer ? cell('Your average',
        me ? `${me.average.toFixed(1)}%${meGrade ? ` <span class="v2-grade" data-grade="${meGrade[0]}">${meGrade}</span>` : ''}` : '—',
        !me ? 'Not on this board yet' : me.rank === 1 ? 'Top of the board' : `${gap.toFixed(1)}% behind #1`) : '',
      cell('Top average',
        `${top.average.toFixed(1)}%`,
        escapeHtml(leaders.length > 1 ? `${leaders.length} tied for #1` : studentName(top))),
      cell('Sharing',
        `${users.length}<span class="lb-stat-of"> ${users.length === 1 ? 'person' : 'people'}</span>`,
        escapeHtml(filterLabel)),
    ].filter(Boolean);
    summaryEl.innerHTML = cells.join('');
    summaryEl.style.setProperty('--lb-stat-count', String(cells.length));
    summaryEl.hidden = false;
  }

  const v2HeadHtml = (cachedAt ? staleBoardHtml(cachedAt) : '') + leaderboardHeadHtml();

  const singleAssessment = selectedAssessment !== 'all';
  const aloneHtml = !friends.friends.length && users.length <= 1 ? leaderboardAloneHtml() : '';
  elements.leaderboardList.innerHTML = v2HeadHtml + users.map((user) => {
    const rank = user.rank;
    const rankIcon = user.tie
      ? ''
      : rank === 1 ? '<i class="ph ph-fill ph-trophy" style="color: #f6b96e; font-size: 20px;"></i>'
        : rank === 2 ? '<i class="ph ph-fill ph-medal" style="color: #a8b4c4; font-size: 20px;"></i>'
        : rank === 3 ? '<i class="ph ph-fill ph-medal" style="color: #cd7f32; font-size: 20px;"></i>'
        : `<span class="lb-rank-num">${rank}</span>`;
    const subjectCount = Object.keys(user.subjectGroups).length;
    const assessmentCount = user.assessments.filter((a) => !isLeaderboardSummaryDoc(a)).length;
    const highlight = isCurrentUser(user.username) ? ' leaderboard-entry--you' : '';
    const grade = getLetterGrade(user.average);

    // Build meta text based on filter
    const isFiltered = selectedSubject !== 'all' && selectedSubject !== 'core';
    const assessmentText = assessmentCount
      ? `${assessmentCount} assessment${assessmentCount !== 1 ? 's' : ''}`
      : 'Average only';
    const scored = user.assessments.find((a) => !isLeaderboardSummaryDoc(a));
    const metaText = singleAssessment && scored
      ? `${formatPercentValue(scored.score)} / ${formatPercentValue(scored.total)}${user.tie ? ' · tied' : ''}`
      : isFiltered
        ? assessmentText
        : `${subjectCount} subject${subjectCount !== 1 ? 's' : ''} · ${assessmentText}`;

    // A row opens a dialog, so it behaves like a button: focusable, announced as one, and opened
    // with the keys a button answers to.
    const rowLabel = `${studentName(user)}, ${user.tie ? 'tied ' : ''}rank ${user.rank} of ${users.length}, ${user.average.toFixed(1)}%${isCurrentUser(user.username) ? ', you' : ''}. Open details`;
    return `
      <div class="leaderboard-entry${highlight}" data-username="${escapeHtml(user.username)}" data-action="open-lb-popup"
        role="button" tabindex="0" aria-haspopup="dialog" aria-label="${escapeAttr(rowLabel)}">
        <div class="leaderboard-entry-summary" style="cursor: pointer;">
          <div class="lb-rank">${rankIcon}${v2RankHtml(user)}</div>
          <span class="lb-avatar v2-only" aria-hidden="true">${avatarInitials(studentName(user))}${presenceDotHtml(user.username)}</span>
          <div class="lb-info">
            <div class="lb-name-row">
              <div class="lb-name">${presenceDotHtml(user.username)}${escapeHtml(studentName(user))}${isCurrentUser(user.username) ? ' <span class="badge" style="font-size: 0.7rem;">You</span>' : ''}</div>
              <span class="badge-preview" aria-hidden="true"></span>
            </div>
            <div class="lb-meta muted">${presenceTextHtml(user.username)}<span class="lb-handle">@${escapeHtml(user.username)}</span> · ${metaText}</div>
          </div>
          <span class="lb-grade v2-only">${grade ? `<span class="v2-grade" data-grade="${grade[0]}">${grade}</span>` : '—'}</span>
          <div class="lb-score">
            <div class="lb-average">${user.average.toFixed(1)}%</div>
            ${leaderboardMovementHtml(user.movement)}
          </div>
          <i class="ph ph-caret-right lb-chevron v2-only" aria-hidden="true"></i>
        </div>
      </div>
    `;
  }).join('') + aloneHtml;

  // Store user data for popup
  elements.leaderboardList._userData = users;
  renderLeaderboardBadges();
  paintPresence();
}

// The board and friends list load independently. Resolve pins only from the current
// profile and accepted friends, never from a cached mark, request or presence row.
function renderLeaderboardBadges() {
  const byHandle = new Map();
  if (cloudState.user && profileUsername()) {
    for (const friend of friends.friends) byHandle.set(usernameKey(friend.username), friend.badges);
    byHandle.set(usernameKey(profileUsername()), socialProfile.badges);
  }
  for (const row of elements.leaderboardList.querySelectorAll('.leaderboard-entry')) {
    row.querySelector('.badge-preview').innerHTML = badgePreviewHtml(byHandle.get(usernameKey(row.dataset.username)));
  }
  const showcase = document.getElementById('lb-popup-badges');
  if (!showcase) return;
  renderProfilePins(showcase, byHandle.get(usernameKey(showcase.dataset.username)));
  showcase.hidden = !showcase.childElementCount;
}

// Closing puts the keyboard back on the row the popup was opened from, so a student who tabbed
// into the board stays where they were instead of at the top of the page.
function closeLeaderboardPopup() {
  const popup = document.getElementById('lb-popup-overlay');
  if (!popup) return;
  closeModal(popup);
  const username = leaderboardReturnFocus?.dataset.username || '';
  const row = leaderboardReturnFocus?.isConnected
    ? leaderboardReturnFocus
    : Array.from(elements.leaderboardList?.querySelectorAll('[data-action="open-lb-popup"]') || [])
      .find((entry) => entry.dataset.username === username);
  leaderboardReturnFocus = null;
  // A re-render under the popup may have taken the board away; then there is nowhere to go back to.
  if (row?.isConnected) row.focus();
}

function openLeaderboardPopup(userData) {
  const subjectCount = Object.keys(userData.subjectGroups).length;
  const assessmentCount = userData.assessments.filter((a) => !isLeaderboardSummaryDoc(a)).length;
  const countText = assessmentCount
    ? ` · ${assessmentCount} assessment${assessmentCount !== 1 ? 's' : ''}`
    : ' · averages only';

  // Create or reuse popup overlay
  let popup = document.getElementById('lb-popup-overlay');
  if (!popup) {
    popup = document.createElement('div');
    popup.id = 'lb-popup-overlay';
    popup.className = 'modal';
    popup.innerHTML = `
      <div class="modal-backdrop" data-action="close-lb-popup"></div>
      <div class="modal-panel modal-panel--small" role="dialog" aria-modal="true">
        <div class="modal-header" id="lb-popup-header"></div>
        <div class="modal-body" id="lb-popup-body"></div>
      </div>
    `;
    document.body.appendChild(popup);
    popup.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="close-lb-popup"]')) {
        closeLeaderboardPopup();
      }
    });
    popup.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      // The app's own Escape handler closes whatever else is open; this dialog leaves itself.
      event.stopPropagation();
      closeLeaderboardPopup();
    });
  }

  const header = popup.querySelector('#lb-popup-header');
  const body = popup.querySelector('#lb-popup-body');

  const viewerName = profileUsername() || leaderboardViewer;
  const isYou = Boolean(viewerName) && usernameKey(userData.username) === usernameKey(viewerName);
  const name = studentName(userData);
  const grade = getLetterGrade(userData.average);
  const rank = userData.rank;
  const rankIcon = rank === 1 ? 'ph-trophy' : rank <= 3 ? 'ph-medal' : '';
  const gradeHtml = (letter) => (letter ? `<span class="v2-grade" data-grade="${letter[0]}">${letter}</span>` : '');
  const subjectsHtml = Object.entries(userData.subjectGroups).map(([subName, assessments]) => {
    const subAvg = leaderboardAverage(assessments);
    // Averages-only entries have no rows; hidden raw marks show just the %.
    const items = assessments.filter((a) => !isLeaderboardSummaryDoc(a));
    const rows = items.map((a) => {
      const isSummary = a.assessmentName === LEADERBOARD_SUMMARY_NAME;
      const rawHidden = isSummary || (a.total === 100 && a.score === Math.round(a.percent) && Number.isInteger(a.percent));
      return `
        <div class="lb-pop-row">
          <span class="lb-pop-row-name">${escapeHtml(a.assessmentName || 'Assessment')}</span>
          <span class="lb-pop-row-raw">${rawHidden ? '' : `${a.score} / ${a.total}`}</span>
          <span class="lb-pop-row-pct">${rawHidden && !isSummary ? a.percent : a.percent.toFixed(1)}%</span>
        </div>
      `;
    }).join('');
    const countLabel = items.length
      ? `${items.length} assessment${items.length !== 1 ? 's' : ''}`
      : 'Average only';
    return `
      <section class="lb-pop-subject">
        <div class="lb-pop-subject-head">
          <div class="lb-pop-subject-title">
            <span class="lb-pop-subject-name">${escapeHtml(subName)}</span>
            <span class="lb-pop-subject-count">${countLabel}</span>
          </div>
          <div class="lb-pop-subject-avg">${gradeHtml(getLetterGrade(subAvg))}<span>${subAvg.toFixed(1)}%</span></div>
        </div>
        <div class="lb-pop-bar" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, subAvg)).toFixed(1)}%"></span></div>
        ${rows
          ? `<div class="lb-pop-rows">${rows}</div>`
          : '<div class="lb-pop-summary-note"><i class="ph ph-lock" aria-hidden="true"></i>Shared as a rounded average only</div>'}
      </section>
    `;
  }).join('');

  header.innerHTML = `
    <div class="lb-pop-id">
      <span class="lb-avatar lb-avatar--lg${isYou ? ' is-you' : ''}" aria-hidden="true">${name ? escapeHtml(usernameInitials(name)) : '?'}${presenceDotHtml(userData.username)}</span>
      <div>
        <div class="profile-name-line">
          <h2 class="section-title">${escapeHtml(name)}${isYou ? ' <span class="badge lb-you-badge">You</span>' : ''}</h2>
          <span id="lb-popup-badges" class="badge-preview" data-username="${escapeAttr(userData.username)}" hidden></span>
        </div>
        <div class="modal-meta">${presenceTextHtml(userData.username)}<span class="lb-handle">@${escapeHtml(userData.username)}</span> · ${subjectCount} subject${subjectCount !== 1 ? 's' : ''}${countText}</div>
      </div>
    </div>
    <button class="icon-button" type="button" data-action="close-lb-popup" aria-label="Close">
      <i class="ph ph-x" aria-hidden="true"></i>
    </button>
  `;

  body.innerHTML = `
    <div class="lb-pop-stats">
      <div class="lb-stat">
        <div class="lb-stat-label">Rank</div>
        <div class="lb-stat-value">${rankIcon ? `<span class="lb-medal" data-place="${rank}"><i class="ph ${rankIcon}" aria-hidden="true"></i></span>` : ''}#${rank}</div>
      </div>
      <div class="lb-stat">
        <div class="lb-stat-label">Average</div>
        <div class="lb-stat-value">${userData.average.toFixed(1)}%</div>
      </div>
      <div class="lb-stat">
        <div class="lb-stat-label">Grade</div>
        <div class="lb-stat-value">${gradeHtml(grade) || '—'}</div>
      </div>
    </div>
    <div class="lb-pop-subjects">${subjectsHtml}</div>
  `;

  renderLeaderboardBadges();
  paintPresence();
  openModal(popup);
  // Focus moves into the dialog so Tab and Escape act on it, and closing hands it back.
  popup.querySelector('.icon-button[data-action="close-lb-popup"]')?.focus();
}

function normalizeSubjectNameForLeaderboard(name) {
  const trimmed = String(name || '').trim();
  const key = normalizeSubjectNameKey(trimmed);

  // 1. Exact full-name match
  if (SUBJECT_ALIASES[key]) return SUBJECT_ALIASES[key];

  // 2. Word-token match: find the highest-priority alias word in the subject name
  const words = key.split(/[\s_\-\/]+/).filter(Boolean);
  for (const word of words) {
    if (SUBJECT_ALIASES[word]) return SUBJECT_ALIASES[word];
  }

  // 3. Substring match: see if any alias key appears inside the full name
  for (const aliasKey of Object.keys(SUBJECT_ALIASES)) {
    if (key.includes(aliasKey)) return SUBJECT_ALIASES[aliasKey];
  }

  // 4. No match — return original name unchanged
  return trimmed;
}

function renderShareAllButton() {
  const button = elements.shareAllAssessments;
  if (!button) return;
  const assessments = getAllAssessments().filter((a) => canShareSubjectMarks(a.subjectId));
  button.hidden = assessments.length === 0;
  const unshared = assessments.filter((a) => !a.leaderboardDocId).length;
  button.disabled = unshared === 0;
  button.innerHTML = unshared === 0
    ? '<i class="ph ph-cloud-check"></i>All shared'
    : `<i class="ph ph-share-network"></i>Share all (${unshared})`;
}

function bindLeaderboardEvents() {
  if (elements.leaderboardPrivacyOpen) {
    elements.leaderboardPrivacyOpen.addEventListener('click', () => {
      setLeaderboardPrivacyMessage('');
      renderLeaderboardPrivacyModal();
      openModal(elements.leaderboardPrivacyModal);
    });
  }

  if (elements.leaderboardPrivacyModal) {
    elements.leaderboardPrivacyModal.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action === 'close-leaderboard-privacy') {
        closeModal(elements.leaderboardPrivacyModal);
      } else if (action === 'leaderboard-unshare-all') {
        unshareEverythingFromLeaderboard();
      }
    });

    elements.leaderboardPrivacyModal.addEventListener('change', (event) => {
      const input = event.target;
      if (input === elements.leaderboardPrivacyHideRaw) {
        updateLeaderboardPrivacy({ hideRawMarks: input.checked });
      } else if (input === elements.leaderboardPrivacyAverages) {
        updateLeaderboardPrivacy({ averagesOnly: input.checked });
      } else if (input.dataset.privacySubjectId) {
        const checked = Array.from(
          elements.leaderboardPrivacySubjects.querySelectorAll('[data-privacy-subject-id]:checked'),
          (box) => box.dataset.privacySubjectId
        );
        const allChecked = checked.length === state.data.subjects.length;
        updateLeaderboardPrivacy({ subjectIds: allChecked ? null : checked });
      }
    });
  }

  if (elements.leaderboardAutoShare) {
    elements.leaderboardAutoShare.addEventListener('change', (event) => {
      state.data.leaderboardAutoShare = event.target.checked;
      saveData(state.data);
    });
  }

  if (elements.leaderboardResync) {
    elements.leaderboardResync.addEventListener('click', async () => {
      const button = elements.leaderboardResync;
      button.disabled = true;
      const result = await syncMyLeaderboardEntries({ removeOrphans: true });
      button.disabled = false;
      if (!result) return;
      const changes = result.created + result.updated + result.removed;
      await showConfirm({
        title: result.failed ? 'Resync partly failed' : 'Resynced',
        message: result.failed
          ? `${result.failed} update${result.failed !== 1 ? 's' : ''} failed — try again in a moment.`
          : changes
          ? `Updated ${result.updated}, added ${result.created}, removed ${result.removed} stale entr${result.removed !== 1 ? 'ies' : 'y'}.`
          : 'Your leaderboard entries were already up to date.',
        confirmLabel: 'OK',
        cancelLabel: '',
      });
    });
  }

  if (elements.shareAllAssessments) {
    elements.shareAllAssessments.addEventListener('click', shareAllAssessmentsToLeaderboard);
  }

  if (elements.leaderboardSubjectSelect) {
    elements.leaderboardSubjectSelect.addEventListener('change', () => {
      // A different subject means different assessments, so the second filter starts over.
      if (elements.leaderboardAssessmentSelect) elements.leaderboardAssessmentSelect.value = 'all';
      renderLeaderboardView(leaderboardDocs);
    });
  }

  if (elements.leaderboardAssessmentSelect) {
    elements.leaderboardAssessmentSelect.addEventListener('change', () => {
      renderLeaderboardView(leaderboardDocs);
    });
  }

  if (elements.leaderboardList) {
    // One way in for the mouse and the keyboard, so both remember which row to come back to.
    const openRow = (entry) => {
      const username = entry?.dataset.username;
      const users = elements.leaderboardList._userData;
      if (!username || !users) return;
      const userData = users.find((u) => usernameKey(u.username) === usernameKey(username));
      if (!userData) return;
      leaderboardReturnFocus = entry;
      openLeaderboardPopup(userData);
    };

    elements.leaderboardList.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="open-profile"]')) {
        openProfileEditor({ required: true });
        return;
      }
      if (event.target.closest('[data-action="leaderboard-sign-in"]')) {
        handleAuthAction();
        return;
      }
      if (event.target.closest('[data-action="leaderboard-retry"]')) {
        fetchLeaderboard();
        return;
      }
      if (event.target.closest('[data-action="leaderboard-add-friend"]')) {
        document.getElementById('settings-friends-open')?.click();
        return;
      }
      openRow(event.target.closest('[data-action="open-lb-popup"]'));
    });

    elements.leaderboardList.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      const entry = event.target.closest('[data-action="open-lb-popup"]');
      if (!entry || entry !== event.target) return;
      // A row acts like a button, so the keys a button answers to must not scroll the page.
      event.preventDefault();
      openRow(entry);
    });
  }
}
