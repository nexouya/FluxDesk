'use strict';
// Offline browser verification. No downloaded binary or external site is opened.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const csp = require('../src-tauri/tauri.conf.json').app.security.csp;
const ui = path.resolve(__dirname, '../ui');
const base = 'http://127.0.0.1:45781';
const rounds = Number(process.env.FLUX_ATLAS_ROUNDS || 1);
const workers = Number(process.env.FLUX_ATLAS_WORKERS || 1);
const sizes = [[850,560],[1160,690],[1380,865],[1920,1080],[1024,660]];
const expected = {
  100:'about', 102:'main', 103:'progress:status', 105:'tips', 130:'add',
  135:'properties', 139:'settings:general', 140:'settings:proxy', 141:'settings:connection',
  143:'settings:save', 145:'settings:sites', 148:'add', 185:'settings:dial', 187:'help:drop',
  191:'export',195:'settings:sounds',204:'category',208:'settings:general',209:'columns',
  226:'settings:connection',228:'grabber',231:'settings:general',239:'grabber',240:'grabber',
  241:'grabber',257:'grabber',259:'grabber',279:'add',280:'batch',286:'complete',
  291:'settings:downloads',294:'settings:types',298:'settings:downloads',306:'scheduler:schedule',
  307:'scheduler:files',308:'scheduler:schedule',309:'scheduler:limits',310:'queue',332:'help:schedule',
  337:'limiter',345:'settings:downloads',363:'progress:status',364:'progress:after',365:'progress:limit',
  367:'settings:downloads',487:'find',505:'find',506:'find',507:'settings:downloads'
};
async function suite(browser, run) {
  const [width,height]=sizes[(run-1)%sizes.length], lang=run%2?'fa':'en';
  const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',acceptDownloads:false});
  try {
    const page=await context.newPage(), errors=[];
    page.setDefaultTimeout(20000);
    page.on('pageerror',err=>errors.push(String(err)));
    page.on('console',m=>{if (m.type()==='error')errors.push(m.text());});
    page.on('download',()=>errors.push('Unexpected download'));
    await page.route('**/*',async r=>{
      try {
        const u=new URL(r.request().url());
        assert.equal(u.origin,base);
        const f=path.resolve(ui,'.'+(u.pathname==='/'?'/index.html':u.pathname));
        assert.ok(f.startsWith(ui+path.sep));
        const bytes=await fs.readFile(f);
        const mime={'.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.css':'text/css','.js':'text/javascript','.json':'application/json','.woff2':'font/woff2','.png':'image/png'};
        await r.fulfill({status:200,headers:{'Content-Security-Policy':csp},contentType:mime[path.extname(f)]||'application/octet-stream',body:bytes});
      } catch(e) {
        errors.push(String(e));
        await r.abort();
      }
    });
    await page.goto(base+'/?demo=1');
    await page.locator('tr.job-row[data-status=completed]').first().waitFor();
    if(lang==='en'){
      await page.locator('.window-actions [data-action=language]').click();
      await page.locator('.window-actions [data-action=theme]').click();
      await page.locator('html[lang=en][data-theme=light]').waitFor();
    }
    await page.locator('[data-menu=help]').click();
    await page.locator('#menu-layer [data-action=atlas]').click();
    const query=page.locator('.fd-atlas .at-find');
    await query.waitFor();
    await page.evaluate(()=>document.fonts.ready);
    const snapshot=async()=>page.evaluate(()=> {
      const {jobs,settings,queues}=window.FluxDesk.getState();
      return {jobs,settings,queues};
    });
    const before=await snapshot();
    const result=await page.evaluate(expected=>{
      const need=(v,m)=>{if(!v)throw Error(m);};
      const all=s=>Array.from(document.querySelectorAll(s));
      const selected=document.querySelector('.at-row[aria-pressed=true]');
      need(selected.dataset.template==='102','Default diagram');
      let count=0,parts=0,unavailable=0;
      for(const b of all('.at-index [data-template]')){
        const id=b.dataset.template;
        b.click();count++;
        const controls=all('.at-part'),shapes=all('.at-shape');
        need(controls.length===shapes.length,'Missing geometry '+id);
        controls.forEach((c,i)=>{
          c.click();parts++;
          need(c.getAttribute('aria-pressed')==='true'&&shapes[i].classList.contains('at-selected'),'Incorrect control '+id+' #'+i);
        });
        const link=document.querySelector('.at-jump');
        if (['103','135','286','363','364','365'].includes(id)) {
          need(!link,'Job route without selection: '+id);unavailable++;
        }else need(link?.dataset.route===expected[id],'Wrong route '+id);
        for(const el of all('.fd-atlas,.at-doc,.at-board,.at-path,.at-head,.at-side,.at-summary,.at-filterbar,.at-selection,.at-footer')) {
          need(el.scrollWidth<=el.clientWidth+2 && el.scrollHeight<=el.clientHeight+2,
            'Overflow '+id+' '+el.className+' '+[el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight]);
        }
      }
      return {count,parts,unavailable};
    },expected);
    assert.deepEqual(result,{count:106,parts:1061,unavailable:6});
    await query.fill('@۱۰۰۷');
    assert.equal(await page.locator('.at-index [data-template="148"]').count(),1);
    await page.locator('.at-index [data-template="148"]').click();
    assert.equal(await page.locator('.at-control-id').textContent(),'#1007');
    await query.fill('#۱۴۸');
    assert.equal(await page.locator('.at-index [data-template]').count(),1);
    if (lang==='en')assert.equal(await page.locator('.at-matches').textContent(),'1 window');
    if(process.env.FLUXDESK_SCREENSHOTS && run<=10){
      const output=path.resolve(process.env.FLUXDESK_SCREENSHOTS);
      await fs.mkdir(output,{recursive:true});
      await page.screenshot({path:path.join(output,'atlas-'+lang+'-'+width+'.png'),animations:'disabled'});
    }
    await query.fill('@Transfer connections');
    assert.equal(await page.locator('.at-control-id').textContent(),'#1177');
    await query.fill('');
    await page.locator('.at-linked').click();
    assert.equal(await page.locator('[data-template]').count(),Object.keys(expected).length);
    await query.fill('#138');
    assert.equal(await page.locator('.at-empty').count(),1);
    await page.locator('.at-empty button').click();
    await page.locator('[data-section=menus]').click();
    const total=await page.evaluate(()=>{
      let count=0;
      for(const b of document.querySelectorAll('[data-at-menu]')) {
        b.click();count+=document.querySelectorAll('.at-command').length;
      }
      return count;
    });
    assert.equal(total,75);
    await page.locator('[data-at-menu="129"]').click();
    await page.locator('button.at-command[data-related-diagram="148"]').first().click();
    assert.equal(await page.locator('.at-row[aria-pressed=true]').getAttribute('data-template'),'148');
    await page.locator('[data-section=assets]').click();
    assert.equal(await page.locator('.at-strip').count(),3);
    assert.equal(await page.locator('.at-metric').count(),4);
    await page.locator('.at-strip button[data-related-diagram="339"]').first().click();
    assert.equal(await page.locator('.at-row[aria-pressed=true]').getAttribute('data-template'),'339');
    assert.equal(await page.locator('.at-jump').count(),0);
    await page.locator('[data-section=menus]').click();
    await page.keyboard.press('Control+f');
    assert.ok(await query.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');
    await page.locator('.fd-atlas').waitFor({state:'detached'});
    await page.locator('tr.job-row[data-status=completed]').first().click();
    const tested=await page.evaluate(async expected=>{
      const wait=(reason,cb)=>new Promise((resolve,reject)=>{
        const until=performance.now()+10000;
        function frame(){
          const val=cb();
          if(val)resolve(val);
          else if(performance.now()>=until)reject(Error('Timed out: '+reason));
          else requestAnimationFrame(frame);
        }
        frame();
      });
      let visits=0;
      for(const [id,value] of Object.entries(expected)){
        await window.FluxDesk.action('atlas');
        const atlas=await wait('Open '+id,()=>document.querySelector('.fd-atlas[open]'));
        atlas.querySelector('[data-template="'+id+'"]').click();
        const jump=atlas.querySelector('.at-jump');
        if(jump?.dataset.route!==value) throw Error('Unexpected route '+id+' → '+jump?.dataset.route);
        jump.click();
        await wait('Close source '+id,()=>!atlas.isConnected);
        if(value==='main') {
          if(document.activeElement.id!=='downloads-table')throw Error('Main focus');
        }else{
          const [name,tab]=value.split(':');
          const destination=await wait('Open destination '+id+' → '+name,()=>document.querySelector('dialog[open]'));
          if (name==='columns' ? destination.id!=='shell-config' : destination.dataset.dialog!==name)
            throw Error('Wrong dialog for '+id+': '+destination.dataset.dialog);
          if (name==='help'&&!destination.querySelector('details[open]'))throw Error('No help details');
          if(tab&&name!=='help'&&!destination.querySelector('[data-tab="'+tab+'"][aria-selected=true]'))
            throw Error('Wrong tab for '+id+': '+tab);
          if(name==='columns')destination.close();
          else destination.querySelector('[data-fd=cancel]').click();
          await wait('Dismiss destination '+id,()=>!document.querySelector('dialog[open]'));
        }
        visits++;
      }
      return visits;
    },expected);
    assert.equal(tested,Object.keys(expected).length);
    assert.deepEqual(await snapshot(),before,'Inspection changed a transfer or preference');
    assert.deepEqual(errors,[]);
    console.log('PASS atlas run '+run+'/'+rounds+': '+[lang,width,height].join(' ')+' 106 templates, 1061 controls, 75 menu entries, '+tested+' live route visits. No data changes.');
  } finally {await context.close();}
}
(async()=>{
  assert(Number.isSafeInteger(rounds)&&rounds>0);
  assert(Number.isSafeInteger(workers)&&workers>0&&workers<=4);
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try {
    for(let i=1;i<=rounds;i+=workers){
      await Promise.all(Array.from({length:Math.min(workers,rounds-i+1)},(_,j)=>suite(browser,i+j)));
    }
    console.log('Atlas link suite '+rounds+'/'+rounds+'; Chromium '+browser.version());
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
