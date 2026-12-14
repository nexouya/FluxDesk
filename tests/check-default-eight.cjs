'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const cfg=require('../src-tauri/tauri.conf.json');
const ui=path.resolve(__dirname,'../ui');
const app='http://127.0.0.1:45782';
const types={'.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.html':'text/html;charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json'};
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
  try{
    const page=await browser.newPage({viewport:{width:850,height:560},deviceScaleFactor:1.25,reducedMotion:'reduce'});
    page.setDefaultTimeout(20000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const req=new URL(route.request().url());const file=path.resolve(ui,'.'+req.pathname);
      if(req.origin!==app||!file.startsWith(ui+path.sep)){errors.push('unexpected request');return route.abort();}
      return route.fulfill({body:await fs.readFile(file),headers:{'Content-Security-Policy':cfg.app.security.csp},contentType:types[path.extname(file)]||'application/octet-stream'});
    });
    await page.goto(app+'/index.html?demo=1');
    await page.waitForFunction(()=>window.FluxDesk&&window.FluxDialogs&&document.querySelector('.tool[data-action=settings]'));
    const open=(kind,obj={})=>page.evaluate(([k,o])=>void FluxDialogs.open(k,o),[kind,obj]);
    const close=()=>page.evaluate(()=>FluxDialogs.closeAll());
    for(const lang of ['fa','en']){
      if(lang==='en')await page.locator('.window-actions [data-action=language]').click();
      await page.locator('html[lang='+lang+']').waitFor();
      const actual=await page.evaluate(()=>FluxDesk.getState().settings.connections);
      assert.equal(actual,8);
      await open('settings',{tab:'connection'});
      const input=page.locator('dialog[open] [name=connections]');
      assert.equal(await input.inputValue(),'8');
      assert.equal(await input.getAttribute('max'),'16');
      await page.locator('[data-fd=newRule]').click();
      assert.equal(await page.locator('dialog[open] [name=ruleConnections]').inputValue(),'8');
      await close();
      await open('hostRule');
      assert.equal(await page.locator('dialog[open] [name=ruleConnections]').inputValue(),'8');
      await close();
      await open('about');
      assert.equal(await page.locator('.fd-product small').textContent(),'0.3.1');
      await close();
      await open('help',{topic:'updates'});
      assert.match(await page.locator('details[open] p').textContent(),/0\.3\.1/);
      await close();
      assert.equal(cfg.version,'0.3.1');
      console.log(JSON.stringify({lang,default:actual,settings:8,newRule:8,fallbackRule:8,maxAllowed:16,about:cfg.version,updates:cfg.version,errors}));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium '+browser.version()+'; visible 0.3.1 settings + host rule defaults, cap, About and Updates, FA/EN. Not Windows.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
