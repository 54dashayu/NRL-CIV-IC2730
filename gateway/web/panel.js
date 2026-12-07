'use strict';
const $=id=>document.getElementById(id);
function setText(id,value){const el=$(id);if(el.textContent!==String(value))el.textContent=String(value);if(id==='connection'){el.dataset.online=String(value==='● 设备在线');el.title=String(value);el.setAttribute('aria-label',String(value));}}
function compactAudioCount(value,bytes=false){
 const n=Math.max(0,Number(value)||0),units=bytes?['B','KB','MB','GB','TB','PB']:['','K','M','B','T','P'];
 const i=Math.min(units.length-1,n>0?Math.floor(Math.log10(n)/3):0);
 return (i?(n/1000**i).toFixed(2):String(n))+(units[i]?' '+units[i]:'');
}
let status={}, busy=false, simulation=false, selected='B', lastRead=0;
let demo={A:{frequency:145000000,mode:'FM'},B:{frequency:430000000,mode:'FM'},main:'A'};
let formBand=null,formSourceBand=null;
let presetLoaded=false;
const loadedChannels={live:{A:null,B:null},demo:{A:null,B:null}};
function channelSnapshot(v){
 return JSON.stringify([v?.frequency??null,v?.mode??null]);
}
function lcdChannelName(band,v){
 const entries=loadedChannels[simulation?'demo':'live'];
 const key=!simulation&&status.identity?'nrl-channel:'+status.identity+':'+band:null;
 let entry=entries[band];
 if(!entry&&key){try{entry=JSON.parse(window.sessionStorage?.getItem(key)||'null');}catch{}entries[band]=entry;}
 if(!entry)return '服务器信道：未调用';
 // Partial/background reads may omit signaling or power. They do not change
 // which preset was called. Only a confirmed frequency/mode change clears it.
 if(Number.isFinite(v?.frequency)&&v?.mode&&v.mode!=='未知'&&channelSnapshot(v)!==entry.snapshot){
  entries[band]=null;if(key){try{window.sessionStorage?.removeItem(key);}catch{}}
  return '服务器信道：未调用';
 }
 if(key){try{window.sessionStorage?.setItem(key,JSON.stringify(entry));}catch{}}
 return '信道 '+String(entry.slot).padStart(2,'0')+' · '+entry.name;
}
let autoReadAt=0, backgroundReading=false;
function parameterSummary(v){
 if(!v)return "等待查询";
 const direction={OFF:"Simple","-":"DUP −","+":"DUP ＋"}[v.duplex]||"异频未知";
 const offset=Number.isFinite(v.offset)?(v.offset/1e6).toFixed(3)+" MHz":"未读取";
 const tone=v.tone_mode==='OFF'?"关闭":v.tone_mode||"未读取";
 const tones=v.tx_tone!=null?" · 发 "+v.tx_tone+" / 收 "+v.rx_tone+" Hz":"";
 const dtcs=v.dtcs?" · DTCS "+v.dtcs.code+" "+v.dtcs.polarity:"";
 return direction+" · 频差 "+offset+" · 亚音 "+tone+tones+dtcs;
}
function lcdSummary(v){
 if(!v)return '—';
 if(['AM','AM-N'].includes(v.mode))return '';
 const parts=[];
 parts.push(v.duplex==='OFF'?'SIMP':v.duplex==='-'?'DUP −':v.duplex==='+'?'DUP +':'DUP —');
 if(v.duplex!=='OFF'&&Number.isFinite(v.offset))parts.push((v.offset/1e6).toFixed(3)+' MHz');
 const tone=v.tone_mode||'—';parts.push(tone==='OFF'?'TONE OFF':tone);
 if(tone.includes('TONE')||tone.includes('TSQL')){
  if(v.tx_tone!=null)parts.push('T '+v.tx_tone+' Hz');
  if(v.rx_tone!=null&&tone.includes('TSQL'))parts.push('R '+v.rx_tone+' Hz');
 }
 if(tone.includes('DTCS')&&v.dtcs)parts.push(v.dtcs.code+' '+v.dtcs.polarity);

 if(v.power)parts.push(v.power);
 return parts.join(' · ');
}
let real={A:null,B:null}, realMain=null, initialReadAttempted=false, initialBandsRead=false;
let receiveGain=null,receiveTxMuted=false;
let context=null,listening=false,audioCursor=0,nextAudio=0,audioTimer=null;
function log(message){const el=$('log');el.textContent=(new Date().toLocaleTimeString()+' '+message+'\n'+el.textContent).slice(0,9000);}
function paint(){
  if(typeof window!=='undefined'&&window.paintKnobs)window.paintKnobs();
  paintMic();
  paintParameters();
  paintLevels();
  document.querySelectorAll('[data-dial-band]').forEach(b=>b.disabled=busy||!(simulation||(status.online&&status.control_enabled&&status.write_actions?.includes('frequency'))));
  for(const band of ['A','B']){
    // Unscoped MAIN replies must never be assigned to either physical side.
    const v=simulation?demo[band]:real[band];
    setText('freq'+band,v?(v.frequency/1e6).toFixed(3):'---.---');
    setText('details'+band,lcdSummary(v));
    setText('channel'+band,lcdChannelName(band,v));
    $('channel'+band).title=$('channel'+band).textContent;
    setText('mode'+band,v?v.mode:'—');
    $('mode'+band).title=v?.read_at?'该段快照：'+new Date(v.read_at*1000).toLocaleTimeString():'';
    setText('main'+band,simulation?band+(demo.main===band?' MAIN':''):band+(status.last_selected_main===band?' MAIN':''));
    $('main'+band).title='MAIN 依据网页最后成功切换；无法检测机头手动切换。A/B 为分别查询的快照。';
  }
  $('liveParameters').hidden=!realMain||['A','B'].includes(status.last_selected_main);
  setText('liveParameters',realMain&&!simulation?(realMain.frequency/1e6).toFixed(3)+' MHz · '+realMain.mode+' · '+parameterSummary(realMain):'等待实机查询');
  setText('readback',simulation?'DEMO':lastRead?'MAIN '+(realMain.frequency/1e6).toFixed(3)+' MHz · '+new Date(lastRead*1000).toLocaleTimeString():'WAIT');
  $('environment').disabled=busy; document.querySelectorAll('[data-target]').forEach(b=>{b.disabled=busy;b.setAttribute('aria-pressed',String(b.dataset.target===selected));});
  setText('targetLabel',selected);
  if(typeof window!=='undefined'&&window.updateMicTx)window.updateMicTx();
  $('step').disabled=busy||(!simulation&&!status.control_enabled);
  const enabled=simulation||(status.online&&status.control_enabled);
  document.querySelectorAll('[data-band],[data-setting],#setDtcs,#frequencyForm button,#up,#down').forEach(b=>b.disabled=busy||!enabled);
  document.querySelectorAll('[data-setting]').forEach(b=>{b.disabled=busy||!(simulation||(status.online&&status.write_actions?.includes(b.dataset.setting)));});

  setText('notice',simulation?'独立演示模式：所有操作只改变浏览器内的模拟数值，不发送网络控制命令。':!status.online?'离线':!status.control_enabled?(status.read_enabled?'只读实机模式：显示当前主波段的真实频率、模式；进入页面读取一次，重新打开页面可再次读取。改频、波段切换和 麦克风 PTT 在右侧单独准备后操作。':'设备已接入，频率和模式读取尚未开放。'):'实机控制：选择上方 A/B 会切换 MAIN 并读取该波段。模式、亚音、频差等参数设置后读回确认；麦克风 PTT 在右侧单独准备后操作。');
  $('notice').hidden=!simulation&&(!status.online||!!status.control_enabled);
}
let controlQueue=Promise.resolve();
function api(action,value){
 // Snapshot arguments before waiting; the user may continue editing the draft.
 const body=JSON.stringify({action,value});
 const run=async()=>{
  const until=Date.now()+15000;
  for(;;){
   const r=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json','X-NRL-Panel':'1'},body});
   const obj=await r.json();if(r.ok)return obj;
   // This exact rejection occurs before command_lock is acquired: no write ran.
   const notStarted=obj.error==='另一个命令正在等待电台应答';
   if(notStarted&&Date.now()<until){await new Promise(resolve=>setTimeout(resolve,250));continue;}
   const error=Error(obj.error||'请求失败');error.notStarted=notStarted;throw error;
  }
 };
 const result=controlQueue.then(run);
 controlQueue=result.catch(()=>{});
 return result;
}
async function act(action,value,background=false){
  if(busy)return;
  if(!background){busy=true;paint();}
  try{
    if(simulation){
      if(action==='main')demo.main=value;
      else if(action!=='refresh'&&action!=='refresh_both')demo[selected][action]=value;
      log('【演示】'+action+' '+JSON.stringify(value??''));
    }else{
      let result;
      if(action==='refresh')result=await api('refresh');
      else {
        const needed=(action==='main'||action==='refresh_both')?'main':action;
        if(!status.control_enabled||!status.write_actions?.includes(needed))throw Error('该操作尚未开放');
        result=await api(action==='main'?'read_band':action,action==='main'?value:action==='refresh_both'?selected:{band:selected,value});
      }
      if(action==='refresh'){
        realMain=result;lastRead=result.read_at||Date.now()/1000;
        if(['A','B'].includes(result.band)&&result.band_source==='last_confirmed_main')real[result.band]={...result};
      }
      else if(action==='refresh_both'){real.A=result.A;real.B=result.B;}
      else real[action==='main'?value:selected]=result;
      if(action==='main')fillParameters(result,value);
      if(action==='refresh_both')fillParameters(result[selected],selected);
      if(!background)log('电台真实应答 '+action+' '+JSON.stringify(result));
      return result;
    }
  }catch(e){log('失败：'+e.message);}
  finally{if(!background)busy=false;paint();}
}
$('environment').addEventListener('change',()=>{simulation=$('environment').value==='demo';paint();});
document.querySelectorAll('[data-band]').forEach(b=>b.addEventListener('click',()=>{act('main',selected);}));
$('frequencyForm').addEventListener('submit',e=>{e.preventDefault();void applySettings();});
document.querySelectorAll('[data-setting]').forEach(b=>b.addEventListener('click',()=>{let name=b.dataset.setting,value=$(name).value;if(name==='offset')value=Math.round(Number(value)*1e6);act(name,value);}));
function step(dir){const v=simulation?demo[selected]:real[selected];if(!v)return log('请先读取目标波段频率');const frequency=v.frequency+dir*Number($('step').value);if(frequency<118e6||frequency>550e6)return log('超出面板频率范围');act('frequency',frequency);}

