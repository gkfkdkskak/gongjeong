import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth,signInAnonymously} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {getFirestore,doc,getDocFromServer,onSnapshot,runTransaction,setDoc}
  from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const app = initializeApp({
  apiKey:'AIzaSyCDPF-q2rO46tOSyL2F9hhX41aMdIydgao',
  authDomain:'gongjung-4a987.firebaseapp.com',
  projectId:'gongjung-4a987',
  appId:'1:443816017712:web:5e91b2dd2423e6b7c092f5'
});
const auth=getAuth(app);
const db=getFirestore(app);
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
export async function publishSheetView(view, versions) {
  const payload = JSON.stringify(view);
  if (payload.length > 300000) throw new Error('공유 시트의 공정표가 너무 큽니다.');
  await runTransaction(db, async transaction => {
    const snapshots = await Promise.all(Object.keys(versions).map(name => transaction.get(sharedDoc(name))));
    if (!Object.entries(versions).every(([name, version], index) => {
      const data = snapshots[index].data();
      return ((files.has(name) ? data?.revision : data?.payload) ?? null) === version;
    })) throw new Error('공정표가 변경되었습니다. 새로고침하면 공유 시트가 다시 갱신됩니다.');
    const ref = sharedDoc('sheetView');
    if ((await transaction.get(ref)).data()?.payload !== payload) transaction.set(ref,{payload});
  });
}
export async function start({container,onRoleChange}) {
  container.innerHTML='<form><label>이름 <input name="name" required maxlength="30"></label><button type="submit">이름 저장</button></form>'
    +'<span role="status"></span>';
  const status=container.querySelector('[role=status]');
  const form=container.querySelector('form');
  const submit=form.querySelector('button[type=submit]');
  await auth.authStateReady();
  const user=auth.currentUser ?? (await signInAnonymously(auth)).user;
  const member=doc(db,'scheduleMembers',user.uid);
  onSnapshot(member,snapshot=>{
    const name=snapshot.data()?.name;
    form.hidden=Boolean(name);
    status.textContent=name || '이름을 등록하세요.';
    onRoleChange(name?'editor':null);
  },()=>{
    onRoleChange(null);
    status.textContent='이름 정보를 불러오지 못했습니다.';
  });
  form.onsubmit=async event=>{
    event.preventDefault();
    const name=new FormData(form).get('name').trim();
    if(!name)return;
    submit.disabled=true;
    try { await setDoc(member,{name}); }
    catch { status.textContent='이름을 저장하지 못했습니다. 다시 시도하세요.'; }
    finally { submit.disabled=false; }
  };
}

export function saveBriefingAreas(areas) {
  return setDoc(sharedDoc('briefingAreas'),{payload:JSON.stringify(areas)});
}
export function watchBriefingAreas(onAreas,onError) {
  return onSnapshot(sharedDoc('briefingAreas'),snapshot=>{
    try {
      const value = JSON.parse(snapshot.data()?.payload ?? '[]');
      if (!Array.isArray(value) || !value.every(area => typeof area === 'string')) {
        throw new Error('공유 동·구간 형식이 잘못되었습니다.');
      }
      onAreas(value);
    } catch (error) {
      onError(error);
    }
  },onError);
}
