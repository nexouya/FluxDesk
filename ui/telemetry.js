/* FluxDesk • local IPC status graphics. No fetching, browser storage or timers.
   The renderer calls sample() only after accepting a fresh list_jobs result.
   A paused record retains its most recent observed interval, not invented zeros. */
(() => {
  'use strict';
  const traces = new Map(), panels = new WeakMap(), footers = new WeakMap();
  const windowMs = 30_000, gapMs = 2500, pointCap = 180, jobCap = 96;
  const isLive = job => ['downloading', 'connecting', 'retrying'].includes(job.status);
  const speed = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const fa = node => (node.closest('[lang]')?.lang || document.documentElement.lang) === 'fa';
  const fmt = n => {
    if (n == null) return ['—', ''];
    let i = 0;
    while (n >= 1024 && i < 5) { i++; n /= 1024; }
    return [String(+n.toFixed(i === 0 ? 0 : n < 100 ? 2 : 1)), ['B','KB','MB','GB','TB','PB'][i] + '/s'];
  };
  const format = n => fmt(n).join(' ').trim();
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const tag = (type, cls, content) => {
    const n = document.createElement(type);
    if (cls) n.className = cls;
    if (content != null) n.textContent = content;
    return n;
  };
  const ns = 'http://www.w3.org/2000/svg';
  const attr = (node, name, value) => {
    if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value);
  };
  const svg = (type, attributes) => {
    const n = document.createElementNS(ns, type);
    for (const [key, val] of Object.entries(attributes)) attr(n, key, val);
    return n;
  };
  const empty = () => ({ points: [], live: false, run: 0 });
  let total = empty();
  function push(trace, t, rate, running) {
    const pts = trace.points;
    const prev = pts[pts.length - 1];
    if (running && !trace.live) trace.run++;
    const accept = running || trace.live;
    trace.live = running;
    if (!accept || rate == null) return;
    // A queue/menu action can refresh the same result twice within one frame.
    // Coalesce bursts, retaining the latest value without altering older samples.
    if (prev && prev.run === trace.run && t - prev.t < 125 && running) pts.pop();
    pts.push({ t, rate, run: trace.run });
    while (pts.length > pointCap || (pts.length && pts[0].t < t - windowMs)) pts.shift();
  }

  function sample(jobs) {
    if (!Array.isArray(jobs)) return;
    const t = performance.now(), keep = new Set();
    let sum = 0, liveCount = 0, measured = 0;
    for (const job of jobs) {
      if (!job || job.id == null) continue;
      const id = String(job.id), live = isLive(job), rate = speed(job.speed);
      if (live) { liveCount++; if (rate != null) { sum += rate; measured++; } }
      if (!live && !traces.has(id)) continue;
      keep.add(id);
      const trace = traces.get(id) || empty();
      // Do not join two unrelated runs after a re-download or a validator reset.
      if ((trace.done && live) || (live && job.downloaded < trace.downloaded)) {
        trace.points.length = 0;
        trace.live = false;
      }
      trace.done = job.status === 'completed';
      trace.downloaded = job.downloaded;
      push(trace, t, rate, live);
      if (live) traces.delete(id); // active jobs stay at the recent end of the map
      traces.set(id, trace);
    }
    for (const id of traces.keys()) {
      if (!keep.has(id) || traces.size > jobCap) traces.delete(id);
    }
    if (liveCount === 0) total = empty();
    else push(total, t, measured === liveCount ? speed(sum) : null, true);
  }

  // One real observation per vertex, oldest on the left. Do not smooth past
  // observed peaks, connect separate runs, or invent samples during IPC gaps.
  function project(points) {
    const first = points[0], last = points.at(-1);
    const peak = points.reduce((n, p) => Math.max(n, p.rate), 0);
    const span = last && first ? (last.t - first.t) : 0;
    const coords = points.map(p => ({
      x: span > 0 ? +(4 + (p.t - first.t) / span * 292).toFixed(2) : 296,
      y: +(83 - p.rate / Math.max(1, peak) * 72).toFixed(2),
      t: p.t, rate: p.rate
    }));
    let line = '', fill = '';
    for (let i = 0; i < coords.length; i++) {
      const q = coords[i];
      const split = i === 0 || q.t - coords[i - 1].t > gapMs || points[i].run !== points[i-1].run;
      if (split && i) fill += 'L' + coords[i-1].x + ' 86Z';
      const step = (split ? 'M' : 'L') + q.x + ' ' + q.y;
      line += step;
      fill += split ? ('M' + q.x + ' 86L' + q.x + ' ' + q.y) : step;
    }
    if (coords.length) fill += 'L' + coords.at(-1).x + ' 86Z';
    return { coords, line, fill, peak, span };
  }

  let serial = 0;
  function drawing(compact) {
    const id = 'fd-tint-' + (++serial);
    const chart = svg('svg', { viewBox: '0 0 300 90', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' });
    const defs = svg('defs', {});
    const color = svg('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, x2: 0, y2: 86 });
    for (const [offset, opacity] of [['0%', .34],['100%', .025]]) {
      color.append(svg('stop', { offset, 'stop-color':'currentColor', 'stop-opacity':opacity }));
    }
    defs.append(color); chart.append(defs);
    if (!compact) chart.append(svg('path', { class:'fd-trace-grid', d:'M4 11H296M4 47H296M4 83H296' }));
    const area = svg('path', { class:'fd-trace-fill', fill:'url(#' + id + ')' });
    const line = svg('path', { class:'fd-trace-line' });
    chart.append(area,line);
    return {chart, line, area};
  }
  function plot(d, projection) {
    attr(d.line,'d',projection.line);
    attr(d.area,'d',projection.fill);
  }

  // Persist the footer node itself through replaceChildren() in app.js.
  function footer(row) {
    if (!row) return;
    let d = footers.get(row);
    const anchor = row.querySelector('.status-speed');
    if (!anchor || total.points.length < 2) { d?.box.remove(); return; }
    if (!d) {
      d = drawing(true);
      d.box = tag('span','fd-spark');
      d.box.setAttribute('aria-hidden','true');
      d.box.append(d.chart); footers.set(row,d);
    }
    if (d.box.nextElementSibling !== anchor) row.insertBefore(d.box,anchor);
    const projection = project(total.points);
    plot(d, projection);
    d.box.title = (fa(row) ? 'بیشترین سرعت کل در این بازه: ' : 'Peak aggregate rate in this window: ') + format(projection.peak);
  }

  function inspect(d, index, announce) {
    const points = d.coords;
    if (!points.length) return;
    index = Math.min(points.length - 1, Math.max(0, index));
    const p = points[index];
    const ago = +(Math.max(0,points.at(-1).t - p.t) / 1000).toFixed(1);
    d.cursor = p.t;
    d.box.classList.add('examining');
    d.probe.style.left = p.x / 3 + '%';
    d.probe.style.top = p.y / .9 + '%';
    d.probe.hidden = false;
    const label = ago === 0 ? (d.rtl ? 'آخرین نمونه' : 'Latest sample') :
      d.rtl ? ago + ' ثانیه قبل از آخرین نمونه' : ago + 's before last sample';
    put(d.caption, label);
    put(d.value,format(p.rate));
    if (announce) put(d.announcement, label + ': ' + format(p.rate));
  }
  function clearProbe(d) {
    d.cursor = null;
    d.probe.hidden = true;
    d.box.classList.remove('examining');
    put(d.caption, d.captionText || '');
    put(d.value, d.peakText || '');
    put(d.announcement,'');
  }
  function mount(host) {
    const d = drawing(false);
    d.rtl = fa(host); d.coords = []; d.cursor = null;
    const tr = (a,b) => d.rtl ? a : b;
    d.box = host;
    d.head = tag('div','fd-signal-top');
    d.title = tag('span','fd-signal-title',tr('سرعت دریافت','Transfer rate'));
    d.span = tag('bdi','fd-observed-span');
    d.head.append(d.title,d.span);
    d.number = tag('div','fd-signal-rate');
    d.number.dir = 'ltr';
    d.amount = tag('strong'); d.unit = tag('span');
    d.number.append(d.amount,d.unit);
    d.graph = tag('div','fd-signal-plot'); d.graph.dir = 'ltr';
    d.graph.setAttribute('role', 'group');
    d.graph.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight Home End Escape');
    d.dot = tag('i','fd-signal-marker');
    d.probe = tag('i','fd-signal-marker fd-probe'); d.probe.hidden=true;
    d.placeholder = tag('span','fd-plot-empty',tr('هنوز نمونه‌ای ثبت نشده','No samples yet'));
    d.placeholder.dir='auto';
    d.graph.append(d.chart,d.dot,d.probe,d.placeholder);
    d.meta = tag('div','fd-signal-meta');
    d.caption = tag('span'); d.value = tag('bdi'); d.value.dir = 'ltr';
    d.meta.append(d.caption,d.value);
    d.announcement = tag('span','fd-announce');
    d.announcement.setAttribute('aria-live','polite');
    d.announcement.setAttribute('aria-atomic','true');
    host.replaceChildren(d.head,d.number,d.graph,d.meta,d.announcement);
    d.graph.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch' || !d.coords.length) return;
      const rect = d.graph.getBoundingClientRect();
      const target = (event.clientX - rect.left) / Math.max(rect.width,1) * 300;
      const i = d.coords.reduce((best, p, j) =>
        Math.abs(p.x-target) <= Math.abs(d.coords[best].x-target) ? j : best,0);
      inspect(d,i,false);
    });
    d.graph.addEventListener('pointerleave',()=>clearProbe(d));
    d.graph.addEventListener('blur',()=>clearProbe(d));
    d.graph.addEventListener('keydown',e=>{
      if (!d.coords.length) return;
      let i = d.coords.findIndex(point=>point.t === d.cursor);
      if (i < 0) i = d.coords.length - 1;
      if (e.key === 'Escape') {
        if (d.cursor == null) return;
        clearProbe(d);
      } else {
        if (e.key === 'ArrowLeft') i--;
        else if (e.key === 'ArrowRight') i++;
        else if (e.key === 'Home') i=0;
        else if (e.key === 'End') i=d.coords.length - 1;
        else return;
        inspect(d,i,true);
      }
      e.preventDefault(); e.stopPropagation();
    });
    panels.set(host,d);
    return d;
  }
  function draw(host, job) {
    if (!host || !job) return;
    const dialog = host.closest('.fd-progress');
    const phase = job.status === 'downloading' && job.size > 0 && job.downloaded === job.size
      ? 'verifying' : job.status;
    if (dialog && dialog.dataset.state !== phase) {
      const prior = dialog.dataset.state;
      attr(dialog,'data-state',phase);
      const mark = dialog.querySelector('.fd-badge .mi');
      if (mark) {
        const glyph = new Map([
          ['downloading','downloading'],['paused','pause_circle'],['completed','check_circle'],
          ['connecting','sync'],['retrying','sync'],['queued','schedule'],['verifying','pending'],
          ['error','error'],['cancelled','cancel']
        ]).get(phase) || 'downloading';
        put(mark, glyph);
        if (prior && !window.matchMedia('(prefers-reduced-motion:reduce)').matches && mark.animate) {
          mark.animate([{transform:'scale(.72) rotate(-8deg)',opacity:.4},
                        {transform:'scale(1) rotate(0)',opacity:1}],
                       {duration:205,easing:'cubic-bezier(.2,0,0,1)'});
        }
      }
    }
    const d = panels.get(host) || mount(host);
    const trace = traces.get(String(job.id)), live = isLive(job);
    const pts = trace?.points || [];
    const rate = speed(job.speed);
    const sig = [job.id,job.status,rate,pts.length,pts.at(-1)?.t,pts.at(-1)?.rate].join(':');
    if (d.sig === sig) return;
    d.sig = sig;
    const [amount, unit] = fmt(rate);
    put(d.amount, amount); put(d.unit,unit);
    const curve = project(pts); d.coords = curve.coords;
    const last = curve.coords.at(-1), hasHistory = curve.coords.length > 1;
    const elapsed = +(curve.span / 1000).toFixed(1);
    put(d.span,hasHistory ? elapsed + (d.rtl?' ثانیه':' s') : '');
    d.span.hidden = !hasHistory;
    d.dot.hidden = !last;
    d.placeholder.hidden = !!last;
    d.graph.tabIndex = hasHistory ? 0 : -1;
    if (last) {
      d.dot.style.top = last.y / .9 + '%';
      d.dot.style.left = last.x / 3 + '%';
    }
    d.captionText = hasHistory ? (d.rtl?'بیشترین سرعت':'Peak speed') : (last ? (d.rtl?'آخرین نمونه':'Latest sample') : '');
    d.peakText = last ? format(curve.peak) : '';
    const desc = hasHistory ? (d.rtl ? 'نمودار سرعت دریافت. برای مرور نمونه‌ها از کلیدهای چپ و راست استفاده کنید.' :
      'Transfer rate chart. Use the left and right arrows to inspect samples.') : (last ? d.captionText : d.placeholder.textContent);
    attr(d.graph,'aria-label',desc + ' ' + d.peakText);
    d.graph.title = hasHistory ? (d.rtl?'برای دیدن سرعت هر لحظه، نشانگر را روی نمودار ببرید.':'Move over the chart to inspect a sample.') : '';
    attr(host,'data-live',live ? 'true':'false');
    plot(d, curve);
    const focus = d.cursor == null ? -1 : d.coords.findIndex(p=>p.t === d.cursor);
    if (focus >= 0) inspect(d,focus,false); else clearProbe(d);
  }

  // Native radios preserve arrow handling, form focus and high-contrast semantics.
  // Only the chosen token is returned to the options controller on successful Apply.
  function picker(host) {
    if (!host) return;
    const rtl = fa(host), group = 'accent-' + (++serial);
    const choices = [['mint','نعنایی','Mint'],['iris','زنبقی','Iris'],['sky','آسمانی','Sky'],['rose','گل‌سرخی','Rose']];
    const fields = new Set(['startTips','showConfirmation','showProgress','showComplete',
      'expandedProgress','showLimitTab','showAfterTab','playSounds','showQueuePicker','queueOnly','showHideTabs']);
    for (const input of host.closest('.fd-settings')?.querySelectorAll('input[type=checkbox]') || []) {
      if (fields.has(input.name)) {
        input.classList.add('fd-switch');
        input.setAttribute('role','switch');
      }
    }
    const now = host.dataset.accent || document.documentElement.dataset.accent;
    host.dataset.accent = choices.some(([key])=>key===now) ? now : 'mint';
    host.setAttribute('role','radiogroup');
    host.setAttribute('aria-label',rtl?'رنگ اصلی':'Accent color');
    host.replaceChildren();
    for (const [id, persian, english] of choices) {
      const label = tag('label','fd-swatch');
      const input = tag('input');
      label.dataset.tone = id;
      input.type='radio'; input.name = group; input.value=id;
      input.checked = host.dataset.accent===id;
      input.addEventListener('change',()=>{ if (input.checked) host.dataset.accent = id; });
      label.append(input,tag('span','',rtl?persian:english));
      host.append(label);
    }
  }
  window.FluxTelemetry = Object.freeze({sample, draw, footer, picker});
})();
