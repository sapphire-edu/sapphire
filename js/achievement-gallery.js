function achievementIcon(badge, locked = false) {
  const icon = locked && badge.rarity === 'Secret' ? 'badge-help' : badge.icon;
  return `<span class="achievement-icon${locked ? ' is-locked' : ''}" data-rarity="${badge.rarity}" aria-hidden="true">
    ${iconHtml(`lucide:${icon}`, '')}
  </span>`;
}

function pinnedBadges(ids) {
  if (!Array.isArray(ids)) return [];
  return ids.slice(0, 3).map(id => achievementList.find(b => b.id === id)).filter(Boolean);
}

function badgePreviewHtml(ids) {
  return pinnedBadges(ids).map(b => `<span role="img" aria-label="${b.name}" title="${b.name}">${achievementIcon(b)}</span>`).join('');
}

// Keep the tooltip in the top layer so neither the profile menu nor a scrolling
// leaderboard dialog clips it. Only catalogue text, never private award dates.
function renderProfilePins(container, ids) {
  const pins = pinnedBadges(ids);
  const key = pins.map(b => b.id).join(',');
  if (key === container.dataset.pins) return;
  container.dataset.pins = key;
  container.innerHTML = pins.map(b => `<button type="button" class="profile-pin"
    aria-label="${b.name}, ${b.rarity}" aria-describedby="${container.id}-${b.id}">
    ${achievementIcon(b)}
    <span class="pin-tip" role="tooltip" popover="manual" id="${container.id}-${b.id}">
      <strong>${b.name} · ${b.rarity}</strong>${b.description}
    </span>
  </button>`).join('');
  for (const button of container.querySelectorAll('.profile-pin')) {
    const tip = button.querySelector('.pin-tip');
    function show() {
      for (const other of container.querySelectorAll('.pin-tip:popover-open')) other.hidePopover();
      tip.showPopover();
      const rect = button.getBoundingClientRect();
      tip.style.left = `${clamp(rect.left + rect.width / 2 - tip.offsetWidth / 2, 8, innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${rect.bottom + tip.offsetHeight + 8 <= innerHeight ? rect.bottom + 6 : rect.top - tip.offsetHeight - 6}px`;
    }
    button.onpointerenter = event => { if (event.pointerType !== 'touch') show(); };
    button.onfocus = show;
    button.onclick = show;
    button.onpointerleave = event => { if (event.pointerType !== 'touch') tip.hidePopover(); };
    button.onblur = () => tip.hidePopover();
    button.onkeydown = event => {
      if (event.key === 'Escape' && tip.matches(':popover-open')) {
        event.stopPropagation();
        tip.hidePopover();
      }
    };
  }
}

function friendBadgesHtml(ids) {
  const pins = pinnedBadges(ids);
  if (!pins.length) return '';
  return `<span class="friend-badges">${pins.map(b => `<span>${achievementIcon(b)}${b.name}</span>`).join('')}</span>`;
}

function currentAchievementIds() {
  return new Set(earnedInYear(achievementBook(state.data), state.data.schoolYear).map(b => b.id));
}

let achievementTimer;
function notifyAchievements(before) {
  const earned = earnedInYear(achievementBook(state.data), state.data.schoolYear).filter(b => !before.has(b.id));
  if (!earned.length) return;
  const toast = document.getElementById('achievement-toast');
  const latest = earned.at(-1);
  toast.innerHTML = `${achievementIcon(latest)}<div>Achievement unlocked<strong>${latest.name}${earned.length > 1 ? ` + ${earned.length - 1} more` : ''}</strong></div>`;
  clearTimeout(achievementTimer);
  achievementTimer = setTimeout(() => toast.replaceChildren(), 4800);
}

const studyTimeBadgeIds = new Set([
  'study-first', 'study-hour', 'study-ten', 'study-fifty', 'study-hundred',
  'study-assessments', 'study-assessments-deep',
]);

function achievementStudyTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  if (total > 0 && total < 60) return 'under 1 min';
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

