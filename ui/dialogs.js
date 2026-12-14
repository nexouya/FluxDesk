/* FluxDesk • offline desktop dialogs. No remote scripts, no password persistence. */
(() => {
  "use strict";
  let bridge, serial = 0;
  const stack = [];
  const handlers = Object.create(null);
  const state = () => bridge.getState() || {};
  const settings = () => state().settings || {};
  const isFa = () => document.documentElement.lang !== 'en';
  const tr = (fa, en) => isFa() ? fa : en;
  const jobs = () => state().jobs || [];
  const queues = () => state().queues?.length ? state().queues : [{ id:'main', name:tr('صف اصلی','Main queue') }];
  const cats = () => state().categories || settings().categories || [];
  const esc = val => String(val ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const ico = icon => '<span class="mi" aria-hidden="true">' + esc(icon) + '</span>';
  const clone = x => JSON.parse(JSON.stringify(x));
  const rid = kind => kind + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,7);
  const b = (key, label, cls='', icon='', attrs='') => '<button type="button" class="btn fd-button '+cls+'" data-fd="'+key+'" '+attrs+'>'+ (icon ? ico(icon) : '') +'<span>'+esc(label)+'</span></button>';
  const cancel = () => b('cancel', tr('انصراف','Cancel'), 'fd-text');
  const ok = (label=tr('تأیید','OK'), icon='') => b('ok',label,'primary',icon,'data-primary');
  const close = () => b('cancel',tr('بستن','Close'),'primary');
  const label = (title, content, cls='') => '<label class="fd-field '+cls+'"><span>'+esc(title)+'</span>'+content+'</label>';
  const input = (name, value='', attrs='') => '<input autocomplete="off" name="'+name+'" value="'+esc(value)+'" '+attrs+'>';
  const field = (name, title, value='', attrs='', cls='') => label(title,input(name,value,attrs),cls);
  const area = (name,title,value='',attrs='') => label(title,'<textarea autocomplete="off" name="'+name+'" '+attrs+'>'+esc(value)+'</textarea>');
  const check = (name,title,checked=false,attrs='') => '<label class="fd-check"><input name="'+name+'" type="checkbox" '+(checked?'checked ':'')+attrs+'><span>'+esc(title)+'</span></label>';
  const option = (id, text, current) => '<option value="'+esc(id)+'" '+(String(id)===String(current)?'selected':'')+'>'+esc(text)+'</option>';
  const select = (name,title,entries,value='',attrs='') => label(title,'<select name="'+name+'" '+attrs+'>'+entries.map(x=>option(x.id??x[0],x.name??x[1],value)).join('')+'</select>');
  const hint = (text,icon='info') => '<div class="fd-hint">'+(icon?ico(icon):'')+'<span>'+esc(text)+'</span></div>';
  const box = (title,html,cls='') => '<fieldset class="fd-box '+cls+'"><legend>'+esc(title)+'</legend>'+html+'</fieldset>';
  const row = (...html) => '<div class="fd-row">'+html.join('')+'</div>';
  const section = (title, description='') => '<h3 class="fd-h3">'+esc(title)+'</h3>'+(description?'<p class="fd-sub">'+esc(description)+'</p>':'');
  const off = () => hint(tr('این قابلیت به سرویس جداگانهٔ ویندوز نیاز دارد و در این نسخه فعال نیست.','This feature needs a separate Windows integration and is not active in this build.'));
  const bytes = n => { if(n==null || !Number.isFinite(+n))return tr('نامشخص','Unknown'); let i=0,x=Math.max(0,+n); while(x>=1024&&i<4){x/=1024; i++;} return (i ? x.toFixed(x>=100?1:2) : x.toFixed(0))+' '+['B','KB','MB','GB','TB'][i]; };
  const eta = s => s==null || !Number.isFinite(+s) ? '—' : [Math.floor(s/3600),Math.floor(s/60)%60,Math.floor(s%60)].map(v=>String(v).padStart(2,'0')).join(':');
  const localDate = () => {const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};
  const status = id => ({queued:tr('در صف','Queued'),connecting:tr('در حال اتصال','Connecting'),paused:tr('متوقف','Paused'),completed:tr('کامل شد','Completed'),cancelled:tr('لغو شد','Cancelled'),downloading:tr('در حال دریافت','Downloading'),error:tr('خطا','Error')})[id]||'—';
  const latest = j => jobs().find(x=>x.id===j.id)||j;
  const compactViews = ['add','confirm','properties','complete','move','delete','queue','queueSelect','hostRule','editLink','help','tips','share','registration','about','find','limiter','message','category'];
  const invoke = (cmd, args={}) => bridge.invoke(cmd,args);
  const refresh = async () => {await bridge.refresh?.();};
  const notify = message => bridge.toast?.(message);
  const savePrefs = async patch => { await invoke('save_settings',{settings:patch}); await refresh(); };
  const action = (name,detail) => bridge.action?.(name,detail);
  const value = (id, arr, fallback) => arr.some(i=>i.id===id)? id : fallback;
  const safeUrl = text => {
    let url;
    try{url=new URL(String(text).trim());}catch{}
    if(!url || !['https:','http:'].includes(url.protocol) || !url.hostname || url.password || url.username)
      throw new Error(tr('نشانی مستقیم HTTP یا HTTPS را بدون نام کاربری و رمز در آدرس وارد کنید.','Enter a direct HTTP or HTTPS URL without embedded credentials.'));
    url.hash='';return url.href;
  };
  function fileName(url){
    let last=new URL(url).pathname.split('/').pop() || 'download';
    try{last=decodeURIComponent(last);}catch{}
    return last.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(0,210)||'download';
  }
  function fileCategory(name,url) {
    const ext=name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    const host=url?new URL(url).hostname.toLowerCase().replace(/\.$/,''):'';
    const list=cats();
    const matches=c=>!c.sites?.length||c.sites.some(s=>s.startsWith('*.')?host.endsWith(s.slice(1)):host===s);
    return list.find(c=>matches(c)&&String(c.extensions||'').toLowerCase().split(/[\s,;]+/).filter(Boolean).map(x=>x.replace(/^[*.]+/,'')).includes(ext))?.id || value('other',list,list[0]?.id||'other');
  }
  function validName(name){
    if(name.length>170||new TextEncoder().encode(name).length>230||!name.trim() || /[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) throw Error(tr('نام فایل در ویندوز معتبر نیست.','Choose a valid Windows file name.'));
    return name.trim();
  }
  function dirPick(name, value, locked=false, title=tr('پوشهٔ ذخیره','Save folder')){
    return row(field(name,title,value,'dir="ltr" readonly placeholder="'+esc(tr('پوشهٔ دانلود','Downloads'))+'"'),b('pick_'+name,tr('انتخاب پوشه','Browse'),'tonal','folder_open',locked?'disabled':''));
  }
  const tabset = (items, current, title) => {
    const id='fd-ts-'+(++serial)+'-';
    return '<div class="fd-tabs" role="tablist" aria-label="'+esc(title)+'">'+items.map(([k,t])=>'<button type="button" role="tab" data-tab="'+k+'" id="'+id+k+'" aria-controls="'+id+'panel-'+k+'" aria-selected="'+(current===k)+'" tabindex="'+(k===current?'0':'-1')+'">'+esc(t)+'</button>').join('')+'</div>'+
      items.map(([k,t,html])=>'<section class="fd-tabpanel" aria-labelledby="'+id+k+'" id="'+id+'panel-'+k+'" role="tabpanel" data-pane="'+k+'" '+(current===k?'':'hidden')+'>'+html+'</section>').join('');
  };
  function setupTabs(d){
    const activate = tab=>{
      if(!tab || tab.disabled)return;
      const group=tab.closest('.fd-tabs');
      group.querySelectorAll('[data-tab]').forEach(btn=>{
        const active=btn===tab;
        btn.setAttribute('aria-selected',String(active));btn.tabIndex=active?0:-1;
        const panel=document.getElementById(btn.getAttribute('aria-controls'));if(panel)panel.hidden=!active;
      });
      tab.focus({preventScroll:true}); tab.scrollIntoView?.({block:'nearest',inline:'nearest'});
      d.onTab?.(tab.dataset.tab);d.clearError();
    };
    d.selectTab = key => activate(Array.from(d.all('[data-tab]')).find(x=>x.dataset.tab===key));
    d.el.addEventListener('click',e=>{const tab=e.target.closest('[data-tab]');if(tab)activate(tab);});
    d.el.addEventListener('keydown',e=>{
      if(!['ArrowRight','ArrowLeft','Home','End'].includes(e.key)||!e.target.matches('[data-tab]'))return;
      e.preventDefault();
      const btns=[...e.target.closest('.fd-tabs').querySelectorAll('[data-tab]:not([hidden]):not([disabled])')];
      const change=(e.key==='ArrowRight'?1:-1)*(isFa()?-1:1);
      const idx=e.key==='Home'?0:e.key==='End'?btns.length-1:(btns.indexOf(e.target)+btns.length+change)%btns.length;
      activate(btns[idx]);
    });
  }
  // A just-disabled autofocus field can leave WebView2 targeting body. Handle
  // Escape at the document boundary, but only for our topmost dialog. Leave
  // IME composition and native select/date/search affordances to the browser.
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.isComposing||e.defaultPrevented)return;
    const d=stack.at(-1);
    if(!d||!d.el.open||d.closed)return;
    const owner=e.target.closest?.('dialog');
    if(owner&&owner!==d.el)return;
    if(!owner&&e.target!==document.body&&e.target!==document.documentElement)return;
    if((e.target.matches?.('select')&&!d.el.hasAttribute('data-task-root'))||
        e.target.matches?.('input[type=time],input[type=date],input[type=file]')||
        (e.target.matches?.('input[type=search]')&&e.target.value))return;
    e.preventDefault();
    if(!d.busy&&!e.repeat)d.end();
  });
  function dialog(name, title, icon, content, footer, options={}){
    const el=document.createElement('dialog'), tid='fd-dialog-'+(++serial);
    el.className='fd-dialog fd-'+name+' '+(compactViews.includes(name)?'fd-compact':'')+' '+(options.className||'');
    el.lang=isFa()?'fa':'en';el.dir=isFa()?'rtl':'ltr';el.dataset.dialog=name;
    const taskRoot=window.FluxTasks?.isRoot(name);
    if(taskRoot)el.dataset.taskRoot='';
    el.setAttribute('aria-labelledby',tid);el.setAttribute('aria-modal',taskRoot?'false':'true');
    el.innerHTML='<form class="fd-form" autocomplete="off" novalidate><header class="fd-head"><span class="fd-badge">'+ico(icon)+'</span><h2 dir="auto" id="'+tid+'">'+esc(title)+'</h2><button type="button" data-fd="cancel" class="icon-button fd-x" aria-label="'+esc(tr('بستن','Close'))+'">'+ico('close')+'</button></header><div class="fd-body">'+content+'</div><div class="fd-alert" role="alert" aria-live="assertive" hidden></div>'+(footer?'<div class="fd-footer">'+footer+'</div>':'')+'</form>';
    document.body.append(el);
    let resolve;
    const result = new Promise(done=>{resolve=done;});
    const form=el.querySelector('form');
    const d={el,form,result,name,jobId:options.jobId,closed:false,busy:false,ops:{},listeners:[],
      $:s=>el.querySelector(s),all:s=>el.querySelectorAll(s),inp:k=>form.elements.namedItem(k),
      val:k=>form.elements.namedItem(k)?.value?.trim()??'',checked:k=>!!form.elements.namedItem(k)?.checked,
      btn:key=>el.querySelector('[data-fd="'+key+'"]'), set:(key,val)=>{if(d.inp(key))d.inp(key).value=val??'';},
      msg:(key,v)=>{const target=d.$('[data-out="'+key+'"]');if(target)target.textContent=v??'';},
      ensure: (k,min,max)=>{const item=d.inp(k);const n=Number(item.value);
        if(!item.value||!Number.isInteger(n)||n<min||n>max){d.focus(k);throw Error(tr('عدد صحیح بین '+min+' و '+max+' وارد کنید.','Enter an integer between '+min+' and '+max+'.'));}return n;},
      focus:k=>{const a=d.inp(k);if(!a)return;const p=a.closest('[data-pane]');if(p?.hidden)d.selectTab(p.dataset.pane);const extra=a.closest('details');if(extra)extra.open=true;a.focus();},
      error:e=>{const a=d.$('.fd-alert');a.textContent=String(e?.message||e||tr('خطای پیش‌بینی نشده','Unexpected error'));a.hidden=false;},
      clearError:()=>{d.$('.fd-alert').hidden=true;},
      end:res=>{
        if(d.closed)return;d.closed=true;
        d.listeners.splice(0).forEach(f=>f());
        for(const secret of d.all('input[type=password]'))secret.value='';
        if(el.open)el.close();el.remove();const idx=stack.indexOf(d);if(idx>=0)stack.splice(idx,1);resolve(res??null);
        window.FluxTasks?.sync();
      },
      run:async key=>{
        if(d.closed||d.busy)return;
        if(key==='cancel'){d.end();return;}
        d.clearError();d.busy=true;el.setAttribute('aria-busy','true');
        try{
          if(d.ops[key]) await d.ops[key]();
          else if(key.startsWith('pick_')){
            if(state().demo){throw Error(tr('انتخاب پوشه در برنامهٔ ویندوز در دسترس است.','Folder selection is available in the Windows app.'));}
            const chosen=await invoke('choose_folder');if(chosen){d.set(key.slice(5),chosen);d.inp(key.slice(5)).dispatchEvent(new Event('change',{bubbles:true}));}
          }
        }catch(e){if(!d.closed)d.error(e);else notify(String(e?.message||e));}
        finally{d.busy=false;el.removeAttribute('aria-busy');}
      }
    };
    stack.push(d);setupTabs(d);
    el.addEventListener('close',()=>d.end());
    el.addEventListener('cancel', e=>{e.preventDefault();if(!d.busy)d.end();});
    el.addEventListener('click',e=>{const btn=e.target.closest('button[data-fd]');if(btn&&!btn.disabled)d.run(btn.dataset.fd);});
    form.addEventListener('submit',e=>{e.preventDefault();const c=d.$('[data-primary]:not([disabled])');if(c)d.run(c.dataset.fd);});
    el.addEventListener('keydown',e=>{
      if(e.key==='Enter' && !e.isComposing && e.target.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="file"])')){
        const c=d.$('[data-primary]:not([disabled])'); if(c){e.preventDefault();d.run(c.dataset.fd);}
      }
    });
    if(taskRoot){el.show();window.FluxTasks.sync();}
    else if(typeof el.showModal==='function')el.showModal();else el.setAttribute('open','');
    const first=d.$('[autofocus]:not(:disabled)')||d.$('.fd-body input:not([disabled]):not([readonly]),.fd-body [role="tab"][aria-selected="true"],[data-primary]')||d.$('button');
    first?.focus({preventScroll:true});
    return d;
  }
  async function open(name,data={}){
    const key=String(name);
    if(window.FluxTasks?.shouldRoute(key))return window.FluxTasks.launch(key,data||{});
    const same=stack.find(x=>x.name===key && (data?.job?.id==null || data.job.id===x.jobId));
    if(same){same.el.focus();return same.result;}
    if(!handlers[key]){notify(tr('این پنجره در این نسخه موجود نیست.','This window is unavailable in this build.'));return null;}
    try{return await handlers[key](data||{});}catch(e){notify(String(e?.message||e));return null;}
  }
  function notice(title,body,icon='info',name='message'){
    const d=dialog(name,title,icon,body,close());return d.result;
  }
  function ask(title,message,danger=false){
    const d=dialog('message',title,danger?'delete':'help',hint(message),cancel()+b('yes',tr('تأیید','Confirm'),danger?'danger':'primary'));
    d.ops.yes=()=>d.end(true);return d.result;
  }
  async function createJob(request){
    const j=await invoke('add_job',{request});await refresh();return j;
  }
  const priorityOptions=()=>[[1,tr('زیاد','High')],[0,tr('عادی','Normal')],[-1,tr('کم','Low')]];
  function priorityField(priority=0){
    return select('priority',tr('اولویت دانلود','Download priority'),priorityOptions(),priority);
  }
  const shaPattern=/^[a-f0-9]{64}$/i;
  function checksumInfo(job){
    if(!shaPattern.test(job.sha256||''))return '';
    const exact=String(job.expectedSha256||'').toLowerCase()===job.sha256.toLowerCase();
    const matched=exact&&job.status==='completed';
    return '<div class="fd-checksum" data-match="'+(matched?'verified':'computed')+'">'+
      field('sha256',matched?tr('SHA-256 با مقدار ورودی مطابقت دارد','SHA-256 matches your expected digest'):tr('SHA-256 محاسبه‌شده','Computed SHA-256'),job.sha256,'dir="ltr" readonly spellcheck="false"')+
      b('copyHash',tr('کپی','Copy'),'outlined','content_copy')+'</div>';
  }
  function wireChecksum(d){
    if(!d.inp('sha256'))return;
    d.ops.copyHash=async()=>{
      try{await navigator.clipboard.writeText(d.val('sha256'));d.btn('copyHash').lastElementChild.textContent=tr('کپی شد','Copied');}
      catch{d.focus('sha256');d.inp('sha256').select();throw Error(tr('برای کپی Ctrl+C بزنید.','Press Ctrl+C to copy.'));}
    };
  }
  function transferExtras(job,locked=false) {
    const authenticated=!!job.username||!!job.password;
    const numeric='type="number" min="0" max="1000000" dir="ltr"';
    const title=tr('اولویت، محدودیت سرعت و اعتبارسنجی','Priority, speed and integrity');
    return '<details class="fd-extra fd-transfer-extra"><summary>'+esc(title)+'</summary><div class="fd-stack">'+
      '<div class="fd-pair">'+priorityField(job.priority??0)+
      field('speedLimitKB',tr('سقف این فایل (KiB/s)','File limit (KiB/s)'),job.speedLimitKB||0,numeric)+'</div>'+
      '<p class="fd-sub">'+esc(tr('صفر یعنی بدون سقف اختصاصی. سقف کل همچنان اعمال می‌شود.','Zero removes the file cap. The shared limit still applies.'))+'</p>'+
      field('expectedSha256',tr('SHA-256 مرجع (اختیاری)','Expected SHA-256 (optional)'),job.expectedSha256||'','dir="ltr" spellcheck="false" autocapitalize="off" maxlength="128" '+(locked?'readonly':''))+
      (authenticated ? hint(tr('برای لینک دارای نام کاربری و رمز، آدرس جایگزین غیرفعال است.','Mirrors are disabled for authenticated downloads.'),'lock') :
        area('mirrors',tr('نشانی‌های جایگزین، هر خط یک لینک','Mirror URLs, one per line'),(job.mirrors||[]).join('\n'),'rows="2" dir="ltr" spellcheck="false" maxlength="131072" placeholder="https://mirror.example.org/file.zip" '+(locked?'readonly':''))+
        '<p class="fd-sub">'+esc(tr('برای استفاده از حداکثر ۸ لینکِ همان فایل، مقدار SHA-256 را از ناشر فایل وارد کنید.','Up to 8 alternate sources for the same file. Mirrors require a SHA-256 digest from the publisher.'))+'</p>')+
      '</div></details>';
  }
  function readExtras(d,url,locked=false){
    const patch={priority:d.ensure('priority',-1,1),speedLimitKB:d.ensure('speedLimitKB',0,1000000)};
    if(locked)return patch;
    const hash=d.val('expectedSha256').toLowerCase();
    const raw=d.val('mirrors').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    if((hash||raw.length)&&!shaPattern.test(hash)){
      d.focus('expectedSha256');
      throw Error(tr('مقدار SHA-256 باید دقیقاً ۶۴ نویسه از ۰ تا ۹ و a تا f باشد. برای آدرس جایگزین الزامی است.','Use a 64-digit hexadecimal SHA-256. A digest is required for mirrors.'));
    }
    try{
      const mirrors=raw.map(safeUrl);
      if(mirrors.length>8||new Set([url,...mirrors]).size!==mirrors.length+1)
        throw Error(tr('حداکثر ۸ آدرس متفاوت از لینک اصلی و یکدیگر وارد کنید.','Use up to 8 unique mirrors, different from the main URL.'));
      return {...patch,expectedSha256:hash||null,mirrors};
    }catch(e){d.focus('mirrors');throw e;}
  }
  handlers.queueSelect=({queue}={})=>{
    const picker=()=>queues().map(q=>[q.id,qName(q)]);
    const d=dialog('queueSelect',tr('انتخاب صف دانلود','Select download queue'),'playlist_add',
      row(select('queue',tr('نام صف','Queue'),picker(),queue),b('newQueue',tr('صف جدید','New queue'),'tonal','add'))+
      check('startQueue',tr('بعد از افزودن فایل، کل صف را شروع کن','Start the whole queue after adding this file'))+
      check('skipPicker',tr('دیگر این پنجره را نشان نده','Do not ask again')),cancel()+ok(tr('افزودن به صف','Add to queue')));
    d.ops.newQueue=async()=>{
      const q=await open('queue');
      if(q)d.inp('queue').innerHTML=picker().map(([id,name])=>option(id,name,q.id)).join('');
    };
    d.ops.ok=async()=>{
      if(d.checked('skipPicker'))await savePrefs({showQueuePicker:false});
      d.end({queue:d.val('queue'),startQueue:d.checked('startQueue')});
    };
    return d.result;
  };
  async function offerQueue(req){
    if(req.start||!settings().showQueuePicker)return {queue:req.queue,startQueue:false};
    return open('queueSelect',{queue:req.queue});
  }
  handlers.add = ({url='',category,queue,auth=false}={})=>{
    const d=dialog('add',tr('افزودن نشانی دانلود','Enter a download URL'),'add_link',
      '<div class="fd-address"><div class="fd-stack">'+field('url',tr('نشانی اینترنتی','URL'),url,'type="url" dir="ltr" autocomplete="off" spellcheck="false" placeholder="https://example.org/file.zip" autofocus maxlength="8192"')+
      box(tr('ورود به سایت','Site login'),check('auth',tr('استفاده از نام کاربری و رمز عبور','Use authorization'))+
        '<div class="fd-pair">'+field('login',tr('نام کاربری','Login'),'','disabled dir="auto" maxlength="256"')+field('secret',tr('رمز عبور','Password'),'','type="password" disabled dir="ltr" maxlength="512"')+'</div><p class="fd-sub" data-private hidden>'+esc(tr('فقط روی HTTPS و برای همین نشست. رمز ذخیره نمی‌شود.','HTTPS only. Credentials are used for this session and not saved.'))+'</p>')+
      '</div><div class="fd-address-actions">'+ok()+cancel()+'</div></div>','');
    d.inp('auth').onchange=()=>{
      const active=d.checked('auth');d.inp('login').disabled=d.inp('secret').disabled=!active;d.$('[data-private]').hidden=!active;
      if(active)d.focus('login');else {d.set('login','');d.set('secret','');}
    };
    if(auth){d.inp('auth').click();d.focus('url');}
    d.ops.ok=async()=>{
      const url=safeUrl(d.val('url')), name=fileName(url);
      const next={url,name,category:value(category?.id||category,cats(),fileCategory(name,url)),queue:value(queue?.id||queue,queues(),queues()[0]?.id||'main')};
      if(d.checked('auth')){
        if(!url.startsWith('https:'))throw Error(tr('برای ورود، نشانی باید HTTPS باشد.','Sign-in requires an HTTPS address.'));
        if(!d.val('login')||!d.inp('secret').value)throw Error(tr('نام کاربری و رمز را وارد کنید.','Enter both login and password.'));
        next.username=d.val('login');next.password=d.inp('secret').value;
      }
      const duplicate=await checkDuplicate(next);
      if(!duplicate)return;
      if(duplicate==='existing'){d.end(true);return;}
      next.downloadDir=settings().categoryDirs?.[next.category]||settings().downloadDir||undefined;
      if(settings().showConfirmation===false){
        next.start=!settings().queueOnly;
        const target=await offerQueue(next);if(!target)return;
        const job=await createJob({...next,queue:target.queue});
        if(target.startQueue)await action('startQueue',{id:target.queue});
        d.end(job);
        if(job&&next.start&&settings().showProgress!==false)void open('progress',{job});
        else if(!next.start)notify(tr('به صف اضافه شد.','Added to the queue.'));return;
      }
      const result=await open('confirm',{request:next});
      delete next.password;delete next.username;
      if(result){d.end(result);if(result.start && result.job && settings().showProgress!==false)void open('progress',{job:result.job});}
    };
    return d.result;
  };
  handlers.confirm=({request})=>{
    const d=dialog('confirm',tr('اطلاعات دانلود فایل','Download file info'),'download',
      field('address','URL',request.url,'readonly dir="ltr"')+
      '<div class="fd-pair">'+row(select('category',tr('دسته‌بندی','Category'),cats(),request.category),b('newCategory',tr('جدید','New'),'tonal','add'))+select('queue',tr('صف دانلود','Queue'),queues().map(q=>[q.id,qName(q)]),request.queue)+'</div>'+
      field('filename',tr('ذخیره با نام','Save as'),request.name,'dir="auto" maxlength="235" required autofocus')+
      dirPick('directory',request.downloadDir||'')+
      check('remember',tr('این پوشه را برای دستهٔ انتخابی به خاطر بسپار','Remember this folder for the selected category'),!!cats().find(c=>c.id===request.category)?.remember)+
      area('description',tr('توضیحات','Description'),'','rows="2" maxlength="1600" dir="auto"')+transferExtras(request),
      cancel()+b('later',tr('دانلود بعداً','Download later'),'tonal','schedule')+ok(tr('شروع دانلود','Start download'),'download'));
    d.inp('category').onchange=()=>{d.set('directory',settings().categoryDirs?.[d.val('category')]||settings().downloadDir||'');d.inp('remember').checked=!!cats().find(c=>c.id===d.val('category'))?.remember;};
    d.ops.newCategory=async()=>{
      const item=await open('category');if(!item)return;
      d.inp('category').innerHTML=cats().map(c=>option(c.id,c.name,item.id)).join('');
      d.inp('category').onchange();
    };
    const submit=async start=>{
      const req={...request,...readExtras(d,request.url),start,name:validName(d.val('filename')),category:d.val('category'),queue:d.val('queue'),description:d.val('description'),downloadDir:d.val('directory')||undefined};
      const target=await offerQueue(req);if(!target)return;
      req.queue=target.queue;
      if(d.checked('remember')&&req.downloadDir)await savePrefs({categoryDirs:{...settings().categoryDirs,[req.category]:req.downloadDir}});
      const job=await createJob(req);delete req.password;
      if(target.startQueue)await action('startQueue',{id:req.queue});
      else if(!start)notify(tr('به صف اضافه شد.','Added to the queue.'));
      d.end({job,start});
    };
    d.ops.ok=()=>submit(true);d.ops.later=()=>submit(false);
    return d.result;
  };
  function infoRows(rows){
    return '<dl class="fd-kv">'+rows.map(([k,title,v,dir])=>'<dt>'+esc(title)+'</dt><dd data-out="'+k+'" dir="'+(dir||'auto')+'">'+esc(v)+'</dd>').join('')+'</dl>';
  }
  function jobInfo(job){
    return infoRows([['kind',tr('نوع فایل','Type'),job.name?.includes('.')?job.name.split('.').pop().toUpperCase():'—','ltr'],['status',tr('وضعیت','Status'),status(job.status)],['size',tr('حجم فایل','Size'),bytes(job.size),'ltr'],['when',tr('آخرین تغییر','Last change'),job.updatedAt?new Date(job.updatedAt).toLocaleString(isFa()?'fa-IR':'en-US'):'—']]);
  }
  function editingJob({job,focus},moving=false){
    if(!job)return null;
    const locked=job.waitingToStart||['downloading','connecting','completed'].includes(job.status);
    const d=dialog(moving?'move':'properties',moving?tr('تغییر مسیر یا نام','Move or rename'):tr('خصوصیات فایل','File properties'),moving?'drive_file_rename_outline':'description',
      (!moving?jobInfo(job)+field('url','URL',job.url,'dir="ltr" maxlength="8192" '+(locked?'readonly':'')):'')+
      field('filename',tr('نام فایل','File name'),job.name,'maxlength="235" dir="auto" '+(locked?'readonly':'autofocus'))+
      dirPick('directory',job.downloadDir||settings().downloadDir||'',locked||job.downloaded>0)+
      (!locked&&job.downloaded>0?hint(tr('تغییر پوشه برای فایل نیمه‌کاره امکان‌پذیر نیست. تغییر لینک، دریافت را از ابتدا شروع می‌کند.','Partial files stay in their current folder. Changing the source URL resets partial progress.')):'')+
      (locked?hint(tr('برای فایل فعال یا کامل‌شده، نام و مسیر قابل تغییر نیست.','Names and paths are locked while downloading or after completion.')):'')+
      (!moving?'<div class="fd-pair">'+select('category',tr('گروه','Category'),cats(),job.category)+select('queue',tr('صف','Queue'),[['',tr('بدون صف','No queue')],...queues().map(q=>[q.id,qName(q)])],job.queue||'')+'</div>'+
      area('description',tr('توضیحات','Description'),job.description,'rows="2" maxlength="1600" dir="auto"')+checksumInfo(job)+transferExtras(job,locked)+(job.error?hint(job.error,'error'):''):''),
      (job.status==='completed'?b('folder',tr('نمایش در پوشه','Show in folder'),'tonal','folder_open'):'')+cancel()+(moving&&locked?'':ok(tr('ذخیره','Save'))),{jobId:job.id});
    wireChecksum(d);
    d.ops.folder=()=>invoke('open_job',{id:job.id,folder:true});
    d.ops.ok=async()=>{
      const patch=moving?{}:{...readExtras(d,safeUrl(d.val('url')),locked),category:d.val('category'),queue:d.val('queue'),description:d.val('description')};
      if(!locked){
        patch.name=validName(d.val('filename'));if(d.val('directory'))patch.downloadDir=d.val('directory');
        if(!moving){patch.url=safeUrl(d.val('url'));if(job.downloaded>0&&patch.url!==job.url&&!await ask(tr('تغییر لینک؟','Change link?'),tr('با تغییر لینک فایل نیمه‌کاره از نو دریافت خواهد شد.','Changing the URL discards existing partial progress.'),true))return;}
      }
      await invoke('update_job',{id:job.id,patch});await refresh();d.end(true);
    };
    if(focus==='url'&&!locked){d.focus('url');d.inp('url').select();}
    return d.result;
  }
  handlers.properties=data=>editingJob(data);
  handlers.move=data=>editingJob(data,true);
  handlers.complete=({job})=>{
    if(!job)return null;
    const d=dialog('complete',tr('دانلود کامل شد','Download complete'),'check_circle',
      '<p class="fd-file" dir="auto">'+esc(job.name)+'</p>'+jobInfo(job)+field('saved',tr('ذخیره در','Saved to'),job.path||job.downloadDir,'dir="ltr" readonly')+
      checksumInfo(job)+check('disable',tr('دیگر این پنجره را نشان نده','Do not show this dialog again')),
      b('cancel',tr('بستن','Close'),'fd-text')+b('openWith',tr('باز کردن با…','Open with…'),'outlined')+b('folder',tr('نمایش در پوشه','Open folder'),'tonal','folder_open')+ok(tr('باز کردن','Open'),'open_in_new'),{jobId:job.id});
    wireChecksum(d);
    const done=async(folder)=>{if(d.checked('disable'))await savePrefs({showComplete:false});if(folder!==undefined)await invoke('open_job',{id:job.id,folder});d.end(true);};
    d.ops.folder=()=>done(true);d.ops.ok=()=>done(false);d.ops.openWith=()=>invoke('open_with',{id:job.id});
    d.inp('disable').onchange=()=>{savePrefs({showComplete:!d.checked('disable')}).catch(d.error);};
    return d.result;
  };

  // A range is not necessarily a connection: one worker can finish several
  // ranges. Display the engine's concurrency separately from the byte ranges.
  function drawSegments(d,job){
    const ranges=Array.isArray(job.segments)?job.segments:[];
    const group=d.$('.fd-segments'),table=d.$('.fd-breakdown tbody');
    const active=job.activeConnections, retry=job.retries;
    const counts=[Number.isInteger(active)?tr(active+' اتصال فعال',active+' active'):null,
      Number.isInteger(retry)?tr(retry+' تلاش مجدد',retry+' '+(retry===1?'retry':'retries')):null].filter(Boolean);
    d.msg('connections',counts.join(' · '));
    const signature=JSON.stringify([ranges,job.status,job.downloaded,job.size]);
    if(d.segmentSignature===signature)return;
    d.segmentSignature=signature;
    const rows=table.rows;
    while(group.childElementCount>ranges.length)group.lastElementChild.remove();
    group.hidden=ranges.length===0;
    if(!ranges.length){
      // Servers without a range map still report whole-file transfer progress.
      table.innerHTML='<tr><td>—</td><td>'+esc(tr('کل فایل','Whole file'))+'</td><td dir="ltr" data-out="transfer">'+esc(bytes(job.downloaded))+'</td><td data-out="detailStatus">'+esc(status(job.status))+'</td></tr>';
      return;
    }
    if(!table.querySelector('[data-segment]'))table.replaceChildren();
    while(rows.length>ranges.length)table.deleteRow(-1);
    const asNumber=n=>Number.isSafeInteger(n)&&n>=0;
    ranges.forEach((range,i)=>{
      const length=asNumber(range.end)&&asNumber(range.start)&&range.end>=range.start?range.end-range.start+1:null;
      let meter=group.children[i];
      if(!meter){
        meter=document.createElement('progress');group.append(meter);
        meter.setAttribute('aria-label',tr('بخش '+(i+1),'Range '+(i+1)));
      }
      const byteRange=length?range.start.toLocaleString('en-US')+' – '+range.end.toLocaleString('en-US'):'—';
      const count=bytes(range.downloaded);
      meter.title=byteRange+' · '+count;meter.dataset.status=String(range.status||'');
      if(length&&asNumber(range.downloaded)){meter.max=length;meter.value=Math.min(length,range.downloaded);}
      else meter.removeAttribute('value');
      const line=rows[i]||table.insertRow();line.dataset.segment=String(i);line.dataset.status=String(range.status||'');
      if(!line.cells.length){
        for(let n=0;n<4;n++)line.insertCell().dir=n===3?'auto':'ltr';
      }
      const stateLabel=({active:tr('در حال دریافت','Receiving'),receiving:tr('در حال دریافت','Receiving'),
        running:tr('در حال دریافت','Receiving'),retrying:tr('تلاش دوباره','Retrying'),
        retry:tr('تلاش دوباره','Retrying'),waiting:tr('در انتظار','Waiting'),done:tr('کامل شد','Complete'),
        verified:tr('بررسی شد','Verified'),pending:tr('در انتظار','Pending')})[range.status]||status(range.status);
      const details=stateLabel==='—'?String(range.status||'—'):stateLabel;
      [String(i+1),byteRange,count,details].forEach((str,k)=>{if(line.cells[k].textContent!==str)line.cells[k].textContent=str;});
    });
  }
  // Progress is bound to the same job object stream as the main table. No guessed
  // connection count, ETA or completion messages are used when metadata is absent.
  handlers.progress=({job,tab})=>{
    if(!job)return null;
    const before=settings(), start=latest(job);
    const hideTabButton=k=>before.showHideTabs===false?'':b('hide_'+k,tr('پنهان کردن این زبانه','Hide this tab'),'fd-text','visibility_off');
    const panes=[['status',tr('وضعیت دانلود','Download status'),
      '<bdi class="fd-source" dir="ltr" title="'+esc(start.url)+'">'+esc(start.url)+'</bdi>'+
      '<div class="fd-stream-summary">'+
      infoRows([['status',tr('وضعیت','Status')],['size',tr('حجم فایل','File size'),'','ltr'],['received',tr('دریافت شده','Downloaded'),'','ltr'],['rate',tr('سرعت دانلود','Transfer rate'),'','ltr'],['eta',tr('زمان باقی‌مانده','Time left'),'','ltr'],['resume',tr('امکان ادامه','Resume support')]])+
      '<div class="fd-signal"></div></div>'+
      '<div data-out="integrity" class="fd-integrity" hidden></div>'+
      '<div class="fd-inline-error" data-out="reason" dir="auto"></div>']];
    if(before.showLimitTab!==false)panes.push(['limit',tr('محدودیت سرعت','Speed limiter'),
      check('rateEnabled',tr('برای این فایل سقف سرعت تعیین کن','Limit the speed of this download'),Number(start.speedLimitKB)>0)+
      field('cap',tr('حداکثر سرعت (KiB/s)','Maximum speed (KiB/s)'),start.speedLimitKB||before.speedLimitKB||1024,'type="number" dir="ltr" min="1" max="1000000"')+
      infoRows([['currentRate',tr('سرعت فعلی','Current rate'),'','ltr'],['globalRate',tr('سقف مشترک','Shared cap'),before.speedLimitKB?bytes(before.speedLimitKB*1024)+'/s':tr('بدون محدودیت','Unlimited')]])+
      hint(tr('این محدودیت پس از توقف هم حفظ می‌شود. سقف مشترک همهٔ دانلودها همچنان برقرار است.','This file cap survives pause and resume. The shared cap still applies across all transfers.'))+
      row(b('applyRate',tr('اعمال محدودیت','Apply limit'),'tonal','speed'),hideTabButton('limit'))]);
    if(before.showAfterTab!==false)panes.push(['after',tr('پایان دانلود','On completion'),
      field('where',tr('ذخیره در','Save to'),start.path||start.downloadDir,'readonly dir="ltr"')+
      check('onDone',tr('نمایش پنجرهٔ پایان دانلود برای فایل‌ها','Show the completion dialog for downloads'),!!before.showComplete)+
      box(tr('گزینه‌های سیستم','System actions'),hint(tr('این برنامه در پایان دانلود وضعیت ویندوز را تغییر نمی‌دهد.','FluxDesk does not change Windows power or network state.'))+
        check('modem',tr('قطع اتصال مودم','Disconnect the modem'),false,'disabled')+check('exitAfter',tr('خروج از برنامه','Exit the application'),false,'disabled')+check('shutdown',tr('خاموش کردن رایانه','Shut down the computer'),false,'disabled')+check('force',tr('پایان اجباری برنامه‌ها','Force processes to close'),false,'disabled'))+hideTabButton('after')]);
    const title=tr('وضعیت دانلود','Download status');
    const firstPane=panes.some(([key])=>key===(tab||before.startupPane))?(tab||before.startupPane):'status';
    const d=dialog('progress',start.name||title,'downloading',tabset(panes,firstPane,title)+
      '<div class="fd-track"><progress aria-label="'+esc(title)+'" data-meter max="100"></progress><strong dir="ltr" data-out="pct"></strong></div>'+
      '<div class="fd-progress-actions">'+b('details','', 'tonal','expand_more','aria-expanded="true"')+'<i></i>'+b('pause',tr('مکث','Pause'),'primary','pause')+b('abort',tr('لغو دانلود','Cancel download'),'fd-text')+'</div>'+
      '<div class="fd-breakdown"><div class="fd-segment-head"><p class="fd-mini">'+esc(tr('پیشرفت بخش‌ها','Transfer ranges'))+'</p><bdi class="fd-connections" data-out="connections"></bdi></div>'+
      '<div class="fd-track fd-segments" dir="ltr"></div><div class="fd-table-wrap"><table class="fd-table"><thead><tr><th>#</th><th>'+esc(tr('بازهٔ بایت','Byte range'))+'</th><th>'+esc(tr('دریافت شده','Downloaded'))+'</th><th>'+esc(tr('وضعیت','Status'))+'</th></tr></thead><tbody></tbody></table></div></div>','',{jobId:job.id});
    for(const [key,setting] of [['limit','showLimitTab'],['after','showAfterTab']]){
      d.ops['hide_'+key]=async()=>{
        await savePrefs({[setting]:false,startupPane:'status'});
        d.selectTab('status');d.$('[data-tab="'+key+'"]').hidden=true;
        notify(tr('برای بازگرداندن زبانه، به تنظیمات ← دانلودها بروید.','Restore this tab in Preferences → Downloads.'));
      };
    }
    const capState=()=>{if(d.inp('cap'))d.inp('cap').disabled=!d.checked('rateEnabled');};
    if(d.inp('rateEnabled'))d.inp('rateEnabled').onchange=capState;capState();
    if(d.inp('onDone'))d.inp('onDone').onchange=()=>savePrefs({showComplete:d.checked('onDone')}).catch(d.error);
    d.ops.applyRate=async()=>{
      const speedLimitKB=d.checked('rateEnabled')? d.ensure('cap',1,1000000):0;
      await invoke('update_job',{id:job.id,patch:{speedLimitKB}});await refresh();notify(tr('محدودیت سرعت اعمال شد.','Speed limit applied.'));
    };
    let expanded=before.expandedProgress!==false;
    function details(){
      d.$('.fd-breakdown').hidden=!expanded;
      const btn=d.btn('details');btn.lastElementChild.textContent=expanded?tr('پنهان کردن جزئیات','Hide details'):tr('نمایش جزئیات','Show details');
      btn.firstElementChild.textContent=expanded?'expand_less':'expand_more';btn.setAttribute('aria-expanded',String(expanded));
    }
    d.ops.details=()=>{expanded=!expanded;details();};details();
    let cur=start,previous;
    const tick=()=>{
      cur=latest(job);
      const complete=cur.status==='completed',progress=complete?100:cur.size>0?Math.max(0,Math.min(100,100*cur.downloaded/cur.size)):null;
      const pct=progress==null?'—':(progress===100?'100':progress.toFixed(progress<1?2:1))+'%';
      const verifying=cur.status==='downloading'&&cur.size>0&&cur.downloaded===cur.size;
      const label=cur.waitingToStart?tr('در انتظار شروع','Waiting to start'):verifying?tr('بررسی نهایی','Verifying file'):status(cur.status),active=cur.waitingToStart||['downloading','connecting'].includes(cur.status);
      window.FluxTelemetry?.draw(d.$('.fd-signal'),cur);
      drawSegments(d,cur);
      const integrity=d.$('[data-out=integrity]');
      const verified=complete&&!!cur.expectedSha256&&shaPattern.test(cur.sha256||'')&&cur.expectedSha256.toLowerCase()===cur.sha256.toLowerCase();
      integrity.hidden=!(cur.expectedSha256||cur.sha256);
      if(!integrity.hidden){
        integrity.dataset.verified=String(verified);
        integrity.title=cur.sha256||cur.expectedSha256;
        integrity.textContent=verified?tr('مطابقت SHA-256 تأیید شد','SHA-256 matched'):
          cur.sha256?('SHA-256  '+cur.sha256.slice(0,12)+'…'+cur.sha256.slice(-8)):
          tr('اعتبارسنجی SHA-256 پیش از ذخیره','SHA-256 check required before saving');
      }
      d.msg('status',label);d.msg('size',bytes(cur.size));d.msg('transfer',bytes(cur.downloaded));
      d.msg('received',bytes(cur.downloaded)+'  ·  '+pct);d.msg('rate',bytes(cur.speed||0)+'/s');d.msg('currentRate',bytes(cur.speed||0)+'/s');
      d.msg('eta',eta(cur.eta));d.msg('resume',cur.resumable==null||cur.status==='connecting'?tr('نامشخص','Unknown'):cur.resumable?tr('دارد','Yes'):tr('ندارد','No'));
      d.msg('reason',cur.error||'');d.msg('detailStatus',label);d.msg('pct',pct);
      d.all('[data-meter]').forEach(p=>{if(progress==null&&active)p.removeAttribute('value');else p.value=progress??0;});if(previous)d.el.classList.add('fd-live');
      const pause=d.btn('pause');
      pause.firstElementChild.textContent=complete?'folder_open':active?'pause':'play_arrow';
      pause.lastElementChild.textContent=complete?tr('باز کردن پوشه','Open folder'):active?tr('مکث','Pause'):tr('ادامه','Resume');
      d.btn('abort').lastElementChild.textContent=complete||cur.status==='cancelled'?tr('بستن','Close'):tr('لغو دانلود','Cancel download');
      if(previous&&previous!=='completed'&&complete&&(d.inp('onDone')?d.checked('onDone'):before.showComplete)&&stack.at(-1)===d){d.end(true);void open('complete',{job:cur});}
      previous=cur.status;
    };
    d.ops.pause=async()=>{
      if(cur.status==='completed'){await invoke('open_job',{id:cur.id,folder:true});return;}
      await invoke('job_action',{id:cur.id,action:cur.waitingToStart||['downloading','connecting'].includes(cur.status)?'pause':'resume'});await refresh();tick();
    };
    d.ops.abort=async()=>{
      if(!['completed','cancelled'].includes(cur.status)){
        if(!await ask(tr('لغو دانلود؟','Cancel download?'),tr('دریافت فایل متوقف می‌شود. رکورد آن در فهرست باقی می‌ماند.','The transfer will stop. Its entry stays in the list.'),true))return;
        await invoke('job_action',{id:cur.id,action:'cancel'});await refresh();
      }
      d.end(true);
    };
    tick();const timer=setInterval(tick,400);d.listeners.push(()=>clearInterval(timer));
    return d.result;
  };
  handlers.limiter=()=>{
    const n=settings().speedLimitKB||0;
    const d=dialog('limiter',tr('محدودیت سرعت','Speed limiter'),'speed',
        check('enabled',tr('محدودیت سرعت برای مجموع دانلودها','Limit total download speed'),n>0)+
        field('cap',tr('حداکثر سرعت (KiB/s)','Maximum speed (KiB/s)'),n||1024,'type="number" dir="ltr" min="1" max="1000000" '+(n?'autofocus':'disabled'))+
        hint(tr('این سقف بین همهٔ اتصال‌ها و فایل‌ها مشترک است. در پنجرهٔ پیشرفت هر فایل می‌توانید محدودیت جداگانه هم تعیین کنید.','This cap is shared by all connections and files. You can set additional individual limits in each progress window.')),cancel()+ok(tr('اعمال','Apply')));
    d.inp('enabled').onchange=()=>{d.inp('cap').disabled=!d.checked('enabled');};d.inp('enabled').onchange();
    d.ops.ok=async()=>{await savePrefs({speedLimitKB:d.checked('enabled')?d.ensure('cap',1,1000000):0});d.end(true);};
    return d.result;
  };
  function extensions(raw){
    return Array.from(new Set(String(raw||'').toLowerCase().split(/[\s,;،]+/).map(v=>v.replace(/^[*.]+/,'')).filter(Boolean))).join(' ');
  }
  const removeQuestion = j=>j.status==='completed'?tr('فایل روی دیسک باقی می‌ماند.','The file will remain on disk.'):tr('دانلودِ ناتمام از فهرست حذف می‌شود.','The unfinished transfer will be removed from the list.');
  handlers.delete=({jobs:selection,job})=>{
    const list=selection?.length?selection:(job?[job]:[]);if(!list.length)return null;
    const pending=list.filter(x=>x.status!=='completed').length;
    const d=dialog('delete',tr('حذف از فهرست دانلود؟','Remove from the download list?'),'delete',
      '<div class="fd-delete-list">'+list.slice(0,6).map(j=>'<div class="fd-list-row">'+ico('draft')+'<bdi dir="auto">'+esc(j.name)+'</bdi></div>').join('')+
      (list.length>6?'<span>'+esc(tr('و '+(list.length-6)+' مورد دیگر','and '+(list.length-6)+' more'))+'</span>':'')+'</div>'+
      hint(list.length===1?removeQuestion(list[0]):tr('تعداد انتخاب‌شده: '+list.length+'، ناتمام: '+pending+'؛ فایل‌های کامل روی دیسک می‌مانند.',list.length+' selected, '+pending+' unfinished. Complete files stay on disk.'),'info'),cancel()+b('ok',tr('حذف از فهرست','Remove'),'danger','delete'));
    d.ops.ok=async()=>{
      const failures=[];
      for(const j of list){try{await invoke('job_action',{id:j.id,action:'remove'});}catch{failures.push(j);}}
      await refresh();await action('clearSelection');
      if(failures.length){list.splice(0,list.length,...failures);d.$('.fd-delete-list').textContent=failures.map(x=>x.name).join(' · ');throw Error(tr('حذف چند مورد ناموفق بود. دوباره تلاش کنید.','Some entries could not be removed. Please retry.'));}
      d.end(true);
    };return d.result;
  };
  handlers.category=async({category,mode}={})=>{
    const editing=typeof category==='string'?cats().find(x=>x.id===category):category;
    const id=editing?.id||rid('cat');
    if(mode==='delete'&&editing){
      if(jobs().some(j=>j.category===id))return notice(tr('گروه خالی نیست','Category in use'),hint(tr('اول فایل‌ها را از طریق خصوصیات به گروه دیگری ببرید.','Move these files to a different category in Properties first.')));
      if(!await ask(tr('حذف گروه','Delete category'),editing.name,true))return null;
      const dirs={...settings().categoryDirs};delete dirs[id];
      await savePrefs({categories:cats().filter(x=>x.id!==id),categoryDirs:dirs});return true;
    }
    const d=dialog('category',editing?tr('ویرایش گروه','Edit category'):tr('ساخت گروه','New category'),'create_new_folder',
      field('title',tr('نام گروه','Category name'),editing?.name,'dir="auto" maxlength="70" autofocus')+
      area('exts',tr('پسوندهای این گروه','File extensions'),editing?.extensions,'dir="ltr" rows="2" maxlength="1500" placeholder="zip rar gz 7z"')+
      hint(tr('پسوندها را با فاصله جدا کنید.','Separate file extensions with spaces.'))+
      check('sitesOnly',tr('انتخاب خودکار فقط برای میزبان‌های مشخص','Only auto-assign files from these hosts'),!!editing?.sites?.length)+
      field('categoryHosts',tr('نام میزبان‌ها با فاصله از هم','Space-separated hosts'),(editing?.sites||[]).join(' '),'dir="ltr" maxlength="2048" placeholder="files.example.org *.example.net"')+
      dirPick('catDir',settings().categoryDirs?.[id]||'')+
      check('remember',tr('برای دانلود بعدی آخرین پوشه را به خاطر بسپار','Remember the last folder selected'),!!editing?.remember),
      cancel()+ok(tr('ذخیره','Save')));
    d.inp('sitesOnly').onchange=()=>{d.inp('categoryHosts').disabled=!d.checked('sitesOnly');};
    d.inp('sitesOnly').onchange();
    d.ops.ok=async()=>{
      const name=d.val('title'),list=clone(cats()),x=extensions(d.val('exts'));
      if(!name||list.some(c=>c.id!==id&&c.name.toLowerCase()===name.toLowerCase()))throw Error(tr('نامی جدید برای گروه وارد کنید.','Enter a unique category name.'));
      if(x&&x.split(' ').some(v=>!/^[\p{L}\p{N}._+-]{1,25}$/u.test(v)))throw Error(tr('پسوند نامعتبر است.','One or more extensions are invalid.'));
      const sites=d.checked('sitesOnly')?Array.from(new Set(d.val('categoryHosts').split(/[\s,;،]+/).filter(Boolean).map(s=>{
        const wildcard=s.startsWith('*.'),host=ruleHost(wildcard?s.slice(2):s);
        if(!host){d.focus('categoryHosts');throw Error(tr('میزبان یا الگوی زیر‌دامنه معتبر نیست.','Invalid host or subdomain pattern.'));}
        return (wildcard?'*.':'')+host;
      }))):[];
      if(d.checked('sitesOnly')&&!sites.length){d.focus('categoryHosts');throw Error(tr('دست‌کم یک نام میزبان وارد کنید.','Enter at least one host.'));}
      const updated={...editing,id,name,extensions:x,sites,remember:d.checked('remember')};
      if(editing)list.splice(list.findIndex(c=>c.id===id),1,updated);else list.unshift(updated);
      await savePrefs({categories:list,categoryDirs:{...settings().categoryDirs,[id]:d.val('catDir')}});d.end(updated);
    };
    return d.result;
  };

  function duplicateChoice(job){
    const d=dialog('duplicate',tr('نشانی تکراری','Duplicate URL'),'file_copy',
      '<p class="fd-file" dir="auto">'+esc(job.name)+'</p>'+hint(tr('این نشانی قبلاً به فهرست اضافه شده است. فایل قبلی بازنویسی نمی‌شود.','This link is already listed. No existing file will be overwritten.'))+
      select('duplicate',tr('با لینک تکراری چه کنیم؟','How should this URL be handled?'),[['copy',tr('ایجاد نسخهٔ جدید با نام شماره‌دار','Add a numbered copy')],['existing',tr('نمایش یا ادامهٔ دانلود قبلی','Show or resume the existing file')]],'copy')+
      check('rememberDuplicate',tr('انتخابم را به خاطر بسپار','Remember this choice')),cancel()+ok());
    d.ops.ok=async()=>{const answer=d.val('duplicate');if(d.checked('rememberDuplicate'))await savePrefs({duplicatePolicy:answer});d.end(answer);};return d.result;
  }
  async function checkDuplicate(request){
    const duplicate=jobs().find(j=>j.url===request.url);
    if(!duplicate)return 'copy';
    const policy=settings().duplicatePolicy;
    const choice=policy&&policy!=='ask'?policy:await duplicateChoice(duplicate);
    if(!choice)return null;
    if(choice==='existing'){
      if(duplicate.status==='completed')void open('complete',{job:duplicate});
      else {
        if(!duplicate.waitingToStart&&!['connecting','downloading'].includes(duplicate.status))await invoke('job_action',{id:duplicate.id,action:'resume'});
        await refresh();void open('progress',{job:latest(duplicate)});
      }
      return 'existing';
    }
    const fileNames=new Set(jobs().map(j=>j.name?.toLowerCase()));
    const dot=request.name.lastIndexOf('.'), base=dot>0?request.name.slice(0,dot):request.name,ext=dot>0?request.name.slice(dot):'';
    let index=0;
    while(fileNames.has(request.name.toLowerCase()))request.name=base+' ('+(++index)+')'+ext;
    return 'copy';
  }
  const categorySelect=(name,which,categories=cats())=>select(name,tr('گروه فایل','Category'),categories,which);
  const rateInput=(name,title,value)=>field(name,title,value,'type="number" min="0" max="1000000" dir="ltr"');
  function ruleHost(input){
    const raw=input.trim().toLowerCase();
    if(!raw||raw.length>253||/[\s@\\:/*?#%\[\]]/.test(raw))return null;
    let host;
    try{host=new URL('https://'+raw+'/').hostname;}catch{return null;}
    if(host.length>253||!host.split('.').every(p=>/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(p)))return null;
    if(/^[\d.]+$/.test(host)&&host!==raw)return null;
    return host;
  }
  handlers.hostRule=({rule,rules=[],connections=8}={})=>{
    const d=dialog('hostRule',tr('تعداد اتصال‌های یک سرور','Connections for a server'),'dns',
      field('host',tr('نام دقیق میزبان یا IPv4','Exact host name or IPv4 address'),rule?.host||'','dir="ltr" maxlength="253" autofocus spellcheck="false" placeholder="files.example.org"')+
      field('ruleConnections',tr('حداکثر اتصال‌ها برای هر فایل','Maximum connections per file'),rule?.connections||connections,'type="number" min="1" max="16" dir="ltr"')+
      hint(tr('نام میزبان را بدون پروتکل، پورت، مسیر یا ستاره وارد کنید. این استثنا فقط برای همین میزبان است.','Enter the host only, without a scheme, port, path or wildcard. This rule applies to this exact host.')),
      cancel()+ok(tr('ذخیره','Save')));
    d.ops.ok=()=>{
      const host=ruleHost(d.val('host'));
      if(!host){d.focus('host');throw Error(tr('نام میزبان معتبر نیست.','Enter a valid host name.'));}
      if(rules.some(r=>r!==rule&&r.host===host)){d.focus('host');throw Error(tr('این میزبان از قبل در فهرست است.','This host is already in the list.'));}
      d.end({host,connections:d.ensure('ruleConnections',1,16)});
    };
    return d.result;
  };
  function wireRules(d,rules){
    const target=d.inp('ruleList');
    function draw(chosen){
      target.innerHTML=rules.length?rules.map((item,i)=>option(i,item.host+'  ·  '+item.connections,chosen)).join(''):option('',tr('استثنایی تعریف نشده است.','No server exceptions.'),'');
      target.disabled=!rules.length;
      d.btn('editRule').disabled=d.btn('removeRule').disabled=!rules.length;
      d.btn('newRule').disabled=rules.length>=128;
    }
    async function modify(add){
      const pos=add?rules.length:Number(target.value);
      const item=await open('hostRule',{rule:rules[pos],rules,connections:d.ensure('connections',1,16)});
      if(item){rules[pos]=item;draw(pos);}
    }
    d.ops.newRule=()=>modify(true);
    d.ops.editRule=()=>modify(false);
    target.ondblclick=()=>{if(!target.disabled)d.run('editRule');};
    d.ops.removeRule=()=>{const pos=Number(target.value);rules.splice(pos,1);draw(Math.max(0,pos-1));};
    draw(0);
  }
  const tabEntries=()=>[
      ['general',tr('عمومی','General')],['types',tr('نوع فایل','File types')],['save',tr('ذخیره در','Save to')],
      ['downloads',tr('دانلودها','Downloads')],['connection',tr('اتصال','Connection')],['proxy',tr('پروکسی / SOCKS','Proxy / SOCKS')],
      ['sites',tr('ورود به سایت‌ها','Site logins')],['dial',tr('مودم / VPN','Dial-up / VPN')],['sounds',tr('صداها','Sounds')]
  ];
  function testChime(){
    const Ctx=window.AudioContext||window.webkitAudioContext;
    if(!Ctx)throw Error(tr('پخش صدا در این محیط ممکن نیست.','Audio is unavailable in this environment.'));
    const ctx=new Ctx();
    [659.26,987.77].forEach((freq,i)=>{
      const osc=ctx.createOscillator(),gain=ctx.createGain(),t=ctx.currentTime+.01+i*.12;
      osc.frequency.value=freq;osc.connect(gain);gain.connect(ctx.destination);gain.gain.setValueAtTime(.0001,t);
      gain.gain.exponentialRampToValueAtTime(.08,t+.012);gain.gain.exponentialRampToValueAtTime(.0001,t+.32);
      osc.start(t);osc.stop(t+.34);
    });setTimeout(()=>ctx.close().catch(()=>{}),750);
  }
  handlers.settings=({tab='general'}={})=>{
    const s=clone(settings());let list=clone(cats()), dirs={...s.categoryDirs};
    const rules=Array.isArray(s.connectionRules)?clone(s.connectionRules):[];
    let currentType=list[0]?.id, currentSave=list[0]?.id;
    const title=tr('تنظیمات برنامه','Preferences');
    const views={
      general:
        '<div class="fd-pair">'+
        select('language',tr('زبان رابط','Language'),[['fa','فارسی'],['en','English']],s.language||state().language||'fa')+
        select('theme',tr('ظاهر برنامه','Appearance'),[['dark',tr('تیره','Dark')],['light',tr('روشن','Light')],['system',tr('همراه ویندوز','System')]],s.theme||'dark')+'</div>'+
        '<div data-accent-picker></div>'+
        check('startTips',tr('نکتهٔ روز را در شروع نشان بده','Show a tip on startup'),!!s.startTips)+
        box(tr('ارتباط با سیستم و مرورگر','Browser and system integration'),
          hint(tr('دانلود با آدرس یا کشیدن لینک فعال است. افزونهٔ مرورگر و پایش خودکار نصب نشده‌اند.','Paste or drop a direct URL. Browser extensions and automatic interception are not installed.'))+
          check('startup',tr('اجرای خودکار با ویندوز','Launch with Windows'),false,'disabled')+
          check('clipboard',tr('پایش خودکار کلیپ‌بورد','Monitor the clipboard'),false,'disabled')+
          '<div class="fd-browser-grid">'+['Google Chrome','Microsoft Edge','Mozilla Firefox','Opera','Apple Safari','Internet Explorer','Edge Legacy'].map((x,i)=>check('browser'+i,x,false,'disabled')).join('')+'</div>'+
          '<div class="fd-mini-actions">'+b('browserHelp',tr('مرورگرها','Browsers'),'outlined','public')+b('keys',tr('کلیدها','Keys'),'outlined')+b('browserMenus',tr('منوی مرورگر','Browser menu'),'outlined')+b('panel',tr('پنل دانلود','Download panel'),'outlined')+'</div>'),
      types:section(tr('دسته‌بندی خودکار','Automatic categories'),tr('پسوند نام فایل، گروه پیشنهادی آن را در پنجرهٔ جدید تعیین می‌کند.','The file extension determines the suggested category for a new download.'))+
        categorySelect('typeGroup',currentType,list)+
        area('extensions',tr('پسوندها با فاصله از هم','Space-separated extensions'),list[0]?.extensions,'dir="ltr" rows="4" maxlength="1800"')+
        row(b('resetType',tr('بازگرداندن','Reset'),'outlined','restart_alt'),b('newCategory',tr('گروه جدید','New category'),'tonal','add'))+
        box(tr('استثناهای دریافت خودکار','Automatic capture exceptions'),
          area('typeExceptions',tr('دامنه‌ها و نشانی‌های استثنا','Excluded sites and URLs'),'','disabled rows="2"')+
          hint(tr('این فهرست به افزونهٔ مرورگر نیاز دارد. دانلود دستی محدود نمی‌شود.','This list requires a browser extension. Manual downloads are unaffected.'))),
      save:section(tr('محل ذخیرهٔ فایل‌ها','Save locations'))+
        dirPick('downloadDir',s.downloadDir||'',false,tr('پوشهٔ پیش‌فرض','Default download folder'))+
        box(tr('ذخیره بر اساس گروه','Per-category folder'),categorySelect('saveGroup',currentSave,list)+
          dirPick('categoryDir',dirs[currentSave]||'')+b('inherit',tr('استفاده از پوشهٔ پیش‌فرض','Use default folder'),'outlined'))+
        box(tr('فایل‌های نیمه‌کاره','Partial files'),hint(tr('فایل‌های در حال دریافت کنار مقصد ذخیره می‌شوند و بعد از اتمام، نام نهایی می‌گیرند.','Partial data is kept beside the destination until completion.'))),
      downloads:section(tr('پنجره‌های دانلود','Download dialogs'))+
        check('showConfirmation',tr('پیش از شروع، اطلاعات دانلود را نشان بده','Show file info before starting'),s.showConfirmation!==false)+
        check('queueOnly',tr('اگر پنجرهٔ اطلاعات غیرفعال است، فقط به صف اضافه کن','When file info is skipped, queue instead of starting'),!!s.queueOnly)+
        check('showQueuePicker',tr('با انتخاب «دانلود بعداً» پنجرهٔ انتخاب صف باز شود','Choose a queue when I select Download later'),!!s.showQueuePicker)+
        check('showProgress',tr('پس از شروع، پنجرهٔ پیشرفت را باز کن','Open progress when starting a download'),s.showProgress!==false)+
        check('showComplete',tr('پایان دانلود را در پنجرهٔ جدا نشان بده','Show the completion dialog'),!!s.showComplete)+
        box(tr('جزئیات پنجرهٔ پیشرفت','Progress dialog layout'),check('expandedProgress',tr('جزئیات اتصال از ابتدا باز باشد','Expand transfer details on open'),s.expandedProgress!==false)+
          check('showLimitTab',tr('زبانهٔ محدودیت سرعت','Speed limiter tab'),s.showLimitTab!==false)+check('showAfterTab',tr('زبانهٔ پایان دانلود','On completion tab'),s.showAfterTab!==false)+
          check('showHideTabs',tr('دکمهٔ پنهان کردن زبانه‌ها را نشان بده','Show buttons to hide tabs'),s.showHideTabs!==false)+
          select('startupPane',tr('زبانهٔ آغازین','Open on'),[['status',tr('وضعیت دانلود','Download status')],['limit',tr('محدودیت سرعت','Speed limiter')],['after',tr('پایان دانلود','On completion')]],s.startupPane||'status'))+
        select('duplicatePolicy',tr('وقتی نشانی تکراری است','Duplicate URL behavior'),[['ask',tr('هر بار بپرس','Ask every time')],['copy',tr('افزودن نسخهٔ شماره‌دار','Create a numbered copy')],['existing',tr('مشاهده یا ادامهٔ مورد قبلی','Use the previous download')]],s.duplicatePolicy||'ask')+
        field('userAgent',tr('شناسهٔ مرورگر برای درخواست‌های بعدی','User-Agent for future requests'),s.userAgent,'dir="ltr" maxlength="512" placeholder="FluxDesk"')+
        b('antivirus',tr('بررسی امنیت فایل','File safety'),'outlined','info'),
      connection:section(tr('اتصال‌ها و محدودیت‌ها','Connections and limits'))+
        '<div class="fd-pair">'+field('maxConcurrent',tr('تعداد دانلود هم‌زمان','Concurrent downloads'),s.maxConcurrent??3,'dir="ltr" type="number" min="1" max="12"')+
        rateInput('speedLimitKB',tr('سقف سرعت کل (KiB/s)','Shared speed cap (KiB/s)'),s.speedLimitKB??0)+'</div>'+
        '<p class="fd-sub">'+esc(tr('صفر یعنی بدون محدودیت کلی. محدودیت هر فایل را در پنجرهٔ پیشرفت آن تنظیم کنید.','Zero removes the shared speed cap. Set a file-specific limit in its progress window.'))+'</p>'+
        box(tr('اتصال‌های هر فایل','Connections per file'),
        '<div class="fd-pair">'+field('connections',tr('حداکثر اتصال‌ها','Maximum connections'),s.connections??8,'type="number" min="1" max="16" dir="ltr"')+
        field('retryCount',tr('تلاش مجدد خودکار','Automatic retries'),s.retryCount??3,'type="number" min="0" max="8" dir="ltr"')+'</div>'+
        hint(tr('دانلود چندبخشی به پشتیبانی سرور از بازهٔ بایت و شناسهٔ معتبر فایل نیاز دارد. در غیر این صورت برنامه از یک اتصال استفاده می‌کند.','Parallel transfers require server support for byte ranges and a reliable file validator. Otherwise FluxDesk uses a single stream.'),'network_check')+
        select('ruleList',tr('استثناهای میزبان','Server exceptions'),[],'','dir="ltr"')+
        '<div class="fd-mini-actions">'+b('newRule',tr('جدید','New'),'tonal','add')+b('editRule',tr('ویرایش','Edit'),'outlined','edit')+b('removeRule',tr('حذف','Delete'),'outlined','delete')+'</div>')+
        box(tr('سهمیهٔ داده','Transfer quota'),check('quota',tr('اعمال سقف مصرف در بازهٔ زمانی','Limit data over a time interval'),false,'disabled')+
          '<div class="fd-pair">'+field('quotaMB',tr('حداکثر مگابایت','Max. MB'),'','disabled')+field('quotaHours',tr('بازهٔ زمانی (ساعت)','Interval (hours)'),'','disabled')+'</div>'),
      proxy:section(tr('تنظیمات پروکسی و SOCKS','Proxy and SOCKS configuration'))+
        hint(tr('در این نسخه مسیر اتصال از تنظیمات محیط شبکه می‌آید. پروکسی دستی درون برنامه فعال نیست.','Network routing follows the environment. Custom in-app proxy configuration is not enabled.'))+
        select('proxySource',tr('روش اتصال','Configuration'),[['system',tr('تنظیمات سیستم','System settings')],['none',tr('بدون پروکسی','None')],['auto',tr('اسکریپت خودکار','Automatic script')],['manual',tr('دستی','Manual')]],'system','disabled')+
        box(tr('پروکسی دستی','Manual proxy'),'<div class="fd-pair">'+field('proxyAddress',tr('نام سرور','Server'),'','disabled')+field('proxyPort',tr('درگاه','Port'),'','disabled')+'</div>'+
          row(check('http','HTTP',false,'disabled'),check('https','HTTPS',false,'disabled'),check('ftp','FTP',false,'disabled'))+field('proxyExcept',tr('استثناها','Exceptions'),'','disabled')),
      sites:section(tr('حساب‌های کاربری سایت‌ها','Site logins'))+
        hint(tr('رمزها روی دیسک ذخیره نمی‌شوند. برای دانلود احرازشده از پنجرهٔ افزودن آدرس با HTTPS استفاده کنید.','Passwords are never saved to disk. Use Add URL with an HTTPS address for authenticated downloads.'),'lock')+
        '<div class="fd-table-wrap"><table class="fd-table"><thead><tr><th>'+esc(tr('نشانی','Address'))+'</th><th>'+esc(tr('نام کاربری','User'))+'</th><th>'+esc(tr('رمز','Password'))+'</th></tr></thead><tbody><tr><td colspan="3">'+esc(tr('هیچ حسابی ذخیره نشده است.','No saved accounts.'))+'</td></tr></tbody></table></div>'+
        b('authenticated',tr('افزودن دانلود با ورود','Add a private download'),'tonal','key'),
      dial:section(tr('اتصال مودم و VPN ویندوز','Windows dial-up / VPN'))+off()+
        check('dialEnabled',tr('مدیریت اتصال ویندوز','Manage the Windows connection'),false,'disabled')+
        box(tr('گزینه‌های اتصال','Connection options'),field('dialName',tr('نام اتصال','Connection name'),'','disabled')+field('dialLogin',tr('نام کاربری','Username'),'','disabled'))+
        box(tr('اتصال مجدد','Redial'),'<div class="fd-pair">'+field('retries',tr('تعداد دفعات','Attempts'),'','disabled')+field('delay',tr('فاصله (ثانیه)','Interval (seconds)'),'','disabled')+'</div>'),
      sounds:section(tr('صداهای برنامه','Notification sounds'))+
        box(tr('رویدادهای دانلود','Download events'),check('playSounds',tr('هنگام پایان دانلود صدا پخش کن','Play a sound when a download finishes'),!!s.playSounds)+
          b('beep',tr('پخش آزمایشی','Play sound'),'tonal','volume_up'))
    };
    const entries=tabEntries().map(([k,t])=>[k,t,views[k]]);
    const d=dialog('settings',title,'settings',tabset(entries,entries.some(x=>x[0]===tab)?tab:'general',title),
      b('help',tr('راهنما','Help'),'fd-text','help')+'<i></i>'+cancel()+b('apply',tr('اعمال','Apply'),'tonal')+ok());
    const picker=d.$('[data-accent-picker]');
    picker.dataset.accent=s.accent||'mint';
    window.FluxTelemetry?.picker(picker);
    wireRules(d,rules);
    function syncDownloadOptions(){
      d.inp('queueOnly').disabled=d.checked('showConfirmation');
      const pane=d.inp('startupPane');
      pane.options[1].disabled=!d.checked('showLimitTab');pane.options[2].disabled=!d.checked('showAfterTab');
      if(pane.selectedOptions[0]?.disabled)pane.value='status';
      d.inp('showHideTabs').disabled=!d.checked('showLimitTab')&&!d.checked('showAfterTab');
    }
    for(const name of ['showConfirmation','showLimitTab','showAfterTab'])d.inp(name).onchange=syncDownloadOptions;
    syncDownloadOptions();
    const saveType=()=>{const category=list.find(c=>c.id===currentType);if(category)category.extensions=extensions(d.val('extensions'));};
    const saveDir=()=>{if(currentSave){if(d.val('categoryDir'))dirs[currentSave]=d.val('categoryDir');else delete dirs[currentSave];}};
    d.inp('typeGroup').onchange=()=>{saveType();currentType=d.val('typeGroup');d.set('extensions',list.find(c=>c.id===currentType)?.extensions);};
    d.inp('saveGroup').onchange=()=>{saveDir();currentSave=d.val('saveGroup');d.set('categoryDir',dirs[currentSave]||'');};
    d.ops.resetType=()=>d.set('extensions',cats().find(c=>c.id===currentType)?.extensions||'');
    d.ops.inherit=()=>d.set('categoryDir','');d.ops.beep=testChime;
    d.ops.newCategory=async()=>{
      saveType();saveDir();const added=await open('category');if(!added)return;
      list.unshift(added);if(settings().categoryDirs?.[added.id])dirs[added.id]=settings().categoryDirs[added.id];
      for(const k of ['typeGroup','saveGroup'])d.inp(k).insertAdjacentHTML('afterbegin',option(added.id,added.name,''));
      currentType=added.id;d.set('typeGroup',added.id);d.set('extensions',added.extensions);
    };
    d.ops.authenticated=()=>{void open('add',{auth:true});};
    d.ops.help=()=>open('help',{topic:'settings'});
    d.ops.keys=()=>open('help',{topic:'keys'});
    d.ops.antivirus=()=>notice(tr('بررسی فایل','File checks'),hint(tr('اسکنر خارجی خودکار اجرا نمی‌شود. از محافظت فعال سیستم استفاده کنید و فایل‌های ناشناس را اجرا نکنید.','FluxDesk does not run a separate executable scanner. Keep your system protection enabled and avoid opening untrusted files.')),'info');
    for(const key of ['browserHelp','browserMenus','panel'])d.ops[key]=()=>notice(tr('یکپارچه‌سازی مرورگر','Browser integration'),hint(tr('این نسخه افزونه، منوی مرورگر یا پنل شناور نصب نمی‌کند. برای افزودن آدرس، لینک مستقیم را روی پنجره رها کنید یا در پنجرهٔ آدرس بچسبانید.','This build does not install extensions, browser menus or floating media panels. Drag a direct link into the app or paste it in Add URL.')),'public');
    const apply=async finish=>{
      saveType();saveDir();
      const maxConcurrent=d.ensure('maxConcurrent',1,12), speedLimitKB=d.ensure('speedLimitKB',0,1000000);
      const userAgent=d.val('userAgent');
      if(/[^\x20-\x7e]/.test(userAgent)){d.focus('userAgent');throw Error(tr('شناسه باید از حروف و نشانه‌های لاتین ساخته شود.','User-Agent must be printable ASCII.'));}
      const patch={maxConcurrent,speedLimitKB,userAgent,language:d.val('language'),theme:d.val('theme'),categoryDirs:dirs,categories:list,duplicatePolicy:d.val('duplicatePolicy'),
        connections:d.ensure('connections',1,16),retryCount:d.ensure('retryCount',0,8),connectionRules:rules,accent:picker.dataset.accent,startupPane:d.val('startupPane')};
      for(const k of ['startTips','showConfirmation','queueOnly','showQueuePicker','showProgress','showComplete','expandedProgress','showLimitTab','showAfterTab','showHideTabs','playSounds'])patch[k]=d.checked(k);
      const languageChanged=patch.language!==(s.language||state().language);
      await savePrefs(patch);
      if(finish||languageChanged)d.end(true);
      if(!finish)notify(tr('تنظیمات ذخیره شد.','Settings saved.'));
    };
    d.ops.apply=()=>apply(false);d.ops.ok=()=>apply(true);return d.result;
  };

  // The scheduler stores only portable schedule data. Timers run in app.js;
  // no operating system shutdown, service or network setting is touched here.
  function queueDefaults(id=rid('queue'),name=''){
    return {id,name,enabled:false,startTime:'09:00',stopEnabled:false,endTime:'17:00',mode:'once',date:localDate(),
      days:[0,1,2,3,4,5,6],maxConcurrent:Math.min(3,settings().maxConcurrent||3),order:[]};
  }
  function qName(q){
    return q.id==='main' && ['صف اصلی','Main queue','Main Queue'].includes(q.name)?tr('صف اصلی','Main queue'):q.name;
  }
  function queueDialog({queue,standalone=true,existing=queues()}={}){
    const original=typeof queue==='string'?queues().find(x=>x.id===queue):queue;
    const d=dialog('queue',original?tr('ویرایش صف','Rename queue'):tr('صف جدید','New queue'),'playlist_add',
      field('queueName',tr('نام صف','Queue name'),original?.name,'dir="auto" maxlength="70" autofocus'),cancel()+ok());
    d.ops.ok=async()=>{
      const name=d.val('queueName');
      if(!name||existing.some(q=>q.id!==original?.id&&q.name.toLowerCase()===name.toLowerCase()))throw Error(tr('نامی جدید برای صف وارد کنید.','Enter a unique queue name.'));
      const queue=original?{...original,name}:queueDefaults(rid('queue'),name);
      if(standalone){
        const next=original?existing.map(x=>x.id===queue.id?queue:x):[...existing,queue];
        await invoke('save_queues',{queues:next});await refresh();
      }
      d.end(queue);
    };
    return d.result;
  }
  handlers.queue=queueDialog;
  handlers.scheduler=({id,queue,tab='schedule'}={})=>{
    const list=clone(queues()).map(q=>({...queueDefaults(q.id,q.name),...q}));
    let chosen=list.find(x=>x.id===(id||queue?.id||queue||state().activeQueue))||list[0],selected;
    const daynames=isFa()?['یکشنبه','دوشنبه','سه‌شنبه','چهارشنبه','پنجشنبه','جمعه','شنبه']:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const schedule=check('enabled',tr('شروع خودکار در زمان مشخص','Start downloads on schedule'))+
      '<div class="fd-pair">'+field('startTime',tr('زمان شروع','Start time'),'','type="time" dir="ltr"')+
      select('mode',tr('تکرار','Repeat'),[['once',tr('یک بار','Once')],['daily',tr('روزانه','Daily')],['weekly',tr('روزهای انتخابی','Selected days')]])+'</div>'+
      field('date',tr('تاریخ اجرا','Date'),'','type="date" dir="ltr"','fd-date')+
      '<div class="fd-week">'+daynames.map((name,i)=>check('day'+i,name)).join('')+'</div>'+
      row(check('stopEnabled',tr('پایان در ساعت مشخص','Stop at a specific time')),field('endTime',tr('زمان پایان','Stop time'),'','type="time" dir="ltr"'))+
      hint(tr('زمان‌بندی فقط وقتی برنامه باز است اجرا می‌شود و از ساعت محلی ویندوز استفاده می‌کند.','Schedules run only while FluxDesk is open and use local system time.'),'schedule')+
      '<details class="fd-extra"><summary>'+esc(tr('گزینه‌های پایان و اتصال','Additional completion and connection actions'))+'</summary>'+
        row(b('retrySettings',tr('تنظیم تلاش مجدد برای همهٔ فایل‌ها','Set retries for all files'),'tonal','replay'))+
        check('scheduleClose',tr('خروج پس از پایان صف','Exit after queue processing'),false,'disabled')+
        check('schedulePower',tr('خاموش کردن رایانه پس از پایان صف','Turn off the computer when done'),false,'disabled')+
        hint(tr('عملیات سیستمی خودکار غیرفعال‌اند.','Automatic system actions are disabled.'))+'</details>';
    const files=field('queueCap',tr('تعداد فایل‌های هم‌زمان','Concurrent files'),'','type="number" min="1" max="12" dir="ltr"')+
      '<p class="fd-sub">'+esc(tr('اولویت بیشتر زودتر شروع می‌شود. جابه‌جایی در فهرست، ترتیب موارد هم‌اولویت را تغییر می‌دهد.','Higher priority starts first. Reorder files here to break ties within a priority.'))+'</p>'+
      '<div class="fd-file-list" role="listbox" aria-label="'+esc(tr('فایل‌های صف','Queued files'))+'"></div>'+
      '<div class="fd-mini-actions">'+b('up',tr('بالا','Up'),'tonal','arrow_upward')+b('down',tr('پایین','Down'),'tonal','arrow_downward')+b('unqueue',tr('خروج از صف','Remove from queue'),'outlined','remove')+'</div>';
    const limits=rateInput('queueLimit',tr('سقف سرعت هر فایل صف (کیلوبایت/ثانیه)','Limit per queue file (KB/s)'),0)+
      hint(tr('اعمال این مقدار سرعت فایل‌های فعلی صف را تغییر می‌دهد. صفر یعنی بازگشت به تنظیم عمومی.','Apply this limit to the files currently in the queue. Zero uses the global setting.'))+
      b('applyQueueLimit',tr('اعمال به فایل‌های صف','Apply to queue files'),'tonal','speed');
    const title=tr('زمان‌بندی و صف‌ها','Scheduler and queues');
    const panes=[['schedule',tr('زمان‌بندی','Schedule'),schedule],['files',tr('فایل‌های صف','Files in queue'),files],['limits',tr('محدودیت‌ها','Limits'),limits]];
    const d=dialog('scheduler',title,'calendar_month','<div class="fd-schedule-layout"><aside class="fd-schedule-side">'+
      section(tr('صف‌ها','Queues'))+'<div class="fd-queue-picker"></div><div class="fd-queue-tools">'+
      b('createQueue',tr('صف جدید','New queue'),'tonal','add')+b('renameQueue',tr('ویرایش','Rename'),'outlined','edit')+b('removeQueue',tr('حذف','Delete'),'outlined','delete')+'</div></aside>'+
      '<div class="fd-schedule-main"><h3 data-out="queueTitle" dir="auto"></h3>'+tabset(panes,panes.some(x=>x[0]===tab)?tab:'schedule',title)+'</div></div>',
      b('queueHelp',tr('راهنما','Help'),'fd-text','help')+b('start',tr('شروع اکنون','Start now'),'tonal','play_arrow')+b('stop',tr('توقف','Stop'),'outlined','stop')+'<i></i>'+
      b('apply',tr('اعمال','Apply'),'tonal')+ok(tr('ذخیره و بستن','Save and close')));
    function members(){
      const byID=new Map(jobs().filter(j=>j.queue===chosen.id).map(j=>[j.id,j]));
      const order=Array.from(new Set([...(chosen.order||[]),...byID.keys()])).filter(id=>byID.has(id));
      chosen.order=order;return order.map(id=>byID.get(id));
    }
    function drawFiles(){
      const items=members();if(!items.some(j=>j.id===selected))selected=items[0]?.id;
      d.$('.fd-file-list').innerHTML=items.length?items.map((j,i)=>'<button type="button" role="option" aria-selected="'+(j.id===selected)+'" data-index="'+i+'" class="fd-list-row"><span>'+(i+1)+'</span><bdi>'+esc(j.name)+'</bdi><small>'+esc(priorityOptions().find(([v])=>v===(j.priority??0))?.[1])+' · '+esc(status(j.status))+'</small></button>').join(''):'<p class="fd-sub">'+esc(tr('هنوز فایلی به این صف اضافه نشده است.','This queue has no files.'))+'</p>';
      const pos=items.findIndex(j=>j.id===selected);
      d.btn('up').disabled=pos<=0;d.btn('down').disabled=pos<0||pos===items.length-1;
      d.btn('unqueue').disabled=pos<0;d.btn('applyQueueLimit').disabled=!items.length;
    }
    function refreshMode(){
      const active=d.checked('enabled'),mode=d.val('mode');
      d.$('.fd-week').hidden=mode!=='weekly';d.$('.fd-date').hidden=mode!=='once';
      for(const k of ['startTime','mode','date',...daynames.map((_,i)=>'day'+i)])d.inp(k).disabled=!active;
      d.inp('endTime').disabled=!d.checked('stopEnabled');
    }
    function redraw(){
      d.msg('queueTitle',qName(chosen));d.$('.fd-queue-picker').innerHTML=list.map((q,i)=>'<button type="button" class="fd-queue-row" data-qindex="'+i+'" aria-pressed="'+(q.id===chosen.id)+'">'+ico('playlist_play')+'<bdi>'+esc(qName(q))+'</bdi></button>').join('');
      d.btn('removeQueue').disabled=chosen.id==='main'||list.length===1;
      d.inp('enabled').checked=!!chosen.enabled;d.inp('stopEnabled').checked=!!chosen.stopEnabled;
      for(const k of ['mode','date','startTime','endTime'])d.set(k,chosen[k]);
      d.set('queueCap',chosen.maxConcurrent);daynames.forEach((_,i)=>d.inp('day'+i).checked=chosen.days?.includes(i));
      selected=null;refreshMode();drawFiles();
      d.set('queueLimit',members()[0]?.speedLimitKB||0);
    }
    function store(){
      const days=daynames.map((_,i)=>i).filter(i=>d.checked('day'+i));
      if(d.checked('enabled')&&(!d.val('startTime')||(d.val('mode')==='once'&&!d.val('date'))||(d.val('mode')==='weekly'&&!days.length))){
        d.selectTab('schedule');throw Error(tr('زمان شروع و روز اجرا را مشخص کنید.','Select a start time and date or days.'));
      }
      if(d.checked('stopEnabled')&&!d.val('endTime')){d.focus('endTime');throw Error(tr('زمان پایان را وارد کنید.','Set a stop time.'));}
      Object.assign(chosen,{enabled:d.checked('enabled'),stopEnabled:d.checked('stopEnabled'),startTime:d.val('startTime'),endTime:d.val('endTime'),mode:d.val('mode'),date:d.val('date'),days,maxConcurrent:d.ensure('queueCap',1,12)});
    }
    async function save(silent=false){
      store();await invoke('save_queues',{queues:list});await refresh();if(!silent)notify(tr('زمان‌بندی ذخیره شد.','Schedule saved.'));
    }
    ['enabled','stopEnabled','mode'].forEach(k=>d.inp(k).onchange=refreshMode);
    d.$('.fd-queue-picker').onclick=e=>{
      const btn=e.target.closest('[data-qindex]');if(!btn||d.busy)return;
      try{store();chosen=list[+btn.dataset.qindex];d.clearError();redraw();}catch(err){d.error(err);}
    };
    d.$('.fd-file-list').onclick=e=>{
      const btn=e.target.closest('[data-index]');if(!btn||d.busy)return;
      selected=chosen.order[+btn.dataset.index];drawFiles();
    };
    function shift(delta){
      const a=chosen.order,i=a.indexOf(selected),idx=i+delta;if(i<0||idx<0||idx>=a.length)return;
      [a[i],a[idx]]=[a[idx],a[i]];drawFiles();d.$('.fd-file-list [aria-selected=true]')?.scrollIntoView?.({block:'nearest'});
    }
    d.ops.up=()=>shift(-1);d.ops.down=()=>shift(1);
    d.ops.unqueue=async()=>{
      if(!selected)return;
      await invoke('update_job',{id:selected,patch:{queue:''}});await refresh();drawFiles();
    };
    d.ops.applyQueueLimit=async()=>{
      const n=d.ensure('queueLimit',0,1000000);
      if(!await ask(tr('اعمال محدودیت سرعت','Apply speed limit'),tr('این تغییر برای همهٔ فایل‌های فعلی صف اعمال می‌شود.','Apply this change to all files now in the queue?')))return;
      for(const j of members())await invoke('update_job',{id:j.id,patch:{speedLimitKB:n}});
      await refresh();notify(tr('محدودیت سرعت ذخیره شد.','Speed limits updated.'));
    };
    d.ops.createQueue=async()=>{store();const q=await queueDialog({standalone:false,existing:list});if(q){list.push(q);chosen=q;redraw();}};
    d.ops.renameQueue=async()=>{store();const q=await queueDialog({queue:chosen,standalone:false,existing:list});if(q){chosen.name=q.name;redraw();}};
    d.ops.removeQueue=async()=>{
      if(chosen.id==='main')return;
      if(members().length)throw Error(tr('اول فایل‌ها را از صف خارج کنید.','Remove or move the files in this queue first.'));
      if(!await ask(tr('حذف صف؟','Delete queue?'),qName(chosen),true))return;
      list.splice(list.indexOf(chosen),1);chosen=list[0];redraw();
    };
    d.ops.apply=()=>save();d.ops.ok=async()=>{await save(true);d.end(true);};
    d.ops.queueHelp=()=>open('help',{topic:'schedule'});
    d.ops.retrySettings=()=>open('settings',{tab:'connection'});
    d.ops.start=async()=>{await save(true);await action('startQueue',{id:chosen.id});drawFiles();};
    d.ops.stop=async()=>{await action('stopQueue',{id:chosen.id});drawFiles();};
    d.onTab=key=>{if(key==='files')drawFiles();};
    redraw();return d.result;
  };

  function reviewLinks(raw, {html=false,baseURL='',format='text'}={}){
    const list=[];
    let skipped=0;
    if(format==='json'){
      let obj;
      try{obj=JSON.parse(raw);}catch{throw Error(tr('فایل JSON خوانده نشد.','Unable to read the JSON file.'));}
      const entries=Array.isArray(obj)?obj:obj?.downloads;
      if(!Array.isArray(entries))throw Error(tr('فهرست دانلود در فایل پیدا نشد.','No list of downloads was found.'));
      entries.slice(0,501).forEach(v=>{if(typeof v==='string')list.push({url:v});else if(v&&typeof v.url==='string')list.push({url:v.url,name:v.name,description:v.description,category:v.category});else skipped++;});
    }else if(html){
      // Read attributes as plain text. No browser DOM or network request is created.
      let base=baseURL?safeUrl(baseURL):undefined;
      for(const match of raw.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)){
        if(list.length>500)break;
        const value=(match[1]||match[2]||match[3]||'').replaceAll('&amp;','&').trim();
        if(!value||value[0]==='#')continue;
        // Extract only an immediate, bounded plain-text label; never instantiate
        // or visit the imported document (including image/script URLs).
        const tail=raw.slice(match.index+match[0].length,match.index+match[0].length+2048);
        const label=/^href/i.test(match[0])?tail.match(/^[^>]*>([^<]+)<\/a\s*>/i)?.[1]:'';
        try{list.push({url:new URL(value,base).href,linkText:label?.trim().replaceAll('&amp;','&').slice(0,1500)||''});}catch{skipped++;}
      }
      if(!list.length)for(const m of raw.matchAll(/https?:\/\/[^\s<>"']+/gi)){if(list.length>500)break;list.push({url:m[0]});}
    }else{
      for(const line of raw.split(/[\r\n]+/)){
        if(list.length>500)break;
        if(!line.trim()||line.trim().startsWith('#'))continue;
        const urls=line.match(/https?:\/\/[^\s<>"']+/gi);
        if(urls)list.push(...urls.slice(0,501).map(url=>({url})));else skipped++;
      }
    }
    if(list.length>500)throw Error(tr('در هر نوبت حداکثر ۵۰۰ لینک وارد کنید.','Import at most 500 links at once.'));
    const used=new Set(),result=[];
    for(const item of list){
      try {
        const url=safeUrl(item.url);if(used.has(url)){skipped++;continue;}used.add(url);
        const name=validName(typeof item.name==='string'&&item.name? item.name:fileName(url));
        result.push({url,name,linkText:item.linkText||'',description:typeof item.description==='string'?item.description.slice(0,1500):'',category:value(item.category,cats(),fileCategory(name,url))});
      }catch{skipped++;}
    }
    if(!result.length)throw Error(tr('لینک معتبر HTTP یا HTTPS پیدا نشد.','No valid HTTP or HTTPS links were found.'));
    return {items:result,skipped};
  }
  function batchRange(d,preview=false){
    const letters=d.val('series')==='letters';
    let from=d.val('from'),to=d.val('to');
    const pattern=d.val('pattern');if(!pattern.includes('*'))throw Error(tr('جای شماره یا حرف، یک ستاره (*) بگذارید.','Use an asterisk (*) as the changing part of the URL.'));
    const integer=(k,min,max)=>{
      if(!preview)return d.ensure(k,min,max);
      const raw=d.val(k),n=Number(raw);
      if(!raw||!Number.isInteger(n)||n<min||n>max)throw Error('Incomplete sequence');
      return n;
    };
    if(letters){
      if(!/^[A-Za-z]$/.test(from)||!/^[A-Za-z]$/.test(to)||(/[a-z]/.test(from)!==/[a-z]/.test(to)))throw Error(tr('دو حرف لاتین هم‌حالت وارد کنید.','Enter two letters using the same case.'));
      from=from.charCodeAt(0);to=to.charCodeAt(0);
    }else{
      from=integer('from',0,99999999);to=integer('to',0,99999999);
    }
    const width=letters?1:integer('width',1,8);
    if(from>to||to-from>=500)throw Error(tr('بازهٔ صعودی با حداکثر ۵۰۰ عضو انتخاب کنید.','Choose an ascending sequence of up to 500 items.'));
    const make=i=>pattern.replaceAll('*',letters?String.fromCharCode(i):String(i).padStart(width,'0'));
    if(preview)return [make(from),from<to?make(from+1):'—',make(to)];
    return Array.from({length:to-from+1},(_,i)=>make(from+i)).join('\n');
  }
  handlers.editLink=({item,linkText=false})=>{
    const d=dialog('editLink',tr('ویرایش لینک','Edit link'),'edit',
      field('linkURL',tr('نشانی','URL'),item.url,'type="url" dir="ltr" maxlength="8192" spellcheck="false"')+
      field('linkName',tr('نام فایل','File name'),item.name,'dir="auto" maxlength="235" autofocus')+
      area('linkDescription',tr('توضیحات','Description'),item.description||(linkText?item.linkText:''),'dir="auto" maxlength="1500" rows="2"')+
      categorySelect('linkCategory',item.category),cancel()+ok(tr('ذخیره','Save')));
    d.ops.ok=()=>d.end({url:safeUrl(d.val('linkURL')),name:validName(d.val('linkName')),description:d.val('linkDescription'),category:d.val('linkCategory'),linkText:''});
    return d.result;
  };
  function multiple(kind,{urls=[],url='',format='text',clipboard=false}={}){
    let items=[],key='text',skipped=0,loginOrigin='';
    const unselected=new Set();
    const grab=kind==='grabber',batch=kind==='batch',isImport=kind==='import';
    const title=grab?tr('جمع‌آوری لینک‌ها','Link grabber'):isImport?tr('وارد کردن دانلودها','Import downloads'):tr('دانلود گروهی','Batch download');
    const prefill=typeof urls==='string'?urls:urls.map(x=>x.url||x).join('\n');
    const pasted=area('raw',grab?tr('متن یا HTML صفحه','Page text or HTML'):tr('لینک‌ها، هر کدام در یک خط','One link per line'),prefill||url,'dir="ltr" rows="5" spellcheck="false" maxlength="2000000" placeholder="https://example.org/file.zip"')+
      '<div class="fd-mini-actions">'+(isImport||grab?label(tr('انتخاب فایل','Select file'),'<input type="file" name="sourcefile" accept="'+(grab?'.html,.htm,.txt':'.txt,.json,.urls')+'">'):'')+
      b('paste',tr('چسباندن متن','Paste'),'outlined','content_paste')+'</div>';
    const range=field('pattern',tr('آدرس با الگوی ستاره','URL with * placeholder'),url||'','dir="ltr" maxlength="8192" placeholder="https://example.org/photo-*.jpg"')+
      select('series',tr('جایگزین ستاره','Replace * with'),[['numbers',tr('اعداد','Numbers')],['letters',tr('حروف لاتین','Letters')]],'numbers')+
      '<div class="fd-trio">'+field('from',tr('از','From'),1,'dir="ltr" maxlength="8"')+field('to',tr('تا','To'),5,'dir="ltr" maxlength="8"')+field('width',tr('تعداد رقم','Digits'),3,'type="number" min="1" max="8" dir="ltr"')+'</div>'+
      infoRows([['patternFirst',tr('فایل اول','First file'),'—','ltr'],['patternSecond',tr('فایل دوم','Second file'),'—','ltr'],['patternLast',tr('فایل آخر','Last file'),'—','ltr']])+
      check('batchAuth',tr('ورود برای همین دنباله از یک میزبان HTTPS','Use authorization for this one HTTPS origin'))+
      '<div class="fd-pair" data-batch-auth hidden>'+field('batchLogin',tr('نام کاربری','Login'),'','dir="auto" maxlength="256" disabled')+field('batchPassword',tr('رمز، فقط در این نشست','Password, this session only'),'','type="password" dir="ltr" maxlength="512" disabled')+'</div>';
    if(batch&&!clipboard&&!prefill&&!url)key='pattern';
    const inputPanel=(grab?hint(tr('صفحه را خودکار نمی‌خزد. لینک‌های متن یا HTML محلی را بدون اجرای آن استخراج و پیش از افزودن نمایش می‌دهد.','Extract and review links from selected text or local HTML. This does not crawl websites or execute page code.'))+
      field('project',tr('نام پروژهٔ جمع‌آوری','Grabber project'),tr('پروژهٔ ','Project ')+localDate(),'dir="auto" maxlength="70"')+field('base',tr('نشانی پایه برای مسیرهای نسبی (اختیاری)','Base URL for relative links (optional)'),'','dir="ltr" placeholder="https://example.org/path/"'):'')+
      (isImport?select('format',tr('فرمت ورودی','Input format'),[['text',tr('فهرست متنی','Plain text')],['json','FluxDesk JSON']],format):'')+
      (batch?tabset([['pattern',tr('دنبالهٔ فایل‌ها','Sequence'),range],['text',tr('فهرست آدرس‌ها','URL list'),pasted]],key,title):pasted);
    const d=dialog(kind,title,grab?'manage_search':isImport?'file_upload':'playlist_add',
      '<div class="fd-stack" data-step="input">'+inputPanel+'</div>'+
      '<div class="fd-stack" data-step="review" hidden>'+
      '<div class="fd-mini-actions">'+check('hideHtml',tr('پنهان کردن HTML','Hide HTML'))+check('hideImages',tr('پنهان کردن تصاویر','Hide images'))+
        (grab?check('linkText',tr('توضیحات از متن لینک','Use link text as description')):'')+'</div>'+
      '<div class="fd-mini-actions">'+check('all',tr('انتخاب همه','Select all'),true)+'<span data-out="count" aria-live="polite"></span></div>'+
      '<div class="fd-review-list"></div><div class="fd-pair">'+
        select('destination',tr('مقصد','Destination'),[['auto',tr('پوشهٔ هر گروه','Use category folders')],['folder',tr('یک پوشه برای همه','One folder for all')],...cats()],'auto')+
        select('queue',tr('صف دانلود','Queue'),queues().map(q=>[q.id,qName(q)]),queues()[0]?.id||'main')+'</div>'+
        '<div data-one-folder hidden>'+dirPick('sharedFolder',settings().downloadDir||'')+'</div>'+
        '<div class="fd-pair">'+field('nameMask',tr('الگوی نام، * به جای نام کامل فایل','Name pattern, * for the full file name'),'*','dir="ltr" maxlength="170" placeholder="project-*"')+priorityField()+'</div>'+
        check('skip',tr('از نشانی‌های موجود در فهرست بگذر','Skip URLs already in the list'),true)+
        '<p class="fd-sub" data-out="status" role="status"></p></div>',
      cancel()+b('back',tr('بازگشت','Back'),'outlined','','hidden')+
      b('preview',tr('بررسی لینک‌ها','Review links'),'primary','manage_search','data-primary')+b('ok',tr('افزودن به صف','Add to queue'),'primary','playlist_add','hidden disabled'));
    const toReview=on=>{
      d.$('[data-step=input]').hidden=on;d.$('[data-step=review]').hidden=!on;
      d.btn('back').hidden=!on;d.btn('preview').hidden=on;d.btn('preview').disabled=on;
      d.btn('ok').hidden=!on;d.btn('ok').disabled=!on;
      d.btn('ok').toggleAttribute('data-primary',on);d.btn('preview').toggleAttribute('data-primary',!on);
    };
    const count=()=>{
      const checked=d.all('.fd-review-list input:checked').length,visibleCount=d.all('.fd-review-list input').length;
      d.inp('all').checked=visibleCount>0&&checked===visibleCount;d.inp('all').indeterminate=checked>0&&checked<visibleCount;
      d.inp('all').disabled=!visibleCount;
      d.msg('count',tr(checked+' انتخاب شده'+(skipped?'، '+skipped+' مورد تکراری یا نامعتبر':''),checked+' selected'+(skipped?' · '+skipped+' duplicate or invalid':'')));
      d.btn('ok').disabled=checked===0;
    };
    const render=()=>{
      const hideWeb=d.checked('hideHtml'),hideImg=d.checked('hideImages');
      const rows=items.map((item,i)=>{
        const pathname=new URL(item.url).pathname;
        if((hideWeb&&/\.(?:html?|xhtml|shtml)$/i.test(pathname))||(hideImg&&/\.(?:gif|jpe?g|webp|bmp|tiff?|png|svg|ico|heic|avif)$/i.test(pathname)))return '';
        const editKey='editLink'+i;
        d.ops[editKey]=async()=>{
          const changed=await open('editLink',{item,linkText:d.checked('linkText')});if(!changed)return;
          if(loginOrigin&&new URL(changed.url).origin!==loginOrigin)throw Error(tr('برای این دنباله، همهٔ آدرس‌ها باید از یک مبدأ HTTPS باشند.','All authorized URLs must have the same HTTPS origin.'));
          if(items.some((x,k)=>k!==i&&x.url===changed.url))throw Error(tr('این آدرس در فهرست هست.','That URL is already in the list.'));
          items[i]=changed;render();d.btn(editKey)?.focus();
        };
        return '<div class="fd-review-actions"><label class="fd-review-entry"><input type="checkbox" '+(!unselected.has(i)?'checked ':'')+'data-row="'+i+'"><span dir="ltr"><bdi>'+esc(item.name)+'</bdi><small title="'+esc(item.url)+'">'+esc(item.url)+'</small></span></label>'+
         b(editKey,tr('ویرایش','Edit'),'fd-text','edit','aria-label="'+esc(tr('ویرایش ','Edit ')+item.name)+'"')+'</div>';
      }).join('');
      d.$('.fd-review-list').innerHTML=rows||hint(tr('فیلتری را بردارید تا لینک‌ها نمایش داده شوند.','Remove a filter to display links.'));
      count();
    };
    d.onTab=next=>{key=next;};
    if(batch){
      const previewSequence=()=>{
        let values;
        try{values=batchRange(d,true);}catch{values=['—','—','—'];}
        ['patternFirst','patternSecond','patternLast'].forEach((k,i)=>{
          d.msg(k,values[i]);d.$('[data-out="'+k+'"]').title=values[i];
        });
      };
      for(const name of ['pattern','from','to','width'])d.inp(name).oninput=previewSequence;
      d.inp('series').onchange=()=>{const letters=d.val('series')==='letters';d.inp('width').disabled=letters;d.set('from',letters?'A':'1');d.set('to',letters?'E':'5');previewSequence();};
      d.inp('batchAuth').onchange=()=>{
        const on=d.checked('batchAuth');d.$('[data-batch-auth]').hidden=!on;
        for(const k of ['batchLogin','batchPassword']){d.inp(k).disabled=!on;if(!on)d.set(k,'');}
        if(on)d.focus('batchLogin');
      };
      previewSequence();
    }
    if(d.inp('sourcefile'))d.inp('sourcefile').onchange=async e=>{
      const f=e.target.files[0];if(!f)return;
      try{
        if(f.size>2000000)throw Error(tr('حجم فایل باید کمتر از ۲ مگابایت باشد.','Choose a file smaller than 2 MB.'));
        d.set('raw',await f.text());if(isImport)d.set('format',/\.json$/i.test(f.name)?'json':'text');d.clearError();
      }catch(e){d.error(e);}
    };
    d.ops.paste=async()=>{
      try{d.set('raw',await navigator.clipboard.readText());d.focus('raw');}
      catch{d.focus('raw');throw Error(tr('داخل کادر Ctrl+V بزنید.','Press Ctrl+V in the text field.'));}
    };
    d.ops.preview=()=>{
      ({items,skipped}=reviewLinks(key==='pattern'?batchRange(d):d.val('raw'),{html:grab,baseURL:d.val('base'),format:d.val('format')}));
      unselected.clear();loginOrigin='';
      if(key==='pattern'&&d.checked('batchAuth')){
        loginOrigin=new URL(items[0].url).origin;
        if(!loginOrigin.startsWith('https://')||items.some(x=>new URL(x.url).origin!==loginOrigin))
          throw Error(tr('ورود فقط برای یک مبدأ ثابت HTTPS امکان‌پذیر است.','Authorization requires one fixed HTTPS origin.'));
        if(!d.val('batchLogin')||d.val('batchLogin').includes(':')||!d.inp('batchPassword').value)
          throw Error(tr('نام کاربری و رمز معتبر وارد کنید.','Enter a valid login and password.'));
      }
      toReview(true);render();d.focus('all');
    };
    const remember=e=>{if(e.checked)unselected.delete(+e.dataset.row);else unselected.add(+e.dataset.row);};
    d.inp('all').onchange=()=>{for(const e of d.all('.fd-review-list input')){e.checked=d.checked('all');remember(e);}count();};
    d.$('.fd-review-list').onchange=e=>{remember(e.target);count();};
    d.inp('hideHtml').onchange=d.inp('hideImages').onchange=render;
    d.inp('destination').onchange=()=>{d.$('[data-one-folder]').hidden=d.val('destination')!=='folder';};
    d.ops.back=()=>{toReview(false);d.focus(key==='pattern'?'pattern':'raw');};
    d.ops.ok=async()=>{
      const existing=new Set(jobs().map(j=>j.url)),failed=[],config=settings();
      const selection=[...d.all('.fd-review-list input:checked')].map(x=>items[+x.dataset.row]);
      let total=0,duplicates=0;const ids=[];
      const target=d.val('queue'),group=d.val('destination'),skip=d.checked('skip');
      const mask=d.val('nameMask')||'*',priority=d.ensure('priority',-1,1);
      if(!mask.includes('*')){d.focus('nameMask');throw Error(tr('جای نام فایل ستاره (*) بگذارید.','Include * where the file name should go.'));}
      const destination=group==='folder'?d.val('sharedFolder'):'';
      if(group==='folder'&&!destination)throw Error(tr('پوشهٔ مشترک را انتخاب کنید.','Choose the shared destination folder.'));
      const prepared=selection.map(item=>{
        const category=['auto','folder'].includes(group)?item.category:group;
        const name=validName(mask.replaceAll('*',()=>item.name));
        const description=item.description||(d.checked('linkText')?item.linkText:'');
        const request={url:item.url,name,description,category,priority,queue:target,start:false,downloadDir:destination||config.categoryDirs?.[category]||config.downloadDir||undefined};
        if(loginOrigin){
          if(new URL(item.url).origin!==loginOrigin)throw Error(tr('مبدأ آدرس تغییر کرده است.','Source origin has changed.'));
          request.username=d.val('batchLogin');request.password=d.inp('batchPassword').value;
        }
        return {item,request};
      });
      const disabled=[...d.all('button,input,select,textarea')].filter(x=>!x.disabled);disabled.forEach(x=>x.disabled=true);
      try{
        for(const {item,request} of prepared){
          if(skip&&existing.has(item.url)){duplicates++;continue;}
          try{
            const job=await invoke('add_job',{request});if(job?.id)ids.push(job.id);
            total++;d.msg('status',tr('افزوده شد: '+total,'Added: '+total));
          }catch{failed.push(item);}
        }
        await refresh();
        if(grab&&ids.length)await action('saveGrabberProject',{name:d.val('project')||tr('پروژهٔ جدید','New project'),ids});
        if(failed.length){items=failed;unselected.clear();render();throw Error(tr('این موارد اضافه نشدند. پس از بررسی دوباره تلاش کنید.','These items were not added. Check the list and retry.'));}
        d.end({total,duplicates});notify(tr(total+' مورد به صف اضافه شد. '+(duplicates?duplicates+' تکراری نادیده گرفته شد.':''),total+' added to queue.'+(duplicates?' '+duplicates+' duplicate(s) skipped.':'')));
      }finally{for(const {request} of prepared){delete request.username;delete request.password;}disabled.forEach(x=>x.disabled=false);}
    };
    if(key==='pattern')d.focus('pattern');else d.focus('raw');
    return d.result;
  }
  handlers.batch=data=>multiple('batch',data);handlers.import=data=>multiple('import',data);handlers.grabber=data=>multiple('grabber',data);
  handlers.export=({format='text',jobs:selected}={})=>{
    const all=jobs(),sel=selected?.length?selected:all.filter(j=>state().selectedIds?.includes(j.id));
    const d=dialog('export',tr('خروجی فهرست دانلود','Export downloads'),'file_download',
      select('format',tr('فرمت خروجی','Format'),[['text',tr('فهرست متنی آدرس‌ها','Text URL list')],['json','FluxDesk JSON']],format)+
      select('scope',tr('موارد خروجی','Include'),[['all',tr('همهٔ دانلودها','All downloads')],['selected',tr('فایل‌های انتخاب‌شده','Selected files')],['queue',tr('یک صف','One queue')]],sel.length?'selected':'all')+
      select('queue',tr('نام صف','Queue'),queues(),state().activeQueue||'main')+
      hint(tr('خروجی، آدرس کامل و پارامترهای لینک را دارد. پیش از اشتراک‌گذاری، لینک‌های خصوصی را بررسی کنید.','Exports include complete URLs and query parameters. Check for private links before sharing.'),'lock'),cancel()+ok(tr('ذخیرهٔ فهرست','Save list'),'download'));
    d.inp('scope').onchange=()=>d.inp('queue').closest('label').hidden=d.val('scope')!=='queue';d.inp('scope').onchange();
    d.ops.ok=async()=>{
      const rows=d.val('scope')==='all'?all:d.val('scope')==='queue'?all.filter(j=>j.queue===d.val('queue')):sel;
      if(!rows.length)throw Error(tr('فایلی برای خروجی وجود ندارد.','There are no matching files to export.'));
      const json=d.val('format')==='json';
      const text=json?JSON.stringify({version:1,downloads:rows.map(({name,url,category,description})=>({name,url,category,description}))},null,2):rows.map(x=>x.url).join('\r\n')+'\r\n';
      const a=document.createElement('a'),blob=new Blob([text],{type:json?'application/json':'text/plain;charset=utf-8'}),url=URL.createObjectURL(blob);
      a.href=url;a.download='FluxDesk-'+localDate()+(json?'.json':'.txt');d.el.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);d.end(true);
    };
    return d.result;
  };
  handlers.find=({query=''}={})=>{
    const d=dialog('find',tr('جست‌وجوی فایل','Find a file'),'search',
      field('query',tr('نام فایل یا بخشی از آن','File name or part of it'),query,'dir="auto" autofocus')+
      field('description',tr('توضیحات یا بخشی از آن','Description or part of it'),'','dir="auto"')+
      row(check('case',tr('حساس به بزرگی حروف','Match case')),check('exact',tr('تطابق کامل','Match whole field'))),cancel()+ok(tr('جست‌وجو','Find'),'search'));
    d.ops.ok=async()=>{
      const n=d.val('query'),desc=d.val('description');
      if(!n&&!desc)throw Error(tr('نام یا توضیحات را وارد کنید.','Enter a name or description.'));
      const match=(value,q)=>{
        if(!q)return true;let a=String(value||''),z=q;if(!d.checked('case')){a=a.toLowerCase();z=z.toLowerCase();}
        return d.checked('exact')?a===z:a.includes(z);
      };
      const results=jobs().filter(x=>match(x.name,n)&&match(x.description,desc));
      if(!results.length)throw Error(tr('فایلی پیدا نشد.','No matching files.'));
      d.end(true);await action('search',{query:n||desc,ids:results.map(x=>x.id)});
    };return d.result;
  };

  const helpText=()=>({
    tutorials:[tr('شروع دانلود','Start a download'),tr('از «آدرس» یک لینک مستقیم HTTP یا HTTPS وارد کنید. دسته و پوشه را بررسی کنید، سپس دانلود را شروع کنید یا آن را در صف قرار دهید.','Use Add URL to enter a direct HTTP or HTTPS link. Check its category and destination, then start the download or place it in a queue.')],
    settings:[tr('تنظیمات','Settings'),tr('در «ذخیره در»، پوشهٔ عمومی یا پوشه‌ای برای یک نوع فایل تعیین کنید. در «اتصال»، تعداد دانلودها، اتصال‌های هر فایل، سقف مشترک سرعت و تلاش‌های مجدد را تغییر دهید.','Save to controls default and per-category folders. Connection sets simultaneous downloads, connections per file, aggregate speed and retries.')],
    integrity:[tr('اعتبارسنجی و لینک‌های جایگزین','Integrity and mirrors'),tr('هنگام افزودن آدرس، بخش اولویت و اعتبارسنجی را باز کنید. کد SHA-256 را از ناشر معتبر فایل بگیرید؛ همهٔ لینک‌های جایگزین باید دقیقاً همین فایل را تحویل دهند. برای دیدن کد محاسبه‌شده، صفحهٔ خصوصیات فایل را باز کنید.','In Download file info, expand Priority, speed and integrity. Get an expected SHA-256 digest from a trusted publisher. All mirrors must supply exactly that file. View the calculated digest under Properties.')],
    schedule:[tr('زمان‌بندی','Scheduler'),tr('یک صف بسازید، زمان محلی شروع و روزها را انتخاب کنید و «اعمال» را بزنید. در زبانهٔ فایل‌ها، اولویت را با دکمه‌های بالا و پایین تنظیم کنید. برنامه باید باز بماند.','Create a queue, choose local times and days, then apply. Reorder downloads in Files in queue. The app must remain open.')],
    grabber:[tr('جمع‌آوری لینک‌ها','Link grabber'),tr('متن یا فایل HTML محلی را وارد کنید. برای لینک‌های نسبی نشانی پایهٔ صفحه را بدهید. فقط فایل‌های انتخابی به صف اضافه می‌شوند.','Paste text or choose a local HTML file. Supply a base URL for relative links. Review the list to choose which files to queue.')],
    home:[tr('دربارهٔ پروژه','Project information'),tr('FluxDesk برنامه‌ای مستقل است. برای استفاده از آن نیازی به ورود یا فعال‌سازی محصول دیگری نیست.','FluxDesk is an independent app. It does not require an account or another product’s license.')],
    support:[tr('عیب‌یابی','Troubleshooting'),tr('اگر دانلود شروع نشد، نشانی مستقیم فایل، اتصال و پوشهٔ مقصد را بررسی کنید. جزئیات خطا در «خصوصیات» دیده می‌شود. پشتیبانی از ادامه به سرور مبدأ بستگی دارد.','If a download fails, check the direct URL, network and destination folder. See Properties for errors. Resume support depends on the source server.')],
    updates:[tr('نسخه و به‌روزرسانی','Version and updates'),tr('بررسی خودکار به‌روزرسانی فعال نیست. نسخهٔ برنامه: 0.3.2.','This build does not check automatically for updates. App version: 0.3.2.')],
    tray:[tr('پس‌زمینه','Background work'),settings().nativeTray?
      tr('بستن پنجرهٔ اصلی، یا کوچک کردن آن، بسته به سیستم‌عامل، دانلودها را متوقف نمی‌کند. برای پایان کار، «خروج» را از منوی برنامه یا سینی سیستم بزنید.','With a tray host present, closing the main window keeps downloads running; on Linux it minimizes the window. Use Exit in the app or tray menu to quit.'):
      tr('آیکون سینی سیستم در این نشست فعال نیست. برای ادامهٔ دانلودها پنجرهٔ اصلی را باز نگه دارید.','The system tray icon is not active in this session. Keep the main window open for downloads to continue.')],
    toolbar:[tr('نوار ابزار','Toolbar'),tr('تغییر اندازه و نمایش برچسب‌ها را در منوی نمایش پیدا می‌کنید. برای عملیات گروهی، چند ردیف را با Ctrl یا Shift انتخاب کنید.','Use View to adjust toolbar sizing and labels. Select multiple rows with Ctrl or Shift for group actions.')],
    drop:[tr('کشیدن و رها کردن','Drag and drop'),tr('یک آدرس مستقیم را روی پنجره رها کنید. برای چند آدرس از «دانلود گروهی» یا ورودی متنی استفاده کنید.','Drop a direct web link on the window. Use batch mode or text import for lists of links.')],
    keys:[tr('کلیدهای میانبر','Keyboard shortcuts'),tr('Ctrl+F برای جست‌وجو، F3 برای مورد بعدی، Ctrl+M برای تغییر مسیر و نام و Esc برای بستن پنجره یا منو است.','Ctrl+F searches, F3 advances, Ctrl+M changes the destination or name, and Esc closes a dialog or menu.')],
  });
  handlers.help=({topic='tutorials'}={})=>{
    const data=helpText(),active=Object.hasOwn(data,topic)?topic:'tutorials';
    const d=dialog('help',tr('راهنمای FluxDesk','FluxDesk help'),'help',
      '<div class="fd-help-list">'+Object.entries(data).map(([k,[title,txt]])=>'<details class="fd-extra" '+(k===active?'open':'')+'><summary>'+esc(title)+'</summary><p>'+esc(txt)+'</p></details>').join('')+'</div>',close());
    return d.result;
  };
  handlers.tips=()=>{
    const tips=Object.entries(helpText()).filter(([k])=>['tutorials','schedule','keys','drop','grabber','toolbar','settings'].includes(k)).map(x=>x[1]);
    let idx=0;
    const d=dialog('tips',tr('نکتهٔ روز','Tip of the day'),'lightbulb',
      '<div class="fd-tip" aria-live="polite"><span class="fd-small" data-out="number" dir="ltr"></span><h3 data-out="heading"></h3><p data-out="tip"></p></div>'+
      check('startTips',tr('هنگام شروع این نکته‌ها را نشان بده','Show tips on startup'),!!settings().startTips),
      b('next',tr('نکتهٔ بعدی','Next tip'),'tonal','arrow_forward')+ok(tr('بستن','Close')));
    const show=()=>{d.msg('heading',tips[idx][0]);d.msg('tip',tips[idx][1]);d.msg('number',(idx+1)+' / '+tips.length);};show();
    d.ops.next=()=>{idx=(idx+1)%tips.length;show();};d.ops.ok=async()=>{await savePrefs({startTips:d.checked('startTips')});d.end(true);};return d.result;
  };
  handlers.registration=()=>notice(tr('مجوز و ثبت نام','License and registration'),
    '<div class="fd-product"><img src="assets/flux.svg" alt=""><h3>FluxDesk</h3></div>'+
    hint(tr('برای اجرای این برنامه نیازی به نام، ایمیل یا شمارهٔ سریال نیست. این یک پروژهٔ مستقل است و کلیدهای محصولات دیگر را نمی‌پذیرد.','No name, email or serial key is needed to run FluxDesk. This independent project does not accept license keys for other products.'),'key'),'key','registration');
  handlers.about=()=>{
    const d=dialog('about',tr('دربارهٔ برنامه','About'),'info',
      '<div class="fd-product"><img src="assets/flux.svg" alt=""><h3>FluxDesk</h3><small dir="ltr">0.3.2</small></div>'+
      section(tr('مدیریت دانلود برای ویندوز','Download manager for Windows'),tr('برنامه‌ای مستقل با پوستهٔ فارسی و انگلیسی. این نسخه، محصول رسمی یا افزونهٔ IDM نیست.','An independent Persian and English desktop app. This is not an official IDM product or extension.'))+
      infoRows([['platform',tr('هسته','Engine'),'Rust · Tauri 2','ltr'],['type',tr('قلم','Typography'),'Vazirmatn · Google Sans Flex','ltr'],['icons',tr('نمادها','Icons'),'Material Symbols Rounded','ltr']])+
      (state().demo?hint(tr('پیش‌نمایش مرورگر است؛ دانلود فایل در نسخهٔ دسکتاپ انجام می‌شود.','Browser preview. File transfers require the desktop build.')):''),
      b('licenses',tr('مجوز قلم‌ها','Font licenses'),'outlined')+close());
    d.ops.licenses=()=>notice(tr('مجوزها','Licenses'),section('Vazirmatn & Google Sans Flex','SIL Open Font License 1.1')+section('Material Symbols Rounded','Apache License 2.0')+hint(tr('متن کامل مجوزها در پوشهٔ فونت‌های پروژه موجود است.','Full license texts are included with the project assets.')));
    return d.result;
  };
  handlers.share=()=>{
    const d=dialog('share',tr('معرفی به دوستان','Tell a friend'),'share',
      area('shareText',tr('متن پیشنهادی','Message'),tr('FluxDesk یک دانلود منیجر برای ویندوز و لینوکس با رابط فارسی، صف‌بندی و کنترل سرعت است.','FluxDesk is a Windows and Linux download manager with queue scheduling, speed controls and Persian and English interfaces.'),'rows="4" dir="auto"')+
      hint(tr('متن را کپی کنید. هیچ پیامی خودکار ارسال نمی‌شود.','Copy the message to share it yourself. Nothing is sent automatically.')),
      cancel()+ok(tr('کپی متن','Copy text'),'content_copy'));
    d.ops.ok=async()=>{try{await navigator.clipboard.writeText(d.val('shareText'));d.end(true);notify(tr('متن کپی شد.','Copied.'));}catch{d.focus('shareText');d.inp('shareText').select();throw Error(tr('متن انتخاب شد؛ Ctrl+C بزنید.','Press Ctrl+C to copy the selected message.'));}};return d.result;
  };
  window.FluxDialogs=Object.freeze({
    init(api){bridge=api;},open,
    isOpen(name,id){return stack.some(d=>(!name||d.name===name)&&(id==null||d.jobId===id));},
    closeAll(){stack.slice().reverse().forEach(d=>d.end());}
  });
})();
