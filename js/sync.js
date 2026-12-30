// Sign-in, profile menu and cloud sync (server calls go through js/backend.js).

const cloudState = {
  // False until the sign-in library has answered whether this build can sign in at all: before
  // that, "not enabled" means "not yet known", never "signed out".
  decided: false,
  enabled: false,
  ready: false,
  user: null,
  syncing: false,
  pending: false,
  lastSyncedAt: null,
  error: null,
  cloudReady: false,
};

let syncTimer = null;

let syncTimerKind = null;

let syncFailures = 0;

let syncStatusInterval = null;

let checkingSession = false;
let sessionChanged = null;
let initializingCloud = false;
let sessionRetry = null;
let signInToastTimer = null;
let signingOut = false;
let openingGoogle = false;
const sessionRetryDelays = [1000, 2500, 5000, 8000];

function loadLastSync() {
  const raw = safeGetItem(LAST_SYNC_KEY);
  const value = raw ? Number(raw) : 0;
  return Number.isFinite(value) ? value : 0;
}

function setSignInStatus(text, type = 'loading') {
  const toast = document.getElementById('sign-in-toast');
  if (!toast) return;
  clearTimeout(signInToastTimer);
  signInToastTimer = null;

  const message = toast.querySelector('.sign-in-toast-message');
  if (message.textContent !== text) message.textContent = text;
  toast.querySelector('.sign-in-toast-retry').hidden = !text || type !== 'error';
  toast.querySelector('.sign-in-toast-close').hidden = !text;
  if (!text) {
    delete toast.dataset.type;
    return;
  }

  if (toast.dataset.type !== type) {
    const icon = type === 'success' ? 'check-circle' : 'warning-circle';
    toast.querySelector('.sign-in-toast-icon').innerHTML = type === 'loading' ? '' : iconHtml(icon, '');
    toast.dataset.type = type;
  }
  if (type === 'success') signInToastTimer = window.setTimeout(() => setSignInStatus(''), 6000);
}

async function initCloud() {
  if (initializingCloud) return;
  initializingCloud = true;
  if (backend.auth.returning) setSignInStatus('Finishing Google sign-in…');
  try {
    if (cloudState.decided && sapphireApi && !window.Clerk && navigator.onLine) {
      for (const tag of [sapphireApi.previousElementSibling, sapphireApi]) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          for (const attr of tag.attributes) script.setAttribute(attr.name, attr.value);
          script.onload = resolve;
          script.onerror = () => reject(new Error('Sign-in is unavailable.'));
          document.head.append(script);
        });
      }
    }
    cloudState.enabled = await backend.init((active) => {
      if (signingOut || !cloudState.enabled) return;
      if (!active) {
        cloudState.cloudReady = false;
        cloudState.user = null;
        selectPlanner('');
        stopLeaderboardLive();
        stopPresence();
        clearFriends();
      }
      if (checkingSession) sessionChanged = active;
      else checkCloudSession({ recheck: !active });
    }, (status) => {
      const element = document.getElementById('leaderboard-live-status');
      if (!element) return;
      element.hidden = !status;
      element.textContent = status;
    });
    if (!cloudState.enabled && backend.auth.returning) {
      setSignInStatus('Could not connect to sign-in. Try again.', 'error');
    }
  } catch (error) {
    cloudState.error = error;
    if (backend.auth.returning) setSignInStatus('Could not connect to sign-in. Try again.', 'error');
    console.error('Could not load sign-in:', error);
  } finally {
    initializingCloud = false;
  }
  cloudState.decided = true;
  cloudState.lastSyncedAt = loadLastSync();
  updateAuthUI();
  if (cloudState.enabled) await checkCloudSession();
}

