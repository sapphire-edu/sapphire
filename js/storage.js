// localStorage access and loading, saving and normalizing app data.

const plannerOwnerKey = 'sapphire-planner-owner';
let plannerOwner = '';
try {
  const previous = sessionStorage.getItem(plannerOwnerKey);
  if (previous && previous === localStorage.getItem(plannerOwnerKey)) plannerOwner = previous;
} catch {}

function plannerKey(key) {
  return plannerOwner && [STORAGE_KEY, USER_NAME_KEY, LAST_SYNC_KEY].includes(key)
    ? `${key}:${plannerOwner}` : key;
}

function selectPlanner(owner, importLocal = false) {
  const changed = plannerOwner !== owner;
  if (changed && !plannerOwner && owner && importLocal && !safeGetItem(`${STORAGE_KEY}:${owner}`)) {
    for (const key of [STORAGE_KEY, USER_NAME_KEY, LAST_SYNC_KEY]) {
      const value = safeGetItem(key);
      if (!value) continue;
      safeSetItem(`${key}:${owner}`, value);
      if (safeGetItem(`${key}:${owner}`) !== value) throw new Error('Not enough space for this gradebook.');
      safeRemoveItem(key);
    }
  }
  plannerOwner = owner;
  if (owner) safeSetItem(plannerOwnerKey, owner);
  else safeRemoveItem(plannerOwnerKey);
  if (!changed) return;
  clearSyncTimer();
  clearLeaderboardCache();
  state.data = loadData();
  cloudState.lastSyncedAt = loadLastSync();
  updateGreeting();
  render();
  maybeCompleteOnboardingFromCloud();
}

function safeGetItem(key) {
  key = plannerKey(key);
  try {
    return localStorage.getItem(key);
  } catch (error) {
    // no-op
  }
  try {
    return sessionStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function safeSetItem(key, value) {
  key = plannerKey(key);
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    // no-op
  }
  try {
    sessionStorage.setItem(key, value);
  } catch (error) {
    // no-op
  }
}

function safeRemoveItem(key) {
  key = plannerKey(key);
  try {
    localStorage.removeItem(key);
  } catch (error) {
    // no-op
  }
  try {
    sessionStorage.removeItem(key);
  } catch (error) {
    // no-op
  }
}

function loadData() {
  try {
    const raw = safeGetItem(STORAGE_KEY);
    if (!raw) return createEmptyData();
    const parsed = JSON.parse(raw);
    const normalized = normalizeData(parsed);
    if (normalized.userName && !loadUserName()) {
      safeSetItem(USER_NAME_KEY, normalized.userName.trim());
    }
    return normalized;
  } catch (error) {
    return createEmptyData();
  }
}

function loadUserName() {
  const value = safeGetItem(USER_NAME_KEY);
  return value ? String(value).trim() : '';
}

function setUserName(value, options = {}) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return;
  safeSetItem(USER_NAME_KEY, trimmed);
  if (state.data) {
    state.data.userName = trimmed;
  }
  // The profile is the record for this name, so a change here follows it there.
  if (!options.skipSync && !applyingProfileName && typeof pushRealNameToProfile === 'function') {
    pushRealNameToProfile(trimmed);
  }
  if (!options.skipSync) {
    queueCloudSync();
  }
}

function clearAllStoredData() {
  [
    STORAGE_KEY,
    THEME_KEY,
    THEME_VARIANT_KEY,
    TAB_KEY,
    GRAPH_SMOOTHNESS_KEY,
    USER_NAME_KEY,
    LAST_SYNC_KEY,
    LEADERBOARD_RANKS_KEY,
    LEADERBOARD_CACHE_KEY,
    UI_VERSION_KEY,
    'sapphire-nsw-division',
  ].forEach((key) => safeRemoveItem(key));
}

function createEmptyTimetableData() {
  return {
    lessons: [],
    subjectMap: {},
    classProfiles: {},
    sourceName: '',
    importedAt: 0,
    anchorMonday: '',
  };
}

function createEmptyData() {
  return {
    schoolYear: schoolClock().getFullYear(),
    otherYears: {},
    subjects: [],
    timetable: createEmptyTimetableData(),
  };
}

function normalizeClassAverage(average, total) {
  if (!Number.isFinite(average?.value) || average.value < 0) return null;
  const limit = average.unit === 'marks' ? total : average.unit === 'percent' ? 100 : 0;
  if (!Number.isFinite(limit) || limit <= 0 || average.value > limit) return null;
  return { value: average.value, unit: average.unit };
}

