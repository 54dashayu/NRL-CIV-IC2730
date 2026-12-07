'use strict';
(()=>{
const el=id=>document.getElementById(id);
let preparing=false,pendingAudio=Promise.resolve(),audioQueue=[],uploadBegan=0,lastUploadRtt=0,txBegan=0;
window.flushUplinkRecording=()=>pendingAudio;
const voiceGate=new VoiceGate();
let voxArmed=false,voxCall=false;
function disarmVox(){voxArmed=false;voiceGate.reset();el('webVox').checked=false;}

let stream=null,ctx=null,node=null,plan=null,token=null,txRequested=false,starting=false,sending=false,seq=0,generation=0,awaitingRx=false,stopStatus=null;
let planIdentity=null,planReadAt=0,recoveryTimer=null,lastRecovery=0,confirmationRevision=0;
const planKey=p=>JSON.stringify(['band','rx_hz','tx_hz','mode','power','duplex','offset'].map(k=>p?.[k]??null));
function invalidateConfirmation(){confirmationRevision++;plan=null;planIdentity=null;el('txReady').checked=false;}
window.invalidateTxConfirmation=invalidateConfirmation;
window.nrlTxStatusEpoch=()=>generation;
window.nrlTxActive=()=>!!(txRequested||starting||token||awaitingRx);
window.nrlTxLeaseLost=reason=>{if(txRequested||starting||token)void stop(reason);};
const feedback=text=>el('txFeedback').textContent=text;
const txLog=message=>{if(typeof log==='function')log('PTT · '+message);};
async function request(action,extra={},keepalive=false){
 const until=Date.now()+5000;
 for(;;){
  if(action==='start'&&!txRequested)throw Error('已取消发射准备');
  const timeoutMs=action==='audio'?2500:15000;
  const began=Date.now(),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  let retry=false;
  try{
   const r=await fetch('/api/tx',{method:'POST',headers:{'Content-Type':'application/json','X-NRL-Panel':'1'},body:JSON.stringify({action,...extra}),signal:controller.signal,keepalive});
   const d=await r.json();
   if(r.ok){if(action==='audio'&&Date.now()-began>=500)txLog('音频请求延迟 '+(Date.now()-began)+' ms');return d;}
   // Retry only a definite pre-session rejection, never uncertain network failures.
   retry=(action==='prepare'||action==='start')&&d.error==='电台忙，请稍后重试'&&Date.now()<until;
   if(!retry){const e=Error(d.error||'上行请求失败');e.definite=r.status>=400&&r.status<500&&r.status!==408;throw e;}
   feedback('正在等待当前读取结束…');
  }catch(e){
   if(controller.signal.aborted)throw Error((action==='audio'?'音频上传':'控制请求')+'超时（'+timeoutMs+' ms），请检查网络延迟');
   throw e;
  }finally{clearTimeout(timer);}
  if(retry)await new Promise(resolve=>setTimeout(resolve,120));
 }
}
window.pauseRadioPolling=()=>!!(stream||starting||token);

function update(){
 const freshTx=status.tx_observation_epoch==null||status.tx_observation_epoch===generation;
 if(awaitingRx&&freshTx&&status!==stopStatus&&status.tx?.rx_confirmed===true&&!['sending','waiting_audio','stopping'].includes(status.tx?.phase)){awaitingRx=false;feedback('通话结束 · 可再次按 PTT');txLog('RX 已确认；发送 '+(status.tx?.packets??'—')+' 包；原因 '+(status.tx?.reason||'—'));}
 if(!token&&!starting&&freshTx&&status!==stopStatus&&status.tx?.phase==='rx_unconfirmed')awaitingRx=true;
 // Readiness can be unknown without revoking the user's confirmation.
 if(plan&&(simulation||(planIdentity&&status.identity&&status.identity!==planIdentity)))invalidateConfirmation();
 const v=status.bands?.[selected];
 if(plan&&v?.read_at>planReadAt){
  const changed=[['frequency','rx_hz'],['mode','mode'],['power','power'],['duplex','duplex'],['offset','offset']].some(([field,key])=>
   !(field==='offset'&&plan.duplex==='OFF')&&v[field]!=null&&plan[key]!=null&&v[field]!==plan[key]);
  if(changed){invalidateConfirmation();feedback('发射参数已变化，请重新读取并确认。');}
 }
 if(!awaitingRx&&recoveryTimer){clearTimeout(recoveryTimer);recoveryTimer=null;}
 if(awaitingRx&&status.tx?.phase==='rx_unconfirmed'&&stream&&plan&&!starting&&!token&&!preparing&&!busy&&!recoveryTimer){
  recoveryTimer=setTimeout(()=>{recoveryTimer=null;lastRecovery=Date.now();if(awaitingRx&&!starting&&!token)void prepare();},Math.max(1000,3000-(Date.now()-lastRecovery)));
  recoveryTimer.unref?.();
 }
 const occupied=token||starting||['sending','waiting_audio','stopping'].includes(status.tx?.phase);
 window.setReceiveTxMuted?.(!!occupied||awaitingRx);
 if(voxArmed&&(!stream||!plan||plan.band!==selected||!el('txReady').checked||!status.online||simulation))disarmVox();
 el('webVox').disabled=!voxArmed&&(!stream||!plan||!el('txReady').checked||!!occupied||awaitingRx);
 el('webVoxStatus').textContent=voxArmed?(awaitingRx?'VOX · 等待 RX 确认':occupied?'VOX · 发射中':'VOX · 等待说话'):'VOX · 关闭';
 el('webVoxStatus').dataset.transmitting=String(!!(voxArmed&&occupied&&!awaitingRx));
 if(plan&&plan.band!==selected){invalidateConfirmation();el('txPlan').textContent='操作段已变化，请重新读取发射参数。';}
 el('webPtt').disabled=!(txRequested||starting||token)&&(awaitingRx||preparing||!status.online||!stream||!plan||!el('txReady').checked||!status.tx_enabled||simulation||(!token&&(busy||occupied)));
 el('txReady').disabled=!!occupied||preparing||!stream;
 el('micEnable').disabled=!!occupied;
 el('micEnable').dataset.active=String(!!stream);
 el('micEnable').textContent=stream?'关闭麦克风':'开启麦克风';
 el('webPtt').dataset.active=String(!!token);
 const phase=awaitingRx?'stopping':token?'sending':starting?'starting':preparing?'preparing':stream?'ready':'idle';
 const badge=el('pttState');
 if(badge){badge.dataset.phase=phase;badge.textContent=({idle:'PTT · 待机',ready:'MIC · 已开启',preparing:'PTT · 读取参数',starting:'PTT · 请求中',sending:'上行音频 · 发送中',stopping:'PTT · 等待 RX 确认'})[phase];
 if(token)badge.title='音频会话已建立，不代表电台已确认 TX；请以机头为准。';
 else badge.title='';
 if(status.tx?.phase==='rx_unconfirmed'&&!occupied){badge.dataset.phase='error';badge.textContent='RX 未确认 · 检查电台';}
 else if(status.tx?.rx_confirmed===true&&!occupied&&!awaitingRx){badge.dataset.phase='idle';badge.textContent='RX · 已确认';}}

 el('webPtt').textContent=token?(el('pttHold').checked?'停止发射':'松开停止'):starting?'准备发射…':el('pttHold').checked?'开始发射':'按住发射';
 el('pttCaption').textContent=el('pttHold').checked?'点击开始 / 再点停止':'按住发射 / 松开停止';
 if(awaitingRx&&freshTx&&status!==stopStatus&&!occupied&&status.tx?.rx_confirmed===true){feedback('发送已结束，电台已读回 RX。');txLog('RX 已确认；发送 '+(status.tx?.packets??'—')+' 包；原因 '+(status.tx?.reason||'—'));awaitingRx=false;}
 if(!occupied&&status.tx?.phase==='rx_unconfirmed')feedback('RX 未确认，正在重读；参数确认已保留。若机头仍显示 TX，请先停止电台发射。');
}
window.updateMicTx=update;
el('txReady').addEventListener('change',async()=>{if(el('txReady').checked&&(!plan||awaitingRx)){el('txReady').checked=false;await prepare();if(plan)el('txReady').checked=true;}update();});
el('micEnable').addEventListener('click',async()=>{
 if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;await ctx?.close();ctx=null;node=null;el('micEnable').textContent='开启麦克风';el('micLevel').value=0;update();return;}
 try{
  stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:false}});
  ctx=new AudioContext();await ctx.audioWorklet.addModule('/mic-worklet.js');
  node=new AudioWorkletNode(ctx,'nrl-mic-capture');const mute=ctx.createGain();mute.gain.value=0;
  ctx.createMediaStreamSource(stream).connect(node);node.connect(mute).connect(ctx.destination);await ctx.resume();
  stream.getTracks().forEach(t=>t.addEventListener('ended',()=>{void stop('麦克风断开');feedback('麦克风已断开');}));
  node.port.onmessage=e=>{
   const samples=e.data;let peak=0;for(const n of samples)peak=Math.max(peak,Math.abs(n));el('micLevel').value=peak;
   if(voxArmed&&!starting&&!awaitingRx){
    const openDb=Number(el('voxThreshold').value),hangMs=Number(el('voxHang').value);
    if(!Number.isFinite(openDb)||openDb< -80||openDb> -10||!Number.isFinite(hangMs)||hangMs<50||hangMs>3000){disarmVox();if(voxCall)void stop('VOX 参数无效');update();return;}
    const decision=voiceGate.feed(samples,!!token,{openDb,closeDb:openDb-8,attackMs:160,hangMs});
    if(decision==='start'&&!el('webPtt').disabled){voxCall=true;void start();}
    else if(decision==='stop'&&voxCall){void stop('VOX 停说');}
   }
   if(!token||!txRequested)return;
   const bytes=new Uint8Array(samples.length*2),view=new DataView(bytes.buffer),gain=Number(el('micGain').value);
   samples.forEach((v,i)=>view.setInt16(i*2,Math.max(-32768,Math.min(32767,Math.round(v*gain*32767))),true));
   if(audioQueue.length>=40){feedback('音频上传跟不上采集，已停止发送');void stop('音频上传积压');return;}
   audioQueue.push({bytes,recordAt:performance.now()-samples.length/8,recordEpoch:window.duplexRecordingEpoch?.()});
   pumpAudio();
  };
  el('micEnable').textContent='关闭麦克风';feedback('MIC 已开启 · 尚未发射');await prepare();
 }catch(e){stream?.getTracks().forEach(t=>t.stop());stream=null;await ctx?.close();ctx=null;feedback('麦克风开启失败：'+e.message);}
 update();
});
async function prepare(){
 if(preparing)return;
 preparing=true;const prior=planKey(plan),confirmed=el('txReady').checked,revision=confirmationRevision;
 el('txPlan').textContent='正在等待读取发射参数…';update();
 const until=Date.now()+15000;
 let ownsBusy=false;
 try{
  while(busy){
   if(Date.now()>=until)throw Error('读取仍忙，请点击确认框重试读取');
   await new Promise(resolve=>setTimeout(resolve,120));
  }
  if(!stream)return;
  busy=true;ownsBusy=true;paint();
  const band=selected;
  const d=await request('prepare',{band});
  if(!stream||selected!==band||revision!==confirmationRevision)return;
  plan=d.expected;planIdentity=status.identity||null;planReadAt=status.bands?.[band]?.read_at||0;
  el('txReady').checked=confirmed&&prior===planKey(plan);
  if(d.rx_confirmed===true){awaitingRx=false;stopStatus=null;status={...status,tx_observation_epoch:generation,tx:{...status.tx,phase:'idle',rx_confirmed:true}};}
  el('txPlan').textContent=`${plan.band} 段 · TX ${(plan.tx_hz/1e6).toFixed(3)} MHz · ${plan.mode} · ${plan.power}`;
  feedback(el('txReady').checked?'参数未变化 · 已保留确认':'参数已读取，请勾选确认后发射。');
 }catch(e){el('txPlan').textContent='参数未就绪：'+e.message;feedback(e.message);}
 finally{if(ownsBusy)busy=false;preparing=false;paint();update();}
}

