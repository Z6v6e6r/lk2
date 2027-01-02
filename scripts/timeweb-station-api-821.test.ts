import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const harness = `
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {station821,validateStationRequest,stationSource,webController831,verifyStationPair,switchStationApi,checkStationDirectory,checkExcluded,verifyCupReceipt,checkStationGeneration,stationLock,readStationLock,checkStationRunway,runStationApi} from './scripts/timeweb-station-api-821.js';
import {WEB831,snapshot820Backend,verify820Decision} from './scripts/timeweb-web-820.js';
import {WEB831_SCHEMA} from './scripts/timeweb-api-web-upgrade.js';
import {runCriticalWebTransition,observeCriticalWeb} from './scripts/timeweb-critical-web.js';
const hash=v=>createHash('sha256').update(v).digest('hex');
const now=Date.now();
const op={...station821,controllerSha:'c'.repeat(40),controllerSourceCiRunId:'456',
 apiId:'1'.repeat(64),stagedApiId:'2'.repeat(64),webId:'3'.repeat(64),priorReceiptSha256:'4'.repeat(64),
 excludedSha256:'5'.repeat(64),restoreSha256:'6'.repeat(64),cupReceiptSha256:'7'.repeat(64),expiresAt:new Date(now+3600000).toISOString()};
const env=['TENANT_KEY=local','PROFILE_EDITOR_ENABLED=true','PROFILE_EMAIL_VERIFICATION_ENABLED=false'];
const token='z'.repeat(43);
const pair=[false,true].map(next=>({
 Id:next?op.stagedApiId:op.apiId,Name:next?'/phub-api-821':'/phub-api',RestartCount:0,
 State:{Running:!next,Status:next?'created':'running',Health:{Status:'healthy'}},
 ImageManifestDescriptor:{digest:next?'sha256:da49222bd011b1a3cc6fdbd906de03cbe8530e9c3edd9d83dcf1eadd61b50b4d':'sha256:2f4260629535749423c791c7a29b59f4d8ba36726c3f5ff62c3def53eb5d7618'},
 Config:{Image:next?'ghcr.io/z6v6e6r/phub-api@sha256:1181e821f5de6b1f2b8eba99450b65ac0d45ea10b7deb77a31a93084cbb9422a':WEB831.apiImage,
 Labels:{'org.opencontainers.image.source':'https://github.com/Z6v6e6r/lk2','org.opencontainers.image.version':'test',
 'org.opencontainers.image.revision':next?op.candidateSha:WEB831.apiSource},
 Env:next?[...env,'SUPPORT_STATIONS_ENABLED=true','SUPPORT_STATIONS_TENANT_KEY=local','SUPPORT_LEGACY_BASE_URL=https://padlhub.su/api/support/lk2','SUPPORT_STATIONS_TOKEN='+token,'SUPPORT_STATIONS_MEDIA_HOST=s3.twcstorage.ru']:[...env,'SUPPORT_STATIONS_ENABLED=false']},
 HostConfig:{NetworkMode:'phub-timeweb-beta',OomKillDisable:null,Privileged:false},
 Mounts:[{Destination:'/run/ph-history',RW:false},{Destination:'/run/phub-customer',RW:false}],
 NetworkSettings:{Networks:{'phub-timeweb-beta':{Aliases:['api','phub-api'],IPAMConfig:{IPv4Address:'172.30.26.12'}}}}
}));
const inspect=()=>{verifyStationPair(...pair,op,true);return structuredClone(pair);};
const calls=[];
function docker([verb,id,target]){
 const row=pair.find(x=>x.Id===id);
 assert.ok(row);
 calls.push(verb);
 if(verb==='stop')Object.assign(row.State,{Status:'exited',Running:false});
 else if(verb==='rename')row.Name='/'+target;
 else if(verb==='start')Object.assign(row.State,{Status:'running',Running:true});
 else assert.fail();
 assert.ok(pair.filter(x=>x.State.Running).length<=1);
}
`;

function scenario(body: string) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', harness + body], {
    encoding: 'utf8',
  });
  expect(r.status, r.stderr).toBe(0);
}

