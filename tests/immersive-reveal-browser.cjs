'use strict';
const {webkit,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const css=fs.readFileSync(path.join(__dirname,'..','style.css'),'utf8');
(async()=>{
 const browser=await webkit.launch();
 try {
  for(const reducedMotion of ['no-preference','reduce']){
   const page=await browser.newPage({...devices['iPhone 13'],reducedMotion});
   await page.setContent('<section class="im-root" hidden><div class="im-shell"></div></section>');
   await page.addStyleTag({content:css});
   const state=await page.evaluate(()=>{
    const root=document.querySelector('.im-root'),shell=document.querySelector('.im-shell');
    const closed=getComputedStyle(root).display;
    root.hidden=false;
    const name=getComputedStyle(shell).animationName,anim=shell.getAnimations().find(x=>x.animationName==='im-panel-reveal');
    const props=anim?.effect?.getKeyframes().map(f=>Object.keys(f).filter(k=>!['composite','computedOffset','easing','offset'].includes(k)).sort());
    const fill=anim?.effect?.getTiming().fill;
    root.hidden=true;
    return {closed,name,props,fill,reclosed:getComputedStyle(root).display};
   });
   assert.equal(state.closed,'none');
   assert.equal(state.reclosed,'none');
   if(reducedMotion==='reduce')assert.equal(state.name,'none');
   else {
    assert.equal(state.name,'im-panel-reveal');
    assert.deepEqual(state.props,[['opacity','translate'],['opacity','translate']]);
    assert.equal(state.fill,'none');
   }
   await page.close();
  }
  console.log('Immersive reveal: compositor-friendly motion only; reduced-motion and immediate dismissal passed.');
 } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1;});