async function initializeBands(restoreMain){
  if(busy||!['A','B'].includes(restoreMain))return;
  busy=true;autoReadAt=Date.now();paint();
  setText('targetFeedback','正在读取 A/B，完成后恢复 '+restoreMain+' MAIN…');
  try{
    const result=await api('refresh_both',restoreMain);
    if(!Number.isFinite(result.A?.frequency)||!Number.isFinite(result.B?.frequency)||result.final_main!==restoreMain)throw Error('双段读取或 MAIN 恢复未确认');
    real={A:result.A,B:result.B};realMain=result[restoreMain];lastRead=Date.now()/1000;
    status.last_selected_main=result.final_main;
    initialBandsRead=true;initialReadAttempted=true;
    $('initialMainPrompt').hidden=true;
    fillParameters(real[selected],selected);
    setText('targetFeedback','A/B 已读取，已恢复 '+restoreMain+' MAIN；操作目标仍为 '+selected+' 段。');
    log('首次 A/B 读取完成，恢复 '+restoreMain+' MAIN');
  }catch(e){log('双段初始化未完成：'+e.message);setText('targetFeedback','双段读取未完成：'+e.message);}
  finally{busy=false;paint();}
}
$('confirmInitialMain').addEventListener('click',()=>void initializeBands($('initialMain').value));
async function poll(){try{
  const txEpoch=window.nrlTxStatusEpoch?.();
  const r=await fetch('/api/status');if(!r.ok)throw Error('状态服务错误');status=await r.json();status.tx_observation_epoch=txEpoch;
  if(typeof window!=='undefined')window.paintConnection?.(status.connection);
  setText('room',status.room);setText('connection',status.online?'● 设备在线':'离线');
  setText('identity',status.identity);setText('deviceIp',status.device_ip);
  setText('controlState',status.control_enabled?'A/B 参数控制已开放 · 麦克风 PTT 需单独准备':status.read_enabled?'只读频率、模式 · 写控制关闭':'读取与写控制均关闭');
  setText('counts',Object.entries(status.counts).map(([k,v])=>'Type '+k+': '+v).join(' / ')||'尚未收到报文');
  setText('commandCount',status.commands_sent);
  setText('audioState',status.audio_active?'正在接收':'等待音频');
  setText('audioPackets',compactAudioCount(status.audio_packets));
  setText('audioBytes',compactAudioCount(status.audio_bytes,true));
  $('audioPackets').title=String(status.audio_packets??0)+' 包';
  $('audioBytes').title=String(status.audio_bytes??0)+' 字节';
  setText('rx',status.audio_active?'RX ●':'RX —');
  real=status.online?(status.bands||{A:null,B:null}):{A:null,B:null};
  if(status.online&&status.values&&Number.isFinite(status.values.frequency)){realMain=status.values;lastRead=status.values.read_at;}
  else {realMain=null;lastRead=0;}
  if(!status.online){initialReadAttempted=false;initialBandsRead=false;}
  paint();
  const interval=Number($('readInterval').value)||0;
  const micPollingPaused=typeof window!=='undefined'&&window.pauseRadioPolling?.();
  const needsBands=!initialBandsRead&&status.control_enabled&&status.write_actions?.includes('main');
  $('initialMainPrompt').hidden=true;
  if(!micPollingPaused&&!simulation&&!busy&&!backgroundReading&&status.online&&document.visibilityState!=='hidden'&&needsBands){
    if(Date.now()-autoReadAt>=3000)await initializeBands(['A','B'].includes(status.last_selected_main)?status.last_selected_main:selected);
  }
  else if(!micPollingPaused&&!simulation&&!busy&&!backgroundReading&&status.online&&status.read_enabled&&document.visibilityState!=='hidden'&&(!initialReadAttempted||(interval>0&&Date.now()-autoReadAt>=interval))){initialReadAttempted=true;autoReadAt=Date.now();backgroundReading=true;try{await act('refresh',undefined,true);}finally{backgroundReading=false;}}
}catch(e){status={};setText('connection','离线');paint();}
setTimeout(poll,1000);}
function paintListening(){
 $('listen').setAttribute('aria-pressed',String(listening));
 setText('listen',listening?(receiveTxMuted?'监听中 · 发射静音':'停止监听'):'开始监听');
}
if(typeof window!=='undefined')window.setReceiveTxMuted=muted=>{
 receiveTxMuted=!!muted;
 if(receiveGain)receiveGain.gain.value=receiveTxMuted?0:1;
 paintListening();
};
async function audioPoll(){
  if(!listening)return;
  try{const r=await fetch('/api/audio?after='+audioCursor);if(!r.ok)throw Error('音频服务错误');const data=await r.json();
    if(!listening)return;
    for(const f of (receiveTxMuted?[]:data.frames)){const bytes=Uint8Array.from(atob(f.pcm),c=>c.charCodeAt(0));const view=new DataView(bytes.buffer);const count=bytes.length/2;const buffer=context.createBuffer(1,count,8000),out=buffer.getChannelData(0);for(let i=0;i<count;i++)out[i]=view.getInt16(i*2,true)/32768;const source=context.createBufferSource();source.buffer=buffer;source.connect(receiveGain);if(nextAudio<context.currentTime||nextAudio>context.currentTime+2)nextAudio=context.currentTime+.1;source.start(nextAudio);nextAudio+=count/8000;}
    audioCursor=data.latest;
  }catch(e){log('音频：'+e.message);}
  if(listening)audioTimer=setTimeout(audioPoll,200);
}
$('listen').addEventListener('click',async()=>{
  if(listening){listening=false;paintListening();clearTimeout(audioTimer);await context.close();context=null;receiveGain=null;return;}
  try{context=new AudioContext();await context.resume();receiveGain=context.createGain();receiveGain.gain.value=receiveTxMuted?0:1;receiveGain.connect(context.destination);audioCursor=status.audio_packets||0;nextAudio=0;listening=true;paintListening();audioPoll();}catch(e){log('无法启动音频：'+e.message);}
});
poll();

