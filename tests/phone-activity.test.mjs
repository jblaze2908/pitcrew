// Proactive work is bound to the configured driver, stays quiet when appropriate and cannot approve actions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const root=mkdtempSync(`${tmpdir()}/pitcrew-phone-activity-`);
Object.assign(process.env,{PITCREW_ROOT:root,PITCREW_DATA:root,PITCREW_HOST:"pitcrew.example.com",PITCREW_TZ:"UTC"});
const D=await import("../app/dist/src/db.js"),S=await import("../app/dist/src/runtime/phoneChatStore.js"),P=await import("../app/dist/src/runtime/phoneChat.js");
const A=await import("../app/dist/src/runtime/phoneActivity.js"),C=await import("../app/dist/src/crew.js"),R=await import("../app/dist/src/runtime/schedules.js");
const {syncPhoneProactive}=await import("../app/dist/src/runtime/phoneProactive.js");
const {registerPhoneAdapter}=await import("../app/dist/src/runtime/phoneAdapters/index.js");
const {createPhotonAdapter}=await import("../app/dist/src/runtime/phoneAdapters/photon.js");
const {active}=await import("../app/dist/src/runtime/state.js");
const {api}=await import("../app/dist/src/api/index.js"),auth=await import("../app/dist/src/auth.js");
C.ensureChief();const chief=C.listBots().find(b=>b.kind==="chief"),driver="+15555550101",calls=[];
registerPhoneAdapter({id:"activity",label:"Activity test",credentialFields:[],defaultLine:"shared",maxTextLength:4000,validateAddresses(){},authenticate(){return true;},parseWebhook(){return null;},async test(){},async connect(){},
  async send(c,text){calls.push(["text",text]);return {status:"accepted",handle:D.uid("reply")};},async react(c,target,emoji){calls.push(["reaction",target,emoji]);return {status:"accepted",handle:D.uid("tapback")};},async typing(c,state){calls.push(["typing",state]);}});
function reset(){D.run("DELETE FROM phone_chat_outbox");D.run("DELETE FROM phone_notices");calls.length=0;A.setPhoneActivity({proactive:true,everyHours:1,quietStart:"00:00",quietEnd:"00:00",maxDaily:6,reactions:false,typing:false});}
S.setPhoneChatConfig({provider:"activity",driver,line:"shared",enabled:true});
const first=P.receivePhoneEvent("activity",{kind:"message",id:"initial",sender:driver,recipient:"shared",text:"Hello 👋",attachment:false});
const phone=first.threadId;

