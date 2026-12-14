/* FluxDesk • local structural index. A diagram never triggers a transfer.
   Only explicit, allowlisted links can open another dialog in FluxDesk.
   Dialog units are scaled as a schematic, not a screenshot. */
import { routes, diagramByCommand } from './atlas-links.js';
const url = name => new URL(name, import.meta.url).href;
let cache;
function loadAtlas() {
  const old = document.getElementById('fd-atlas-style');
  const style = old ? Promise.resolve() : new Promise((ok, fail) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.id = 'fd-atlas-style'; link.href = url('atlas.css');
    link.onload = ok; link.onerror = () => { link.remove(); fail(new Error('Atlas stylesheet')); };
    document.head.append(link);
  });
  return Promise.all([style, fetch(url('atlas-data.json')).then(r => {
    if (!r.ok) throw new Error('Atlas catalog');
    return r.json();
  })]).then(([,data]) => data);
}
const node = (tag, cls, str) => {
  const item = document.createElement(tag);
  if (cls) item.className = 'at-' + cls;
  if (str !== undefined) item.textContent = str;
  return item;
};
function sym(name) {
  const i = node('span', '', name); i.className = 'mi'; i.dir = 'ltr';
  i.setAttribute('aria-hidden','true'); return i;
}
function num(str, cls='num') {
  const n = node('bdi', cls, str); n.dir='ltr'; return n;
}
const make = (tag, cls, ...children) => {
  const el = node(tag,cls); el.append(...children); return el;
};
function btn(cls, text, callback, icon) {
  const el = node('button', cls); el.type = 'button';
  if (icon) el.append(sym(icon));
  if (text) el.append(node('span','btn-caption',text));
  el.addEventListener('click', callback); return el;
}
function iconBtn(icon, label, callback) {
  const b=btn('icon', '', callback, icon); b.setAttribute('aria-label',label); b.title=label;
  return b;
}
function shapeLanguage(s) {
  return String(s).toLowerCase().replace(/[يى]/g,'ی').replace(/ك/g,'ک')
    .replace(/[۰-۹]/g,d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g,d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\s\u200c]+/g,' ').trim();
}
function pressed(el, yes) { el.setAttribute('aria-pressed',String(yes)); }
function moveFocus(group,event,rtl=false) {
  if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
  const items=[...group.querySelectorAll('button:not(:disabled)')];
  const i=items.indexOf(event.target);
  if (i===-1 || !items.length) return;
  event.preventDefault();
  const inc=event.key==='ArrowUp'||event.key===(rtl?'ArrowRight':'ArrowLeft') ? -1:1;
  const pos=event.key==='Home'?0:event.key==='End'?items.length-1:(i+inc+items.length)%items.length;
  const b=items[pos];
  b.focus({preventScroll:true}); b.click();
  (group.querySelector('button[aria-pressed=true]')||b).scrollIntoView({block:'nearest'});
}

