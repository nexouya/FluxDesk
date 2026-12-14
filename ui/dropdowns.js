/* Keep real select controls for form values, focus, labels and change events.
   A system select popup is sized outside WebView2. Mount the list in the
   owning modal's top layer, outside its scrolling form, instead. */
(() => {
  'use strict';
  let current;
  const picker = target => target instanceof HTMLSelectElement &&
    target.closest('dialog[open]') && !target.multiple && target.size <= 1 && !target.matches(':disabled');
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));

  function close() {
    if (!current) return;
    const {field, list, resized, changed, suppressed} = current;
    current = null;
    resized.disconnect();
    changed.disconnect();
    list.remove();
    for (const option of suppressed) option.removeAttribute('aria-hidden');
    for (const attr of ['aria-expanded', 'aria-controls', 'aria-activedescendant']) field.removeAttribute(attr);
  }

  function commit(row) {
    if (!current?.rows.includes(row)) return;
    const {field} = current;
    const index = Number(row.dataset.index);
    close();
    if (index === field.selectedIndex) return;
    field.selectedIndex = index;
    for (const name of ['input','change']) field.dispatchEvent(new Event(name, {bubbles:true}));
  }

  function highlight(row) {
    if (!current || !row) return;
    const {field, list, active} = current;
    active?.classList.remove('is-active');
    current.active = row;
    row.classList.add('is-active');
    field.setAttribute('aria-activedescendant', row.id);
    // scrollIntoView would also scroll the surrounding form.
    const top = row.offsetTop - 4, bottom = row.offsetTop + row.offsetHeight + 4;
    if (bottom - top >= list.clientHeight || top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }

  function place() {
    if (!current) return;
    const {field, dialog, list, scroller} = current;
    if (!field.isConnected || !picker(field) || !field.getClientRects().length) return close();
    const r = field.getBoundingClientRect(), box = dialog.getBoundingClientRect();
    const clip = scroller.getBoundingClientRect(), view = window.visualViewport;
    const vx = view?.offsetLeft ?? 0, vy = view?.offsetTop ?? 0;
    const right = vx + (view?.width ?? innerWidth), bottom = vy + (view?.height ?? innerHeight);
    if (r.bottom <= Math.max(vy,clip.top) || r.top >= Math.min(bottom,clip.bottom) ||
        r.right <= Math.max(vx,clip.left) || r.left >= Math.min(right,clip.right)) return close();

    // Convert visual rects to coordinates inside the animated dialog's border.
    const sx = box.width / dialog.offsetWidth, sy = box.height / dialog.offsetHeight;
    const x = v => (v - box.left) / sx - dialog.clientLeft;
    const y = v => (v - box.top) / sy - dialog.clientTop;
    const minX = Math.max(x(vx), 0) + 8, maxX = Math.min(x(right), dialog.clientWidth) - 8;
    const minY = Math.max(y(vy), 0) + 8, maxY = Math.min(y(bottom), dialog.clientHeight) - 8;
    const above = y(r.top) - minY - 4, below = maxY - y(r.bottom) - 4;
    const width = Math.min(r.width / sx, maxX - minX);
    const space = Math.floor(Math.max(above, below));
    if (space < 30 || width < 32) return close();
    const left = list.dir === 'rtl' ? x(r.right) - width : x(r.left);
    list.style.left = clamp(left, minX, maxX - width) + 'px';
    list.style.width = width + 'px';
    list.style.maxHeight = Math.min(space, 320) + 'px';
    const h = list.offsetHeight;
    const top = h <= below ? y(r.bottom) + 4 : y(r.top) - h - 4;
    list.style.top = clamp(top, minY, maxY - h) + 'px';
    list.dataset.side = h <= below ? 'below' : 'above';
    highlight(current.active);
  }

  function open(field) {
    close();
    field.focus({preventScroll:true});
    const dialog = field.closest('dialog');
    const list = document.createElement('div');
    list.className = 'fd-picker';
    list.id = 'fd-picker';
    list.dir = getComputedStyle(field).direction;
    list.setAttribute('role', 'listbox');
    const label = field.getAttribute('aria-label') || field.labels?.[0]?.querySelector('span')?.textContent || field.name;
    if (label) list.setAttribute('aria-label', label);
    const rows = [];
    let selected;
    for (const option of field.options) {
      if (option.hidden || option.closest('optgroup[hidden]')) continue;
      const row = document.createElement('div'), text = document.createElement('bdi');
      row.id = 'fd-option-' + option.index;
      row.dataset.index = option.index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option.selected));
      if (option.matches(':disabled')) row.setAttribute('aria-disabled', 'true');
      else {
        rows.push(row);
        if (option.selected) selected = row;
      }
      text.textContent = option.label;
      row.append(text);
      list.append(row);
    }
    if (!rows.length) return;
    // Screen readers should encounter each choice once, not also in the
    // unexpanded native menu. Restore those descendants as soon as we close.
    const suppressed = Array.from(field.options).filter(o=>!o.hasAttribute('aria-hidden'));
    for (const option of suppressed) option.setAttribute('aria-hidden','true');
    dialog.append(list);
    field.setAttribute('aria-controls', list.id);
    field.setAttribute('aria-expanded', 'true');
    const resized = new ResizeObserver(place);
    const changed = new MutationObserver(close);
    current = {field, list, dialog, rows, suppressed, active:selected || rows[0],
      scroller:field.closest('.fd-body,.at-side') || dialog, resized, changed, prefix:'', time:0};
    resized.observe(field);
    resized.observe(dialog);
    resized.observe(current.scroller);
    changed.observe(field, {attributes:true, attributeFilter:['disabled','hidden','multiple','size','label'],
      childList:true, subtree:true, characterData:true});
    place();
  }

  // Prevent the native menu on press. Toggle on click, so tapping a label
  // works too, and touch scrolling over the closed control doesn't open it.
  document.addEventListener('mousedown', e => {
    if (e.button === 0 && (picker(e.target) || current?.list.contains(e.target))) e.preventDefault();
  }, true);
  document.addEventListener('pointerdown', e => {
    if (current && e.target !== current.field && !current.list.contains(e.target)) close();
  }, true);
  document.addEventListener('click', e => {
    if (picker(e.target)) {
      e.preventDefault();
      if (current?.field === e.target) close();
      else open(e.target);
    } else if (current?.list.contains(e.target)) {
      commit(e.target.closest('[role=option]'));
    } else close();
  }, true);

  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || !picker(e.target)) return;
    if (e.altKey && !['ArrowDown','ArrowUp'].includes(e.key)) return;
    const toggle = [' ', 'Enter', 'F4'].includes(e.key) || e.altKey;
    if (!current) {
      if (!toggle) return; // closed arrow keys and type-ahead remain native
      e.preventDefault();
      if (!e.repeat) open(e.target);
      return;
    }
    if (e.target !== current.field) return close();
    const {rows, active, list} = current;
    const i = rows.indexOf(active);
    let next;
    if (e.key === 'Tab') return commit(active);
    if (toggle) { if (!e.repeat) commit(active); }
    else if (e.key === 'Escape') close();
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = i - 1;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = i + 1;
    else if (e.key === 'PageDown' || e.key === 'PageUp') {
      const step = Math.max(1, Math.floor(list.clientHeight / active.offsetHeight) - 1);
      next = i + (e.key === 'PageUp' ? -step : step);
    } else if (!e.altKey && e.key.length === 1) {
      const now = performance.now(), char = e.key.toLocaleLowerCase();
      current.prefix = (now - current.time < 700 && current.prefix !== char ? current.prefix : '') + char;
      current.time = now;
      const start = current.prefix.length > 1 ? i : i + 1;
      for (let n = 0; n < rows.length; n++) {
        const j = (n + start) % rows.length;
        if (rows[j].textContent.trim().toLocaleLowerCase().startsWith(current.prefix)) {next = j; break;}
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (next !== undefined) highlight(rows[clamp(next, 0, rows.length - 1)]);
  }, true);
  document.addEventListener('focusin', e => {if (current && e.target !== current.field) close();}, true);
  document.addEventListener('change', e => {if (current?.field === e.target) close();}, true);
  document.addEventListener('close', e => {if (current?.dialog === e.target) close();}, true);
  document.addEventListener('scroll', e => {if (current && e.target !== current.list) place();}, true);
  document.addEventListener('animationend', e => {if (current && e.target.contains(current.field)) place();}, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', place);
  window.visualViewport?.addEventListener('scroll', place);
  window.visualViewport?.addEventListener('resize', place);
})();
