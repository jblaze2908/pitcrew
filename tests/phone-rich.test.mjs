// Native capabilities must preserve recipient, workspace and approval boundaries under retries and provider changes.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
// Production runs as root and chowns uploads to the container uid; offline tests preserve the test runner owner.
fs.chownSync = () => {}; syncBuiltinESMExports();
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
const root=mkdtempSync(`${tmpdir()}/pitcrew-phone-rich-`);
Object.assign(process.env,{PITCREW_ROOT:root,PITCREW_DATA:root,PITCREW_HOST:"pitcrew.example.com",PITCREW_TZ:"UTC"});
const D=await import("../app/dist/src/db.js"),S=await import("../app/dist/src/runtime/phoneChatStore.js"),P=await import("../app/dist/src/runtime/phoneChat.js");
const C=await import("../app/dist/src/crew.js"),A=await import("../app/dist/src/runtime/phoneActivity.js"),Rich=await import("../app/dist/src/runtime/phoneRich.js");
const Media=await import("../app/dist/src/runtime/phoneMedia.js"),Device=await import("../app/dist/src/runtime/phoneDevice.js"),Groups=await import("../app/dist/src/runtime/phoneGroups.js");
const {registerPhoneAdapter}=await import("../app/dist/src/runtime/phoneAdapters/index.js"),{photonAdapter}=await import("../app/dist/src/runtime/phoneAdapters/photon.js");
const {startQueued}=await import("../app/dist/src/runtime/turns.js");
const {active}=await import("../app/dist/src/runtime/state.js");
const {dynamicTools}=await import("../app/dist/src/crewTools.js"),{dynamicTool}=await import("../app/dist/src/runtime/tools.js"),{gate}=await import("../app/dist/src/runtime/gate.js");
const {api}=await import("../app/dist/src/api/index.js"),auth=await import("../app/dist/src/auth.js");
C.ensureChief(); const chief=C.listBots().find(b=>b.kind==="chief"),driver="+15555550101",calls=[];
let download=async()=>Buffer.from("example document");
registerPhoneAdapter({id:"rich",label:"Rich test",credentialFields:[],defaultLine:"shared",maxTextLength:4000,validateAddresses(){},authenticate(){return true;},parseWebhook(){return null;},async test(){},async connect(){},
 async send(c,text){calls.push({kind:"text",text,spaceId:c.route.spaceId});return{status:"accepted",handle:D.uid("msg")};},
 async read(c,target){calls.push({kind:"read",target});},
 async download(c,file,max){return download(c,file,max);},async sendFile(c,file){calls.push({kind:"file",...file});return{status:"accepted",handle:D.uid("file")};},
 async reply(c,target,text){calls.push({kind:"reply",target,text});return{status:"accepted",handle:D.uid("reply")};}});