function normalizeSubjects(sourceSubjects, todayValue) {
  return sourceSubjects.map((subject, index) => {
    const assessments = Array.isArray(subject.assessments) ? subject.assessments : [];
    const upcoming = Array.isArray(subject.upcoming) ? subject.upcoming : [];
    const name = subject.name || 'Untitled Subject';
    return {
      id: subject.id || cryptoRandomId(),
      name,
      color: normalizeColorValue(subject.color) || palette[index % palette.length],
      icon: resolveSubjectIcon(subject.icon || subject.subjectIcon, name),
      target: normalizeTarget(subject.target),
      assessments: assessments.map((assessment, assessmentIndex) => {
        const date = assessment.date || todayValue;
        const dateValue = new Date(date).getTime();
        const createdAt = Number.isFinite(assessment.createdAt)
          ? assessment.createdAt
          : Number.isFinite(dateValue)
          ? dateValue - assessmentIndex
          : Date.now() - assessmentIndex;
        return {
          id: assessment.id || cryptoRandomId(),
          ...(assessment.sharedSource ? { sharedSource: String(assessment.sharedSource) } : {}),
          name: assessment.name || 'Assessment',
          score: Number.isFinite(assessment.score) ? assessment.score : null,
          total: Number.isFinite(assessment.total) ? assessment.total : 0,
          classAverage: normalizeClassAverage(assessment.classAverage, assessment.total),
          weight: assessment.weight === undefined ? null : assessment.weight,
          date,
          // Optional school term (1–4) the student picked; null means Analytics works it out.
          term: [1, 2, 3, 4].includes(assessment.term) ? assessment.term : null,
          createdAt,
          components: Array.isArray(assessment.components)
            ? assessment.components
                .filter((component) => component && typeof component === 'object')
                .map((component) => ({
                  name: String(component.name ?? ''),
                  score: Number.isFinite(component.score) ? component.score : null,
                  total: Number.isFinite(component.total) ? component.total : null,
                  weight: Number.isFinite(component.weight) ? component.weight : null,
                }))
            : [],
          leaderboardDocId: assessment.leaderboardDocId || null,
        };
      }),
      upcoming: upcoming.map((item, upcomingIndex) => {
        const date = item.date || todayValue;
        const dateValue = dateStringValue(date);
        const createdAt = Number.isFinite(item.createdAt)
          ? item.createdAt
          : Number.isFinite(dateValue)
          ? dateValue - upcomingIndex
          : Date.now() - upcomingIndex;
        return {
          id: item.id || cryptoRandomId(),
          name: item.name || 'Upcoming assessment',
          type: normalizeUpcomingType(item.type),
          weight: Number.isFinite(item.weight) ? item.weight : null,
          date,
          notes: item.notes || '',
          createdAt,
          ...(Number.isSafeInteger(item.sharedDateRevision) ? { sharedDateRevision: item.sharedDateRevision } : {}),
          ...(item.importKey ? { importKey: String(item.importKey) } : {}),
          ...(item.importedDate ? { importedDate: String(item.importedDate) } : {}),
          ...(item.importedName ? { importedName: String(item.importedName) } : {}),
        };
      }),
    };
  });
}

function normalizeData(parsed) {
  if (!parsed || typeof parsed !== 'object') return createEmptyData();
  const lastUpdatedAt = Number.isFinite(parsed.lastUpdatedAt) ? parsed.lastUpdatedAt : 0;
  const userName = typeof parsed.userName === 'string' ? parsed.userName : '';
  const graphSmoothness = Number.isFinite(parsed.graphSmoothness) ? parsed.graphSmoothness : null;
  const timetable = normalizeTimetableData(parsed.timetable);
  const leaderboardAutoShare = parsed.leaderboardAutoShare === true;
  const leaderboardPrivacy = normalizeLeaderboardPrivacy(parsed.leaderboardPrivacy);
  return {
    ...normalizeSchoolYears(parsed),
    timetable,
    lastUpdatedAt,
    userName,
    graphSmoothness,
    leaderboardAutoShare,
    leaderboardPrivacy,
  };
}

function normalizeTarget(value) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isFinite(number) ? clamp(number, 0, 100) : null;
}

function normalizeLeaderboardPrivacy(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    // null means every subject may be shared.
    subjectIds: Array.isArray(source.subjectIds) ? source.subjectIds.filter((id) => typeof id === 'string') : null,
    hideRawMarks: source.hideRawMarks === true,
    averagesOnly: source.averagesOnly === true,
  };
}

function saveData(data, options = {}) {
  partitionSchoolYears(data);
  const { skipSync = false, skipTimestamp = false, syncNow = false, skipLeaderboardSync = false } = options;
  if (!skipTimestamp) {
    data.lastUpdatedAt = Date.now();
  }
  data.userName = loadUserName() || data.userName || '';
  safeSetItem(STORAGE_KEY, JSON.stringify(data));
  if (!skipSync) {
    queueCloudSync(Boolean(syncNow));
  }
  if (!skipLeaderboardSync) {
    queueLeaderboardSync();
  }
}

function bindStorageEvents() {
  if (elements.settingsForm) {
    elements.settingsForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = String(elements.settingsName?.value || '').trim();
      if (!name) {
        elements.settingsName?.setAttribute('aria-invalid', 'true');
        return setSettingsMessage('Please enter a name.', true);
      }
      elements.settingsName?.removeAttribute('aria-invalid');
      setUserName(name);
      updateGreeting();
      setSettingsMessage('');
      toast.success('Name saved', { id: 'name-save' });
    });
  }

  // There is no Save button: the name saves when the field loses focus.
  if (elements.settingsName && elements.settingsForm) {
    elements.settingsName.addEventListener('change', () => {
      if (String(elements.settingsName.value || '').trim() === loadUserName()) return;
      elements.settingsForm.requestSubmit();
    });
  }

  if (elements.resetData) {
    elements.resetData.addEventListener('click', async () => {
      const confirmed = await showConfirm({
        title: 'Reset all data?',
        message: 'This will clear everything on this device and in the cloud.',
        confirmLabel: 'Reset',
        danger: true,
      });
      if (!confirmed) return;
      elements.resetData.disabled = true;
      elements.resetData.setAttribute('aria-busy', 'true');
      const resetLabel = elements.resetData.querySelector('#reset-data-label');
      if (resetLabel) resetLabel.textContent = 'Resetting…';
      clearAllStoredData();
      study.reset();
      try {
        await clearCloudData();
      } finally {
        await signOutAfterReset();
        window.location.reload();
      }
    });
  }
}