// Hand microphone is a CI-V UI adapter; unsupported HM-207 keys never send frames.
function paintMic(){
  setText('micTargetLabel',selected);
  for(const [id,action] of [['micMain','main'],['micEnter','frequency'],['micUp','frequency'],['micDown','frequency']]){
    $(id).disabled=busy||!(simulation||(status.online&&status.control_enabled&&status.write_actions?.includes(action)));
  }
}
function micEdit(key){
  const el=$('micFrequency');
  if(key==='⌫')el.value=el.value.slice(0,-1);
  else if(/^[0-9.]$/.test(key)&&el.value.length<10&&!(key==='.'&&el.value.includes('.')))el.value+=key;
  setText('micFeedback','待设置到 '+selected+' 段；按 ENT 才会发送。');
}
async function micSubmit(){
  const text=$('micFrequency').value.trim();
  const hz=Math.round(Number(text)*1e6);
  if(!/^\d{3}(\.\d{1,6})?$/.test(text)||hz<118e6||hz>550e6||(!simulation&&hz%5000)){
    setText('micFeedback','请输入 118–550 MHz；实机当前仅支持 5 kHz 网格，例如 430.005。');return;
  }
  if(busy)return;
  if(!simulation&&!(status.online&&status.control_enabled&&status.write_actions?.includes('frequency'))){setText('micFeedback','设备离线或频率设置未开放。');return;}
  setText('micFeedback','已提交 '+selected+' 段 '+(hz/1e6).toFixed(3)+' MHz；结果请查看电台读回和操作记录。');
  await act('frequency',hz);
}
document.querySelectorAll('[data-mic-key]').forEach(b=>b.addEventListener('click',()=>micEdit(b.dataset.micKey)));
$('micClear').addEventListener('click',()=>{$('micFrequency').value='';setText('micFeedback','输入已清空，未发送指令。');});
$('micEnter').addEventListener('click',micSubmit);
$('micFrequency').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void micSubmit();}});
$('micMain').addEventListener('click',()=>selectTarget(selected==='A'?'B':'A'));
$('micUp').addEventListener('click',()=>step(1));
$('micDown').addEventListener('click',()=>step(-1));
paintMic();