function pumpAudio(){
 if(sending||!token||!txRequested||!audioQueue.length)return;
 // Drain up to 800 ms per request so 500 ms mobile RTT can keep up.
 // The 1600 ms queue remains bounded; stop discards it immediately.
 const chunks=audioQueue.splice(0,20),current=token,gen=generation;
 let binary='';for(const chunk of chunks)for(const b of chunk.bytes)binary+=String.fromCharCode(b);
 sending=true;uploadBegan=performance.now();
 pendingAudio=request('audio',{token:current,seq:seq++,pcm:btoa(binary)}).then(()=>{
  if(generation===gen)lastUploadRtt=Math.round(performance.now()-uploadBegan);
  for(const chunk of chunks)window.recordUplinkAudio?.(chunk.bytes,chunk.recordAt,chunk.recordEpoch);
 }).catch(e=>{if(token===current&&generation===gen){feedback('音频已停止：'+e.message);void stop('音频请求失败：'+e.message);}}).finally(()=>{
  if(generation===gen){sending=false;pumpAudio();}
 });
}

async function start(){
 if(el('webPtt').disabled||starting||token)return;
 txLog('点击开始；等待会话建立');txRequested=true;starting=true;const gen=++generation;busy=true;paint();
 try{
  // Receive playback is temporarily muted by update(), preserving user intent.
  await ctx.resume();
  const d=await request('start',{band:selected,expected:plan,ready:el('txReady').checked});
  if(!txRequested||gen!==generation){stopStatus=status;awaitingRx=true;await request('stop',{token:d.token});return;}
  txLog('上行会话已建立；点击停止结束');token=d.token;seq=0;sending=false;audioQueue=[];txBegan=performance.now();lastUploadRtt=0;feedback('正在发送麦克风音频，再次点击停止。');
 }catch(e){
  if(gen===generation){
   txRequested=false;
   if(e.message.includes('已变化'))invalidateConfirmation();
   // A lost start response is ambiguous: never retry it or assume RX.
   if(!e.definite){stopStatus=status;awaitingRx=true;}
   txLog('开始失败：'+e.message+'；参数确认'+(el('txReady').checked?'保留':'待确认'));
   feedback('未开始或已停止：'+e.message);
  }
 }
 finally{starting=false;if(!token)busy=false;paint();update();}
}
async function stop(reason='点击停止'){
 if(txRequested||starting||token)txLog('停止：'+reason+'；停止音频上行'+(token?'；持续 '+Math.round(performance.now()-txBegan)+' ms，待上传 '+audioQueue.length*40+' ms，最近 RTT '+lastUploadRtt+' ms'+(sending?'，当前请求 '+Math.round(performance.now()-uploadBegan)+' ms':''):''));
 txRequested=false;generation++;const old=token;token=null;audioQueue=[];
 if(reason!=='VOX 停说')disarmVox();
 voxCall=false;voiceGate.reset();
 if(old){stopStatus=status;awaitingRx=true;feedback('已停止送音频，等待电台 RX 确认…');update();try{await request('stop',{token:old},true);}catch(e){feedback('停止请求未确认，断流保护将停止发送；请观察电台 TX。');}}
 if(!starting)busy=false;paint();update();
}
// Momentary is the default; capture keeps release reliable outside the button.
let heldPointer=null,heldKey=null;
function manualStart(){disarmVox();voxCall=false;void start();}
function releaseHold(){
 if(heldPointer===null&&heldKey===null)return;
 heldPointer=null;heldKey=null;
 if(txRequested||token||starting)void stop('松开 PTT');
}
el('webPtt').addEventListener('pointerdown',e=>{
 if(el('pttHold').checked||el('webPtt').disabled||e.button!==0||heldPointer!==null||heldKey!==null)return;
 e.preventDefault();heldPointer=e.pointerId;el('webPtt').setPointerCapture(e.pointerId);manualStart();
});
for(const event of ['pointerup','pointercancel','lostpointercapture'])el('webPtt').addEventListener(event,e=>{if(e.pointerId===heldPointer)releaseHold();});
el('webPtt').addEventListener('click',()=>{
 if(!el('pttHold').checked)return;
 disarmVox();voxCall=false;
 if(txRequested||token||starting)void stop();else void start();
});
el('webPtt').addEventListener('keydown',e=>{
 if(!['Space','Enter'].includes(e.code))return;
 if(el('pttHold').checked){if(e.repeat)e.preventDefault();return;}
 e.preventDefault();if(e.repeat||el('webPtt').disabled||heldKey!==null||heldPointer!==null)return;
 heldKey=e.code;manualStart();
});
el('webPtt').addEventListener('keyup',e=>{if(e.code===heldKey){e.preventDefault();releaseHold();}});
el('pttHold').addEventListener('change',()=>{releaseHold();if(txRequested||token||starting)void stop('切换 PTT 模式');update();});
window.addEventListener('pointerup',e=>{if(e.pointerId===heldPointer)releaseHold();});
window.addEventListener('keyup',e=>{if(e.code===heldKey)releaseHold();});
el('txStop').addEventListener('click',()=>void stop('紧急停止'));
window.addEventListener('blur',()=>{const stopOnBlur=!el('pttHold').checked||voxArmed||voxCall||document.hidden;heldPointer=null;heldKey=null;disarmVox();update();if(stopOnBlur&&(txRequested||token||starting))void stop('页面失焦');});
window.addEventListener('pagehide',()=>{disarmVox();if(txRequested||token||starting)void stop('页面离开');});
document.addEventListener('visibilitychange',()=>{if(document.hidden){disarmVox();update();}if(document.hidden&&(txRequested||token||starting))void stop('页面隐藏');});
el('voxThreshold').addEventListener('input',()=>{
 el('voxThresholdValue').textContent=el('voxThreshold').value+' dBFS';
 voiceGate.reset();
});
el('webVox').addEventListener('change',()=>{
 voxArmed=el('webVox').checked&&!el('webVox').disabled;voiceGate.reset();
 if(!voxArmed&&voxCall)void stop('关闭 VOX');
 update();
});
update();
})();
