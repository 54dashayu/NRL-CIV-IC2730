const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const nodes={},calls=[],lost=[];let tick,now=0,mode='ok',lateLease;
const el=id=>nodes[id]??={hidden:false,style:{},elements:{key:{}},events:{},addEventListener(n,f){this.events[n]=f;},appendChild(){},querySelector:()=>el('child')};
const fetch=async(url,o)=>{calls.push(url);if(url==='/cloud/session')return {ok:true,json:async()=>({paired:true,csrf:'test'})};if(url==='/api/lease'){
 if(mode==='late')return new Promise(r=>lateLease=r);
 if(mode==='fail')throw Error('temporary network loss');
 if(mode==='deny')return {ok:false,status:409,json:async()=>({error:'另一页面正在控制电台'})};
 return {ok:true,status:200,json:async()=>({expires_in:5})};
}return {ok:true,status:200,json:async()=>({ok:true})};};
const ctx={window:{fetch,addEventListener(){},nrlTxLeaseLost:why=>lost.push(why)},performance:{now:()=>now},crypto:{randomUUID:()=> 'a'.repeat(32)},document:{getElementById:el,querySelector:el,querySelectorAll:()=>[],hidden:false},Headers,Response,AbortController,setTimeout,clearTimeout,setInterval(fn){tick=fn;},location:{reload(){}},FormData};
vm.runInNewContext(fs.readFileSync('cloud/web/pairing.js','utf8'),ctx);
const drain=()=>new Promise(setImmediate);
(async()=>{
 await drain();mode='fail';now=1000;tick();await drain();
 const audio=await ctx.window.fetch('/api/tx',{method:'POST',body:'{}'});
 assert.equal(audio.ok,true,'one transient renewal failure must not revoke an unexpired lease');assert.equal(lost.length,0);
 now=5001;tick();await drain();
 assert.equal((await ctx.window.fetch('/api/tx',{method:'POST'})).status,409,'expired lease rejects new writes');assert.equal(lost.length,1,'expiry stops existing TX once');
 mode='ok';now=6000;tick();await drain();assert.equal((await ctx.window.fetch('/api/tx',{method:'POST'})).ok,true);
 mode='deny';now=6100;tick();await drain();assert.equal((await ctx.window.fetch('/api/tx',{method:'POST'})).status,409,'explicit rejection revokes immediately');
 assert.equal(lost.length,2);mode='late';now=6200;tick();await drain();await el('cloudLogout').events.click();lateLease({ok:true,status:200,json:async()=>({expires_in:5})});await drain();assert.equal(el('cloudAcquire').hidden,true,'late lease cannot alter the disconnected UI');assert.equal(ctx.window.nrlDevicePaired(),false);
 console.log('PASS transient lease jitter, expiry and explicit rejection stop guards');
})().catch(e=>{console.error(e);process.exitCode=1;});
