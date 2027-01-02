const classReveal = (() => {
  let root, timer, data, busy, editing, people, details;
  let subjects, selected;
  const icon = name => iconHtml(`lucide:${name}`, '');
  const button = (key, label, pressed, extra = '') =>
    `<button type="button" data-cr="${key}" ${pressed == null ? '' : `aria-pressed="${pressed}"`} ${extra}>${label}</button>`;
  const name = friend => friend.name || `@${friend.username}`;
  const face = friend => `<span class="cr-face" aria-hidden="true" style="--tone:${hashString(friend.username) % 360}">${escapeHtml(usernameInitials(name(friend)))}</span>`;
  const shared = () => data.courses.filter(c => c.id);
  const heading = (text, count) => `<h4>${text} <span>${count}</span></h4>`;
  const status = { same: 'In your class', different: 'Different class', possible: 'Possible match', none: 'No shared result' };
  const symbol = { different: icon('split'), possible: icon('circle-help'), none: '–' };

  function courseLabel(c) {
    return `<span class="cr-label" style="--subject:${c.color}"><span>${escapeHtml(c.label)}
      ${c.course.code ? `<small>${escapeHtml(c.course.code)}</small>` : ''}</span></span>`;
  }

  function setup() {
    const active = shared().length;
    return `<form class="cr-setup">
      <h3>${active ? 'Class sharing' : 'Who’s in your class?'}</h3>
      <p>${active ? '' : 'Sharing is off. '}Only friends who also share a subject you choose can compare classes. They won’t see your timetable, rooms or teachers.</p>
      ${data.courses.length ? `
      ${friends.friends.length ? `<details class="cr-exclusions"><summary>${icon('school')} Different school ${icon('chevron-down')}</summary>
        <p>We assume you go to the same school. Select friends at other schools to turn off comparisons for both of you.</p>
        ${friends.friends.map(f => `<label class="cr-choice">${face(f)}<span>${escapeHtml(name(f))}<small>@${escapeHtml(f.username)}</small></span>
          <input type="checkbox" name="excluded" value="${escapeAttr(f.friendship)}" ${data.excluded.includes(f.friendship) ? 'checked' : ''}></label>`).join('')}</details>` : ''}
      ${heading('Choose subjects', data.year)}
      ${data.courses.map((c,i) => `<label class="cr-choice">${courseLabel(c)}<input type="checkbox" name="course" value="${i}" ${c.id ? 'checked' : ''}></label>`).join('')}
      <p>Sharing ends when your timetable or school year changes.</p>
      <div class="cr-actions">${active ? button('cancel','Cancel') : ''}
        <button type="submit" class="primary-button" ${active ? '' : 'disabled'}>${active ? 'Save changes' : 'Share selected'}</button></div>`
        : `<p>Import and sync your ${data.year} timetable to choose subjects.</p>`}
      ${active ? button('off','Stop sharing all classes') : ''}
    </form>`;
  }

  function match(c, f) {
    return data.byPair.get(`${c.id}:${f.friendship}`);
  }

  function detail(c, f) {
    const pair = match(c, f);
    const kind = pair?.kind || 'none';
    const action = pair?.confirmed ? 'Undo confirmation' : 'Confirm same class';
    return `<div class="cr-detail">${courseLabel(c)}
      <span class="cr-status cr-${kind}"><span>${symbol[kind] || icon('check')}</span>${status[kind]}</span>
      ${kind === 'possible' || pair?.confirmed ? `<p>${kind === 'possible' ? 'Both of you need to confirm. ' : ''}${button(`confirm:${data.matches.indexOf(pair)}`, action)}</p>` : ''}
    </div>`;
  }

  function reveal(courses, friends) {
    const chosen = courses.filter(c => subjects.has(c.id));
    const has = (f, kind) => chosen.some(c => match(c,f)?.kind === kind);
    const groups = [[], [], [], []];
    for (const f of friends) {
      if (chosen.every(c => match(c,f)?.kind === 'same')) groups[0].push(f);
      else if (has(f,'same')) groups[1].push(f);
      else if (has(f,'possible')) groups[2].push(f);
      else if (has(f,'different')) groups[3].push(f);
    }
    const titles = [chosen.length > 1 ? `In all ${chosen.length} classes` : 'In your class', 'Some classes together', 'Possible match', 'Different class'];
    return `<div class="cr-chips">${courses.map((c,i) => {
      const duplicate = courses.some(other => other !== c && other.course.subject === c.course.subject);
      return button(`subject:${i}`,courseLabel(c) + (subjects.has(c.id) ? icon('check') : ''),subjects.has(c.id), duplicate ? 'class="cr-duplicate"' : '');
    }).join('')}</div>
      ${courses.length > 1 ? '<p>Select more subjects to find friends in every class.</p>' : ''}
      ${groups.map((group,i) => !group.length && i ? '' : heading(titles[i],group.length) +
        (group.map(f => {
          const open = details === f.friendship;
          const count = chosen.filter(c => match(c,f)?.kind === 'same').length;
          const meta = chosen.length === 1 ? `@${escapeHtml(f.username)}` : `${count} of ${chosen.length} together`;
          return `<div class="cr-person">${button(`row:${friends.indexOf(f)}`,
            `${face(f)}<span>${escapeHtml(name(f))}<small>${meta}</small></span>${i > 1 ? symbol[i === 2 ? 'possible' : 'different'] : ''}${icon(open ? 'chevron-up' : 'chevron-down')}`,null,`aria-expanded="${open}"`)}
            ${open ? chosen.map(c => detail(c,f)).join('') : ''}</div>`;
        }).join('') || '<p>No confirmed classmates yet.</p>')).join('')}`;
  }

  function compare(courses, friends) {
    const columns = friends.filter(f => selected.has(f.friendship));
    const rows = [[],[]];
    for (const c of courses) {
      rows[columns.every(f => match(c,f)?.kind === 'same') ? 0 : 1].push(c);
    }
    return `<div class="cr-strip">${friends.map((f,i) => {
      const available = courses.some(c => match(c,f));
      return button(`friend:${i}`,`${face(f)}<span>${escapeHtml(name(f).split(' ')[0])}</span>`,
        selected.has(f.friendship),`aria-label="${escapeAttr(name(f))} @${escapeAttr(f.username)}${available ? '' : ', no shared subjects yet'}" ${available ? '' : 'disabled'}`);
    }).join('')}</div>
      ${!friends.length ? '<p>Add friends to compare classes.</p>' : friends.some(f => !courses.some(c => match(c,f)))
        ? '<p>Dimmed friends have no shared subjects yet.</p>' : ''}
    ${columns.length ? `<div class="cr-key">${icon('split')} Different class ${icon('circle-help')} Possible <span>–</span> No result</div>
      <div class="cr-grid"><table><thead><tr><th>Subject</th>${columns.map(f => `<th scope="col" title="@${escapeAttr(f.username)}">${face(f)}<span>${escapeHtml(name(f))}</span></th>`).join('')}</tr></thead>
      ${rows.map((list,index) => `<tbody><tr><th colspan="${columns.length+1}">${heading(index ? 'Other subjects' : columns.length === 1 ? 'Together' : 'Everyone together',list.length)}</th></tr>
        ${list.map(c => `<tr><th scope="row">${courseLabel(c)}</th>${columns.map(f => {
          const kind = match(c,f)?.kind || 'none';
          const key = `${courses.indexOf(c)}:${friends.indexOf(f)}`;
          const label = `${name(f)}, ${c.label}: ${status[kind]}`;
          return `<td>${button(`cell:${key}`, symbol[kind] || face(f),null,`aria-label="${escapeAttr(label)}" title="${escapeAttr(label)}" aria-expanded="${details===key}"`)}</td>`;
        }).join('')}</tr>`).join('')}</tbody>`).join('')}</table></div>` : '<p>Select friends above to see which classes you’re in together.</p>'}`;
  }

  function render() {
    const focus = document.activeElement?.dataset.cr;
    const courses = shared();
    const list = friends.friends;
    const scroll = ['.cr-strip','.cr-grid'].map(sel => root.querySelector(sel));
    const selectedCell = people && details ? details.split(':').map(Number) : [];
    const [course, friend] = [courses[selectedCell[0]], list[selectedCell[1]]];
    root.innerHTML = editing || !courses.length ? setup() : `
      <div class="cr-head"><h3>Class Reveal</h3>${button('edit',`${icon('sliders-horizontal')} Sharing · ${courses.length}`)}</div>
      <div class="cr-switch">${button('subjects',`${icon('book-open')} By class`,!people)}${button('people',`${icon('users')} By friend`,people)}</div>
      ${people ? compare(courses,list) : reveal(courses,list)}
      ${course && friend ? `<section class="cr-info"><strong>${escapeHtml(name(friend))}</strong>${detail(course,friend)}</section>` : ''}`;
    scroll.forEach(el => {
      const next = el && root.querySelector(`.${el.className}`);
      next?.scrollTo(el.scrollLeft, el.scrollTop);
    });
    if (focus) root.querySelector(`[data-cr="${CSS.escape(focus)}"]`)?.focus({preventScroll:true});
  }

  async function load(write) {
    if (busy) return;
    const panel = root;
    busy = true;
    clearTimeout(timer);
    panel.setAttribute('aria-busy','true');
    try {
      if (write) await write();
      if (panel !== root) return;
      const next = await backend.friends.classes();
      if (panel !== root) return;
      if (write) editing = false;
      if (!write && editing) return;
      if (!write && data && JSON.stringify(next) === data.snapshot) return;
      data = next;
      data.snapshot = JSON.stringify(next);
      data.byPair = new Map();
      for (const pair of data.matches) {
        const key = `${pair.mine}:${pair.friendship}`;
        const prior = data.byPair.get(key);
        if (!prior || prior.kind === 'different' || pair.kind === 'same') data.byPair.set(key,pair);
      }
      data.courses.forEach(c => {
        c.color = safeColor(getTimetableLessonBaseColor({subject:c.label,classCode:c.course.code}));
      });
      subjects = new Set(shared().filter(c => subjects.has(c.id)).map(c => c.id));
      if (!subjects.size && shared().length) subjects.add(shared()[0].id);
      selected = new Set([...selected].filter(id => data.matches.some(m => m.friendship === id)));
      details = null;
      render();
    } catch {
      if (panel !== root) return;
      data = null;
      panel.innerHTML = `<p role="alert">${write ? 'Couldn’t verify the change. Check your sharing settings.' : 'Couldn’t load classes.'}</p>${button('retry','Refresh')}`;
    } finally {
      if (panel === root) {
        busy = false;
        panel.removeAttribute('aria-busy');
        if (data && !editing && shared().length) timer = setTimeout(() => load(), 30000);
      }
    }
  }

  function save(courses, excluded = data.excluded) {
    load(() => backend.friends.shareClasses({courses, excluded, year:data.year, revision:data.revision}));
  }

  function click(event) {
    const key = event.target.closest('[data-cr]')?.dataset.cr;
    if (!key || busy) return;
    const [action,index,person] = key.split(':');
    const last = details;
    details = null;
    if (action === 'retry') return load();
    if (action === 'edit') { clearTimeout(timer); editing = true; }
    if (action === 'cancel') { editing = false; render(); return load(); }
    if (action === 'off') return save([]);
    if (action === 'confirm') {
      const {friendship,mine,theirs,confirmed} = data.matches[index];
      return load(() => backend.friends.confirmClass({friendship,mine,theirs,confirm:!confirmed}));
    }
    if (action === 'people' || action === 'subjects') people = action === 'people';
    if (action === 'friend' || action === 'subject') {
      const set = action === 'friend' ? selected : subjects;
      const id = action === 'friend' ? friends.friends[index].friendship : shared()[index].id;
      if (!set.has(id)) set.add(id);
      else if (people || set.size > 1) set.delete(id);
    }
    if (action === 'row' || action === 'cell') {
      const id = action === 'row' ? friends.friends[index].friendship : `${index}:${person}`;
      details = id === last ? null : id;
    }
    render();
    if (action === 'cell' && details) root.querySelector('.cr-info')?.scrollIntoView({block:'nearest'});
  }

  function open() {
    if (!elements.friendsModal.classList.contains('is-open')) return;
    if (root) {
      if (data && !editing && shared().length) { details = null; render(); }
      return;
    }
    root = document.createElement('section');
    root.className = 'cr';
    root.innerHTML = '<p>Loading classes…</p>';
    elements.friendsList.replaceChildren(root);
    root.onclick = click;
    root.onchange = () => {
      root.querySelector('[type=submit]').disabled = !root.querySelector('[name=course]:checked') && !shared().length;
    };
    root.onsubmit = event => {
      event.preventDefault();
      const form = new FormData(event.target);
      const excluded = data.excluded.filter(id => !root.querySelector(`[name=excluded][value="${CSS.escape(id)}"]`));
      save(form.getAll('course').map(i => data.courses[i].course),excluded.concat(form.getAll('excluded')));
    };
    busy = editing = people = false;
    subjects = new Set();
    selected = new Set();
    load();
  }

  function close() {
    clearTimeout(timer);
    root?.remove();
    root = data = null;
  }
  return {open,close};
})();