test("one-time reminders have one future due date and reject invalid or past dates",()=>{
 const from=Date.parse("2026-12-06T12:00:00Z"),at=from+60000;
 assert.equal(R.nextRun("once 2026-12-06T12:01:00Z",from),at);assert.equal(R.nextRun("once 2026-12-06T12:01:00Z",at),null);
 assert.throws(()=>R.nextRun("once tomorrow",from),/ISO/);assert.throws(()=>R.addSchedule(chief.id,phone,"once 2000-01-01T00:00:00Z","Remind me"),/future/);
 const one=R.addSchedule(chief.id,phone,`once ${new Date(Date.now()+60000).toISOString()}`,"Remind me");assert.ok(one.next_run>Date.now());
});
test("the hourly managed check-in is created once, uses existing caps and stops when disabled",()=>{
 reset();syncPhoneProactive();const id=D.getSetting("phone_proactive_schedule");assert.ok(id);
 const before=D.one("SELECT * FROM schedules WHERE id=?",id);assert.equal(before.spec,"every 1 hours");assert.match(before.prompt,/QUIET/);
 assert.equal(D.one("SELECT driver FROM phone_schedule_routes WHERE schedule_id=?",id).driver,driver);
 syncPhoneProactive();assert.equal(D.getSetting("phone_proactive_schedule"),id);assert.equal(D.one("SELECT next_run FROM schedules WHERE id=?",id).next_run,before.next_run);
 A.setPhoneActivity({proactive:false});syncPhoneProactive();assert.equal(D.one("SELECT enabled FROM schedules WHERE id=?",id).enabled,0);
 A.setPhoneActivity({proactive:true,everyHours:3});syncPhoneProactive();assert.equal(D.getSetting("phone_proactive_schedule"),id);assert.equal(D.one("SELECT spec FROM schedules WHERE id=?",id).spec,"every 3 hours");
});
test("notices dedupe by development and daily content, enforce the cap and roll back failed queue writes",()=>{
 reset();A.setPhoneActivity({maxDaily:2});assert.equal(A.notifyPhone("a","Calendar changed"),true);
 assert.equal(A.notifyPhone("a","Changed text"),false);assert.equal(A.notifyPhone("b","Calendar changed"),false);
 assert.equal(A.notifyPhone("b","Prepare for tomorrow"),true);assert.equal(A.notifyPhone("c","Third update"),false);
 assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,2);
 reset();D.db.exec("CREATE TEMP TRIGGER notice_fail BEFORE INSERT ON phone_chat_outbox BEGIN SELECT RAISE(ABORT,'test failure'); END");
 assert.throws(()=>A.notifyPhone("retryable","Useful update"),/test failure/);assert.equal(D.one("SELECT count(*) n FROM phone_notices").n,0);
 D.db.exec("DROP TRIGGER notice_fail");assert.equal(A.notifyPhone("retryable","Useful update"),true);
});
test("quiet hours cross midnight and hold background updates without blocking conversational replies",async()=>{
 reset();A.setPhoneActivity({quietStart:"22:00",quietEnd:"08:00"});
 for(const [hour,want]of [[0,true],[7,true],[8,false],[21,false],[22,true]])assert.equal(A.phoneQuiet(Date.parse(`2026-12-06T${String(hour).padStart(2,"0")}:00:00Z`)),want);
 const now=new Date(),hh=now.getUTCHours(),mm=now.getUTCMinutes(),start=`${String(hh).padStart(2,"0")}:${String(mm).padStart(2,"0")}`;
 const end=`${String((hh+1)%24).padStart(2,"0")}:${String(mm).padStart(2,"0")}`;
 A.setPhoneActivity({quietStart:start,quietEnd:end});A.notifyPhone("quiet","Background");S.queuePhoneText(9000001,"Direct reply 🙂");
 await P.flushPhoneChat();assert.deepEqual(calls,[["text","Direct reply 🙂"]]);assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox WHERE status='pending'").n,1);
 A.setPhoneActivity({quietStart:"00:00",quietEnd:"00:00"});await P.flushPhoneChat();assert.deepEqual(calls.at(-1),["text","Background"]);
});
test("only phone-bound, non-private scheduled reports notify, with no QUIET or duplicate sends",()=>{
 reset();const schedule=R.addSchedule(chief.id,phone,"daily 09:00","Review events","Review");
 const run=D.uid("sr"),turn=D.uid("tu");
 D.run("INSERT INTO schedule_runs(id,schedule_id,bot_id,thread_id,turn_id,kind,due_at,fired_at,status) VALUES(?,?,?,?,?,'time',1,1,'running')",run,schedule.id,chief.id,phone,turn);
 A.phoneScheduleEnded(turn,"completed","QUIET");assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,0);
 A.phoneScheduleEnded(turn,"failed","Failed");assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,1);
 reset();
 A.phoneScheduleEnded(turn,"completed","Prepare a short agenda");A.phoneScheduleEnded(turn,"completed","Prepare a short agenda");assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,1);
 reset();D.run("UPDATE phone_schedule_routes SET driver=? WHERE schedule_id=?","+15555550103",schedule.id);A.phoneScheduleEnded(turn,"completed","Other driver");assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,0);
});
test("managed review findings arrive as conversation without internal titles or run links",()=>{
 reset();syncPhoneProactive();const scheduleId=D.getSetting("phone_proactive_schedule"),run=D.uid("sr"),turn=D.uid("tu");
 D.run("INSERT INTO schedule_runs(id,schedule_id,bot_id,thread_id,turn_id,kind,due_at,fired_at,status) VALUES(?,?,?,?,?,'time',1,1,'running')",run,scheduleId,chief.id,phone,turn);
 const finding="Your meeting moved to tomorrow morning. Want me to prepare a short brief?";
 A.phoneScheduleEnded(turn,"completed",finding);
 assert.equal(D.one("SELECT content FROM phone_chat_outbox").content,finding);
 reset();A.phoneScheduleEnded(turn,"completed","QUIET");assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,0);
 A.phoneScheduleEnded(turn,"failed","");assert.match(D.one("SELECT content FROM phone_chat_outbox").content,/Open Pitcrew to review/);
});
test("tasks persist updates, can be snoozed and completed and never approve actions",()=>{
 const t=A.manageDriverTask({action:"create",title:"Prepare agenda",due:"2026-12-07T09:00:00Z"});assert.equal(t.status,"active");
 A.manageDriverTask({action:"update",id:t.id,due:"2026-12-08T09:00:00Z",notes:"Review notes first"});
 assert.equal(A.driverTasks().find(x=>x.id===t.id).due_at,Date.parse("2026-12-08T09:00:00Z"));
 assert.throws(()=>A.manageDriverTask({action:"update",id:t.id,due:"tomorrow"}),/ISO/);
 assert.equal(A.manageDriverTask({action:"update",id:t.id,status:"done",due:null}).due_at,null);
 assert.equal(A.driverTasks().find(x=>x.id===t.id).status,"done");
});
test("native reactions are agent-chosen, never automatic, and incoming tapbacks only record feedback",async()=>{
 reset();A.setPhoneActivity({reactions:true});const event={kind:"message",id:"emoji-input",sender:driver,recipient:"shared",text:"Thanks 👨‍👩‍👧‍👦",attachment:false};
 P.receivePhoneEvent("activity",event);P.receivePhoneEvent("activity",event);await P.flushPhoneChat();assert.deepEqual(calls,[]);
 assert.equal(S.choosePhoneReaction(phone,"🫡").queued,true);await P.flushPhoneChat();assert.deepEqual(calls,[["reaction","emoji-input","🫡"]]);
 assert.equal(S.choosePhoneReaction(phone,"❤️","emoji-input").queued,false);
 assert.throws(()=>S.choosePhoneReaction(phone,"hello"),/one emoji/);assert.throws(()=>S.choosePhoneReaction(phone,"👍❤️"),/one emoji/);
 assert.throws(()=>S.choosePhoneReaction("another-thread","❤️"),/not enabled/);assert.throws(()=>S.choosePhoneReaction(phone,"❤️","foreign-id"),/No matching/);
 A.setPhoneActivity({reactions:false});assert.throws(()=>S.choosePhoneReaction(phone,"❤️"),/not enabled/);A.setPhoneActivity({reactions:true});
 S.queuePhoneText(9000002,"Your task is done");await P.flushPhoneChat();const reply=D.one("SELECT handle FROM phone_chat_outbox WHERE event_id=9000002");
 const queuedBefore=D.one("SELECT count(*) n FROM queued").n,pits=D.one("SELECT count(*) n FROM pitstops WHERE status='approved'").n;
 const reaction={kind:"reaction",id:"reaction-1",sender:driver,recipient:"shared",target:reply.handle,emoji:"❤️"};
 assert.equal(P.receivePhoneEvent("activity",reaction).recorded,true);assert.equal(P.receivePhoneEvent("activity",reaction).duplicate,true);
 assert.equal(P.receivePhoneEvent("activity",{...reaction,id:"unknown",target:"unknown"}).ignored,true);
 assert.equal(P.receivePhoneEvent("activity",{...reaction,id:"foreign",sender:"+15555550103"}).ignored,true);
 assert.equal(D.one("SELECT count(*) n FROM queued").n,queuedBefore);assert.equal(D.one("SELECT count(*) n FROM pitstops WHERE status='approved'").n,pits);
});
test("typing follows the actual phone turn, refreshes sparingly and stops when it ends",async()=>{
 reset();A.setPhoneActivity({typing:true});await P.refreshPhoneTyping();assert.equal(calls.length,0);
 active.set(phone,{});try{await P.refreshPhoneTyping();await P.refreshPhoneTyping();assert.deepEqual(calls,[["typing","start"]]);}finally{active.delete(phone);}
 await P.refreshPhoneTyping();assert.deepEqual(calls.at(-1),["typing","stop"]);
});
test("Photon validates reaction references and sends controls through the provider boundary",async()=>{
 const seen=[],adapter=createPhotonAdapter(async()=>"sent",{async react(c,target,emoji){seen.push([target,emoji]);return "reacted";},async typing(c,state){seen.push(state);}});
 const body={event:"messages",space:{id:"opaque-space",platform:"iMessage",type:"dm",phone:"shared"},message:{id:"opaque-reaction",direction:"inbound",sender:{id:driver,platform:"imessage"},content:{type:"reaction",emoji:"❤️",target:{id:"opaque-target"}}}};
 assert.equal(adapter.parseWebhook(body).target,"opaque-target");assert.equal((await adapter.react(S.phoneContext(),"opaque-target","❤️")).status,"accepted");await adapter.typing(S.phoneContext(),"start");assert.deepEqual(seen,[["opaque-target","❤️"],"start"]);
 body.message.content={type:"richlink",url:"https://example.com/"};assert.equal(adapter.parseWebhook(body).text,"https://example.com/");
});
test("activity settings require a driver session and validate cadence, quiet hours and daily volume",async()=>{
 const request=(body,headers={})=>api.fetch(new Request("https://pitcrew.example.com/api/phone-chat/activity",{method:"PUT",headers:{"content-type":"application/json","x-pitcrew":"1",...headers},body:JSON.stringify(body)}),{outgoing:{headersSent:false}});
 assert.equal((await request({proactive:true})).status,401);const headers={cookie:`pc_s=${auth.newSession()}`};
 for(const body of [{everyHours:0},{quietStart:"25:00"},{maxDaily:100},{proactive:"yes"}])assert.equal((await request(body,headers)).status,400);
 const good=await request({proactive:true,everyHours:1,quietStart:"22:00",quietEnd:"08:00",reactions:true,typing:true},headers);assert.equal(good.status,200);assert.equal((await good.json()).everyHours,1);
});

