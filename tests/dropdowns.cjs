'use strict';
// Real Chromium input + geometry under the production CSP. The compact case
// exercises the actual task-window CSS, not a Windows or WebView2 emulator.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const ui = path.resolve(__dirname, '../ui');
const csp = require('../src-tauri/tauri.conf.json').app.security.csp;
const base = 'http://127.0.0.1:45782';
const mime = {'.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.css':'text/css',
  '.js':'text/javascript','.json':'application/json','.woff2':'font/woff2','.png':'image/png'};
const rounds = Number(process.env.FLUX_DROPDOWN_ROUNDS || 1);
const workers = Number(process.env.FLUX_DROPDOWN_WORKERS || 1);
const proof = process.env.FLUXDESK_SCREENSHOTS;
const tick = p => p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
async function suite(browser, n) {
  const errors = [], scale=[1,1.25,1.5,2][(n-1)%4];
  const context = await browser.newContext({viewport:{width:850,height:560},deviceScaleFactor:scale,
    hasTouch:true,reducedMotion:'reduce',acceptDownloads:false});
  try {
    const p = await context.newPage(), keys = p.keyboard;
    p.setDefaultTimeout(20000);
    p.on('pageerror', e => errors.push(String(e)));
    p.on('console', m => {if (m.type()==='error') errors.push(m.text());});
    await p.route('**/*', async route => {
      try {
        const url = new URL(route.request().url());
        assert.equal(url.origin,base);
        const file = path.resolve(ui, '.'+(url.pathname==='/'?'/index.html':url.pathname));
        assert(file.startsWith(ui + path.sep));
        await route.fulfill({headers:{'Content-Security-Policy':csp},contentType:mime[path.extname(file)],
          body:await fs.readFile(file)});
      } catch(e) {errors.push(String(e));await route.abort();}
    });
    await p.goto(base + '/?demo=1');
    await p.waitForFunction(()=>window.FluxDesk&&window.FluxDialogs&&document.querySelector('.tool[data-action=settings]'));
    await p.evaluate(()=>document.fonts.ready);
    const pop = p.locator('.fd-picker[role=listbox]');
    const category = p.locator('select[name=category]'), queue = p.locator('select[name=queue]');
    const shot = async name => {
      if (!proof || n!==1) return;
      await fs.mkdir(proof,{recursive:true});
      await p.screenshot({path:path.join(proof,name+'.png'),animations:'disabled'});
    };
    let checks=0;
    const inspect = async (field, side) => {
      const m = await field.evaluate(el => {
        const list = el.closest('dialog').querySelector(':scope > .fd-picker[role=listbox]');
        if (!list) throw Error('Picker not mounted for ' + (el.name||el.className));
        const box = elem => {
          const {left,top,right,bottom,width,height} = elem.getBoundingClientRect();
          return {left,top,right,bottom,width,height};
        };
        const d = box(el.closest('dialog')), r = box(el), b = box(list), owner = box(el.parentElement);
        const active = list.querySelector('.is-active'), a = box(active);
        const rows = Array.from(list.querySelectorAll('[role=option]'));
        return {
          d,r,b,owner,side:list.dataset.side, viewport:[innerWidth,innerHeight],
          gap:list.dataset.side==='above'?r.top-b.bottom:b.top-r.bottom,
          n:rows.length,shown:Array.from(el.options).filter(x=>!x.hidden).length,
          visible:a.bottom>b.top && a.top<b.bottom,active:active.dataset.index,
          horizontalOverflow:Math.max(...[list,...rows,...list.querySelectorAll('bdi')].map(el=>el.scrollWidth-el.clientWidth)),
          scrolling:list.scrollHeight>list.clientHeight, localY:list.scrollTop,
          native:CSS.supports('selector(select:open)') && el.matches(':open'),
          accessible:document.activeElement===el && el.getAttribute('aria-expanded')==='true' &&
            el.getAttribute('aria-controls')===list.id && el.getAttribute('aria-activedescendant')===active.id &&
            !!list.getAttribute('aria-label') && list.dir===getComputedStyle(el).direction
        };
      });
      const {b,d,r,owner,viewport:[w,h]}=m, msg=JSON.stringify(m);
      assert(!m.native && m.accessible && m.visible && m.n===m.shown && m.n>0,msg);
      assert(b.width>0 && b.height>0 && Math.abs(b.width-r.width)<1 && Math.abs(b.left-r.left)<1,msg);
      assert(b.top>=Math.max(0,d.top)+7 && b.bottom<=Math.min(h,d.bottom)-7,msg);
      assert(b.left>=Math.max(0,d.left)+7 && b.right<=Math.min(w,d.right)-7,msg);
      assert(r.left>=owner.left-1 && r.right<=owner.right+1 && m.horizontalOverflow<=1,msg);
      assert(Math.abs(m.gap-4)<1,msg);
      if (side) assert.equal(m.side,side,msg);
      checks++;
      return m;
    };
    const closed = async field => {
      assert.equal(await pop.count(),0);
      assert.equal(await field.getAttribute('aria-controls'),null);
      assert.equal(await field.getAttribute('aria-activedescendant'),null);
    };
    const scroll = async (field,block) => {
      await field.evaluate((el,block)=>el.scrollIntoView({block,behavior:'instant'}),block);
      await tick(p);
    };
    const closeAll = async () => p.evaluate(()=>{FluxDialogs.closeAll();delete document.documentElement.dataset.window;});

    for (const lang of ['fa','en']) {
      await p.setViewportSize({width:850,height:560});
      if (lang==='en') {
        await p.locator('.window-actions [data-action=language]').click();
        await p.locator('.window-actions [data-action=theme]').click();
        await p.locator('html[lang=en][data-theme=light]').waitFor();
      }
      await p.evaluate(()=>void FluxDialogs.open('confirm',{request:{url:'https://example.org/test.zip',name:'test.zip'}}));
      await p.locator('dialog[open][lang='+lang+']').waitFor();
      const initial = await category.inputValue();
      await category.evaluate(el=>{
        el.dataset.events='';
        for(const type of ['input','change']) el.addEventListener(type,()=>el.dataset.events+=type+';');
      });
      await category.click();
      await inspect(category,'below');
      assert.equal(await p.getByRole('combobox',{expanded:true}).count(),1);
      assert.equal(await category.getByRole('option').count(),0,'duplicate native options when open');
      assert.equal(await pop.getByRole('option').count(),await category.locator('option').count());
      await shot('dropdown-'+lang);
      await keys.press('End');
      await keys.press('Escape');
      await closed(category);
      assert.equal(await category.inputValue(),initial);
      assert.equal(await category.getByRole('option').count(),await category.locator('option').count());
      assert.equal(await category.getAttribute('data-events'),'');
      await category.tap();
      await inspect(category);
      await pop.locator('[role=option]').nth(1).click();
      await closed(category);
      assert.notEqual(await category.inputValue(),initial);
      assert.equal(await category.getAttribute('data-events'),'input;change;');
      await keys.press('Alt+ArrowDown');
      await keys.press('Home');
      await keys.press('Enter');
      assert.equal(await category.inputValue(),initial);
      assert.equal(await category.getAttribute('data-events'),'input;change;input;change;');

      // Stress ordinary controls with a long unbroken queue and omitted options.
      await queue.evaluate(el=>{
        el.replaceChildren(new Option('A','0'),new Option('B','1'),new Option('C','2'));
        el.options[1].disabled=true;
        el.options[2].hidden=true;
        for(let i=3;i<60;i++) el.add(new Option('Item '+i,String(i)));
        el.add(new Option('Xscape · '+('A'.repeat(180))+' دسته‌بندی خیلی طولانی','last'));
      });
      await queue.focus();
      await keys.press('Space');
      const start = await inspect(queue);
      assert(start.scrolling);
      await keys.press('ArrowDown');
      assert.equal((await inspect(queue)).active,'3','disabled and hidden must be skipped');
      await keys.press('PageDown');
      assert(Number((await inspect(queue)).active)>3);
      await keys.press('x');
      const long=await inspect(queue);
      assert(long.localY>0 && long.active==='60');
      await keys.press('Tab');
      await closed(queue);
      assert.equal(await queue.inputValue(),'last');
      assert(await queue.evaluate(el=>document.activeElement!==el));
      await queue.click();
      await inspect(queue);
      await category.click();
      await inspect(category);
      await p.locator('[name=filename]').click();
      await closed(category);

      // Exercise the same form at the task-window minimum, while open and after resize.
      await p.evaluate(()=>{
        document.documentElement.dataset.window='task';
        document.querySelector('dialog.fd-confirm').dataset.taskRoot='true';
      });
      await p.setViewportSize({width:430,height:280});
      await scroll(queue,'end');
      await queue.click();
      await inspect(queue,'above');
      await keys.press('Home');
      await inspect(queue,'above');
      await shot('dropdown-compact-'+lang);
      await scroll(queue,'start');
      await inspect(queue,'below');
      await p.setViewportSize({width:488,height:332});
      await tick(p);
      await inspect(queue);
      await queue.evaluate(el=>el.closest('.fd-body').scrollTop=1e6);
      await tick(p);
      await closed(queue);
      await p.setViewportSize({width:531,height:320});
      await scroll(category,'center');
      await category.click();
      await inspect(category);
      await category.evaluate(el=>{el.disabled=true;});
      await closed(category);
      await closeAll();

      // Verify real change handler and click-outside behavior on another dialog.
      await p.setViewportSize({width:1280,height:720});
      await p.evaluate(()=>void FluxDialogs.open('export'));
      const scope=p.locator('[name=scope]');
      await scope.click();
      await inspect(scope);
      await keys.press('End');
      await keys.press('Enter');
      assert.equal(await scope.inputValue(),'queue');
      assert(await queue.isVisible());
      await queue.click();
      await inspect(queue);
      await closeAll();
      assert.equal(await pop.count(),0);

      await p.evaluate(()=>void FluxDialogs.open('settings'));
      for (const [tab,name] of [['general','theme'],['types','typeGroup'],['downloads','duplicatePolicy'],['connection','ruleList']]) {
        await p.locator('[data-tab='+tab+']').click();
        const target=p.locator('select[name='+name+']');
        if (name==='ruleList') await target.evaluate(el=>{
          el.disabled=false;
          el.replaceChildren(new Option('mixed.example.org – 8'),new Option('نور.example.org – 3'));
        });
        await scroll(target,'center');
        await target.click();
        await inspect(target);
        await keys.press('Escape');
        await closed(target);
      }
      await closeAll();

      // Lazy-loaded Atlas has a select outside the ordinary .fd-form layout.
      await p.locator('[data-menu=help]').click();
      await p.locator('#menu-layer [data-action=atlas]').click();
      const atlas = p.locator('select.at-filter');
      await atlas.click();
      await inspect(atlas);
      await keys.press('Escape');
      await closed(atlas);
      await keys.press('Escape');
      await p.locator('dialog.fd-atlas').waitFor({state:'detached'});

      // Both queue buttons and context submenus use an independent menu system.
      await p.setViewportSize({width:850,height:560});
      await p.evaluate(async()=>{
        if (!FluxDesk.getState().demo) throw Error('Requires browser preview');
        const queues=FluxDesk.getState().queues.slice(0,1);
        queues.push({id:'long',name:'Xscape.'+'M'.repeat(76)});
        await FluxDesk.invoke('save_queues',{queues});
        await FluxDesk.refresh();
      });
      const boundedMenu = async () => {
        const metrics = await p.locator('.popup-menu').evaluateAll(menus=>menus.map(menu=>{
          const {left,right,top,bottom}=menu.getBoundingClientRect();
          const labels = [...menu.querySelectorAll('.menu-label')];
          return {left,top,right,bottom,overflow:Math.max(...[menu,...labels].map(el=>el.scrollWidth-el.clientWidth))};
        }));
        assert(metrics.length>0);
        for (const m of metrics) {
          assert(m.left>=7 && m.right<=843 && m.top>=7 && m.bottom<=553 && m.overflow<=1, JSON.stringify(m));
          checks++;
        }
      };
      for (const kind of ['startQueue','stopQueue']) {
        await p.locator('.tool-arrow[data-queue-menu='+kind+']').click();
        assert.equal(await p.locator('.popup-menu .menu-label').filter({hasText:'Xscape.'}).count(),1);
        await boundedMenu();
        await keys.press('Escape');
      }
      const row = await p.locator('tr.job-row').last().boundingBox();
      await p.mouse.click(Math.min(row.x+row.width-10,824),Math.min(row.y+row.height/2,500),{button:'right'});
      await p.locator('.popup-menu [data-submenu=addQueue]').click();
      await p.locator('.popup-menu.submenu').waitFor();
      await boundedMenu();
      await p.locator('.popup-menu:not(.submenu)').evaluate(menu=>{
        menu.scrollTop = Math.max(0,menu.querySelector('[aria-expanded=true]').offsetTop-36);
      });
      await tick(p);
      const detached = await p.evaluate(()=>{
        const child = document.querySelector('.popup-menu.submenu');
        const owner = document.querySelector('.popup-menu [aria-expanded=true]').getBoundingClientRect();
        const expectedY = Math.max(8,Math.min(owner.top-5,innerHeight-child.offsetHeight-8));
        return Math.abs(child.getBoundingClientRect().top-expectedY);
      });
      assert(detached<=1,'submenu detached while scrolling: '+detached+'px');
      await keys.press('Escape');
      await keys.press('Escape');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS dropdown '+n+'/'+rounds+' scale='+scale+' '+checks+' measured placements; FA/EN, normal + compact, resizing, scrolling, wrapping, keyboard, pointer, tap, settings, Atlas, queue menus and context submenus.');
  } finally {await context.close();}
}
(async()=>{
  assert(Number.isSafeInteger(rounds)&&rounds>0);
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
  try {
    assert(Number.isSafeInteger(workers)&&workers>0&&workers<=4);
    for (let i=1;i<=rounds;i+=workers)
      await Promise.all(Array.from({length:Math.min(workers,rounds-i+1)},(_,j)=>suite(browser,i+j)));
    console.log('Dropdown suite '+rounds+'/'+rounds+'; Chromium '+browser.version());
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