describe('API #821 after Web #832', () => {
  it('binds only the reviewed operation, source, approval and endpoint', () =>
    scenario(`
 validateStationRequest(op);
 const start=new Date().toISOString();
 checkStationGeneration({State:{StartedAt:start}},start);
 assert.throws(()=>checkStationGeneration({State:{StartedAt:'other'}},start),/RESTARTED/);
 assert.throws(()=>checkStationGeneration({State:{}},undefined),/RESTARTED/);
 checkStationRunway(op,now);
 assert.throws(()=>checkStationRunway(op,now+3000000),/APPROVAL_WINDOW/);
 const request=Buffer.from(JSON.stringify(op));
 const plan={schema:'PHUB_STATION_API_821_PLAN_V1',operationSha256:hash(request)};
 const pointer=stationLock(request,plan);
 assert.deepEqual(readStationLock(pointer),{bytes:request,plan});
 for(const change of [{planPath:'/tmp/other'},{request:'AA=='},{planSha256:'0'.repeat(64)},{schema:'WEB'}])
   assert.throws(()=>readStationLock(Buffer.from(JSON.stringify({...JSON.parse(pointer),...change})+String.fromCharCode(10))));
 for(const change of [{component:'web'},{apiId:op.webId},{serverId:1},{candidateSha:WEB831.runtimeSource},{manifestSha256:op.restoreSha256},{worker:true},{controllerSourceCiRunId:0},{stagedApiId:op.apiId}])
  assert.throws(()=>validateStationRequest({...op,...change}));
 const base='4c72c4ffc92a7a739c53448797376794b3b7d553', predecessor='d'.repeat(40);
 const tree='66436c33d7545810daeb53350b9e8247cc002998';
 const fixture={'HEAD^1':predecessor,[predecessor+'^1']:base,[predecessor+'^{tree}']:tree};
 const git=(change={})=>([command,ref])=>{assert.equal(command,'rev-parse');return {...fixture,...change}[ref]};
 assert.equal(webController831(git()),predecessor);
 for(const change of [{'HEAD^1':base},{'HEAD^1':'main'},{[predecessor+'^1']:op.controllerSha},{[predecessor+'^{tree}']:op.candidateTree}])
  assert.throws(()=>webController831(git(change)),/WEB_CONTROLLER/);
 assert.throws(()=>stationSource(op,()=>op.controllerSha));
 const bytes=Buffer.from(JSON.stringify(op));
 const approval={schema:'PHUB_STATION_API_821_DECISION_V1',receivedAt:new Date(now).toISOString(),expiresAt:op.expiresAt,owner:'owner',messageRef:'test',operationSha256:hash(bytes),ownerMessageSha256:'a'.repeat(64),controllerSha:op.controllerSha,providerMonitoring:'DIRECT_API_WEB_900_SECONDS',alertTest:'NO_INDUCED_INCIDENT'};
 verify820Decision(approval,bytes,op);
 assert.throws(()=>verify820Decision({...approval,schema:'PHUB_WEB_831_DIRECT_DECISION_V1'},bytes,op));
 await assert.rejects(runStationApi('deploy','invalid'),/ENTRY/);
 `));
  it('rejects non-chat changes, duplicate keys, endpoint substitution and an enabled rollback API', () =>
    scenario(`
 inspect();
 for(const modify of [
 p=>p[0].Config.Env[3]='SUPPORT_STATIONS_ENABLED=true',
 p=>p[1].Config.Env.push('TENANT_KEY=local'),
 p=>p[1].Config.Env[1]='PROFILE_EDITOR_ENABLED=false',
 p=>p[1].Config.Env[4]='SUPPORT_STATIONS_TENANT_KEY=other',
 p=>p[1].Config.Env[5]='SUPPORT_LEGACY_BASE_URL=https://example.invalid',
 p=>p[1].Config.Env[6]='SUPPORT_STATIONS_TOKEN=short',
 p=>p[1].Config.Env[7]='SUPPORT_STATIONS_MEDIA_HOST=other.invalid',
 p=>p[1].Config.Env.push('SUPPORT_STATIONS_TOKEN_FILE=/x'),
 p=>p[1].HostConfig.Privileged=true,p=>p[1].Mounts[0].RW=true,
 p=>p[1].ImageManifestDescriptor.digest=p[0].ImageManifestDescriptor.digest,
 p=>p[1].Name='/phub-worker',p=>p[1].Config.Cmd=['other'],
 p=>p[1].NetworkSettings.Networks['phub-timeweb-beta'].Aliases.push('web')
 ]){
 const rows=structuredClone(pair);modify(rows);
 assert.throws(()=>verifyStationPair(...rows,op),e=>!e.message.includes(token));
 }
 `));
  it('preserves the Web, storage and background services across activation', () =>
    scenario(`
 const rows=['web','worker','realtime','pg','clamav','rabbit','redis'].map((n,i)=>({
 Id:String(i+3).repeat(64),Name:'/phub-'+n,Config:{Image:WEB831.nextImage},
 ImageManifestDescriptor:{digest:WEB831.platformDigest},NetworkSettings:{Networks:{}},Mounts:[],State:{Running:true,Status:'running'},RestartCount:0}));
 rows.find(r=>r.Name==='/phub-rabbit').RestartCount=1;
 op.excludedSha256=snapshot820Backend(rows,WEB831_SCHEMA);
 for(const api of pair)assert.equal(checkExcluded([api,...rows],op),rows[3].Id);
 assert.throws(()=>checkExcluded(rows.slice(1),op));
 for(const row of rows){row.State.StartedAt='changed';assert.throws(()=>checkExcluded(rows,op));delete row.State.StartedAt;}
 `));
  it('refuses stale CUP results, partial directories, aliases and foreign tenants', () =>
    scenario(`
 const receipt={schema:'PHUB_STATION_CUP_370_CHAT_V1',target:'lk-primary-147',base:'a320d79971601249e57a6c7868723e201ac11f56',manifest:'7aafc2f52f157f2ff687e2e7abe57ed59c89fa9075590715abb45ed75717ae6d',checkedAt:new Date(now).toISOString(),completedPasses:2,accept:'verified',generation:'a'.repeat(32),remainingPayments:0,watch:'success',renew:'success',routes:13,academy:4,legacyFilters:5,historyConflicts:0,unverified:0,verified:true};
 const verify=(r,t=now)=>{const bytes=Buffer.from(JSON.stringify(r));verifyCupReceipt(bytes,{...op,cupReceiptSha256:hash(bytes)},t)};
 verify(receipt);
 for(const delta of [{base:'other'},{accept:'denied'},{remainingPayments:1},{generation:''},{STOP:true},{checkedAt:new Date(now+1).toISOString()},{watch:'failed'},{unverified:1},{completedPasses:1},{routes:12},{historyConflicts:1}])assert.throws(()=>verify({...receipt,...delta}));
 assert.throws(()=>verify(receipt,now+480000));
 for(const result of ['t\\n','t\\n'+('foreign|id|bad\\n').repeat(13)]){
 let input;
 assert.throws(()=>checkStationDirectory('local',op.apiId,(args,opts)=>{input=opts.input;return result}),/DIRECTORY/);
 assert.match(input,/^BEGIN READ ONLY;/);
 assert.match(input,/support_station/);assert.doesNotMatch(input,/game_station|INSERT|DELETE|UPDATE/);
 }
 assert.throws(()=>checkStationDirectory("invalid'",op.apiId,()=>assert.fail()),/TENANT/);
 `));
  it('restores by ID after every ambiguous stop, park, rename and start', () =>
    scenario(`
 const original=structuredClone(pair);
 for(let fail=1;fail<=4;fail++){
 pair.splice(0,2,...structuredClone(original));calls.length=0;
 assert.throws(()=>switchStationApi(inspect,args=>{docker(args);if(calls.length===fail) throw Error('lost ack')},false),/lost ack/);
 switchStationApi(inspect,docker,true);
 assert.equal(pair[0].Name,'/phub-api');assert.equal(pair[0].State.Running,true);
 assert.equal(pair[1].State.Running,false);assert.equal(pair[1].Name,'/phub-api-821');
 }
 `));
  it('requires 61 observed rounds and rolls back a late failure without a second deploy', () =>
    scenario(`
 let time=0,count=0;
 const observation=await observeCriticalWeb({now:()=>time,sleep:ms=>{time+=ms},probe:()=>{count++;return 5},attest:()=>{}},true);
 assert.equal(observation.samples.length,61);assert.equal(count,244);assert.equal(time,900000);
 const noop=()=>{},phases=[];
 const ops={attestPrevious:noop,attestBackend:noop,authorizeActivation:noop,preflight:noop,pull:noop,artifactSmoke:noop,
 journal:phase=>phases.push(phase),activate:mark=>{mark();switchStationApi(inspect,docker,false);},observe:()=>{throw Error('drift')},
 rollback:()=>switchStationApi(inspect,docker,true),unlock:noop};
 await assert.rejects(runCriticalWebTransition(ops,'deploy','PREPARED'),/drift/);
 assert.deepEqual(phases,['ACTIVATING','OBSERVING','ROLLBACK_INTENT','ROLLED_BACK']);
 assert.equal(pair[0].State.Running,true);
 await runCriticalWebTransition(ops,'reconcile','ROLLED_BACK');
 assert.equal(phases.at(-1),'RECONCILED');
 `));
});