async function checkCloudSession({ recheck = false, attempt = 0 } = {}) {
  if (!backend.available || checkingSession || signingOut) return;
  clearTimeout(sessionRetry);
  sessionRetry = null;
  checkingSession = true;
  cloudState.cloudReady = false;
  const returning = backend.auth.returning;
  if (returning) setSignInStatus('Finishing Google sign-in…');
  try {
    await backend.auth.completeSignIn?.();
    const user = await backend.auth.currentUser({ recheck: recheck || returning });
    if (signingOut) return;
    if (cloudState.user?.id !== user.id) clearProfile();
    let importLocal = false;
    if (!plannerOwner && safeGetItem(STORAGE_KEY) && !safeGetItem(`${STORAGE_KEY}:${user.id}`)) {
      importLocal = !loadLastSync() || await showConfirm({
        title: 'Is this gradebook yours?',
        message: 'This browser has a previously synced gradebook without an account label. Only combine it with your account if it belongs to you.',
        confirmLabel: 'Combine gradebooks', cancelLabel: 'Keep separate',
      });
      if (signingOut || sessionChanged === false) return;
    }
    selectPlanner(user.id, importLocal);
    cloudState.user = user;
    cloudState.ready = true;
    cloudState.error = null;
    if (returning) setSignInStatus('Signed in. Loading your gradebook…');
    updateAuthUI();
    study.connect();
    const shouldSave = await pullOrSeedCloudData(user.id);
    if (cloudState.user !== user || signingOut || sessionChanged === false) return;
    // A failed initial read must not replace a restored gradebook or unshare its marks.
    cloudState.cloudReady = true;
    // The username prompt is the one-time step for accounts that signed up before usernames.
    await refreshProfile({ prompt: true });
    if (returning) {
      backend.auth.clearSignInReturn();
      setSignInStatus(`Signed in as ${user.name || user.email || 'you'}.`, 'success');
    } else {
      setSignInStatus('');
    }
    if (shouldSave) queueCloudSync(true);
    queueLeaderboardSync();
    autoUpdateImportedSchedules();
    if (cloudState.user === user) maybeIntroduceClasses();
  } catch (error) {
    if (signingOut) return;
    const signedOut = error.code === 401 && !backend.auth.hasSession;
    const retryable = (returning && signedOut) || typeof error.code !== 'number' || error.code >= 500;
    cloudState.error = signedOut ? null : error;
    if (signedOut) {
      cloudState.user = null;
      selectPlanner('');
    }
    if (retryable && attempt < sessionRetryDelays.length && navigator.onLine) {
      sessionRetry = window.setTimeout(() => {
        sessionRetry = null;
        if (!document.hidden && navigator.onLine) checkCloudSession({ recheck: true, attempt: attempt + 1 });
      }, sessionRetryDelays[attempt]);
    }
    if (returning && !sessionRetry) {
      setSignInStatus(signedOut
        ? 'Google sign-in did not finish. Try again.'
        : cloudState.user
          ? 'Signed in, but your gradebook could not load. Try again.'
          : 'Could not verify your sign-in. Try again.', 'error');
    }
    cloudState.ready = true;
    updateAuthUI();
    if (!cloudState.user && plannerOwner && !navigator.onLine) study.connect();
  } finally {
    checkingSession = false;
    const changed = sessionChanged;
    sessionChanged = null;
    if (!signingOut && (changed === false || (changed && !cloudState.user && !cloudState.error))) {
      checkCloudSession({ recheck: !changed });
    }
  }
}

function resumeCloudSession() {
  if (!navigator.onLine || signingOut) return;
  if (!cloudState.enabled) initCloud();
  else if (!cloudState.cloudReady) checkCloudSession({ recheck: true });
}

function handleAuthAction() {
  if (!cloudState.enabled || !backend.available || signingOut || openingGoogle) return;
  if (cloudState.user) {
    signingOut = true;
    clearTimeout(sessionRetry);
    sessionRetry = null;
    backend.auth
      .signOut()
      .then(() => {
        cloudState.user = null;
        selectPlanner('');
        cloudState.error = null;
        cloudState.cloudReady = false;
        backend.auth.clearSignInReturn?.();
        setSignInStatus('');
        stopLeaderboardLive();
        stopPresence();
        // A shared laptop never keeps the board of the account that just left.
        clearLeaderboardCache();
        updateAuthUI();
      })
      .catch((error) => {
        cloudState.error = error;
        updateAuthUI();
      })
      .finally(() => { signingOut = false; });
    return;
  }
  if (checkingSession || (backend.auth.returning && sessionRetry)) return;
  if (backend.auth.hasSession) {
    checkCloudSession({ recheck: true });
    return;
  }
  const redirect = window.location.href;
  openingGoogle = true;
  setSignInStatus('Opening Google…');
  backend.auth.signIn(redirect).catch((error) => {
    console.error('Could not start sign-in:', error);
    setSignInStatus('Could not open Google sign-in. Try again.', 'error');
    updateSyncStatus('Could not sign in • Stored on this device');
  }).finally(() => { openingGoogle = false; });
}

