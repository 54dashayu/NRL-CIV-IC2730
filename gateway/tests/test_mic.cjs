const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
for(const rate of [44100,48000]){
 const messages=[];let Processor;
 const c={sampleRate:rate,Float32Array,AudioWorkletProcessor:class{constructor(){this.port={postMessage:x=>messages.push(x)};}},registerProcessor:(n,p)=>Processor=p};
 vm.runInNewContext(fs.readFileSync('gateway/web/mic-worklet.js','utf8'),c);
 const p=new Processor();for(let i=0;i<rate;i+=128)p.process([[new Float32Array(Math.min(128,rate-i)).fill(.25)]]);
 assert.equal(messages.length,25);assert(messages.every(m=>m.length===320&&m.every(x=>Math.abs(x-.25)<.00001)));
}
function element(){return {disabled:false,checked:false,dataset:{},value:.7,events:{},addEventListener(n,f){this.events[n]=f;},setPointerCapture(){}};}
const nodes={},events={},calls=[];let pendingStart,busyOnce=true,captureNode,holdAudio=false,releaseAudio,rejectStart=null;
const get=id=>nodes[id]??=element();
const c={performance,document:{getElementById:get,addEventListener(){}},window:{setReceiveTxMuted(v){this.receiveMuted=v;},addEventListener(n,f){events[n]=f;}},status:{online:true,tx_enabled:true},selected:'B',busy:false,simulation:false,listening:false,paint(){c.window.updateMicTx?.();},$:get,clearTimeout,setTimeout,AbortController,AudioContext:class{constructor(){this.audioWorklet={addModule:async()=>{}};}createGain(){return {gain:{},connect(){}}}createMediaStreamSource(){return {connect(){}}}async resume(){}async close(){}},AudioWorkletNode:class{constructor(){this.port={};captureNode=this;}connect(){return {connect(){}}}},navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){},addEventListener(){}}]})}},fetch:async(url,o)=>{
 const body=JSON.parse(o.body);calls.push(body);
 if(body.action==='prepare'&&busyOnce){busyOnce=false;return {ok:false,json:async()=>({error:'电台忙，请稍后重试'})};}
 if(body.action==='audio'&&holdAudio)await new Promise(r=>releaseAudio=r);
 if(body.action==='start'){await new Promise(r=>pendingStart=r);if(rejectStart)return {ok:false,status:409,json:async()=>({error:rejectStart})};}
 return {ok:true,json:async()=>body.action==='prepare'?{rx_confirmed:true,expected:{band:'B',rx_hz:438100000,tx_hz:438100000,mode:'FM',power:'LOW',duplex:'OFF',offset:0},max_seconds:10}:{token:'test',max_seconds:10}};
}};
vm.createContext(c);vm.runInContext(fs.readFileSync('gateway/web/vox.js','utf8'),c);
vm.runInContext(fs.readFileSync('gateway/web/mic.js','utf8'),c);
(async()=>{
 assert.equal(get('pttHold').checked,false);
 get('pttHold').checked=true;get('pttHold').events.change();
 c.busy=true;
 const enabling=get('micEnable').events.click();
 await new Promise(setImmediate);
 assert.equal(calls.length,0,'prepare waits for current read instead of silently skipping');
 c.busy=false;
 await enabling;
 assert.equal(get('txReady').disabled,false,'confirmation unlocks after preparation');
 assert.equal(c.window.pauseRadioPolling(),true);assert(calls.every(x=>x.action==='prepare'),'mic enable only prepares, never starts');
 get('txReady').checked=true;await get('txReady').events.change();get('txReady').checked=true;await get('txReady').events.change();
 get('webPtt').events.click();await new Promise(setImmediate);
 assert.equal(get('webPtt').disabled,false,'release must remain available during start');
 get('webPtt').events.click();pendingStart();await new Promise(setImmediate);await new Promise(setImmediate);
 assert.deepEqual(calls.map(x=>x.action),['prepare','prepare','start','stop']);
 assert.equal(get('txReady').checked,true,'cancelled pending start retains unchanged confirmation');
 c.status={...c.status,tx_observation_epoch:c.window.nrlTxStatusEpoch?.(),tx:{phase:'idle',rx_confirmed:true}};c.window.updateMicTx();

 get('txReady').checked=true;await get('txReady').events.change();get('txReady').checked=true;await get('txReady').events.change();
 get('webPtt').events.click();await new Promise(setImmediate);pendingStart();await new Promise(setImmediate);
 events.blur();await new Promise(setImmediate);assert.equal(calls.at(-1).action,'start','visible hold mode tolerates browser chrome focus changes');
 const toggleCalls=calls.length;get('webPtt').events.pointerup({pointerId:9});await new Promise(setImmediate);assert.equal(calls.length,toggleCalls,'release must not stop hold mode');
 assert.equal(get('webPtt').textContent,'停止发射');
 assert.equal(get('webPtt').dataset.active,'true');
 assert.equal(c.window.receiveMuted,true,'receive playback muted during TX');
 c.btoa=x=>Buffer.from(x,'binary').toString('base64');
 holdAudio=true;
 const audioBefore=calls.filter(x=>x.action==='audio').length;
 captureNode.port.onmessage({data:new Float32Array(320).fill(.1)});
 // Each response takes 520 ms while capture continues at 40 ms per block.
 for(let round=0;round<8;round++){
  for(let i=0;i<13;i++)captureNode.port.onmessage({data:new Float32Array(320).fill(.1)});
  assert.equal(get('webPtt').dataset.active,'true','520 ms HTTP latency must not stop PTT');
  releaseAudio();for(let i=0;i<6;i++)await new Promise(setImmediate);
 }
 holdAudio=false;releaseAudio();
 for(let i=0;i<6;i++)await new Promise(setImmediate);
 const uploaded=calls.filter(x=>x.action==='audio').slice(audioBefore);
 assert.equal(uploaded.reduce((n,x)=>n+Buffer.from(x.pcm,'base64').length/2,0),105*320,'all captured samples arrive in order without loss');
 assert(uploaded.every(x=>Buffer.from(x.pcm,'base64').length<=12800));

 get('webPtt').events.click();await new Promise(setImmediate);
 assert.equal(calls.at(-1).action,'stop');assert.equal(get('webPtt').dataset.active,'false');
 assert(get('webPtt').textContent.includes('开始发射'));
 assert.equal(get('txReady').checked,true,'normal stop retains confirmation');
 assert.equal(get('webPtt').disabled,true,'wait for fresh RX confirmation before next call');
 c.status={...c.status,tx_observation_epoch:-1,tx:{phase:'idle',rx_confirmed:true}};c.window.updateMicTx();
 assert.equal(get('webPtt').disabled,true,'late status begun before stop cannot unlock RX');
 c.status={...c.status,tx_observation_epoch:c.window.nrlTxStatusEpoch?.(),tx:{phase:'rx_unconfirmed',rx_confirmed:false}};c.window.updateMicTx();
 assert.equal(get('webPtt').disabled,true,'unconfirmed RX blocks restart');
 assert.equal(get('txReady').checked,true,'RX failure blocks readiness but retains consent');
 get('txReady').checked=true;await get('txReady').events.change();
 get('txReady').checked=true;await get('txReady').events.change();
 assert.equal(get('webPtt').disabled,false,'verified re-prepare clears failed RX and wait latch');
 assert.equal(c.window.receiveMuted,false,'receive playback restored after confirmed RX');
 get('txStop').events.click();await new Promise(setImmediate);
 assert.equal(get('txReady').checked,true,'stop without parameter change retains confirmation');
 get('txReady').checked=true;await get('txReady').events.change();get('txReady').checked=true;await get('txReady').events.change();
 get('voxThreshold').value=-60;get('voxHang').value=50;
 get('webVox').checked=true;get('webVox').events.change();
 for(let i=0;i<4;i++)captureNode.port.onmessage({data:new Float32Array(320).fill(.1)});
 await new Promise(setImmediate);assert.equal(calls.at(-1).action,'start','VOX starts through existing PTT API');
 pendingStart();await new Promise(setImmediate);
 c.btoa=x=>Buffer.from(x,'binary').toString('base64');
 for(let i=0;i<2;i++){captureNode.port.onmessage({data:new Float32Array(320)});await new Promise(setImmediate);}
 assert.equal(calls.at(-1).action,'stop','VOX ends after silence');
 assert.equal(get('webVox').checked,true,'normal silence stop keeps VOX armed');
 c.status={...c.status,tx_observation_epoch:c.window.nrlTxStatusEpoch?.(),tx:{phase:'idle',rx_confirmed:true}};c.window.updateMicTx();
 events.blur();assert.equal(get('webVox').checked,false,'leaving page disarms even idle VOX');
 // Restore a prepared, confirmed idle session and exercise momentary controls.
 c.status={...c.status,tx_observation_epoch:c.window.nrlTxStatusEpoch?.(),tx:{phase:'idle',rx_confirmed:true}};c.window.updateMicTx();
 get('txReady').checked=true;await get('txReady').events.change();get('txReady').checked=true;await get('txReady').events.change();
 get('pttHold').checked=false;get('pttHold').events.change();
 const before=calls.length;get('webPtt').events.click();await new Promise(setImmediate);assert.equal(calls.length,before,'momentary click cannot latch TX');
 get('webPtt').events.pointerdown({button:0,pointerId:7,preventDefault(){}});await new Promise(setImmediate);
 assert.equal(calls.at(-1).action,'start');pendingStart();await new Promise(setImmediate);
 events.blur();await new Promise(setImmediate);assert.equal(calls.at(-1).action,'stop');assert.equal(get('txReady').checked,true,'momentary blur stops but preserves confirmed settings until RX');
 c.status={...c.status,tx_observation_epoch:c.window.nrlTxStatusEpoch?.(),tx:{phase:'idle',rx_confirmed:true}};c.window.updateMicTx();
 get('webPtt').events.keydown({code:'Space',repeat:false,preventDefault(){}});await new Promise(setImmediate);
 get('webPtt').events.keyup({code:'Space',preventDefault(){}});pendingStart();await new Promise(setImmediate);assert.equal(calls.at(-1).action,'stop','release during pending start stops late session');

 c.status={...c.status,tx_observation_epoch:c.window.nrlTxStatusEpoch(),tx:{phase:'idle',rx_confirmed:true}};c.window.updateMicTx();
 get('pttHold').checked=true;get('pttHold').events.change();
 rejectStart='设备离线';get('webPtt').events.click();await new Promise(setImmediate);pendingStart();await new Promise(setImmediate);
 assert.equal(get('txReady').checked,true,'definite start rejection preserves unchanged consent');
 rejectStart=null;
 c.status={...c.status,bands:{B:{read_at:1,frequency:438100000,mode:'FM',power:'LOW',duplex:'OFF',offset:6950000}}};c.window.updateMicTx();
 assert.equal(get('txReady').checked,true,'same-value refresh and inactive simplex offset retain consent');
 c.status={...c.status,bands:{B:{...c.status.bands.B,read_at:2,power:'HIGH'}}};c.window.updateMicTx();
 assert.equal(get('txReady').checked,false,'confirmed power change revokes consent');
 assert.equal(get('webPtt').disabled,true,'changed parameter requires renewed consent');
 c.status={...c.status,bands:{}};
 get('txReady').checked=true;await get('txReady').events.change();
 rejectStart='频率、模式或功率已变化，请重新准备';get('webPtt').events.click();await new Promise(setImmediate);pendingStart();await new Promise(setImmediate);
 assert.equal(get('txReady').checked,false,'fresh start snapshot mismatch revokes consent');
 assert.equal(get('webPtt').disabled,true);
 console.log('PASS transient rejection retains consent; actual snapshot/readback change revokes it');
 console.log('PASS default momentary, pointer release and keyboard cancellation');
 console.log('PASS VOX auto-start, silence stop, confirmation retention and blur disarm');
 console.log('PASS resampling, local mic, toggle start/stop and cancel during delayed start');
})().catch(e=>{console.error(e);process.exitCode=1;});
