// Usernames: the handle another student adds, and the real name that goes with it. Accepted
// friends read the name with the handle under it, and nobody else sees either. The prompt appears
// once after sign-in; the same form is used to rename later.

const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 20;
const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{2,19}$/;

// Words the server refuses, kept here so the field can say so before a round trip. The server is
// still the authority; this list only has to be honest about the common cases.
const USERNAME_RESERVED = new Set([
  'admin',
  'administrator',
  'counsellor',
  'counselor',
  'deputy',
  'developer',
  'help',
  'helpdesk',
  'moderator',
  'neonxsl',
  'official',
  'owner',
  'principal',
  'root',
  'sapphire',
  'security',
  'staff',
  'support',
  'system',
  'teacher',
]);

const socialProfile = {
  loaded: false,
  badges: [],
  username: null,
  realName: null,
  changesRemaining: 0,
  canChangeAt: null,
};

let profileSaving = false;
let profileLoadId = 0;
let profilePromptForced = false;

// Set while a profile read is writing its name into the local gradebook, so the write-through
// does not echo straight back at the API.
let applyingProfileName = false;

function profileUsername() {
  return socialProfile.username || '';
}

function usernameKey(value) {
  return String(value || '').trim().toLowerCase();
}

// '' when the name is acceptable; otherwise the sentence shown under the field.
function usernameProblem(value) {
  const name = String(value || '').trim();
  if (!name) return 'Choose a username.';
  if (name.length < USERNAME_MIN_LENGTH) return `At least ${USERNAME_MIN_LENGTH} characters.`;
  if (name.length > USERNAME_MAX_LENGTH) return `At most ${USERNAME_MAX_LENGTH} characters.`;
  if (!USERNAME_PATTERN.test(name)) {
    return 'Letters, numbers and underscores only, and it has to start with a letter.';
  }
  const key = usernameKey(name);
  for (const word of USERNAME_RESERVED) {
    if (key === word || key.startsWith(`${word}_`) || key.endsWith(`_${word}`)) {
      return 'That name is reserved for staff.';
    }
  }
  if (key.includes('sapphire') || key.includes('neonxsl')) {
    return 'That name is reserved for Sapphire itself.';
  }
  return '';
}

// The leaderboard row others will see: the same classes the real one uses, filled with this
// student's own numbers so the preview is honest rather than a mock-up.
function profilePreviewHtml(name) {
  const shown = usernameProblem(name) ? '' : name.trim();
  // Friends read the name first and the username under it, so the preview shows both.
  const typed = (elements.profileRealName?.value || '').trim();
  const fullName = typed || socialProfile.realName || cloudState.user?.name || '';
  const label = fullName || shown || (profilePromptForced ? 'Your name' : 'username');
  const avatar = fullName || shown
    ? escapeHtml(usernameInitials(fullName || shown))
    : '<i class="ph ph-user" aria-hidden="true"></i>';
  const subjects = state.data.subjects.length;
  const assessments = getAllAssessments().filter((assessment) => Number(assessment.total) > 0);
  const average = weightedAverage(assessments);
  const grade = getLetterGrade(average);
  const meta = subjects
    ? `${subjects} subject${subjects === 1 ? '' : 's'} · ${assessments.length} assessment${assessments.length === 1 ? '' : 's'}`
    : 'No marks yet';
  return `
    <div class="leaderboard-entry profile-preview-entry">
      <div class="leaderboard-entry-summary">
        <div class="lb-rank"><span class="lb-rank-v2 v2-only">3</span></div>
        <span class="lb-avatar v2-only" aria-hidden="true">${avatar}</span>
        <div class="lb-info">
          <div class="lb-name${shown ? '' : ' is-placeholder'}">${escapeHtml(label)}</div>
          <div class="lb-meta muted">${shown ? `<span class="lb-handle">@${escapeHtml(shown)}</span> · ` : ''}${escapeHtml(meta)}</div>
        </div>
        <span class="lb-grade v2-only">${grade ? `<span class="v2-grade" data-grade="${grade[0]}">${grade}</span>` : '—'}</span>
        <div class="lb-score"><div class="lb-average">${average === null ? '—' : `${average.toFixed(1)}%`}</div></div>
      </div>
    </div>
  `;
}

