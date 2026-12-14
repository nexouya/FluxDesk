'use strict';
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
// Isolated mock for scheduler policy. This test does not start a real transfer.
(async()=>{
const b=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-dev-shm-usage']});
try {
  const p=await b.newPage({viewport:{width:1400,height:840}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.clock.setFixedTime(new Date('2026-12-14T13:44:05.000Z'));
  await p.addInitScript(()=>{
    const now=Date.now();
    const jobs=['one','two','three','four','five'].map((id,i)=>({
      id,name:id+'.zip',url:'https://example.org/'+id+'.zip',category:'compressed',queue:i<4?'main':'extra',description:'',
      status:'queued',size:65536,downloaded:0,speed:0,createdAt:now+i,updatedAt:now+i,path:'',resumable:true
    }));
    const d=new Date();const HH=String(d.getHours()).padStart(2,'0'),mm=String(d.getMinutes()).padStart(2,'0');
    const queues=[{id:'main',name:'Main queue',enabled:true,startTime:HH+':'+mm,mode:'daily',maxConcurrent:2,order:['three','four','two','one']},{id:'extra',name:'Other queue',maxConcurrent:3}];
    const settings={language:'en',theme:'dark',maxConcurrent:3};
    const calls=[];
    window.m={jobs,queues,settings,calls};
    window.__TAURI__={core:{invoke:async(cmd,args={})=>{
      const j=jobs.find(j=>j.id===args.id);
      switch(cmd){
        case 'get_settings':return structuredClone(settings);
        case 'list_jobs':return structuredClone(jobs);
        case 'list_queues':return structuredClone(queues);
        case 'save_settings':Object.assign(settings,args.settings);return;
        case 'update_job':Object.assign(j,args.patch);return structuredClone(j);
        case 'job_action':
          calls.push([args.id,args.action]);j.status=['start','resume'].includes(args.action)?'downloading':'paused';j.waitingToStart=false;return;
        default:throw Error('Unsupported mock method: '+cmd);
      }
    }}};
  });
  await p.goto(pathToFileURL(path.join(__dirname,'../ui/index.html')).href);
  await p.waitForFunction(()=>window.m.calls.length===2,null,{timeout:5000});
  const state=()=>p.evaluate(()=>structuredClone(m));
  assert.deepEqual((await state()).calls,[['three','start'],['four','start']]);
  await p.waitForTimeout(1200);
  assert.equal((await state()).calls.length,2);
  await p.evaluate(()=>m.jobs.find(x=>x.id==='three').status='completed');
  await p.waitForFunction(()=>m.calls.length===3,null,{timeout:4500});
  assert.deepEqual((await state()).calls.at(-1),['two','start']);
  await p.evaluate(()=>FluxDesk.action('startQueue',{id:'extra'}));
  assert.deepEqual((await state()).calls.at(-1),['five','start']);
  await p.evaluate(()=>{let j=m.jobs.find(x=>x.id==='five');j.waitingToStart=true;j.status='queued';return FluxDesk.refresh();});
  await p.locator('.tool[data-action=stopAll]').click();
  await p.waitForFunction(()=>m.calls.length===7,null,{timeout:3000});
  assert.deepEqual((await state()).calls.slice(-3),[['five','stop'],['two','stop'],['four','stop']]);
  await p.waitForTimeout(1100);
  assert.equal((await state()).calls.length,7);
  await p.evaluate(()=>FluxDesk.action('startQueue',{id:'main'}));
  await p.waitForFunction(()=>m.calls.length===9,null,{timeout:3000});
  await p.evaluate(()=>FluxDesk.action('stopQueue',{id:'main'}));
  assert.equal((await state()).calls.length,11);
  await p.waitForTimeout(1500);
  assert.equal((await state()).calls.length,11);
  assert.deepEqual(errors,[]);
  console.log('Mocked IPC queue tests PASS: timed start, concurrency, order, refill, waiting priority, stop-all, manual restart/stop.');
}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