function updateAuthUI() {
  if (!elements.authButton || !elements.syncStatus) return;
  if (!cloudState.enabled) {
    stopSyncStatusTicker();
    elements.authButton.disabled = true;
    elements.authButton.setAttribute('aria-label', 'Sign in');
    setProfileAvatar(null);
    updateProfileCard(null);
    clearProfile();
    if (cloudState.decided && !backend.auth.hasSession) study.connect();
    updateAuthMenu();
    if (elements.onboardingAuth) {
      elements.onboardingAuth.disabled = true;
      elements.onboardingAuth.innerHTML = `${iconHtml('sign-in')}Sign in with Google`;
    }
    updateSyncStatus();
    return;
  }

  elements.authButton.disabled = false;
  if (!cloudState.user) {
    stopSyncStatusTicker();
    elements.authButton.setAttribute('aria-label', 'Sign in');
    setProfileAvatar(null);
    updateProfileCard(null);
    clearProfile();
    if (cloudState.ready && !backend.auth.hasSession) study.connect();
    updateAuthMenu();
    if (cloudState.ready) syncSocialSurfaces();
    if (elements.onboardingAuth) {
      elements.onboardingAuth.disabled = false;
      elements.onboardingAuth.innerHTML = `${iconHtml('sign-in')}${backend.auth.hasSession ? 'Retry connection' : 'Sign in with Google'}`;
    }
    updateSyncStatus();
    return;
  }

  elements.authButton.setAttribute('aria-label', 'Account menu');
  startSyncStatusTicker();
  setProfileAvatar(cloudState.user);
  updateProfileCard(cloudState.user);
  updateAuthMenu();
  if (elements.onboardingAuth) {
    elements.onboardingAuth.disabled = true;
    elements.onboardingAuth.innerHTML = `${iconHtml('check-circle')}Signed in`;
  }
  updateSyncStatus();
  syncSocialSurfaces();
}

function setProfileAvatar(user) {
  if (!elements.profileAvatar || !elements.profileFallback) return;
  const fallbackText = getUserInitials(user);
  elements.profileFallback.textContent = fallbackText;
  elements.profileFallback.style.display = 'grid';
  elements.profileAvatar.style.display = 'none';

  if (!user?.avatarUrl) {
    elements.profileAvatar.removeAttribute('src');
    return;
  }

  elements.profileAvatar.onload = () => {
    elements.profileAvatar.style.display = 'block';
    elements.profileFallback.style.display = 'none';
  };
  elements.profileAvatar.onerror = () => {
    elements.profileAvatar.style.display = 'none';
    elements.profileFallback.style.display = 'grid';
  };
  elements.profileAvatar.src = user.avatarUrl;
}

function updateProfileCard(user) {
  if (!elements.profileCardAvatar || !elements.profileCardFallback || !elements.profileCardName) return;
  const fallbackText = getUserInitials(user);
  elements.profileCardFallback.textContent = fallbackText;
  elements.profileCardFallback.style.display = 'grid';
  elements.profileCardAvatar.style.display = 'none';

  elements.profileCardName.textContent = user ? (user.name || user.email || 'Signed in') : 'Not signed in';
  if (!user?.avatarUrl) {
    elements.profileCardAvatar.removeAttribute('src');
    return;
  }

  elements.profileCardAvatar.onload = () => {
    elements.profileCardAvatar.style.display = 'block';
    elements.profileCardFallback.style.display = 'none';
  };
  elements.profileCardAvatar.onerror = () => {
    elements.profileCardAvatar.style.display = 'none';
    elements.profileCardFallback.style.display = 'grid';
  };
  elements.profileCardAvatar.src = user.avatarUrl;
}

function getUserInitials(user) {
  if (!user) return '?';
  const base = String(user.name || user.email || '').trim();
  if (!base) return '?';
  return initials(base);
}