function renderProfilePreview() {
  const row = elements.profilePreviewRow;
  if (!row) return;
  row.innerHTML = profilePreviewHtml(elements.profileUsername?.value || '');
}

function renderProfileSurfaces() {
  const username = profileUsername();
  const signedIn = Boolean(cloudState.user && backend.available);
  elements.headerFriendsOpen.hidden = !signedIn;
  const pins = document.getElementById('profile-pins');
  pins.hidden = !signedIn || !username;
  document.getElementById('manage-pins').hidden = pins.hidden;
  renderProfilePins(pins, pins.hidden ? [] : socialProfile.badges);
  renderLeaderboardBadges();
  if (elements.profileCardUsername) {
    elements.profileCardUsername.hidden = !username;
    elements.profileCardUsername.textContent = username ? `@${username}` : '';
  }
  if (elements.settingsProfileBlock) {
    elements.settingsProfileBlock.hidden = !signedIn;
  }
  if (elements.settingsFriendsBlock) {
    elements.settingsFriendsBlock.hidden = !signedIn;
  }
  if (elements.settingsUsername) {
    elements.settingsUsername.textContent = username ? `@${username}` : 'Not set';
  }
  if (elements.settingsUsernameEditLabel) {
    elements.settingsUsernameEditLabel.textContent = username ? 'Change' : 'Choose';
  }
  if (elements.settingsUsernameMeta) {
    elements.settingsUsernameMeta.textContent = username
      ? socialProfile.changesRemaining > 0
        ? `${socialProfile.changesRemaining} change${socialProfile.changesRemaining === 1 ? '' : 's'} left today. Friends see this under your name.`
        : 'No changes left today. Friends see this under your name.'
      : 'Friends see this under your name. Pick one to join the leaderboard.';
  }
}

function setProfileMessage(message, isError = false) {
  elements.profileMessage?.classList.toggle('is-error', Boolean(message) && isError);
  setInlineMessage(elements.profileMessage, message, { sticky: isError });
}

function openProfileEditor({ required = false } = {}) {
  if (!elements.profileModal || !elements.profileUsername) return;
  if (!cloudState.user || !backend.available) return;
  const firstTime = !socialProfile.username;
  profilePromptForced = Boolean(required || firstTime);
  elements.profileModal.dataset.mode = profilePromptForced ? 'required' : 'edit';
  if (elements.profileModalEyebrow) {
    elements.profileModalEyebrow.textContent = firstTime ? 'One-time setup' : 'Your profile';
  }
  if (elements.profileModalTitle) {
    elements.profileModalTitle.textContent = firstTime ? 'Choose your username' : 'Change your username';
  }
  if (elements.profileModalMeta) {
    elements.profileModalMeta.textContent = firstTime
      ? 'This is the name and handle your friends see on the leaderboard. You can change either later.'
      : 'Your new details appear for your friends straight away. Your friendships stay as they are.';
  }
  elements.profileUsername.value = profileUsername();
  if (elements.profileRealName) {
    // The name is editable here for good, not just at sign-up: this is the field a student renames
    // themselves in, and it seeds from the gradebook name on the first pass so nothing is lost.
    elements.profileRealName.value = firstTime
      ? (loadUserName() || cloudState.user?.name || '')
      : (socialProfile.realName || '');
    elements.profileRealName.placeholder = socialProfile.realName || cloudState.user.name || 'Full name';
  }
  if (elements.profileRealNameField) {
    elements.profileRealNameField.hidden = false;
  }
  if (elements.profileCancel) {
    elements.profileCancel.hidden = profilePromptForced;
  }
  if (elements.profileModalClose) {
    elements.profileModalClose.hidden = profilePromptForced;
  }
  setProfileMessage('');
  renderProfilePreview();
  renderProfileSubmitState();
  openModal(elements.profileModal);
  if (!phoneMedia.matches) elements.profileUsername.focus();
}

