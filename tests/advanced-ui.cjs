'use strict';
// Focused renderer contract suite: exercises actual desktop HTML/JS, with an
// isolated IPC fixture for deterministic snapshots. Not a network/Windows test.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const times=Number(process.env.FLUX_ADVANCED_ROUNDS||1);
assert(Number.isInteger(times)&&times>=1&&times<=1000);
const url=pathToFileURL(path.join(__dirname,'../ui/index.html')).href;
function installFixture({lang,theme}){
  const queues=[{id:'main',name:'Main queue'}];
  const settings={language:lang,theme,downloadDir:'C:\\Test',nativeScheduler:true,connections:4,retryCount:3,maxConcurrent:3,connectionRules:[],showComplete:false};
  const jobs=[],queueCommands=[];
  const clone=x=>structuredClone(x);
  const hash='ab'.repeat(32);
  window.fixture={settings,jobs,queues,queueCommands,hash};
  window.__TAURI__={core:{invoke:async(cmd,args={})=>{
    const j=jobs.find(j=>j.id===args.id);
    switch(cmd){
      case 'get_settings':return clone(settings);
      case 'list_jobs':return clone(jobs);
      case 'list_queues':return clone(queues);
      case 'save_settings':Object.assign(settings,clone(args.settings));return;
      case 'save_queues':queues.splice(0,queues.length,...clone(args.queues));return;
      case 'add_job': {
        const row={id:String(jobs.length+1),status:'queued',size:null,downloaded:0,speed:0,createdAt:Date.now(),updatedAt:Date.now(),resumable:false,activeConnections:0,segments:[],retries:0,...clone(args.request)};
        jobs.push(row);return clone(row);
      }
      case 'update_job':Object.assign(j,clone(args.patch));return clone(j);
      case 'queue_action':queueCommands.push(clone(args));return 1;
      case 'job_action':
        j.status=args.action==='pause'?'paused':'downloading'; j.activeConnections=0;j.speed=0;j.segments=[];return;
      default:throw Error('Unexpected call: '+cmd);
    }
  }}};
}
async function desktopFlow(options){
  const {round,lang,theme,batch}=options;
  const ok=(v,msg)=>{if(!v)throw Error('Round '+round+': '+msg);};
  const visible=()=>[...document.querySelectorAll('dialog[open]')].at(-1);
  const first=sel=>visible()?.querySelector(sel);
  const named=k=>first('[name="'+k+'"]');
  const change=(k,v)=>{
    const n=named(k);ok(n&&!n.disabled,'editable '+k);
    if(n.type==='checkbox'){if(n.checked!==v)n.click();}
    else {n.value=String(v);n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));}
  };
  const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
  const click=async selector=>{
    const b=first(selector);
    ok(b&&!b.disabled&&!b.closest('[hidden]'),'click '+selector+' in '+visible()?.dataset.dialog);
    b.click();await flush();
  };
  const button=key=>click('[data-fd="'+key+'"]');
  const tab=key=>click('[data-tab="'+key+'"]');
  const alert=()=>!!first('.fd-alert:not([hidden])');
  const at=name=>{ok(visible()?.dataset.dialog===name,'expected '+name+', got '+visible()?.dataset.dialog);};
  const modal=async(name,data={})=>{void FluxDialogs.open(name,data);await flush();at(name);};
  const job=()=>FluxDesk.getState().jobs[0];
  const {settings,jobs,hash,queueCommands}=fixture;
  ok(document.documentElement.lang===lang&&document.documentElement.dataset.theme===theme,'initial locale and theme');
  await modal('settings');
  const tone=['iris','mint','sky','rose'][round%4];
  await click('[data-tone="'+tone+'"] input');
  await tab('connection');
  change('connections',17);await button('apply');ok(alert()&&settings.connections===4,'reject over limit');
  change('connections',round%16+1);change('retryCount',round%9);change('speedLimitKB',3072);
  await button('newRule');at('hostRule');
  change('host','https://files.example.org/path');await button('ok');ok(alert(),'reject non-host');
  change('host','FILES.example.org');change('ruleConnections',2);await button('ok');at('settings');
  await button('newRule');change('host','files.example.org');await button('ok');ok(alert(),'reject duplicate host');await button('cancel');
  await button('editRule');change('ruleConnections',5);await button('ok');
  await tab('downloads');change('showQueuePicker',true);change('startupPane','limit');change('showLimitTab',false);
  ok(named('startupPane').value==='status','hidden startup tab reset');change('showLimitTab',true);
  await button('ok');ok(!visible(),'settings saved');
  ok(settings.connections===round%16+1&&settings.retryCount===round%9&&settings.speedLimitKB===3072,'connection settings');
  ok(settings.connectionRules.length===1&&settings.connectionRules[0].host==='files.example.org'&&settings.connectionRules[0].connections===5,'host rules');
  ok(document.documentElement.dataset.accent===tone,'accent persisted');
  await modal('category');change('title','Signed archives');change('exts','zip');
  change('sitesOnly',true);change('categoryHosts','*.example.org');await button('ok');
  const special=settings.categories.find(x=>x.name==='Signed archives');
  ok(special&&special.sites[0]==='*.example.org','category host rule');
  document.querySelector('.tool[data-action=add]').click();await flush();at('add');
  change('url','https://files.example.org/Bundle.zip');await button('ok');at('confirm');
  ok(named('category').value===special.id,'host + extension category assignment');
  await click('.fd-transfer-extra summary');
  change('mirrors','https://mirror.example.org/Bundle.zip');await button('later');ok(alert()&&!jobs.length,'missing expected hash');
  change('expectedSha256',hash.toUpperCase());change('mirrors','https://example.org/1\nhttps://example.org/1#same');await button('later');ok(alert()&&!jobs.length,'duplicate mirror');
  change('mirrors','https://files.example.org/Bundle.zip');await button('later');ok(alert()&&!jobs.length,'reject original as mirror');
  change('mirrors',Array.from({length:9},(_,i)=>'https://example.org/'+i).join('\n'));await button('later');ok(alert()&&!jobs.length,'reject > 8');
  change('mirrors','https://example.org/1\nhttps://example.org/2');change('priority',1);change('speedLimitKB',321);
  await button('later');at('queueSelect');await button('newQueue');at('queue');change('queueName','Q '+round);await button('ok');
  at('queueSelect');change('skipPicker',true);await button('ok');await flush();
  ok(!visible()&&jobs.length===1,'exactly one transfer queued');
  ok(job().expectedSha256===hash&&job().mirrors.length===2&&job().priority===1&&job().speedLimitKB===321,'integrity request');
  ok(job().queue!== 'main'&&job().queue===fixture.queues[1].id&&!job().start&&!settings.showQueuePicker,'later queue path');
  await modal('properties',{job:job()});await click('.fd-transfer-extra summary');change('priority',-1);
  change('speedLimitKB',401);await button('ok');ok(job().speedLimitKB===401&&job().priority===-1,'properties patch');
  await FluxDesk.action('startQueue',{id:job().queue});await FluxDesk.action('stopQueue',{id:job().queue});
  await FluxDesk.action('stopAll');await FluxDesk.action('pauseAll');
  ok(queueCommands.map(x=>x.action).join(',')==='start,stop,stop_all,pause_all','native queue API');
  const j=jobs[0];
  Object.assign(j,{status:'downloading',size:1_048_576,downloaded:393_216,speed:131_072,eta:5,resumable:true,retries:2,activeConnections:2,
    segments:[{start:0,end:524287,downloaded:262144,status:'downloading'},{start:524288,end:1048575,downloaded:131072,status:'downloading'}]});
  await FluxDesk.refresh(false);await modal('progress',{job:job()});
  ok(first('[data-meter]').value===37.5,'true overall progress');
  const bars=visible().querySelectorAll('.fd-segments > progress');
  ok(bars.length===2&&bars[0].value===262144&&bars[0].max===524288&&bars[1].value===131072,'individual ranges');
  ok(first('[data-out=connections]').textContent.includes('2')&&!!first('.fd-signal svg'),'telemetry present');
  ok(visible().querySelectorAll('tr[data-segment]').length===2,'rows reflect reported ranges');
  await button('pause');ok(job().status==='paused'&&job().downloaded===393_216,'pause preserves bytes');
  ok(first('.fd-segments').hidden&&!first('tr[data-segment]'),'stale ranges cleared');
  await button('pause');ok(job().status==='downloading','resume');
  await tab('limit');change('rateEnabled',false);await button('applyRate');ok(job().speedLimitKB===0&&settings.speedLimitKB===3072,'per-file cap independent');
  await button('hide_limit');ok(first('[data-tab=limit]').hidden&&!settings.showLimitTab,'hide limiter');
  await button('cancel');
  Object.assign(j,{status:'completed',downloaded:j.size,sha256:hash,speed:0});await FluxDesk.refresh(false);
  await modal('complete',{job:job()});ok(first('.fd-checksum[data-match=verified]')&&named('sha256').value===hash,'verified file receipt');await button('cancel');
  await modal('properties',{job:job()});ok(named('expectedSha256').readOnly&&named('mirrors').readOnly,'lock verification metadata');await button('cancel');
  await modal('add',{url:'https://secure.example.org/example.zip'});change('auth',true);change('login','isolated');change('secret','fixture only');
  await button('ok');at('confirm');ok(!named('mirrors'),'auth cannot enable mirrors');await button('cancel');await button('cancel');
  ok(!JSON.stringify(settings).includes('fixture only')&&!visible(),'no credential persistence');
  if(batch){
    await modal('batch');change('series','letters');change('pattern','https://*.example.org/item.mp3');
    change('batchAuth',true);change('batchLogin','isolated');change('batchPassword','fixture only');await button('preview');
    ok(alert()&&!first('[data-step=input]').hidden,'reject credentials across several hosts');await button('cancel');
    await modal('batch');change('pattern','https://example.org/sound-*.mp3');change('width',3);change('from',8);change('to',13);
    ok(first('[data-out=patternFirst]').textContent.endsWith('008.mp3')&&first('[data-out=patternLast]').textContent.endsWith('013.mp3'),'sequence preview');
    await button('preview');ok(visible().querySelectorAll('[data-row]').length===6,'six generated files');
    change('all',false);ok(first('[data-fd=ok]').disabled,'empty selection disabled');change('all',true);await button('cancel');
    await modal('grabber');change('raw','<a href="https://example.org/a.zip">Package</a> <a href="https://example.org/b.html">Page</a><img src="https://example.org/logo.png">');
    await button('preview');change('hideImages',true);change('hideHtml',true);change('linkText',true);
    ok(visible().querySelectorAll('[data-row]').length===1,'filters hide images and pages');
    await button('editLink0');at('editLink');change('linkName','Edited.zip');await button('ok');at('grabber');
    await button('ok');await flush();
    ok(jobs.length===2&&jobs[1].name==='Edited.zip'&&jobs[1].description==='Package','reviewed links only');
  }
  settings.speedLimitKB=0;await FluxDesk.refresh();
  return {count:jobs.length,language:document.documentElement.lang};
}
(async()=>{
  const b=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  let passed=0;
  try {
    const context=await b.newContext({reducedMotion:'reduce'});
    context.setDefaultTimeout(5000);
    const errors=[];
    for(let i=0;i<times;i++){
      const options={round:i+1,lang:i%2===0?'fa':'en',theme:i%4<2?'dark':'light',batch:process.env.FLUX_CORE_ONLY!=='1'};
      const preloadPage=await context.newPage();
      try {
        await preloadPage.setViewportSize(i%3===0?{width:850,height:560}:i%3===1?{width:1280,height:720}:{width:1920,height:1080});
        preloadPage.on('pageerror',e=>errors.push(e.message));
        preloadPage.on('request',req=>{if(!req.url().startsWith('file:'))errors.push('Nonlocal page request');});
        await preloadPage.route(/^https?:/,route=>route.abort());
        await preloadPage.addInitScript(installFixture,options);
        await preloadPage.goto(url);
        await preloadPage.waitForFunction(()=>window.FluxDesk?.getState()?.settings?.nativeScheduler);
        const result=await preloadPage.evaluate(desktopFlow,options);
        assert.equal(result.language,options.lang);assert.equal(result.count,options.batch?2:1);
        await preloadPage.evaluate(()=>{void FluxDesk.action('limiter');});
        await preloadPage.keyboard.press('Escape');
        await preloadPage.locator('dialog[open]').waitFor({state:'hidden'});
      }finally{await preloadPage.close();}
      assert.deepEqual(errors,[]);passed++;
    }
    console.log('PASS advanced UI '+passed+'/'+times+' isolated renderer rounds ('+b.version()+'); controlled IPC fixture, no network.');
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