S.setPhoneChatConfig({provider:"rich",driver,line:"shared",enabled:true});
const phone=P.receivePhoneEvent("rich",{kind:"message",id:"first",sender:driver,recipient:"shared",text:"Hello",attachment:false}).threadId;
function reset(){D.run("DELETE FROM phone_chat_outbox");D.run("DELETE FROM phone_approvals");D.run("DELETE FROM phone_notices");D.run("DELETE FROM phone_media_inbox");D.run("DELETE FROM queued");D.setSetting("paused","0");D.setSetting("phone_tapback_approvals","1");A.setPhoneActivity({quietStart:"00:00",quietEnd:"00:00",proactive:true,reactions:true,urgentQuiet:false,readReceipts:false,voice:false});calls.length=0;}
test("ordinary and native threaded phone replies deliver tappable URLs instead of Markdown",async()=>{
 reset();S.queuePhoneEvent(9900020,phone,"agent",{text:"Open **[Report](https://example.com/report)**"});await P.flushPhoneChat();
 assert.equal(calls[0].text,"Open Report: https://example.com/report");
 Rich.queuePhoneReply(phone,"first","See [Notes](https://example.com/notes)");await P.flushPhoneChat();
 assert.deepEqual(calls[1],{kind:"reply",target:"first",text:"See Notes: https://example.com/notes"});
});
test("shared screenshots arrive as image attachments with a caption and inferred artifact types",async()=>{
 reset();mkdirSync(`${root}/shots/${chief.id}`,{recursive:true});writeFileSync(`${root}/shots/${chief.id}/example.jpg`,Buffer.from([255,216,255,217]));
 assert.equal(Rich.queuePhoneScreenshot(phone,chief.id,"example.jpg","Check this chart"),true);
 await P.flushPhoneChat();await P.flushPhoneChat();assert.equal(calls[0].kind,"file");assert.equal(calls[0].mimeType,"image/jpeg");assert.equal(calls[1].text,"Check this chart");
 assert.throws(()=>Rich.queuePhoneScreenshot(phone,chief.id,"../example.jpg","No"),/Invalid shared/);
 reset();
 const {botDir}=await import("../app/dist/src/computer.js");mkdirSync(`${botDir(chief.id)}/work`,{recursive:true});writeFileSync(`${botDir(chief.id)}/work/report.pdf`,Buffer.from("example document"));
 Rich.queuePhoneFile(phone,"report.pdf");await P.flushPhoneChat();assert.equal(calls[0].mimeType,"application/pdf");
});
function pit({kind="command",effect="delete",detail={command:"docker image prune"},...rest}={}){const id=D.uid("ps");D.run("INSERT INTO pitstops(id,bot_id,thread_id,title,kind,effect,status,detail,jev,created_at,expires_at) VALUES(?,?,?,? ,?,?,'pending',?,'{}',?,?)",id,chief.id,phone,"Remove unused images",kind,effect,JSON.stringify(detail),D.now(),D.now()+60000);if(Object.keys(rest).length)throw Error("unexpected");const ev=Number(D.run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'pitstop',?,?)",phone,JSON.stringify({id}),D.now()).lastInsertRowid);S.queuePhoneEvent(ev,phone,"pitstop",{id});return{id,ev};}
const reaction=(target,emoji="👍",extra={})=>P.receivePhoneEvent("rich",{kind:"reaction",id:D.uid("tap"),sender:driver,recipient:"shared",target,emoji,...extra});
async function sent(p){await P.flushPhoneChat();return D.one("SELECT handle FROM phone_chat_outbox WHERE event_id=? ORDER BY part DESC LIMIT 1",p.ev).handle;}

test("tapbacks approve exactly the bound pending action once and never another concurrent request",async()=>{
 reset();const a=pit(),b=pit(),target=await sent(a);assert.match(calls[0].text,/React to THIS message/);assert.match(calls[0].text,/docker image prune/);
 const event={kind:"reaction",id:"approve-once",sender:driver,recipient:"shared",target,emoji:"👍🏽"};
 assert.equal(P.receivePhoneEvent("rich",event).decided,true);assert.equal(P.receivePhoneEvent("rich",event).duplicate,true);
 assert.equal(D.one("SELECT status,scope FROM pitstops WHERE id=?",a.id).status,"approved");assert.equal(D.one("SELECT scope FROM pitstops WHERE id=?",a.id).scope,"once");assert.equal(D.one("SELECT status FROM pitstops WHERE id=?",b.id).status,"pending");
 await new Promise(resolve=>setImmediate(resolve));
});
test("tapbacks reject modified, expired, paused, payment and foreign requests while ordinary reactions stay feedback",async()=>{
 for(const change of ["detail","expires","paused"]){reset();const p=pit(),target=await sent(p);if(change==="detail")D.run("UPDATE pitstops SET detail=? WHERE id=?",JSON.stringify({command:"different action"}),p.id);if(change==="expires")D.run("UPDATE pitstops SET expires_at=0 WHERE id=?",p.id);if(change==="paused")D.setSetting("paused","1");reaction(target);assert.equal(D.one("SELECT status FROM pitstops WHERE id=?",p.id).status,"pending");}
 reset();const money=pit({effect:"pay"}),target=await sent(money);assert.doesNotMatch(calls[0].text,/👍 approve/);assert.equal(reaction(target).recorded,true);assert.equal(D.one("SELECT status FROM pitstops WHERE id=?",money.id).status,"pending");
 reset();const p=pit(),handle=await sent(p);assert.equal(reaction(handle,"👍",{sender:"+15555550103"}).ignored,true);assert.equal(reaction(handle,"❤️").recorded,true);assert.equal(D.one("SELECT status FROM pitstops WHERE id=?",p.id).status,"pending");
 assert.equal(reaction(handle,"👎").decided,true);assert.equal(D.one("SELECT status FROM pitstops WHERE id=?",p.id).status,"denied");await new Promise(resolve=>setImmediate(resolve));
});
test("attachments are acknowledged durably, downloaded once and attached to the queued turn",async()=>{
 reset();let reads=0;download=async()=>{reads++;return Buffer.from("report contents");};
 const event={kind:"message",id:"pdf-input",sender:driver,recipient:"shared",text:"Read this report",attachment:true,files:[{id:"opaque-file",name:"../../report.pdf",mimeType:"application/pdf",size:15}]};
 assert.equal(P.receivePhoneEvent("rich",event).queued,true);assert.equal(P.receivePhoneEvent("rich",event).duplicate,true);assert.equal(reads,0);assert.equal(D.one("SELECT count(*) n FROM queued").n,0);
 await Media.processPhoneMedia();await Media.processPhoneMedia();assert.equal(reads,1);const q=D.one("SELECT * FROM queued");const [path]=JSON.parse(q.attachments);assert.ok(path.startsWith("uploads/"));assert.equal(readFileSync(`${root}/bots/${chief.id}/work/${path}`,"utf8"),"report contents");assert.match(q.text,/untrusted data/);assert.equal(D.one("SELECT status FROM phone_media_inbox").status,"done");
});
test("oversized or unavailable media cannot become fabricated input and route changes cancel pending downloads",async()=>{
 reset();const event={kind:"message",id:"large-file",sender:driver,recipient:"shared",text:"",attachment:true,files:[{id:"large",name:"large.pdf",mimeType:"application/pdf",size:21*1024*1024}]};P.receivePhoneEvent("rich",event);
 for(let i=0;i<3;i++){D.run("UPDATE phone_media_inbox SET retry_at=0");await Media.processPhoneMedia();}assert.equal(D.one("SELECT status FROM phone_media_inbox").status,"failed");assert.equal(D.one("SELECT count(*) n FROM queued").n,0);assert.match(D.one("SELECT content FROM phone_chat_outbox").content,/couldn't process/);
 reset();P.receivePhoneEvent("rich",{...event,id:"old-route"});const rev=D.getSetting("phone_chat_revision");D.setSetting("phone_chat_revision","changed");await Media.processPhoneMedia();assert.equal(D.one("SELECT status FROM phone_media_inbox").status,"cancelled");D.setSetting("phone_chat_revision",rev);
});
test("outgoing files snapshot bytes and reject escaping symlinks and oversized files",async()=>{
 reset();const work=`${root}/bots/${chief.id}/work`;mkdirSync(work,{recursive:true});writeFileSync(`${work}/report.pdf`,"original");Rich.queuePhoneFile(phone,"/bot/work/report.pdf","application/pdf");writeFileSync(`${work}/report.pdf`,"changed");await P.flushPhoneChat();assert.equal(calls[0].kind,"file");assert.equal(calls[0].bytes.toString(),"original");
 writeFileSync(`${root}/outside.txt`,"private");symlinkSync(`${root}/outside.txt`,`${work}/escape`);assert.throws(()=>Rich.queuePhoneFile(phone,"escape"),/inside your workspace/);assert.throws(()=>Rich.queuePhoneFile(phone,`${root}/outside.txt`),/inside your workspace/);
 writeFileSync(`${work}/large`,"");truncateSync(`${work}/large`,21*1024*1024);assert.throws(()=>Rich.queuePhoneFile(phone,"large"),/20 MiB/);
});
test("native replies only target known incoming messages in the current conversation",async()=>{
 reset();assert.throws(()=>Rich.queuePhoneReply(phone,"unknown","Hello"),/Unknown message/);Rich.queuePhoneReply(phone,"first","Specific answer");await P.flushPhoneChat();assert.deepEqual(calls,[{kind:"reply",target:"first",text:"Specific answer"}]);
});
test("Shortcuts tokens are revocable, route-bound and cannot approve actions or replay observations",()=>{
 reset();const config=Device.rotateDeviceToken(),body={id:"arrival",timestamp:new Date().toISOString(),event:"arrived",location:{latitude:1,longitude:2,label:"Office"}};
 assert.throws(()=>Device.receiveDeviceEvent("Bearer wrong",body),/Invalid device token/);assert.equal(Device.receiveDeviceEvent(`Bearer ${config.token}`,body).queued,true);assert.equal(Device.receiveDeviceEvent(`Bearer ${config.token}`,body).duplicate,true);assert.equal(D.one("SELECT trigger FROM queued").trigger,"phone_device");
 assert.throws(()=>Device.receiveDeviceEvent(`Bearer ${config.token}`,{...body,id:"stale",timestamp:"2000-01-01T00:00:00Z"}),/within five minutes/);assert.throws(()=>Device.receiveDeviceEvent(`Bearer ${config.token}`,{...body,id:"bad",location:{latitude:100,longitude:2}}),/valid device event/);
 const other=Device.rotateDeviceToken();assert.throws(()=>Device.receiveDeviceEvent(`Bearer ${config.token}`,body),/Invalid device token/);assert.ok(other.token!==config.token);assert.equal(Device.deviceConfig().token,undefined);Device.disableDevice();assert.throws(()=>Device.receiveDeviceEvent(`Bearer ${other.token}`,body),/Invalid device token/);
});
test("urgent notifications obey the cap and only bypass quiet hours after explicit opt-in",async()=>{
 reset();const clock=new Date(),h=clock.getUTCHours(),m=clock.getUTCMinutes();A.setPhoneActivity({maxDaily:1,quietStart:`${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`,quietEnd:`${String((h+1)%24).padStart(2,"0")}:${String(m).padStart(2,"0")}`});
 A.notifyPhone("urgent","Service failed",{priority:"urgent"});assert.equal(A.notifyPhone("second","Another alert",{priority:"urgent"}),false);await P.flushPhoneChat();assert.equal(calls.length,0);A.setPhoneActivity({urgentQuiet:true});await P.flushPhoneChat();assert.equal(calls[0].text,"Service failed");
});
test("Photon retains attachment metadata, albums and contact data but does not invent incoming reply references",()=>{
 const body={event:"messages",space:{id:"dm",platform:"iMessage",type:"dm",phone:"shared"},message:{id:"media",direction:"inbound",sender:{id:driver,platform:"imessage"},content:{type:"attachment",id:"file",name:"voice.m4a",mimeType:"audio/mp4",size:200}}};
 assert.equal(photonAdapter.parseWebhook(body).files[0].id,"file");body.message.content={type:"group",items:[{content:{type:"attachment",id:"a",name:"a.png",mimeType:"image/png"}}]};assert.equal(photonAdapter.parseWebhook(body).files.length,1);
 body.message.content={type:"contact",name:{first:"Sam"},phones:[{value:"+15555550105"}]};assert.match(photonAdapter.parseWebhook(body).text,/Sam/);
 body.message.content={type:"text",text:"Yes"};assert.equal(photonAdapter.parseWebhook(body).replyTo,undefined);
});
test("group assistants require driver-discovered conversations, isolate memory and deny private tools and commands",async()=>{
 reset();const old=S.phoneChatRoute();D.setSetting("phone_chat_provider","photon");
 try {
 assert.throws(()=>Groups.addPhoneGroup({id:"unknown",name:"Shared helper",members:[],weeklyCap:1}),/Send a message yourself/);
 const event={kind:"message",id:"group-discover",spaceId:"opaque-group",sender:driver,recipient:"shared",text:"Hello group",attachment:false};assert.equal(P.receivePhoneEvent("photon",event).ignored,true);
 Groups.addPhoneGroup({id:"opaque-group",name:"Shared helper",members:["+15555550103"],weeklyCap:1});const group=D.one("SELECT * FROM phone_groups WHERE id='opaque-group'"),bot=C.getBot(group.bot_id);
 assert.ok(bot.private);assert.notEqual(bot.id,chief.id);assert.equal(bot.engram_household,false);assert.deepEqual(bot.mcp,[]);
 const tools=dynamicTools(bot,{browser:[{name:"browser_navigate"}],computer:[]},{engram:true,claude:true});assert.ok(tools.length>0);assert.ok(tools.every(t=>Groups.GROUP_TOOLS.has(t.name)));assert.ok(!tools.some(t=>/phone_notify|ask_crew|browser/.test(t.name)));
 assert.equal(await gate({bot},group.thread_id,{kind:"shell",command:"whoami"},{kind:"command",title:"Command",detail:{}}),false);
 const blocked=await dynamicTool({bot},group.thread_id,{tool:"manage_tasks",arguments:{action:"list"}});assert.match(JSON.stringify(blocked),/unavailable/);
 assert.equal(P.receivePhoneEvent("photon",{...event,id:"stranger",sender:"+15555550104"}).ignored,true);assert.equal(P.receivePhoneEvent("photon",{...event,id:"allowed",sender:"+15555550103"}).threadId,group.thread_id);
 assert.doesNotMatch(C.instructions(bot,[]),/private preferences/);assert.match(C.instructions(bot,[]),/isolated assistant/);
 S.queuePhoneEvent(990001,group.thread_id,"agent",{text:"Shared reply"});assert.equal(D.one("SELECT space_id FROM phone_chat_outbox WHERE event_id=990001").space_id,"opaque-group");assert.equal(S.phoneRelatedThread(group.thread_id),false);
 D.run("UPDATE phone_groups SET enabled=0 WHERE id=?",group.id);assert.equal(startQueued(group.thread_id),false);
 }finally{D.setSetting("phone_chat_provider",old.provider);}
});
test("device and group configuration endpoints require the driver session and never return saved tokens",async()=>{
 const request=(path,method="GET",body,session=false)=>api.fetch(new Request(`https://pitcrew.example.com/api/phone-chat/${path}`,{method,headers:{"content-type":"application/json","x-pitcrew":"1",...(session?{cookie:`pc_s=${auth.newSession()}`}:{})},...(body?{body:JSON.stringify(body)}:{})}),{outgoing:{headersSent:false}});
 assert.equal((await request("device/token","POST")).status,401);assert.equal((await request("groups","POST",{})).status,401);assert.equal((await request("device")).status,401);const d=await(await request("device","GET",null,true)).json();assert.equal(d.token,undefined);
});

test("Photon native voice webhooks reach local transcription and include uncertainty in the queued transcript",async()=>{
 reset();A.setPhoneActivity({voice:true});const previous=globalThis.fetch,old=process.env.PITCREW_SPEECH_URL;process.env.PITCREW_SPEECH_URL="http://speech:8090";
 download=async()=>Buffer.from("audio bytes");const requests=[];globalThis.fetch=async(url,init)=>{requests.push([url,init.body.byteLength]);return Response.json({text:"Remind me to review the report"});};
 try{const event=photonAdapter.parseWebhook({event:"messages",space:{id:"dm",platform:"imessage",type:"dm",phone:"shared"},message:{id:"voice-input",direction:"inbound",sender:{id:driver,platform:"imessage"},content:{type:"voice",id:"voice",mimeType:"audio/x-caf",duration:4,size:11}}});assert.equal(event.files[0].name,"voice.m4a");P.receivePhoneEvent("rich",event);await Media.processPhoneMedia();assert.deepEqual(requests,[["http://speech:8090/transcribe",11]]);assert.match(D.one("SELECT text FROM queued").text,/Remind me to review/);assert.match(D.one("SELECT text FROM queued").text,/recognition errors/);}finally{globalThis.fetch=previous;if(old===undefined)delete process.env.PITCREW_SPEECH_URL;else process.env.PITCREW_SPEECH_URL=old;}
});
test("Photon voice albums preserve metadata and undownloadable voice messages retain the attachment fallback",()=>{
 const body={event:"messages",space:{id:"dm",platform:"imessage",type:"dm",phone:"shared"},message:{id:"voice-album",direction:"inbound",sender:{id:driver,platform:"imessage"},content:{type:"group",items:[{content:{type:"voice",id:"voice-file",name:"recording.caf",mimeType:"audio/x-caf",size:20}}]}}};
 assert.equal(photonAdapter.parseWebhook(body).files[0].name,"recording.caf");body.message.content={type:"voice",mimeType:"audio/mp4"};const event=photonAdapter.parseWebhook(body);assert.equal(event.attachment,true);assert.equal(event.files,undefined);
 body.message.content={type:"voice",id:"invalid",mimeType:"text/html"};assert.throws(()=>photonAdapter.parseWebhook(body),/Invalid attachment metadata/);
});
test("read acknowledgements require both opt-in and an active turn and never mean approval",async()=>{
 reset();P.receivePhoneEvent("rich",{kind:"message",id:"read-this",sender:driver,recipient:"shared",text:"Review later",attachment:false});await P.refreshPhoneRead();assert.equal(calls.length,0);A.setPhoneActivity({readReceipts:true});await P.refreshPhoneRead();assert.equal(calls.length,0);active.set(phone,{});
 try{await P.refreshPhoneRead();await P.refreshPhoneRead();assert.deepEqual(calls,[{kind:"read",target:"read-this"}]);}finally{active.delete(phone);}
});

test("device-triggered replies use the same daily attention budget as other background updates",()=>{
 reset();A.setPhoneActivity({maxDaily:1});const turn=D.uid("tu");D.run("INSERT INTO turns(id,thread_id,bot_id,status,trigger,started_at) VALUES(?,?,?,'completed','phone_device',?)",turn,phone,chief.id,D.now());
 for(const text of ["Useful arrival follow-up","Another follow-up","QUIET"]){const e=Number(D.run("INSERT INTO events(thread_id,turn_id,kind,data,ts) VALUES(?,?,'agent',?,?)",phone,turn,JSON.stringify({text}),D.now()).lastInsertRowid);S.queuePhoneEvent(e,phone,"agent",{text});}
 assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n,1);assert.equal(D.one("SELECT background FROM phone_chat_outbox").background,1);
});