document.querySelectorAll('[data-dial-band]').forEach(b=>b.addEventListener('click',()=>{
  step(Number(b.dataset.dir));
}));

function paintParameters(){
  const v=simulation?demo[selected]:real[selected];
  setText('parameterScope','目标 '+selected+' 段 · '+(simulation?'演示数据':v?.read_at?'读回于 '+new Date(v.read_at*1000).toLocaleTimeString():'请读取目标波段参数'));
  for(const name of ['mode','power','duplex','offset','tone_mode','tx_tone','rx_tone','dtcs']){
    const value=v?.[name];
    if(v&&!requiredSettings(v).includes(name)&&name!=='power'){$('read_'+name).textContent='不适用';continue;}
    $('read_'+name).textContent=value==null?(v?.parameter_errors?.[name]?'读取失败':'未读取'):name==='offset'?(value/1e6).toFixed(4)+' MHz':name==='dtcs'?value.code+' / TX-RX '+value.polarity:String(value);
  }
  $('readParameters').disabled=busy||!(simulation||(status.online&&status.control_enabled&&status.write_actions?.includes('main')));
  $('saveChannel').disabled=busy||simulation;
  $('loadChannel').disabled=busy||!$('channelList').value;
  setText('applyBand',selected);
  $('applySettings').disabled=busy||formBand!==selected||!(simulation||(status.online&&status.control_enabled));
}
$('readParameters').addEventListener('click',()=>act('main',selected));
function requiredSettings(v){
 const fields=['frequency','mode'];
 if(['AM','AM-N'].includes(v?.mode))return fields;
 fields.push('duplex','tone_mode');
 if(v?.duplex!=='OFF')fields.push('offset');
 const tone=v?.tone_mode||'';
 if(['TONE','TSQL','TSQL-R','TONE(T)/DTCS(R)','TONE(T)/TSQL(R)'].includes(tone))fields.push('tx_tone');
 if(['TSQL','TSQL-R','DTCS(T)/TSQL(R)','TONE(T)/TSQL(R)'].includes(tone))fields.push('rx_tone');
 if(tone.includes('DTCS'))fields.push('dtcs');
 return fields;
}
function fillParameters(v,band){
  formSourceBand=band;
  const names=requiredSettings(v);
  formBand=names.every(name=>v?.[name]!=null)?band:null;
  for(const name of ['mode','power','duplex','offset','tone_mode','tx_tone','rx_tone'])$(name).value=v?.[name]==null?'':name==='offset'?v[name]/1e6:v[name];
  if(['AM','AM-N'].includes(v?.mode)){$('duplex').value='OFF';$('tone_mode').value='OFF';}
  $('frequency').value=v?.frequency==null?'':v.frequency/1e6;
  $('dtcsCode').value=v?.dtcs?.code||'';$('dtcsPolarity').value=v?.dtcs?.polarity||'';
  setText('settingsFeedback',formBand?'已读取 '+band+' 段并自动填入；修改后点击应用全部设置。':'参数读取不完整，请重新读取后再应用。');
}
async function applySettings(feedbackId='settingsFeedback'){
  if(busy||formBand!==selected)return;
  if(presetLoaded&&!simulation&&!$('presetVfoConfirmed').checked){setText(feedbackId,'请先确认目标段处于 VFO，再应用预设。');return;}
  const band=selected;
  const settings=collectSettings();
  busy=true;paint();setText(feedbackId,backgroundReading?'正在等待当前读取结束，随后应用到 '+band+' 段…':'正在校验并应用到 '+band+' 段…');
  try{
    if(simulation){Object.assign(demo[band],settings);setText(feedbackId,'演示设置已更新，未发送电台指令。');return true;}
    const result=await api('apply_settings',{band,settings});
    if(!result.ok){formBand=null;setText(feedbackId,'未全部完成。已确认：'+(result.confirmed?.join('、')||'无')+'；失败或不一致：'+(result.failed||result.mismatched?.join('、'))+'。请重新读取；未自动回滚。');log(JSON.stringify(result));return;}
    real[band]=result.values;fillParameters(result.values,band);
    setText(feedbackId,'全部读回一致 · '+band+' 段 · 实际修改 '+result.confirmed.length+' 项。');log('统一设置完成 '+JSON.stringify(result));return true;
  }catch(e){if(e.notStarted){setText(feedbackId,'控制通道仍忙，本次未发送设置。表单已保留，请稍后重试。');}else{formBand=null;setText(feedbackId,'未确认设置结果：'+e.message+'。请重新读取。');}log('统一设置失败：'+e.message);}
  finally{busy=false;paint();}
}
$('applySettings').addEventListener('click',()=>applySettings());

