(() => {
  const menu = document.createElement('div');
  menu.id = 'choice-list';
  menu.popover = 'manual';
  menu.role = 'listbox';
  const triggers = new WeakMap();
  let anchor, options, active, prefix = '', typedAt = 0;

  function close() {
    if (!anchor) return;
    anchor.setAttribute('aria-expanded', 'false');
    anchor.removeAttribute('aria-activedescendant');
    anchor.removeAttribute('aria-controls');
    anchor = null;
    menu.hidePopover();
    menu.remove();
    menu.replaceChildren();
  }

  function move(index) {
    menu.children[active]?.classList.remove('highlight');
    active = index;
    const row = menu.children[index];
    if (!row) return;
    row.classList.add('highlight');
    anchor.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }

  function choose(index) {
    const option = options[index];
    if (!option || option.disabled) return;
    const field = anchor.matches('input') ? anchor : option.closest('select');
    close();
    if (!field || field.value === option.value) return;
    field.value = option.value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    sync(field);
  }

  function open(control, source) {
    close();
    prefix = '';
    const free = control.matches('input');
    const query = free ? control.value.trim().toLowerCase() : '';
    options = [...source.options].filter(o => !o.hidden && !o.disabled && (o.label || o.value).toLowerCase().includes(query));
    if (!options.length) return;
    anchor = control;
    control.setAttribute('aria-expanded', 'true');
    control.setAttribute('aria-controls', menu.id);
    menu.setAttribute('aria-label', control.getAttribute('aria-label') || 'Suggestions');
    options.forEach((option, i) => {
      const row = document.createElement('div');
      row.role = 'option';
      row.id = `choice-${i}`;
      row.textContent = option.label || option.value;
      row.setAttribute('aria-selected', String(free ? option.value === control.value : option.selected));
      row.onclick = () => choose(i);
      menu.append(row);
    });
    (control.closest('dialog,[popover]') || document.body).append(menu);
    const rect = control.getBoundingClientRect();
    const width = Math.min(innerWidth - 20, Math.max(190, rect.width));
    const nav = document.getElementById('phone-nav');
    const navTop = control.closest('dialog') || !nav?.getClientRects().length ? innerHeight : Math.min(innerHeight, nav.getBoundingClientRect().top);
    const below = navTop - rect.bottom - 5;
    const above = below < Math.min(260, options.length * 44 + 24) && rect.top > Math.max(0, below);
    Object.assign(menu.style, {
      width: `${width}px`, left: `${Math.max(10, Math.min(rect.left, innerWidth - width - 10))}px`,
      maxHeight: `${Math.min(300, Math.max(0, above ? rect.top - 10 : below))}px`,
      top: above ? 'auto' : `${rect.bottom + 5}px`,
      bottom: above ? `${innerHeight - rect.top + 5}px` : 'auto',
    });
    menu.showPopover();
    active = -1;
    if (!free) move(Math.max(0, options.indexOf(source.selectedOptions[0])));
  }

  function navigate(event, source) {
    const { key, currentTarget: control } = event;
    if (event.ctrlKey || event.metaKey || event.isComposing) return;
    const free = control.matches('input');
    const expanded = anchor === control;
    if (key === 'Tab') return close();
    if (key === 'Escape' && expanded) {
      event.preventDefault();
      event.stopPropagation();
      return close();
    }
    const arrow = key === 'ArrowDown' || key === 'ArrowUp';
    const confirm = key === 'Enter' || (!free && key === ' ');
    if (free && !arrow && !(confirm && expanded && active >= 0)) return;
    if (!arrow && !confirm && !['Home', 'End'].includes(key) && key.length !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    if (!expanded) open(control, source);
    if (!anchor) return;
    if (confirm) return expanded && choose(active);
    if (key === 'Home') return move(0);
    if (key === 'End') return move(options.length - 1);
    if (arrow) return move(Math.max(0, Math.min(options.length - 1, active + (key === 'ArrowDown' ? 1 : -1))));
    const now = performance.now();
    prefix = (now - typedAt < 650 && expanded ? prefix : '') + key.toLowerCase();
    typedAt = now;
    const match = options.findIndex(o => o.label.toLowerCase().startsWith(prefix));
    if (match >= 0) move(match);
  }

  function sync(field) {
    const button = triggers.get(field);
    if (!button || field === button) return;
    button.disabled = field.disabled;
    button.hidden = field.hidden;
    const text = field.selectedOptions[0]?.label || 'Choose';
    if (button.firstChild.textContent !== text) button.firstChild.textContent = text;
    button.setAttribute('aria-required', String(field.required));
    button.setAttribute('aria-invalid', String(field.matches(':user-invalid')));
  }

  function enhance(field) {
    if (triggers.has(field)) return sync(field);
    const free = field.matches('input');
    const source = free ? field.list : field;
    if (!source) return;
    const control = free ? field : document.createElement('button');
    triggers.set(field, control);
    if (free) {
      field.removeAttribute('list');
      field.autocomplete = 'off';
      field.setAttribute('aria-autocomplete', 'list');
      field.addEventListener('input', e => { if (e.isTrusted) open(control, source); });
    } else {
      control.type = 'button';
      control.className = 'choice-button';
      control.innerHTML = '<span></span><i class="lu lu-chevrons-up-down" aria-hidden="true"></i>';
      const label = field.labels[0];
      control.setAttribute('aria-label', field.getAttribute('aria-label') ||
        label?.querySelector(':scope > span')?.textContent || label?.firstChild.textContent.trim() || field.name);
      field.after(control);
      field.tabIndex = -1;
      field.classList.add('choice-source');
      field.setAttribute('aria-hidden', 'true');
      field.addEventListener('focus', () => control.focus());
      field.addEventListener('click', e => { e.preventDefault(); control.click(); });
      field.addEventListener('change', () => sync(field));
      field.addEventListener('invalid', e => {
        e.preventDefault();
        control.setAttribute('aria-invalid', 'true');
        control.focus();
      });
      sync(field);
    }
    control.role = 'combobox';
    control.setAttribute('aria-haspopup', 'listbox');
    control.setAttribute('aria-expanded', 'false');
    control.addEventListener('click', () => {
      if (!free) control.focus({ preventScroll: true });
      if (anchor === control && !free) close();
      else open(control, source);
    });
    control.addEventListener('keydown', e => navigate(e, source));
    control.addEventListener('blur', () => { if (anchor === control) close(); });
  }

  menu.onmousedown = e => e.preventDefault();
  document.addEventListener('pointerdown', e => {
    if (!menu.contains(e.target) && !anchor?.contains(e.target)) close();
  }, true);
  window.addEventListener('scroll', e => { if (e.target !== menu) close(); }, true);
  window.addEventListener('resize', close);
  document.addEventListener('reset', e => queueMicrotask(() => e.target.querySelectorAll('select').forEach(sync)));
  const selector = 'select,input[list]';
  document.querySelectorAll(selector).forEach(enhance);
  new MutationObserver(records => {
    if (anchor && !anchor.getClientRects().length) close();
    for (const { target, addedNodes, attributeName } of records) {
      if (attributeName === 'aria-hidden' && target.matches('.modal.is-open')) target.querySelectorAll('select').forEach(sync);
      if (target.matches?.('select')) {
        if (anchor === triggers.get(target)) close();
        sync(target);
      }
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(selector)) enhance(node);
        node.querySelectorAll(selector).forEach(enhance);
      }
    }
  }).observe(document.body, { subtree: true, childList: true, attributeFilter: ['disabled', 'hidden', 'required', 'aria-hidden'] });
})();