test("linked scheduled and delegated pit stops reach the phone without relaying unrelated or private threads",()=>{
 reset();const schedule=R.addSchedule(chief.id,phone,"daily 10:00","Review events","Calendar review"),thread=D.uid("th");
 D.run("INSERT INTO threads(id,bot_id,title,origin,created_at,updated_at) VALUES(?,?,?,'{}',1,1)",thread,chief.id,"Schedule run");
 D.run("INSERT INTO schedule_runs(id,schedule_id,bot_id,thread_id,kind,due_at,fired_at,status) VALUES(?,?,?,?,'time',1,1,'running')",D.uid("sr"),schedule.id,chief.id,thread);
 const delegated=D.uid("th");D.run("INSERT INTO threads(id,bot_id,title,origin,created_at,updated_at) VALUES(?,?,?,?,1,1)",delegated,chief.id,"Delegated task",JSON.stringify({kind:"delegated",fromThread:thread}));
 assert.equal(S.phoneRelatedThread(thread),true);assert.equal(S.phoneRelatedThread(delegated),true);
 const unrelated=D.uid("th");D.run("INSERT INTO threads(id,bot_id,title,origin,created_at,updated_at) VALUES(?,?,?,'{}',1,1)",unrelated,chief.id,"Unrelated");assert.equal(S.phoneRelatedThread(unrelated),false);
 S.queuePhoneEvent(9000010,thread,"agent",{text:"QUIET"});assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,0);
 const pit=D.uid("ps");D.run("INSERT INTO pitstops(id,bot_id,thread_id,title,kind,effect,status,detail,created_at,expires_at) VALUES(?,?,?,?,'tool','send','pending','{}',1,9999999999999)",pit,chief.id,delegated,"Review draft");
 S.queuePhoneEvent(9000011,delegated,"pitstop",{id:pit});assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,1);assert.equal(D.one("SELECT background FROM phone_chat_outbox").background,1);
 S.queuePhoneEvent(9000012,unrelated,"pitstop",{id:pit});assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,1);
});