function toggleAuthMenu() {
  if (!elements.authMenu || !elements.authButton) return;
  const isOpen = elements.authMenu.classList.contains('is-open');
  if (isOpen) {
    closeAuthMenu();
    return;
  }
  elements.authMenu.classList.add('is-open');
  elements.authButton.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => {
    if (!elements.authMenu.classList.contains('is-open')) return;
    elements.authMenu.querySelector('.profile-menu-action:not([hidden])')?.focus({ preventScroll: true });
  });
}

function closeAuthMenu() {
  if (!elements.authMenu || !elements.authButton) return;
  const hadFocus = elements.authMenu.contains(document.activeElement);
  elements.authMenu.classList.remove('is-open');
  elements.authButton.setAttribute('aria-expanded', 'false');
  if (hadFocus) elements.authButton.focus({ preventScroll: true });
}

function updateAuthMenu() {
  if (!elements.authMenuAction) return;
  elements.authMenuAction.textContent = cloudState.user ? 'Sign out' : 'Sign in';
}

function startSyncStatusTicker() {
  if (syncStatusInterval) return;
  syncStatusInterval = window.setInterval(() => {
    updateSyncStatus();
  }, 30000);
}

function stopSyncStatusTicker() {
  if (!syncStatusInterval) return;
  clearInterval(syncStatusInterval);
  syncStatusInterval = null;
}

function updateSyncStatus(customMessage) {
  if (!elements.syncStatus) return;
  if (customMessage) {
    elements.syncStatus.textContent = customMessage;
    return;
  }
  if (!cloudState.enabled || !cloudState.user) {
    elements.syncStatus.textContent = cloudState.error
      ? 'Cloud unavailable • Stored on this device'
      : 'Private • Stored on this device';
    return;
  }

  if (cloudState.error) {
    elements.syncStatus.textContent = syncFailures ? 'Changes waiting to sync' : 'Sync issue';
    return;
  }
  elements.syncStatus.textContent = formatSyncTimestamp(cloudState.lastSyncedAt);
}

function formatSyncTimestamp(timestamp) {
  if (!timestamp) return 'Sync on';
  const diff = Date.now() - timestamp;
  if (diff < 15000) return 'Synced just now';
  if (diff < 60000) return 'Synced <1m ago';
  if (diff < 3600000) return `Synced ${Math.round(diff / 60000)}m ago`;
  return `Synced ${Math.round(diff / 3600000)}h ago`;
}

function buildCloudPayload() {
  const subjects = (Array.isArray(state.data.subjects) ? state.data.subjects : []).map((subject) => {
    const name = subject?.name || 'Untitled Subject';
    return {
      ...subject,
      icon: resolveSubjectIcon(subject?.icon || subject?.subjectIcon, name),
    };
  });
  const payload = {
    subjects,
    schoolYear: state.data.schoolYear,
    otherYears: state.data.otherYears,
    reviewedYear: state.data.reviewedYear,
    timetable: normalizeTimetableData(state.data.timetable),
    lastUpdatedAt: Number.isFinite(state.data.lastUpdatedAt)
      ? state.data.lastUpdatedAt
      : Date.now(),
    userName: loadUserName() || state.data.userName || '',
    graphSmoothness: Number.isFinite(state.graphSmoothness) ? state.graphSmoothness : null,
    leaderboardAutoShare: Boolean(state.data.leaderboardAutoShare),
    leaderboardPrivacy: normalizeLeaderboardPrivacy(state.data.leaderboardPrivacy),
  };
  return payload;
}

function queueCloudSync(immediate = false) {
  if (!cloudState.cloudReady || !cloudState.user || !backend.available) return;
  clearSyncTimer();
  if (immediate) {
    performCloudSync();
    return;
  }
  const owner = cloudState.user;
  const schedule = () => {
    syncTimer = null;
    if (cloudState.user === owner) performCloudSync();
  };
  if ('requestIdleCallback' in window) {
    syncTimer = window.requestIdleCallback(schedule, { timeout: 1500 });
    syncTimerKind = 'idle';
  } else {
    syncTimer = window.setTimeout(schedule, 1200);
    syncTimerKind = 'timeout';
  }
}

function clearSyncTimer() {
  if (!syncTimer) return;
  if (syncTimerKind === 'idle' && 'cancelIdleCallback' in window) {
    window.cancelIdleCallback(syncTimer);
  } else {
    clearTimeout(syncTimer);
  }
  syncTimer = null;
  syncTimerKind = null;
}