function closeProfileEditor() {
  if (!elements.profileModal) return;
  closeModal(elements.profileModal);
  profilePromptForced = false;
}

function renderProfileSubmitState() {
  if (!elements.profileSave) return;
  const value = elements.profileUsername?.value || '';
  const problem = usernameProblem(value);
  // The name is editable too, so a name-only edit is a change worth saving.
  const typedName = (elements.profileRealName?.value || '').trim();
  const nameChanged = Boolean(typedName) && typedName !== (socialProfile.realName || '');
  // Only re-typing the name you already have is "unchanged". A different capitalisation is a
  // correction worth saving, and the server keeps the spelling without charging a change for it.
  const same = value.trim() === (socialProfile.username || '') && !nameChanged;
  elements.profileSave.disabled = profileSaving || Boolean(problem) || (same && !profilePromptForced);
  elements.profileSave.dataset.unchanged = same ? 'true' : 'false';
  elements.profileSave.setAttribute('aria-busy', String(profileSaving));
  const saveLabel = elements.profileSave.querySelector('.profile-save-label');
  if (saveLabel) saveLabel.textContent = 'Save profile';
  if (elements.profileUsernameHint) {
    elements.profileUsernameHint.textContent =
      (problem && value.trim() && value.trim().length >= USERNAME_MIN_LENGTH - 1 ? problem : '')
      || '3–20 characters: letters, numbers and underscores, starting with a letter.';
    elements.profileUsernameHint.classList.toggle('is-error', Boolean(problem) && Boolean(value.trim()));
  }
}

async function saveProfile() {
  if (profileSaving || !elements.profileUsername) return;
  const username = elements.profileUsername.value.trim();
  const problem = usernameProblem(username);
  if (problem) {
    setProfileMessage(problem, true);
    elements.profileUsername.focus();
    return;
  }
  profileSaving = true;
  renderProfileSubmitState();
  const firstTime = !socialProfile.username;
  const body = { username };
  const realName = elements.profileRealName?.value.trim();
  if (realName) body.realName = realName;
  const saving = toast.progress('profile-save', firstTime ? 'Saving profile…' : 'Updating profile…');
  try {
    const saved = await backend.profile.save(body);
    applyProfile(saved);
    setProfileMessage('');
    saving.success(firstTime ? 'Profile saved' : 'Profile updated');
    closeProfileEditor();
    onProfileChanged();
  } catch (error) {
    saving.dismiss();
    profileSaving = false;
    renderProfileSubmitState();
    if (error?.code === 409) {
      setProfileMessage('That username is taken. Try another.', true);
      elements.profileUsername.focus();
      elements.profileUsername.select();
      return;
    }
    if (error?.code === 429) {
      setProfileMessage('Too many changes today. Try again tomorrow.', true);
      return;
    }
    if (error?.code === 400) {
      setProfileMessage('That username or name is not allowed.', true);
      return;
    }
    setProfileMessage('Could not save. Try again in a moment.', true);
    console.error('Profile save failed:', error);
  } finally {
    profileSaving = false;
    renderProfileSubmitState();
  }
}

function applyProfile(value) {
  socialProfile.loaded = true;
  socialProfile.badges = Array.isArray(value?.badges) ? value.badges : [];
  socialProfile.username = value?.username || null;
  socialProfile.realName = value?.realName || null;
  socialProfile.changesRemaining = Number.isFinite(value?.changesRemaining) ? value.changesRemaining : 0;
  socialProfile.canChangeAt = value?.canChangeAt || null;
  // One name: the profile holds it, and the gradebook's greeting follows. A student who renames
  // themselves in the app sees the same spelling on their own board and their friends' boards.
  if (value?.realName && value.realName !== state.data.userName) {
    applyingProfileName = true;
    try {
      setUserName(value.realName);
    } finally {
      applyingProfileName = false;
    }
  }
  renderProfileSurfaces();
  // The share column and "Share all" are gated on the username, so a profile landing after the
  // first paint leaves them stale until something re-renders; refresh them here instead.
  if (typeof refreshShareGates === 'function') refreshShareGates();
}

