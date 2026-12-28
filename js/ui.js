// Shared UI plumbing: tabs, modals, confirm dialog, messages, icons, quick add.

let confirmResolver = null;

let confirmCleanup = null;

let confirmReturnFocus = null;

let iconPickerResolver = null;

const PAGE_TITLES = {
  analytics: 'Analytics',
  calendar: 'Calendar',
  timetable: 'Timetable',
  leaderboard: 'Leaderboard',
};

function syncPageHeader(tab) {
  const title = PAGE_TITLES[tab];
  if (elements.pageGreeting) {
    if (title) {
      elements.pageGreeting.dataset.pageTitle = 'true';
      elements.pageGreeting.textContent = title;
    } else {
      delete elements.pageGreeting.dataset.pageTitle;
      updateGreeting();
    }
  }
  if (elements.quickAdd) elements.quickAdd.hidden = tab !== 'dashboard';
}

function renderQuickAddMenu() {
  if (!elements.quickAddList) return;
  elements.quickAddList.innerHTML = state.data.subjects
    .map(
      (subject) => `
        <button class="quick-add-item" type="button" role="menuitem" data-quick-add-subject="${escapeHtml(subject.id)}">
          <span class="quick-add-icon" style="background:${safeColor(subject.color)}">${subjectIconHtml(resolveSubjectIcon(subject.icon, subject.name))}</span>
          <span>${escapeHtml(subject.name)}</span>
        </button>
      `
    )
    .join('');
}

function openQuickAddMenu() {
  if (!elements.quickAddMenu) return;
  renderQuickAddMenu();
  elements.quickAddMenu.hidden = false;
  elements.quickAddButton?.setAttribute('aria-expanded', 'true');
  elements.quickAddMenu.querySelector('button')?.focus();
}

function closeQuickAddMenu() {
  if (!elements.quickAddMenu || elements.quickAddMenu.hidden) return;
  elements.quickAddMenu.hidden = true;
  elements.quickAddButton?.setAttribute('aria-expanded', 'false');
}

function initTabs() {
  if (!elements.navItems || elements.navItems.length === 0) return;
  const saved = safeGetItem(TAB_KEY);
  const initial = saved && document.querySelector(`[data-view="${saved}"]`) ? saved : 'dashboard';
  setActiveTab(phoneMedia.matches ? 'dashboard' : initial);
  elements.navItems.forEach((button) => {
    button.addEventListener('click', () => setActiveTab(button.dataset.tab));
  });
}

// Scroll a tab that sits past the edge of a narrow, scrolling tab bar into view (sideways only).
function revealNavItem(button) {
  const bar = button.parentElement;
  if (!bar || bar.scrollWidth <= bar.clientWidth) return;
  const left = button.offsetLeft - bar.offsetLeft;
  const right = left + button.offsetWidth;
  if (left < bar.scrollLeft) bar.scrollLeft = left;
  else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
}

function setActiveTab(tab, phonePage) {
  if (state.viewYear && tab !== 'dashboard') {
    state.viewYear = null;
    renderGradebookYear();
  }
  elements.navItems.forEach((button) => {
    const isActive = button.dataset.tab === tab;
    button.classList.toggle('is-active', isActive);
    if (isActive) {
      button.setAttribute('aria-current', 'page');
      revealNavItem(button);
    } else {
      button.removeAttribute('aria-current');
    }
  });
  elements.views.forEach((view) => {
    view.classList.toggle('is-active', view.dataset.view === tab);
  });
  syncPageHeader(tab);
  if (phoneMedia.matches) syncPhonePage(tab, phonePage);
  else safeSetItem(TAB_KEY, tab);
  study.navigate(tab);
  if (tab === 'leaderboard') {
    loadLeaderboardRankBaseline();
    fetchLeaderboard();
  }
  renderCharts();
  renderCalendar();
  renderTimetable();
  syncTimetableTodayProgressTicker();
}

function topOpenModal() {
  const open = [...document.querySelectorAll('.modal.is-open')];
  return open[open.length - 1] || null;
}