async function performCloudSync() {
  if (!cloudState.cloudReady || !cloudState.user || !backend.available) return;
  if (cloudState.syncing) {
    cloudState.pending = true;
    return;
  }

  cloudState.syncing = true;
  cloudState.error = null;
  const userId = cloudState.user.id;
  const payload = buildCloudPayload();
  const document = {
    userName: payload.userName || '',
    payload: JSON.stringify(payload),
  };

  try {
    await backend.data.save(userId, document);
  } catch (error) {
    if (cloudState.user?.id === userId) cloudState.error = error;
  } finally {
    cloudState.syncing = false;
    if (cloudState.user?.id !== userId) {
      syncFailures = 0;
      if (cloudState.pending) {
        cloudState.pending = false;
        queueCloudSync(true);
      }
      return;
    }
    if (!cloudState.error) {
      syncFailures = 0;
      cloudState.lastSyncedAt = Date.now();
      safeSetItem(LAST_SYNC_KEY, String(cloudState.lastSyncedAt));
    }
    if (cloudState.error) {
      console.error(`Cloud sync failed (payload ${document.payload.length} chars):`, cloudState.error);
    }
    updateSyncStatus();
    if (elements.syncStatus) {
      elements.syncStatus.title = cloudState.error?.message || '';
    }

    if (cloudState.pending) {
      cloudState.pending = false;
      queueCloudSync(true);
    } else if (cloudState.error && !syncTimer && (!cloudState.error.code ||
      cloudState.error.code === 429 || cloudState.error.code >= 500)) {
      syncTimerKind = 'timeout';
      syncTimer = setTimeout(() => {
        syncTimer = null;
        if (navigator.onLine && cloudState.user?.id === userId) performCloudSync();
      }, Math.min(60000, 2000 * 2 ** syncFailures++));
      updateSyncStatus();
    }
  }
}

// Returns whether the merged local copy should be uploaded. Only a 404 means a missing gradebook.
async function pullOrSeedCloudData(userId) {
  let doc;
  try {
    doc = await backend.data.get(userId);
  } catch (error) {
    if (error?.code === 404) return true;
    throw error;
  }
  if (cloudState.user?.id !== userId || signingOut || sessionChanged === false) return false;
  const remotePayload = readRemotePayload(doc);
  if (!remotePayload || typeof remotePayload !== 'object' || Array.isArray(remotePayload)) {
    throw new Error('Could not read the saved gradebook.');
  }
  const remoteData = normalizeData(remotePayload);
  const localSnapshot = normalizeData(loadData());
  const hasData = (data) => data.subjects.length || Object.keys(data.otherYears).length || data.timetable?.lessons?.length || data.userName;
  if (hasData(localSnapshot) && hasData(remoteData)) {
    applyMergedData(mergeLocalAndRemote(localSnapshot, remoteData));
    return true;
  }
  if (hasData(remoteData)) {
    applyRemoteData(remoteData);
    return payloadHasMissingSubjectIcons(remotePayload);
  }
  if (!hasData(localSnapshot)) return false;
  applyMergedData(localSnapshot);
  return true;
}

function readRemotePayload(doc) {
  if (!doc || !doc.payload) return null;
  if (typeof doc.payload === 'string') {
    try {
      return JSON.parse(doc.payload);
    } catch (error) {
      return null;
    }
  }
  return doc.payload;
}

function payloadHasMissingSubjectIcons(payload) {
  if (!payload || !Array.isArray(payload.subjects)) return false;
  return payload.subjects.some((subject) => {
    if (!subject || typeof subject !== 'object') return true;
    return !normalizeSubjectIcon(subject.icon || subject.subjectIcon);
  });
}

function applyRemoteData(remoteData) {
  state.data = normalizeData(remoteData);
  if (state.data.userName) {
    setUserName(state.data.userName, { skipSync: true });
  }
  applyCloudPreferences(state.data);
  saveData(state.data, { skipSync: true, skipTimestamp: true });
  render();
  updateGreeting();
  updateSyncStatus();
  maybeCompleteOnboardingFromCloud();
}