function collectSettings(){
 const v={frequency:Math.round(Number($('frequency').value)*1e6),mode:$('mode').value,duplex:$('duplex').value,tone_mode:$('tone_mode').value};
 const fields=requiredSettings(v);
 for(const key of ['offset','tx_tone','rx_tone'])if(fields.includes(key))v[key]=$(key).value.trim()===''?null:Number($(key).value)*(key==='offset'?1e6:1);
 if(fields.includes('dtcs'))v.dtcs={code:$('dtcsCode').value.padStart(3,'0'),polarity:$('dtcsPolarity').value};
 if(!['AM','AM-N'].includes(v.mode)&&$('power').value)v.power=$('power').value;
 return v;
}

for(const id of ['frequency','mode','duplex','offset','tone_mode','tx_tone','rx_tone','dtcsCode','dtcsPolarity']){
 $(id).addEventListener('change',()=>{
  if(busy||formSourceBand!==selected)return;
  const v=collectSettings(),needed=requiredSettings(v).flatMap(k=>k==='dtcs'?['dtcsCode','dtcsPolarity']:[k]);
  formBand=needed.every(k=>$(k).value.trim()!=='')?selected:null;
  paintParameters();
 });
}

async function selectTarget(band){
  if(busy)return;selected=band;formBand=null;formSourceBand=null;presetLoaded=false;$('presetVfoConfirmed').checked=false;paint();
  setText('targetFeedback','操作目标 '+selected+' 段；正在读取…');
  const result=await act('main',selected);
  setText('targetFeedback',result?'已选择并读取 '+selected+' 段，面板和手咪共用此目标。':'操作目标 '+selected+' 段；读取未确认，请重试。');
}
document.querySelectorAll('[data-target]').forEach(b=>b.addEventListener('click',()=>selectTarget(b.dataset.target)));
let levelEditing=null;
function paintLevels(){
  const v=simulation?demo[selected]:real[selected];
  for(const name of ['volume','squelch']){
    const level=v?.[name],enabled=Number.isInteger(level)&&(simulation||(status.online&&status.write_actions?.includes(name)));
    $(name+'Slider').disabled=busy||!enabled;
    if(levelEditing!==name){$(name+'Slider').value=level??0;$(name+'Value').textContent=Number.isInteger(level)?String(level):'未读取';}
    document.querySelectorAll('[data-level="'+name+'"]').forEach(b=>b.disabled=busy||!enabled);
  }
}
async function setLevel(name,value){
  if(busy)return;levelEditing=null;
  const result=await act(name,Math.max(0,Math.min(255,value)));
  setText('levelFeedback',result?'已确认 '+selected+' 段 '+(name==='volume'?'VOL':'SQL')+' 已更新':'设置未确认，请重新读取。');
}
for(const name of ['volume','squelch']){
  $(name+'Slider').addEventListener('input',()=>{levelEditing=name;$(name+'Value').textContent=$(name+'Slider').value;});
  $(name+'Slider').addEventListener('change',()=>setLevel(name,Number($(name+'Slider').value)));
}
document.querySelectorAll('[data-level]').forEach(b=>b.addEventListener('click',()=>{
  const v=simulation?demo[selected]:real[selected];if(Number.isInteger(v?.[b.dataset.level]))void setLevel(b.dataset.level,v[b.dataset.level]+Number(b.dataset.delta));
}));
function channelDetails(v){
 return [(Number.isFinite(v.frequency)?(v.frequency/1e6).toFixed(3)+' MHz':'—'),v.mode||'—',lcdSummary(v)].filter(Boolean).join(' · ');
}
function channelSaveIssues(){
 const issues=[];
 if(formBand!==selected)issues.push('请先读取目标波段完整参数或载入已有信道');
 const slot=Number($('channelSlot').value);if(!Number.isInteger(slot)||slot<1||slot>99)issues.push('信道号须为 1–99');
 const name=$('channelName').value.trim();if(!name||name.length>40)issues.push('请填写 1–40 字的信道名称');
 const fields={frequency:'频率',mode:'模式',duplex:'异频方向',offset:'频差',tone_mode:'亚音模式',tx_tone:'发射亚音',rx_tone:'接收亚音',dtcsCode:'DTCS 代码',dtcsPolarity:'DTCS 极性'};
 const needed=requiredSettings({mode:$('mode').value,duplex:$('duplex').value,tone_mode:$('tone_mode').value}).flatMap(k=>k==='dtcs'?['dtcsCode','dtcsPolarity']:[k]);
 const missing=needed.filter(id=>!$(id).value.trim()).map(id=>fields[id]);
 if(missing.length)issues.push('缺少 '+missing.join('、'));
 for(const id of needed.filter(k=>['frequency','offset','tx_tone','rx_tone'].includes(k))){const input=$(id);if(input.value.trim()&&(!Number.isFinite(Number(input.value))||(input.checkValidity&&!input.checkValidity())))issues.push(fields[id]+'格式或范围不正确');}
 return issues;
}
let channelEntries=[];
async function refreshChannels(){
  try{const r=await fetch('/api/channels');if(!r.ok)throw Error(window.nrlDevicePaired?.()===false?'配对设备后显示已存信道':'信道读取失败');channelEntries=(await r.json()).channels;
    const list=$('channelList'),previous=list.value;
    list.replaceChildren();list.value=channelEntries.some(c=>String(c.slot)===previous)?previous:String(channelEntries[0]?.slot??'');
    for(const c of channelEntries){
      const row=document.createElement('button');row.type='button';row.className='channel-detail-row';row.dataset.slot=String(c.slot);
      row.setAttribute('aria-pressed',String(list.value===String(c.slot)));
      const title=document.createElement('strong');title.textContent=String(c.slot).padStart(2,'0')+' · '+c.name;
      const detail=document.createElement('span');detail.textContent=channelDetails(c.settings);row.title=title.textContent+'\n'+detail.textContent;
      row.appendChild(title);row.appendChild(detail);
      row.addEventListener('click',()=>{if(busy)return;setText('channelLoadFeedback','');list.value=String(c.slot);for(const other of list.children)other.setAttribute('aria-pressed',String(other===row));});
      list.appendChild(row);
    }
    if(!channelEntries.length){const empty=document.createElement('p');empty.textContent='暂无已存信道';list.appendChild(empty);}
    $('loadChannel').disabled=!channelEntries.length;
  }catch(e){setText('channelLoadFeedback',e.message);}
}
$('saveChannel').addEventListener('click',async()=>{
  const issues=channelSaveIssues();if(issues.length){setText('channelFeedback','无法保存：'+issues.join('；')+'。');return;}
  if(simulation){setText('channelFeedback','演示模式不写入服务器信道。');return;}
  try{const r=await fetch('/api/channels',{method:'POST',headers:{'Content-Type':'application/json','X-NRL-Panel':'1'},body:JSON.stringify({slot:Number($('channelSlot').value),name:$('channelName').value,settings:collectSettings()})});const obj=await r.json();if(!r.ok)throw Error(obj.error);
    await refreshChannels();setText('channelFeedback','已保存服务器预设信道 '+$('channelSlot').value+'，未写入电台内部存储。');
  }catch(e){setText('channelFeedback',e.message);}
});
$('loadChannel').addEventListener('click',async()=>{
  if(busy)return;
  if(!simulation&&!(status.online&&status.control_enabled)){setText('channelLoadFeedback','电台未连接或控制未开放，无法应用信道。');return;}
  if(!simulation&&!$('presetVfoConfirmed').checked){setText('channelLoadFeedback','请先在实体机头切到目标段 VFO，并勾选确认后载入。');return;}
  const c=channelEntries.find(c=>String(c.slot)===$('channelList').value);
  if(!c){setText('channelLoadFeedback','请先选择一个已存信道。');return;}
  fillParameters(c.settings,selected);presetLoaded=true;$('channelSlot').value=c.slot;$('channelName').value=c.name;
  if(formBand!==selected){setText('channelLoadFeedback','信道参数不完整，未写入电台。请补全参数后应用。');paint();return;}
  const band=selected,entries=loadedChannels[simulation?'demo':'live'];
  entries[band]=null;
  if(!simulation&&status.identity){try{window.sessionStorage?.removeItem('nrl-channel:'+status.identity+':'+band);}catch{}}
  if(await applySettings('channelLoadFeedback')){
    entries[band]={slot:c.slot,name:c.name,snapshot:channelSnapshot(simulation?demo[band]:real[band])};
  }
  paint();
});
$('presetVfoConfirmed').addEventListener('change',()=>{if(!busy)setText('channelLoadFeedback','');});
refreshChannels();