test("a managed review during quiet hours records a skip without starting a model or computer",async()=>{
 reset();syncPhoneProactive();const clock=new Date(),h=clock.getUTCHours(),m=clock.getUTCMinutes();
 A.setPhoneActivity({quietStart:`${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`,quietEnd:`${String((h+1)%24).padStart(2,"0")}:${String(m).padStart(2,"0")}`});
 const before=D.one("SELECT count(*) n FROM turns").n;
 const run=R.runScheduleNow(D.getSetting("phone_proactive_schedule"));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(D.one("SELECT status FROM schedule_runs WHERE id=?",run).status,"skipped");assert.equal(D.one("SELECT count(*) n FROM turns").n,before);
});

test("a proactive review waiting on approval does not start another hourly review",async()=>{
 reset();syncPhoneProactive();const id=D.getSetting("phone_proactive_schedule"),old=D.uid("sr");
 D.run("INSERT INTO schedule_runs(id,schedule_id,bot_id,kind,due_at,fired_at,status) VALUES(?,?,?,'time',1,1,'running')",old,id,chief.id);
 const next=R.runScheduleNow(id);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(D.one("SELECT status FROM schedule_runs WHERE id=?",next).status,"skipped");assert.match(D.one("SELECT summary FROM schedule_runs WHERE id=?",next).summary,/still pending/);
 D.run("UPDATE schedule_runs SET ended_at=1,status='interrupted' WHERE id=?",old);
});