function achievementProgressText(badge) {
  const { goal, best } = badge;
  if (!goal) return null;
  if (studyTimeBadgeIds.has(badge.id)) {
    return `${achievementStudyTime(best)} of ${achievementStudyTime(goal)}`;
  }
  return `${Math.floor(best)} of ${goal}`;
}

function achievementCard(badge, sharing) {
  const { date, name, rarity } = badge;
  const secret = !date && rarity === 'Secret';
  const progress = achievementProgressText(badge) ?? 'Locked';
  const detail = date ? `Earned ${formatDate(date)} ${date.slice(0, 4)}` : progress;
  return `<article class="achievement-card${date ? ' earned' : ''}">
    ${achievementIcon(badge, !date)}
    <div>
      <small>${rarity}</small>
      <h4>${secret ? '???' : name}</h4>
      <p>${secret ? 'Hidden until you unlock it.' : badge.description}</p>
      <span class="achievement-detail">${iconHtml(date ? 'lucide:check' : 'lucide:lock-keyhole', '')} ${detail}</span>
    </div>
    ${date && sharing ? `<button type="button" class="icon-button" data-pin="${badge.id}" aria-label="Pin ${name} for friends" title="Pin for friends">${iconHtml('lucide:pin', '')}</button>` : ''}
  </article>`;
}