// A name typed anywhere else in the app is written through to the profile, so the two fields
// cannot drift apart: the profile is the record, and a rename reaches friends on their next read.
function pushRealNameToProfile(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed || !socialProfile.username || !cloudState.user || !backend.available) return;
  if (trimmed === socialProfile.realName) return;
  return backend.profile
    .save({ username: socialProfile.username, realName: trimmed })
    .then((saved) => applyProfile(saved))
    .catch((error) => {
      if (error?.code === 400) {
        // The gradebook took the name, the profile did not: say so, rather than leave a success
        // tick over a name every friend will still see in its old spelling.
        toast.update('name-save', {
          type: 'warning',
          title: 'Saved on this device',
          description: 'Your profile kept the old name: that name is not allowed there.',
          duration: 6200,
        });
        return;
      }
      console.error('Name sync failed:', error);
    });
}

function clearProfile() {
  socialProfile.loaded = false;
  socialProfile.badges = [];
  document.getElementById('achievements')?.close();
  document.getElementById('achievement-toast')?.replaceChildren();
  socialProfile.username = null;
  socialProfile.realName = null;
  socialProfile.changesRemaining = 0;
  socialProfile.canChangeAt = null;
  if (typeof clearFriends === 'function') clearFriends();
  renderProfileSurfaces();
  // Sign-out takes the username away, so the share gates have to follow it back down too.
  if (typeof refreshShareGates === 'function') refreshShareGates();
}

// Called once per signed-in session, and after a save. `prompt` opens the picker when the account
// has no username yet, which is the one-time step for everyone who signed up before usernames.
async function refreshProfile({ prompt = false } = {}) {
  if (!cloudState.user || !backend.available || !cloudState.cloudReady) {
    clearProfile();
    return null;
  }
  const loadId = ++profileLoadId;
  try {
    const value = await backend.profile.get();
    if (loadId !== profileLoadId || !cloudState.user) return null;
    applyProfile(value);
    // The friend count and the request badge live outside the panel, so the graph is read once
    // per session rather than only when the panel is opened.
    if (typeof loadFriends === 'function') loadFriends({ quiet: true });
    if (!socialProfile.username) {
      // Never stack the prompt on another popup (first-run onboarding, for instance): the
      // leaderboard and Settings both offer it, and the next visit asks again.
      if (prompt && !document.querySelector('.modal.is-open')) openProfileEditor({ required: true });
      return null;
    }
    return socialProfile;
  } catch (error) {
    // A student who cannot load their profile keeps the rest of the app; the leaderboard simply
    // stays on its empty state until it can.
    if (error?.code !== 401) console.error('Profile fetch failed:', error);
    return null;
  }
}

// After a username is chosen, anything computed from it is stale: the leaderboard rows, the
// presence labels, and the sharing entries that were written under the old name.
function onProfileChanged() {
  // The leaderboard re-reads the profile's username when it renders, so a rename is enough to
  // make every row, avatar and presence label show the new name.
  if (typeof syncSocialSurfaces === 'function') {
    syncSocialSurfaces();
  }
  if (typeof queueLeaderboardSync === 'function') queueLeaderboardSync();
}

function initProfile() {
  if (elements.settingsUsernameEdit) {
    elements.settingsUsernameEdit.addEventListener('click', () => openProfileEditor());
  }
  if (elements.profileModal) {
    elements.profileModal.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="close-profile"]')) closeProfileEditor();
    });
  }
  if (elements.profileForm) {
    elements.profileForm.addEventListener('submit', (event) => {
      event.preventDefault();
      saveProfile();
    });
  }
  if (elements.profileUsername) {
    elements.profileUsername.addEventListener('input', () => {
      renderProfilePreview();
      renderProfileSubmitState();
    });

  }
  if (elements.profileRealName) {
    elements.profileRealName.addEventListener('input', () => {
      renderProfilePreview();
      renderProfileSubmitState();
    });
  }
  renderProfileSurfaces();
}
