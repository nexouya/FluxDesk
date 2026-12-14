'use strict';
// Test-only bridge. Real Chromium DOM + real Rust transfer engine over stdin,
// NOT a substitute for running the Tauri/WebView2 build on a Windows host.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname,'../ui');
const csp = require('../src-tauri/tauri.conf.json').app.security.csp;
const mimes = {'.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.css':'text/css',
  '.js':'text/javascript','.woff2':'font/woff2','.woff':'font/woff','.png':'image/png','.json':'application/json'};
const bytes = Buffer.alloc(8*1024*1024+313);
for(let p=0;p<bytes.length-3;p+=4) bytes.writeUInt32LE(p,p);
const digest = createHash('sha256').update(bytes).digest('hex');
const etag = '"fluxdesk-loopback-v2"';
let count=0, resumed=0, pastPause=false;
const server = http.createServer(async(req,res)=>{
  try {
    const uri = new URL(req.url,'http://127.0.0.1');
    const pathname=decodeURIComponent(uri.pathname);
    if(pathname==='/slow.bin'||pathname==='/queue.bin'){
      const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      const use=range && (!req.headers['if-range'] || req.headers['if-range']===etag);
      const first=use?Number(range[1]):0;
      const last=use&&range[2]?Math.min(Number(range[2]),bytes.length-1):bytes.length-1;
      if(first>last) {res.writeHead(416,{'Content-Range':'bytes */'+bytes.length});res.end();return;}
      if(use&&pathname==='/slow.bin') {
        count++;
        if(pastPause && first>0) resumed++;
      }
      res.writeHead(use?206:200,{'ETag':etag,'Accept-Ranges':'bytes',
        'Content-Type':'application/octet-stream','Content-Length':String(last-first+1),
        ...(use?{'Content-Range':'bytes '+first+'-'+last+'/'+bytes.length}:{})});
      for(let at=first;at<=last&&!res.destroyed;at+=65536) {
        await delay(9);
        if(!res.destroyed) res.write(bytes.subarray(at,Math.min(last+1,at+65536)));
      }
      if (!res.destroyed) res.end();
      return;
    }
    const file = path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
    if(!file.startsWith(root+path.sep)) throw Error('Outside renderer');
    const data=await fs.readFile(file);
    res.writeHead(200, {'Content-Security-Policy':csp,'Content-Type':mimes[path.extname(file)]||'application/octet-stream'});
    res.end(data);
  }catch(e){if(!res.headersSent)res.writeHead(404);res.end();}
});
async function main() {
  const bin = process.env.FLUXDESK_TEST_BRIDGE || process.argv[2];
  assert(bin,'Build the Rust ui_fixture example and set FLUXDESK_TEST_BRIDGE to its executable.');
  await fs.access(bin);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const child=spawn(bin,[String(server.address().port)],{stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const pending=new Map(),calls=[],errors=[];
  let id=0, browser;
  const exit = once(child,'exit');
  child.on('exit',()=>{for(const {reject} of pending.values())reject(Error('Rust fixture exited'));pending.clear();});
  lines.on('line',line=>{
    const r=JSON.parse(line);
    const pair=pending.get(r.serial);
    assert(pair,'Unmatched bridge response');
    pending.delete(r.serial);
    if(r.ok)pair.resolve(r.value);else pair.reject(new Error(r.error));
  });
  const invoke=(cmd,args={})=>new Promise((resolve,reject)=>{
    if(child.exitCode!==null){reject(new Error('Rust fixture unavailable'));return;}
    const serial=++id;
    if(!['list_jobs','get_settings','list_queues'].includes(cmd))calls.push([cmd,args.action]);
    pending.set(serial,{resolve,reject});
    child.stdin.write(JSON.stringify({serial,cmd,args})+'\n');
  });
  try{
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
    const page=await browser.newPage({viewport:{width:1366,height:820},reducedMotion:'reduce'});
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.url());});
    await page.route('**/*',route=>{
      const target=new URL(route.request().url());
      if(target.origin===base && !target.pathname.endsWith('.bin')) return route.continue();
      errors.push('Unexpected renderer request: '+target.href);return route.abort();
    });
    await page.exposeFunction('fluxdeskTestInvoke',invoke);
    await page.addInitScript(()=>{window.__TAURI__={core:{invoke:(c,a)=>window.fluxdeskTestInvoke(c,a||{})}};});
    await page.goto(base);
    await page.waitForFunction(()=>window.FluxDesk?.getState().settings.nativeScheduler===true);
    assert.equal(await page.evaluate(()=>FluxDesk.getState().demo),false);
    const modal=name=>page.locator('dialog[open][data-dialog="'+name+'"]');
    const tool=name=>page.locator('.tool[data-action="'+name+'"]').first();
    async function add(name,limit,button){
      await tool('add').click();
      const add=modal('add'), confirmation=modal('confirm');
      await add.locator('[name=url]').fill(base+'/'+name);
      await add.locator('[data-fd=ok]').click();
      await confirmation.locator('.fd-transfer-extra summary').click();
      await confirmation.locator('[name=priority]').selectOption('1');
      await confirmation.locator('[name=expectedSha256]').fill(digest);
      await confirmation.locator('[name=speedLimitKB]').fill(String(limit));
      await confirmation.locator('[data-fd="'+button+'"]').click();
      await confirmation.waitFor({state:'hidden'});
      await add.waitFor({state:'hidden'});
    }
    await add('slow.bin',1536,'ok');
    const progress=modal('progress');
    await progress.waitFor();
    await page.waitForFunction(()=>{
      const j=FluxDesk.getState().jobs[0];
      return j?.activeConnections>1 && j.speed>0 && j.status==='downloading' &&
        document.querySelectorAll('.fd-breakdown tr[data-segment]').length>1 &&
        document.querySelectorAll('.fd-segments progress').length>1 &&
        Number(document.querySelector('.fd-signal-rate strong')?.textContent)>0 &&
        document.querySelector('.fd-signal .fd-trace-line')?.getAttribute('d')?.includes('L');
    });
    const active=await page.evaluate(()=>FluxDesk.getState().jobs[0]);
    assert.equal(active.priority,1);
    assert.equal(active.expectedSha256,digest);
    assert.equal(active.speedLimitKB,1536);
    assert(active.downloaded>0 && active.downloaded<bytes.length);
    assert.equal(active.size,bytes.length);
    for(const s of active.segments) assert(s.start<=s.end&&s.end<bytes.length&&s.downloaded<=s.end-s.start+1);
    if(process.env.FLUXDESK_SCREENSHOTS) {
      await fs.mkdir(process.env.FLUXDESK_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:path.join(process.env.FLUXDESK_SCREENSHOTS,'live-progress.png'),animations:'disabled'});
    }
    const pause=progress.locator('[data-fd=pause]');
    await pause.click();
    await page.waitForFunction(()=>FluxDesk.getState().jobs[0]?.status==='paused');
    const [paused]=await invoke('list_jobs');
    assert.equal(paused.activeConnections,0);
    assert(paused.downloaded>=active.downloaded && paused.downloaded<bytes.length);
    await assert.rejects(fs.access(paused.path),e=>e.code==='ENOENT');
    await progress.locator('[data-tab=limit]').click();
    await progress.locator('[name=rateEnabled]').uncheck();
    await progress.locator('[data-fd=applyRate]').click();
    await page.waitForFunction(()=>FluxDesk.getState().jobs[0].speedLimitKB===0);
    await progress.locator('[data-tab=status]').click();
    await progress.locator('[data-fd=pause]').waitFor();
    pastPause=true;
    await pause.click();
    await progress.locator('[data-out=integrity][data-verified=true]').waitFor();
    const [done]=await invoke('list_jobs');
    assert.equal(done.status,'completed');
    assert.equal(done.sha256,digest);
    assert.equal(done.downloaded,bytes.length);
    assert.equal(path.dirname(done.path),done.downloadDir);
    assert((await fs.readFile(done.path)).equals(bytes),'Renderer-triggered file mismatch');
    assert(count>1 && resumed>0,'Resume did not request a nonzero range');
    await progress.locator('[data-fd=abort]').click();
    await progress.waitFor({state:'hidden'});
    await add('queue.bin',256,'later');
    const waitForQueue=status=>page.waitForFunction(s=>FluxDesk.getState().jobs.find(x=>x.name==='queue.bin')?.status===s,status);
    await waitForQueue('queued');
    await tool('startQueue').click();
    await waitForQueue('downloading');
    await tool('stopAll').click();
    await waitForQueue('paused');
    const second=(await invoke('list_jobs')).find(j=>j.name==='queue.bin');
    assert(!second.waitingToStart && second.activeConnections===0);
    await assert.rejects(fs.access(second.path),e=>e.code==='ENOENT');
    for(const [c,a] of [['queue_action','start'],['queue_action','stop_all'],['job_action','pause'],['job_action','resume']])
      assert(calls.some(([cmd,action])=>cmd===c&&action===a),c+':'+a);
    assert.deepEqual(errors,[]);
    console.log('PASS integrated Chromium ↔ Rust stdin fixture: real multi-range transfer, live graph, pause, rate edit, resume, verified SHA-256, queue start and stop-all.');
    console.log('BRIDGE_METRICS '+JSON.stringify({bytes:done.downloaded,sha256:done.sha256,active:active.activeConnections,confirmed:paused.downloaded,ranges:count,resumed}));
  }finally{
    if(browser)await browser.close().catch(()=>{});
    child.stdin.end();
    const timeout=setTimeout(()=>child.kill(),5000);
    const [code]=await exit;
    clearTimeout(timeout);
    assert.equal(code,0,'Expected normal Rust adapter shutdown');
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{server.closeAllConnections();server.close();});
