'use strict';
// Browser contract test only. Each native host is represented by a separate
// Playwright page using the production local DOM/CSS/JS and a controlled IPC
// fixture. This does NOT exercise HWNDs, WebView2 or the Windows notification area.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const {chromium} = require('playwright');
const csp = require('../src-tauri/tauri.conf.json').app.security.csp;
const root = path.resolve(__dirname, '../ui');
const appUrl = 'http://tauri.localhost/index.html';
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const sizes = {add:[710,366],confirm:[710,720],progress:[774,760],complete:[670,442]};
const mime={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.woff':'font/woff','.woff2':'font/woff2','.svg':'image/svg+xml'};
async function eventually(read, detail) {
  for (let i=0; i<240; i++) {const result = await read();if (result) return result;await delay(40);}
  throw Error('Timed out: '+detail);
}
async function scenario(browser, lang, omitFlag) {
  const context=await browser.newContext({reducedMotion:'reduce'});
  context.setDefaultTimeout(8000);
  const pages=new Map(), events=[], errors=[], jobs=[], requests=[];
  const settings={nativeScheduler:true,language:lang,theme:lang==='fa'?'dark':'light',
    ...(omitFlag?{}:{nativeTaskWindows:true}),downloadDir:'C:\\Downloads',
    connections:omitFlag?4:12,showProgress:true,showComplete:true,showConfirmation:true};
  const queues=[{id:'main',name:'Main queue'}];
  let serial=0, quit=false;
  await context.route('**/*',async route=>{
    const req=new URL(route.request().url());
    const file=path.resolve(root,'.'+req.pathname);
    if(req.origin!=='http://tauri.localhost'||!file.startsWith(root+path.sep)){
      errors.push('unexpected request: '+req);return route.abort();
    }
    await route.fulfill({body:await fs.readFile(file),contentType:mime[path.extname(file)]||'application/octet-stream',
      headers:{'Content-Security-Policy':csp}});
  });
  async function spawn(label, request) {
    const page=await context.newPage();
    page.on('pageerror', e=>errors.push(label+': '+e.message));
    page.on('close',()=>pages.delete(label));
    await page.exposeFunction('fixtureClose',async()=>{
      assert.notEqual(label,'main','The manager may not close as a side effect');
      setTimeout(()=>page.close().catch(()=>{}),0);
    });
    await page.exposeFunction('fixtureInvoke',async(cmd,args={})=>{
      switch(cmd){
        case 'task_context':assert.notEqual(label,'main');return request;
        case 'set_task_stage':{
          assert.notEqual(label,'main');const [width,height]=sizes[args.stage];
          if(!page.isClosed())await page.setViewportSize({width,height});
          events.push([label,args.stage]);return;
        }
        case 'open_task_window':{
          const req=args.request;requests.push(req);
          const target=req.kind==='add'?'task-add-'+(++serial):'task-progress-'+req.jobId;
          if (pages.has(target)) {events.push([target,'focused']);return;}
          await spawn(target,req);
          return;
        }
        case 'list_jobs':return label.startsWith('task-progress-')?jobs.filter(j=>j.id===request.jobId):jobs;
        case 'get_settings':return settings;
        case 'list_queues':return queues;
        case 'save_settings':Object.assign(settings,args.settings);return;
        case 'add_job':{
          const {start,username,password,...data}=args.request;
          const job={...data,id:'id-'+(jobs.length+1),status:start?'downloading':'queued',size:8388608,
            downloaded:32768,speed:start?16384:0,segments:[],activeConnections:start?3:0,
            createdAt:Date.now(),updatedAt:Date.now(),resumable:true};
          jobs.push(job);return job;
        }
        case 'job_action':{
          const job=jobs.find(j=>j.id===args.id);
          job.status={pause:'paused',resume:'downloading',cancel:'cancelled'}[args.action];
          job.speed=job.status==='downloading'?16384:0;return;
        }
        case 'quit_app':assert.equal(label,'main');quit=true;return;
        default:errors.push('unexpected IPC: '+cmd);throw Error('unexpected IPC '+cmd);
      }
    });
    await page.addInitScript(label=>{
      window.__TAURI__={core:{invoke:window.fixtureInvoke},
        window:{getCurrentWindow:()=>({label,close:window.fixtureClose})}};
    },label);
    await page.goto(appUrl);
    await page.waitForFunction(()=>window.FluxDesk?.getState().settings.nativeScheduler);
    pages.set(label,page);
    return page;
  }
  async function host(label, stage) {
    const page=await eventually(()=>pages.get(label),label);
    const form=page.locator('[data-task-root][data-dialog="'+stage+'"][open]');
    await form.waitFor();
    await eventually(()=>events.some(([l,s])=>l===label&&s===stage),stage);
    const state=await form.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return {root:document.documentElement.dataset.window,modal:el.matches(':modal'),
        shell:!!document.querySelector('#app').getClientRects().length,
        fit:r.x===0&&r.y===0&&r.width===innerWidth&&r.height===innerHeight,
        overflow:document.documentElement.scrollWidth>innerWidth || el.querySelector('.fd-body').scrollWidth>el.querySelector('.fd-body').clientWidth+1};
    });
    assert.deepEqual(state,{root:'task',modal:false,shell:false,fit:true,overflow:false},stage);
    assert.equal(page.url(),appUrl,'Do not put a signed URL or credentials in a window location');
    return page;
  }
  const closeCheck=label=>eventually(()=>!pages.has(label),'close '+label);
  const act=(p,name,data)=>p.evaluate(([n,d])=>FluxDesk.action(n,d),[name,data]);
  const click=(page,kind,action)=>page.locator('[data-dialog="'+kind+'"] [data-fd="'+action+'"]').last().click();
  try {
    const main=await spawn('main');
    const signed='https://example.org/mint.zip?token=sample-only';
    await act(main,'add',{url:signed});
    const add=await host('task-add-1','add');
    assert.equal(await main.locator('dialog[open]').count(),0);
    assert.equal(await add.locator('[name=url]').inputValue(),signed);
    await click(add,'add','ok');
    await host('task-add-1','confirm');
    await add.locator('select[name=category]').click();
    const picker=add.locator('.fd-picker');await picker.waitFor();
    assert(await picker.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.x>=0&&r.y>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;
    }),'The detached category picker must fit its host');
    await add.keyboard.press('Escape');
    await picker.waitFor({state:'hidden'});
    await add.keyboard.press('Escape');
    await host('task-add-1','add');
    assert.equal(await add.locator('[name=url]').inputValue(),signed);
    await click(add,'add','ok');
    await host('task-add-1','confirm');
    await click(add,'confirm','ok');
    const progress=await host('task-progress-id-1','progress');
    await closeCheck('task-add-1');
    assert.equal(jobs.length,1);
    await main.waitForFunction(()=>FluxDesk.getState().jobs.length===1);
    await act(main,'progress',{job:jobs[0]});
    assert.equal(pages.size,2);
    assert(events.some(([l,s])=>l==='task-progress-id-1'&&s==='focused'));
    assert.deepEqual(requests.find(r=>r.kind==='progress'),{kind:'progress',jobId:'id-1'});
    await click(progress,'progress','pause');
    await main.waitForFunction(()=>FluxDesk.getState().jobs[0].status==='paused');
    await click(progress,'progress','pause');
    await main.waitForFunction(()=>FluxDesk.getState().jobs[0].status==='downloading');
    await progress.keyboard.press('Escape');await closeCheck('task-progress-id-1');
    assert.equal(jobs[0].status,'downloading','Closing a view must not stop Rust');
    await act(main,'progress',{job:jobs[0]});
    const reopened=await host('task-progress-id-1','progress');
    await act(main,'add',{url:'https://example.org/second.zip'});
    const second=await host('task-add-2','add');
    await click(second,'add','ok');await host('task-add-2','confirm');
    await click(second,'confirm','ok');
    const parallel=await host('task-progress-id-2','progress');
    assert.deepEqual(await parallel.evaluate(()=>FluxDesk.getState().jobs.map(j=>j.id)),['id-2']);
    await closeCheck('task-add-2');
    assert.equal(pages.size,3,'Two independent transfer views and the manager');
    jobs[0].status='completed';jobs[0].downloaded=jobs[0].size;jobs[0].speed=0;
    await reopened.evaluate(()=>FluxDesk.refresh());
    await host('task-progress-id-1','complete');
    await main.waitForFunction(()=>FluxDesk.getState().jobs[0].status==='completed');
    await click(reopened,'complete','cancel');await closeCheck('task-progress-id-1');
    jobs.pop();
    await closeCheck('task-progress-id-2');
    await main.evaluate(()=>FluxDesk.open('add',{auth:true}));
    const privateAdd=await host('task-add-3','add');
    assert(await privateAdd.locator('[name=auth]').isChecked());
    await privateAdd.locator('[name=secret]').fill('fixture-only');
    assert(!JSON.stringify(requests).includes('fixture-only'));
    await privateAdd.keyboard.press('Escape');await closeCheck('task-add-3');
    assert.equal(quit,false);
    await act(main,'exit');assert.equal(quit,true);
    assert.deepEqual(errors,[]);
    console.log('PASS detached renderer contract: '+lang+', '+(omitFlag?'legacy settings':'native flag')+', '+events.length+' stage/focus calls');
  } finally {await context.close();}
}
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try {
    await scenario(browser,'fa',false);
    await scenario(browser,'en',true);
    console.log('PASS Chromium '+browser.version()+'; isolated pages + simulated IPC, not native Windows.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
