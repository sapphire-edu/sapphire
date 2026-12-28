// Sapphire toasts: short, accessible feedback that never moves the page. Uses the app's Lucide
// font and theme tokens, lives in the top layer so it clears dialogs, and stacks above phone nav.
(function () {
  const TYPES = new Set(['success', 'info', 'warning', 'error', 'loading']);
  const ICONS = {
    success: 'circle-check',
    info: 'info',
    warning: 'triangle-alert',
    error: 'circle-x',
    loading: 'loader-circle',
  };
  const DURATIONS = { success: 3200, info: 3600, warning: 5200, error: 6200, loading: 0 };
  const MAX_VISIBLE = 4;
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

  let viewport = null;
  let sequence = 0;
  const entries = new Map();

  function topDialog() {
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    return dialogs.at(-1) || null;
  }

  function placeViewport() {
    if (!viewport) return;
    const target = topDialog() || document.body;
    if (viewport.parentElement !== target) target.appendChild(viewport);
  }

  function ensureViewport() {
    if (!viewport) {
      viewport = document.createElement('div');
      viewport.className = 's-toast-viewport';
      viewport.setAttribute('popover', 'manual');
      viewport.setAttribute('role', 'region');
      viewport.setAttribute('aria-label', 'Notifications');
      document.addEventListener('toggle', (event) => {
        if (!(event.target instanceof HTMLDialogElement)) return;
        placeViewport();
        syncViewport();
      }, true);
    }
    placeViewport();
    return viewport;
  }

  function syncViewport() {
    if (!viewport) return;
    placeViewport();
    const hasChildren = viewport.children.length > 0;
    if (hasChildren) {
      if (typeof viewport.showPopover === 'function' && !viewport.matches(':popover-open')) {
        try {
          viewport.showPopover();
        } catch (_) {}
      }
    } else if (viewport.matches(':popover-open')) {
      try {
        viewport.hidePopover();
      } catch (_) {}
    }
  }

  function normalizeType(type) {
    return TYPES.has(type) ? type : 'info';
  }

  function defaultDuration(type, hasAction) {
    const base = DURATIONS[type] ?? DURATIONS.info;
    return hasAction && base ? Math.max(base, 6500) : base;
  }

  function buildToast(options) {
    const type = normalizeType(options.type);
    const element = document.createElement('div');
    element.className = 's-toast';
    element.dataset.type = type;
    element.dataset.toastId = options.id;

    const icon = document.createElement('span');
    icon.className = 's-toast-icon';
    icon.innerHTML = `<i class="ph lu lu-${ICONS[type]}" aria-hidden="true"></i>`;

    const body = document.createElement('div');
    body.className = 's-toast-body';
    const title = document.createElement('div');
    title.className = 's-toast-title';
    const description = document.createElement('div');
    description.className = 's-toast-description';
    body.append(title, description);

    const actions = document.createElement('div');
    actions.className = 's-toast-actions';

    element.append(icon, body, actions);
    return { element, icon, body, title, description, actions };
  }

  function renderEntry(entry) {
    const { element, icon, title, description, actions, options } = entry;
    const type = normalizeType(options.type);
    element.dataset.type = type;
    element.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status');
    element.setAttribute('aria-atomic', 'true');
    icon.innerHTML = `<i class="ph lu lu-${ICONS[type]}" aria-hidden="true"></i>`;
    title.textContent = options.title || '';
    title.hidden = !options.title;
    description.textContent = options.description || '';
    description.hidden = !options.description;
    const hasBody = Boolean(options.title || options.description);
    if (!hasBody) {
      title.textContent = type === 'loading' ? 'Loading…' : 'Done';
      title.hidden = false;
    }
    actions.replaceChildren();
    if (options.action && options.action.label) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 's-toast-action';
      button.textContent = options.action.label;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        try {
          options.action.onClick?.();
        } finally {
          if (options.action.dismiss !== false) dismiss(options.id);
        }
      });
      actions.append(button);
    }
    if (options.dismissible !== false) {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 's-toast-close';
      close.setAttribute('aria-label', `Dismiss notification: ${options.title || 'update'}`);
      close.innerHTML = '<i class="ph lu lu-x" aria-hidden="true"></i>';
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        dismiss(options.id);
      });
      actions.append(close);
    }
    actions.hidden = !actions.childElementCount;
  }

  function clearTimer(entry) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  function pauseTimer(entry) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
      entry.remaining = Math.max(0, entry.expiresAt - Date.now());
    }
  }

  function resumeTimer(entry) {
    if (entry.options.duration === 0 || entry.element.classList.contains('is-leaving')) return;
    if (entry.element.matches(':hover') || entry.element.contains(document.activeElement)) return;
    clearTimer(entry);
    const remaining = entry.remaining ?? entry.options.duration;
    if (remaining <= 0) {
      dismiss(entry.options.id);
      return;
    }
    entry.expiresAt = Date.now() + remaining;
    entry.timer = setTimeout(() => dismiss(entry.options.id), remaining);
  }

  function armTimer(entry) {
    clearTimer(entry);
    const duration = entry.options.duration;
    entry.remaining = duration;
    if (!duration) return;
    entry.expiresAt = Date.now() + duration;
    entry.timer = setTimeout(() => dismiss(entry.options.id), duration);
  }

  function bindInteractions(entry) {
    const element = entry.element;
    element.addEventListener('pointerenter', () => pauseTimer(entry));
    element.addEventListener('pointerleave', () => resumeTimer(entry));
    element.addEventListener('focusin', () => pauseTimer(entry));
    element.addEventListener('focusout', () => {
      requestAnimationFrame(() => resumeTimer(entry));
    });
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        dismiss(entry.options.id);
      }
    });

    let drag = null;
    element.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target.closest('button')) return;
      drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, dx: 0, active: false, startTime: performance.now() };
    });
    element.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.active) {
        if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        drag.active = true;
        pauseTimer(entry);
        element.style.transition = 'none';
        try {
          element.setPointerCapture(event.pointerId);
        } catch (_) {}
      }
      drag.dx = dx;
      element.dataset.dragging = 'true';
      element.style.transform = `translateX(${dx}px)`;
      element.style.opacity = String(1 - Math.min(Math.abs(dx) / 260, 0.55));
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const current = drag;
      drag = null;
      if (!current.active) return;
      const elapsed = Math.max(1, performance.now() - current.startTime);
      const velocity = Math.abs(current.dx) / elapsed;
      element.removeAttribute('data-dragging');
      element.style.transition = '';
      if (Math.abs(current.dx) > 76 || velocity > 0.45) {
        dismiss(entry.options.id, { direction: current.dx >= 0 ? 1 : -1 });
        return;
      }
      element.style.transform = '';
      element.style.opacity = '';
      resumeTimer(entry);
    };
    element.addEventListener('pointerup', endDrag);
    element.addEventListener('pointercancel', endDrag);
  }

  function removeElement(id) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    clearTimer(entry);
    entry.element.remove();
    syncViewport();
  }

  function dismiss(id, { immediate = false, direction = 1 } = {}) {
    const entry = entries.get(id);
    if (!entry) return;
    const hadFocus = entry.element.contains(document.activeElement);
    clearTimer(entry);
    if (hadFocus) {
      const remaining = [...entries.values()].find((other) => other.options.id !== id);
      remaining?.element.querySelector('.s-toast-close')?.focus({ preventScroll: true });
    }
    const instant = immediate || REDUCED_MOTION.matches;
    if (instant) {
      removeElement(id);
      return;
    }
    entries.delete(id);
    entry.element.classList.add('is-leaving');
    entry.element.style.setProperty('--s-toast-leave-x', `${direction * 110}%`);
    setTimeout(() => {
      entry.element.remove();
      syncViewport();
    }, 220);
  }

  function pruneOverflow() {
    while (viewport && viewport.children.length >= MAX_VISIBLE) {
      const oldest = [...entries.values()].find((entry) => entry.element.isConnected && !entry.element.classList.contains('is-leaving'));
      if (!oldest) break;
      dismiss(oldest.options.id, { immediate: true });
    }
  }

  function add(options = {}) {
    const type = normalizeType(options.type);
    const hasAction = Boolean(options.action?.label);
    const id = options.id || `toast-${++sequence}`;
    const duration = options.duration !== undefined ? Math.max(0, Number(options.duration) || 0) : defaultDuration(type, hasAction);
    const finalOptions = { ...options, id, type, duration };

    if (entries.has(id)) return update(id, finalOptions);

    ensureViewport();
    pruneOverflow();
    const parts = buildToast(finalOptions);
    const entry = { ...parts, options: finalOptions, timer: null, remaining: duration, expiresAt: 0 };
    entries.set(id, entry);
    renderEntry(entry);
    bindInteractions(entry);
    viewport.appendChild(entry.element);
    syncViewport();
    armTimer(entry);
    return id;
  }

  function update(id, patch = {}) {
    const existing = entries.get(id);
    if (!existing) return add({ ...patch, id });
    const nextType = normalizeType(patch.type ?? existing.options.type);
    const nextAction = patch.action !== undefined ? patch.action : existing.options.action;
    const nextOptions = {
      ...existing.options,
      ...patch,
      id,
      type: nextType,
      duration: patch.duration !== undefined
        ? Math.max(0, Number(patch.duration) || 0)
        : defaultDuration(nextType, Boolean(nextAction?.label)),
    };
    existing.options = nextOptions;
    existing.element.classList.remove('is-leaving');
    renderEntry(existing);
    armTimer(existing);
    return id;
  }

  function progress(id, loadingTitle, options = {}) {
    const toastId = id || `progress-${++sequence}`;
    const delay = options.delay ?? 180;
    let settled = false;
    let shown = false;
    const timer = setTimeout(() => {
      if (settled) return;
      shown = true;
      add({
        id: toastId,
        type: 'loading',
        title: loadingTitle,
        description: options.description,
        dismissible: options.dismissible ?? false,
        duration: 0,
      });
    }, Math.max(0, delay));

    const settle = (type, title, patch = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const payload = typeof patch === 'function' ? patch() : patch;
      const next = {
        id: toastId,
        type,
        title: typeof title === 'function' ? title() : title,
        ...payload,
      };
      if (shown || entries.has(toastId)) update(toastId, next);
      else add(next);
    };

    return {
      success(title, patch) { settle('success', title, patch); },
      error(title, patch) { settle('error', title, patch); },
      info(title, patch) { settle('info', title, patch); },
      warning(title, patch) { settle('warning', title, patch); },
      dismiss() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (shown || entries.has(toastId)) dismiss(toastId);
      },
      update(title, patch = {}) {
        if (settled) return;
        if (!shown) {
          shown = true;
          clearTimeout(timer);
        }
        update(toastId, { ...patch, type: patch.type || 'loading', title, duration: 0 });
      },
    };
  }

  function promise(task, options = {}) {
    const tracker = progress(options.id, typeof options.loading === 'string' ? options.loading : options.loading?.title || 'Working…', {
      delay: options.delay,
      description: options.loading?.description,
    });
    Promise.resolve(task).then(
      (value) => {
        if (options.success === false) return tracker.dismiss();
        const next = typeof options.success === 'function' ? options.success(value) : options.success;
        if (typeof next === 'string') tracker.success(next, typeof options.success === 'object' ? options.success : {});
        else tracker.success(next?.title || 'Done', next || {});
      },
      (error) => {
        const next = typeof options.error === 'function' ? options.error(error) : options.error;
        if (typeof next === 'string') tracker.error(next);
        else tracker.error(next?.title || 'Something went wrong', next || {});
      }
    );
    return task;
  }

  const api = {
    add,
    update,
    dismiss,
    dismissAll() {
      for (const id of [...entries.keys()]) dismiss(id, { immediate: true });
    },
    progress,
    promise,
    success(title, options = {}) { return add({ ...options, type: 'success', title }); },
    info(title, options = {}) { return add({ ...options, type: 'info', title }); },
    warning(title, options = {}) { return add({ ...options, type: 'warning', title }); },
    error(title, options = {}) { return add({ ...options, type: 'error', title }); },
    loading(title, options = {}) { return add({ ...options, type: 'loading', title, duration: options.duration ?? 0 }); },
  };

  window.SapphireToast = api;
  window.toast = api;
})();
