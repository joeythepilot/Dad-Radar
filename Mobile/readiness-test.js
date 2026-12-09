'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'readiness.js'),'utf8');
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
function fixture() {
 let assetsResolve,fontsResolve,broken=false,clock=0;
 const assets=new Promise(r=>assetsResolve=r),fonts=new Promise(r=>fontsResolve=r);
 const listeners={},timers=[],attrs=new Set(['data-family-loading']);
 const poster={id:'destination-poster',hidden:true,complete:true,naturalWidth:100,getAttribute:()=>'/poster.png',decode:()=>assets,removeEventListener(){}};
 const cover={hidden:false},status={},retry={hidden:true,addEventListener(){}},viewer={setAttribute(){},removeAttribute(){}};
 const dashboard={hidden:false,querySelector:()=>poster,querySelectorAll:s=>s==='img'?[poster]:[{tagName:'image',getAttribute:()=>'/chart.svg'}]};
 const document={readyState:'complete',fonts:{ready:fonts},documentElement:{removeAttribute:a=>attrs.delete(a)},
   querySelector:s=>s==='.display-viewer'?viewer:{},getElementById:id=>({'dashboard':dashboard,'family-loading-cover':cover,'family-loading-status':status,'family-loading-retry':retry}[id])};
 const window={addEventListener:(n,f)=>listeners[n]=f,setInterval:f=>(timers.push(f),f),clearInterval(){},
   requestAnimationFrame:f=>queueMicrotask(f),getComputedStyle:()=>({display:'block',backgroundImage:'url("/paper.png")'}),
   dispatchEvent(){},location:{reload(){}},Image:class {constructor(){this.complete=true;this.naturalWidth=100;}decode(){return broken?Promise.reject(new Error('decode failed')):assets;}removeEventListener(){}}};
 vm.runInNewContext(source,{window,document,Date:{now:()=>clock},Promise,Set,CustomEvent:class {}});
 return {attrs,cover,retry,tick:async()=>{timers[0]();await flush();},assetsResolve,fontsResolve,
  state:()=>listeners['dad-radar:calendar-sync']({detail:{resolved:{state:{}}}}),break:()=>broken=true,advance:()=>clock=21000};
}
test('no partial reveal before server state, artwork decode, fonts and paint settle',async()=>{
 const f=fixture();await f.tick();assert(f.attrs.has('data-family-loading'));
 f.state();await f.tick();assert(!f.cover.hidden);
 f.assetsResolve();await flush();assert(!f.cover.hidden,'Fonts are also required');
 f.fontsResolve();await flush();assert(f.cover.hidden);assert(!f.attrs.has('data-family-loading'));
});
test('decode failure or slow connection keeps cover and offers retry rather than exposing fragments',async()=>{
 const f=fixture();f.state();f.break();f.assetsResolve();f.fontsResolve();await f.tick();
 assert(!f.cover.hidden);f.advance();await f.tick();assert.equal(f.retry.hidden,false);assert(f.attrs.has('data-family-loading'));
});
