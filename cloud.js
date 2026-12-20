/* Little Routes cloud mode — optional, isolated from legacy local storage. */
(() => {
'use strict';
const panel=document.getElementById('lrCloudPanel'), pill=document.getElementById('lrCloudPill');
const bridge=window.LRBridge;
const config=window.LR_FIREBASE_CONFIG;
const configOk=!!(config?.apiKey&&config?.projectId&&config?.appId);
const roles={owner:'관리자',editor:'공동 편집자',viewer:'열람자'};
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const copy=v=>JSON.parse(JSON.stringify(v));
const json=v=>JSON.stringify(v);
const equal=(a,b)=>JSON.stringify(a,sortedKeys(a,b))===JSON.stringify(b,sortedKeys(a,b));
function sortedKeys(...values){const keys=new Set();const visit=v=>{if(v&&typeof v==='object'){if(Array.isArray(v)){v.forEach(visit);return}for(const k of Object.keys(v)){keys.add(k);visit(v[k])}}};values.forEach(visit);return [...keys].sort();}
const idOk=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const validToken=v=>/^[a-f0-9]{32}$/.test(v||'');
let F,auth,db,user=null,trip=null,role=null,revision=0,base=null,local=null,remote=null;
let unsub=[],sending=false,applying=false,pending=false,conflict=false,timer=null,initialized=false,working=false,serverVerified=false,sessionGeneration=0;
let trips=[],members=[],history=[],invite='',message='',lastSync='',status='로컬 모드',currentInput='';
let invited=new URL(location.href).searchParams.get('invite')||'';
function dbdoc(...p){return F.doc(db,...p)}
function tripRef(id=trip){return dbdoc('nzTrips',id)}
function memberRef(id=trip,uid=user.uid){return dbdoc('nzTrips',id,'members',uid)}
function stateRef(id=trip){return dbdoc('nzTrips',id,'state','current')}
function indexRef(id=trip,uid=user.uid){return dbdoc('nzUsers',uid,'trips',id)}
function cacheKey(id=trip,uid=user?.uid){return 'lr_cloud_draft_v1:'+uid+':'+id}
function saveDraft(data=bridge.capture()){
  if(!trip||!user)return;
  try{localStorage.setItem(cacheKey(),json({revision,base,data,pending,conflict,lastSync}));}catch(e){status='기기 저장 공간 부족 · 백업 필요';message='동기화 전 데이터를 저장할 공간이 부족합니다. JSON 백업을 내려받아 주세요.';}
}
function readDraft(id){try{return JSON.parse(localStorage.getItem(cacheKey(id))||'null')}catch{return null}}
function cleanRows(rows,name){
  if(!Array.isArray(rows)||rows.length>1500)throw Error(name+' 형식 오류');
  const map=Object.create(null),order=[];
  for(const row of rows){
    if(!row||!idOk(row.id)||Object.hasOwn(map,row.id))throw Error(name+' ID가 잘못되었거나 중복됩니다.');
    map[row.id]=row;order.push(row.id);
  }
  return {map,order};
}
function encode(data){
  const a=cleanRows(data.activities,'일정'),b=cleanRows(data.bookings,'예약');
  if(!Array.isArray(data.cats)||!data.cats.length||!data.bookingSettings||!data.dayMemos)throw Error('여행 데이터 형식 오류');
  const payload={activityById:a.map,activityOrder:a.order,bookingById:b.map,bookingOrder:b.order,cats:data.cats,bookingSettings:data.bookingSettings,dayMemos:data.dayMemos};
  // Firestore documents have a 1 MiB maximum. Leave room for field overhead and history metadata.
  if(new TextEncoder().encode(json(payload)).length>650000)throw Error('공유 데이터가 너무 큽니다. 사진·첨부파일은 기기에 보관해 주세요.');
  return copy(payload);
}
function decode(p){
  function unpack(map,order){
    if(!map||!Array.isArray(order)||order.length!==Object.keys(map).length||new Set(order).size!==order.length)throw Error('공유 순서 검증 실패');
    return order.map(id=>{if(!idOk(id)||!Object.hasOwn(map,id)||map[id].id!==id)throw Error('공유 ID 검증 실패');return map[id]});
  }
  const data={activities:unpack(p.activityById,p.activityOrder),cats:p.cats,bookings:unpack(p.bookingById,p.bookingOrder),bookingSettings:p.bookingSettings,dayMemos:p.dayMemos};
  for(const a of data.activities)if(!/^\d{4}-\d{2}-\d{2}$/.test(a.date||'')||(a.start!==''&&!/^\d{2}:\d{2}$/.test(a.start||''))||!Number.isFinite(Number(a.duration)))throw Error('일정 날짜 또는 시간 형식 오류');
  if(!Array.isArray(data.cats)||!data.cats.length||data.cats.some(c=>typeof c.name!=='string'||!/^#[0-9a-f]{3,8}$/i.test(c.bg||'')))throw Error('카테고리 검증 실패');
  if(!data.bookingSettings||!Array.isArray(data.bookingSettings.methods)||!data.dayMemos||typeof data.dayMemos!=='object')throw Error('설정 형식 오류');
  return copy(data);
}
function download(data,name){
  const u=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),30000);
}
function badge(s){status=s;paint()}
function paint(){
  pill.textContent='☁ '+status;
  document.body.classList.toggle('lr-shared',!!trip);
  document.body.classList.toggle('lr-viewer',!!trip&&!canMutate());
  const memo=$('memoText');if(memo)memo.readOnly=!!trip&&!canMutate();
  const active=document.activeElement;
  const formFields=['lrEmail','lrPass','lrCode','lrTripName','lrInviteRole'];
  if(active&&formFields.includes(active.id))return;
  const values={};for(const id of formFields){if($(id))values[id]=$(id).value}
  let html='<div class="lr-line"><h3>☁ 여행 공유 및 동기화</h3><span class="lr-tag">'+esc(status)+'</span></div>';
  const actions=(...buttons)=>'<div class="lr-actions">'+buttons.join('')+'</div>';
  const btn=(label,action,css='')=>'<button type="button" class="'+css+'" data-lr-action="'+action+'" '+(working?'disabled':'')+'>'+esc(label)+'</button>';
  if(!configOk){html+='<p>Firebase 연결을 기다리고 있어요. 기존 일정은 그대로 기기에 저장되며, 여행 정보가 외부로 전송되지 않습니다.</p><p class="lr-warn">관리자가 Firebase 프로젝트의 이메일 로그인과 Firestore 보안 규칙을 설정한 후 공유 기능을 사용할 수 있습니다.</p>';}
  else if(!initialized){html+='<p>Firebase 연결을 확인하고 있습니다. 로컬 일정은 계속 사용할 수 있어요.</p>'+actions(btn('다시 연결','init'));}
  else if(!user){html+='<p>같은 계정으로 iPhone·iPad에서 사용할 수 있어요. 초대받은 일행은 개인 계정을 등록하세요.</p><label for="lrEmail">이메일</label><input id="lrEmail" type="email" autocomplete="email"><label for="lrPass">비밀번호</label><input id="lrPass" type="password" autocomplete="current-password" placeholder="6자 이상">'+actions(btn('로그인','login','lr-blue'),btn('계정 만들기','signup'),btn('비밀번호 재설정','resetPassword')); if(invited)html+='<p class="lr-warn">초대 링크가 열렸어요. 로그인 후 여행에 참여할 수 있습니다.</p>';}
  else{
    html+='<p>'+esc(user.email||user.uid)+' · '+(trip?esc(roles[role]||'권한 확인 중'):'로그인됨')+'</p>';
    if(trip){
      html+='<p>일정 · 이동 카드 · 예약 관리 · 날짜별 메모 및 설정을 공유합니다. 첨부파일 원본은 기기에서만 보관됩니다.</p><div class="lr-last">'+(lastSync?'최근 동기화 '+esc(lastSync)+' · ':'')+'버전 '+revision+'</div>';
      if(conflict)html+='<p class="lr-warn">다른 기기에서 먼저 변경했거나 권한이 바뀌었습니다. 내 변경은 기기에 보관했어요. JSON 백업을 저장한 후 최신 데이터를 불러오세요.</p>'+actions(btn('내 변경 백업','draft'),btn('최신 데이터 불러오기','resolve','lr-blue'));
      else html+=actions(btn('지금 동기화','sync'),btn('공유 일정 JSON 백업','draft'),btn('로컬 모드로 전환','leave'));
      if(role==='owner'){
        html+='<div class="lr-section"><b>여행 멤버</b><p>초대 링크는 한 번만 사용할 수 있고 7일 후 만료됩니다.</p><label for="lrInviteRole">초대 권한</label><select id="lrInviteRole"><option value="viewer">열람자</option><option value="editor">공동 편집자</option></select>'+actions(btn('초대 링크 만들기','invite','lr-blue'));
        if(invite)html+='<p class="lr-invite">'+esc(invite)+'</p>'+actions(btn('초대 링크 복사','copyInvite'),btn('이 초대 취소','revokeInvite'));
        html+=members.map(m=>'<div class="lr-member"><div class="lr-line"><span>'+esc(m.email||m.id)+'</span><b>'+esc(roles[m.role]||m.role)+'</b></div>'+(m.role==='owner'?'':actions(btn(m.role==='editor'?'열람자로 변경':'편집자로 변경','role:'+m.id+':'+(m.role==='editor'?'viewer':'editor')),btn('멤버 제외','remove:'+m.id,'lr-danger')))+'</div>').join('')+'</div>';
      }
      if(role==='owner'||role==='editor'){
        html+='<div class="lr-section"><b>변경 이력</b>'+actions(btn('최근 변경 확인','history'))+history.map(h=>'<div class="lr-member">v'+h.version+' · '+esc(h.editorEmail||h.editor)+' · '+esc(h.at||'')+(role==='owner'?actions(btn('이 버전 JSON 백업','historyDownload:'+h.version)):'')+'</div>').join('')+'</div>';
      }
    } else {
      html+='<div class="lr-section"><b>내 여행</b>'+trips.map(t=>actions(btn(t.name||'2027 NZ','open:'+t.id,'lr-blue'))).join('')+actions(btn('여행 목록 새로고침','list'))+'</div><div class="lr-section"><b>새 공유 여행 만들기</b><p>현재 이 기기의 일정·예약·메모를 최초 공유 데이터로 저장합니다. 기존 로컬 데이터는 그대로 남습니다.</p><input id="lrTripName" placeholder="2027 NZ" maxlength="80">'+actions(btn('현재 일정으로 공유 시작','create','lr-blue'))+'</div><div class="lr-section"><b>여행에 참여하기</b><label for="lrCode">초대 코드 또는 링크</label><input id="lrCode" placeholder="초대 링크를 붙여넣으세요" autocomplete="off">'+actions(btn('참여','join','lr-blue'))+'</div>';
    }
    html+=actions(btn('로그아웃','logout'));
  }
  if(message)html+='<p role="status" class="lr-warn">'+esc(message)+'</p>';
  panel.innerHTML=html;
  for(const id of formFields){if($(id)&&values[id]!==undefined)$(id).value=values[id]}
  if($('lrCode')&&!$('lrCode').value&&invited)$('lrCode').value=invited;
}
function canMutate(admin=false){return !trip||(!applying&&!conflict&&!!role&&(admin?role==='owner':role==='owner'||role==='editor'))}
function apply(data){applying=true;try{bridge.apply(data,true)}finally{applying=false}paint()}
function detach(){for(const stop of unsub)stop();unsub=[];sessionGeneration++;clearTimeout(timer);timer=null;remote=null;members=[];history=[];invite=''}
function leaveLocal(){
  if(trip&&pending)saveDraft();
  detach();trip=null;role=null;revision=0;base=null;pending=false;conflict=false;sending=false;serverVerified=false;lastSync='';status='로컬 모드';
  if(local){applying=true;try{bridge.apply(local,false)}finally{applying=false};local=null}
  paint();
}
function changed(){
  if(!trip||applying||!canMutate())return;
  // Save a crash-recovery copy immediately; network writes remain debounced.
  const current=bridge.capture();
  if(!sending&&equal(current,base)){pending=false;saveDraft(current);return;}
  pending=true;saveDraft(current);
  clearTimeout(timer);
  timer=setTimeout(()=>{if(!trip||applying||!canMutate())return;
    const data=bridge.capture();
    if(equal(data,base)&&!sending){pending=false;saveDraft(data);return;}
    pending=true;saveDraft(data);badge(navigator.onLine?'동기화 대기':'오프라인 · 저장됨');sync();
  },350);
}
async function refreshTrips(){
  if(!user||!db)return;
  const res=await F.getDocs(F.collection(db,'nzUsers',user.uid,'trips'));
  trips=res.docs.map(d=>({id:d.id,...d.data()}));paint();
}
async function init(){
  if(!configOk||initialized||working)return;
  working=true;message='';paint();
  try{
    const ver='https://www.gstatic.com/firebasejs/13.5.1/';
    const [app,A,D]=await Promise.all([import(ver+'firebase-app.js'),import(ver+'firebase-auth.js'),import(ver+'firebase-firestore.js')]);
    F={...A,...D};const fb=app.initializeApp(config,'little-routes-nz');
    auth=A.getAuth(fb);db=D.getFirestore(fb);
    await A.setPersistence(auth,A.browserLocalPersistence);
    initialized=true;
    A.onAuthStateChanged(auth,async u=>{
      if(user?.uid!==u?.uid&&trip)leaveLocal();user=u;trips=[];message='';paint();
      if(u){try{await refreshTrips()}catch(e){message='여행 목록 확인 실패: '+errText(e);paint()}
        const remembered=localStorage.getItem('lr_cloud_last_trip:'+u.uid);
        if(remembered&&validToken(remembered)&&!invited)try{await openTrip(remembered,true)}catch(e){message='여행을 열 수 없습니다: '+errText(e);paint()}
      }
    });
  }catch(e){message='Firebase 연결 실패: '+errText(e);initialized=false;}
  finally{working=false;paint()}
}
function errText(e){const labels={'permission-denied':'접근 권한이 없거나 Firestore 보안 규칙이 적용되지 않았어요.','auth/invalid-credential':'이메일 또는 비밀번호가 올바르지 않아요.','auth/email-already-in-use':'이미 등록된 이메일이에요.','auth/weak-password':'비밀번호는 6자 이상이어야 해요.','auth/network-request-failed':'인터넷 연결을 확인해 주세요.','auth/operation-not-allowed':'Firebase 콘솔에서 이메일/비밀번호 로그인을 켜 주세요.','unavailable':'인터넷 연결을 확인해 주세요.'};return labels[e?.code]||e?.message||String(e)}
async function createTrip(name){
  if(!confirm('현재 일정과 예약·결제 정보, 메모를 Firebase에 저장할까요? 가입한 여행 멤버가 볼 수 있어요. 첨부파일 원본은 전송하지 않습니다.'))return;
  const data=bridge.capture(),payload=encode(data),id=token(),stamp=F.serverTimestamp();
  const batch=F.writeBatch(db);
  batch.set(tripRef(id),{name:name||'2027 NZ',ownerUid:user.uid,createdAt:stamp});
  batch.set(memberRef(id),{role:'owner',email:user.email||'',joinedAt:stamp});
  batch.set(indexRef(id),{name:name||'2027 NZ'});
  batch.set(stateRef(id),{payload,version:1,editor:user.uid,editorEmail:user.email||'',updatedAt:stamp});
  await batch.commit();await refreshTrips();await openTrip(id);
}
async function joinTrip(value){
  let code=value.trim();try{const u=new URL(code);code=u.searchParams.get('invite')||''}catch{}
  const [id,secret,...rest]=code.split('.');
  if(rest.length||!validToken(id)||!validToken(secret))throw Error('초대 링크 또는 코드를 다시 확인해 주세요.');
  if(!confirm('공유 여행에 참여할까요? 기존 로컬 일정은 유지되며 공유 일정으로 전환합니다.'))return;
  const ref=dbdoc('nzTrips',id,'invites',secret);
  await F.runTransaction(db,async tx=>{
    const [i,m]=await Promise.all([tx.get(ref),tx.get(memberRef(id))]);
    if(m.exists()){tx.set(indexRef(id),{name:'2027 NZ'});return;}
    if(!i.exists())throw Error('초대 링크가 없거나 만료됐습니다.');
    const d=i.data();if(d.usedBy||d.expiresAt.toMillis()<Date.now())throw Error('이미 사용되었거나 만료된 초대입니다.');
    tx.update(ref,{usedBy:user.uid,usedAt:F.serverTimestamp()});
    tx.set(memberRef(id),{role:d.role,email:user.email||'',joinedAt:F.serverTimestamp(),invite:secret});
    tx.set(indexRef(id),{name:d.tripName||'2027 NZ'});
  });
  invited='';const url=new URL(location.href);url.searchParams.delete('invite');historyReplace(url);
  await refreshTrips();await openTrip(id);
}
function historyReplace(url){window.history.replaceState(null,'',url)}
async function openTrip(id,auto=false){
  if(!user||!validToken(id))throw Error('여행 ID 오류');
  if(trip===id)return;
  if(trip)leaveLocal();
  const generation=sessionGeneration;let m,s;
  const cached=readDraft(id);
  try{[m,s]=await Promise.all([F.getDocFromServer(memberRef(id)),F.getDocFromServer(stateRef(id))]);}
  catch(e){
    // A previously opened trip can be read offline. Offline edits are retained but never overwrite a remote revision.
    if(!auto||!cached?.base||!cached?.data||navigator.onLine)throw e;
    local=bridge.capture();trip=id;role='viewer';revision=cached.revision||0;base=cached.base;pending=!!cached.pending;conflict=!!cached.conflict;lastSync=cached.lastSync||'';
    apply(cached.data);badge('오프라인 · 저장본');attachListeners(id);return;
  }
  if(generation!==sessionGeneration||!user)return;
  if(!m.exists()||!s.exists())throw Error('이 여행에 대한 접근 권한이 없습니다.');
  const d=s.data(),data=decode(d.payload);
  local=bridge.capture();trip=id;role=m.data().role;revision=d.version;base=data;serverVerified=true;lastSync=new Date().toLocaleString('ko-KR');
  if(cached?.pending&&['owner','editor'].includes(role)){
    pending=true;conflict=cached.revision!==d.version||cached.conflict;
    revision=cached.revision;base=cached.base;remote=d;apply(cached.data);
  }else{pending=false;conflict=false;apply(data)}
  localStorage.setItem('lr_cloud_last_trip:'+user.uid,id);saveDraft();
  badge(conflict?'충돌 확인 필요':pending?'동기화 대기':'동기화 완료');attachListeners(id);if(pending&&!conflict)sync();
}
function attachListeners(id){
  const gen=sessionGeneration;
  unsub.push(F.onSnapshot(memberRef(id),snap=>{
    if(gen!==sessionGeneration)return;
    if(!snap.exists()){message='여행 멤버 권한이 종료되었습니다. 저장된 변경은 기기에 보존됩니다.';leaveLocal();return}
    role=snap.data().role;paint();if(role==='owner')loadMembers();
  },e=>{if(gen===sessionGeneration){message=errText(e);role='viewer';paint()}}));
  unsub.push(F.onSnapshot(stateRef(id),{includeMetadataChanges:true},snap=>{
    if(gen!==sessionGeneration||!snap.exists()||snap.metadata.hasPendingWrites)return;
    const d=snap.data();if(snap.metadata.fromCache&&!serverVerified)return;
    if(!snap.metadata.fromCache){serverVerified=true;lastSync=new Date().toLocaleString('ko-KR')}
    if(sending)return;
    if(d.version===revision){badge(pending?'동기화 대기':snap.metadata.fromCache?'오프라인 · 저장본':'동기화 완료');return;}
    remote=d;
    if(pending||conflict||bridge.busy()||!equal(bridge.capture(),base)){
      conflict=true;pending=true;saveDraft();badge('충돌 확인 필요');return;
    }
    try{base=decode(d.payload);revision=d.version;apply(base);saveDraft();badge('동기화 완료')}catch(e){message=errText(e);badge('데이터 검증 실패')}
  },e=>{if(gen===sessionGeneration){message=errText(e);badge('권한 또는 연결 오류')}}));
}
async function sync(){
  if(!trip||!user||!canMutate()||sending||!navigator.onLine||bridge.busy())return;
  const data=bridge.capture();if(equal(data,base)){pending=false;saveDraft();badge('동기화 완료');return}
  pending=true;saveDraft(data);sending=true;badge('동기화 중');
  const gen=sessionGeneration,id=trip,expected=revision;
  try{
    const payload=encode(data);
    await F.runTransaction(db,async tx=>{
      const current=await tx.get(stateRef(id));if(!current.exists()||current.data().version!==expected){const e=Error('REVISION_CONFLICT');e.current=current.data();throw e;}
      const old=current.data();
      tx.set(dbdoc('nzTrips',id,'history',String(expected)),old);
      tx.set(stateRef(id),{payload,version:expected+1,editor:user.uid,editorEmail:user.email||'',updatedAt:F.serverTimestamp()});
    });
    if(gen!==sessionGeneration)return;
    revision=expected+1;base=data;lastSync=new Date().toLocaleString('ko-KR');pending=!equal(bridge.capture(),data);message='';saveDraft();badge(pending?'동기화 대기':'동기화 완료');
  }catch(e){
    if(gen!==sessionGeneration)return;
    if(e.message==='REVISION_CONFLICT'){remote=e.current;conflict=true;message='다른 기기에서 먼저 저장했어요. 내 변경을 백업 후 최신 버전을 불러오세요.';badge('충돌 확인 필요')}
    else{message=errText(e);badge(navigator.onLine?'동기화 실패':'오프라인 · 저장됨')}
    saveDraft();
  }finally{if(gen===sessionGeneration){sending=false;paint();if(pending&&!conflict&&!message)changed()}}
}
async function loadMembers(){
  if(!trip||role!=='owner')return;
  try{const s=await F.getDocs(F.collection(db,'nzTrips',trip,'members'));members=s.docs.map(d=>({id:d.id,...d.data()}));paint()}catch(e){message=errText(e);paint()}
}
async function createInvite(r){
  if(role!=='owner'||!['viewer','editor'].includes(r))throw Error('관리자만 초대할 수 있습니다.');
  const secret=token(),d=await F.getDoc(tripRef());
  await F.setDoc(dbdoc('nzTrips',trip,'invites',secret),{role:r,tripName:d.data().name,createdAt:F.serverTimestamp(),expiresAt:F.Timestamp.fromMillis(Date.now()+7*86400000-60000),usedBy:''});
  const url=new URL(location.pathname,location.origin);url.searchParams.set('invite',trip+'.'+secret);invite=url.href;paint();
}
async function loadHistory(){
 const q=F.query(F.collection(db,'nzTrips',trip,'history'),F.orderBy('version','desc'),F.limit(15));const s=await F.getDocs(q);
 history=s.docs.map(d=>{let a=d.data();return {...a,at:a.updatedAt?.toDate().toLocaleString('ko-KR')||''}});paint();
}
async function action(a){
  if(working)return;
  const email=$('lrEmail')?.value.trim(),pass=$('lrPass')?.value,code=$('lrCode')?.value||invited,tripName=$('lrTripName')?.value.trim(),inviteRole=$('lrInviteRole')?.value;
  message='';
  if(a==='init'){init();return}
  if(a==='sync'){sync();return}
  working=true;paint();
  try{
    if(a==='login')await F.signInWithEmailAndPassword(auth,email,pass);
    else if(a==='signup')await F.createUserWithEmailAndPassword(auth,email,pass);
    else if(a==='resetPassword'){if(!email)throw Error('이메일을 입력해 주세요.');await F.sendPasswordResetEmail(auth,email);message='비밀번호 재설정 이메일을 보냈어요.'}
    else if(a==='list')await refreshTrips();
    else if(a==='create')await createTrip(tripName);
    else if(a==='join')await joinTrip(code);
    else if(a.startsWith('open:'))await openTrip(a.slice(5));
    else if(a==='leave'||a==='logout'){
      if(trip&&(pending||bridge.busy())&&!confirm('동기화되지 않은 변경은 기기에 임시 보관됩니다. 로컬 모드로 전환할까요?'))return;
      if(user)localStorage.removeItem('lr_cloud_last_trip:'+user.uid);
      leaveLocal();if(a==='logout')await F.signOut(auth);
    }else if(a==='invite')await createInvite(inviteRole);
    else if(a==='copyInvite'){await navigator.clipboard.writeText(invite);message='초대 링크를 복사했어요.'}
    else if(a==='revokeInvite'){const secret=new URL(invite).searchParams.get('invite').split('.')[1];await F.deleteDoc(dbdoc('nzTrips',trip,'invites',secret));invite='';message='초대를 취소했어요.'}
    else if(a.startsWith('role:')){
      const [,uid,newRole]=a.split(':');if(role!=='owner'||uid===user.uid)throw Error('권한 오류');
      if(confirm('이 멤버의 권한을 '+roles[newRole]+'로 변경할까요?')){await F.updateDoc(memberRef(trip,uid),{role:newRole});await loadMembers()}
    }else if(a.startsWith('remove:')){
      const uid=a.slice(7);if(role!=='owner'||uid===user.uid)throw Error('권한 오류');
      if(confirm('이 멤버의 여행 접근을 종료할까요?')){await F.deleteDoc(memberRef(trip,uid));await loadMembers()}
    }else if(a==='draft')download(bridge.capture(),'2027-NZ-공유일정-v'+revision+'.json');
    else if(a==='resolve'){
      if(!confirm('내 미동기화 변경이 있는 경우 먼저 백업을 내려받고, 최신 공유 일정으로 전환할까요?'))return;
      download(bridge.capture(),'2027-NZ-충돌-내변경.json');
      const snap=await F.getDocFromServer(stateRef());if(!snap.exists())throw Error('공유 여행을 찾을 수 없어요.');
      const d=snap.data();base=decode(d.payload);revision=d.version;pending=false;conflict=false;remote=null;apply(base);saveDraft();badge('동기화 완료');
    }else if(a==='history')await loadHistory();
    else if(a.startsWith('historyDownload:')){
      const h=history.find(x=>x.version===Number(a.slice(16)));if(h)download(decode(h.payload),'2027-NZ-이력-v'+h.version+'.json');
    }
  }catch(e){message=errText(e)}finally{working=false;paint()}
}
panel.addEventListener('click',e=>{const b=e.target.closest('[data-lr-action]');if(b)action(b.dataset.lrAction)});
panel.addEventListener('focusout',()=>setTimeout(paint,100));
document.addEventListener('focusout',()=>setTimeout(()=>{if(pending&&!conflict)sync()},250));
window.addEventListener('online',()=>{if(trip&&pending)sync();else paint()});
window.addEventListener('offline',()=>{if(trip)badge('오프라인 · 저장본')});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&trip&&pending&&!conflict)sync()});
window.LRCloud={changed,canMutate};
paint();if(configOk)init();
})();
