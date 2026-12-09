'use strict';
const assert=require('node:assert/strict');
const {createDisplayFixture}=require('./display-browser-fixture');
async function checkMobileReadiness(browser) {
 const fixture=createDisplayFixture();await new Promise(resolve=>fixture.server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${fixture.server.address().port}`;
 const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
 let release;const blocked=new Promise(resolve=>release=resolve);let requested=false;
 await page.route('**/*SplitFlap_Portrait_Native_v8.png',async route=>{requested=true;await blocked;await route.continue();});
 try {
   await page.goto(base+'/mobile',{waitUntil:'domcontentloaded'});
   await page.waitForFunction(()=>document.querySelector('#flight-destination')?.getAttribute('aria-label')==='AVL');
   assert(requested,'Real photographic panel request is held');
   assert.equal(await page.locator('.display-viewer').evaluate(n=>getComputedStyle(n).visibility),'hidden');
   assert(await page.locator('#family-loading-cover').isVisible(),'Finished cover persists while a critical panel is still missing');
   release();
   await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-family-loading'),{timeout:30000});
   assert(await page.locator('.display-viewer').isVisible());
   assert.equal(await page.locator('#family-loading-cover').isVisible(),false);
   assert(await page.locator('.family-splitflap-plate').evaluate(n=>n.complete&&n.naturalWidth>0));
 } finally {release();await page.close();await new Promise(resolve=>fixture.server.close(resolve));}
}
module.exports={checkMobileReadiness};