function mergeLocalAndRemote(localData, remoteData) {
  const localUpdated = Number.isFinite(localData.lastUpdatedAt) ? localData.lastUpdatedAt : 0;
  const remoteUpdated = Number.isFinite(remoteData.lastUpdatedAt) ? remoteData.lastUpdatedAt : 0;
  const merged = mergeGradebooks(localData, remoteData, remoteUpdated >= localUpdated);
  merged.lastUpdatedAt = Math.max(localUpdated, remoteUpdated);
  merged.userName = localData.userName || remoteData.userName || '';
  if (remoteUpdated >= localUpdated) {
    merged.graphSmoothness =
      Number.isFinite(remoteData.graphSmoothness) ? remoteData.graphSmoothness : localData.graphSmoothness ?? null;
    merged.leaderboardAutoShare = remoteData.leaderboardAutoShare;
    merged.leaderboardPrivacy = remoteData.leaderboardPrivacy ?? localData.leaderboardPrivacy;
  } else {
    merged.graphSmoothness =
      Number.isFinite(localData.graphSmoothness) ? localData.graphSmoothness : remoteData.graphSmoothness ?? null;
    merged.leaderboardAutoShare = localData.leaderboardAutoShare;
    merged.leaderboardPrivacy = localData.leaderboardPrivacy;
  }
  return normalizeData(merged);
}

function applyMergedData(mergedData) {
  state.data = normalizeData(mergedData);
  if (state.data.userName) {
    setUserName(state.data.userName, { skipSync: true });
  }
  applyCloudPreferences(state.data);
  saveData(state.data, { skipSync: true, skipTimestamp: true });
  render();
  updateGreeting();
  updateSyncStatus();
  maybeCompleteOnboardingFromCloud();
}

function applyCloudPreferences(payload) {
  if (!payload) return;
  if (Number.isFinite(payload.graphSmoothness)) {
    setGraphSmoothness(payload.graphSmoothness, { skipSync: true });
  }
  renderLeaderboardControls();
}

async function clearCloudData() {
  if (!backend.available || !cloudState.user) return;
  try {
    await backend.data.remove(cloudState.user.id);
  } catch (error) {
    // Ignore delete errors; local reset should still proceed.
  } finally {
    cloudState.lastSyncedAt = null;
    safeSetItem(LAST_SYNC_KEY, '');
    updateSyncStatus();
  }
}

async function signOutAfterReset() {
  if (!backend.available || !cloudState.user) return;
  signingOut = true;
  clearTimeout(sessionRetry);
  sessionRetry = null;
  try {
    await backend.auth.signOut();
  } catch (error) {
    // Ignore sign-out errors after reset.
  } finally {
    cloudState.user = null;
    cloudState.error = null;
    cloudState.cloudReady = false;
    signingOut = false;
    updateAuthUI();
  }
}

function bindSyncEvents() {
  window.addEventListener('storage', event => {
    if (event.key === plannerOwnerKey && plannerOwner && event.newValue !== plannerOwner) {
      window.location.reload();
    }
  });
  function retrySignIn() {
    if (!cloudState.enabled) {
      if (window.Clerk) initCloud();
      else window.location.reload();
    } else if (cloudState.user || backend.auth.hasSession) {
      checkCloudSession({ recheck: true });
    } else {
      handleAuthAction();
    }
  }
  document.getElementById('cloud-sign-in-retry')?.addEventListener('click', retrySignIn);
  document.getElementById('sign-in-toast-close')?.addEventListener('click', () => setSignInStatus(''));

  window.addEventListener('online', () => {
    if (!cloudState.cloudReady) resumeCloudSession();
    else queueCloudSync(true);
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) resumeCloudSession();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      updateSyncStatus();
      resumeCloudSession();
    }
    syncTimetableTodayProgressTicker();
  });

  if (elements.authButton) {
    elements.authButton.addEventListener('click', () => {
      toggleAuthMenu();
    });
  }

  if (elements.authMenuAction) {
    elements.authMenuAction.addEventListener('click', () => {
      closeAuthMenu();
      handleAuthAction();
    });
  }

  document.addEventListener('click', (event) => {
    if (!elements.authMenu || !elements.authButton) return;
    const withinMenu = event.target.closest('.profile-menu');
    if (!withinMenu) {
      closeAuthMenu();
    }
  });
}