function modalFocusables(modal) {
  return Array.from(modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'))
    .filter(el => el.getClientRects().length > 0 && !el.classList.contains('choice-source') && el.getAttribute('aria-hidden') !== 'true');
}

let modalFocusTrapBound = false;

function trapModalTab(event) {
  if (event.key !== 'Tab') return;
  if (document.querySelector('dialog[open]')) return;
  const openModals = [...document.querySelectorAll('.modal.is-open')];
  if (!openModals.length) return;
  const top = openModals[openModals.length - 1];
  const focusables = modalFocusables(top);
  if (!focusables.length) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!top.contains(active)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && (active === first || active?.tabIndex === -1)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function focusModalStart(modal) {
  const target = modal.querySelector('.modal-panel h1, .modal-panel h2') || modalFocusables(modal)[0];
  if (!target) return;
  if (target.matches('h1, h2, h3')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

function openModal(modal) {
  if (!modal) return;
  const opening = !modal.classList.contains('is-open');
  if (opening && !phoneMedia.matches) modal._returnFocus = document.activeElement;
  if (opening && !modalFocusTrapBound) {
    document.addEventListener('keydown', trapModalTab);
    modalFocusTrapBound = true;
  }
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  if (opening) {
    enterPhoneScreen(modal);
    if (!phoneMedia.matches) {
      const layout = document.querySelector('.layout');
      if (layout) layout.inert = true;
      focusModalStart(modal);
    }
  }
  hideChartTooltip();
}

function closeModal(modal) {
  if (!modal) return;
  const wasOpen = modal.classList.contains('is-open');
  modal.classList.remove('is-open');
  modal.setAttribute('aria-hidden', 'true');
  leavePhoneScreen(modal);
  const back = modal._returnFocus;
  modal._returnFocus = null;
  const anyOpen = document.querySelector('.modal.is-open');
  if (!anyOpen) {
    document.body.classList.remove('modal-open');
    if (!phoneMedia.matches) {
      const layout = document.querySelector('.layout');
      if (layout) layout.inert = false;
    }
  }
  if (wasOpen && !phoneMedia.matches && back && document.contains(back) && back.getClientRects().length) {
    back.focus({ preventScroll: true });
  }
  hideChartTooltip();
}

function showConfirm(options) {
  if (!elements.confirmModal || !elements.confirmAccept || !elements.confirmCancel) {
    return Promise.resolve(false);
  }
  const { title, message, confirmLabel, cancelLabel, danger, eyebrow } = options || {};
  if (elements.confirmTitle) {
    elements.confirmTitle.textContent = title || 'Are you sure?';
  }
  if (elements.confirmMessage) {
    elements.confirmMessage.textContent = message || 'This action can’t be undone.';
  }
  const confirmEyebrow = elements.confirmModal.querySelector('.modal-header .section-eyebrow');
  if (confirmEyebrow) confirmEyebrow.textContent = eyebrow || 'Confirm';
  elements.confirmAccept.textContent = confirmLabel || 'Confirm';
  elements.confirmAccept.classList.toggle('confirm-danger', Boolean(danger));
  elements.confirmCancel.hidden = cancelLabel === '';
  elements.confirmCancel.textContent = cancelLabel || 'Cancel';

  dismissConfirm(false);

  confirmReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  return new Promise((resolve) => {
    confirmResolver = resolve;
    const onAccept = () => {
      dismissConfirm(true);
    };
    const onCancel = () => {
      dismissConfirm(false);
    };
    const onKeydown = (event) => {
      if (event.key !== 'Tab') return;
      const focusable = [...elements.confirmModal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((element) => !element.disabled && element.getClientRects().length);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!elements.confirmModal.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    confirmCleanup = () => {
      elements.confirmAccept.removeEventListener('click', onAccept);
      elements.confirmCancel.removeEventListener('click', onCancel);
      elements.confirmModal.removeEventListener('keydown', onKeydown);
      elements.confirmAccept.classList.remove('confirm-danger');
      confirmCleanup = null;
    };
    elements.confirmAccept.addEventListener('click', onAccept);
    elements.confirmCancel.addEventListener('click', onCancel);
    elements.confirmModal.addEventListener('keydown', onKeydown);
    openModal(elements.confirmModal);
    elements.confirmAccept.focus();
  });
}

function dismissConfirm(confirmed) {
  if (!elements.confirmModal) return;
  if (confirmCleanup) {
    confirmCleanup();
  }
  closeModal(elements.confirmModal);
  const returnTo = confirmReturnFocus;
  confirmReturnFocus = null;
  if (returnTo && returnTo.isConnected && returnTo.getClientRects().length) {
    returnTo.focus({ preventScroll: true });
  }
  if (confirmResolver) {
    const resolve = confirmResolver;
    confirmResolver = null;
    resolve(Boolean(confirmed));
  }
}

function showChartTooltip(text, x, y) {
  if (!elements.chartTooltip) return;
  elements.chartTooltip.textContent = text;
  elements.chartTooltip.style.left = `${x}px`;
  elements.chartTooltip.style.top = `${y}px`;
  elements.chartTooltip.classList.add('is-visible');
  elements.chartTooltip.setAttribute('aria-hidden', 'false');
}

function hideChartTooltip() {
  if (!elements.chartTooltip) return;
  elements.chartTooltip.classList.remove('is-visible');
  elements.chartTooltip.setAttribute('aria-hidden', 'true');
}

function chartPointTooltip(point) {
  return point.label ? `${point.label} · ${point.value.toFixed(1)}%` : `${point.value.toFixed(1)}%`;
}

function showChartPoint(canvas, point) {
  const rect = canvas.getBoundingClientRect();
  showChartTooltip(chartPointTooltip(point), rect.left + point.x, rect.top + point.y);
}

function bindChartHover(canvas) {
  if (!canvas || canvas.dataset.hoverBound) return;
  canvas.dataset.hoverBound = 'true';

  canvas.addEventListener('mousemove', (event) => {
    const points = canvas._chartPoints;
    if (!points || points.length === 0) {
      hideChartTooltip();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const nearestIndex = points.reduce((best, point, index) =>
      Math.abs(point.x - x) < Math.abs(points[best].x - x) ? index : best, 0);
    canvas._chartIndex = nearestIndex;
    showChartPoint(canvas, points[nearestIndex]);
  });

  canvas.addEventListener('mouseleave', () => {
    hideChartTooltip();
  });

  // Keyboard and screen-reader users can step through each point with the arrow keys.
  canvas.addEventListener('keydown', (event) => {
    const points = canvas._chartPoints;
    if (!points || points.length === 0) return;
    let index = Number.isInteger(canvas._chartIndex) ? canvas._chartIndex : points.length - 1;
    if (event.key === 'ArrowLeft') index = Math.max(0, index - 1);
    else if (event.key === 'ArrowRight') index = Math.min(points.length - 1, index + 1);
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = points.length - 1;
    else return;
    event.preventDefault();
    canvas._chartIndex = index;
    showChartPoint(canvas, points[index]);
  });

  canvas.addEventListener('focus', () => {
    const points = canvas._chartPoints;
    if (!points || points.length === 0) return;
    canvas._chartIndex = Number.isInteger(canvas._chartIndex) ? canvas._chartIndex : points.length - 1;
    showChartPoint(canvas, points[canvas._chartIndex]);
  });

  canvas.addEventListener('blur', () => {
    canvas._chartIndex = null;
    hideChartTooltip();
  });
}

function setInlineMessage(target, message, { sticky = false } = {}) {
  if (!target) return;
  target.textContent = message;
  if (sticky || !message) return;
  setTimeout(() => {
    if (target.textContent === message) {
      target.textContent = '';
    }
  }, 2400);
}

function setSettingsMessage(message, isError = false) {
  elements.settingsMessage?.classList.toggle('is-error', Boolean(message) && isError);
  setInlineMessage(elements.settingsMessage, message, { sticky: isError });
}

function normalizeSubjectIcon(value) {
  const icon = String(value || '').trim().toLowerCase();
  if (!icon) return '';
  return /^(lucide:)?[a-z0-9-]{1,64}$/.test(icon) ? icon : '';
}

function getSubjectPreset(name) {
  const key = normalizeSubjectNameKey(name);
  const presetIcon = SUBJECT_ICON_PRESETS[key];
  return {
    icon: normalizeSubjectIcon(presetIcon) || DEFAULT_SUBJECT_ICON,
  };
}

function resolveSubjectIcon(icon, name) {
  const direct = normalizeSubjectIcon(icon);
  if (direct) return direct;
  return getSubjectPreset(name).icon;
}

// Custom icons are saved as "lucide:<name>". An unknown name falls back to the default icon.
const LUCIDE_ICON_PREFIX = 'lucide:';

function iconHtml(name, className = 'button-icon', weight = 'regular') {
  const raw = String(name || '').trim().toLowerCase();
  if (raw.startsWith(LUCIDE_ICON_PREFIX)) {
    const lucideName = raw.slice(LUCIDE_ICON_PREFIX.length);
    if (!/^[a-z0-9-]+$/.test(lucideName)) {
      return iconHtml(DEFAULT_SUBJECT_ICON, className, weight);
    }
    return `<i class="ph lu lu-${lucideName}${className ? ` ${className}` : ''}" aria-hidden="true"></i>`;
  }
  const safeName = /^[a-z0-9-]+$/.test(String(name || '').trim().toLowerCase())
    ? String(name).trim().toLowerCase()
    : 'star';
  const classAttr = className ? ` ${className}` : '';
  const weightClass = weight === 'bold' ? 'ph ph-bold' : 'ph';
  return `<i class="${weightClass} ph-${safeName}${classAttr}" aria-hidden="true"></i>`;
}

function subjectIconHtml(name, className = 'button-icon') {
  return iconHtml(name, className, 'bold');
}

// A subject's own icon in its colour, used wherever a plain colour dot used to sit.
function subjectMarkHtml(icon, subjectName, color, className = '') {
  const classes = `v2-subject-mark${className ? ` ${className}` : ''}`;
  return `<span class="${classes}" style="--subject-color:${safeColor(color)}" aria-hidden="true">${iconHtml(resolveSubjectIcon(icon, subjectName), '')}</span>`;
}

function buildIconCarouselItems(selectedIcon, action, otherAction, dataAttrs = '') {
  const selected = resolveSubjectIcon(selectedIcon);
  const selectedInCatalog = SUBJECT_ICON_VALUES.has(selected);
  return SUBJECT_ICON_OPTIONS
    .map((option) => {
      const activeClass = option.value === selected ? ' is-active' : '';
      return `
        <button
          class="icon-carousel-item${activeClass}"
          type="button"
          data-action="${action}"
          data-icon="${option.value}"
          ${dataAttrs}
          aria-label="${option.label}"
          title="${option.label}"
          tabindex="${option.value === selected ? '0' : '-1'}"
        >
          ${iconHtml(option.value, '')}
        </button>
      `;
    })
    .join('') + `
      <button
        class="icon-carousel-item icon-carousel-item--other${selectedInCatalog ? '' : ' is-active'}"
        type="button"
        data-action="${otherAction}"
        data-other="true"
        ${dataAttrs}
        aria-label="${selectedInCatalog ? 'Other icon' : `Other (${selected})`}"
        title="${selectedInCatalog ? 'Other icon' : `Other (${selected})`}"
        tabindex="${selectedInCatalog ? '-1' : '0'}"
      >
        ${selectedInCatalog ? iconHtml('dots-three', '') : iconHtml(selected, '')}
      </button>
    `;
}

function buildIconCarousel({
  selectedIcon,
  action,
  otherAction,
  dataAttrs = '',
  ariaLabel = 'Icon options',
}) {
  const items = buildIconCarouselItems(selectedIcon, action, otherAction, dataAttrs);
  return `
    <div class="icon-carousel" data-icon-carousel="true">
      <button class="icon-carousel-nav" type="button" data-action="carousel-prev" aria-label="Scroll icons left">
        ${iconHtml('caret-left', '')}
      </button>
      <div class="icon-carousel-track" data-role="icon-carousel-track" aria-label="${ariaLabel}">
        ${items}
      </div>
      <button class="icon-carousel-nav" type="button" data-action="carousel-next" aria-label="Scroll icons right">
        ${iconHtml('caret-right', '')}
      </button>
    </div>
  `;
}

function scrollIconCarousel(actionTarget, direction) {
  const carousel = actionTarget.closest('[data-icon-carousel]');
  const track = carousel?.querySelector('[data-role="icon-carousel-track"]');
  if (!track) return;
  track.scrollBy({ left: 220 * direction, behavior: 'smooth' });
}

function setIconCarouselActive(carousel, icon) {
  if (!carousel) return;
  const selected = normalizeSubjectIcon(icon);
  const selectedInCatalog = SUBJECT_ICON_VALUES.has(selected);
  let activeButton = null;
  carousel.querySelectorAll('.icon-carousel-item').forEach((button) => {
    const isOther = button.dataset.other === 'true';
    const active = isOther ? !selectedInCatalog : button.dataset.icon === selected;
    button.classList.toggle('is-active', active);
    button.tabIndex = active ? 0 : -1;
    if (isOther) {
      button.innerHTML = selectedInCatalog ? iconHtml('dots-three', '') : iconHtml(selected, '');
      const label = selectedInCatalog ? 'Other icon' : `Other (${selected})`;
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
    }
    if (active) {
      activeButton = button;
    }
  });
  if (activeButton) {
    activeButton.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
}

function showCustomIconPicker(initialValue = '') {
  if (!elements.iconPickerModal || !elements.iconPickerInput) {
    return Promise.resolve(null);
  }

  dismissIconPicker(null);

  syncIconPickerCopy();
  const saved = normalizeSubjectIcon(initialValue);
  const savedIsLucide = saved.startsWith(LUCIDE_ICON_PREFIX);
  // Phosphor slugs mean nothing to Lucide (and the other way round), so start from the default.
  const initial = savedIsLucide ? saved.slice(LUCIDE_ICON_PREFIX.length) : 'audio-waveform';
  elements.iconPickerInput.value = initial;
  updateIconPickerPreview(initial);
  setIconPickerMessage('');
  openModal(elements.iconPickerModal);
  requestAnimationFrame(() => {
    if (phoneMedia.matches || !elements.iconPickerModal.classList.contains('is-open')) return;
    elements.iconPickerInput?.focus();
    elements.iconPickerInput?.select();
  });

  return new Promise((resolve) => {
    iconPickerResolver = resolve;
  });
}

function applyIconPickerSelection() {
  if (!elements.iconPickerInput) return;
  const normalized = normalizeSubjectIcon(elements.iconPickerInput.value);
  if (!normalized || normalized.startsWith(LUCIDE_ICON_PREFIX)) {
    setIconPickerMessage('Use lowercase letters, numbers, and hyphens (example: audio-waveform).');
    return;
  }
  if (!isLucideIconName(normalized)) {
    setIconPickerMessage(`There's no Lucide icon called "${normalized}". Browse names at lucide.dev/icons.`);
    return;
  }
  dismissIconPicker(LUCIDE_ICON_PREFIX + normalized);
}

// The glyph stylesheet is the list of valid names: an unknown name has no ::before content.
function isLucideIconName(name) {
  if (!/^[a-z0-9-]+$/.test(name)) return false;
  const probe = document.createElement('i');
  probe.className = `lu lu-${name}`;
  probe.hidden = true;
  document.body.appendChild(probe);
  const content = getComputedStyle(probe, '::before').content;
  probe.remove();
  return Boolean(content) && content !== 'none' && content !== 'normal';
}

function syncIconPickerCopy() {
  const hint = document.getElementById('icon-picker-hint');
  const label = document.getElementById('icon-picker-label');
  if (hint) {
    hint.innerHTML = 'Use a Lucide icon name like <code>audio-waveform</code>.';
  }
  if (label) label.textContent = 'Lucide icon name';
  if (elements.iconPickerInput) elements.iconPickerInput.placeholder = 'audio-waveform';
}

function updateIconPickerPreview(value) {
  if (!elements.iconPickerPreview) return;
  const normalized = normalizeSubjectIcon(value);
  const icon = normalized && !normalized.startsWith(LUCIDE_ICON_PREFIX) && isLucideIconName(normalized)
    ? LUCIDE_ICON_PREFIX + normalized
    : 'question';
  elements.iconPickerPreview.innerHTML = iconHtml(icon, '');
}

function setIconPickerMessage(message) {
  if (!elements.iconPickerMessage) return;
  elements.iconPickerMessage.textContent = message;
}

function dismissIconPicker(value) {
  if (!elements.iconPickerModal) return;
  closeModal(elements.iconPickerModal);
  setIconPickerMessage('');
  if (iconPickerResolver) {
    const resolve = iconPickerResolver;
    iconPickerResolver = null;
    resolve(value || null);
    return;
  }
  iconPickerResolver = null;
}

function bindUiEvents() {
  window.addEventListener('resize', () => {
    renderCharts();
  });

  if (elements.settingsOpen) {
    elements.settingsOpen.addEventListener('click', () => {
      elements.settingsModal?.querySelector('.modal-panel')?.scrollTo(0, 0);
      openModal(elements.settingsModal);
    });
  }

  if (elements.quickAddButton) {
    elements.quickAddButton.addEventListener('click', () => {
      const subjects = state.data.subjects;
      if (subjects.length === 0) {
        openAddSubjectPopup();
      } else if (subjects.length === 1) {
        openAssessmentModal(subjects[0].id);
      } else if (elements.quickAddMenu?.hidden) {
        openQuickAddMenu();
      } else {
        closeQuickAddMenu();
      }
    });
  }

  if (elements.quickAddList) {
    elements.quickAddList.addEventListener('click', (event) => {
      const subjectId = event.target.closest('[data-quick-add-subject]')?.dataset.quickAddSubject;
      if (!subjectId) return;
      closeQuickAddMenu();
      openAssessmentModal(subjectId);
    });
    elements.quickAddList.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = [...elements.quickAddList.querySelectorAll('button')];
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      let next = index;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = items.length - 1;
      else if (event.key === 'ArrowDown') next = (index + 1) % items.length;
      else next = (index - 1 + items.length) % items.length;
      items[next].focus();
    });
  }

  document.addEventListener('click', (event) => {
    if (!elements.quickAdd?.contains(event.target)) closeQuickAddMenu();
    if (!event.target.closest('.more-menu')) {
      document.querySelectorAll('.more-menu-list:not([hidden])').forEach((menu) => {
        menu.hidden = true;
        menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
      });
    }
  });

  if (elements.settingsModal) {
    elements.settingsModal.addEventListener('click', (event) => {
      const actionTarget = event.target.closest('[data-action]');
      if (!actionTarget) return;
      if (actionTarget.dataset.action === 'close-settings') {
        closeModal(elements.settingsModal);
      }
    });
  }

  if (elements.confirmModal) {
    elements.confirmModal.addEventListener('click', (event) => {
      const actionTarget = event.target.closest('[data-action]');
      if (!actionTarget) return;
      if (actionTarget.dataset.action === 'close-confirm') {
        dismissConfirm(false);
      }
    });
  }

  if (elements.iconPickerModal) {
    elements.iconPickerModal.addEventListener('click', (event) => {
      const actionTarget = event.target.closest('[data-action]');
      if (!actionTarget) return;
      if (actionTarget.dataset.action === 'close-icon-picker') {
        dismissIconPicker(null);
      }
    });
  }

  if (elements.iconPickerForm) {
    elements.iconPickerForm.addEventListener('submit', (event) => {
      event.preventDefault();
      applyIconPickerSelection();
    });
  }

  if (elements.iconPickerInput) {
    elements.iconPickerInput.addEventListener('input', (event) => {
      const value = String(event.target.value || '');
      updateIconPickerPreview(value);
      if (!value || normalizeSubjectIcon(value)) {
        setIconPickerMessage('');
      }
    });
  }

  if (elements.iconPickerCancel) {
    elements.iconPickerCancel.addEventListener('click', () => {
      dismissIconPicker(null);
    });
  }

  document.addEventListener('keydown', (event) => {
    const carouselItem = event.target.closest?.('.icon-carousel-item');
    if (carouselItem && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      const track = carouselItem.closest('[data-role="icon-carousel-track"]');
      if (track) {
        const items = [...track.querySelectorAll('.icon-carousel-item')];
        const current = items.indexOf(carouselItem);
        let next = current;
        if (event.key === 'ArrowLeft') next = Math.max(0, current - 1);
        if (event.key === 'ArrowRight') next = Math.min(items.length - 1, current + 1);
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = items.length - 1;
        event.preventDefault();
        const target = items[next];
        if (target) {
          items.forEach((item) => {
            item.tabIndex = item === target ? 0 : -1;
          });
          target.focus();
        }
        return;
      }
    }
    if (event.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    const openMoreMenu = document.querySelector('.more-menu-list:not([hidden])');
    if (openMoreMenu) {
      openMoreMenu.hidden = true;
      const trigger = openMoreMenu.previousElementSibling;
      trigger?.setAttribute('aria-expanded', 'false');
      trigger?.focus();
      return;
    }
    if (elements.friendsModal?.classList.contains('is-open')) {
      if (typeof closeFriendsEditor === 'function') closeFriendsEditor();
      else closeModal(elements.friendsModal);
      return;
    }
    if (elements.quickAddMenu && !elements.quickAddMenu.hidden) {
      closeQuickAddMenu();
      elements.quickAddButton?.focus();
      return;
    }
    if (elements.confirmModal?.classList.contains('is-open')) {
      dismissConfirm(false);
      return;
    }
    if (elements.leaderboardPrivacyModal?.classList.contains('is-open')) {
      closeModal(elements.leaderboardPrivacyModal);
      return;
    }
    if (elements.iconPickerModal?.classList.contains('is-open')) {
      dismissIconPicker(null);
      return;
    }
    if (elements.authMenu?.classList.contains('is-open')) {
      closeAuthMenu();
      return;
    }
    if (elements.addSubjectModal?.classList.contains('is-open')) {
      closeAddSubjectPopup();
      return;
    }
    if (elements.subjectsOrderModal?.classList.contains('is-open')) {
      closeModal(elements.subjectsOrderModal);
      return;
    }
    if (elements.timetableClassModal?.classList.contains('is-open')) {
      closeTimetableClassModal();
      return;
    }
    if (elements.profileModal?.classList.contains('is-open')) {
      closeProfileEditor();
      return;
    }
    if (elements.settingsModal?.classList.contains('is-open')) {
      closeModal(elements.settingsModal);
      return;
    }
    if (elements.upcomingModal?.classList.contains('is-open')) {
      closeUpcomingModal();
      return;
    }
    const scheduleImportModal = document.getElementById('schedule-import-modal');
    if (scheduleImportModal?.classList.contains('is-open')) {
      closeModal(scheduleImportModal);
      return;
    }
    if (elements.editSubjectModal?.classList.contains('is-open')) {
      closeEditSubjectModal();
      return;
    }
    if (elements.assessmentModal?.classList.contains('is-open')) {
      closeAssessmentModal();
      return;
    }
    if (elements.subjectModal?.classList.contains('is-open')) {
      closeSubjectModal();
    }
  });
}
