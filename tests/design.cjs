'use strict';
// UI-only regression. Uses the real renderer and mocked IPC; no external fetches or disk downloads.
// Usage: node tests/design.cjs [positive-round-count]; set CHROMIUM_PATH if necessary.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');

const rounds = Number(process.argv[2] || 40);
assert(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 1000);
const ui = path.resolve(__dirname,'../ui');
const csp = require('../src-tauri/tauri.conf.json').app.security.csp;
const base = 'http://fluxdesk.test';
const out = process.env.FLUXDESK_DESIGN_PROOF;
const sizes = [[1440,900],[850,560],[1024,650],[1920,1080],[1280,720]];
const palettes = ['mint','iris','sky','rose'];
const mime = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2' };
const captures = new Set([0,1,2,5,9,15,18,25,37,39]);
async function exercise(browser,i) {
  const [width, height] = sizes[i % 5];
  const theme = (i & 1) ? 'light':'dark', lang = (i & 2) ? 'en':'fa';
  const accent = palettes[(i >> 2) % 4], picked = palettes[(i+1+(i>>2)) % 4];
  const reduce = (i % 3 === 0), forced = i % 20 === 19;
  const p=await browser.newPage({viewport:{width,height},colorScheme:theme,reducedMotion:reduce?'reduce':'no-preference',forcedColors:forced?'active':'none'});
  const faults=[];
  const snap = async name => {
    if (out && captures.has(i)) await p.screenshot({path:path.join(out,i+'-'+name+'.png'),animations:'disabled'});
  };
  p.on('pageerror',e=>faults.push('Error: '+e.message));
  p.on('console',e=>{if(e.type()==='error')faults.push('Console: '+e.text());});
  p.setDefaultTimeout(5000);
  await p.route('**/*',async route=>{
    try {
      const url=new URL(route.request().url());
      assert.equal(url.origin,base);
      const file=path.resolve(ui,'.'+(url.pathname==='/'?'/index.html':url.pathname));
      assert(file.startsWith(ui+path.sep));
      await route.fulfill({body:await fs.readFile(file),headers:{'Content-Security-Policy':csp},contentType:mime[path.extname(file)]||'application/octet-stream'});
    } catch(e) {faults.push(String(e));await route.abort();}
  });
  try {
    await p.addInitScript(({lang,theme,accent,i})=>{
      const settings={theme,language:lang,accent,maxConcurrent:3,connections:4,retryCount:3,expandedProgress:true,showComplete:false};
      const times={createdAt:Date.now(),updatedAt:Date.now()};
      const row={...times,id:'x',name:'Studio Archive • 01.zip',url:'https://example.invalid/studio.zip',status:'downloading',resumable:true,
        category:'compressed',size:2147483648,downloaded:10000000,speed:524288,eta:72,activeConnections:4,retries:1,
        segments:Array.from({length:4},(_,j)=>({start:j*16777216,end:(j+1)*16777216-1,downloaded:(j+1)*1000000,
          status:j===2?'retrying':'active'}))};
      const jobs=[row,{...row,id:'y',name:'Queue 02.webm',category:'video',speed:262144}];
      let t=100;
      window.model={jobs,settings,tick(ms){t+=ms;}};
      // Only the graph's monotonic sample clock is mocked. Browser timers still run.
      Object.defineProperty(performance,'now',{value:()=>t});
      window.__TAURI__={core:{invoke:async(cmd,args={})=>{
        switch (cmd) {
          case 'list_jobs':return structuredClone(jobs);
          case 'list_queues':return [{id:'main',name:'Main queue',enabled:false}];
          case 'get_settings':return structuredClone(settings);
          case 'save_settings':Object.assign(settings,args.settings);return;
          case 'job_action':row.status=args.action==='pause'?'paused':'downloading';row.speed=args.action==='pause'?0:524288;return;
          default:throw Error('Unexpected mock command: '+cmd+' '+i);
        }
      }}};
    },{lang,theme,accent,i});
    await p.goto(base+'/');await p.evaluate(()=>document.fonts.ready);
    await p.waitForFunction(()=>window.FluxTelemetry&&window.FluxDesk?.getState()?.jobs.length===2);
    const sampleCount=await p.evaluate(async round=>{
      const m=window.model, job=m.jobs[0];
      for(let k=1;k<45;k++){
        m.tick(750);
        job.speed=Math.round((8+((k*5+round)%8)/2+Math.sin(k*.74+round)*3)*1048576);
        job.downloaded+=Math.floor(job.speed*.75);
        if(k===44)job.speed=13.5*1048576;
        await window.FluxDesk.refresh(false);
      }
      void window.FluxDesk.action('progress',{job:window.FluxDesk.getState().jobs[0]});
      return document.querySelectorAll('.fd-spark').length;
    },i);
    assert.equal(sampleCount,1);
    await p.locator('.fd-signal-rate strong').waitFor();
    if(!reduce)await p.evaluate(async()=>{
      await Promise.all(document.querySelectorAll('.fd-progress')[0].getAnimations().map(a=>a.finished.catch(()=>{})));
    });
    const result=await p.evaluate(({accent,lang,theme,reduce,forced})=>{
      const $=s=>document.querySelector(s);
      const ok=(v,t)=>{if(!v)throw Error(t)};
      const root=document.documentElement, d=$('.fd-progress'), card=$('.fd-signal'), plot=$('.fd-signal-plot');
      const curve=$('.fd-signal .fd-trace-line'), spark=$('.fd-spark .fd-trace-line');
      ok(root.lang===lang && root.dataset.theme===theme && root.dataset.accent===accent,'theme mismatch');
      ok($('.fd-signal-rate strong').textContent==='13.5'&&$('.fd-signal-rate span').textContent==='MB/s','rate');
      const line=curve.getAttribute('d');
      ok((line.match(/[ML]/g)||[]).length===41&&line.includes('L')&&!/NaN|Infinity/.test(line),'invalid 30s trace: '+line);
      ok((spark.getAttribute('d').match(/[ML]/g)||[]).length===41,'invalid aggregate sparkline');
      ok($('.fd-signal-meta bdi').textContent.endsWith('MB/s'),'missing peak');
      ok($('.fd-observed-span').textContent.startsWith('30'),'sample length');
      ok(d.dataset.state==='downloading','state color');
      ok(d.querySelectorAll('.fd-segments progress').length===4 && d.querySelectorAll('tr[data-segment]').length===4,'ranges');
      ok(Array.from(d.querySelectorAll('.fd-segments progress')).every(el=>el.max===16777216&&el.value>0),'range math');
      for(const el of [d,card,plot,$('.fd-stream-summary .fd-kv'),$('.fd-progress-actions'),$('.fd-connections'),$('.fd-signal-meta')]){
        const r=el.getBoundingClientRect();
        ok(r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth+1,'bad bounds: '+el.className);
        ok(el.scrollWidth<=el.clientWidth+1,'content clips horizontally: '+el.className);
      }
      for(const el of [d,card,$('.fd-progress-actions')])ok(el.getBoundingClientRect().bottom<=innerHeight+1,'off screen: '+el.className);
      ok(getComputedStyle(plot).direction==='ltr','chart axis direction');
      ok(plot.tabIndex===0&&plot.getAttribute('aria-label').length>30,'chart a11y');
      if(reduce)ok(getComputedStyle(curve).transitionDuration==='0s','motion reduction');
      else ok(getComputedStyle(curve).transitionDuration==='0.25s','smooth path');
      if(forced){
        ok(getComputedStyle($('.fd-signal .fd-trace-fill')).display==='none','forced colors fill');
        return {pairs:0,min:100};
      }
      // Check the actual serialized CSS tokens, including aliases.
      const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
      const style=getComputedStyle(root), token=k=>style.getPropertyValue('--'+k).trim();
      const rgb=c=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);};
      const lum=c=>rgb(c).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((n,x,k)=>n+x*[.2126,.7152,.0722][k],0);
      const pairs=[['text','bg'],['text','surface'],['muted','surface'],['text','row-selected'],['muted','row-selected'],
        ['primary','surface'],['primary','surface-low'],['primary','surface-high'],['primary','row-selected'],
        ['on-primary','primary'],['on-primary-container','primary-container'],['secondary','surface'],
        ['on-secondary','secondary'],['on-secondary-container','secondary-container'],['tertiary','surface'],
        ['on-tertiary','tertiary'],['warning','surface'],['success','surface'],['pink','surface'],
        ['error','surface'],['on-error-container','error-container'],['inverse-text','inverse-surface']];
      let min=100;
      for(const [a,b] of pairs){
        const x=lum(token(a)),y=lum(token(b)),c=(Math.max(x,y)+.05)/(Math.min(x,y)+.05);
        min=Math.min(min,c);ok(c>=4.5,a+'/'+b+' contrast '+c);
      }
      return {pairs:pairs.length,min};
    },{accent,lang,theme,reduce,forced});
    await snap('progress');
    await p.evaluate(()=>{
      const el=document.querySelector('.fd-signal-plot');el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
      if(!el.closest('.fd-signal').classList.contains('examining'))throw Error('keyboard probe failed');
      if(!document.querySelector('.fd-announce').textContent.length)throw Error('no spoken sample');
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      const rect=el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointermove',{clientX:rect.x+rect.width/2,clientY:rect.y+2}));
      if(el.querySelector('.fd-probe').hidden)throw Error('pointer probe failed');
      el.dispatchEvent(new PointerEvent('pointerleave'));
      if(!el.querySelector('.fd-probe').hidden)throw Error('probe not dismissed');
    });
    const snap2=await p.evaluate(async()=>{
      const m=window.model, job=m.jobs[0], host=document.querySelector('.fd-signal');
      const d=host.closest('dialog');
      const set=async(status,speed,delta=750)=>{
        job.status=status;job.speed=speed;m.tick(delta);
        await window.FluxDesk.refresh(false);
        window.FluxTelemetry.draw(host,window.FluxDesk.getState().jobs[0]);
        if(d.dataset.state!==status) throw Error('Missing state: '+status);
        return host.querySelector('.fd-trace-line').getAttribute('d');
      };
      const a=await set('paused',0), b=await set('paused',0,3500);
      if(d.querySelector('.fd-badge .mi').textContent!=='pause_circle')throw Error('badge did not follow pause');
      if(a!==b)throw Error('history drifts when paused');
      const broken=await set('downloading',1048576);
      if((broken.match(/M/g)||[]).length<2)throw Error('unobserved gap was joined');
      const gap=await set('downloading',2097152,4500);
      if((gap.match(/M/g)||[]).length<3)throw Error('IPC gap was joined');
      const failed=await set('error',0);
      if(failed.includes('NaN'))throw Error('error state');
      await set('completed',0);
      if(d.querySelector('.fd-badge .mi').textContent!=='check_circle')throw Error('missing completion badge');
      job.downloaded=0;
      const restart=await set('connecting',0);
      if(restart.includes('L'))throw Error('stale data after reset');
      const invalid=await set('downloading',Number.NaN);
      if(invalid.includes('NaN')||host.querySelector('.fd-signal-rate strong').textContent!=='—')throw Error('invalid speed');
      const prev=document.querySelector('.fd-spark');
      m.jobs[1].status='completed';
      await set('paused',0);
      if(prev?.isConnected||document.querySelector('.fd-spark'))throw Error('sparkline retained with no live jobs');
      d.querySelector('.fd-x').click();
      void window.FluxDesk.action('settings');
      return true;
    });
    assert(snap2);
    await p.locator('[data-accent-picker] input[type=radio]').first().waitFor({state:'attached'});
    await p.evaluate(picked=>{
      const panel=document.querySelector('[data-accent-picker]');
      if(panel.querySelectorAll('input').length!==4)throw Error('palette radios');
      const sw=document.querySelector('.fd-settings input.fd-switch[name=startTips]');
      if(!sw || sw.getAttribute('role')!=='switch')throw Error('missing switch');
      const start=sw.checked;sw.click();if(sw.checked===start)throw Error('switch did not change');sw.click();
      panel.querySelector('input[value="'+picked+'"]').click();
      if(panel.dataset.accent!==picked)throw Error('chosen token not set');
      if(panel.scrollWidth>panel.clientWidth+1)throw Error('palette clipped');
      document.querySelector('.fd-settings [data-fd=apply]').click();
    },picked);
    await p.waitForFunction(s=>document.documentElement.dataset.accent===s && window.model.settings.accent===s,picked);
    await snap('settings');
    await p.evaluate(()=>{
      const d=document.querySelector('.fd-settings[open]');
      if(!d)throw Error('Apply should not dismiss');
      d.querySelector('[data-fd=cancel]').click();
      void window.FluxDesk.action('settings');
    });
    await p.waitForFunction(s=>document.querySelector('[data-accent-picker] input:checked')?.value===s,picked);
    assert.deepEqual(faults, []);
    return result;
  } catch(e) {
    if(out)await p.screenshot({path:path.join(out,'failure-'+i+'.png'),animations:'disabled'});
    console.error('Round',i+1,{width,height,accent,lang,theme,reduce,forced,faults});
    throw e;
  } finally { await p.close(); }
}
(async()=>{
  if(out)await fs.mkdir(out,{recursive:true});
  let browser;
  try {
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
    const start=Date.now();let min=100,pairs=0;
    for(let i=0; i<rounds; i++){
      const stats=await exercise(browser,i);
      min=Math.min(min,stats.min);pairs+=stats.pairs;
      console.log('PASS',i+1,'of',rounds,'UI / chart / palette / IPC fixture');
    }
    console.log(JSON.stringify({rounds,renderer:browser.version(),contrastChecks:pairs,minRatio:+min.toFixed(3),elapsedMs:Date.now()-start}));
  }finally{await browser?.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
