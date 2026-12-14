'use strict';
/*
 * Start ONLY the supplied FluxDesk build on a disposable Windows account.
 * Real Win32 handles are measured separately from the WebView2 controls.
 * No test port or UI automation code is present in the release application.
 */
const {chromium}=require('playwright');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {createHash,randomUUID}=require('node:crypto');
const {createInterface}=require('node:readline');
const assert=require('node:assert/strict');
const exec=promisify(execFile);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const visible=(rows,id)=>rows.some(w=>w.id===id && w.visible);
const taskTitle=/^FluxDesk · /;
const bytes=8*1024*1024;
async function eventually(description,fn,timeout=30000) {
  const stop=Date.now()+timeout;
  let last;
  while(Date.now()<stop){
    try{const v=await fn();if(v)return v;}catch(e){last=e;}
    await wait(130);
  }
  throw new Error('Timed out: '+description+(last?' ('+last.message+')':''));
}
async function portNumber() {
  const server=net.createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}
async function geometry(dialog) {
  const select=dialog.locator('select[name=category]');
  await select.evaluate(el=>el.scrollIntoView({block:'center'}));
  const old=await select.inputValue();
  await select.click();
  const popup=dialog.locator(':scope > .fd-picker[role=listbox]');
  await popup.waitFor({state:'visible'});
  await popup.locator('[role=option]').first().waitFor();
  const g=await dialog.evaluate(el=>{
    const r=x=>x.getBoundingClientRect().toJSON();
    return {d:r(el),s:r(el.querySelector('select[name=category][aria-expanded=true]')),
      p:r(el.querySelector(':scope > .fd-picker[role=listbox]')),w:innerWidth,h:innerHeight};
  });
  const {d,s,p,w,h}=g;
  assert(p.width>0&&p.height>0 && p.left>=Math.max(0,d.left+7) &&
         p.right<=Math.min(w,d.right-7) && p.top>=Math.max(0,d.top+7) &&
         p.bottom<=Math.min(h,d.bottom-7),'Popup escapes dialog/viewport: '+JSON.stringify(g));
  assert(Math.abs(p.width-s.width)<=1 && Math.abs(p.left-s.left)<=1 &&
         Math.min(Math.abs(p.top-s.bottom-4),Math.abs(s.top-p.bottom-4))<=1.5,
         'Popup does not align with trigger: '+JSON.stringify(g));
  await select.press('Escape');
  await popup.waitFor({state:'hidden'});
  assert(await dialog.isVisible());
  assert(await select.evaluate(el=>el===document.activeElement));
  assert.equal(await select.inputValue(),old);
  return {width:p.width,height:p.height,gap:Math.max(p.top-s.bottom,s.top-p.bottom)};
}
async function run() {
  assert.equal(process.platform,'win32','Real Windows required');
  assert(process.env.GITHUB_ACTIONS==='true'||process.env.FLUX_DISPOSABLE_WINDOWS==='1',
    'Run only on a fresh disposable Windows user; this changes application preferences.');
  const interactive=process.argv.includes('--interactive-tray');
  const headless=process.argv.includes('--no-explorer');
  assert(!(interactive&&headless),'Interactive mode requires Explorer');
  if(interactive)assert.equal(process.env.FLUX_DISPOSABLE_WINDOWS,'1','Use a disposable Windows desktop');
  assert(process.argv[2]&&!process.argv[2].startsWith('-'),'Supply the FluxDesk executable');
  const executable=path.resolve(process.argv[2]);
  const binaryHash=createHash('sha256').update(await fs.readFile(executable)).digest('hex');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'fluxdesk-ci-'));
  const helper=path.join(__dirname,'windows-task-host.py');
  const errors=[];
  let app,browser,fixture,main;
  const host=async(...args)=>JSON.parse((await exec('python',[helper,String(app.pid),...args],{timeout:12000})).stdout);
  const invoke=(command,args={})=>main.evaluate(([cmd,params])=>window.__TAURI__.core.invoke(cmd,params),[command,args]);
  async function desktop(label) {
    return eventually('local WebView2 '+label,async()=>{
      for(const page of browser.contexts().flatMap(c=>c.pages())){
        if(page.isClosed()||!/^https?:\/\/tauri\.localhost(?:\/|$)/.test(page.url()))continue;
        const name=await page.evaluate(()=>window.__TAURI__?.window?.getCurrentWindow()?.label).catch(()=>null);
        if(!name||!label.test(name))continue;
        page.on('pageerror',e=>errors.push(e.message));
        return page;
      }
    },45000);
  }
  async function launch(tag) {
    const port=await portNumber();
    app=spawn(executable,[],{stdio:'inherit',env:{
      ...process.env,WEBVIEW2_USER_DATA_FOLDER:path.join(temp,tag),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port
    }});
    await once(app,'spawn');
    browser=await eventually('isolated WebView2 profile',async()=>{
      assert.equal(app.exitCode,null,'App exited: '+app.exitCode);
      return chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:2000});
    },45000);
    main=await desktop(/^main$/);
    await main.waitForFunction(()=>window.FluxDesk?.getState().settings.nativeTaskWindows===true &&
      document.querySelectorAll('.menu-trigger').length===6);
    assert.equal(await main.evaluate(()=>window.FluxDesk.getState().demo),false);
    assert.equal(await main.locator('#preview-badge').isVisible(),false);
    const rows=await eventually('native main HWND',async()=>{
      const windows=(await host()).filter(w=>w.visible&&w.title.includes('FluxDesk'));
      return windows.length===1&&windows;
    });
    return rows[0];
  }
  async function stopped(throughTray=false) {
    assert.equal(app.exitCode,null);
    const exit=once(app,'exit');
    if(throughTray)console.log('Select Exit FluxDesk from its tray menu now.');
    else await main.evaluate(()=>{void window.__TAURI__.core.invoke('quit_app');}).catch(e=>{
      if(!/closed|destroyed/.test(String(e)))throw e;
    });
    let timer;
    try{
      const [code,signal]=await Promise.race([exit,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Application did not exit cleanly')),throughTray?60000:20000);
      })]);
      assert.equal(code,0,'Cleanup: '+signal);
    }finally{clearTimeout(timer);}
    await browser.close().catch(()=>{});
    browser=null;
  }
  async function independent(shell) {
    const task=await eventually('separate task HWND',async()=>{
      const rows=await host();
      const tasks=rows.filter(w=>w.id!==shell.id&&w.visible&&taskTitle.test(w.title));
      return visible(rows,shell.id)&&tasks.length===1&&tasks[0];
    });
    await host('--move',String(task.id));
    const next=await eventually('independent task move',async()=>{
      const rows=await host(),m=rows.find(w=>w.id===shell.id),t=rows.find(w=>w.id===task.id);
      return t?.visible&&m?.visible&&m.x===shell.x&&m.y===shell.y&&
        (task.x!==t.x||task.y!==t.y)&&t;
    });
    assert.notEqual(next.id,shell.id);
    return next;
  }
  async function trayActions(shell,progress) {
    const observer=path.resolve(__dirname,'windows-tray.ps1');
    // Human chooses actual shell entries. UIA only observes this icon and menu;
    // it cannot issue global input or a simulated renderer action.
    const observe=mode=>exec('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',observer,
      '-Mode',mode,'-AppProcess',String(app.pid)],{timeout:65000});
    const state=shown=>eventually('main visibility: '+shown,async()=>{
      const rows=await host();
      return rows.some(w=>w.id===shell.id&&w.visible===shown)&&visible(rows,progress.id);
    },60000);
    console.log('Expose the FluxDesk tray icon now (open the overflow if necessary). Leave it visible.');
    await observe('Icon');
    console.log('Left-click the FluxDesk tray icon now.');
    await state(true);
    console.log('Right-click FluxDesk and leave its menu open until the next instruction.');
    await observe('Menu');
    console.log('Choose Hide FluxDesk from that menu now.');
    await state(false);
    console.log('Choose Show FluxDesk from the tray menu now.');
    await state(true);
    await stopped(true);
    console.log('PASS assisted Windows tray: UIA icon, native menu, left restore, hide, show, exit.');
  }
  try {
    fixture=spawn('python',['-u',path.resolve(__dirname,'../tools/range-fixture.py'),
      '--port','0','--trace-ranges'],{stdio:['ignore','pipe','inherit']});
    const lines=createInterface({input:fixture.stdout,crlfDelay:Infinity});
    const [line]=await Promise.race([once(lines,'line'),once(fixture,'exit').then(()=>{throw Error('Fixture exited');})]);
    const match=line.match(/^(http:\/\/127\.0\.0\.1:\d+\/slow\.bin) SHA-256 ([a-f0-9]{64})$/);
    assert(match,'Expected loopback fixture');
    const [,url,expected]=match;
    const name='fluxdesk-v03-'+randomUUID()+'.bin';
    const trace=[];
    lines.on('line',value=>{
      const row=value.match(/^GET (\d+) (\d+) (\d+)$/);
      if(row)trace.push({start:+row[1],end:+row[2],validated:row[3]==='1'});
    });
    const shell=await launch('initial');
    const settings=await invoke('get_settings');
    const local=settings.downloadDir;
    if(!headless)assert.equal(settings.nativeTray,true,'Explorer must confirm registration via the tray tooltip API');
    assert(local&&settings.nativeScheduler===true&&settings.nativeTaskWindows===true);
    assert((await invoke('list_jobs')).every(j=>j.name.startsWith('fluxdesk-v03-')&&
      /^http:\/\/127\.0\.0\.1:\d+\/slow\.bin/.test(j.url)),'Refusing to change a personal profile');
    await invoke('save_settings',{settings:{connections:4,retryCount:3,startTips:false,language:'en',
      showComplete:false,showProgress:true,showConfirmation:true,duplicatePolicy:'copy',showQueuePicker:false}});
    const form=(p,d)=>p.locator('html[data-window=task] dialog[open][data-dialog='+d+']');
    await main.locator('.tool[data-action=add]').first().click();
    const add=await desktop(/^task-add-\d+$/);
    const entry=form(add,'add');
    await entry.locator('[name=url]').waitFor();
    assert.equal(await main.locator('dialog[open][data-dialog=add]').count(),0);
    const inputWindow=await independent(shell);
    await entry.locator('[name=url]').fill(url);
    await entry.locator('[data-fd=ok]').click();
    const confirmation=form(add,'confirm');
    await confirmation.waitFor();
    await eventually('same native File Info window',async()=>
      (await host()).some(w=>w.visible&&w.id===inputWindow.id&&w.title!==inputWindow.title));
    const popup=await geometry(confirmation);
    await confirmation.locator('[name=filename]').fill(name);
    await confirmation.locator('.fd-transfer-extra summary').click();
    await confirmation.locator('[name=priority]').selectOption('1');
    await confirmation.locator('[name=expectedSha256]').fill(expected);
    // Keep time for real HWND verification on a slow VM.
    await confirmation.locator('[name=speedLimitKB]').fill('384');
    await confirmation.locator('[data-fd=ok]').click();
    const job=await eventually('job from native Add/Info',async()=>(await invoke('list_jobs')).find(j=>j.name===name));
    const select=async()=>(await invoke('list_jobs')).find(j=>j.id===job.id);
    assert.equal(job.url,url);
    assert.equal(job.speedLimitKB,384);
    assert.equal(job.expectedSha256,expected);
    const progress=await desktop(/^task-progress-[a-zA-Z0-9_-]+$/);
    assert.equal(await progress.evaluate(()=>window.__TAURI__.window.getCurrentWindow().label),
      'task-progress-'+job.id);
    const stage=form(progress,'progress');
    await stage.waitFor();
    await eventually('entry window dismissal',()=>add.isClosed());
    assert.equal(await main.locator('dialog[open][data-dialog=progress]').count(),0);
    const transfer=await independent(shell);
    await progress.waitForFunction(id=>{
      const j=window.FluxDesk.getState().jobs.find(x=>x.id===id);
      return j?.status==='downloading'&&j.speed>0&&j.downloaded>=1024*1024&&j.activeConnections>=2&&
        j.segments.length>=2&&document.querySelectorAll('.fd-breakdown tr[data-segment]').length>=2;
    },job.id);
    const active=await select();
    assert.equal(active.status,'downloading');
    assert(active.activeConnections>=2&&active.downloaded>0);
    if(!headless){
      await main.evaluate(()=>window.__TAURI__.window.getCurrentWindow().close());
      await eventually('main X hides only manager; requires a registered Explorer tray',async()=>{
        const windows=await host();
        return windows.some(w=>w.id===shell.id&&!w.visible)&&visible(windows,transfer.id);
      },9000);
      await eventually('transfer advances with manager hidden',async()=>(await select()).downloaded>active.downloaded);
    }else console.log('NOT RUN: Explorer icon, main X and tray menu (no Explorer in this session).');
    await stage.locator('[data-fd=pause]').click();
    const paused=await eventually('pause',async()=>{const j=await select();return j?.status==='paused'&&j;});
    assert(paused.downloaded>0&&paused.downloaded<bytes);
    assert.equal(paused.activeConnections,0);
    await assert.rejects(fs.access(paused.path),err=>err.code==='ENOENT');
    if(interactive)await trayActions(shell,transfer);
    else {
      // Exercise the same shutdown path as the native tray while workers are live.
      await invoke('job_action',{id:job.id,action:'resume'});
      await eventually('resumed before exit',async()=>{const j=await select();
        return j.status==='downloading'&&j.downloaded>paused.downloaded;});
      await stopped();
      console.log('NOT RUN: human tray icon and menu actions; add --interactive-tray on a disposable desktop.');
    }
    await launch('restarted');
    const restored=await select();
    assert.equal(restored?.status,'paused','Restore paused checkpoint on restart');
    assert(restored.downloaded>0&&restored.downloaded<bytes);
    assert.equal(restored.expectedSha256,expected);
    await assert.rejects(fs.access(restored.path),err=>err.code==='ENOENT');
    await invoke('update_job',{id:job.id,patch:{speedLimitKB:0}});
    const offset=trace.length;
    await invoke('job_action',{id:job.id,action:'resume'});
    const done=await eventually('verified file after restart',async()=>{
      const j=await select();return j?.status==='completed'&&j;
    },60000);
    const resumed=trace.slice(offset);
    assert(resumed.some(r=>r.start>0&&r.validated),'Missing conditional nonzero resume ranges');
    assert(resumed.reduce((sum,r)=>sum+(r.end-r.start+1),0)<bytes,'Restart unexpectedly requested the entire object');
    assert.equal(path.resolve(done.downloadDir),path.resolve(local));
    const saved=await fs.readFile(done.path);
    assert.equal(saved.length,bytes);
    assert.equal(done.downloaded,saved.length);
    assert.equal(done.priority,1);
    assert.equal(done.sha256,expected);
    assert.equal(done.activeConnections,0);
    assert.equal(createHash('sha256').update(saved).digest('hex'),expected);
    await main.waitForFunction(id=>window.FluxDesk.getState().jobs.some(j=>j.id===id&&j.status==='completed'),job.id);
    await stopped();
    assert.deepEqual(errors,[]);
    const evidence={binaryHash,os:os.release(),bytes,sha256:expected,active:active.activeConnections,
      popup,independentHWND:true,trayRegistration:headless?null:settings.nativeTray,mainCloseHidShell:headless?null:true,assistedTray:interactive?true:null,
      checkpointBytes:restored.downloaded,resumeRequests:resumed.length};
    console.log('WINDOWS_METRICS '+JSON.stringify(evidence));
    console.log('PASS Windows WebView2: two native launches, detached Add/Info and Progress, bounded picker, checkpoint, conditional ranges, exact SHA-256.');
  } finally {
    if(browser)await browser.close().catch(()=>{});
    if(app&&app.exitCode===null)app.kill();
    if(fixture&&fixture.exitCode===null)fixture.kill();
    // This disposable account retains its local test profile and fixture file for inspection.
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
