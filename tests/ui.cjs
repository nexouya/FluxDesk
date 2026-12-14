'use strict';
// Renderer regression test. Nothing is uploaded. No Tauri bridge is mocked in this suite.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const csp = require('../src-tauri/tauri.conf.json').app.security.csp;
const root = path.resolve(__dirname, '../ui');
const mimes = { '.html':'text/html; charset=utf-8', '.svg':'image/svg+xml', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2', '.woff':'font/woff', '.png':'image/png' };
const server = http.createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url,'http://localhost/').pathname);
    const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!file.startsWith(root + path.sep)) throw new Error('Outside UI');
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Security-Policy':csp,'Content-Type':mimes[path.extname(file)]||'application/octet-stream', 'Cache-Control':'no-cache' });
    res.end(data);
  } catch {res.writeHead(404); res.end();}
});
const proof = process.env.FLUXDESK_SCREENSHOTS;
const errors = [];
const checks=[];
function pass(message){checks.push(message);console.log('PASS',message);}
async function capture(page,name){
  if (!proof) return;
  await fs.mkdir(proof,{recursive:true});
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:path.join(proof,name+'.png'), animations:'disabled'});
}
async function waitForDesktop(page) {
  await page.waitForFunction(()=>window.FluxDesk && document.querySelectorAll('.menu-trigger').length===6 && document.querySelectorAll('.tool').length >= 11);
  await page.evaluate(()=>document.fonts.ready);
}
async function checkFrame(page,kind) {
  const g=await page.evaluate(()=>{
    const aside=document.querySelector('#sidebar').getBoundingClientRect(), body=document.querySelector('.downloads').getBoundingClientRect();
    return {left:aside.left,right:aside.right,table:body.left,tableWidth:body.width,docWidth:document.documentElement.scrollWidth,windowWidth:innerWidth,docHeight:document.documentElement.scrollHeight,windowHeight:innerHeight,tools:document.querySelectorAll('.tool').length};
  });
  assert(g.right <= g.table+1 && g.left>=-1 && g.tableWidth>390,kind+' category geometry: '+JSON.stringify(g));
  assert(g.docWidth <=g.windowWidth+1 && g.docHeight<=g.windowHeight+1,kind+' overflow: '+JSON.stringify(g));
}
async function exerciseTabs(page,name,keys) {
  const prefix = 'dialog[open][data-dialog="'+name+'"] ';
  await page.locator(prefix+'[role=tab]').first().waitFor();
  for(const key of keys) {
    const tab=page.locator(prefix+'[data-tab="'+key+'"]');
    await tab.click();
    assert.equal(await tab.getAttribute('aria-selected'),'true');
    assert(await page.locator(prefix+'[data-pane="'+key+'"]').isVisible(),name+': '+key);
  }
}
async function closeDialog(page) {
  const dialogs=page.locator('dialog[open]');
  for(let i=0;i<5&&await dialogs.count();i++){
    const d=dialogs.last();
    await d.locator('[data-fd=cancel]').first().click();
    await d.waitFor({state:'hidden'});
  }
  assert.equal(await dialogs.count(),0);
}
async function run() {
  await new Promise((resolve,reject)=>server.on('error',reject).listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark',reducedMotion:'reduce'});
    page.setDefaultTimeout(8000);
    page.on('console',m=>{if(m.type()==='error' && /content security policy/i.test(m.text())) errors.push(m.text());});
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url());});
    await page.route('**/*',route=>{
      if (new URL(route.request().url()).origin===base) return route.continue();
      errors.push('Unexpected network: '+route.request().url());return route.abort();
    });
    try {
      await page.goto(base+'/');
      await waitForDesktop(page);
      assert.equal(await page.locator('html').getAttribute('lang'),'fa');
      assert.equal(await page.locator('.job-row').count(),0);
      assert(await page.locator('#empty-state').isVisible());
      assert(await page.locator('#preview-badge').isVisible());
      await checkFrame(page,'empty'); await capture(page,'01-empty');
      pass('No invented jobs on first launch; Persian and preview indicator');
      await page.goto(base+'/?demo=1');
      await waitForDesktop(page);
      await page.locator('.job-row').first().waitFor();
      const rows=page.locator('.job-row[data-id]');
      const total=await rows.count();
      assert(total>=3);
      assert.equal(await page.locator('thead th').count(),8);
      await checkFrame(page,'demo');await capture(page,'02-fa');
      pass('Demo data, eight columns, left tree, desktop layout');
      for(const name of ['tasks','file','downloads','view','help','registration']){
        await page.locator('.menu-trigger[data-menu="'+name+'"]').click();
        await page.locator('#menu-layer .menu-item:visible').first().waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#menu-layer .menu-item:visible').first().waitFor({state:'hidden'});
      }
      pass('Six main menus open and dismiss');
      const first=rows.first();
      await first.click({button:'right'});
      await page.locator('#menu-layer .menu-item[data-action]:visible').first().waitFor();
      await capture(page,'03-context');
      await page.keyboard.press('Escape');
      await first.click();
      await rows.nth(1).click({modifiers:['Control']});
      assert.equal(await page.evaluate(()=>window.FluxDesk.getState().selectedIds.length),2);
      await page.keyboard.press('Control+f');
      assert(await page.locator('#search').evaluate(x=>document.activeElement===x));
      await page.fill('#search','never-matches-this-string-53644');
      await rows.first().waitFor({state:'hidden'});
      await page.fill('#search','');
      await rows.first().waitFor();
      assert.equal(await rows.count(), total);
      pass('Context menu, multi-selection and keyboard search');
      await page.locator('.tree-item[data-filter=completed]').first().click();
      const complete=await page.evaluate(()=>window.FluxDesk.getState().jobs.filter(j=>j.status==='completed').length);
      assert.equal(await rows.count(),complete);
      await page.locator('.tree-item[data-filter=all]').first().click();
      await page.locator('thead [data-column=name]').first().click();
      const beforeSort=await rows.evaluateAll(rr=>rr.map(r=>r.dataset.id));
      await page.locator('thead [data-column=name]').first().click();
      assert.notDeepEqual(beforeSort,await rows.evaluateAll(rr=>rr.map(r=>r.dataset.id)));
      pass('Filter and reverse sorting');
      await page.locator('.tool[data-action=add]').first().click();
      const add=page.locator('dialog[open][data-dialog=add]');
      await add.waitFor();
      assert(await add.locator('[name=login]').isDisabled());
      await add.locator('[name=auth]').check();
      assert(await add.locator('[name=login]').isEnabled());
      await add.locator('[name=auth]').uncheck();
      await add.locator('[name=url]').fill('invalid');
      await add.locator('[data-fd=ok]').click();
      await add.locator('.fd-alert:visible').waitFor();
      await add.locator('[name=url]').fill('https://example.org/qa-record-617.zip');
      await capture(page,'04-add');
      await add.locator('[data-fd=ok]').click();
      const confirm=page.locator('dialog[open][data-dialog=confirm]');
      await confirm.waitFor();
      assert.equal(await confirm.locator('[name=filename]').inputValue(),'qa-record-617.zip');
      await capture(page,'05-confirm');
      await confirm.locator('[data-fd=later]').click();
      await confirm.waitFor({state:'hidden'});
      await page.waitForFunction(()=>window.FluxDesk.getState().jobs.some(j=>j.name==='qa-record-617.zip'));
      assert.equal(await rows.count(),total+1);
      pass('Auth toggle, invalid URL, confirmation and queue for later');
      await page.locator('.tool[data-action=settings]').first().click();
      await page.locator('dialog[data-dialog=settings][open]').waitFor();
      await capture(page,'06-general');
      await exerciseTabs(page,'settings',['general','types','save','downloads','connection','proxy','sites','dial','sounds']);
      await closeDialog(page);
      pass('Nine settings pages switch, render and close');
      await page.locator('.tool[data-action=scheduler]').first().click();
      await page.locator('dialog[data-dialog=scheduler][open]').waitFor();
      await capture(page,'07-scheduler');
      await closeDialog(page);
      pass('Scheduler');
      await page.evaluate(()=>{const j=window.FluxDesk.getState().jobs.find(x=>x.status==='downloading')||window.FluxDesk.getState().jobs[0];void window.FluxDialogs.open('progress',{job:j});});
      await exerciseTabs(page,'progress',['status','limit','after','status']);
      await page.locator('dialog[data-dialog=progress] [data-fd=details]').click();
      await capture(page,'08-progress');
      await closeDialog(page);
      pass('Progress, limiter, completion options and connection details');
      await page.evaluate(()=>{void window.FluxDesk.action('atlas');});
      const atlas=page.locator('dialog[open].fd-atlas');
      await atlas.waitFor();
      await atlas.locator('[data-template]').first().waitFor();
      await capture(page,'08b-window-atlas');
      const summary=await atlas.evaluate(a=>{
        let n=0;const ids=new Set();
        for(const b of a.querySelectorAll('[data-template]')){
          b.click();ids.add(b.dataset.template);
          const parts=a.querySelectorAll('button[data-role]');
          if(parts.length!==a.querySelectorAll('[data-kind]').length)throw Error('Diagram mismatch '+b.dataset.template);
          for(const item of parts){item.click();if(item.getAttribute('aria-pressed')!=='true')throw Error('Inspector selection failed');}
          n+=parts.length;
        }
        return [ids.size,n];
      });
      assert.deepEqual(summary,[106,1061]);
      await atlas.locator('[data-section=menus]').click();
      assert.equal(await atlas.locator('[data-at-menu]').count(),2);
      for(const menu of ['129','256']){
        await atlas.locator('[data-at-menu="'+menu+'"]').click();
        assert(await atlas.locator('.at-command').count()>0);
      }
      await atlas.locator('[data-section=assets]').click();
      assert.equal(await atlas.locator('.at-metric').count(),4);
      await closeDialog(page);
      pass('Reference atlas: 106 structural templates, 1,061 static controls, two menu resources');
      for (const action of ['batch','import','export','grabber','properties','move','category','limiter','help','tips','about','share','registration','find']) {
        await page.evaluate(key=>{
          const job=window.FluxDesk.getState().jobs.find(j=>j.name==='qa-record-617.zip');
          void window.FluxDesk.action(key,{job,jobs:[job]});
        },action);
        const dialog=page.locator('dialog[open]').last();
        await dialog.waitFor();
        assert((await dialog.innerText()).trim().length>10,action+' empty');
        const box=await dialog.boundingBox();
        assert(box.x>=-1&&box.y>=-1&&box.x+box.width<=1441&&box.y+box.height<=901,action+' geometry');
        assert(await dialog.evaluate(d=>d.open && d.matches(':modal')),action+' native modal');
        if(action==='limiter')assert(await dialog.evaluate(d=>d.contains(document.activeElement)&&!document.activeElement.disabled),'limiter autofocus');
        await page.keyboard.press('Escape');
        await dialog.waitFor({state:'hidden'});
      }
      pass('Fourteen additional desktop commands open and dismiss');
      const qaRow=page.locator('.job-row').filter({hasText:'qa-record-617.zip'});
      await qaRow.click();
      await page.keyboard.press('Delete');
      await page.locator('dialog[open][data-dialog=delete]').waitFor();
      await closeDialog(page);
      assert.equal(await rows.count(),total+1);
      await qaRow.click();
      await page.locator('.tool[data-action=delete]').click();
      await page.locator('dialog[open][data-dialog=delete] [data-fd=ok]').click();
      await qaRow.waitFor({state:'hidden'});
      assert.equal(await rows.count(),total);
      pass('Cancellation preserves data; explicit removal deletes only the selected demo row');
      await page.locator('.window-actions [data-action=language]').click();
      await page.waitForFunction(()=>document.documentElement.lang==='en');
      await page.locator('.window-actions [data-action=theme]').click();
      await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
      await checkFrame(page,'English light');await capture(page,'09-en-light');
      pass('English and light theme');
      for (const [width,height] of [[850,560],[1024,650],[1920,1080]]) {
        await page.setViewportSize({width,height});
        await checkFrame(page,width+'x'+height);
        await page.locator('.tool[data-action=settings]').first().click();
        await page.locator('dialog[open][data-dialog=settings]').waitFor();
        const b=await page.locator('dialog[open][data-dialog=settings]').boundingBox();
        assert(b.x>=-1 && b.y>=-1 && b.x+b.width<=width+1 && b.y+b.height<=height+1,'settings dialog clipped '+JSON.stringify(b));
        await closeDialog(page);
        await capture(page,'10-width-'+width);
      }
      pass('Minimum, small and full HD viewport checks');
      assert.deepEqual(errors,[]);
      pass('No JS page errors, missing resources or outside requests');
      console.log('Renderer smoke passed,',checks.length,'checks. Browser:',browser.version());
    } catch(error) {
      await capture(page,'failure');
      console.error('Console/resource failures:',errors.slice(-15));
      throw error;
    }
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