/** Open from Help; accepts an optional numeric resource ID for direct review. */
export async function openAtlas(initial = 102) {
  if (document.querySelector('dialog.fd-atlas[open]')) return;
  const english = document.documentElement.lang.startsWith('en');
  const lang = Number(english);
  const t = (fa,en) => english?en:fa;
  const fmt = n => Number(n).toLocaleString(english?'en-US':'fa-IR');
  const dialog=node('dialog'); dialog.className='fd-atlas'; dialog.dataset.dialog='atlas';
  dialog.dir=english?'ltr':'rtl'; dialog.setAttribute('aria-labelledby','at-title');
  const heading=node('h2','title',t('اطلس پنجره‌ها','Window atlas')); heading.id='at-title';
  const sub=node('p','sub',t('نقشهٔ کنترل‌ها و مسیر پنجره‌ها','Control maps and app shortcuts'));
  const tabs=node('div','tabs');
  const close=iconBtn('close',t('بستن','Close'),()=>dialog.close());
  close.dataset.fd='cancel';
  const body=node('div','body');
  const head=make('div','head',make('div','brand',make('div','logo',sym('layers')),make('div','titles',heading,sub)),tabs,close);
  dialog.append(head,body);
  let observer;
  let focusReturn=document.activeElement;
  dialog.addEventListener('close',()=>{
    observer?.disconnect();
    dialog.remove();
    if (focusReturn?.isConnected && focusReturn!==document.body) focusReturn.focus({preventScroll:true});
    focusReturn=null;
  },{once:true});
  dialog.addEventListener('click',ev=>{
    if(ev.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)dialog.close();
  });
  document.body.append(dialog);
  let data;
  try { data=await (cache ||= loadAtlas()); }
  catch {
    cache=undefined;
    body.append(node('p','notice',t('فهرست محلی باز نشد. بستهٔ برنامه را بررسی کنید.','Local catalog not found. Check the application files.')));
    if(dialog.isConnected)dialog.showModal();
    return;
  }
  if(!dialog.isConnected)return;
  if(document.querySelector('dialog.fd-atlas[open]')) { dialog.remove();return; }
  const rows = data.groups.flatMap((g,group)=>g[2].map(id=>({id,group,...data.dialogs[id]})));
  let active=rows.find(row=>row.id===Number(initial))||rows[0];
  let query='',category=-1,mode='templates',menuKey='129',linkedOnly=false;
  const tRole=c => data.roles[c[1]][lang+1];
  const titleOf=c => c[2]<0 ? tRole(c) : data.labels[c[2]][lang];
  const headingOf=id => data.commands[id]?.[lang] || '#' + id;
  const controlKey=c=>shapeLanguage((c[2] < 0 ? '' : data.labels[c[2]].join(' '))+' '+data.roles[c[1]].join(' '));
  const byControl = (c, term) => /^\d+$/.test(term) ? c[0]!==0 && String(c[0])===term : controlKey(c).includes(term);
  const counts = {templates:rows.length,menus:Object.keys(data.menus).length,assets:data.assets.resources};
  const nav=[
    ['templates','view_quilt',t('پنجره‌ها','Windows')],
    ['menus','account_tree',t('منوها','Menus')],
    ['assets','widgets',t('منابع','Resources')]
  ];
  for (const [key,icon,label] of nav) {
    const b=btn('tab',label,()=>{mode=key;render();},icon);b.dataset.section=key;
    b.append(node('span','count',fmt(counts[key])));tabs.append(b);
  }
  tabs.addEventListener('keydown',e=>moveFocus(tabs,e,!english));
  dialog.addEventListener('keydown',e=>{
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.code==='KeyF') {
      e.preventDefault();
      if (mode!=='templates') {mode='templates';render();}
      const input=body.querySelector('.at-find');input?.focus();input?.select();
    }
  });
  const footer = node('p','footer');
  footer.append(sym('info'),node('span','foot-note',t(
    'نقشه‌ها فقط خواندنی‌اند. ابعاد برحسب واحد محاورهٔ ویندوز (DLU) هستند.',
    'Diagrams are read-only. Sizes use Windows dialog units (DLU).')),
    num('IDM  '+data.version,'version'));
  dialog.append(footer);
  function render(){
    observer?.disconnect();
    for(const b of tabs.children) pressed(b,b.dataset.section===mode);
    body.className='at-body at-'+mode;body.replaceChildren();
    body.scrollTop=0;
    if (mode==='templates') showTemplates();
    else if (mode==='menus') showMenus();
    else showAssets();
  }
  function showTemplates(){
    const sidebar=node('div','side');
    const find=node('input','find');find.type='search';find.autocomplete='off';find.spellcheck=false;
    find.placeholder=t('نام، کد یا ‎@کنترل','Name, ID or @control');
    find.setAttribute('aria-label',t('نام یا کد پنجره؛ برای کنترل از @ استفاده کنید.','Window name or ID. Prefix a control with @.'));
    find.setAttribute('aria-keyshortcuts','Control+F');
    find.title=t('نمونه: ‎#۱۴۸ یا ‎@۱۰۰۷','Examples: #148 or @1007');
    find.value=query;find.dir='auto';
    const group=node('select','filter');group.setAttribute('aria-label',t('گروه پنجره','Window group'));
    group.add(new Option(t('همهٔ گروه‌ها','All groups'),'-1'));
    data.groups.forEach((g,i)=>group.add(new Option(g[lang]+' · '+fmt(g[2].length),i)));
    group.value=String(category);
    const list=node('div','index');
    list.setAttribute('aria-label',t('پنجره‌های مرجع','Reference windows'));
    list.setAttribute('role','group');
    const listCounter=node('div','matches');
    const filter=btn('linked',t('دارای میان‌بر','Linked only'),()=>{
      linkedOnly=!linkedOnly;pressed(filter,linkedOnly);updateList();
    },'link');
    pressed(filter,linkedOnly);
    const doc=node('div','doc');
    sidebar.append(make('label','search',sym('search'),find),group,make('div','filterbar',listCounter,filter),list);
    body.append(sidebar,doc);
    function updateList(scroll=false){
      const term=shapeLanguage(query);
      const controlTerm=term.startsWith('@')?term.slice(1).trim():'';
      const visible=rows.filter(r=> (category===-1||r.group===category) &&
        (!linkedOnly || routes[r.id]?.target) &&
        (!term || (controlTerm ? r.c.some(c=>byControl(c,controlTerm)) :
          term.startsWith('#') ? String(r.id)===term.slice(1).trim() :
          shapeLanguage(r.t.join(' ')+' '+r.id).includes(term))));
      list.replaceChildren();
      listCounter.textContent=fmt(visible.length)+t(' پنجره',visible.length===1?' window':' windows');
      if(!visible.length) {
        doc.replaceChildren(make('div','empty',sym('search'),node('h3','',t('موردی پیدا نشد','No matching windows')),
          btn('plain',t('پاک کردن فیلترها','Reset filters'),()=>{
            category=-1;group.value='-1';query='';find.value='';linkedOnly=false;
            pressed(filter,false);updateList();find.focus();
          })));
        return;
      }
      if(!visible.includes(active)) active=visible[0];
      const mark=()=>{
        [...list.querySelectorAll('button')].forEach(b=>{
          const yes=b.dataset.template===String(active.id);
          pressed(b,yes);b.tabIndex=yes?0:-1;
        });
      };
      let section;
      visible.forEach(row=>{
        if (row.group!==section) {
          section=row.group;
          list.append(node('h4','group-title',data.groups[section][lang]));
        }
        const b=btn('row',row.t[lang],()=>{active=row;mark();showDiagram(doc,row,controlTerm);});
        b.dataset.template=String(row.id); b.title=row.t[lang];
        b.append(num(row.id));list.append(b);
      });
      mark();showDiagram(doc,active,controlTerm);
      if (scroll) list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
      else list.scrollTop=0;
    }
    list.addEventListener('keydown',e=>moveFocus(list,e,!english));
    group.addEventListener('change',()=>{category=Number(group.value);updateList();});
    find.addEventListener('input',()=>{query=find.value;updateList();});
    find.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown' || e.key==='Enter'){
        e.preventDefault();list.querySelector('button[aria-pressed=true]')?.focus();
      }
    });
    updateList(true);
  }
  function routePanel(row){
    const app=window.FluxDesk;
    const route=routes[row.id];
    let {kind,target}=route;
    let note=route.note[lang];
    let [action,tab]=(target||'').split(':');
    const requiredJob=['progress','complete','properties'].includes(action);
    let job;
    if(requiredJob && app) {
      const state=app.getState();
      if(state.selectedIds.length===1)job=state.jobs.find(j=>j.id===state.selectedIds[0]);
      if(action==='progress' && ((tab==='after' && state.settings.showAfterTab===false) ||
        (tab==='limit' && state.settings.showLimitTab===false))) {
        action='settings';tab='downloads';kind='related';
        note=t('این زبانه پنهان شده؛ از تنظیمات دانلودها دوباره فعالش کنید.','Tab hidden. Re-enable it in Download preferences.');
      } else if(!job || (action==='complete' && job.status!=='completed')) {
        note=action==='complete'?t('ابتدا یک دانلود تکمیل‌شده را در فهرست انتخاب کنید.','Select one completed download in the list first.') :
          t('ابتدا یک دانلود را در فهرست انتخاب کنید.','Select one download in the list first.');
        target=null;kind='conditional';
      }
    }
    const status={
      direct:t('در برنامه','In app'),related:t('بخش مرتبط','Related'),
      conditional:t('وابسته به وضعیت','Contextual'),reference:t('فقط نقشه','Reference only'),internal:t('داخلی','Internal')
    };
    const panel=make('div','path',node('span','kind',status[kind]),node('span','explanation',note));
    panel.dataset.coverage=kind;
    if(target && app) {
      const label=action==='main' ? t('بازگشت','Return') : t('باز کردن','Open');
      const jump=btn('jump',label,()=>{
        if (!dialog.open) return;
        dialog.addEventListener('close',()=>{
          if (action==='main') {document.getElementById('downloads-table')?.focus();return;}
          if (action==='complete'||action==='progress'||action==='properties') {
            const state=app.getState();
            const selected=state.jobs.find(j=>j.id===job.id);
            if(!selected || (action==='complete' && selected.status!=='completed')) {
              app.toast(t('این دانلود دیگر در دسترس نیست.','That download is no longer available.'));return;
            }
            void app.open(action,{job:selected,tab});return;
          }
          if(action==='help') {void app.action('help',{topic:tab});return;}
          void app.action(action,tab?{tab}:{});
        },{once:true});
        dialog.close();
      },action==='main'?'view_list':'open_in_new');
      jump.dataset.route=action+(tab?':'+tab:'');
      jump.setAttribute('aria-label',label+' · '+note);
      panel.append(jump);
    }
    return panel;
  }
  function showDiagram(doc,row,controlTerm=''){
    observer?.disconnect();
    const [width,height]=row.size;
    const summary=make('div','summary',make('div','titles',
      node('p','breadcrumb',data.groups[row.group][lang]),
      node('h3','window-title',row.t[lang])),
      num('#'+row.id,'id'),num(width+' × '+height+' DLU','measure'));
    const map=node('div','map'); map.dir='ltr';
    map.setAttribute('aria-hidden','true');
    const stage=make('div','stage',map);
    const controls=node('div','controls');
    controls.setAttribute('role','group');
    controls.setAttribute('aria-label',t('کنترل‌های این پنجره','Window controls'));
    controls.addEventListener('keydown',e=>moveFocus(controls,e,!english));
    const info=node('div','selection');info.setAttribute('aria-live','polite');
    const count=node('h4','control-count',t('اجزای پنجره','Controls'));
    count.append(node('span','count',fmt(row.c.length)));
    const inspector=make('div','inspector',count,controls);
    const board=make('div','board',stage,inspector);
    doc.replaceChildren(summary,routePanel(row),board,info);
    const allShapes=[];
    const allButtons=[];
    const choose=(k,scroll=false)=>{
      const c=row.c[k];
      allShapes.forEach((item,i)=>item.classList.toggle('at-selected',i===k));
      allButtons.forEach((b,i)=>{pressed(b,i===k);b.tabIndex=i===k?0:-1;});
      if(scroll)allButtons[k].scrollIntoView({block:'nearest'});
      const [id,kind,name,x,y,w,h,state]=c;
      const caption=titleOf(c),type=tRole(c);
      const text=caption===type?caption:caption+' · '+type;
      const description=node('strong','selected-label',text);description.title=text;
      info.replaceChildren(description);
      if(state&2)info.append(node('span','state',t('در ابتدا پنهان','Initially hidden')));
      if(state&1)info.append(node('span','state',t('غیرفعال','Disabled')));
      if(id) info.append(num('#'+id,'control-id'));
      info.append(num('X '+x+'   Y '+y+'    /    '+w+' × '+h+' DLU','coords'));
    };
    if (!row.c.length) {
      const msg=t('این قالبِ داخلی کنترل ثابتی ندارد.','This internal template has no static controls.');
      map.append(node('span','no-controls',msg));
      info.append(node('span','',msg));
    }
    row.c.forEach((c,i)=>{
      const [id,kind,name,x,y,w,h,state]=c;
      const cls=data.roles[kind][0],type=tRole(c), caption=titleOf(c);
      const title=caption+(caption===type?'':' · '+type)+(id?' · '+id:'');
      const shape=node('div','shape'); shape.dataset.kind=cls; shape.title=title;
      const maxH=cls==='combo'?Math.min(14,h):h;
      const dims=[100*x/width,100*y/height,100*w/width,100*maxH/height];
      Object.assign(shape.style,{left:dims[0]+'%',top:dims[1]+'%',width:dims[2]+'%',height:dims[3]+'%'});
      if(state&2)shape.classList.add('at-hollow');
      shape.addEventListener('click',()=>choose(i,true));
      if (w>=28 && h>=7 && cls!=='group' && cls!=='divider') {
        const label=node('span','diagram-label',caption);
        label.dir='auto';shape.append(label);
      }
      map.append(shape);allShapes.push(shape);
      const b=btn('part','',()=>choose(i));
      b.title=title;b.dataset.role=cls;
      b.append(num(String(i+1).padStart(2,'0'),'order'),node('span','caption',caption));
      if(id)b.append(num(id)); controls.append(b);allButtons.push(b);
    });
    if(row.c.length) {
      const hit=controlTerm ? row.c.findIndex(c=>byControl(c,controlTerm)) : -1;
      choose(hit>=0 ? hit : Math.max(0,row.c.findIndex(c=>!(c[7]&2))),hit>=0);
    }
    const resize=()=>{
      const l=stage.clientWidth-34,v=stage.clientHeight-34;
      if(l<=1||v<=1)return;
      const ratio=width/(Math.max(1,height)*1.09);
      const mWidth=Math.min(l,v*ratio),mHeight=mWidth/ratio;
      map.style.width=mWidth+'px';map.style.height=mHeight+'px';
      map.style.setProperty('--dlu-font',Math.max(9,Math.min(14,mHeight/height*6.2))+'px');
      map.classList.toggle('at-mini',mHeight/height<1.2);
    };
    observer=new ResizeObserver(resize);observer.observe(stage);requestAnimationFrame(resize);
  }
  function referenceLink(command,cls){
    const id=diagramByCommand[command];
    const entry=make(id?'button':'div',cls,node('span','',headingOf(command)),num(command));
    if(id) {
      entry.type='button';entry.dataset.relatedDiagram=String(id);
      const hint=t('مشاهدهٔ نقشهٔ مرتبط','Show related diagram')+' · '+data.dialogs[id].t[lang]+' #'+id;
      entry.title=hint;entry.setAttribute('aria-label',headingOf(command)+' · '+hint);
      if(cls==='command')entry.append(sym('view_quilt'));
      entry.addEventListener('click',()=>{
        active=rows.find(r=>r.id===id);query='';category=-1;linkedOnly=false;mode='templates';
        render();body.querySelector('.at-row[aria-pressed=true]')?.focus({preventScroll:true});
      });
    }
    return entry;
  }
  function showMenus(){
    const entries = [['129',t('پنجرهٔ اصلی','Main window')],['256',t('گردآورنده','Link collector')]];
    const side=node('div','side'),tree=node('div','tree');
    const target=make('div','menulist',tree);
    body.append(side,target);
    side.append(node('h4','group-title',t('منابع منو','Menu resources')));
    function selectMenu(key) {
      menuKey=key;
      for(const b of side.querySelectorAll('button')) pressed(b,b.dataset.atMenu===key);
      tree.replaceChildren();target.scrollTop=0;
      const list=(items,depth)=>{
        const outline=node('div','outline');
        for(const i of items){
          if(i===0){outline.append(node('hr','separator'));continue;}
          if(typeof i==='number'){
            outline.append(referenceLink(i,'command'));continue;
          }
          const det=node('details','branch');det.open=depth===0;
          det.append(make('summary','branch-head',sym('chevron_right'),node('span','',i.t[lang]),node('span','count',fmt(i.items.filter(Boolean).length))),list(i.items,depth+1));
          outline.append(det);
        }
        return outline;
      };
      tree.append(list(data.menus[key],0));
    }
    for(const [key,title] of entries) {
      const b=btn('row',title,()=>selectMenu(key),'account_tree');b.append(num(key));b.dataset.atMenu=key;side.append(b);
    }
    side.append(node('p','hint',t('فرمان‌های نشان‌دار فقط نقشهٔ مرتبط را باز می‌کنند. هیچ فرمانی اجرا نمی‌شود.','Marked entries open a related diagram. They never run a command.')));
    selectMenu(menuKey);
  }
  function showAssets(){
    const a=data.assets;
    const stats=node('div','stats');
    const card=(icon, label, value)=>make('div','metric',sym(icon),node('strong','metric-number',fmt(value)),node('span','',label));
    stats.append(card('layers',t('منبع در فایل','Resource records'),a.resources),card('view_quilt',t('قالب پنجره','Dialog templates'),rows.length),card('widgets',t('کنترل ثابت','Static controls'),a.controls),card('language',t('متن غیرخالی','Nonempty strings'),a.strings));
    const bars=node('div','section');
    bars.append(node('h3','section-title',t('چیدمان نوار ابزار','Toolbar sequences')));
    Object.entries(data.bars).forEach(([id,b])=>{
      const strip=node('div','strip');strip.dir='ltr';
      b.commands.forEach(i=>{
        if (!i){strip.append(node('span','bar-gap'));return;}
        const x=referenceLink(i,'bar-item');x.dir=dialog.dir;strip.append(x);
      });
      bars.append(make('div','bar-title',node('strong','',id==='166'?t('پنجرهٔ اصلی','Main window'):t('گردآورنده','Link collector')),num('#'+id+'   ·   '+b.iconSize.join(' × ')+' px','measure')),strip);
    });
    const table=node('div','section');
    table.append(node('h3','section-title',t('فهرست منابع','Resource inventory')));
    const compact=make('div','compact');
    const add=(name,total,parent=compact)=>parent.append(make('div','fact',node('span','',name),num(total)));
    const names={1:['نماگر','Cursors'],2:['تصویر پیکسلی','Bitmaps'],3:['نماد','Icon images'],4:['منو','Menus'],5:['قالب پنجره','Dialog templates'],6:['بلوک متن','String blocks'],12:['گروه نماگر','Cursor groups'],14:['گروه نماد','Icon groups'],16:['نسخه','Version'],23:['سند HTML','HTML'],24:['مانیفست','Manifest'],240:['دادهٔ راه‌اندازی','DLGINIT'],241:['نوار ابزار','Toolbars'],IMAGE:['عکس','IMAGE'],PNG:['تصویر PNG','PNG']};
    for(const [type,total] of Object.entries(a.counts)) add(names[type]?.[lang]||type,fmt(total));
    table.append(compact);
    const languages=node('div','section');languages.append(node('h3','section-title',t('زبان و راهنما','Languages and tips')));
    const detail=node('div','compact');
    for(const f of a.files)add(f.name,fmt(f.keys)+t(' کلید',' keys'),detail);
    add('tips.txt',fmt(a.tips[0])+t(' سطر',' lines'),detail);
    add('tips_fa.txt',fmt(a.tips[1])+t(' سطر',' lines'),detail);
    languages.append(detail,node('p','hint',t('این آمار از منابع نسخهٔ رسمی به دست آمده است. متن‌ها و تصویرهای اصلی در این برنامه نیستند.','Counts describe the official build. Its source copy and artwork are not included.')));
    const extras=node('div','section');
    extras.append(node('h3','section-title',t('قالب‌های جانبی، جدا از پنجره‌های اصلی','Companion templates outside the main window index')));
    const breakdown=node('div','compact');
    for(const [name,total] of [['IDMGrHlp.exe',4],['IEMonitor.exe',3],['Uninstall.exe',12]]) {
      add(name,fmt(total)+t(' قالب',' templates'),breakdown);
    }
    extras.append(breakdown,node('p','hint',t(
      'این شمارش مربوط به سه فایل جداست و شامل قالب‌های تکراری هم می‌شود. پنجره‌های حذف نصب، بخشی از صفحه‌های دانلود نیستند.',
      'These three files include reused framework templates. Uninstaller dialogs are not download windows.')));
    body.append(stats,bars,make('div','duo',table,languages),extras);
  }
  dialog.showModal();render();
  dialog.querySelector('.at-find')?.focus({preventScroll:true});
}