// Export the current visible log snapshot only; never issue radio commands.
$('copyLog').addEventListener('click',async()=>{
 const text=$('log').textContent;
 try{await navigator.clipboard.writeText(text);setText('logActionStatus','已复制当前记录');}
 catch(e){setText('logActionStatus','复制失败，请使用导出 TXT，或手动选中记录复制。');}
});
$('exportLog').addEventListener('click',()=>{
 let url;
 try{
  const text=$('log').textContent;
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  url=URL.createObjectURL(new Blob(['\ufeff',text],{type:'text/plain;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='IC-2730-log-'+stamp+'.txt';
  document.body.appendChild(link);link.click();link.remove();
  setText('logActionStatus','已发起 TXT 下载（当前记录）');
 }catch(e){setText('logActionStatus','导出失败，请重试或复制记录。');}
 finally{if(url)setTimeout(()=>URL.revokeObjectURL(url),10000);}
});

// Duplex recording: shared browser timeline, RX left and accepted TX right.
let recording=false,recordPreparing=false,recordTimer=null,recordGeneration=0,recordChunks=[],recordBytes=0,recordCursor=0,recordStart=0,recordEnd=null;
const RECORD_MAX_BYTES=128*1024*1024,RECORD_RATE=8000,RECORD_BLOCK=8000;
function recordingView(message){
 $('recordAudio').textContent=recording?'停止录音':recordBytes?'重新录音':'开始录音';
 $('recordAudio').disabled=recordPreparing;
 $('recordAudio').setAttribute('aria-pressed',String(recording));
 $('exportRecording').disabled=recording||recordPreparing||!recordBytes;
 const seconds=Math.floor(recordBytes/32000);
 setText('recordingStatus',message||((recording?'双向录音中':'双向已录制')+' · '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')+' · '+compactAudioCount(recordBytes,true)));
}
function reserveRecording(at){
 const samples=Math.max(0,Math.min(RECORD_MAX_BYTES/4,Math.floor((at-recordStart)*8)));
 recordBytes=Math.max(recordBytes,samples*4);
 return samples;
}
function addRecording(bytes,at,channel,epoch){
 if(epoch!==recordGeneration||(!recording&&recordEnd===null))return;
 let start=Math.round((at-recordStart)*8);
 const max=recordEnd===null?RECORD_MAX_BYTES/4:Math.min(RECORD_MAX_BYTES/4,Math.floor((recordEnd-recordStart)*8));
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 for(let j=0;j<bytes.length/2;j++){
  const pos=start+j;if(pos<0)continue;if(pos>=max)break;
  const block=Math.floor(pos/RECORD_BLOCK);
  const data=recordChunks[block]??(recordChunks[block]=new Int16Array(RECORD_BLOCK*2));
  data[(pos%RECORD_BLOCK)*2+channel]=view.getInt16(j*2,true);
  recordBytes=Math.max(recordBytes,(pos+1)*4);
 }
}
window.duplexRecordingEpoch=()=>recording?recordGeneration:null;
window.recordUplinkAudio=(bytes,at,epoch)=>{if(epoch!==null&&epoch!==undefined)addRecording(bytes,at,1,epoch);};
function stopRecording(message,at=performance.now()){
 recordEnd=at;reserveRecording(at);recordBytes=Math.min(recordBytes,Math.max(0,Math.floor((at-recordStart)*8))*4);
 recording=false;clearTimeout(recordTimer);recordingView(message);
}
async function recordPoll(generation){
 if(!recording||generation!==recordGeneration)return;
 try{
  const began=performance.now();
  const r=await fetch('/api/audio?after='+recordCursor);if(!r.ok)throw Error('接收连接中断');
  const data=await r.json();if(!recording||generation!==recordGeneration)return;
  const now=performance.now(),serverNow=(began+now)/2;
  for(const f of data.frames){
   if(f.id<=recordCursor)continue;
   const bytes=Uint8Array.from(atob(f.pcm),c=>c.charCodeAt(0));
   const at=Number.isFinite(f.age_ms)?serverNow-f.age_ms-bytes.length/16:now-bytes.length/16;
   addRecording(bytes,at,0,generation);recordCursor=f.id;
  }
  recordCursor=data.latest;reserveRecording(now);recordingView();
  if(recordBytes>=RECORD_MAX_BYTES){stopRecording('录音已达 128 MB，请导出后继续。');return;}
 }catch(e){if(generation===recordGeneration)stopRecording('录音已停止：'+e.message+'；已有音频可导出。');return;}
 if(recording&&generation===recordGeneration)recordTimer=setTimeout(()=>recordPoll(generation),200);
}
function recordingWavHeader(length){
 const b=new ArrayBuffer(44),v=new DataView(b);
 const text=(offset,s)=>{for(let i=0;i<s.length;i++)v.setUint8(offset+i,s.charCodeAt(i));};
 text(0,'RIFF');v.setUint32(4,36+length,true);text(8,'WAVE');text(12,'fmt ');
 v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,8000,true);v.setUint32(28,32000,true);v.setUint16(32,4,true);v.setUint16(34,16,true);text(36,'data');v.setUint32(40,length,true);return b;
}
function recordingParts(){
 const parts=[recordingWavHeader(recordBytes)];
 for(let offset=0;offset<recordBytes;offset+=RECORD_BLOCK*4){
  const length=Math.min(RECORD_BLOCK*4,recordBytes-offset),block=recordChunks[offset/(RECORD_BLOCK*4)];
  const bytes=new Uint8Array(length),view=new DataView(bytes.buffer);
  if(block)for(let i=0;i<length/2;i++)view.setInt16(i*2,block[i],true);
  parts.push(bytes);
 }
 return parts;
}
$('recordAudio').addEventListener('click',async()=>{
 if(recording){const end=performance.now();recordPreparing=true;recordingView();await recordPoll(recordGeneration);stopRecording(undefined,end);await window.flushUplinkRecording?.();recordPreparing=false;recordingView();return;}
 if(recordPreparing)return;
 if(recordBytes&&!window.confirm('重新录音将替换当前录音，请确认已导出需要保留的文件。'))return;
 recordPreparing=true;recordingView('正在准备双向录音…');
 try{
  const r=await fetch('/api/audio?after=0');if(!r.ok)throw Error('接收服务不可用');const d=await r.json();
  recordCursor=d.latest;recordChunks=[];recordBytes=0;recordStart=performance.now();recordEnd=null;recording=true;recordGeneration++;
  void recordPoll(recordGeneration);
 }catch(e){recordingView('无法开始录音：'+e.message);}
 finally{recordPreparing=false;if(recording)recordingView();else $('recordAudio').disabled=false;}
});
$('exportRecording').addEventListener('click',()=>{
 if(recording||!recordBytes)return;
 const url=URL.createObjectURL(new Blob(recordingParts(),{type:'audio/wav'}));
 const a=document.createElement('a');a.href=url;a.download='NRL-CIV-DUPLEX-'+new Date().toISOString().replace(/[:.]/g,'-')+'.wav';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
 recordingView('已发起双向 WAV 下载 · 左声道接收 / 右声道送话');
});
