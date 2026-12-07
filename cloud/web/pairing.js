'use strict';
(()=>{
 const nativeFetch=window.fetch.bind(window),client=crypto.randomUUID().replaceAll('-','');
 let csrf='',paired=false,owned=false,acquiring=false,leaseUntil=0,pairGeneration=0;
 const leaseValid=()=>owned&&performance.now()<leaseUntil;
 function loseLease(reason){const wasOwned=owned;owned=false;leaseUntil=0;if(wasOwned)window.nrlTxLeaseLost?.(reason);}
 function checkLease(){if(owned&&!leaseValid())loseLease('控制权续租超时');}
 window.nrlDevicePaired=()=>paired;
 const form=document.getElementById('devicePairForm'),status=document.getElementById('pairMessage');
 document.querySelector('.heading').appendChild(document.getElementById('cloudBar'));
 const headers=input=>{const h=new Headers(input||{});h.set('X-CSRF-Token',csrf);h.set('X-NRL-Client',client);return h;};
 const initialized=nativeFetch('/cloud/session').then(r=>r.json()).then(async s=>{paired=!!s.paired;csrf=s.csrf||'';form.hidden=paired;document.getElementById('cloudIdentity').textContent=paired?'设备已配对':'未配对 · 远程控制已锁定';if(paired)await acquire(true);}).catch(()=>{status.textContent='无法连接网关';});
 form.addEventListener('submit',async e=>{e.preventDefault();const button=form.querySelector('button');button.disabled=true;status.textContent='正在验证设备密钥…';const data=Object.fromEntries(new FormData(form));data.room_mode='follow';delete data.private_room;remember(data);form.elements.key.value='';try{const r=await nativeFetch('/cloud/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});data.key='';const s=await r.json();if(!r.ok)throw Error(s.error);location.reload();}catch(e){data.key='';status.textContent=e.message;}finally{button.disabled=false;}});
 function invalid(){pairGeneration++;paired=false;loseLease('配对已断开');window.invalidateTxConfirmation?.();form.hidden=false;document.getElementById('cloudIdentity').textContent='配对已失效';}
 async function acquire(refresh=false){
  checkLease();if(acquiring||!paired)return;
  acquiring=true;const gen=pairGeneration,began=performance.now(),controller=new AbortController();
  // Leave room for another renewal within the server's existing five-second lease.
  const timer=setTimeout(()=>controller.abort(),1500);let shouldRefresh=false;
  try{
   const r=await nativeFetch('/api/lease',{method:'POST',headers:headers({'Content-Type':'application/json'}),body:'{}',signal:controller.signal});
   const s=await r.json();if(gen!==pairGeneration||!paired)return;
   if(r.ok){leaseUntil=began+Math.min(5,Number(s.expires_in)||5)*1000;owned=true;checkLease();shouldRefresh=leaseValid()&&refresh;}
   else if(r.status===401)invalid();
   else if(r.status===403||r.status===409)loseLease(s.error||'控制权被拒绝');
   else checkLease();
   document.getElementById('cloudLease').textContent=leaseValid()?'已取得控制权':(s.error==='另一页面正在控制电台'?'等待原页面释放控制权 · 自动重试':s.error||'正在重试控制权');
  }catch(e){checkLease();}
  finally{clearTimeout(timer);acquiring=false;if(gen===pairGeneration)document.getElementById('cloudAcquire').hidden=leaseValid();}
  // CI-V reads must not hold the renewal guard: a slow radio read can exceed the lease.
  if(shouldRefresh&&!window.nrlTxActive?.()){
   void (async()=>{try{const read=await nativeFetch('/api/control',{method:'POST',headers:headers({'Content-Type':'application/json'}),body:JSON.stringify({action:'refresh'})});
    if(!read.ok&&gen===pairGeneration)document.getElementById('cloudLease').textContent='已取得控制权 · 读取失败，请重试';
   }catch{}})();
  }
 }
 window.fetch=async(input,options={})=>{await initialized;checkLease();if(!paired)return new Response(JSON.stringify({error:'请先使用设备密钥配对'}),{status:401,headers:{'Content-Type':'application/json'}});if((options.method||'GET').toUpperCase()==='POST'&&!leaseValid())return new Response(JSON.stringify({error:'请先获取控制权'}),{status:409,headers:{'Content-Type':'application/json'}});const r=await nativeFetch(input,{...options,headers:headers(options.headers)});if(r.status===401)invalid();return r;};
 document.getElementById('cloudAcquire').addEventListener('click',()=>acquire(true));
 setInterval(()=>{checkLease();if(paired&&!document.hidden)void acquire(!leaseValid());},1000);
 document.getElementById('cloudLogout').addEventListener('click',async()=>{invalid();document.getElementById('cloudAcquire').hidden=true;document.getElementById('cloudLogout').hidden=true;document.getElementById('cloudLease').textContent='控制权未获取';status.textContent='已断开，请重新配对设备';try{const r=await nativeFetch('/cloud/logout',{method:'POST',headers:headers({'Content-Type':'application/json'}),body:'{}'});if(!r.ok)throw Error('服务器未确认断开，请重试或刷新');}catch(e){status.textContent=e.message;document.getElementById('cloudLogout').hidden=false;}});
 window.addEventListener('pagehide',()=>{if(owned)void nativeFetch('/api/release',{method:'POST',headers:headers({'Content-Type':'application/json'}),body:'{}',keepalive:true});});
 const routeFields=['callsign','device_ssid','controller_ssid'];
 const remember=data=>{try{localStorage.setItem('nrl-pair-route',JSON.stringify(Object.fromEntries(routeFields.filter(k=>data[k]!==undefined).map(k=>[k,data[k]]))));}catch{}};
 try{const saved=JSON.parse(localStorage.getItem('nrl-pair-route')||'{}');for(const k of routeFields)if(saved[k]!==undefined&&form.elements[k])form.elements[k].value=saved[k];}catch{}
 for(const name of ['room_mode','private_room']){const field=form.elements[name];if(field)field.closest('label').remove();}
 window.nrlRoutingChanged=data=>{remember(data);location.reload();};
 document.querySelectorAll('.connection-fields input,.connection-fields select').forEach(e=>{e.disabled=!['conn_server_host'].includes(e.id);});
 const card=document.querySelector('.connection-card');if(card){card.querySelector('summary').textContent='服务器设置';card.querySelector('details .hint').textContent='填写 NRL 主站域名或公网 IP。房间由主站分配；盒子与控制端需使用相同服务器并位于同一房间。';}
 const save=document.getElementById('saveConnection');
 const fields=document.querySelector('.connection-fields');if(fields){fields.style.display='none';initialized.then(()=>{fields.style.display=paired?'':'none';if(save){save.disabled=!paired;save.textContent=paired?'保存服务器设置并重新配对':'请先在顶部配对设备';}});}
})();
