(() => {

  'use strict';
  /* FluxDesk • local desktop renderer. No application URL, search text, password or
     job history is saved in browser storage: displayed records come from Rust. */
  const $ = (s, at = document) => at.querySelector(s);
  const $$ = (s, at = document) => Array.from(at.querySelectorAll(s));
  const app = $('#app'), bar = $('#toolbar'), nav = $('#menubar'), grid = $('#downloads-table');
  const search = $('#search'), tree = $('#tree'), empty = $('#empty-state');
  const layer = $('#menu-layer'), shellConfig = $('#shell-config'), workspace = $('.workspace');
  const scroller = $('.table-scroll'), splitter = $('.splitter');
  const native = window.__TAURI__?.core?.invoke;
  const inDesktop = typeof native === 'function';
  const task = window.FluxTasks?.isTask;
  const sample = !inDesktop && new URLSearchParams(location.search).get('demo') === '1';
  const storageKey = `fluxdesk:v2:${inDesktop ? 'desktop' : 'preview'}`;
  const isActive = job => !!job?.waitingToStart || ['connecting', 'downloading'].includes(job?.status);
  const canResume = job => !job?.waitingToStart && ['queued', 'paused', 'cancelled', 'error'].includes(job?.status);
  const priorityText = n => +n===1 ? tr('زیاد','High') : +n===-1 ? tr('کم','Low') : tr('عادی','Normal');
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  const defaultViews = {collapsed: ['unfinished', 'completed', 'queues'], sidebar: true, size: 'large',
    labels: true, compact: false, font: '', sort: 'createdAt', asc: false, double: 'auto', drop: false};
  let view = {...defaultViews};
  try { view = {...defaultViews, ...JSON.parse(localStorage.getItem(storageKey) || '{}')}; } catch {}
  function persistView() {
    try { localStorage.setItem(storageKey, JSON.stringify(view)); } catch {}
  }
  const tr = (fa, en) => current.language === 'en' ? en : fa;
  const current = {jobs: [], queues: [], settings: {}, activeCategory: 'all', activeQueue: null,
    selectedIds: [], demo: !inDesktop, language: 'fa', categories: []};
  function getState() {
    return {...current, selectedIds: Array.from(selection), categories: current.categories.map(cat=>({...cat})),
      settings: structuredClone(current.settings), queues: structuredClone(current.queues),
      jobs: current.jobs.map(job=>({...job}))};
  }
  const selection = new Set();
  const expanded = new Set(['all', 'unfinished', 'completed', 'queues', 'grabber'].filter(k=>!(view.collapsed || []).includes(k)));
  let projects=[], projectMembers=new Map(), allProjectIds=new Set();
  function syncProjects() {
    const saved=current.settings.grabberProjects;
    projects=Array.isArray(saved) ? saved.filter(p=>p&&typeof p.id==='string'&&typeof p.name==='string'&&Array.isArray(p.ids)) : [];
    projectMembers=new Map(projects.map(p=>[p.id,new Set(p.ids)]));
    allProjectIds=new Set(projects.flatMap(p=>p.ids));
  }
  let visible = [], anchor = null, cursor = null, latestRows = '', latestTree = '', latestFooter = '';
  let initialized = false, requestSerial = 0, lastApplied = 0, pollPending = false, lastError = '', searchScope = null;
  const scheduled = new Set(Array.isArray(view.fired) ? view.fired : []), runningQueues = new Map(), inFlight = new Set();
  const systemTheme = window.matchMedia?.('(prefers-color-scheme: light)');
  const records = () => visible.filter(j=>selection.has(j.id));
  const byID = id => current.jobs.find(j=>j.id === id);
  const queueName = q => !q ? '' : q.id === 'main' && ['صف اصلی', 'Main queue', 'Main Queue'].includes(q.name) ? tr('صف اصلی', 'Main queue') : String(q.name || q.id);
  const uiDirection = () => tr('rtl', 'ltr');
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(cls, label, attrs = {}) {
    const b = el('button', cls);
    b.type = 'button'; b.setAttribute('aria-label', label);
    for (const [k, v] of Object.entries(attrs)) if (v != null) b.setAttribute(k, String(v));
    return b;
  }
  function icon(name, cls = '') {
    const i = el('span', `mi${cls ? ' '+cls : ''}`, name);
    i.setAttribute('aria-hidden','true'); i.dir = 'ltr'; return i;
  }
  function label(text, cls = '') {
    const n = el('span', cls, text); n.dir = 'auto'; return n;
  }
  function toast(message, kind = 'info') {
    if (!message) return;
    const host = $('#toast-layer'), n = el('div', `toast ${kind}`);
    n.dir = uiDirection();
    n.append(icon(kind === 'error' ? 'error' : kind === 'success' ? 'check_circle' : 'info'), label(String(message)));
    const dismiss = button('icon-button', tr('بستن','Dismiss'));
    dismiss.append(icon('close')); dismiss.onclick = () => n.remove(); n.append(dismiss);
    while (host.childElementCount > 2) host.firstElementChild.remove();
    host.append(n); setTimeout(()=>n.remove(), kind === 'error' ? 8200 : 4300);
  }
  const errorText = e => String(e?.message || e || tr('خطای نامشخص','Unknown error')).slice(0,450);
  function report(e) { toast(errorText(e), 'error'); }
  function clickAction(name, args) { return action(name, args).catch(report); }
  function fmtBytes(n, speed = false) {
    if (n == null || !Number.isFinite(+n) || +n < 0) return '—';
    const units = ['B','KB','MB','GB','TB','PB'];
    const i = clamp(Math.floor(Math.log(Math.max(1,n)) / Math.log(1024)),0,units.length-1);
    const value = +(+n / (1024 ** i)).toFixed(i ? 2 : 0);
    return `${value} ${units[i]}${speed ? '/s' : ''}`;
  }
  function fmtEta(seconds) {
    if (seconds == null || !Number.isFinite(+seconds) || +seconds < 0) return '—';
    const s = Math.ceil(+seconds), pad = n=>String(n).padStart(2,'0');
    return (s >= 3600 ? `${Math.floor(s/3600)}:` : '') + `${pad(Math.floor(s/60)%60)}:${pad(s%60)}`;
  }
  function fmtDate(ms) {
    const d = new Date(ms);
    if (!ms || Number.isNaN(d.getTime())) return '—';
    const pad = n=>String(n).padStart(2,'0');
    return `${d.getFullYear()}/${pad(d.getMonth()+1)}/${pad(d.getDate())} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function categoryDefaults() {
    return [
      {id:'compressed',name:tr('فایل‌های فشرده','Compressed'),extensions:'7Z ACE ARJ BZ2 CAB GZ ISO LZH RAR TAR TGZ XZ ZIP ZST'},
      {id:'documents',name:tr('اسناد','Documents'),extensions:'CSV DOC DOCX EPUB MD ODT PDF PPT PPTX RTF TXT XLS XLSX'},
      {id:'music',name:tr('موسیقی','Music'),extensions:'AAC FLAC M4A MP3 OGG OPUS WAV WMA'},
      {id:'programs',name:tr('برنامه‌ها','Programs'),extensions:'APK APPIMAGE DEB DMG EXE MSI MSIX RPM'},
      {id:'video',name:tr('تصویری','Video'),extensions:'AVI M4V MKV MOV MP4 MPEG MPG WEBM WMV'},
      {id:'other',name:tr('سایر','Other'),extensions:''}
    ];
  }
  function categoryFor(job) {
    if (current.categories.some(c=>c.id===job.category)) return job.category;
    const ext = String(job.name||'').split('.').pop().toUpperCase();
    return current.categories.find(c=>String(c.extensions || '').toUpperCase().split(/[,\s;]+/).includes(ext))?.id || 'other';
  }
  const fileSymbols = {compressed:'folder_zip',documents:'description',music:'music_note',programs:'deployed_code',video:'movie',other:'draft'};
  function statusDetails(job) {
    const pct = job.size > 0 ? clamp(job.downloaded / job.size * 100, 0, 100) : null;
    return ({
      queued: ['schedule',job.waitingToStart ? tr('در انتظار شروع','Waiting') : tr('در صف','Queued')],
      connecting:['sync',tr('اتصال…','Connecting…')],
      downloading:['download',pct===100?tr('بررسی فایل','Verifying'):pct == null ? tr('دریافت','Downloading') : `${pct.toFixed(pct < 1 ? 2 : 1)}%`],
      paused: ['pause_circle',tr('متوقف','Paused')],
      completed: ['check_circle',tr('تکمیل شد','Completed')],
      cancelled: ['cancel',tr('لغو شد','Cancelled')],
      error: ['error',tr('خطا','Error')]
    })[job.status] || ['info',String(job.status || '—')];
  }
  // This sandbox is strictly memory-only. It never guesses network progress and
  // cannot open files or silently substitute web actions for native commands.
  const demoSettings = {language:'fa',theme:'dark',downloadDir:'',showProgress:true,maxConcurrent:3,speedLimitKB:0,connections:8,retryCount:3,connectionRules:[]};
  let demoQueues = [{id:'main',name:'صف اصلی'}], demoSeq = 0;
  const demoRows = [];
  if (sample) {
    const samples = [
      ['Vazirmatn-Variable.zip','compressed','downloading',317457910,0.725,14268928],
      ['Design Systems • Episode 04.mp4','video','paused',2187578571,0.467,0],
      ['Studio Sessions.flac','music','queued',121680134,0,0],
      ['Aurora — Visual Guide.pdf','documents','completed',15530352,1,0],
      ['Blender-Windows-x64.msi','programs','completed',381194446,1,0],
      ['Northern Lights.webm','video','completed',939130853,1,0],
      ['Quarterly Report.xlsx','documents','completed',3812336,1,0],
      ['Material Symbols.zip','compressed','error',27192789,0.145,0]
    ];
    samples.forEach(([name,category,status,size,f,speed],i)=>{
      const when = Date.now()- (i * 6462000 + 180000);
      demoRows.push({id:`preview-${i}`,name,category,status,size,speed,description:'',queue:i < 3?'main':'',
        downloaded:Math.floor(size*f),createdAt:when,updatedAt:when,path:'',url:`https://example.com/${encodeURIComponent(name)}`,
        resumable:true,error:status==='error'? 'Example: connection interrupted':null,eta:speed? Math.ceil(size*(1-f)/speed):null});
    });
  }
  async function previewInvoke(cmd, data) {
    const job = demoRows.find(j=>j.id === data?.id);
    const desktopOnly = () => new Error(tr('این کار به نسخهٔ ویندوز نیاز دارد. پیش‌نمایش فایلی دریافت نمی‌کند.','This requires the Windows app. Preview does not download files.'));
    if (cmd === 'list_jobs') return structuredClone(demoRows);
    if (cmd === 'list_queues') return structuredClone(demoQueues);
    if (cmd === 'get_settings') return structuredClone(demoSettings);
    if (cmd === 'save_queues') { demoQueues=structuredClone(data.queues); return; }
    if (cmd === 'save_settings') { Object.assign(demoSettings, structuredClone(data.settings)); return; }
    if (cmd === 'add_job') {
      const {url, name, category, queue, description, start} = data.request;
      const link = new URL(url);
      if (!/^https?:$/.test(link.protocol) || link.username || link.password) throw new Error(tr('آدرس HTTP یا HTTPS وارد کنید.','Enter an HTTP or HTTPS URL.'));
      let file = name || link.pathname.split('/').pop() || 'download';
      try { if (!name) file = decodeURIComponent(file); } catch {}
      const record = {id:`demo-${++demoSeq}`,name:file,category:category || categoryFor({name:file}),url,
        description:description || '',queue:queue ?? (start?'':'main'),status:'queued',size:null,speed:0,eta:null,
        priority:data.request.priority??0,speedLimitKB:data.request.speedLimitKB??0,expectedSha256:data.request.expectedSha256||null,
        mirrors:[...(data.request.mirrors||[])],activeConnections:0,segments:[],retries:0,
        downloaded:0,createdAt:Date.now(),updatedAt:Date.now(),path:'',resumable:false,error:null};
      demoRows.unshift(record);
      if (start) toast(tr('پیش‌نمایش: به فهرست اضافه شد، بدون دانلود واقعی.','Preview: added to the list, no real download.'));
      return {...record};
    }
    if (cmd === 'choose_folder' || cmd === 'open_job' || cmd === 'open_with') throw desktopOnly();
    if (!job) throw new Error(tr('رکوردی پیدا نشد.','No record found.'));
    if (cmd === 'update_job') {
      for (const k of ['name','category','queue','description','url','speedLimitKB','priority','expectedSha256','mirrors'])
        if (k in data.patch) job[k]=data.patch[k];
      job.updatedAt=Date.now(); return {...job};
    }
    if (cmd === 'job_action') {
      if (data.action === 'remove') {demoRows.splice(demoRows.indexOf(job),1);return;}
      if (data.action === 'resume' || data.action === 'start' || data.action === 'retry') {
        job.status='queued'; job.speed=0; job.eta=null;
        toast(tr('پیش‌نمایش: برای دانلود واقعی نسخهٔ ویندوز را اجرا کنید.','Preview: use the Windows app for real transfers.'));
      } else if (['stop','pause','cancel'].includes(data.action)) {
        job.status=data.action==='cancel'?'cancelled':'paused'; job.speed=0; job.eta=null;
      } else throw desktopOnly();
      job.updatedAt=Date.now(); return;
    }
    throw desktopOnly();
  }
  function invoke(cmd, args = {}) {
    if (!inDesktop) return previewInvoke(cmd,args);
    return native(cmd,args).then(value=>{
      window.FluxTasks?.changed(cmd);return value;
    });
  }
  function open(name, data = {}) {
    if (!window.FluxDialogs?.open) {
      toast(tr('ماژول پنجره‌ها بارگذاری نشد.','Dialog module unavailable.'),'error');
      return Promise.resolve(null);
    }
    return Promise.resolve(window.FluxDialogs.open(name,data));
  }


  function headings() {
    return [
      ['name', tr('نام فایل','File name'), 255], ['queue', tr('صف','Q'), 42],
      ['size', tr('حجم','Size'),102], ['status',tr('وضعیت','Status'),140],
      ['eta',tr('زمان مانده','Time left'),94], ['speed',tr('سرعت','Speed'),99],
      ['updatedAt',tr('آخرین تلاش','Last try'),148], ['description',tr('توضیحات','Description'),142],
      ['createdAt',tr('افزوده شده','Added'),148], ['path',tr('مسیر ذخیره','Save path'),235],
      ['url',tr('آدرس','URL'),270], ['category',tr('گروه','Category'),125],
      ['downloaded',tr('دریافت شده','Received'),112], ['resumable',tr('قابل ادامه','Resume'),94],
      ['referer',tr('ارجاع‌دهنده','Referrer'),175],['parent',tr('صفحهٔ مبدأ','Parent page'),185],
      ['priority',tr('اولویت','Priority'),94],['activeConnections',tr('اتصال فعال','Connections'),110],
      ['retries',tr('تلاش دوباره','Retries'),92],['sha256','SHA-256',255]
    ];
  }
  function tools() {
    return [
      ['add',tr('افزودن آدرس','Add URL'),'add',0],
      ['resume',tr('ادامه','Resume'),'play_arrow',0],
      ['stop',tr('توقف','Stop'),'stop_circle',0],
      ['stopAll',tr('توقف همه','Stop all'),'pan_tool',0],
      ['delete',tr('حذف','Delete'),'delete',1],
      ['clearCompleted',tr('حذف کامل‌ها','Clear finished'),'delete_sweep',1],
      ['settings',tr('تنظیمات','Options'),'settings',2],
      ['scheduler',tr('زمان‌بندی','Scheduler'),'alarm',2],
      ['startQueue',tr('آغاز صف','Start queue'),'playlist_play',2],
      ['stopQueue',tr('توقف صف','Stop queue'),'stop',2],
      ['share',tr('معرفی','Tell a friend'),'thumb_up',3],
      ['grabber',tr('جمع‌آور لینک','Grabber'),'travel_explore',3],
      ['batch',tr('افزودن گروهی','Add batch'),'playlist_add',0],
      ['find',tr('جست‌وجو','Find'),'search',0],
      ['properties',tr('خصوصیات','Properties'),'info',0],
      ['limiter',tr('محدودیت سرعت','Speed limit'),'speed',2]
    ];
  }
  const defaultTools = () => tools().slice(0,11).map(x=>x[0]);
  const defaultCols = () => headings().slice(0,8).map(x=>x[0]);
  function ordered(list, ids, fallback) {
    if (!Array.isArray(ids)) ids = fallback();
    const map = new Map(list.map(row=>[row[0],row]));
    const items = [...new Set(ids)].map(id=>map.get(id)).filter(Boolean);
    return items.length ? items : fallback().map(id=>map.get(id));
  }
  const columns = () => ordered(headings(),view.columns,defaultCols);
  function buildChrome() {
    const prev = document.documentElement;
    prev.lang = current.language; prev.dir = uiDirection();
    const requested = current.settings.theme;
    prev.dataset.accent = current.settings.accent || 'mint';
    prev.dataset.theme = requested === 'light' || (requested === 'system' && systemTheme?.matches) ? 'light' : 'dark';
    if (task) return;
    app.classList.toggle('compact',Boolean(view.compact));
    const customFont = ['Tahoma','Segoe UI','Arial','Verdana','Calibri'].includes(view.font) ? view.font : '';
    app.style.fontFamily = customFont;
    const preview = $('#preview-badge');
    preview.hidden = inDesktop; preview.textContent = tr('پیش‌نمایش','Preview');
    preview.title = tr('رابط آزمایشی مرورگر، بدون دانلود واقعی','Browser preview • no real downloads');
    search.placeholder = tr('جست‌وجو در دانلودها','Search downloads');
    search.setAttribute('aria-label',search.placeholder);
    nav.setAttribute('aria-label',tr('منو','Menu'));
    bar.setAttribute('aria-label',tr('ابزار دانلود','Download controls'));
    $('.downloads').setAttribute('aria-label',tr('دانلودها','Downloads'));
    grid.setAttribute('aria-label',tr('فهرست دانلودها','Download list'));
    $('#sidebar-heading').textContent = tr('گروه‌ها','Categories');
    splitter.setAttribute('aria-label', tr('پهنای گروه‌ها','Category panel width'));
    const enLabel = tr('English','فارسی');
    const modeLabel = prev.dataset.theme === 'dark' ? tr('ظاهر روشن','Light theme') : tr('ظاهر تاریک','Dark theme');
    for (const [key,text] of [['language',enLabel],['theme',modeLabel],['toggleSidebar',tr('پنهان کردن گروه‌ها','Hide categories')]]) {
      const b = $(`[data-action="${key}"]`,app);
      b.title = text; b.setAttribute('aria-label',text);
      if (key === 'theme') b.replaceChildren(icon(prev.dataset.theme==='dark'?'light_mode':'dark_mode'));
    }
    $('#drop-overlay span:last-child').textContent=tr('لینک‌ها را اینجا رها کنید','Drop your links here');
    setSidebar();
    nav.replaceChildren();
    const names = [['tasks',tr('امور','Tasks')],['file',tr('فایل','File')],['downloads',tr('دانلودها','Downloads')],
      ['view',tr('نمایش','View')],['help',tr('راهنما','Help')],['registration',tr('ثبت نام','Registration')]];
    for (const [key,text] of names) {
      const btn = button('menu-trigger',text,{role:'menuitem','aria-expanded':false,'aria-haspopup':'menu','data-menu':key});
      btn.textContent = text; btn.dir='auto'; nav.append(btn);
    }
    buildTools(); buildColumns();
    latestTree=latestFooter=latestRows='';
  }
  function buildTools() {
    bar.classList.toggle('small', view.size === 'small');
    bar.classList.toggle('icons-only', !view.labels);
    bar.replaceChildren();
    let lastGroup;
    for (const [id,txt,ligature,group] of ordered(tools(),view.tools,defaultTools)) {
      if (lastGroup != null && group !== lastGroup) {
        const sep = el('span','tool-divider'); sep.setAttribute('aria-hidden','true');bar.append(sep);
      }
      lastGroup=group;
      const b=button(`tool${id==='add'?' primary':''}${id==='delete'?' danger':''}`,txt,
        {'data-action':id,title:txt});
      const art=el('span','tool-icon'); art.append(icon(ligature)); b.append(art,label(txt,'tool-label'));
      if (id==='startQueue' || id==='stopQueue') {
        const split=el('div','tool-split'), more = button('tool-arrow',tr('انتخاب صف','Choose queue'),
          {'aria-haspopup':'menu','aria-expanded':false,'data-queue-menu':id,title:tr('انتخاب صف','Choose queue')});
        more.append(icon('arrow_drop_down')); split.append(b,more); bar.append(split);
      } else bar.append(b);
    }
  }
  function setSidebar() {
    workspace.classList.toggle('hide-sidebar', !view.sidebar);
    if (view.width) workspace.style.setProperty('--sidebar-width',`${clamp(view.width,160,460)}px`);
    $('#sidebar').hidden = !view.sidebar; splitter.hidden = !view.sidebar;
    splitter.setAttribute('aria-valuenow', String(Math.round($('#sidebar').getBoundingClientRect().width || view.width || 240)));
  }
  function updateCommands() {
    const sel=records(), one=sel.length === 1;
    const disabled = {
      resume: !sel.some(canResume), stop: !sel.some(isActive), stopAll: !current.jobs.some(isActive),
      delete: !sel.length || sel.some(isActive), clearCompleted: !current.jobs.some(j=>j.status==='completed'),
      properties: !one, startQueue: !current.queues.length, stopQueue: !current.queues.length
    };
    for (const b of $$('.tool[data-action]',bar)) b.disabled=Boolean(disabled[b.dataset.action]);
  }
  function buildColumns() {
    const cols=$('colgroup',grid), head=$('thead tr',grid);
    cols.replaceChildren(); head.replaceChildren();
    let width=0;
    const visibleCols=columns();
    for (const [key,txt,defaultWidth] of visibleCols) {
      const col=el('col'), th=el('th',key===view.sort?'sorted':'');
      const px=clamp(+view.widths?.[key] || defaultWidth, key==='queue'?36:65,1200);
      col.dataset.column=key; th.dataset.column=key; th.scope='col'; th.tabIndex=0; th.draggable=true;
      th.setAttribute('aria-sort',key===view.sort?(view.asc?'ascending':'descending'):'none');
      if (key !== 'name' || view.widths?.name) col.style.width = `${px}px`;
      width+=px; cols.append(col);
      const title=label(txt,'column-title');
      th.append(title);
      if (key===view.sort) th.append(icon(view.asc?'arrow_upward':'arrow_downward','sort-icon'));
      const edge=el('span','column-resize'); edge.setAttribute('aria-hidden','true'); th.append(edge); head.append(th);
    }
    grid.dataset.nominalWidth=String(width);
    fitColumns();grid.setAttribute('aria-colcount', String(visibleCols.length));
  }
  function fitColumns() {
    const width=Number(grid.dataset.nominalWidth);
    if (!width || sizing) return;
    // Keep all eight columns visible in the normal restored desktop window.
    // Only auto-sized columns may compress, never a user's configured width.
    let remainder=Math.max(0,width-scroller.clientWidth);
    let adjusted=width;
    if (!view.widths?.name) {
      const delta=Math.min(66,remainder);
      adjusted-=delta;remainder-=delta;
    }
    const desc=$('col[data-column=description]',grid);
    if (desc && !view.widths?.description) {
      const delta=Math.min(38,remainder);
      desc.style.width=(142-delta)+'px';adjusted-=delta;
    }
    grid.style.minWidth=adjusted+'px';
  }
  function matchesFilter(job, filter) {
    const i=filter.indexOf(':'), parent=i<0 ? filter : filter.slice(0,i), id=i<0?'':filter.slice(i+1);
    if (parent==='unfinished' && job.status==='completed') return false;
    if (parent==='completed' && job.status!=='completed') return false;
    if (parent==='queues') return id ? job.queue===id : Boolean(job.queue);
    if (parent==='grabber') return id ? !!projectMembers.get(id)?.has(job.id) : allProjectIds.has(job.id);
    return !id || categoryFor(job)===id;
  }
  function renderTree() {
    const groups = [
      ['all',tr('همهٔ دانلودها','All downloads'),'folder'],
      ['unfinished',tr('ناتمام','Unfinished'),'pending_actions'],
      ['completed',tr('تکمیل شده','Completed'),'task_alt'],
      ['grabber',tr('پروژه‌های گربر','Grabber projects'),'travel_explore'],
      ['queues',tr('صف‌ها','Queues'),'queue_music']
    ];
    const key=JSON.stringify([current.activeCategory,current.language,current.categories,current.queues.map(q=>[q.id,q.name]),projects,
      current.jobs.map(j=>[j.id,j.status==='completed',j.category,j.queue,j.project]),[...expanded]]);
    if (key===latestTree) return;
    latestTree=key;
    const focus=tree.contains(document.activeElement) ? document.activeElement?.dataset.filter : null;
    tree.replaceChildren();
    for (const [id,name,symbol] of groups) {
      const section=el('div','tree-section');section.dataset.group=id;section.setAttribute('role','presentation');
      function treeRow(key,title,ico,child=false) {
        const on=key===current.activeCategory, canExpand=!child && (key!=='grabber'||projects.length>0);
        const n=button(`tree-item${on?' active':''}${child?' child':''}`,title,{
          role:'treeitem','data-filter':key,'aria-level':child?2:1,'aria-selected':on,'aria-expanded':canExpand?expanded.has(key):null
        });
        const arrow=el('span','tree-chevron');
        if (canExpand) arrow.append(icon(expanded.has(key)?'expand_more':'chevron_right'));
        const treeIcon=el('span','tree-icon');treeIcon.append(icon(ico));
        const count=current.jobs.reduce((n,j)=>n+Number(matchesFilter(j,key)),0);
        n.append(arrow,treeIcon,label(title,'tree-label'),label(String(count),'tree-count'));
        section.append(n); if (key===focus) queueMicrotask(()=>n.focus({preventScroll:true}));
      }
      treeRow(id,name,symbol);
      if (expanded.has(id)) {
        if (id==='queues') {
          current.queues.forEach(q=>treeRow(`queues:${q.id}`,queueName(q),'playlist_play',true));
        } else if (id==='grabber') {
          for (const p of projects) treeRow(`grabber:${p.id}`,p.name,'folder_open',true);
        } else {
          for (const c of current.categories) treeRow(`${id}:${c.id}`,c.name,fileSymbols[c.id] || 'folder_open',true);
        }
      }
      tree.append(section);
    }
  }
  function toggleGroup(id) {
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    view.collapsed=['all','unfinished','completed','queues','grabber'].filter(k=>!expanded.has(k));
    if (!expanded.has(id) && current.activeCategory.startsWith(id+':')) selectFilter(id);
    persistView();renderTree();
  }
  function selectFilter(filter) {
    current.activeCategory=filter;
    current.activeQueue=filter.startsWith('queues:')?filter.slice(7):null;
    selection.clear();anchor=null;cursor=null;
    scroller.scrollTop=0;render();
  }
  function textNorm(s) {
    return String(s ?? '').toLocaleLowerCase().normalize('NFKC').replace(/[أإآ]/g,'ا').replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ');
  }
  function filterJobs() {
    const q=textNorm(search.value.trim());
    const list=current.jobs.filter(job=>matchesFilter(job,current.activeCategory) && (!searchScope || searchScope.has(job.id)) && (!q ||
      [job.name,job.description,job.url,job.path,job.status,job.sha256,job.expectedSha256,statusDetails(job)[1]].some(x=>textNorm(x).includes(q))));
    const k=view.sort;
    const direction=view.asc?1:-1;
    const sortLabel=j=>k==='category'? current.categories.find(c=>c.id===j.category)?.name : j[k];
    const collator=new Intl.Collator(current.language === 'fa'?'fa':'en',{sensitivity:'base',numeric:true});
    list.sort((a,b)=>{
      const av=sortLabel(a),bv=sortLabel(b);
      if (av==null || bv==null) return av==null?(bv==null?0:1):-1;
      return (typeof av==='number' && typeof bv==='number'?av-bv:collator.compare(String(av),String(bv)))*direction;
    });
    visible=list;
    const ids=new Set(visible.map(x=>x.id));
    for (const id of selection) if (!ids.has(id)) selection.delete(id);
    if (!ids.has(anchor)) anchor=null;
    if (!ids.has(cursor)) cursor=null;
  }
  function renderCell(job,k) {
    const td=el('td'); td.dataset.column=k;
    if (k==='name') {
      const wrap=el('div','file-cell'), kind=categoryFor(job), tile=el('span','file-icon');
      tile.dataset.kind=kind;tile.append(icon(fileSymbols[kind]||'draft'));
      wrap.append(tile,label(job.name || tr('بی‌نام','Untitled'),'file-name')); td.append(wrap);
      td.title=job.name; return td;
    }
    if (k==='queue') {
      const q=current.queues.find(q=>q.id===job.queue);
      if (q) { td.append(icon('playlist_play','queue-marker'));td.title=queueName(q);td.setAttribute('aria-label',td.title); }
      else td.setAttribute('aria-label',tr('بدون صف','Not queued'));
      return td;
    }
    if (k==='status') {
      const wrap=el('div','status-cell'), pill=el('span','status-pill');
      const [ico,txt]=statusDetails(job);pill.dataset.status=job.status;
      pill.append(icon(ico),label(txt));wrap.append(pill);td.title=job.error || txt;
      if ((isActive(job) || job.status==='paused') && job.size>0) {
        const progress=el('span','mini-progress'), fill=el('i');
        fill.style.width=`${clamp(+job.downloaded / +job.size * 100,0,100)}%`;
        progress.append(fill);progress.setAttribute('aria-hidden','true');wrap.append(progress);
      }
      td.append(wrap);return td;
    }
    const raw=job[k];
    const value = k==='size'||k==='downloaded'?fmtBytes(raw):
      k==='speed'?isActive(job) ? fmtBytes(raw,true) : '—':
      k==='eta'?isActive(job)?fmtEta(raw):'—':
      k==='priority'?priorityText(raw):
      k==='activeConnections'||k==='retries'?raw==null?'—':String(raw):
      k==='sha256'?raw||'—':
      k==='resumable'?raw==null?'—':raw?tr('بله','Yes'):tr('خیر','No'):
      k==='category'?current.categories.find(c=>c.id===job.category)?.name || '—':
      k==='createdAt'||k==='updatedAt'?fmtDate(raw):String(raw || '');
    td.dir = k==='description'||k==='category'||k==='priority'?'auto':'ltr';
    td.textContent=value;
    if (value) td.title=value;
    return td;
  }
  function renderRows() {
    const keys=columns().map(c=>c[0]);
    const snapshot=JSON.stringify([keys,visible.map(x=>[x.id,x.name,x.category,x.queue,x.description,x.url,x.updatedAt,x.status,x.speed,x.downloaded,x.size,x.eta,x.resumable,x.error,x.path,x.waitingToStart,x.priority,x.activeConnections,x.retries,x.sha256])]);
    const tbody=$('tbody',grid);
    if (snapshot!==latestRows) {
      latestRows=snapshot;
      const existing=new Map($$('tr',tbody).map(r=>[r.dataset.id,r]));
      const order=[];
      for (const job of visible) {
        const row=existing.get(job.id) || el('tr','job-row');
        row.dataset.id=job.id;row.dataset.status=job.status;
        const fingerprint=JSON.stringify([keys,current.language,job]);
        if (row._renderKey!==fingerprint) {
          const meter=row.querySelector('.mini-progress');
          const cells=keys.map(k=>renderCell(job,k));
          if (meter) {
            const next=cells.find(td=>td.dataset.column==='status')?.querySelector('.mini-progress');
            // Preserve the live meter between polls; CSS can interpolate real progress.
            if (next) {
              const width=next.firstElementChild.style.width;
              next.replaceWith(meter);
              meter.firstElementChild.style.width=width;
            }
          }
          row._renderKey=fingerprint;row.replaceChildren(...cells);
        }
        order.push(row);existing.delete(job.id);
      }
      existing.forEach(r=>r.remove());
      order.forEach((row,i)=>{if (tbody.children[i]!==row) tbody.insertBefore(row,tbody.children[i] || null)});
      grid.setAttribute('aria-rowcount',String(visible.length+1));
    }
    empty.hidden=Boolean(visible.length);
    if (!empty.hidden) {
      const hasFilter = Boolean(search.value.trim()) || current.activeCategory!=='all';
      const project = current.activeCategory==='grabber';
      $('h2',empty).textContent=lastError?tr('دریافت فهرست ممکن نشد','Could not load downloads'):
        project?tr('پروژه‌های جمع‌آوری لینک','Link grabber projects'):hasFilter?tr('موردی پیدا نشد','No matching downloads'):tr('اولین دانلودت را شروع کن','Start your first download');
      $('p',empty).textContent=lastError|| (project?tr('برای شروع، لینک‌های مستقیم را یک‌جا وارد کنید.','Start by entering a set of direct links.'):
        hasFilter?tr('گروه یا عبارت جست‌وجو را تغییر بده.','Change the search or category filter.'):
          inDesktop?tr('آدرس فایل را وارد کن یا لینک را اینجا بکش.','Enter a file URL or drop a link here.'):
          tr('پیش‌نمایش رابط کاربری است؛ دانلود واقعی در برنامهٔ ویندوز انجام می‌شود.','Browser preview only. Use the Windows app for real downloads.'));
      const b=$('button',empty);
      b.dataset.action=lastError?'refresh':project?'grabber':hasFilter?'resetFilter':'add';
      b.replaceChildren(icon(lastError?'refresh':project?'travel_explore':hasFilter?'filter_alt_off':'add'),
        label(lastError?tr('تلاش دوباره','Try again'):project?tr('پروژه جدید','New project'):hasFilter?tr('نمایش همه','Show all'):tr('افزودن آدرس','Add URL')));
    }
    renderSelection();
  }


  function renderSelection() {
    const rows=$$('tbody .job-row',grid);
    const currentId=cursor || visible[0]?.id;
    for (const row of rows) {
      const chosen=selection.has(row.dataset.id);
      row.classList.toggle('selected',chosen);
      row.classList.toggle('focused',cursor===row.dataset.id);
      row.setAttribute('aria-selected',String(chosen));
      row.tabIndex=row.dataset.id===currentId?0:-1;
    }
    grid.tabIndex=rows.length?-1:0;
    updateCommands();renderFooter();
  }
  function renderFooter() {
    const footer=$('#statusbar'), n=selection.size, active=current.jobs.filter(isActive);
    const total=visible.reduce((sum,j)=>sum+(Number(j.size)||0),0);
    const speed=active.reduce((sum,j)=>sum+(Number(j.speed)||0),0);
    const key=JSON.stringify([n,active.length,visible.length,total,speed,current.language,view.sidebar,current.jobs.length,current.settings.speedLimitKB]);
    if (key===latestFooter) {window.FluxTelemetry?.footer(footer);return;}
    latestFooter=key;footer.replaceChildren();
    const item=(ico,txt,extra='')=>{
      const part=el('span','status-item '+extra);part.append(icon(ico),label(txt));footer.append(part);
    };
    if (!view.sidebar) {
      const b=button('icon-button',tr('نمایش گروه‌ها','Show categories'),{'data-action':'toggleSidebar'});
      b.append(icon('view_sidebar'));footer.append(b);
    }
    item('folder_open',tr(`${visible.length} فایل`,`${visible.length} ${visible.length===1?'file':'files'}`),'status-count');
    if (n) item('check_box', tr(`${n} انتخاب`,`${n} selected`),'status-selection');
    item('database',fmtBytes(total),'status-size');
    footer.append(el('span','spacer'));
    if (current.settings.speedLimitKB) item('speed',fmtBytes(current.settings.speedLimitKB * 1024,true),'status-limit');
    item('downloading',tr(`${active.length} فعال`,`${active.length} active`),'status-active');
    item('south',fmtBytes(speed,true),'status-speed');
    window.FluxTelemetry?.footer(footer);
  }
  function render() { filterJobs();renderTree();renderRows(); }
  function chooseRow(id, event = {}) {
    if (event.shiftKey && anchor && visible.some(j=>j.id===anchor)) {
      const a=visible.findIndex(j=>j.id===id), b=visible.findIndex(j=>j.id===anchor);
      if (!event.ctrlKey && !event.metaKey) selection.clear();
      for (const j of visible.slice(Math.min(a,b),Math.max(a,b)+1)) selection.add(j.id);
    } else {
      if (event.ctrlKey || event.metaKey) {
        if (selection.has(id)) selection.delete(id); else selection.add(id);
      } else {selection.clear();selection.add(id);}
      anchor=id;
    }
    cursor=id; renderSelection();
  }
  function focusJob(id) {
    const row=$$('tbody .job-row',grid).find(r=>r.dataset.id===id);
    if (row) { row.focus({preventScroll:true});row.scrollIntoView?.({block:'nearest',inline:'nearest'}); }
  }
  function changeSort(key, fixed) {
    view.asc=fixed == null?(view.sort===key?!view.asc:!['updatedAt','createdAt'].includes(key)):fixed;
    view.sort=key;persistView();buildColumns();render();
  }
  function clearSelection() {selection.clear();anchor=null;cursor=null;renderSelection();}
  function selectAll() {for (const j of visible) selection.add(j.id);cursor=cursor || visible[0]?.id;renderSelection();}
  // Menu records use constants, never executable strings or HTML from a record.
  function menus(key, detail={}) {
    const selected=records(), job=selected[0], has=selected.length>0, one=selected.length===1;
    const active=selected.some(isActive), completed=current.jobs.some(j=>j.status==='completed');
    const anyRunning=current.jobs.some(isActive);
    const item=(id,title,glyph='',shortcut='',disabled=false,params=null,checked=null)=>({id,title,glyph,shortcut,disabled,params,checked});
    const sub=(id,title,glyph='',disabled=false)=>({sub:id,title,glyph,disabled});
    const options=item('settings',tr('تنظیمات','Options'),'settings','Alt + O');
    const add=item('add',tr('افزودن آدرس','Add new download'),'add','Ctrl + N');
    const batch=item('batch',tr('افزودن گروهی','Add batch'),'playlist_add');
    const clear=item('clearCompleted',tr('حذف همهٔ تکمیل‌شده‌ها','Clear completed'),'delete_sweep','',!completed);
    const stop=item('stop',tr('توقف دانلود','Stop download'),'stop_circle','',!active);
    const remove=item('delete',tr('حذف','Delete'),'delete','Del',!has||active);
    const resume=item('resume',tr('ادامهٔ دانلود','Resume download'),'play_arrow','',!selected.some(canResume));
    const redownload=item('redownload',tr('دانلود مجدد','Download again'),'refresh','',!one || active);
    const props=item('properties',tr('خصوصیات','Properties'),'info','Alt + Enter',!one);
    const fh=item('help',tr('راهنمای برنامه','Help contents'),'help','F1');
    const startQ=sub('startQueue',tr('آغاز صف','Start queue'),'playlist_play');
    const stopQ=sub('stopQueue',tr('توقف صف','Stop queue'),'stop');
    const sched=item('scheduler',tr('زمان‌بندی','Scheduler'),'alarm');
    const category=detail.category;
    const fileDone=one && job.status==='completed';
    const settings=current.settings;
    const helpItem=(topic,title,glyph='help_outline')=>item(`help:${topic}`,title,glyph,'',false,{topic});
    const check=(id,title,value,glyph='',params=null)=>item(id,title,glyph,'',false,params,value);
    switch(key) {
      case 'tasks': return [add,batch,item('paste',tr('افزودن گروهی از کلیپ‌بورد','Add batch from clipboard'),'content_paste','Ctrl + V'),
        item('grabber',tr('جمع‌آوری لینک‌ها','Run link grabber'),'travel_explore'),null,
        check('drop',tr('نمایش هدف رها کردن','Show drop target'),view.drop,'move_to_inbox'),null,
        sub('export',tr('صدور فهرست','Export'),'upload'),sub('import',tr('ورود فهرست','Import'),'download'),null,
        item('exit',tr('خروج','Exit'),'close','')];
      case 'file': return [stop,remove,item('resume',tr('دانلود اکنون','Download now'),'play_arrow','',!selected.some(canResume)), redownload,null,sub('priority',tr('اولویت','Priority'),'sort',!has),props];
      case 'downloads': return [
        item('pauseAll',tr('مکث همه','Pause all'),'pause','',!anyRunning),
        item('stopAll',tr('توقف همه','Stop all'),'pan_tool','',!anyRunning && !runningQueues.size),null,
        clear,null,item('find',tr('جست‌وجو','Find'),'search','Ctrl + F'),
        item('findNext',tr('نتیجهٔ بعدی','Find next'),'find_replace','F3',!visible.length),null,
        sched,startQ,stopQ,null,sub('speed',tr('محدودکنندهٔ سرعت','Speed limiter'),'speed'),null,options];
      case 'view': return [
        item('toggleSidebar',view.sidebar?tr('پنهان کردن گروه‌ها','Hide categories'):tr('نمایش گروه‌ها','Show categories'),'view_sidebar'),
        sub('arrange',tr('مرتب‌سازی بر اساس','Arrange files'),'sort'),sub('toolbar',tr('نوار ابزار','Toolbar'),'view_cozy'),
        sub('tray',tr('آیکون کنار ساعت','Tray icon'),'apps'),item('columns',tr('ویرایش ستون‌ها','Customize columns'),'view_column'),
        check('compact',tr('ردیف‌های فشرده','Compact rows'),view.compact),sub('appearance',tr('رنگ‌بندی','Appearance'),'contrast'),
        sub('font',tr('قلم','Font'),'text_fields'),null,sub('language',tr('زبان','Language'),'language')];
      case 'help': return [fh,helpItem('tutorials',tr('آموزش‌ها','Tutorials'),'school'),
        helpItem('schedule',tr('زمان‌بندی و صف‌ها','Scheduling & queues'),'alarm'),
        helpItem('grabber',tr('راهنمای جمع‌آوری لینک','Link grabber help'),'travel_explore'),
        item('tips',tr('نکتهٔ روز','Tip of the day'),'lightbulb'),item('atlas',tr('اطلس پنجره‌ها','Window atlas'),'view_quilt'),null,
        helpItem('home',tr('صفحهٔ اصلی','Home page'),'home'),helpItem('support',tr('پشتیبانی','Support'),'support_agent'),
        helpItem('updates',tr('بررسی نسخه','Check version'),'system_update_alt'),null,
        item('about',tr('دربارهٔ FluxDesk','About FluxDesk'),'info'),item('share',tr('معرفی به دوستان','Tell a friend'),'thumb_up')];
      case 'registration': return [
        item('order',tr('اطلاعات خرید','Purchase information'),'shopping_bag'),
        item('registration',tr('وضعیت ثبت نام','Registration status'),'verified')];
      case 'export':case 'import': return [
        item(key,tr('فهرست FluxDesk (JSON)','FluxDesk list (JSON)'),'data_object','',key==='export'&&!current.jobs.length,{format:'json'}),
        item(key,tr('فایل متنی','Text file'),'description','',key==='export'&&!current.jobs.length,{format:'text'})];
      case 'speed':return [check('limiterOn',tr('روشن','On'),settings.speedLimitKB>0),
        check('limiterOff',tr('خاموش','Off'),!settings.speedLimitKB),null,item('limiter',tr('تنظیمات محدودیت','Configure limit'),'speed')];
      case 'arrange': return [['createdAt',tr('ترتیب افزودن','Order added')],...headings().filter(([k])=>k!=='createdAt')].map(([k,t])=>check('sort',t,view.sort===k,'',{key:k}));
      case 'toolbar': return [item('customize',tr('سفارشی‌سازی نوار ابزار','Customize toolbar'),'tune'),null,
        check('large',tr('دکمه‌های بزرگ','Large buttons'),view.size!=='small'),
        check('small',tr('دکمه‌های کوچک','Small buttons'),view.size==='small'),
        check('labels',tr('عنوان دکمه‌ها','Button labels'),view.labels),null,helpItem('toolbar',tr('پوسته‌های نوار ابزار','Toolbar themes'),'palette'),
        check('expressive',tr('متریال اکسپرسیو','Material Expressive'),true)];
      case 'tray': return [helpItem('tray',tr('وضعیت اتصال به میزکار','Desktop integration status'),'info'),
        item('tray3D',tr('سه‌بعدی','3D style'),'','',true),
        item('trayClassic',tr('کلاسیک','Classic style'),'','',true,null,!!settings.nativeTray),
        item('trayNone',tr('پنهان','Hidden'),'','',true,null,!settings.nativeTray)];
      case 'font': return [...['Tahoma','Segoe UI','Arial','Verdana','Calibri'].map(f=>check('setFont',f,view.font===f,'',{font:f})),
        null,check('setFont',tr('قلم پیش‌فرض','Use default font'),!view.font,'',{font:''})];
      case 'language':return [['fa','فارسی'],['en','English']].map(([key,title])=>check('language',title,current.language===key,'',{language:key}));
      case 'appearance':return [['dark',tr('تاریک','Dark')],['light',tr('روشن','Light')],['system',tr('همگام با سیستم','System')]].map(([key,title])=>check('theme',title,(settings.theme||'dark')===key,'',{theme:key}));
      case 'context':return [
        item('open',tr('باز کردن','Open'),'open_in_new','Enter',!fileDone),
        item('openWith',tr('باز کردن با…','Open with…'),'open_in_browser','',!fileDone),
        item('folder',tr('باز کردن پوشه','Open folder'),'folder_open','',!one),null,
        item('move',tr('تغییر مسیر یا نام','Move / rename'),'drive_file_rename_outline','Ctrl + M',!one||active),null,
        redownload,null,resume,stop,null,item('refreshAddress',tr('بازبینی آدرس دانلود','Update download address'),'edit','',!one||active),
        item('copy',tr('کپی آدرس دانلود','Copy download address'),'content_copy','Ctrl + C',!has),
        item('progress',tr('وضعیت دانلود','Download status'),'monitoring','',!one),null,remove,null,
        sub('addQueue',tr('افزودن به صف','Add to queue'),'playlist_add',!has),
        sub('priority',tr('اولویت','Priority'),'sort',!has),
        item('removeQueue',tr('حذف از صف','Remove from queue'),'playlist_remove','',!selected.some(j=>j.queue)),null,
        sub('double',tr('عمل دابل کلیک','Double-click action'),'ads_click'),null,props];
      case 'priority':return [1,0,-1].map(priority=>check('setPriority',priorityText(priority),has&&selected.every(j=>(j.priority??0)===priority),'',{priority}));
      case 'double': return [['auto',tr('هوشمند','Automatic')],['open',tr('باز کردن','Open file')],['folder',tr('باز کردن پوشه','Open folder')],
        ['progress',tr('وضعیت دانلود','Download status')],['properties',tr('خصوصیات','Properties')]].map(([id,title])=>check('doubleMode',title,view.double===id,'',{mode:id}));
      case 'background': return [add,batch,item('paste',tr('چسباندن لینک','Paste URL'),'content_paste','Ctrl + V'),null,
        item('selectAll',tr('انتخاب همه','Select all'),'select_all','Ctrl + A',!visible.length),sub('arrange',tr('مرتب‌سازی','Arrange files'),'sort'),item('columns',tr('ستون‌ها','Columns'),'view_column'),options];
      case 'header':return [item('columns',tr('ستون‌ها…','Columns…'),'view_column'),null,
        ...headings().filter(([k])=>k!=='name').map(([k,t])=>check('column',t,columns().some(c=>c[0]===k),'',{key:k}))];
      case 'category':return [item('category',tr('افزودن گروه','Add category'),'create_new_folder','',false,{mode:'add'}),
        item('category',tr('ویرایش گروه','Edit category'),'edit','',!category,{mode:'edit',category}),
        item('category',tr('حذف گروه','Delete category'),'delete','',!category,{mode:'delete',category}),null,
        item('toggleSidebar',tr('پنهان کردن گروه‌ها','Hide categories'),'view_sidebar')];
      case 'queueContext': return [
        item('startQueue',tr('آغاز صف','Start queue'),'playlist_play','',false,{id:detail.id}),
        item('stopQueue',tr('توقف صف','Stop queue'),'stop','',false,{id:detail.id}),
        item('queue',tr('صف جدید','New queue'),'add'),sched];
      case 'projectContext': return [
        item('grabber',tr('پروژهٔ جدید','New project'),'add'),
        item('export',tr('صدور فهرست پروژه','Export project list'),'upload','',!current.jobs.some(j=>projectMembers.get(detail.id)?.has(j.id)),{format:'json',jobs:current.jobs.filter(j=>projectMembers.get(detail.id)?.has(j.id))}),
        item('projectRename',tr('تغییر نام پروژه','Rename project'),'edit','',!detail.id,{id:detail.id}),
        item('projectRemove',tr('حذف گروه‌بندی پروژه','Remove project grouping'),'delete','',!detail.id,{id:detail.id})];
      case 'startQueue':case 'stopQueue':case 'addQueue': return [
        ...current.queues.map(q=>item(key,queueName(q),'playlist_play','',false,{id:q.id})),
        null,item('queue',tr('صف جدید','New queue'),'add'),sched];
      default:return [];
    }
  }


  let rootTrigger=null, rootKey='', hoverTimer=0;
  function closeMenus(restore = false) {
    clearTimeout(hoverTimer);layer.replaceChildren();
    if (rootTrigger) {
      rootTrigger.classList.remove('active');
      rootTrigger.setAttribute('aria-expanded','false');
      if (restore) rootTrigger.focus({preventScroll:true});
    }
    rootKey='';rootTrigger=null;
  }
  function positionPopup(menu, anchor, child=false) {
    const pad=8, r=anchor?.getBoundingClientRect?.() || {left:anchor.x,top:anchor.y,bottom:anchor.y,right:anchor.x};
    const w=menu.offsetWidth,h=menu.offsetHeight;
    let x=child?r.right+2:r.left,y=child?r.top-5:r.bottom+4;
    if (child && (x+w>window.innerWidth-pad || (uiDirection()==='rtl' && r.left>=w+pad+2))) x=r.left-w-2;
    if (!child && y+h>window.innerHeight-pad && r.top>h) y=r.top-h-4;
    menu.style.left=`${Math.max(pad,Math.min(x,window.innerWidth-w-pad))}px`;
    menu.style.top=`${Math.max(pad,Math.min(y,window.innerHeight-h-pad))}px`;
  }
  function showMenu(key, anchor, opts={}) {
    const child=Boolean(opts.child);
    if (!child) {
      closeMenus();
      rootTrigger=anchor instanceof HTMLElement?anchor:null;rootKey=key;
      if (rootTrigger) {rootTrigger.classList.add('active');rootTrigger.setAttribute('aria-expanded','true');}
    } else {
      $$('.popup-menu.submenu',layer).forEach(n=>n.remove());
      $$('[aria-expanded=true]',layer).forEach(b=>b.setAttribute('aria-expanded','false'));
      anchor.setAttribute('aria-expanded','true');
    }
    const items=menus(key,opts.detail||{});
    const menu=el('div',`popup-menu${child?' submenu':''}`);
    menu.dataset.menu=key;menu.setAttribute('role','menu');menu.dir=uiDirection();
    menu.setAttribute('aria-label',anchor.getAttribute?.('aria-label') || key);
    menu.style.position='fixed';
    let lastSep=true;
    for (const it of items) {
      if (!it) {
        if (!lastSep) menu.append(el('hr'));lastSep=true;continue;
      }
      lastSep=false;
      const b=button('menu-item'+(['delete','clearCompleted'].includes(it.id)?' danger':''),it.title,
        {role:it.checked==null?'menuitem':'menuitemcheckbox','aria-checked':it.checked,'data-action':it.id,'data-submenu':it.sub});
      b.disabled=Boolean(it.disabled);b.tabIndex=-1;
      const art=el('span','menu-icon');
      if (it.checked) art.append(icon('check'));
      else if (it.glyph) art.append(icon(it.glyph));
      b.append(art,label(it.title,'menu-label'));
      if (it.shortcut) {const shortcut=el('kbd','',it.shortcut);shortcut.dir='ltr';b.append(shortcut);}
      if (it.sub) {
        b.setAttribute('aria-expanded','false');b.setAttribute('aria-haspopup','menu');
        b.append(icon(uiDirection()==='rtl'?'chevron_left':'chevron_right','menu-chevron'));
      }
      b.onpointerenter=()=>{
        clearTimeout(hoverTimer);
        if (child || b.disabled) return;
        hoverTimer=setTimeout(()=>{
          if (!b.isConnected) return;
          if (it.sub) showMenu(it.sub,b,{child:true});
          else {
            $$('.popup-menu.submenu',layer).forEach(n=>n.remove());
            $$('[aria-expanded=true]',layer).forEach(n=>n.setAttribute('aria-expanded','false'));
          }
        },155);
      };
      b.onclick=event=>{
        event.stopPropagation();
        if (it.sub) showMenu(it.sub,b,{child:true,focus:true});
        else {closeMenus(true); clickAction(it.id,it.params || {});}
      };
      menu.append(b);
    }
    // A long context menu can scroll independently of its fixed submenu.
    // Keep that flyout beside its owner; don't leave it floating when the
    // owning row has scrolled out of view.
    if (!child) menu.addEventListener('scroll',()=>{
      const owner=menu.querySelector('[aria-expanded=true]'), flyout=layer.querySelector('.submenu');
      if (!owner || !flyout) return;
      const box=menu.getBoundingClientRect(), row=owner.getBoundingClientRect();
      if (row.bottom<=box.top || row.top>=box.bottom) {
        flyout.remove();owner.setAttribute('aria-expanded','false');
      } else positionPopup(flyout,owner,true);
    });
    layer.append(menu);positionPopup(menu,anchor,child);
    if (opts.focus) $('button:not(:disabled)',menu)?.focus({preventScroll:true});
  }
  function rotateMenu(step) {
    const triggers=$$('.menu-trigger',nav);
    const i=triggers.indexOf(rootTrigger||document.activeElement);
    if (i<0) return false;
    const btn=triggers[(i+step+triggers.length)%triggers.length];
    if (rootKey) showMenu(btn.dataset.menu,btn,{focus:true});
    else btn.focus();
    return true;
  }
  function menuKeyboard(e) {
    const main=$('.popup-menu',layer),child=$('.submenu',layer);
    if (!main) return false;
    const currentMenu=child && !main.contains(document.activeElement)? child : main;
    const buttons=$$('button:not(:disabled)',currentMenu),i=buttons.indexOf(document.activeElement);
    if (e.key==='Escape') {
      if (child) {
        child.remove();
        const owner=$('[aria-expanded=true]',main);
        owner?.setAttribute('aria-expanded','false');owner?.focus();
      } else closeMenus(true);
    } else if (e.key==='Tab') { closeMenus();return false; }
    else if (e.key==='ArrowDown' || e.key==='ArrowUp') {
      const next=(i<0?(e.key==='ArrowDown'?0:buttons.length-1):i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
      buttons[next]?.focus();
    } else if (e.key==='Home' || e.key==='End') buttons[e.key==='Home'?0:buttons.length-1]?.focus();
    else if (e.key==='ArrowRight' || e.key==='ArrowLeft') {
      const step=e.key==='ArrowRight'?1:-1;
      if (child && currentMenu===child) {
        child.remove();const owner=$('[aria-expanded=true]',main);owner?.setAttribute('aria-expanded','false');owner?.focus();
      } else if (buttons[i]?.dataset.submenu && (step===1 || uiDirection()==='rtl')) buttons[i]?.click();
      else rotateMenu(step);
    } else if (e.key==='Enter' || e.key===' ') buttons[i>=0?i:0]?.click();
    else if (e.key.length===1&&!e.ctrlKey&&!e.metaKey) {
      const prefix=textNorm(e.key);
      buttons.slice(i+1).concat(buttons.slice(0,i+1)).find(b=>textNorm(b.getAttribute('aria-label')).startsWith(prefix))?.focus();
    } else return false;
    e.preventDefault();return true;
  }
  function configure(mode) {
    if (shellConfig.open) return;
    const isCols=mode==='columns';
    const catalog=isCols?headings():tools();
    let enabled=(isCols?columns():ordered(tools(),view.tools,defaultTools)).map(r=>r[0]);
    let order=enabled.concat(catalog.map(c=>c[0]).filter(k=>!enabled.includes(k)));
    let widths={...view.widths};
    const head=el('div','config-head'),title=el('h2','',isCols?tr('انتخاب ستون‌ها','Customize columns'):tr('سفارشی‌سازی نوار ابزار','Customize toolbar'));
    title.id='config-title';
    const close=button('icon-button',tr('بستن','Close'));close.append(icon('close'));close.onclick=()=>shellConfig.close();
    head.append(title,close);
    const form=el('form'),main=el('div','config-main'),foot=el('div','config-actions');
    const make=(text,fn,primary=false)=>{const b=button(`btn${primary?' primary':''}`,text);b.textContent=text;b.onclick=fn;return b;};
    function populate(focus) {
      const pos=main.scrollTop;
      main.replaceChildren();
      order.forEach((id,i)=>{
        const row=el('div','config-row'),[,title,size]=catalog.find(e=>e[0]===id);
        const cb=el('input');cb.type='checkbox';cb.checked=enabled.includes(id);cb.id='config-'+id;
        cb.disabled=isCols&&id==='name';
        cb.onchange=()=>{enabled=enabled.filter(x=>x!==id);if (cb.checked) enabled.push(id);};
        const desc=el('label','',title);desc.htmlFor=cb.id;row.append(cb,desc);
        if (isCols) {
          const input=el('input');input.type='number';input.min=id==='queue'?'36':'65';input.max='1200';input.value=widths[id]||size;
          input.setAttribute('aria-label',tr(`پهنای ${title} به پیکسل`,`${title} width in pixels`));
          input.oninput=()=>{widths[id]=clamp(+input.value,+input.min,1200)};row.append(input);
        } else row.append(el('span','config-space'));
        for (const [dir,glyph,txt] of [[-1,'arrow_upward',tr('بالا','Up')],[1,'arrow_downward',tr('پایین','Down')]]) {
          const move=button('icon-button',`${title} · ${txt}`);move.append(icon(glyph));move.title=txt;
          move.disabled=i+dir<0||i+dir>=order.length;
          move.onclick=()=>{[order[i],order[i+dir]]=[order[i+dir],order[i]];populate(id);};row.append(move);
        }
        main.append(row);
      });
      if (focus) {
        main.scrollTop=pos;
        const cb=document.getElementById('config-'+focus);cb?.scrollIntoView?.({block:'nearest'});cb?.focus({preventScroll:true});
      }
    }
    function apply() {
      const chosen=order.filter(id=>enabled.includes(id));
      if (!chosen.length || !form.reportValidity()) return;
      if (isCols) {view.columns=chosen;view.widths=widths;}
      else view.tools=chosen;
      shellConfig.close();persistView();buildChrome();render();
    }
    foot.append(make(tr('پیش‌فرض','Reset'),()=>{
      enabled=isCols?defaultCols():defaultTools();order=catalog.map(c=>c[0]);widths={};populate();
    }),make(tr('انصراف','Cancel'),()=>shellConfig.close()),make(tr('ذخیره','Save'),apply,true));
    form.onsubmit=e=>{e.preventDefault();apply();};form.append(head,main,foot);
    shellConfig.replaceChildren(form);shellConfig.dir=uiDirection();populate();shellConfig.showModal();
  }

  // Queue dispatch is live while the application is open. Only queued/paused
  // records explicitly belonging to this queue are eligible. A read-only list
  // poll never starts unqueued jobs. Slots are bounded by both queue and app.
  async function dispatchQueue(id) {
    const run=runningQueues.get(id);
    if (!run || run.busy) return;
    const queue=current.queues.find(q=>q.id===id);
    if (!queue) { runningQueues.delete(id);return; }
    const candidates=current.jobs.filter(j=>j.queue===id);
    let slots=Math.min(clamp(+queue.maxConcurrent||2,1,12)-candidates.filter(isActive).length,
      clamp(+current.settings.maxConcurrent||3,1,12)-current.jobs.filter(isActive).length);
    const p = Array.isArray(queue.order)?queue.order:[];
    const rank = j => p.indexOf(j.id)<0 ? p.length : p.indexOf(j.id);
    const waiting=candidates.filter(j=>canResume(j)&&!run.started.has(j.id) && j.status!=='cancelled').sort((a,b)=>(b.priority??0)-(a.priority??0)||rank(a)-rank(b));
    if (!waiting.length&&!candidates.some(isActive)) {
      runningQueues.delete(id);return;
    }
    run.busy=true;
    try {
      for (const j of waiting) {
        if (slots<=0 || runningQueues.get(id)!==run) break;
        if (inFlight.has(j.id)) continue;
        run.started.add(j.id); inFlight.add(j.id);slots--;
        try { await invoke('job_action',{id:j.id,action:'start'}); }
        catch(e) {report(e);}
        finally {inFlight.delete(j.id);}
      }
    } finally {run.busy=false;}
  }
  async function startQueue(id, notify = true) {
    const q=current.queues.find(queue=>queue.id===id);
    if (!q) return;
    if (inDesktop && current.settings.nativeScheduler) {
      await invoke('queue_action',{id,action:'start'});await refresh(false);return;
    }
    const pending=current.jobs.some(j=>j.queue===id && canResume(j) && j.status!=='cancelled');
    if (!pending) {
      if (notify) toast(tr('فایلی در انتظار این صف نیست.','This queue has no waiting files.'));
      return;
    }
    if (!runningQueues.has(id)) runningQueues.set(id,{started:new Set(),busy:false});
    await dispatchQueue(id);
    if (!inDesktop) runningQueues.delete(id);
    await refresh(false);
  }
  async function stopQueue(id) {
    if (inDesktop && current.settings.nativeScheduler) {
      await invoke('queue_action',{id,action:'stop'});await refresh(false);return;
    }
    const run=runningQueues.get(id);
    runningQueues.delete(id);
    const selected=current.jobs.filter(j=>j.queue===id && (isActive(j) || (run?.started.has(j.id)&& j.status==='queued')));
    if (selected.length) await jobAction(selected,'pause');
    else toast(tr('صف فعالی برای توقف وجود ندارد.','No active transfers in this queue.'));
  }
  function scheduleTick(now=new Date()) {
    if (!inDesktop || !initialized || current.settings.nativeScheduler) return;
    const pad=n=>String(n).padStart(2,'0');
    const date=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
    const time=`${pad(now.getHours())}:${pad(now.getMinutes())}`;
    for (const q of current.queues) {
      if (!q.enabled) continue;
      const eligible=d=>q.mode==='daily'||(q.mode==='weekly' && Array.isArray(q.days) && q.days.includes(d.getDay()))||
        (q.mode==='once' && q.date===`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`);
      for (const isStop of [false,true]) {
        const target=isStop?q.endTime:q.startTime;
        if (time!==target || (isStop && !q.stopEnabled)) continue;
        const effective=new Date(now);
        if (isStop && q.endTime<q.startTime) effective.setDate(effective.getDate()-1);
        if (!eligible(effective)) continue;
        const key=`${date}:${time}:${q.id}:${isStop}`;
        if (scheduled.has(key)) continue;
        scheduled.add(key);
        if (scheduled.size>256) scheduled.delete(scheduled.values().next().value);
        view.fired=Array.from(scheduled); persistView();
        (isStop ? stopQueue(q.id):startQueue(q.id,false)).catch(report);
      }
    }
  }
  async function jobAction(items, op) {
    let firstError;
    // First pause pending work, then free active slots. Otherwise a pending job
    // could start in the gap between pausing two running transfers.
    if (op==='pause'||op==='stop') items=[...items].sort((a,b)=>Number(!!b.waitingToStart)-Number(!!a.waitingToStart));
    for (const j of items) {
      if (inFlight.has(j.id)) continue;
      inFlight.add(j.id);
      try { await invoke('job_action',{id:j.id,action:op}); }
      catch (e) { firstError ||= e; }
      finally {inFlight.delete(j.id);}
    }
    await refresh(false);
    if (firstError) throw firstError;
  }
  async function patchJobs(jobs, patch) {
    for (const job of jobs) await invoke('update_job',{id:job.id,patch});
    await refresh(false);
  }
  async function alterSettings(patch) {
    await invoke('save_settings',{settings:patch});
    await refresh();
  }


  function showDropTarget() {
    $('.drop-target')?.remove();
    if (!view.drop) return;
    const title=tr('رها کردن لینک یا افزودن آدرس','Drop link here, or click to add URL');
    const target=button('drop-target icon-button',title,{title,'data-action':'add'});
    target.append(icon('move_to_inbox'));target.ondblclick=()=>{view.drop=false;persistView();showDropTarget()};
    target.oncontextmenu=e=>{e.preventDefault();view.drop=false;persistView();showDropTarget()};
    app.append(target);
  }
  function pastedUrls(text) {
    return [...new Set(String(text||'').split(/\s+/).filter(s=>{
      if (!/^https?:\/\//i.test(s) || s.length>8192) return false;
      try { const u=new URL(s);return !!u.hostname&&!u.username&&!u.password; } catch { return false; }
    }))].slice(0,500);
  }
  function useUrls(text, forceBatch=false) {
    const urls=pastedUrls(text);
    if (!urls.length) {toast(tr('لینک مستقیم HTTP یا HTTPS پیدا نشد.','No direct HTTP or HTTPS links found.'));return;}
    if (forceBatch || urls.length>1) return open('batch',{urls});
    return open('add',{url:urls[0]});
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const tmp=el('textarea');tmp.value=text;tmp.readOnly=true;
      tmp.style.position='fixed';tmp.style.top='-400px';document.body.append(tmp);tmp.select();
      let ok=false;try{ok=document.execCommand('copy')}finally{tmp.remove();}
      if (!ok) throw new Error(tr('دسترسی به کلیپ‌بورد ممکن نیست.','Clipboard unavailable.'));
    }
    toast(tr('آدرس کپی شد.','Address copied.'),'success');
  }
  function primaryAction(job) {
    if (view.double && view.double!=='auto') return clickAction(view.double,{job});
    return job.status==='completed'?clickAction('open',{job}):open('progress',{job});
  }
  function editProject(id, remove) {
    const project=projects.find(p=>p.id===id);
    if (!project || shellConfig.open) return;
    const form=el('form'),head=el('div','config-head'),foot=el('div','config-actions');
    const title=el('h2','',remove?tr('حذف گروه‌بندی پروژه؟','Remove project grouping?'):tr('تغییر نام پروژه','Rename project'));
    title.id='config-title';head.append(title);
    const main=el('div','config-main');
    const field=el('input');field.value=project.name;field.required=true;field.maxLength=90;field.dir='auto';field.style.width='100%';
    field.setAttribute('aria-label',tr('نام پروژه','Project name'));
    main.append(remove ? label(tr('دانلودها و فایل‌های ذخیره‌شده حفظ می‌شوند.','Downloads and saved files will be kept.')) : field);
    const close=button('btn',tr('انصراف','Cancel'));close.textContent=close.getAttribute('aria-label');close.onclick=()=>shellConfig.close();
    const apply=button('btn primary',remove?tr('حذف گروه','Remove grouping'):tr('ذخیره','Save'));
    apply.textContent=apply.getAttribute('aria-label');apply.type='submit';foot.append(close,apply);
    form.onsubmit=async e=>{
      e.preventDefault();if (!remove && !field.value.trim()) {field.focus();return;}
      apply.disabled=true;
      try {
        const base=remove ? projects.filter(p=>p.id!==id) : projects.map(p=>p.id===id?{...p,name:field.value.trim()}:p);
        await alterSettings({grabberProjects:base});shellConfig.close();
      } catch(e){apply.disabled=false;report(e);}
    };
    form.append(head,main,foot);shellConfig.replaceChildren(form);shellConfig.dir=uiDirection();shellConfig.showModal();
    if (!remove) {field.focus();field.select();}
  }
  async function action(name, detail={}) {
    const chosen=detail.jobs || (detail.job?[detail.job]:records()), job=detail.job || chosen[0];
    const selectedQueue=detail.id || current.activeQueue || current.queues[0]?.id;
    const visibleCategory=current.activeCategory.startsWith('grabber') ? undefined : current.activeCategory.split(':')[1];
    if (name?.startsWith('help:')) return open('help',{topic:name.slice(5)});
    switch(name) {
      case 'add':return open('add',{url:detail.url||'',category:current.activeQueue?undefined:visibleCategory,queue:current.activeQueue});
      case 'batch':case 'grabber':case 'settings':case 'queue':case 'tips':case 'help':case 'registration':
      case 'about':case 'share':case 'limiter':case 'import':case 'find':case 'category':
        return open(name,detail);
      case 'order':return open('registration',{mode:'order'});
      case 'saveGrabberProject': {
        const ids=[...new Set((detail.ids || []).filter(id=>typeof id==='string'&&id))];
        if (!ids.length) return;
        const id='links-'+Date.now().toString(36), name=String(detail.name || '').trim().slice(0,90) || tr('پروژهٔ ','Project ')+fmtDate(Date.now());
        await alterSettings({grabberProjects:[{id,name,ids},...projects]});
        if (!expanded.has('grabber')) toggleGroup('grabber');
        selectFilter('grabber:'+id);return;
      }
      case 'projectRename':case 'projectRemove':return editProject(detail.id,name==='projectRemove');
      case 'scheduler':return open(name,{...detail,id:selectedQueue,queue:current.queues.find(q=>q.id===selectedQueue)});
      case 'atlas':return import('./atlas.js').then(m=>m.openAtlas());
      case 'export':return open('export',{...detail,jobs:chosen});
      case 'paste': {
        let links;
        try { links=await navigator.clipboard.readText(); }
        catch {return open('batch',{urls:[],clipboard:true});}
        return useUrls(links,true);
      }
      case 'exit':
        if (inDesktop) return invoke('quit_app');
        toast(tr('این پیش‌نمایش را با بستن تب مرورگر ببندید.','Close this browser tab to exit the preview.'));return;
      case 'copy': {
        const text=detail.url || chosen.map(j=>j.url).filter(Boolean).join('\n');
        if (text) return copyText(text);return;
      }
      case 'open':case 'openWith':case 'folder':
        if (!job) return;
        if (name==='openWith') return invoke('open_with',{id:job.id});
        return invoke('open_job',{id:job.id,folder:name==='folder'});
      case 'redownload':
        if (!job || isActive(job)) return;
        return open('add',{url:job.url,category:job.category,queue:job.queue});
      case 'move':case 'progress':case 'properties':case 'refreshAddress':
        if (job) return open(name==='refreshAddress'?'properties':name,{job,tab:detail.tab,focus:name==='refreshAddress'?'url':undefined});
        return;
      case 'stop':return jobAction(chosen.filter(isActive),'pause');
      case 'pauseAll':case 'stopAll':
        runningQueues.clear();
        if (inDesktop && current.settings.nativeScheduler) {
          await invoke('queue_action',{id:'',action:name==='stopAll'?'stop_all':'pause_all'});
          return refresh(false);
        }
        return jobAction(current.jobs.filter(isActive),name==='stopAll'?'stop':'pause');
      case 'resume': {
        const jobs=chosen.filter(canResume);
        if (!jobs.length) return;
        await jobAction(jobs,'resume');
        if (jobs.length===1 && current.settings.showProgress!==false) return open('progress',{job:byID(jobs[0].id)||jobs[0]});
        return;
      }
      case 'delete':case 'clearCompleted': {
        const remove=name==='clearCompleted'?current.jobs.filter(j=>j.status==='completed'):chosen.filter(j=>!isActive(j));
        if (remove.length) return open('delete',{jobs:remove,job:remove[0]});
        return;
      }
      case 'addQueue':case 'removeQueue': if (chosen.length) return patchJobs(chosen,{queue:name==='addQueue'?selectedQueue:''});return;
      case 'setPriority': if(chosen.length&&[-1,0,1].includes(detail.priority))return patchJobs(chosen,{priority:detail.priority});return;
      case 'startQueue':return startQueue(selectedQueue);
      case 'stopQueue':return stopQueue(selectedQueue);
      case 'limiterOn':if (current.settings.speedLimitKB>0) return; return open('limiter');
      case 'limiterOff':return alterSettings({speedLimitKB:0});
      case 'search':
        searchScope=Array.isArray(detail.ids)?new Set(detail.ids):null;
        search.value=String(detail.query||'');selectFilter('all');
        if (visible.length) {chooseRow(visible[0].id);focusJob(visible[0].id);}
        else search.focus();
        return;
      case 'findNext':
        if (visible.length) {
          const next=visible[(visible.findIndex(j=>j.id===cursor)+1)%visible.length];chooseRow(next.id);focusJob(next.id);
        } else search.focus();
        return;
      case 'resetFilter':searchScope=null;search.value='';selectFilter('all');return;
      case 'clearSelection':clearSelection();return;
      case 'selectAll':selectAll();return;
      case 'theme':return alterSettings({theme:detail.theme || (document.documentElement.dataset.theme==='dark'?'light':'dark')});
      case 'language':return alterSettings({language:detail.language || (current.language==='fa'?'en':'fa')});
      case 'columns':case 'customize':return configure(name);
      case 'sort':changeSort(detail.key);return;
      case 'column':{
        const keys=columns().map(c=>c[0]);view.columns=keys.includes(detail.key)?keys.filter(k=>k!==detail.key):keys.concat(detail.key);break;
      }
      case 'toggleSidebar':view.sidebar=!view.sidebar; break;
      case 'compact':view.compact=!view.compact;break;
      case 'small':case 'large':view.size=name;break;
      case 'labels':view.labels=!view.labels;break;
      case 'setFont':view.font=detail.font;break;
      case 'doubleMode':view.double=detail.mode;break;
      case 'drop':view.drop=!view.drop;showDropTarget();break;
      case 'expressive':view.labels=true;view.size='large';break;
      case 'refresh':return refresh();
      default: throw new Error(tr('این عملیات در دسترس نیست.','Unsupported action.'));
    }
    persistView();buildChrome();render();
  }
  function chime() {
    if (!current.settings.playSounds || !window.AudioContext) return;
    try {
      const ctx=new AudioContext(), gain=ctx.createGain();gain.connect(ctx.destination);
      const time=ctx.currentTime;
      [659.26,987.77].forEach((frequency,i)=>{
        const osc=ctx.createOscillator(), start=time+i*0.115;
        osc.frequency.value=frequency;
        gain.gain.setValueAtTime(.001,start);gain.gain.exponentialRampToValueAtTime(.045,start+.02);
        gain.gain.exponentialRampToValueAtTime(.001,start+.11);
        osc.connect(gain);osc.start(start);osc.stop(start+.12);
      });
      setTimeout(()=>ctx.close().catch(()=>{}),500);
    } catch {}
  }
  function notifyTransitions(previous) {
    if (!initialized || !inDesktop) return;
    const before = new Map(previous.map(j=>[j.id,j.status]));
    const completed=current.jobs.filter(j=>j.status==='completed' && before.has(j.id) && before.get(j.id)!=='completed');
    if (!completed.length) return;
    chime();
    for (const j of completed) {
      if (window.FluxDialogs?.isOpen?.('progress',j.id)) continue;
      if (current.settings.showComplete && !$('dialog[open]')) open('complete',{job:j}).catch(report);
      else toast(tr(`دانلود کامل شد: ${j.name}`,`Download complete: ${j.name}`),'success');
    }
  }
  let configPending=0, lastConfig=0;
  async function refresh(withConfig=true) {
    const seq=++requestSerial;
    // A sibling can invalidate jobs before this window's initial load finishes.
    if (!initialized) withConfig=true;
    if (withConfig) configPending++;
    try {
      const [jobs,queues,settings]=await Promise.all([invoke('list_jobs'),withConfig?invoke('list_queues'):null,withConfig?invoke('get_settings'):null]);
      // A faster jobs-only snapshot must not discard a pending settings update.
      if (seq<lastApplied && (!withConfig || seq<lastConfig)) return;
      const previous=current.jobs;
      if (seq>=lastApplied) {
        lastApplied=seq;
        current.jobs=Array.isArray(jobs)?jobs:[];
        window.FluxTelemetry?.sample(current.jobs);
      }
      if (withConfig) {
        lastConfig=seq;
        const old=JSON.stringify([current.language,current.settings.theme,current.settings.accent,current.categories,current.queues]);
        current.settings=settings || {};
        syncProjects();
        current.queues=Array.isArray(queues)&&queues.length?queues:[{id:'main',name:'صف اصلی'}];
        current.language=current.settings.language==='en'?'en':'fa';
        current.categories=Array.isArray(current.settings.categories) && current.settings.categories.length ? current.settings.categories : categoryDefaults();
        const filterKey=current.activeCategory.split(':')[1];
        const scope=current.activeCategory.startsWith('grabber:') ? projects : current.activeQueue ? current.queues : current.categories;
        if (filterKey && !scope.some(o=>o.id===filterKey)) {
          current.activeCategory='all';current.activeQueue=null;
        }
        if (!initialized || old!==JSON.stringify([current.language,current.settings.theme,current.settings.accent,current.categories,current.queues])) {
          buildChrome();if(!task)showDropTarget();
          for (const row of $$('tbody .job-row',grid)) row._renderKey=null;
        }
      }
      lastError='';
      if (!task) {render();notifyTransitions(previous);}
      else window.FluxTasks.reconcile(current.jobs);
      if (!initialized) {
        initialized=true;
        if (task) {void window.FluxTasks.boot();return;}
        if (current.settings.startTips) open('tips').catch(report);
        scheduleTick();
      }
    } catch (e) {
      const msg=errorText(e);
      if (lastError!==msg) report(e);
      lastError=msg;if(!task)render();
    } finally {if (withConfig) configPending--;}
  }
  async function poll() {
    if (!inDesktop || pollPending || configPending) return;
    pollPending=true;
    try {
      await refresh(!initialized);
      if(task)return;
      for (const id of runningQueues.keys()) await dispatchQueue(id);
      scheduleTick();
    } catch (e) {report(e);}
    finally {pollPending=false;}
  }


  let sizing=false;
  function bindManagerEvents() {
  let dragColumn='', dragDepth=0;
  function setSidebarWidth(width) {
    view.width=clamp(Math.round(width),160,Math.min(460,Math.floor(innerWidth*.47)));
    setSidebar();
  }
  function mouseResize(e,move,done) {
    if (e.button!==0) return;
    e.preventDefault();e.stopPropagation();sizing=true;
    const start=e.clientX,previous=document.body.style.cursor;
    document.body.style.cursor='col-resize';
    const resize=ev=>move(ev.clientX-start);
    const up=()=>{
      document.removeEventListener('pointermove',resize);
      document.removeEventListener('pointerup',up);
      document.removeEventListener('pointercancel',up);
      document.body.style.cursor=previous;done();persistView();setTimeout(()=>{sizing=false;fitColumns()},0);
    };
    document.addEventListener('pointermove',resize);document.addEventListener('pointerup',up);document.addEventListener('pointercancel',up);
  }
  splitter.onpointerdown=e=>{
    const first=$('#sidebar').getBoundingClientRect().width;
    mouseResize(e,dx=>setSidebarWidth(first+dx),()=>{});
  };
  splitter.ondblclick=()=>{
    delete view.width;workspace.style.removeProperty('--sidebar-width');setSidebar();persistView();
  };
  splitter.onkeydown=e=>{
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();setSidebarWidth($('#sidebar').getBoundingClientRect().width+(e.key==='ArrowLeft'?-10:10));persistView();
  };
  grid.addEventListener('pointerdown',e=>{
    const edge=e.target.closest('.column-resize');
    if (!edge) return;
    const th=edge.closest('th'), k=th.dataset.column, c=grid.querySelector(`col[data-column="${k}"]`);
    const start=th.getBoundingClientRect().width,width=parseInt(grid.style.minWidth,10)-start;
    mouseResize(e,dx=>{
      const w=clamp(Math.round(start+dx),k==='queue'?36:65,1200);
      view.widths={...view.widths,[k]:w};c.style.width=`${w}px`;grid.style.minWidth=`${Math.ceil(width+w)}px`;
    },buildColumns);
  });
  grid.addEventListener('dragstart',e=>{
    const th=e.target.closest('th');
    if (!th || sizing) {e.preventDefault();return;}
    dragColumn=th.dataset.column;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',dragColumn);
  });
  grid.addEventListener('dragend',()=>{dragColumn=''});
  grid.addEventListener('dragover',e=>{if (dragColumn) e.preventDefault()});
  grid.addEventListener('drop',e=>{
    if (!dragColumn) return;
    e.preventDefault();e.stopPropagation();
    const k=e.target.closest('th')?.dataset.column;
    if (k && k!==dragColumn) {
      const list=columns().map(c=>c[0]),from=list.indexOf(dragColumn),to=list.indexOf(k);
      if (from>=0 && to>=0) {
        list.splice(from,1);list.splice(to,0,dragColumn);view.columns=list;persistView();buildColumns();render();
      }
    }
    dragColumn='';
  });
  grid.addEventListener('click',e=>{
    const th=e.target.closest('th');
    if (th) {
      if (!sizing && !e.target.closest('.column-resize')) changeSort(th.dataset.column);
      return;
    }
    const row=e.target.closest('tr.job-row');
    if (!row) return;
    chooseRow(row.dataset.id,e);row.focus({preventScroll:true});
  });
  grid.addEventListener('dblclick',e=>{
    const row=e.target.closest('.job-row');
    if (row) {const job=byID(row.dataset.id);if(job) primaryAction(job);}
  });
  grid.addEventListener('keydown',e=>{
    if (e.target.closest('th') && ['Enter',' '].includes(e.key)) {
      e.preventDefault();const key=e.target.closest('th').dataset.column;
      changeSort(key);$(`th[data-column="${key}"]`,grid)?.focus();return;
    }
    const row=e.target.closest('.job-row');
    if (!row || !visible.length) return;
    const i=visible.findIndex(j=>j.id===row.dataset.id);
    const n={ArrowDown:i+1,ArrowUp:i-1,PageDown:i+Math.max(1,Math.floor(scroller.clientHeight/row.offsetHeight)-1),
      PageUp:i-Math.max(1,Math.floor(scroller.clientHeight/row.offsetHeight)-1),Home:0,End:visible.length-1}[e.key];
    if (n!=null) {
      e.preventDefault();const next=visible[clamp(n,0,visible.length-1)];if (!next) return;
      if (e.ctrlKey&&!e.shiftKey) {cursor=next.id;renderSelection();}
      else chooseRow(next.id,e);
      focusJob(next.id);
    } else if (e.key==='ContextMenu'||(e.key==='F10'&&e.shiftKey)) {
      e.preventDefault();if (!selection.has(row.dataset.id)) chooseRow(row.dataset.id);
      const r=row.getBoundingClientRect();showMenu('context',{x:r.left+50,y:r.bottom},{focus:true});
    } else if (e.key===' ') {
      e.preventDefault();chooseRow(row.dataset.id,{ctrlKey:true});
    } else if (e.key==='Enter') {
      e.preventDefault();
      if (!selection.has(row.dataset.id)) chooseRow(row.dataset.id);
      if (e.altKey) clickAction('properties',{job:visible[i]});
      else primaryAction(visible[i]);
    }
  });
  tree.addEventListener('click',e=>{
    const b=e.target.closest('.tree-item');if (!b) return;
    const id=b.dataset.filter;
    if (e.target.closest('.tree-chevron') && b.hasAttribute('aria-expanded')) toggleGroup(id);
    else selectFilter(id);
  });
  tree.addEventListener('dblclick',e=>{
    const b=e.target.closest('.tree-item');
    if (!b || e.target.closest('.tree-chevron')) return;
    if (b.dataset.filter==='grabber') clickAction('grabber');
    else if (b.dataset.filter.startsWith('queues:')) clickAction('scheduler',{id:b.dataset.filter.slice(7)});
    else if (b.hasAttribute('aria-expanded')) toggleGroup(b.dataset.filter);
  });
  tree.addEventListener('keydown',e=>{
    const b=e.target.closest('.tree-item');if (!b) return;
    const key=b.dataset.filter;
    const nodes=$$('.tree-item',tree),i=nodes.indexOf(b);
    if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
      e.preventDefault();nodes[e.key==='Home'?0:e.key==='End'?nodes.length-1:clamp(i+(e.key==='ArrowDown'?1:-1),0,nodes.length-1)]?.focus();
    } else if (['ArrowRight','ArrowLeft'].includes(e.key)) {
      e.preventDefault();
      if (e.key==='ArrowLeft'&&key.includes(':')) nodes.find(item=>item.dataset.filter===key.split(':')[0])?.focus();
      else if (b.hasAttribute('aria-expanded')) {
        if (expanded.has(key)!==(e.key==='ArrowRight')) toggleGroup(key);
        else if (e.key==='ArrowRight') nodes[i+1]?.focus();
      }
    }
  });
  function context(e,key,detail={}) {
    e.preventDefault();showMenu(key,{x:e.clientX,y:e.clientY},{detail});
  }
  app.addEventListener('contextmenu',e=>{
    if (e.target.closest('input,textarea')) return;
    if (e.target.closest('.toolbar')) return context(e,'toolbar');
    if (e.target.closest('.sidebar')) {
      const k=e.target.closest('[data-filter]')?.dataset.filter || '';
      const id=k.split(':')[1];
      if (k.startsWith('grabber')) return context(e,'projectContext',{id});
      if (k.startsWith('queues')) return context(e,'queueContext',{id});
      return context(e,'category',{category:current.categories.find(c=>c.id===id)});
    }
    if (e.target.closest('thead')) return context(e,'header');
    const row=e.target.closest('.job-row');
    if (row) {
      if (!selection.has(row.dataset.id)) chooseRow(row.dataset.id);
      return context(e,'context');
    }
    if (e.target.closest('.downloads')) return context(e,'background');
    e.preventDefault();
  });
  app.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if (!b || b.disabled) {
      if (e.target===scroller) clearSelection();
      return;
    }
    const menu=b.dataset.menu || b.dataset.queueMenu;
    if (menu) {
      if (rootTrigger===b) closeMenus(true);
      else showMenu(menu,b,{focus:e.detail===0});
      return;
    }
    if (b.dataset.action) clickAction(b.dataset.action);
  });
  nav.addEventListener('pointerover',e=>{
    const btn=e.target.closest('.menu-trigger');if (!btn||!nav.contains(rootTrigger)||btn===rootTrigger) return;
    showMenu(btn.dataset.menu,btn);
  });
  nav.addEventListener('keydown',e=>{
    if (rootKey) return;
    if (['ArrowLeft','ArrowRight'].includes(e.key)) {e.preventDefault();rotateMenu(e.key==='ArrowRight'?1:-1);}
    else if (e.key==='ArrowDown') {e.preventDefault();showMenu(e.target.dataset.menu,e.target,{focus:true});}
  });
  bar.addEventListener('keydown',e=>{
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    const bs=$$('button:not(:disabled)',bar),i=bs.indexOf(e.target);
    if (i<0) return;
    e.preventDefault();
    bs[e.key==='Home'?0:e.key==='End'?bs.length-1:(i+(e.key==='ArrowLeft'?-1:1)+bs.length)%bs.length].focus();
  });
  search.addEventListener('input',()=>{searchScope=null;scroller.scrollTop=0;render()});
  search.addEventListener('keydown',e=>{
    if (e.key==='Escape') {e.preventDefault();searchScope=null;search.value='';render();search.blur();}
    if (e.key==='Enter' || e.key==='ArrowDown') {
      e.preventDefault();if (visible.length) {chooseRow(visible[0].id);focusJob(visible[0].id);}
    }
  });
  function editable(n) {return !!n?.closest?.('input,textarea,select,[contenteditable=true]');}
  document.addEventListener('pointerdown',e=>{
    if (!layer.contains(e.target) && !e.target.closest('[data-menu],[data-queue-menu]')) closeMenus();
  });
  document.addEventListener('keydown',e=>{
    if (e.defaultPrevented || e.isComposing || $('dialog[open]')) return;
    if (rootKey) {menuKeyboard(e);return;}
    const ctrl=e.ctrlKey || e.metaKey;
    if (ctrl && e.code==='KeyF') {e.preventDefault();search.focus();search.select();return;}
    if (e.key==='F3') {e.preventDefault();clickAction('findNext');return;}
    if (e.key==='F1') {e.preventDefault();clickAction('help');return;}
    if (editable(e.target)) return;
    if (ctrl && e.code==='KeyN') {e.preventDefault();clickAction('add');}
    else if (ctrl && e.code==='KeyA') {e.preventDefault();selectAll();}
    else if (ctrl && e.code==='KeyC' && selection.size) {e.preventDefault();clickAction('copy');}
    else if (ctrl && e.code==='KeyM' && selection.size===1 && !records().some(isActive)) {e.preventDefault();clickAction('move');}
    else if (e.altKey && e.code==='KeyO') {e.preventDefault();clickAction('settings');}
    else if (e.key==='F10') {e.preventDefault();$('.menu-trigger',nav)?.focus();}
    else if (e.key==='Delete' && selection.size && !records().some(isActive)) {e.preventDefault();clickAction('delete');}
    else if (e.key==='Escape') clearSelection();
  });
  document.addEventListener('paste',e=>{
    if (editable(e.target) || $('dialog[open]')) return;
    const text=e.clipboardData?.getData('text/plain');
    if (!text) return;
    e.preventDefault();useUrls(text);
  });
  function canDrop(e) {
    return !dragColumn && !$('dialog[open]') && Array.from(e.dataTransfer?.types||[]).some(t=>['text/plain','text/uri-list'].includes(t));
  }
  document.addEventListener('dragover',e=>{if (!dragColumn) {e.preventDefault();e.dataTransfer.dropEffect=canDrop(e)?'copy':'none'}});
  document.addEventListener('dragenter',e=>{if (canDrop(e)) {dragDepth++;$('#drop-overlay').hidden=false;}});
  document.addEventListener('dragleave',()=>{dragDepth=Math.max(0,dragDepth-1);if (!dragDepth) $('#drop-overlay').hidden=true;});
  document.addEventListener('drop',e=>{
    e.preventDefault();dragDepth=0;$('#drop-overlay').hidden=true;
    if (canDrop(e)) useUrls(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'));
  });
  window.addEventListener('resize',()=>{closeMenus();if (view.width) setSidebarWidth(view.width);});
  if (window.ResizeObserver) new ResizeObserver(fitColumns).observe(scroller);
  window.addEventListener('blur',()=>{closeMenus();dragDepth=0;$('#drop-overlay').hidden=true;});
  }
  systemTheme?.addEventListener?.('change',()=>{if(current.settings.theme==='system') {buildChrome();if(!task)render();}});
  const api={getState, invoke, refresh, toast, action:clickAction, open};
  window.FluxDesk=Object.freeze(api);
  window.FluxDialogs?.init?.(api);
  window.FluxTasks?.init(api);
  current.categories=categoryDefaults();
  if(!task){bindManagerEvents();buildChrome();render();}
  refresh().catch(report);
  if (inDesktop && !task && window.__TAURI__?.event?.listen) {
    window.__TAURI__.event.listen('schedule-error',e=>report(e.payload)).catch(report);
  }
  if (inDesktop) setInterval(poll,750);

})();
