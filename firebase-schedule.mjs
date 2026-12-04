import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth,signInAnonymously} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {getFirestore,doc,collection,getDocFromServer,getDocsFromServer,onSnapshot,runTransaction,setDoc}
  from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const app = initializeApp({
  apiKey:'AIzaSyCDPF-q2rO46tOSyL2F9hhX41aMdIydgao',
  authDomain:'gongjung-4a987.firebaseapp.com',
  projectId:'gongjung-4a987',
  appId:'1:443816017712:web:5e91b2dd2423e6b7c092f5'
});
const auth=getAuth(app);
const db=getFirestore(app);
const setup=doc(db,'scheduleSetup','firstAdmin');
const files=new Set(['workbook','zoning']);
const chunkSize=500000;

function sharedDoc(name) {
  return doc(db,files.has(name)?'scheduleFiles':'scheduleShared',name);
}
function chunk(name,part) {
  return doc(db,'scheduleFiles',name,'chunks',String(part));
}
export async function read(name) {
  const ref=sharedDoc(name);
  if (!files.has(name)) {
    const snapshot=await getDocFromServer(ref);
    const payload=snapshot.data()?.payload ?? null;
    return {value:payload===null?null:JSON.parse(payload),version:payload};
  }
  return runTransaction(db,async transaction=>{
    const metadata=(await transaction.get(ref)).data();
    if(!metadata)return {value:null,version:null};
    const pieces=await Promise.all(Array.from({length:metadata.parts},(_,i)=>transaction.get(chunk(name,i))));
    const base64=pieces.map(part=>{
      const data=part.data();
      if(data?.revision!==metadata.revision)throw new Error('공유 파일 일부를 읽지 못했습니다.');
      return data.base64;
    }).join('');
    return {value:{name:metadata.name,type:metadata.type,base64},version:metadata.revision};
  });
}
export async function write(name,value,expected) {
  const ref=sharedDoc(name);
  const isFile=files.has(name);
  const version=isFile?crypto.randomUUID():JSON.stringify(value);
  const parts=isFile?Math.ceil(value.base64.length/chunkSize):0;
  if(isFile && (parts<1 || parts>16))throw new Error('공유 파일은 약 5.7MB 이하로 등록하세요.');
  await runTransaction(db,async transaction=>{
    const data=(await transaction.get(ref)).data();
    const current=(isFile?data?.revision:data?.payload) ?? null;
    if(current!==expected)throw new Error('다른 사람이 먼저 변경했습니다. 새로고침한 뒤 다시 시도하세요.');
    if(isFile){
      transaction.set(ref,{name:value.name,type:value.type || '',revision:version,parts});
      for(let i=0;i<parts;i++){
        transaction.set(chunk(name,i),{revision:version,base64:value.base64.slice(i*chunkSize,(i+1)*chunkSize)});
      }
    } else transaction.set(ref,{payload:version});
  });
  return {value,version};
}
export async function start({container,onRoleChange}) {
  container.innerHTML='<form><label>이름 <input name="name" required maxlength="30"></label><button type="submit">이름 저장</button></form>'
    +'<button type="button" data-first hidden>첫 관리자 등록</button> <button type="button" data-manage hidden>직원 권한 관리</button>'
    +'<span role="status"></span><dialog class="auto-dialog" aria-label="직원 권한 관리"><h2>직원 권한 관리</h2>'
    +'<p>직원이 사이트에서 이름을 등록하면 여기에서 권한을 지정할 수 있습니다.</p><ul></ul>'
    +'<form method="dialog"><button>닫기</button></form></dialog>';
  const find=selector=>container.querySelector(selector);
  const status=find('[role=status]');
  const form=find('form');
  const first=find('[data-first]');
  const manage=find('[data-manage]');
  const dialog=find('dialog');
  await auth.authStateReady();
  const user=auth.currentUser ?? (await signInAnonymously(auth)).user;
  const member=doc(db,'scheduleMembers',user.uid);
  const staffRole=name=>doc(db,'scheduleStaff',name);
  let profile=null, currentRole, revision=0;
  let stopStaffWatch;
  function changeRole(role) {
    if(currentRole===role)return;
    currentRole=role;
    onRoleChange(role);
  }
  onSnapshot(member,snapshot=>{
    stopStaffWatch?.();
    profile=snapshot.data() ?? null;
    const current=++revision;
    first.hidden=true;
    form.hidden=Boolean(profile);
    manage.hidden=profile?.role!=='admin';
    const showRole=role=>{
      status.textContent=profile ? profile.name+(role==='pending'?' · 권한 승인 대기':'') : '이름을 등록하세요.';
      changeRole(role);
    };
    showRole(profile?.role ?? null);
    if(profile && profile.role!=='admin') {
      stopStaffWatch=onSnapshot(staffRole(profile.name),
        value=>{ if(current===revision)showRole(value.data()?.role ?? profile.role); },
        ()=>{ if(current===revision)status.textContent='이름에 지정된 권한을 불러오지 못했습니다.'; });
    }
    if(profile?.role==='pending'){
      getDocFromServer(setup).then(result=>{
        if(current===revision)first.hidden=result.exists();
      }).catch(()=>{});
    }
  },()=>{
    changeRole(null);
    status.textContent='직원 등록 정보를 불러오지 못했습니다.';
  });
  form.onsubmit=async event=>{
    event.preventDefault();
    const name=new FormData(form).get('name').trim();
    if(!name)return;
    if(name.includes('/') || ['.','..'].includes(name)){
      status.textContent='이름에 슬래시(/)를 사용할 수 없습니다.';
      return;
    }
    try {
      await setDoc(member,{name,role:'pending'});
    } catch {status.textContent='이름을 등록하지 못했습니다.';}
  };
  first.onclick=async ()=>{
    first.disabled=true;
    try {
      await runTransaction(db,async transaction=>{
        if((await transaction.get(setup)).exists())throw new Error('첫 관리자가 이미 등록되었습니다.');
        transaction.set(setup,{uid:user.uid});
        transaction.update(member,{role:'admin'});
      });
    } catch(error){status.textContent=error.message;}
    finally{first.disabled=false;}
  };
  manage.onclick=async ()=>{
    const list=find('ul');
    list.textContent='직원 목록을 불러오는 중입니다.';
    dialog.showModal();
    try {
      const [people, savedRoles]=await Promise.all([
        getDocsFromServer(collection(db,'scheduleMembers')),
        getDocsFromServer(collection(db,'scheduleStaff'))
      ]);
      const legacy=new Map();
      const rank={pending:0,viewer:1,editor:2,admin:3};
      for (const person of people.docs) {
        const {name,role}=person.data();
        if(!legacy.has(name) || rank[role]>rank[legacy.get(name)]) legacy.set(name,role);
      }
      const byName=new Map(savedRoles.docs.map(person=>[person.id,person.data().role]));
      for (const [name,role] of legacy) {
        if(role!=='admin' && !byName.has(name) && ['viewer','editor'].includes(role)) {
          await runTransaction(db,async transaction=>{
            const ref=staffRole(name);
            const existing=await transaction.get(ref);
            if(existing.exists()) byName.set(name,existing.data().role);
            else {transaction.set(ref,{role});byName.set(name,role);}
          });
        }
      }
      list.replaceChildren();
      for(const [name,legacyRole] of legacy){
        const role=legacyRole==='admin'?'admin':byName.get(name) ?? legacyRole;
        const row=document.createElement('li');
        row.textContent=name+' ';
        if(role==='admin')row.append('· 관리자');
        else {
          const select=document.createElement('select');
          select.setAttribute('aria-label',name+' 권한');
          select.append(new Option('대기 / 해제','pending'),new Option('보기','viewer'),new Option('수정','editor'));
          select.value=role;
          let previous=role;
          select.onchange=async ()=>{
            select.disabled=true;
            try {await setDoc(staffRole(name),{role:select.value});previous=select.value;}
            catch{select.value=previous;alert('권한을 저장하지 못했습니다.');}
            finally{select.disabled=false;}
          };
          row.append(select);
        }
        list.append(row);
      }
    } catch {list.textContent='직원 목록을 불러오지 못했습니다.';}
  };
}