function bindAchievements() {
  const dialog = document.getElementById('achievements');
  const gallery = document.getElementById('achievement-gallery');
  const periods = document.getElementById('achievement-years');
  const sharing = document.getElementById('achievement-sharing');
  const status = document.getElementById('achievement-status');
  let book, owner, pins, saving = false, period = 0;

  function showPins() {
    if (!owner) {
      sharing.textContent = 'Private to you. Sign in and set up a profile to pin badges for friends.';
      return;
    }
    for (const button of gallery.querySelectorAll('[data-pin]')) {
      const selected = pins.includes(button.dataset.pin);
      const badge = achievementList.find(b => b.id === button.dataset.pin);
      button.setAttribute('aria-pressed', String(selected));
      button.setAttribute('aria-label', `${selected ? 'Unpin' : 'Pin'} ${badge?.name || 'badge'} ${selected ? 'from' : 'for'} friends`);
      button.disabled = saving || (!selected && pins.length >= 3);
      button.title = selected ? 'Unpin' : 'Pin for friends';
    }
    const changed = pins.join() !== socialProfile.badges.join();
    if (!changed && (status.textContent === 'Unsaved changes' || status.dataset.tone === 'error')) {
      status.textContent = '';
      delete status.dataset.tone;
    }
    const focusedInFooter = sharing.contains(document.activeElement);
    sharing.setAttribute('aria-busy', String(saving));
    // Pins are profile choices, not live marks. They can always be removed, even
    // when a corrected grade no longer qualifies for the corresponding badge.
    sharing.innerHTML = `<div>
      <strong>Pins for friends<span class="pin-count"> · ${pins.length}/3</span></strong>
      ${pins.length ? `<div class="badge-pins">${pins.map(id => {
        const badge = achievementList.find(b => b.id === id);
        return `<button type="button" data-pin="${escapeAttr(id)}" ${saving ? 'disabled' : ''} aria-label="Remove ${badge?.name || 'badge'}"><span class="pin-name">${badge?.name || 'Badge'}</span>${iconHtml('lucide:x', '')}</button>`;
      }).join('')}</div>` : '<p>Only saved pins are shared. Marks and dates stay private.</p>'}
    </div>${saving
      ? `<button class="primary-button" type="button" id="save-pins" aria-busy="true" disabled>Saving…</button>`
      : changed
        ? '<button class="primary-button" type="button" id="save-pins">Save pins</button>'
        : `<span class="pin-state">${iconHtml('lucide:check', '')} Saved</span>`}`;
    if (dialog.open && (focusedInFooter || !dialog.contains(document.activeElement))) {
      const save = document.getElementById('save-pins');
      (save && !save.disabled ? save : sharing).focus({ preventScroll: true });
    }
  }

  function showPeriod(year) {
    period = year || 0;
    for (const button of periods.children) button.setAttribute('aria-pressed', String(Number(button.dataset.period) === year));
    const collection = new Map(book.years.get(year || state.data.schoolYear));
    if (!year) {
      // Start with current progress, but keep every earlier unlock on the shelf.
      for (const annual of book.years.values()) {
        for (const [id, badge] of annual) if (badge.date) collection.set(id, badge);
      }
      for (const [id, badge] of book.lifetime) collection.set(id, badge);
    }
    const badges = [...collection.values()];
    const unlocked = badges.filter(b => b.date).sort((a, b) => b.date.localeCompare(a.date));
    const group = (title, items) => items.length ? `<section><h3>${title}</h3><div class="achievement-grid">${items.map(b => achievementCard(b, owner)).join('')}</div></section>` : '';
    gallery.innerHTML = `<p class="achievement-summary"><strong>${unlocked.length} of ${badges.length} earned</strong> · ${year ? 'Annual badges only' : 'Lifetime and annual badges'}</p>
      ${group('Earned', unlocked)}
      ${group('Still to earn', badges.filter(b => !b.date && b.rarity !== 'Secret'))}
      ${group('Secrets', badges.filter(b => !b.date && b.rarity === 'Secret'))}`;
    gallery.scrollTop = 0;
    showPins();
  }

  document.getElementById('achievements-open').addEventListener('click', () => {
    book = achievementBook(state.data);
    owner = profileUsername() && cloudState.user?.id;
    pins = [...socialProfile.badges];
    periods.innerHTML = [0, ...Array.from(book.years.keys()).reverse()].map(year =>
      `<button type="button" data-period="${year}">${year || 'All time'}</button>`).join('');
    status.textContent = '';
    delete status.dataset.tone;
    showPeriod(state.viewYear || 0);
    dialog.showModal();
    if (phoneMedia.matches) focusPhoneHeading(dialog);
    const shown = period;
    if (typeof study !== 'undefined' && study.refreshAchievements) {
      study.refreshAchievements().then(() => {
        if (!dialog.open || period !== shown) return;
        book = achievementBook(state.data);
        showPeriod(period);
      });
    }
  });
  document.getElementById('manage-pins').onclick = () => {
    closeAuthMenu();
    elements.authButton.focus();
    document.getElementById('achievements-open').click();
  };
  dialog.querySelector('header button').onclick = () => dialog.close();
  dialog.addEventListener('click', async event => {
    if (event.target === dialog) return dialog.close();
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.period) return showPeriod(Number(button.dataset.period));
    if (!owner || owner !== cloudState.user?.id || saving) return;
    const id = button.dataset.pin;
    if (id) {
      if (pins.includes(id)) pins = pins.filter(pin => pin !== id);
      else if (pins.length < 3) pins.push(id);
      status.textContent = 'Unsaved changes';
      status.dataset.tone = 'dirty';
      showPins();
      if (!button.isConnected) document.getElementById('save-pins').focus();
    } else if (button.id === 'save-pins') {
      if (button.disabled) return;
      const user = owner;
      const selected = pins.slice();
      saving = true;
      status.textContent = '';
      delete status.dataset.tone;
      showPins();
      const savingPins = toast.progress('pins-save', 'Saving pins…');
      try {
        await backend.profile.pin(selected);
        if (user !== cloudState.user?.id) return savingPins.dismiss();
        socialProfile.badges = selected;
        renderProfileSurfaces();
        pins = selected;
        savingPins.success(selected.length ? 'Pins saved' : 'All badges are private');
      } catch {
        if (user !== cloudState.user?.id) return savingPins.dismiss();
        savingPins.error('Could not save pins', { description: 'Check your connection and try again.' });
      } finally {
        saving = false;
        if (dialog.open) showPins();
      }
    }
  });
}
