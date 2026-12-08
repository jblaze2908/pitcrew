// Handoffs must survive reconnects without link previews taking control or repeated taps resuming work twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
const root=mkdtempSync(`${tmpdir()}/pitcrew-phone-handoff-`);
Object.assign(process.env,{PITCREW_ROOT:root,PITCREW_DATA:root,PITCREW_HOST:'pitcrew.example.com'});
const D=await import('../app/dist/src/db.js'), C=await import('../app/dist/src/crew.js');
const S=await import('../app/dist/src/runtime/phoneChatStore.js'), P=await import('../app/dist/src/runtime/phoneChat.js');
const H=await import('../app/dist/src/runtime/phoneHandoff.js'), L=await import('../app/dist/src/runtime/lease.js');
const {waits,leases}=await import('../app/dist/src/runtime/state.js');
const {registerPhoneAdapter}=await import('../app/dist/src/runtime/phoneAdapters/index.js');
const {api}=await import('../app/dist/src/api/index.js'), A=await import('../app/dist/src/auth.js');
const {phoneMayApprove}=await import('../app/dist/src/runtime/push.js');
const {bootRuntime}=await import('../app/dist/src/runtime/lifecycle.js');
const {blockedReason}=await import('../app/dist/src/runtime/turns.js');
C.ensureChief();const chief=C.listBots().find(b=>b.kind==='chief');
registerPhoneAdapter({id:'handoff',label:'Handoff test',credentialFields:[],defaultLine:'shared',maxTextLength:4000,validateAddresses(){},authenticate(){return true;},parseWebhook(){return null;},async test(){},async connect(){},async send(){return{status:'accepted',handle:D.uid('msg')};}});
S.setPhoneChatConfig({provider:'handoff',driver:'+15555550101',line:'shared',enabled:true});
const thread=P.receivePhoneEvent('handoff',{kind:'message',id:'first',sender:'+15555550101',recipient:'shared',text:'Download a report',attachment:false}).threadId;
function begin(){const promise=H.requestPhoneHandoff(chief.id,thread,'Please sign in so I can download the report.');const p=D.one("SELECT * FROM pitstops WHERE kind='handoff' AND status='pending' ORDER BY created_at DESC LIMIT 1");return{...p,promise};}
const headers={cookie:`pc_s=${A.newSession()}`,'x-pitcrew':'1','content-type':'application/json'};
const req=(id,part='',body,extra=headers)=>api.request(`/api/phone-handoffs/${id}${part}`,{method:body===undefined?'GET':'POST',headers:extra,...(body===undefined?{}:{body:JSON.stringify(body)})},{outgoing:{headersSent:false}});

test('a handoff sends one focused link and previews only read its state',async()=>{
 const p=begin();const message=D.one('SELECT content FROM phone_chat_outbox WHERE event_id=(SELECT max(id) FROM events WHERE kind=\'pitstop\')').content;
 assert.match(message,new RegExp(`/#/handoff/${p.id}`));assert.doesNotMatch(message,/React to THIS|Review in Pitcrew/);assert.equal(phoneMayApprove(p),false);
 assert.equal((await req(p.id,'',undefined,{})).status,401);
 for(let i=0;i<2;i++){const response=await req(p.id);assert.equal(response.status,200);assert.equal((await response.json()).held,false);}
 assert.equal(L.leaseHeld(chief.id),false);assert.match(blockedReason(chief),/handoff waiting/);
 assert.equal((await req(p.id,'/finish',{action:'done'})).status,409);
 assert.equal((await req(p.id,'/take',{}, {cookie:headers.cookie})).status,403);
 assert.equal((await req(p.id,'/take',{})).status,200);assert.equal(L.leaseHeld(chief.id),true);
 assert.equal((await req(p.id,'/finish',{action:'done',note:'Signed in'})).status,200);
 assert.match(await p.promise,/Inspect the current page/);assert.equal(L.leaseHeld(chief.id),false);
 assert.equal((await req(p.id,'/finish',{action:'done'})).status,200);assert.equal(D.one("SELECT count(*) n FROM queued WHERE trigger='handoff'").n,0);
});

test('cancel and expiry release control without confirming the requested step',async()=>{
 const p=begin();H.takePhoneHandoff(p.id);await H.finishPhoneHandoff(p.id,'cancel','Not now');assert.match(await p.promise,/cancelled or expired/);assert.equal(L.leaseHeld(chief.id),false);
 const q=begin();H.takePhoneHandoff(q.id);D.run('UPDATE pitstops SET expires_at=? WHERE id=?',D.now()-1,q.id);
 assert.equal(H.phoneHandoff(q.id).status,'expired');assert.throws(()=>H.takePhoneHandoff(q.id),/no longer/);
 await H.finishPhoneHandoff(q.id,'done','');await q.promise;assert.equal(L.leaseHeld(chief.id),false);assert.equal(H.phoneHandoff(q.id).status,'expired');
});

test('handoffs reject duplicate requests and computers controlled from another view',async()=>{
 const p=begin();await assert.rejects(()=>H.requestPhoneHandoff(chief.id,thread,'Another request'),/already waiting/);
 L.takeControl(chief.id);assert.throws(()=>H.takePhoneHandoff(p.id),/another view/);L.handBack(chief.id);
 await H.finishPhoneHandoff(p.id,'cancel','');await p.promise;
});

test('a used link cannot release a subsequent control lease',async()=>{
 const p=begin();H.takePhoneHandoff(p.id);await H.finishPhoneHandoff(p.id,'done','');await p.promise;
 L.takeControl(chief.id);await H.finishPhoneHandoff(p.id,'done','');assert.equal(L.leaseHeld(chief.id),true);L.handBack(chief.id);
});

test('restarted handoffs retain their decision and queue only one continuation',async()=>{
 const p=begin();waits.delete(p.id);leases.clear();D.setSetting('paused','1');bootRuntime();
 assert.equal(H.phoneHandoff(p.id).status,'pending');D.setSetting('paused','0');H.takePhoneHandoff(p.id);D.setSetting('paused','1');
 await H.finishPhoneHandoff(p.id,'done','');await H.finishPhoneHandoff(p.id,'done','');
 const queued=D.all('SELECT * FROM queued WHERE id=?',`handoff_${p.id}`);assert.equal(queued.length,1);assert.equal(queued[0].trigger,'handoff');
 D.run('DELETE FROM queued');D.setSetting('paused','0');
});

test('an interrupted original turn queues a continuation even if its old waiter still exists',async()=>{
 const p=begin();D.run('UPDATE pitstops SET turn_id=? WHERE id=?','tu_ended',p.id);H.takePhoneHandoff(p.id);D.setSetting('paused','1');
 await H.finishPhoneHandoff(p.id,'done','');await p.promise;
 assert.equal(D.one('SELECT count(*) n FROM queued WHERE id=?',`handoff_${p.id}`).n,1);D.run('DELETE FROM queued');D.setSetting('paused','0');
});
test('changed routes invalidate old handoff links and unrelated threads cannot create them',async()=>{
 await assert.rejects(()=>H.requestPhoneHandoff(chief.id,'unknown','Sign in'),/phone-related/);
 const p=begin();S.setPhoneChatConfig({driver:'+15555550102'});assert.throws(()=>H.phoneHandoff(p.id),/no longer available/);
 assert.equal((await req(p.id)).status,404);
});
