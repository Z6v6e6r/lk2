import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function scenario(code: string) {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import {validateCriticalWebOperation, validateWebControllerDelta, validateCriticalWebRequestStat,
      validateCriticalWebSource, WEB_CONTROLLER_FILES, validateCriticalWebReceipt, validateCriticalWebRecoveryImages, validateCriticalWebSuccessEvidence, runCriticalWebTransition, observeCriticalWeb, WEB_COMPATIBILITY} from './scripts/timeweb-critical-web.js';
    ${code}`,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
}
const fixture = `
  const now=Date.parse('2026-10-10T10:00:00.000Z');
  const sha='a'.repeat(40); const source=WEB_COMPATIBILITY.baselineSource;
  const op={schema:'PHUB_TIMEWEB_CRITICAL_WEB_OPERATION_V1',target:{hostname:'lk2.padlhub.su',serverId:8886471,projectId:262717},component:'web',controllerSha:sha,controllerSourceCiRunId:'11',candidateSha:sha,candidateTree:'b'.repeat(40),sourceCiRunId:'11',publicationRunId:'22',artifactId:'33',artifactDigest:'sha256:'+'c'.repeat(64),manifestSha256:'d'.repeat(64),
    expectedApi:{id:'e'.repeat(64),image:'ghcr.io/z6v6e6r/phub-api@sha256:'+'1'.repeat(64),releaseId:source+'-44-1'},
    expectedWeb:{id:'f'.repeat(64),image:'ghcr.io/z6v6e6r/phub-web@sha256:'+'2'.repeat(64),releaseId:source+'-44-1'},
    expiresAt:'2026-10-10T10:40:00.000Z',confirmation:'UPGRADE_WEB_AAAAAAAAAAAA_FROM_222222222222_KEEP_API_'+source.slice(0,12).toUpperCase()};
`;
const operations = `
  const calls=[];
  const names=['preflight','pull','artifactSmoke','authorizeActivation','activate','observe','attestCandidate','attestPrevious','attestBackend','rollback','unlock'];
  const ops=Object.fromEntries(names.map(name=>[name,async()=>{calls.push(name);} ]));
  ops.activate=async(markMutating)=>{calls.push('activate');markMutating();};
  ops.journal=async(status)=>calls.push(status);
`;
describe('closed critical Web delivery', () => {
  it('rejects scope, source, target, provenance, expiry and authorization drift', () =>
    scenario(
      fixture +
        `
    assert.equal(validateCriticalWebOperation(op,now),op);
    for (const change of [v=>v.extra='ignored',v=>v.component='api',v=>v.target.hostname='other.invalid',v=>v.target.serverId=1,v=>v.candidateSha='b'.repeat(40),v=>v.sourceCiRunId='12',v=>v.publicationRunId=22,v=>v.artifactDigest='latest',v=>v.manifestSha256='',v=>v.expectedApi.releaseId='b'.repeat(40)+'-44-1',v=>v.expectedWeb.image='ghcr.io/z6v6e6r/phub-web:latest',v=>v.expectedApi.id='',v=>v.expiresAt='2026-10-10T10:10:00.000Z',v=>v.expiresAt='2026-10-10T12:00:00.000Z',v=>v.confirmation='yes']) {
      const changed=structuredClone(op);change(changed);assert.throws(()=>validateCriticalWebOperation(changed,now));
    }
    // Recovery can restore the old Web after expiry; it cannot replay deployment.
    validateCriticalWebOperation({...op,expiresAt:'2026-10-09T10:00:00.000Z'});
    assert.throws(()=>validateCriticalWebOperation({...op,expiresAt:'2026-10-09T10:00:00.000Z'},now));
  `,
    ));
  it('freezes every build input beyond the reviewed whole-runtime anchor', () =>
    scenario(`
    validateWebControllerDelta([{status:'A',path:'scripts/timeweb-critical-web.js'},{status:'M',path:'docs/runbooks/timeweb-standard-delivery.md'}]);
    assert.equal(WEB_CONTROLLER_FILES.size,14);
    for (const path of ['.github/workflows/publish-timeweb-amd64-images.yaml','scripts/timeweb-amd64-publication-workflow.test.ts']) {
      for (const status of ['A','M']) validateWebControllerDelta([{status,path}]);
      for (const status of ['R100','D','T','C100']) assert.throws(()=>validateWebControllerDelta([{status,path}]));
    }
    for (const path of ['package-lock.json','package.json','apps/web/src/styles.css','apps/web/src/auth-gateway.ts','apps/web/Dockerfile','contracts/openapi/user/v2/openapi.yaml','packages/api-sdk/src/index.ts','.github/workflows/reconcile-timeweb-amd64-publication.yaml','.github/workflows/publish-timeweb-amd64-images.yml','scripts/timeweb-amd64-publication-workflow.test.js','scripts/timeweb-amd64-registry-custody-retry.sh','scripts/presentation-boundary.js']) assert.throws(()=>validateWebControllerDelta([{status:'M',path}]));
    for (const status of ['R100','D','T','C100']) assert.throws(()=>validateWebControllerDelta([{status,path:'scripts/timeweb-critical-web.js'}]));
  `));
  it('requires regular non-executable blobs for each inert publisher path', () => {
    const raw = spawnSync(
      'git',
      [
        'diff',
        '--raw',
        '--no-abbrev',
        '--no-renames',
        '-z',
        '0d6078be7a50ed3f5761d66071527be003bd568f',
        '8960afe24211372320006fc4c5b18905923672f5',
      ],
      { encoding: 'utf8' },
    );
    expect(raw.status, raw.stderr).toBe(0);
    scenario(
      fixture +
        `
      const raw=${JSON.stringify(raw.stdout.trim())};
      for (const path of ['.github/workflows/publish-timeweb-amd64-images.yaml','scripts/timeweb-amd64-publication-workflow.test.ts']) {
        for (const mode of ['100644','100755','120000','160000']) {
          const runGit=args=>args[0]==='rev-parse' ? args[1]===op.candidateSha+'^{tree}' ? op.candidateTree : args[1]===WEB_COMPATIBILITY.baselineSource+'^{tree}' ? WEB_COMPATIBILITY.baselineTree : WEB_COMPATIBILITY.runtimeTree : args[0]==='diff' ? args.includes('--raw') ? raw : 'M\\0'+path+'\\0' : args[0]==='ls-tree' ? mode+' blob '+'e'.repeat(40)+'\\t'+path : '';
          if (mode==='100644') validateCriticalWebSource(op,runGit);
          else assert.throws(()=>validateCriticalWebSource(op,runGit),/CONTROLLER_FILE_MODE/);
        }
      }
    `,
    );
  });
  it('rejects substituted trees and raw runtime proof before any activation', () =>
    scenario(
      fixture +
        `
    assert.throws(()=>validateCriticalWebSource(op,()=>''),/SOURCE_TREE/);
    const git=args=>args[0]==='rev-parse' ? args[1]===op.candidateSha+'^{tree}' ? op.candidateTree : args[1]===WEB_COMPATIBILITY.baselineSource+'^{tree}' ? WEB_COMPATIBILITY.baselineTree : WEB_COMPATIBILITY.runtimeTree : args[0]==='diff' ? 'changed' : '';
    assert.throws(()=>validateCriticalWebSource(op,git),/RUNTIME_PROOF/);
  `,
    ));
  it('rejects symlinks, hardlinks, non-root inputs and permissive request files', () =>
    scenario(`
    const info={isFile:()=>true,isSymbolicLink:()=>false,uid:0,gid:0,nlink:1,mode:0o100600,size:1};
    validateCriticalWebRequestStat(info);
    for (const change of [{isFile:()=>false},{isSymbolicLink:()=>true},{uid:501},{gid:501},{nlink:2},{mode:0o100644},{size:0},{size:65537}]) assert.throws(()=>validateCriticalWebRequestStat({...info,...change}));
  `));
  it('journals before up, publishes nothing and finishes only after backend attestation', () =>
    scenario(
      operations +
        `
    assert.equal(await runCriticalWebTransition(ops,'deploy','PREPARED'),'SUCCESS');
    assert.deepEqual(calls,['attestPrevious','preflight','pull','artifactSmoke','authorizeActivation','ACTIVATING','activate','OBSERVING','observe','attestCandidate','attestBackend','SUCCESS','unlock']);
  `,
    ));
  it.each([
    'preflight',
    'authorizeActivation',
    'pull',
    'artifactSmoke',
    'activate',
    'observe',
    'attestCandidate',
    'attestBackend',
  ])('handles failure at %s without changing another service', (failure) =>
    scenario(
      operations +
        `
      const original=ops.${failure};let failed=false;ops.${failure}=async(...args)=>{await original(...args);if(!failed){failed=true;throw Error('fixture');}};
      await assert.rejects(()=>runCriticalWebTransition(ops,'deploy','PREPARED'));
      assert.equal(calls.includes('rollback'),${['activate', 'observe', 'attestCandidate', 'attestBackend'].includes(failure)});
      assert(!calls.includes('unlock'));assert(!calls.includes('SUCCESS'));
      assert(calls.includes(${JSON.stringify(['activate', 'observe', 'attestCandidate', 'attestBackend'].includes(failure) ? 'ROLLED_BACK' : 'PREPARATION_FAILED')}));
    `,
    ),
  );
  it('retains uncertainty on failed rollback, and never retries a recovery up', () =>
    scenario(
      operations +
        `
    ops.rollback=async()=>{calls.push('rollback');throw Error('fixture');};
    await assert.rejects(()=>runCriticalWebTransition(ops,'recover','OBSERVING'),/ROLLBACK_UNPROVEN/);
    assert.equal(calls.filter(v=>v==='rollback').length,1);assert(calls.includes('ROLLBACK_FAILED'));assert(!calls.includes('unlock'));
  `,
    ));
  it('reconciles terminal receipts without up and does not rollback after durable SUCCESS unlock failure', () =>
    scenario(
      operations +
        `
    await runCriticalWebTransition(ops,'reconcile','SUCCESS');assert(!calls.includes('activate'));assert(!calls.includes('rollback'));assert(calls.includes('unlock'));
    calls.length=0;ops.unlock=async()=>{calls.push('unlock');throw Error('fsync fixture');};
    await assert.rejects(()=>runCriticalWebTransition(ops,'deploy','PREPARED'));
    assert(calls.includes('SUCCESS'));assert(!calls.includes('rollback'));assert(!calls.includes('ROLLBACK_INTENT'));
  `,
    ));
  it('aborts incomplete preparation without up and rejects recovery of unknown phases', () =>
    scenario(
      operations +
        `
    await runCriticalWebTransition(ops,'recover','PREPARED');assert.deepEqual(calls,['attestPrevious','attestBackend','ABORTED']);
    for (const mode of ['deploy','recover','reconcile']) await assert.rejects(()=>runCriticalWebTransition(ops,mode,'UNKNOWN'));
  `,
    ));
  it('requires 900 seconds, private/public samples, fresh attestations and latency budgets', () =>
    scenario(`
    let clock=0;let attests=0;const probes=[];
    const ops={now:()=>clock,sleep:async ms=>{clock+=ms;},attest:async()=>{attests++;},probe:async(s,p)=>{probes.push([s,p]);return 10;}};
    const result=await observeCriticalWeb(ops);assert.equal(clock,900000);assert.equal(result.samples.length,61);assert.equal(probes.length,244);assert.equal(attests,62);
    clock=0;await assert.rejects(()=>observeCriticalWeb({...ops,probe:async()=>2000}),/LATENCY_THRESHOLD/);
    clock=0;await assert.rejects(()=>observeCriticalWeb({...ops,sleep:async()=>{}}),/OBSERVATION_WINDOW/);
    await assert.rejects(()=>observeCriticalWeb({...ops,attest:async()=>{throw Error('backend drift');}}),/backend drift/);
  `));
  it('stops stale-Web/expired-authority races before pull or up, without restoring a stale baseline', () =>
    scenario(
      operations +
        `
    ops.attestPrevious=async()=>{calls.push('attestPrevious');throw Error('post-lock drift');};
    await assert.rejects(()=>runCriticalWebTransition(ops,'deploy','PREPARED'));
    assert(!calls.includes('pull'));assert(!calls.includes('ACTIVATING'));assert(!calls.includes('rollback'));
    calls.length=0;ops.attestPrevious=async()=>{};
    ops.authorizeActivation=async()=>{calls.push('authorizeActivation');throw Error('drift after smoke');};
    await assert.rejects(()=>runCriticalWebTransition(ops,'deploy','PREPARED'));
    assert(calls.includes('artifactSmoke'));assert(!calls.includes('ACTIVATING'));assert(!calls.includes('activate'));assert(!calls.includes('rollback'));
    calls.length=0;ops.authorizeActivation=async()=>{};
    ops.activate=async()=>{calls.push('pre-up gate');throw Error('immediate drift');};
    await assert.rejects(()=>runCriticalWebTransition(ops,'deploy','PREPARED'));
    assert(!calls.includes('rollback'));assert(calls.includes('PREPARATION_FAILED'));
  `,
    ));
  it('validates strict terminal receipt schema and preserves its observation time', () =>
    scenario(`
    const {createHash}=await import('node:crypto');const bytes=Buffer.from('synthetic');const h=createHash('sha256').update(bytes).digest('hex');
    const receipt={schema:'PHUB_TIMEWEB_CRITICAL_WEB_RECEIPT_V1',status:'SUCCESS',planSha256:h,operationSha256:h,observedAt:'2026-10-10T10:00:00.000Z',userOutcome:'requires-product-feedback',observationSha256:h,providerSha256:h,alertSha256:h};
    validateCriticalWebReceipt(receipt,h,h,()=>bytes);
    for (const change of [{extra:true},{planSha256:'wrong'},{operationSha256:'wrong'},{observedAt:'invalid'},{status:'UNKNOWN'},{reconciledAt:receipt.observedAt}]) assert.throws(()=>validateCriticalWebReceipt({...receipt,...change},h,h,()=>bytes));
    validateCriticalWebReceipt({...receipt,status:'RECONCILED',reconciledStatus:'SUCCESS',reconciledAt:'2026-10-10T10:30:00.000Z'},h,h,()=>bytes);
  `));
  it('rejects duplicate or foreign Web containers without mutation while allowing a missing failed target', () =>
    scenario(`
    const plan={candidate:{image:'candidate',releaseId:'new'},previous:{web:{image:'previous',releaseId:'old'}}};
    const row={Config:{Image:'candidate',Labels:{'phub.release-id':'new'}}};
    validateCriticalWebRecoveryImages([],plan);validateCriticalWebRecoveryImages([row],plan);
    assert.throws(()=>validateCriticalWebRecoveryImages([row,row],plan),/WEB_AMBIGUOUS/);
    assert.throws(()=>validateCriticalWebRecoveryImages([{Config:{Image:'foreign',Labels:{'phub.release-id':'new'}}}],plan),/WEB_UNKNOWN/);
  `));
  it('requires all three durable success evidence hashes before releasing an uncertain lock', () =>
    scenario(`
    const {createHash}=await import('node:crypto');
    const bytes=Buffer.from('synthetic');const hash=createHash('sha256').update(bytes).digest('hex');
    const receipt={observationSha256:hash,providerSha256:hash,alertSha256:hash};
    validateCriticalWebSuccessEvidence(receipt,()=>bytes);
    for (const field of ['observationSha256','providerSha256','alertSha256']) assert.throws(()=>validateCriticalWebSuccessEvidence({...receipt,[field]:''},()=>bytes));
    for (const name of ['observation.json','provider-final.json','alerts-final.json']) {
      assert.throws(()=>validateCriticalWebSuccessEvidence(receipt,path=>path===name ? Buffer.from('tampered') : bytes));
      assert.throws(()=>validateCriticalWebSuccessEvidence(receipt,path=>{if(path===name) throw Error('missing');return bytes;}));
    }
  `));
  it('has a distinct token-free manual executor and Web-only mutations', () => {
    const source = readFileSync('scripts/timeweb-critical-web.js', 'utf8');
    expect(source).not.toMatch(
      /GH_TOKEN|workflow_dispatch|dispatches|method:\s*['"]POST|runManualApiWebUpgrade\(/,
    );
    expect(source).toContain("apiWebArtifactSmokeArgs('web'");
    expect(source).toContain('standardWebComposeArgs(COMPOSE');
    expect(source).not.toContain('installed-components.env');
  });
});

const currentFixture =
  fixture +
  `
  const {API8158_WEB_COMPATIBILITY: current, API8158_WEB_SCHEMA, API8158_WEB_CONTROLLER_FILES,
    criticalWebDirectories,validateCriticalWebPlanBinding,criticalWebMonitoring}=await import('./scripts/timeweb-critical-web.js');
  op.schema=API8158_WEB_SCHEMA;
  op.expectedApi.releaseId=current.apiReleaseId;op.expectedApi.image=current.apiImage;
  op.expectedWeb.image=current.webImage;op.expectedWeb.releaseId=current.webReleaseId;
  op.confirmation='UPGRADE_API8158_WEB_AAAAAAAAAAAA_FROM_'+current.webImage.slice(-12).toUpperCase()+'_KEEP_API_8158AC445C9F';
`;
const web712Fixture =
  fixture +
  `
  const {WEB712_SCHEMA,WEB712_COMPATIBILITY:current,assertCriticalWebMain,criticalWebDirectories,
    validateCriticalWebPlanBinding,validateWeb712RestoreBinding,web712Backup,attestWeb712BackupScope}=await import('./scripts/timeweb-critical-web.js');
  const {createHash}=await import('node:crypto');
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  op.schema=WEB712_SCHEMA;
  op.expectedApi.releaseId=current.apiReleaseId;op.expectedApi.image=current.apiImage;
  op.expectedWeb.releaseId=current.webReleaseId;op.expectedWeb.image=current.webImage;
  op.confirmation='UPGRADE_WEB_712_DIRECT_AAAAAAAAAAAA_FROM_'+current.webImage.slice(-12).toUpperCase()+'_KEEP_API_492937113C0F';
  const postgres={id:'6'.repeat(64),image:'postgres@sha256:'+'7'.repeat(64)};
  const backup={schema:'PHUB_TIMEWEB_WEB_712_FRESH_BACKUP_V1',profile:'production',expiresAt:op.expiresAt,
    target:op.target,expectedApi:op.expectedApi,expectedWeb:op.expectedWeb,expectedPostgres:postgres,
    controllerSha:sha,controllerTree:op.candidateTree,toolCommit:sha,candidateSha:sha,
    publicationRunId:op.publicationRunId,releaseId:sha+'-22-1'};
  const bytes=Buffer.from(JSON.stringify(backup));
  op.backupOperationSha256=digest(bytes);
  const evidenceNames=['snapshot-witness.json','restore-admission-reference.json','owner-restore-decision.json'];
  const {backupDirectory}=criticalWebDirectories(op);
  const dumpIdentity={dev:1,ino:2,size:345,mtimeMs:4,ctimeMs:5};
  const receipt={schema:'PHUB_TIMEWEB_WEB_712_FRESH_DUMP_V1',
    operationSha256:op.backupOperationSha256,baselineReleaseId:op.expectedApi.releaseId,
    freshDumpRestored:false,freshDumpIntegrityStatus:'PG16_TOC_PARSE_VERIFIED',
    restoreAdmissionPolicy:'WEB_712_INTEGRITY_ONLY_V1',backupFile:backupDirectory+'/database.pgcustom',
    backupSha256:'b'.repeat(64),dumpLimitBytes:4*1024**3,dumpBytes:dumpIdentity.size,
    completedAt:new Date(now-1000).toISOString()};
`;
describe('closed Web rollout of #712', () => {
  it('records direct checks without claiming provider monitoring or alert delivery', () =>
    scenario(
      web712Fixture +
        `
    const observation=Buffer.from('synthetic direct Web and API observation');
    const h='a'.repeat(64);
    const result={schema:'PHUB_TIMEWEB_CRITICAL_WEB_RECEIPT_V1',status:'SUCCESS',
      planSha256:h,operationSha256:h,observedAt:new Date(now).toISOString(),
      userOutcome:'requires-product-feedback',observationSha256:digest(observation),
      providerMonitoringStatus:'NOT_COLLECTED_EXPLICIT_OVERRIDE',
      alertTestStatus:'NOT_TESTED_EXPLICIT_OVERRIDE'};
    const read=name=>{assert.equal(name,'observation.json');return observation;};
    validateCriticalWebReceipt(result,h,h,read,true);
    assert.throws(()=>validateCriticalWebReceipt(result,h,h,read),/RECEIPT/);
    for (const bad of [{providerSha256:h},{alertSha256:h},{alertTestStatus:'PASSED'}])
      assert.throws(()=>validateCriticalWebReceipt({...result,...bad},h,h,read,true),/RECEIPT/);
    assert.throws(()=>validateCriticalWebReceipt(result,h,h,()=>Buffer.from('changed'),true),/SUCCESS_EVIDENCE/);
  `,
    ));

  it('binds activation to the exact previous Web, unchanged API and current main', () =>
    scenario(
      web712Fixture +
        `
    validateCriticalWebOperation(op,now);
    for (const overrides of [
      {component:'api'}, {backupOperationSha256:'bad'}, {controllerSha:'d'.repeat(40)},
      {expectedApi:{...op.expectedApi,image:op.expectedApi.image.replace(/.$/,'0')}},
      {expectedWeb:{...op.expectedWeb,releaseId:current.baselineSource+'-99-1'}},
      {confirmation:op.confirmation.replace('UPGRADE_WEB_712','UPGRADE_WEB')},
    ]) assert.throws(()=>validateCriticalWebOperation({...op,...overrides},now));
    assertCriticalWebMain(op,args=>{
      assert.deepEqual(args,['-C','/','-c','protocol.https.allow=always','-c','http.followRedirects=false','ls-remote',
        'https://github.com/Z6v6e6r/lk2.git','refs/heads/main']);
      return sha+'\\trefs/heads/main';
    });
    for (const bad of [sha+'\\trefs/heads/wrong',current.runtimeSource+'\\trefs/heads/main',
      sha+'\\trefs/heads/main\\n'+sha+'\\trefs/heads/main']) {
      assert.throws(()=>assertCriticalWebMain(op,()=>bad),/MAIN_DRIFT/);
    }
  `,
    ));

  it('requires the six-file application delta and exact controller-only tail', () =>
    scenario(
      web712Fixture +
        `
    const {execFileSync}=await import('node:child_process');
    const real=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
    const raw=real(['diff','--raw','--no-abbrev','--no-renames','-z',current.baselineSource,current.runtimeSource]);
    assert.equal(digest(raw),current.runtimeDeltaSha256);
    assert.equal(raw.split('\\0').filter(Boolean).length,12);
    const paths=['scripts/timeweb-critical-web.js','scripts/timeweb-critical-web.test.ts','docs/runbooks/timeweb-standard-delivery.md',
      'scripts/control-timeweb-database-backup.py','scripts/test-timeweb-database-backup.py'];
    const tail=paths.map(path=>'M\\0'+path+'\\0').join('');
    const runGit=args=>{
      if(args[0]==='rev-parse') {
        if(args[1]==='HEAD') return sha;
        if([sha+'^{tree}','HEAD^{tree}'].includes(args[1])) return op.candidateTree;
        return real(args);
      }
      if(args[0]==='status') return '';
      if(args[0]==='merge-base') return real(args.map(value=>value===sha?'HEAD':value));
      if(args[0]==='diff') return args.includes('--raw')?raw:tail;
      if(args[0]==='ls-tree') return '100644 blob '+'e'.repeat(40)+'\\t'+args.at(-1);
      throw Error('unexpected Git command');
    };
    validateCriticalWebSource(op,runGit);
    assert.equal(attestWeb712BackupScope(backup,{runGit,readService:name=>name==='api'?op.expectedApi:op.expectedWeb}),
      'APP_ONLY_BACKUP_SCOPE_VERIFIED');
    assert.throws(()=>attestWeb712BackupScope(backup,{runGit,readService:()=>op.expectedApi}),/BACKUP_BASELINE/);
    assert.throws(()=>validateCriticalWebSource(op,args=>args.includes('--raw')?raw+'x':runGit(args)),/RUNTIME_PROOF/);
    for (const delta of [tail+'M\\0apps/web/src/App.tsx\\0',tail.replace('M','R'),tail.slice(2),'']) {
      assert.throws(()=>validateCriticalWebSource(op,args=>args.includes('--name-status')?delta:runGit(args)),/SOURCE_DELTA/);
    }
    assert.throws(()=>validateCriticalWebSource(op,args=>args[0]==='ls-tree'?runGit(args).replace('100644','100755'):runGit(args)),/CONTROLLER_FILE_MODE/);
  `,
    ));

  it('requires a recent integrity-checked dump for the same releases and running database', () =>
    scenario(
      web712Fixture +
        `
    const dirs=criticalWebDirectories(op);
    assert.equal(dirs.backupDirectory,'/opt/phub/timeweb-beta/backups/'+sha+'-22-1-api-web');
    const input={op,operationBytes:bytes,receipt,api:op.expectedApi,postgres,now};
    validateWeb712RestoreBinding(input);
    for (const overrides of [
      {operationBytes:Buffer.concat([bytes,Buffer.from(' ')])},
      {api:{...input.api,id:'0'.repeat(64)}},
      {postgres:{...postgres,id:'0'.repeat(64)}},
      {receipt:{...receipt,freshDumpRestored:true}},
      {receipt:{...receipt,freshDumpIntegrityStatus:'UNCHECKED'}},
      {receipt:{...receipt,dumpLimitBytes:7*1024**3}},
      {receipt:{...receipt,operationSha256:'0'.repeat(64)}},
      {receipt:{...receipt,completedAt:new Date(now-3600001).toISOString()}},
      {receipt:{...receipt,completedAt:new Date(now+1).toISOString()}},
    ]) assert.throws(()=>validateWeb712RestoreBinding({...input,...overrides}),/BACKUP_INTEGRITY/);
    const h='9'.repeat(64);
    const plan={operationSha256:h,compatibility:current,backup:{
      path:dirs.backupDirectory+'/database-backup-receipt.json',
      operationPath:dirs.backupDirectory+'/backup-operation.json',
      operationSha256:op.backupOperationSha256,
      terminalPath:dirs.backupDirectory+'/FRESH_DUMP_INTEGRITY_VERIFIED.json',terminalSha256:h,
      dumpSha256:h,evidence:Object.fromEntries(evidenceNames.map(name=>[name,h])),
    }};
    validateCriticalWebPlanBinding(plan,op,h);
    assert.throws(()=>validateCriticalWebPlanBinding({...plan,backup:{...plan.backup,terminalPath:'elsewhere'}},op,h),/PLAN_BINDING/);
  `,
    ));
});

describe('closed Web fresh backup verification', () => {
  it('verifies terminal custody, sealed evidence and live database state', () =>
    scenario(
      web712Fixture +
        `
    const {execFileSync}=await import('node:child_process');
    const {readFileSync,readdirSync}=await import('node:fs');
    const root='packages/database/migrations/';
    const rows=readdirSync(root)
      .filter(name=>/^\\d{4}_.*\\.sql$/.test(name)&&Number(name.slice(0,4))<=120).sort()
      .map(name=>[name,digest(readFileSync(root+name))]);
    const ledger=JSON.stringify(rows)+'\\n';
    const expectedDatabaseTarget={databaseName:'synthetic-postgres',systemIdentifier:'1234567890123456789'};
    const restoreBytes=Buffer.from(JSON.stringify({
      ...backup,expectedDatabaseTarget,expectedLedgerSha256:digest(ledger),toolFileSha256:'a'.repeat(64),
    }));
    op.backupOperationSha256=digest(restoreBytes);
    const receiptPath=backupDirectory+'/database-backup-receipt.json';
    const operationPath=backupDirectory+'/backup-operation.json';
    const terminalPath=backupDirectory+'/FRESH_DUMP_INTEGRITY_VERIFIED.json';
    const supportPaths=evidenceNames.map(name=>backupDirectory+'/'+name);
    const files=new Map([
      [receiptPath,Buffer.from(JSON.stringify({...receipt,operationSha256:op.backupOperationSha256}))],
      [operationPath,restoreBytes],[terminalPath,Buffer.from('synthetic verified producer journal')],
      ...supportPaths.map(path=>[path,Buffer.from('synthetic sealed evidence')]),
    ]);
    const run=(failure, changedPath, heldProof)=>web712Backup(backupDirectory,op.expectedApi,op,{
      read:path=>files.get(path),readPostgres:()=>postgres,now:()=>now,readDumpIdentity:()=>dumpIdentity,heldProof,
      runPython:(file,args,options)=>{
        assert.equal(file,'/usr/bin/python3');
        assert.deepEqual(args.slice(0,-1),['-I','-S','-B','-c']);
        assert.equal(options.input,restoreBytes);
        assert.deepEqual(Object.keys(options.env).sort(),['HOME','LANG','PATH']);
        if(failure==='process') throw Error('synthetic process failure');
        const stub=[
          'import hashlib, importlib.util, json, types',
          'failure='+JSON.stringify(failure),
          'expected='+JSON.stringify(JSON.stringify({target:expectedDatabaseTarget,ledger})),
          'fixture=json.loads(expected)',
          'def verify(name, op):',
          ' assert op["profile"]=="production" and failure!=name',
          'def read_only(query, pg):',
          ' assert pg=='+JSON.stringify(postgres.id),
          ' if query=="target":',
          '  return json.dumps({**fixture["target"],"inRecovery":failure=="target"})',
          ' return fixture["ledger"] if failure!="ledger" else "[]"+chr(10)',
          'module=types.SimpleNamespace(strict=json.loads, digest=lambda value: hashlib.sha256(value).hexdigest(),',
          ' validate_operation=lambda op,*args,**kwargs: verify("operation",op),',
          ' tool_custody=lambda op:verify("tool",op),',
          ' attest_integrity_only_restore_message=lambda op:verify("decision",op),',
          ' validate_fresh_terminal=lambda op,raw:verify("terminal",op),',
          ' SOURCE_CUTOVER_TARGET="target", SOURCE_LEDGER="ledger", source_query=read_only,',
          ' ledger_bytes=lambda text:text.encode("utf8"))',
          'importlib.util.spec_from_file_location=lambda *args:types.SimpleNamespace(loader=types.SimpleNamespace(exec_module=lambda m:None))',
          'importlib.util.module_from_spec=lambda _:module',
        ].join('\\n');
        const output=execFileSync(file,[...args.slice(0,-1),stub+'\\n'+args.at(-1)],options);
        if (changedPath) files.set(changedPath,Buffer.from('changed after verification'));
        return failure==='extra-output'?output+'extra':output;
      }
    });
    const proof=run('');
    assert.deepEqual(proof,{
      path:receiptPath,sha256:digest(files.get(receiptPath)),
      operationPath,operationSha256:op.backupOperationSha256,
      terminalPath,terminalSha256:digest(files.get(terminalPath)),
      dumpIdentity,dumpSha256:receipt.backupSha256,
      evidence:Object.fromEntries(evidenceNames.map((name,i)=>[name,digest(files.get(supportPaths[i]))])),
    });
    assert.deepEqual(run('terminal',undefined,proof),proof);
    for(const failure of ['operation','tool','decision','terminal','target','ledger','process','extra-output'])
      assert.throws(()=>run(failure),/BACKUP_INTEGRITY/);
    assert.throws(()=>run('ledger',undefined,proof),/BACKUP_INTEGRITY/);
    for(const path of [receiptPath,operationPath,terminalPath,...supportPaths]){
      const original=files.get(path);
      assert.throws(()=>run('',path),/BACKUP_DRIFT/);
      files.set(path,original);
    }
  `,
    ));
});

describe('closed Web over installed API8158', () => {
  it('separates immutable API and rollback Web identities and operation authority', () =>
    scenario(
      currentFixture +
        `
    validateCriticalWebOperation(op,now);
    for(const change of [v=>v.schema='PHUB_TIMEWEB_CRITICAL_PROFILE_V2_WEB_OPERATION_V1',v=>v.schema='PHUB_TIMEWEB_CRITICAL_WEB_OPERATION_V1',v=>v.expectedApi.releaseId=op.expectedWeb.releaseId,v=>v.expectedWeb.releaseId=current.apiReleaseId,v=>v.expectedWeb.releaseId=current.baselineSource+'-99-1',v=>v.expectedApi.image='ghcr.io/z6v6e6r/phub-api@sha256:'+'0'.repeat(64),v=>v.expectedWeb.image='ghcr.io/z6v6e6r/phub-web@sha256:'+'0'.repeat(64),v=>v.confirmation='UPGRADE_WEB_AAAAAAAAAAAA_FROM_'+current.webImage.slice(-12).toUpperCase()+'_KEEP_API_0D6078BE7A50']) {
      const bad=structuredClone(op);change(bad);assert.throws(()=>validateCriticalWebOperation(bad,now));
    }
    const dirs=criticalWebDirectories(op);
    assert.equal(dirs.transaction,'/opt/phub/timeweb-beta/backups/'+sha+'-22-1-web');
    assert.equal(dirs.backupDirectory,'/opt/phub/timeweb-beta/backups/'+sha+'-11-1-web');
    const plan={operationSha256:'e'.repeat(64),compatibility:current,backup:{path:dirs.backupDirectory+'/database-backup-receipt.json'}};
    validateCriticalWebPlanBinding(plan,op,'e'.repeat(64));
    for(const change of [v=>v.operationSha256='f'.repeat(64),v=>v.compatibility=WEB_COMPATIBILITY,v=>v.backup.path=dirs.transaction+'/database-backup-receipt.json']) {
      const bad=structuredClone(plan);change(bad);assert.throws(()=>validateCriticalWebPlanBinding(bad,op,'e'.repeat(64)));
    }
  `,
    ));
  it('requires exactly the reviewed modified inert paths with no subset, duplicate, rename or runtime drift', () =>
    scenario(
      currentFixture +
        `
    const entries=[...API8158_WEB_CONTROLLER_FILES].map(path=>({status:'M',path}));
    validateWebControllerDelta(entries,op);
    for(const bad of [[],entries.slice(1),[...entries,entries[0]],entries.map((v,i)=>i? v:{...v,status:'A'}),entries.map((v,i)=>i? v:{...v,status:'D'}),entries.map((v,i)=>i? v:{...v,path:'apps/web/src/App.tsx'}),entries.map((v,i)=>i? v:{...v,status:'R100'})]) assert.throws(()=>validateWebControllerDelta(bad,op));
    for(const path of ['package-lock.json','packages/api-sdk/src/index.ts','contracts/openapi/user/v1/openapi.yaml','deploy/timeweb/compose.beta.yaml','.github/workflows/publish-timeweb-amd64-images.yaml']) assert.throws(()=>validateWebControllerDelta([...entries,{status:'M',path}],op));
  `,
    ));
  it('checks actual reviewed whole-tree proof and exact regular blob paths', () =>
    scenario(
      currentFixture +
        `
    const {execFileSync}=await import('node:child_process');
    const raw=execFileSync('git',['diff','--raw','--no-abbrev','--no-renames','-z',current.baselineSource,current.runtimeSource],{encoding:'utf8'}).trim();
    const delta=[...API8158_WEB_CONTROLLER_FILES].map(path=>'M\\0'+path+'\\0').join('');
    const real=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
    // The ancestry check must use the real checked-out candidate, never the anchor itself.
    const runGit=args=>args[0]==='rev-parse' ? args[1]===op.candidateSha+'^{tree}' ? op.candidateTree : real(args) : args[0]==='merge-base' ? real([...args.slice(0,-1),args.at(-1)===op.candidateSha?'HEAD':args.at(-1)]) : args[0]==='diff' ? args.includes('--raw') ? raw : delta : args[0]==='ls-tree' ? '100644 blob '+'e'.repeat(40)+'\\t'+args.at(-1) : '';
    validateCriticalWebSource(op,runGit);
    // A candidate that does not descend from the reviewed anchor must reject.
    assert.throws(()=>validateCriticalWebSource(op,args=>args[0]==='merge-base' ? real([...args.slice(0,-1),current.baselineSource]) : runGit(args)));
    for(const mode of ['100755','120000','160000']) assert.throws(()=>validateCriticalWebSource(op,args=>args[0]==='ls-tree' ? mode+' blob '+'e'.repeat(40)+'\\t'+args.at(-1) : runGit(args)),/CONTROLLER_FILE_MODE/);
    assert.throws(()=>validateCriticalWebSource(op,args=>args[0]==='ls-tree' ? '100644 blob '+'e'.repeat(40)+'\\t'+'other' : runGit(args)),/CONTROLLER_FILE_MODE/);
    assert.throws(()=>validateCriticalWebSource(op,args=>args[0]==='diff'&&args.includes('--raw') ? raw+'changed' : runGit(args)),/RUNTIME_PROOF/);
    // Reviewed re-anchor: only the Web Dockerfile stays byte-identical to API8158. The SDK,
    // user-v1 OpenAPI and lockfile advanced with current main and are reviewed by the dead-code
    // guards below plus this runbook record.
    assert.equal(execFileSync('git',['rev-parse',current.apiSource+':apps/web/Dockerfile'],{encoding:'utf8'}),execFileSync('git',['rev-parse',current.runtimeSource+':apps/web/Dockerfile'],{encoding:'utf8'}));
    const fs=await import('node:fs');
    const gateway=fs.readFileSync('apps/web/src/auth-gateway.ts','utf8');
    const games=fs.readFileSync('apps/web/src/GamesPage.tsx','utf8');
    // Dead paid-JOIN capability: the production browser gateway only declares the advisory
    // join-conditions method and never implements it, so canPaidJoin is false and the paid path
    // (join-conditions, join-operation, commercial join body) is unreachable over API8158.
    // Both occurrences are the single optional declaration and its indexed-access type; there
    // is no implementation in the production browser gateway.
    assert.equal((gateway.match(/getGameJoinConditions/g)||[]).length,2);
    assert.ok(gateway.includes("readonly getGameJoinConditions?: PadlHubApiClient['getGameJoinConditions'];"));
    assert.ok(games.includes("typeof gateway.getGameJoinConditions === 'function'"));
    assert.ok(games.includes("typeof gateway.joinPaidGame === 'function'"));
    // The reviewed runbook records that paid JOIN stays disabled over API8158.
    assert.match(fs.readFileSync('docs/runbooks/timeweb-standard-delivery.md','utf8'),/paid JOIN stays disabled over API8158/);
  `,
    ));
  it('checks fresh provider and alert bytes against wall time using the tracked 0644 contract', () =>
    scenario(
      currentFixture +
        `
    const fs=await import('node:fs');
    const timestamp='2026-09-02T07:39:20.000Z';const clock=Date.parse(timestamp);
    const monitor=(id,name,url)=>({providerMonitorId:id,name,enabled:true,type:'HTTPS',method:'GET',url,expectedStatus:200,regions:['ru-1','nl-1'],intervalSeconds:60,timeoutSeconds:10,authorizationHeaderConfigured:true,lastCheckAt:'2026-09-02T07:39:00.000Z',successfulConsecutiveRounds:3,activeIncidentCount:0});
    const provider={schema:'PHUB_TIMEWEB_MONITOR_READBACK_V1',source:'timeweb-approved-read-only-readback',readAt:'2026-09-02T07:39:19.000Z',projectId:262717,monitors:[monitor('26ed404e-98e5-45c5-98e3-31b9dfd6f0f2','lk2-beta-api-ready','https://lk2.padlhub.su/health/ready'),monitor('b25e28a0-02d8-49e4-a0a1-f49f62abc02c','lk2-beta-web-root','https://lk2.padlhub.su/')]};
    const alerts={schema:'PHUB_TIMEWEB_ALERT_READBACK_V1',source:'approved-delivery-and-provider-readback',testId:'synthetic-incident',monitorNames:['lk2-beta-api-ready','lk2-beta-web-root'],triggeredAt:'2026-09-02T07:25:00.000Z',deliveries:['email','telegram'].map(channel=>({channel,deliveredAt:'2026-09-02T07:26:00.000Z'})),acknowledgedAt:'2026-09-02T07:33:13.000Z',acknowledgementKind:'release-owner-observed-active-incident',acknowledgedByRole:'release-owner',recoveredAt:'2026-09-02T07:34:00.000Z',recoveryKind:'provider-closed-after-all-regions-healthy',recoveryDeliveries:['email','telegram'].map(channel=>({channel,deliveredAt:'2026-09-02T07:35:00.000Z'}))};
    const read=(p,mode)=>{if(p.endsWith('api-web-observability.v1.json')){assert.equal(mode,0o644);return fs.readFileSync('deploy/timeweb/api-web-observability.v1.json');}return Buffer.from(JSON.stringify(p.endsWith('timeweb-monitor-readback.json')?provider:alerts));};
    const proof=criticalWebMonitoring(clock,read);assert.equal(proof.provider.toString(),JSON.stringify(provider));
    for(const change of [()=>provider.readAt='2026-09-02T07:38:49.000Z',()=>provider.readAt='2026-09-02T07:40:00.000Z',()=>provider.monitors[0].activeIncidentCount=1,()=>provider.monitors[0].lastCheckAt='2026-09-02T07:30:00.000Z',()=>alerts.triggeredAt='2026-08-30T07:25:00.000Z',()=>provider.monitors[0].authorizationHeader='Basic '+Buffer.from('synthetic-forbidden').toString('base64')]){
      const p=structuredClone(provider),a=structuredClone(alerts);change();assert.throws(()=>criticalWebMonitoring(clock,read));
      for(const key of Object.keys(provider))delete provider[key];Object.assign(provider,p);for(const key of Object.keys(alerts))delete alerts[key];Object.assign(alerts,a);
    }
  `,
    ));
});

const level820 =
  fixture +
  `
  const { WEB820,WEB820_SCHEMA,publication820,verify820Pair,switch820,verify820Restore,smoke820 }=await import('./scripts/timeweb-web-820.js');
  const {assertCriticalWebMain,validateCriticalWebPlanBinding,criticalWebDirectories}=await import('./scripts/timeweb-critical-web.js');
  Object.assign(op,publication820,{schema:WEB820_SCHEMA,stagedWebId:'1'.repeat(64),restoreSha256:'2'.repeat(64),backendSha256:'3'.repeat(64),
    confirmation:'UPGRADE_WEB_820_OVER_816_8CD1B6057D05_FROM_9AA65F5900BC_KEEP_API_FCAB7C1346E0'});
  Object.assign(op.expectedApi,{image:WEB820.apiImage,releaseId:WEB820.apiReleaseId});
  Object.assign(op.expectedWeb,{image:WEB820.webImage,releaseId:WEB820.webReleaseId});
`;
const pair820 =
  level820 +
  `
  const rows=[false,true].map(next=>({
    Id:next?op.stagedWebId:op.expectedWeb.id, Name:next?'/phub-web-820':'/phub-web',
    State:{Status:next?'created':'running',Running:!next},Mounts:[],RestartCount:0,
    ImageManifestDescriptor:{digest:next?'sha256:12c0724f2aef81abb9169ca64661767989e5a1bea36f7bd2aac868f6a85fa24b':'sha256:f1e99230289f3421cf6870b4dcbe47932b4d34bba59fc7aef959a3c6b9531f24'},
    Config:{Image:next?WEB820.nextImage:WEB820.webImage,Labels:{'org.opencontainers.image.revision':next?op.candidateSha:WEB820.baselineSource}},
    HostConfig:{NetworkMode:'phub-timeweb-beta',Privileged:false,PublishAllPorts:false},
    NetworkSettings:{Networks:{'phub-timeweb-beta':{Aliases:['web','phub-web'],IPAMConfig:{IPv4Address:'172.30.26.11'}}}}
  }));
  function pair(){verify820Pair(...rows,op);return rows;}
  function command([verb,id,name]){
    const v=rows.find(v=>v.Id===id);
    assert.ok(v);
    if(verb==='rename'){assert(!v.State.Running);assert(!rows.some(r=>r.Name==='/'+name));v.Name='/'+name;return;}
    assert(['stop','start'].includes(verb)); v.State={Status:verb==='stop'?'exited':'running',Running:verb==='start'};
  }
`;
describe('Level history over the retained #816 Web', () => {
  it('pins the separately published candidate and the reviewed controller tail', () =>
    scenario(
      level820 +
        `
    validateCriticalWebOperation(op,now);
    for(const key of [...Object.keys(publication820),'confirmation','stagedWebId','restoreSha256','backendSha256']){
      assert.throws(()=>validateCriticalWebOperation({...op,[key]:'bad'},now));
    }
    assert.throws(()=>validateCriticalWebOperation({...op,controllerSha:op.candidateSha},now));
    assert.throws(()=>validateCriticalWebOperation({...op,stagedWebId:op.expectedApi.id},now));
    assert.throws(()=>validateCriticalWebOperation({...op,component:'api'},now));
    assert.throws(()=>validateCriticalWebOperation({...op,expectedWeb:{...op.expectedWeb,image:WEB820.nextImage}},now));
    assertCriticalWebMain(op,()=>op.controllerSha+'\\trefs/heads/main');
    assert.throws(()=>assertCriticalWebMain(op,()=>op.candidateSha+'\\trefs/heads/main'));
    const paths=['scripts/timeweb-critical-web.js','scripts/timeweb-critical-web.test.ts','docs/runbooks/timeweb-standard-delivery.md','scripts/timeweb-web-820.js'];
    const entries=paths.map((path,i)=>({path,status:i===3?'A':'M'}));
    validateWebControllerDelta(entries,op);
    for (const extra of [['apps/web/src/App.tsx','M'],['deploy/timeweb/target.json','M'],['scripts/timeweb-web-820.js','A']])
      assert.throws(()=>validateWebControllerDelta([...entries,{path:extra[0],status:extra[1]}],op));
    const {execFileSync}=await import('node:child_process');
    validateCriticalWebSource(op,args=>{
      if(args[0]==='ls-tree')return '100644 blob '+'e'.repeat(40)+'\\t'+args.at(-1);
      if(args.includes('--name-status')){assert.equal(args.at(-1),op.controllerSha);return entries.flatMap(e=>[e.status,e.path]).join('\\0')+'\\0';}
      if(args[0]==='merge-base' && args.at(-1)===op.controllerSha)return '';
      return execFileSync('git',args,{encoding:'utf8'}).trim();
    });
    const plan={compatibility:WEB820,operationSha256:'d'.repeat(64),backup:{path:criticalWebDirectories(op).transaction+'/D2-verified.json',sha256:op.restoreSha256},candidate:{image:WEB820.nextImage},excluded:op.backendSha256};
    validateCriticalWebPlanBinding(plan,op,plan.operationSha256);
    assert.throws(()=>validateCriticalWebPlanBinding({...plan,candidate:{image:WEB820.webImage}},op,plan.operationSha256));
  `,
    ));
  it('rejects stale D2 evidence, missing controls and different dump or ledger', () =>
    scenario(
      level820 +
        `
    const r={completed:950,dump:'a'.repeat(64),seal:'b'.repeat(64),afterLedger:'710ff084ac7e12b16b6a9a3b8d0edb1700b9110cb37a81857502552a218f97d5',ledgerCount:149,checks:2,aggregates:19,reviewedSchemaPairs:19};
    const verify=(edits={},start=900)=>verify820Restore({...r,...edits},start,1000,r.dump,r.seal);
    verify();
    for(const key of Object.keys(r))assert.throws(()=>verify({[key]:null}));
    for(const time of [-3000,950,NaN])assert.throws(()=>verify({},time));
    assert.throws(()=>verify({completed:1001}));
  `,
    ));
  it('refuses a different image, container, privilege, volume, address or configuration', () =>
    scenario(
      pair820 +
        `
    pair();
    for(const edit of [v=>v.Id=op.expectedApi.id,v=>v.Config.Image=WEB820.webImage,v=>v.Config.Env=['bad'],v=>v.HostConfig.Privileged=true,v=>v.HostConfig.PortBindings={http:[]},v=>v.Mounts=[{}],v=>v.ImageManifestDescriptor.digest='bad',v=>v.NetworkSettings.Networks['phub-timeweb-beta'].IPAMConfig.IPv4Address='172.30.26.12']){
      const copy=structuredClone(rows);edit(copy[1]);assert.throws(()=>verify820Pair(...copy,op));
    }
  `,
    ));
  it('recovers the exact retained Web after each interrupted command without touching the backend', () =>
    scenario(
      pair820 +
        `
    const original=structuredClone(rows);
    for(let n=0;n<=4;n++){
      rows.splice(0,2,...structuredClone(original));let i=0;
      const run=()=>switch820(pair,args=>{command(args);if(++i===n)throw Error('interrupted');},false);
      if(n===0){run();assert(rows[1].State.Running);}else assert.throws(run,/interrupted/);
      switch820(pair,command,true);switch820(pair,command,true);
      assert(rows[0].State.Running);assert.equal(rows[0].Name,'/phub-web');assert(!rows[1].State.Running);
    }
  `,
    ));
  it('checks private and public history assets and detects stale HTML and broken sharing', () =>
    scenario(
      level820 +
        `
    const hits=[];
    const data={'/manifest.json':JSON.stringify({release:op.candidateSha,entry:'/assets/app-A.js'}),'/profile/level-history':'/assets/app-A.js','/vite-manifest.json':JSON.stringify({'src/ProfileLevelHistoryPage.tsx':{file:'assets/page.js',css:['assets/page.css'],assets:['assets/level-court-A.webp']}}),'/assets/page.js':'PadlHub-Level.png'};
    const get=async url=>{hits.push(url);return new Response(data[new URL(url).pathname]??'asset')};
    await smoke820(op.candidateSha,get);assert.equal(hits.length,14);
    for(const path of Object.keys(data)){const saved=data[path];data[path]='<!doctype html>';await assert.rejects(smoke820(op.candidateSha,get));data[path]=saved;}
    await assert.rejects(smoke820(WEB820.baselineSource,get));
  `,
    ));
});

describe('Web 820 recovery and database identity', () => {
  it('only admits a failed candidate for recovery and restarts the previous Web', () =>
    scenario(
      pair820 +
        `
    for(const state of ['restarting','dead']){
      rows[0].Name='/phub-web-816-retained';rows[0].State={Status:'exited',Running:false};
      rows[1].Name='/phub-web';rows[1].State={Status:state,Running:state==='restarting',Restarting:state==='restarting'};
      assert.throws(pair,/PAIR/);
      switch820(()=>{verify820Pair(...rows,op,true);return rows},command,true);
      assert.equal(rows[0].Name,'/phub-web');assert(rows[0].State.Running);assert(!rows[1].State.Running);
    }
  `,
    ));
  it('binds all 149 migration files to the read-only ledger and rejects drift', () =>
    scenario(
      level820 +
        `
    const {verify820Ledger,verify820Seal}=await import('./scripts/timeweb-web-820.js');
    const {createHash}=await import('node:crypto');
    const {execFileSync}=await import('node:child_process');
    const git=args=>execFileSync('git',args);
    const dir=WEB820.baselineSource+':packages/database/migrations';
    const files=git(['ls-tree','--name-only',dir]).toString().trim().split('\\n').filter(f=>f.endsWith('.sql'));
    assert.equal(files.length,149);
    const data='t\\n'+files.map(f=>f+'|'+createHash('sha256').update(git(['show',dir+'/'+f])).digest('hex')+'\\n').join('');
    verify820Ledger('a'.repeat(64),(args,options)=>{
      assert(args.includes('psql'));assert.match(options.input,/BEGIN READ ONLY/);assert.match(options.input,/ROLLBACK/);assert(options.timeout<=12000);
      return data;
    });
    for(const invalid of ['f'+data.slice(1),data.slice(0,-2),data+'unknown'])assert.throws(()=>verify820Ledger('a'.repeat(64),()=>invalid),/LEDGER/);
    assert.throws(()=>verify820Seal(Buffer.from('a'.repeat(64)+'  database.pgcustom\\n'),()=> 'a'.repeat(64)),/SEAL/);
  `,
    ));
});

describe('Web 820 custody during observation', () => {
  it('refuses success when the retained container is missing or changed', () =>
    scenario(
      pair820 +
        `
    const {web820Host}=await import('./scripts/timeweb-web-820.js');
    switch820(pair,command,false);
    const host=web820Host(op,args=>JSON.stringify(args.at(-1)==='phub-web'?[rows.at(-1)]:rows));
    assert.equal(host.inspect('web').id,op.stagedWebId);
    rows[0].Name='/phub-web';
    assert.throws(()=>host.inspect('web'),/RETENTION/);
    rows.shift();
    assert.throws(()=>host.inspect('web'),/PAIR/);
  `,
    ));
  it('requires the sealed PostgreSQL evidence, not just the dump', () =>
    scenario(
      level820 +
        `
    const {archiveNames820, verify820Seal}=await import('./scripts/timeweb-web-820.js');
    const digest='9'.repeat(64);
    const seal=Buffer.from(archiveNames820.map(n=>digest+'  '+n+'\\n').join(''));
    assert.equal(verify820Seal(seal,()=>digest),digest);
    for(const field of ['source-pg-container','source-pg-image','roles.sql','database.pgcustom']){
      assert.throws(()=>verify820Seal(seal,n=>n===field?'1'.repeat(64):digest),/SEAL/);
    }
  `,
    ));
  it('keeps the approved non-Web inventory immutable', () =>
    scenario(
      level820 +
        `
    const {verify820Backend}=await import('./scripts/timeweb-web-820.js');
    const {createHash}=await import('node:crypto');
    const rows=['api','worker','realtime','pg'].map((name,i)=>({
      Name:'/phub-'+name,Id:i===0?op.expectedApi.id:String(i).repeat(64),
      Image:'image-'+i, State:{Status:'running',StartedAt:'start'},RestartCount:0,HostConfig:{},Mounts:[],NetworkSettings:{Networks:{}},
      Config:{Image:i===0?WEB820.apiImage:i===1?'ghcr.io/z6v6e6r/phub-worker@sha256:f515e80ee929aabed5417d652afb122f300013cfd3f87c86f5a33295638f1f8a':'image-'+i,Labels:{'org.opencontainers.image.revision':WEB820.baselineSource}}
    }));
    op.backendSha256=createHash('sha256').update(JSON.stringify(rows.map(v=>[v.Id,v.Name,v.Image,v.State.StartedAt,v.RestartCount,v.Config,v.HostConfig,v.Mounts,v.NetworkSettings.Networks]))).digest('hex');
    assert.equal(verify820Backend(rows,op),op.backendSha256);
    for(const edit of [v=>v[2].Image='changed',v=>v[3].State.StartedAt='changed',v=>v[0].RestartCount++,v=>v[1].Config.Image='other',v=>v.pop()]){
      const copy=structuredClone(rows);edit(copy);assert.throws(()=>verify820Backend(copy,op));
    }
  `,
    ));
});

const direct820 =
  pair820 +
  `
  const { WEB820_DIRECT_SCHEMA, read820Archive } = await import('./scripts/timeweb-api-web-upgrade.js');
  const { verify820Decision, attest820Approval, restored820Files, probe820 } = await import('./scripts/timeweb-web-820.js');
  const { createHash } = await import('node:crypto');
  const digest = b=>createHash('sha256').update(b).digest('hex');
  op.schema = WEB820_DIRECT_SCHEMA;
  op.operationId='web-820-after-828';
  rows[1].Name='/phub-web-820-after-828';
  for(const row of rows)row.HostConfig.OomKillDisable=null;
  op.confirmation = op.confirmation.replace('820_OVER', '820_AFTER_828_OVER');
  const bytes = Buffer.from(JSON.stringify(op));
  const message = Buffer.from('synthetic approval');
  const decision = { schema:'PHUB_WEB_820_DIRECT_DECISION_V2',owner:'release-owner',
    ownerMessageSha256:digest(message),receivedAt:new Date(now).toISOString(),messageRef:'test/123',
    providerMonitoring:'DIRECT_API_WEB_900_SECONDS',alertTest:'NO_INDUCED_INCIDENT',
    controllerSha:sha,expiresAt:op.expiresAt,operationSha256:digest(bytes) };
`;

describe('one-shot direct Web #820 over #816', () => {
  it('requires an exact operation, distinct approval and the complete direct controller delta', () =>
    scenario(
      direct820 +
        `
      validateCriticalWebOperation(op,now);
      attest820Approval(decision,bytes,op,message,now);
      for(const [text,clock] of [[message,now-1],[message,Date.parse(op.expiresAt)],[Buffer.from('changed'),now]])
        assert.throws(()=>attest820Approval(decision,bytes,op,text,clock),/OWNER_MESSAGE/);
      for(const edit of [{alertTest:'PASSED'},{providerMonitoring:'SKIP'},{messageRef:''},{receivedAt:new Date(now-86400000).toISOString()}])
        assert.throws(()=>verify820Decision({...decision,...edit},bytes,op),/DECISION/);
      verify820Decision(decision,bytes,op);
      for(const edit of [{component:'api'}, {schema:WEB820_SCHEMA},{expiresAt:new Date(now+1199999).toISOString()},
          {restoreSha256:null},{expectedApi:{...op.expectedApi,image:WEB820.nextImage}},
          {controllerSourceCiRunId:op.sourceCiRunId},{backupOperationSha256:'a'.repeat(64)}]) {
        assert.throws(()=>validateCriticalWebOperation({...op,...edit},now));
      }
      for(const edit of [{owner:''},{enabled:true},{controllerSha:'c'.repeat(40)},
          {expiresAt:new Date(now).toISOString()},{operationSha256:'d'.repeat(64)},{schema:WEB820_SCHEMA}])
        assert.throws(()=>verify820Decision({...decision,...edit},bytes,op),/DECISION/);
      assert.throws(()=>verify820Decision(decision,Buffer.concat([bytes,Buffer.from(' ')]),op),/DECISION/);
      const entries=['scripts/timeweb-critical-web.js','scripts/timeweb-critical-web.test.ts',
        'docs/runbooks/timeweb-standard-delivery.md','scripts/timeweb-api-web-upgrade.js',
        'scripts/timeweb-web-820.js','scripts/timeweb-web-820-runtime.py'].map(path=>({path,status:'M'}));
      validateWebControllerDelta(entries,op);
      for(const invalid of [entries.slice(1),entries.slice(0,-1),[...entries,{path:'apps/web/src/App.tsx',status:'M'}],
        [...entries,{path:'apps/api/src/support/station-support-repository.ts',status:'M'}],
        entries.map((entry,i)=>i===4?{...entry,status:'A'}:entry)])
        assert.throws(()=>validateWebControllerDelta(invalid,op),/SOURCE_DELTA/);
      assert.throws(()=>validateWebControllerDelta(entries,{...op,schema:WEB820_SCHEMA}),/SOURCE_DELTA/);
      assertCriticalWebMain(op,()=>sha+'\\trefs/heads/main');
      assert.throws(()=>assertCriticalWebMain(op,()=>op.candidateSha+'\\trefs/heads/main'),/MAIN_DRIFT/);
    `,
    ));

  it('retains the D2, Web digest and backend snapshot binding and detects runtime file drift', () =>
    scenario(
      direct820 +
        `
      const dir=criticalWebDirectories(op);
      const plan={compatibility:WEB820,operationSha256:digest(bytes),candidate:{image:WEB820.nextImage},
        excluded:op.backendSha256,backup:{path:dir.transaction+'/D2-verified.json',sha256:op.restoreSha256}};
      validateCriticalWebPlanBinding(plan,op,digest(bytes));
      for(const edit of [{excluded:'b'.repeat(64)}, {candidate:{image:WEB820.webImage}},
          {backup:{...plan.backup,sha256:'c'.repeat(64)}},{backup:{...plan.backup,path:dir.transaction+'/database.pgcustom'}}])
        assert.throws(()=>validateCriticalWebPlanBinding({...plan,...edit},op,digest(bytes)),/PLAN_BINDING/);
      const absent = restored820Files(()=>undefined,()=>assert.fail());
      const files = text=>restored820Files(p=>p.endsWith('/api.env')?{}:undefined,()=>Buffer.from(text));
      assert.notDeepEqual(absent,files('first'));assert.notDeepEqual(files('second'),files('first'));
      assert.throws(()=>restored820Files(()=>({}),()=>{throw Error('unsafe')}),/unsafe/);
    `,
    ));

  it('requires 61 complete private and public rounds, ready payloads and strict p95', () =>
    scenario(
      direct820 +
        `
      let t=now;
      const urls=new Set();
      const fetcher=async(url,opts)=>{
        assert.equal(opts.redirect,'error');assert.equal(opts.cache,'no-store');urls.add(url);
        return new Response(url.endsWith('/health/ready')?'{"status":"ready"}':'<div id="phub-app"></div>');
      };
      const obs={now:()=>t,sleep:async ms=>{t+=ms},attest:async()=>{},
        probe:async(s,external)=>probe820(s,external,fetcher)};
      const data=await observeCriticalWeb(obs,true);
      assert.equal(t-now,900000);assert.equal(data.samples.length,61);assert.equal(urls.size,4);
      assert(urls.has('https://lk2.padlhub.su/health/ready'));assert(urls.has('http://172.30.26.11:8080/'));
      for(const s of ['api','web']){
        await assert.rejects(probe820(s,true,async()=>new Response('{"status":"down"}')));
        await assert.rejects(probe820(s,false,async()=>new Response('',{status:503})));
        await assert.rejects(observeCriticalWeb({...obs,probe:async v=>v===s?(s==='api'?1500:1000):1},true),/LATENCY_THRESHOLD/);
      }
    `,
    ));

  it('rolls back the retained container by ID when direct observation fails mid-window', () =>
    scenario(
      direct820 +
        operations +
        `
      let t=now;
      ops.activate=async mark=>{mark();switch820(pair,command,false,op.schema)};
      ops.observe=()=>observeCriticalWeb({now:()=>t,sleep:async ms=>{t+=ms},attest:async()=>{},
        probe:async(s,external)=>{if(t-now===450000 && s==='api' && external)throw Error('outage');return 5;}},true);
      ops.rollback=async()=>switch820(pair,command,true,op.schema);
      await assert.rejects(runCriticalWebTransition(ops,'deploy','PREPARED'),/outage/);
      assert.equal(rows[0].Name,'/phub-web');assert.equal(rows[0].Id,op.expectedWeb.id);
      assert(rows[0].State.Running && !rows[1].State.Running);assert.equal(calls.at(-1),'ROLLED_BACK');
      assert(!calls.includes('SUCCESS'));assert(!calls.includes('unlock'));
    `,
    ));

  it('orders Docker mounts without discarding identity, permissions or propagation', () =>
    scenario(
      direct820 +
        `
      const {snapshot820Backend, verify820Backend}=await import('./scripts/timeweb-web-820.js');
      const backend=['api','worker','realtime','pg'].map((name,i)=>({
        Id:String(i+1).repeat(64),Name:'/phub-'+name,Image:'image-'+i,RestartCount:0,
        State:{Status:'running',StartedAt:'start'},HostConfig:{},NetworkSettings:{Networks:{}},
        Mounts:['/b','/c','/a'].map(Destination=>({Destination,Source:'/src'+Destination,RW:false,Propagation:'rprivate'})),
        Config:{Image:i===0?WEB820.apiImage:i===1?'ghcr.io/z6v6e6r/phub-worker@sha256:f515e80ee929aabed5417d652afb122f300013cfd3f87c86f5a33295638f1f8a':'image-'+i,Labels:{'org.opencontainers.image.revision':WEB820.baselineSource}}
      }));
      op.expectedApi.id=backend[0].Id;
      const original=structuredClone(backend);
      op.backendSha256=snapshot820Backend(backend,op.schema);
      assert.deepEqual(backend,original);
      for(const perm of [[1,2,0],[2,1,0],[0,2,1],[1,0,2],[2,0,1],[0,1,2]]){
        backend[1].Mounts=perm.map(i=>original[1].Mounts[i]);
        backend[3].Mounts.reverse();
        assert.equal(verify820Backend(backend,op),op.backendSha256);
      }
      for(const edit of [v=>v.reverse(),v=>v[1].Id=v[0].Id,v=>v[1].Mounts.pop(),
        ...[{Destination:'/other'},{Destination:'/b'},{Destination:null},{Source:'/other'},
            {RW:true},{Propagation:'shared'}].map(change=>v=>Object.assign(v[1].Mounts[1],change))]){
        const copy=structuredClone(backend);edit(copy);assert.throws(()=>verify820Backend(copy,op));
      }
    `,
    ));

  it('limits the Docker cgroup v2 difference to a never-started Web candidate', () =>
    scenario(
      direct820 +
        `
      rows[0].HostConfig.OomKillDisable=null;
      rows[1].HostConfig.OomKillDisable=false;
      const verify=(r,unified=true)=>verify820Pair(...r,op,false,unified);
      verify(rows);
      assert.throws(()=>verify(rows,false),/CONFIG/);
      const legacy=structuredClone(rows);legacy[1].Name='/phub-web-820';
      assert.throws(()=>verify820Pair(...legacy,{...op,schema:WEB820_SCHEMA},false,true),/CONFIG/);
      for(const edit of [v=>v.HostConfig.OomKillDisable=true,v=>delete v.HostConfig.OomKillDisable,
         v=>v.HostConfig.Memory=100,v=>v.State.Status='exited',v=>v.Config.Labels['com.docker.compose.service']='web',
         v=>v.Config.Labels['phub.release-id']='fake']){
        const copy=structuredClone(rows);edit(copy[1]);assert.throws(()=>verify(copy));
      }
      rows[1].HostConfig.OomKillDisable=null;
      verify(rows);
      for(const row of rows)delete row.HostConfig.OomKillDisable;
      assert.throws(()=>verify(rows),/CONFIG/);
      rows[0].HostConfig.OomKillDisable=rows[1].HostConfig.OomKillDisable=true;
      assert.throws(()=>verify(rows),/CONFIG/);
    `,
    ));

  it('attests the retained Web after rollback with only a later Docker start time', () =>
    scenario(
      direct820 +
        operations +
        `
      const {attest820Previous}=await import('./scripts/timeweb-critical-web.js');
      const before={...op.expectedWeb,startedAt:'2026-10-10T09:00:00.123456789Z',restarts:0,imageId:'image'};
      const after={...before,startedAt:'2026-10-10T10:00:01.123456789Z'};
      let actual=before;
      ops.attestPrevious=async restored=>attest820Previous(actual,before,restored);
      ops.observe=async()=>{throw Error('observation failure')};
      ops.rollback=async()=>{actual=after};
      await assert.rejects(runCriticalWebTransition(ops,'deploy','PREPARED'),/observation failure/);
      assert.equal(calls.at(-1),'ROLLED_BACK');
      assert.equal(await runCriticalWebTransition(ops,'recover','ROLLBACK_FAILED'),'ROLLED_BACK');
      assert.equal(await runCriticalWebTransition(ops,'reconcile','ROLLED_BACK'),'RECONCILED');
      await assert.rejects(runCriticalWebTransition(ops,'recover','PREPARED'),/PREPARATION_DRIFT/);
      await assert.rejects(runCriticalWebTransition(ops,'reconcile','ABORTED'),/PREPARATION_DRIFT/);
      for(const change of [{startedAt:'bad'},{startedAt:'2026-10-09T00:00:00.000Z'},
        {id:'other'},{imageId:'other'},{image:'other'},{releaseId:'other'},{restarts:1}]){
        assert.throws(()=>attest820Previous({...after,...change},before,true),/PREPARATION_DRIFT/);
      }
      ops.rollback=async()=>{actual={...after,id:'other'}};
      await assert.rejects(runCriticalWebTransition(ops,'recover','OBSERVING'),/ROLLBACK_UNPROVEN/);
      assert.equal(calls.at(-1),'ROLLBACK_FAILED');
    `,
    ));

  it('preserves both failure causes for the journal without skipping rollback', () =>
    scenario(
      operations +
        `
      const failure=new Error('request'), recovery=new Error('restore');
      const errors=[];
      ops.journal=async(status,_,error)=>{if(error)errors.push([status,error])};
      ops.activate=async mark=>{mark();throw failure};
      ops.rollback=async()=>{throw recovery};
      await assert.rejects(runCriticalWebTransition(ops,'deploy','PREPARED'),/ROLLBACK_UNPROVEN/);
      assert.deepEqual(errors,[['ROLLBACK_INTENT',failure],['ROLLBACK_FAILED',recovery]]);
    `,
    ));
  it('requires the exact main tree containing #821 between the Web publication and controller', () =>
    scenario(
      direct820 +
        `
      const {web820ControllerBase}=await import('./scripts/timeweb-critical-web.js');
      const base='ec31c27ba249d05f94a3f9646c0df5e2e5e9c95d';
      const tree='2a1e56d161ba0ea93d119c1fdaea3f00b983df1d';
      const calls=[];
      assert.equal(web820ControllerBase(sha,args=>{calls.push(args);return tree}),base);
      assert.deepEqual(calls,[
        ['rev-parse',base+'^{tree}'],
        ['merge-base','--is-ancestor',op.candidateSha,base],
        ['merge-base','--is-ancestor',base,sha],
      ]);
      assert.throws(()=>web820ControllerBase(sha,()=>op.candidateTree),/CONTROLLER_BASE/);
      for(const missing of [base,sha])assert.throws(()=>web820ControllerBase(sha,args=>{
        if(args.at(-1)===missing)throw Error('not ancestor');
        return tree;
      }),/not ancestor/);
    `,
    ));
  it('binds a post-rollback D1 to the new controller, staged Web and independent D2', () =>
    scenario(
      direct820 +
        `
      const {validate820Capture}=await import('./scripts/timeweb-critical-web.js');
      const buf=v=>Buffer.from(JSON.stringify(v));
      const prev=buf({dump:'1'.repeat(64),seal:'2'.repeat(64)});
      const started=now/1000;
      const d1={release:op.controllerSha,staged:op.stagedWebId,started,dump:'3'.repeat(64),seal:'4'.repeat(64)};
      function verify(change={},restore={},stamp=started,prior=digest(prev)){
        const capture={...d1,...change},bytes=buf(capture);
        const d2=buf({d1:digest(bytes),dump:capture.dump,seal:capture.seal,...restore});
        validate820Capture({...op,restoreSha256:digest(d2)},new Date(now-1).toISOString(),prior,prev,bytes,d2,stamp);
      }
      verify();
      for(const edit of [{release:'wrong'},{staged:'wrong'},{started:started+1},{dump:'1'.repeat(64)},{seal:'2'.repeat(64)}])
        assert.throws(()=>verify(edit),/CAPTURE/);
      for(const edit of [{dump:'wrong'},{seal:'wrong'},{d1:'wrong'}])assert.throws(()=>verify({},edit),/CAPTURE/);
      assert.throws(()=>verify({started:started-1},{},started-1),/CAPTURE/);
      assert.throws(()=>verify({},{},started,'wrong'),/CAPTURE/);
    `,
    ));
  it('writes only safe diagnostic fields and tolerates a failed exclusive write', () =>
    scenario(
      direct820 +
        `
      const {record820Failure}=await import('./scripts/timeweb-critical-web.js');
      let saved;
      const record=write=>record820Failure('/synthetic',digest(bytes),'ROLLBACK_INTENT','OBSERVE',
        Object.assign(new Error('CRITICAL_WEB_LATENCY_THRESHOLD'),{cause:{message:'confidential'}}),write);
      record((path,data,exclusive)=>{saved={path,data,exclusive}});
      assert.equal(saved.path,'/synthetic/failure-ROLLBACK_INTENT.json');
      assert.equal(saved.exclusive,true);
      const {at,...fields}=JSON.parse(saved.data);
      assert.equal(new Date(at).toISOString(),at);
      assert.deepEqual(fields,{planSha256:digest(bytes),status:'ROLLBACK_INTENT',step:'OBSERVE',reason:'LATENCY_THRESHOLD'});
      assert.doesNotThrow(()=>record(()=>{throw new Error('inaccessible')}));
    `,
    ));
  it('only admits the separate after-828 transaction with fresh approval, backup and staging', () =>
    scenario(
      direct820 +
        `
      const {verify820Predecessor,validate820Attempt}=await import('./scripts/timeweb-critical-web.js');
      const dir=criticalWebDirectories(op).transaction;
      assert(dir.endsWith('-1-after-828-web'));
      assert.notEqual(dir,criticalWebDirectories({...op,schema:WEB820_SCHEMA}).transaction);
      for(const edit of [{operationId:undefined},{operationId:'../another'},{schema:'PHUB_TIMEWEB_CRITICAL_WEB_820_OVER_816_DIRECT_V1'},
        {confirmation:op.confirmation.replace('AFTER_828','DIRECT')}]){
        assert.throws(()=>validateCriticalWebOperation({...op,...edit},now));
      }
      const old=Buffer.from(JSON.stringify({...op,controllerSha:'4'.repeat(40),stagedWebId:'5'.repeat(64),restoreSha256:'6'.repeat(64)}));
      const plan=Buffer.from(JSON.stringify({operationSha256:digest(old),directDecision:{ownerMessageSha256:'7'.repeat(64)}}));
      const receipt={status:'RECONCILED',reconciledStatus:'ROLLED_BACK',operationSha256:digest(old),planSha256:digest(plan),reconciledAt:new Date(now-1).toISOString()};
      validate820Attempt(op,decision,receipt,old,plan);
      assert.throws(()=>verify820Predecessor(op,decision,()=>Buffer.from(JSON.stringify(receipt))),/PREDECESSOR_RECEIPT/);
      for(const edit of [{status:'ROLLED_BACK'},{reconciledStatus:'SUCCESS'},{planSha256:digest(old)},{operationSha256:digest(plan)},{reconciledAt:decision.receivedAt}])
        assert.throws(()=>validate820Attempt(op,decision,{...receipt,...edit},old,plan));
      for(const edit of [{stagedWebId:'5'.repeat(64)},{restoreSha256:'6'.repeat(64)},{controllerSha:'4'.repeat(40)},
        {expectedApi:{id:'other'}},{expectedWeb:{id:'other'}},{backendSha256:'other'}])
        assert.throws(()=>validate820Attempt({...op,...edit},decision,receipt,old,plan));
      assert.throws(()=>validate820Attempt(op,{...decision,ownerMessageSha256:'7'.repeat(64)},receipt,old,plan));
      pair();rows[1].Name='/phub-web-820';assert.throws(pair,/PAIR/);
      const {verify820Stopped}=await import('./scripts/timeweb-critical-web.js');
      const parked=rows[1];parked.State={Status:'exited',Running:false};
      verify820Stopped(parked.Id,[parked]);
      for(const edit of [{Id:'wrong'},{Name:'/phub-web'},{State:{Status:'running',Running:true}},{Config:{Image:'other'}}])
        assert.throws(()=>verify820Stopped(parked.Id,[{...parked,...edit}]),/PREDECESSOR_WEB/);
    `,
    ));

  it('uses fresh Web sockets and retries only bounded private readiness transport failures', () =>
    scenario(
      direct820 +
        `
      const {wait820Ready,diagnostic820}=await import('./scripts/timeweb-web-820.js');
      const stale=Object.assign(new TypeError('private body'),{cause:{code:'UND_ERR_SOCKET',message:'private'}});
      let calls=0,delays=0;
      const sleep=async ms=>{assert.equal(ms,250);delays++};
      const ready=async(url,opts)=>{
        assert.equal(url,'http://172.30.26.11:8080/manifest.json');assert.equal(opts.headers.connection,'close');
        assert.equal(opts.redirect,'error');assert.equal(opts.cache,'no-store');
        if(++calls===1)throw stale;
        return new Response(JSON.stringify({release:op.candidateSha}));
      };
      await wait820Ready(op.candidateSha,ready,sleep);
      assert.equal(calls,2);assert.equal(delays,1);
      calls=delays=0;
      await assert.rejects(wait820Ready(op.candidateSha,async()=>{calls++;throw stale},sleep));
      assert.equal(calls,6);assert.equal(delays,5);
      for(const body of ['bad',JSON.stringify({release:WEB820.baselineSource}),null]){
        calls=0;
        await assert.rejects(wait820Ready(op.candidateSha,async()=>{calls++;return new Response(body,{status:body?200:503})},sleep));
        assert.equal(calls,1);
      }
      for(const run of [f=>smoke820(op.candidateSha,f),f=>probe820('web',true,f)]){
        calls=0;await assert.rejects(run(async(url,opts)=>{calls++;assert.equal(opts.headers.connection,'close');throw stale}),/private body/);
        assert.equal(calls,1);
      }
      assert.deepEqual(diagnostic820('READY',stale),{step:'READY',reason:'UND_ERR_SOCKET'});
      assert.deepEqual(diagnostic820('secret',new Error('private url')),{step:'UNKNOWN',reason:'OTHER'});
      assert.deepEqual(diagnostic820('SMOKE',new Error('CRITICAL_WEB_820_ASSET')),{step:'SMOKE',reason:'ASSET'});
    `,
    ));

  it('reads the two canonical ZIP members from memory and rejects a substituted inventory', () =>
    scenario(
      direct820 +
        `
      const {execFileSync}=await import('node:child_process');
      const archive = names => execFileSync('/usr/bin/python3',['-I','-S','-B','-c',
        'import sys,zipfile,io; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); [z.writestr(n,n) for n in sys.argv[1:]]; z.close();sys.stdout.buffer.write(b.getvalue())',...names]);
      const names=['release-manifest.json','release-manifest.sha256'];
      const got=read820Archive(archive(names));
      assert.equal(got.bytes.toString(),names[0]);assert.equal(got.checksum,names[1]);
      for(const invalid of [names.slice(1),[...names,'other'],[...names,names[0]],['../release-manifest.json',names[1]]])
        assert.throws(()=>read820Archive(archive(invalid)));
    `,
    ));

  it('refuses traversal, symlinks, mutated dependencies and an unapproved mode offline', () => {
    const result = spawnSync(
      '/usr/bin/python3',
      [
        '-I',
        '-S',
        '-B',
        '-c',
        `
import io, runpy, tarfile, tempfile
from pathlib import Path
m=runpy.run_path('scripts/timeweb-web-820-runtime.py')
def rejects(f):
    try: f()
    except ValueError: return
    raise AssertionError('unsafe input accepted')
with tempfile.TemporaryDirectory() as d:
    p=Path(d)/'modules'
    def unpack(name,kind=tarfile.REGTYPE):
        b=io.BytesIO()
        with tarfile.open(fileobj=b, mode='w:gz') as t:
            i=tarfile.TarInfo(name)
            i.type=kind
            t.addfile(i)
        m['unpack_package'](b.getvalue(),p)
    rejects(lambda: unpack('package/../escape'))
    rejects(lambda: unpack('/absolute'))
    rejects(lambda: unpack('package/link',tarfile.SYMTYPE))
    unpack('package/ok')
    old=m['inventory'](p)
    (p/'ok').write_bytes(b'changed')
    assert old!=m['inventory'](p)
    (p/'bad').symlink_to('ok')
    rejects(lambda: m['inventory'](p))
    rejects(lambda: m['launch']('auto'))
    import hashlib,json
    listing=b'100644 blob '+hashlib.sha1(b'blob 7'+bytes([0])+b'changed').hexdigest().encode()+bytes([9])+b'ok'+bytes([0])
    m['verify_tree'](p,listing,False)
    (p/'nested').symlink_to(p, target_is_directory=True)
    rejects(lambda:m['verify_tree'](p,listing.replace(b'ok',b'nested/ok'),False))
    rejects(lambda:m['verify_tree'](p,listing.replace(b'ok',b'../modules/ok'),False))
    (p/'ok').write_bytes(b'drifted')
    rejects(lambda:m['verify_tree'](p,listing,False))
    record=dict(schema='PHUB_WEB_820_RUNTIME_V1',controllerSha='c'*40,controllerTree='d'*40,
                nodeSha256=m['NODE_HASH'],modulesSha256=m['MODULE_HASH'])
    encode=lambda v:json.dumps(v,sort_keys=True,separators=(',',':')).encode()+bytes([10])
    m['enrollment'](encode(record))
    new=encode({**record,'schema':'PHUB_WEB_770_RUNTIME_V1'})
    m['enrollment'](new,'770')
    rejects(lambda:m['enrollment'](new))
    rejects(lambda:m['enrollment'](encode(record),'770'))
    appearance=encode({**record,'schema':'PHUB_WEB_831_RUNTIME_V1'})
    m['enrollment'](appearance,'831')
    rejects(lambda:m['enrollment'](appearance,'770'))
    rejects(lambda:m['enrollment'](new,'831'))
    rejects(lambda:m['launch']('831-auto'))
    rejects(lambda:m['launch']('770-auto'))
    for k in record:
        rejects(lambda:m['enrollment'](encode({**record,k:'bad'})))
    # Exercise interruption across the actual directory rename in an isolated tree.
    root=Path(d)/'root'
    src=root/'standard/source'
    src.mkdir(parents=True)
    incoming=src.parent/'incoming'
    incoming.mkdir()
    target=src/'node_modules'
    (incoming/'proof').write_bytes(b'complete')
    def verify(path):
        assert (path/'proof').read_bytes()==b'complete'
    persisted=[]
    def crash(path):
        if path==incoming.parent and incoming.exists():
            persisted.append('incoming')
        if path==src: raise OSError('simulated fsync failure')
    install=m['install']
    scope=install.__globals__
    scope.update(ROOT=root,SOURCE=src,INCOMING=incoming,MODULES=target,verify_payload=verify,sync=crash)
    try: install()
    except OSError: pass
    assert persisted==['incoming'] and target.is_dir() and not incoming.exists()
    scope['sync']=lambda path:None
    install()
    incoming.mkdir()
    rejects(install)
    incoming.rename(src.parent/'unused')
    (root/'.lease.json').touch()
    rejects(install)
`,
      ],
      { encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
  });
});

const clubs770 =
  direct820 +
  `
  const { WEB770_SCHEMA } = await import('./scripts/timeweb-api-web-upgrade.js');
  const { WEB770,publication770,wait820Ready,web820Host } = await import('./scripts/timeweb-web-820.js');
  const { validate770Attempt,verify820Predecessor } = await import('./scripts/timeweb-critical-web.js');
  const prior = structuredClone(op);
  prior.controllerSha='ab7a3b1b4973e626f3e86e9fa8059b6b8ba2284e';
  const installedWeb = {id:prior.stagedWebId, image:WEB770.webImage,releaseId:WEB770.webReleaseId,
    revision:WEB770.baselineSource,restarts:0};
  Object.assign(op,publication770,{schema:WEB770_SCHEMA,operationId:'web-770-over-820',
    expectedWeb:{id:installedWeb.id,image:installedWeb.image,releaseId:installedWeb.releaseId},
    stagedWebId:'4'.repeat(64),restoreSha256:'5'.repeat(64),
    confirmation:'UPGRADE_WEB_770_OVER_820_40AF2A65B85C_FROM_2FB81DB7615E_KEEP_API_FCAB7C1346E0'});
  const request = Buffer.from(JSON.stringify(op));
  const approval = {...decision,schema:'PHUB_WEB_770_DIRECT_DECISION_V1',operationSha256:digest(request)};
  rows[0].Id=op.expectedWeb.id;
  rows[0].Config=structuredClone(rows[1].Config);
  rows[0].ImageManifestDescriptor.digest=rows[1].ImageManifestDescriptor.digest;
  rows[1].Name='/phub-web-770';
  rows[1].Id=op.stagedWebId;
  rows[1].Config.Image=WEB770.nextImage;
  rows[1].Config.Labels['org.opencontainers.image.revision']=op.candidateSha;
  rows[1].ImageManifestDescriptor.digest=WEB770.platformDigest;
`;

const appearance831 =
  clubs770 +
  `
  const { WEB831_SCHEMA } = await import('./scripts/timeweb-api-web-upgrade.js');
  const { WEB831,publication831,assert770RollbackSlot } = await import('./scripts/timeweb-web-820.js');
  const previous = {...op,controllerSha:'799f9cd16a01a2465157214ac3d77d8c44f4fc49'};
  const current = {id:previous.stagedWebId, image:WEB831.webImage,releaseId:WEB831.webReleaseId,
    revision:WEB831.baselineSource,restarts:0};
  Object.assign(op,publication831,{schema:WEB831_SCHEMA,operationId:'web-831-over-770',
    expectedWeb:{id:current.id,image:current.image,releaseId:current.releaseId},
    stagedWebId:'6'.repeat(64),restoreSha256:'7'.repeat(64),
    confirmation:'UPGRADE_WEB_831_OVER_770_2A4C2834AC4B_FROM_FB04E602F82B_KEEP_API_FCAB7C1346E0'});
  const appearanceBytes=Buffer.from(JSON.stringify(op));
  const consent={...approval,schema:'PHUB_WEB_831_DIRECT_DECISION_V1',operationSha256:digest(appearanceBytes)};
  rows[0].Id=current.id;
  rows[0].Config=structuredClone(rows[1].Config);
  rows[0].ImageManifestDescriptor.digest=WEB770.platformDigest;
  rows[1].Name='/phub-web-831';
  rows[1].Id=op.stagedWebId;
  rows[1].Config.Image=WEB831.nextImage;
  rows[1].Config.Labels['org.opencontainers.image.revision']=op.candidateSha;
  rows[1].ImageManifestDescriptor.digest=WEB831.platformDigest;
`;

describe('Web #831 over #770', () => {
  it('binds publication, approval, installed #770 and its controller, rejects reused evidence', () =>
    scenario(
      appearance831 +
        `
      validateCriticalWebOperation(op,now);
      attest820Approval(consent,appearanceBytes,op,message,now);
      assert.throws(()=>verify820Decision({...consent,schema:approval.schema},appearanceBytes,op));
      for(const field of [...Object.keys(publication831),'schema','operationId','expectedWeb','confirmation'])
        assert.throws(()=>validateCriticalWebOperation({...op,[field]:previous[field]},now));
      assert.throws(()=>verify820Predecessor(op,consent,path=>{
        assert(path.endsWith('/'+WEB831.webReleaseId+'-web/rollout-receipt.json'));
        return Buffer.from('{}');
      }),/PREDECESSOR_RECEIPT/);
      const oldPlan={directDecision:{ownerMessageSha256:'0'.repeat(64)}};
      const observed={installedWeb:current,completedAt:new Date(now-1).toISOString()};
      validate770Attempt(op,consent,previous,oldPlan,observed);
      for(const field of ['schema','controllerSha','operationId','stagedWebId'])
        assert.throws(()=>validate770Attempt(op,consent,{...previous,[field]:prior[field]},oldPlan,observed));
      for(const field of ['restoreSha256','expectedWeb'])
        assert.throws(()=>validate770Attempt({...op,[field]:previous[field]},consent,previous,oldPlan,observed));
      assert.throws(()=>validate770Attempt(op,{...consent,...oldPlan.directDecision},previous,oldPlan,observed));
    `,
    ));

  it('admits only the pinned procfs test change and keeps the backup implementation frozen', () =>
    scenario(
      appearance831 +
        `
      const path='scripts/test-timeweb-database-backup.py';
      const entries=['scripts/timeweb-critical-web.js','scripts/timeweb-critical-web.test.ts',
        'docs/runbooks/timeweb-standard-delivery.md','scripts/timeweb-api-web-upgrade.js',
        'scripts/timeweb-web-820.js','scripts/timeweb-web-820-runtime.py'].map(path=>({path,status:'M'}));
      assert.throws(()=>validateWebControllerDelta(entries,op),/SOURCE_DELTA/);
      const full=[...entries,{path,status:'M'}];
      validateWebControllerDelta(full,op);
      assert.throws(()=>validateWebControllerDelta(full,previous),/SOURCE_DELTA/);
      assert.throws(()=>validateWebControllerDelta([...entries,{path:'scripts/control-timeweb-database-backup.py',status:'M'}],op),/SOURCE_DELTA/);
      const { validate831TestBlob }=await import('./scripts/timeweb-critical-web.js');
      const {readFileSync}=await import('node:fs');
      const file=readFileSync(path);
      const blob=createHash('sha1').update('blob '+file.length+'\\0').update(file).digest('hex');
      validate831TestBlob(path,'100644 blob '+blob);
      assert.throws(()=>validate831TestBlob(path,'100644 blob '+'0'.repeat(40)),/BACKUP_TEST_BLOB/);
    `,
    ));

  it('retains #770 by ID, checks both platform digests and recovers after a partial rename', () =>
    scenario(
      appearance831 +
        `
      assert770RollbackSlot(()=> 'phub-web-820-retained',op.schema);
      assert.throws(()=>assert770RollbackSlot(()=> 'phub-web-770-retained',op.schema),/RETENTION/);
      pair();
      for(const row of rows.slice(0,2)){
        const before=row.ImageManifestDescriptor.digest;
        row.ImageManifestDescriptor.digest='changed';
        assert.throws(pair,/PAIR/);
        row.ImageManifestDescriptor.digest=before;
      }
      switch820(pair,command,false,op.schema);
      assert.equal(rows[0].Name,'/phub-web-770-retained');
      switch820(pair,command,true,op.schema);
      assert.throws(()=>switch820(pair,args=>{
        command(args);if(args[0]==='rename')throw Error('interrupted');
      },false,op.schema),/interrupted/);
      switch820(pair,command,true,op.schema);
      assert.equal(rows[1].Name,'/phub-web-831');
      assert.equal(rows[0].Id,current.id);
      assert.equal(rows[0].Name,'/phub-web');
      assert(rows[0].State.Running && !rows[1].State.Running);
    `,
    ));
});
describe('Web #770 over the installed #820 with unchanged #816 backend', () => {
  it('pins the exact artifact, source, controller tail, decision, directory and fallback', () =>
    scenario(
      clubs770 +
        `
      validateCriticalWebOperation(op,now);
      attest820Approval(approval,request,op,message,now);
      const dir=criticalWebDirectories(op);
      assert.equal(dir.transaction,dir.backupDirectory);
      assert(dir.transaction.endsWith('/'+op.candidateSha+'-'+op.publicationRunId+'-1-web'));
      assert.notEqual(dir.transaction,criticalWebDirectories(prior).transaction);
      assert.throws(()=>verify820Decision({...approval,schema:decision.schema},request,op));
      assert.throws(()=>verify820Predecessor(op,approval,()=>Buffer.from('{}')),/PREDECESSOR_RECEIPT/);
      for(const field of Object.keys(publication770)) {
        assert.throws(()=>validateCriticalWebOperation({...op,[field]:prior[field]},now));
      }
      for(const edit of [{schema:prior.schema},{operationId:prior.operationId},{expectedWeb:prior.expectedWeb},
        {confirmation:prior.confirmation},{component:'api'},{stagedWebId:installedWeb.id},
        {expectedApi:{...op.expectedApi,releaseId:WEB770.webReleaseId}}]){
        assert.throws(()=>validateCriticalWebOperation({...op,...edit},now));
      }
      assertCriticalWebMain(op,()=>sha+'\\trefs/heads/main');
      assert.throws(()=>assertCriticalWebMain(op,()=>op.candidateSha+'\\trefs/heads/main'));
      const entries=['scripts/timeweb-critical-web.js','scripts/timeweb-critical-web.test.ts',
        'docs/runbooks/timeweb-standard-delivery.md','scripts/timeweb-api-web-upgrade.js',
        'scripts/timeweb-web-820.js','scripts/timeweb-web-820-runtime.py'].map(path=>({path,status:'M'}));
      validateWebControllerDelta(entries,op);
      assert.throws(()=>validateWebControllerDelta(entries.slice(1),op));
      assert.throws(()=>validateWebControllerDelta([...entries,{path:'apps/web/src/styles.css',status:'M'}],op));
      const plan={compatibility:WEB770,operationSha256:digest(request),candidate:{image:WEB770.nextImage},
        backup:{path:dir.transaction+'/D2-verified.json',sha256:op.restoreSha256},excluded:op.backendSha256};
      validateCriticalWebPlanBinding(plan,op,digest(request));
      assert.throws(()=>validateCriticalWebPlanBinding({...plan,candidate:{image:WEB820.nextImage}},op,digest(request)));
    `,
    ));

  it('requires the prior successful Web, backend, a new restore and a new authorization', () =>
    scenario(
      clubs770 +
        `
      const plan={directDecision:{ownerMessageSha256:'0'.repeat(64)}};
      const observed={installedWeb,completedAt:new Date(now-1).toISOString()};
      validate770Attempt(op,approval,prior,plan,observed);
      for (const edit of [{expectedWeb:prior.expectedWeb},{expectedApi:{id:'another'}},{backendSha256:'changed'},
        {stagedWebId:prior.expectedWeb.id},{restoreSha256:prior.restoreSha256}])
        assert.throws(()=>validate770Attempt({...op,...edit},approval,prior,plan,observed));
      for(const edit of [{id:'different'},{restarts:1},{releaseId:WEB820.webReleaseId},{image:WEB770.nextImage}])
        assert.throws(()=>validate770Attempt(op,approval,prior,plan,{...observed,installedWeb:{...installedWeb,...edit}}));
      for (const edit of [{receivedAt:observed.completedAt},plan.directDecision])
        assert.throws(()=>validate770Attempt(op,{...approval,...edit},prior,plan,observed));
    `,
    ));

  it('rejects configuration drift since #829 and occupied rollback names before stopping Web', () =>
    scenario(
      clubs770 +
        `
      const { validate770Baseline } = await import('./scripts/timeweb-critical-web.js');
      const { assert770RollbackSlot } = await import('./scripts/timeweb-web-820.js');
      const plan={previous:{api:op.expectedApi},secrets:{api:null},composeSha256:'c'.repeat(64)};
      const live={api:op.expectedApi,web:installedWeb,secrets:plan.secrets,composeSha256:plan.composeSha256};
      validate770Baseline({installedWeb,plan},live);
      for(const edit of [{web:{...installedWeb,startedAt:'later'}},{api:{...live.api,id:'wrong'}},
        {secrets:{api:'added'}},{composeSha256:'changed'}]) {
        assert.throws(()=>validate770Baseline({installedWeb,plan},{...live,...edit}),/PREDECESSOR_DRIFT/);
      }
      assert770RollbackSlot(()=> 'phub-web-816-retained');
      assert.throws(()=>assert770RollbackSlot(()=> 'phub-web\\nphub-web-820-retained\\n'),/RETENTION/);
    `,
    ));

  it('switches by ID, preserves the previous backend and restores #820 even after an interrupted rename', () =>
    scenario(
      clubs770 +
        `
      const host=web820Host(op,([verb,type,kind,...ids])=>{
        assert.equal(verb,'inspect');
        return JSON.stringify(ids.map(id=>rows.find(v=>v.Id===id||v.Name==='/'+id)));
      });
      assert.equal(host.inspect('web').releaseId,WEB770.webReleaseId);
      pair();
      const saved=rows[1].ImageManifestDescriptor.digest;
      rows[1].ImageManifestDescriptor.digest=rows[0].ImageManifestDescriptor.digest;
      assert.throws(pair,/PAIR/);
      rows[1].ImageManifestDescriptor.digest=saved;
      switch820(pair,command,false,op.schema);
      assert.equal(rows[0].Name,'/phub-web-820-retained');
      assert.equal(host.inspect('web').releaseId,op.candidateSha+'-'+op.publicationRunId+'-1');
      switch820(pair,command,true,op.schema);
      assert.equal(rows[1].Name,'/phub-web-770');
      assert.equal(host.inspect('web').id,installedWeb.id);
      assert.throws(()=>switch820(pair,args=>{
        command(args);if(args[0]==='rename')throw Error('interrupted');
      },false,op.schema),/interrupted/);
      switch820(pair,command,true,op.schema);
      assert.equal(host.inspect('web').id,installedWeb.id);
      assert.equal(rows[1].State.Running,false);
    `,
    ));
});
describe.each([
  ['770', clubs770],
  ['831', appearance831],
])('Web #%s assets', (_, fixture) => {
  it('requires the correct Home, history and release-specific appearance assets', () =>
    scenario(
      fixture +
        `
      const sri=body=>'sha384-'+createHash('sha384').update(body).digest('base64');
      const files={
        '/manifest.json':JSON.stringify({release:op.candidateSha,entry:'/assets/app-a.js',styles:['/assets/index-a.css'],
          integrity:{'/assets/app-a.js':sri('app'),'/assets/index-a.css':sri('.fh-directory-switch .fh-club-card')}}),
        '/':'<div id="phub-app"></div> /assets/app-a.js /assets/index-a.css','/profile/level-history':'/assets/app-a.js',
        '/assets/HomeDashboardPage-a.css':'.booking-recommendation-ad{}',
        '/vite-manifest.json':JSON.stringify({
          'index.html':{file:'assets/app-a.js',imports:['home'],css:['assets/index-a.css']},
          home:{file:'assets/chunk-a.js',css:['assets/HomeDashboardPage-a.css']},
          'src/ProfileLevelHistoryPage.tsx':{file:'assets/history.js',css:['assets/history.css'],assets:['assets/level-court-a.webp']}}),
        '/assets/chunk-a.js':'fh-directory-switch fh-all-clubs','/assets/index-a.css':'.fh-directory-switch .fh-club-card',
        '/assets/history.js':'PadlHub-Level.png','/assets/history.css':'style','/assets/level-court-a.webp':'image','/assets/app-a.js':'app'
      };
      const additional=[];
      if(op.operationId==='web-831-over-770'){
        const vite=JSON.parse(files['/vite-manifest.json']);
        vite['index.html'].imports.push('settings');
        vite.settings={file:'assets/settings.js',css:['assets/ProfilePage-a.css']};
        files['/vite-manifest.json']=JSON.stringify(vite);
        additional.push('/assets/settings.js','/assets/ProfilePage-a.css');
        files[additional[0]]='appearance-skins lk2:appearance:v1';
        files[additional[1]]='.appearance-colors{}';
        files['/assets/chunk-a.js']+=' fh-primary';
        files['/assets/index-a.css']+=' [data-skin=padlhub] --app-accent';
        const manifest=JSON.parse(files['/manifest.json']);
        manifest.integrity['/assets/index-a.css']=sri(files['/assets/index-a.css']);
        files['/manifest.json']=JSON.stringify(manifest);
      }
      const read=async url=>new Response(files[new URL(url).pathname]??'',{status:200});
      await wait820Ready(op.candidateSha,read);
      const entry=await smoke820(op.candidateSha,read);
      assert.equal(entry,'/assets/app-a.js');
      await probe820('web',true,read,entry);
      await assert.rejects(probe820('web',true,read,'/assets/stale.js'),/PROBE_RESPONSE/);
      for(const path of ['/assets/app-a.js','/assets/index-a.css']){
        files[path]+='changed';await assert.rejects(smoke820(op.candidateSha,read));files[path]=files[path].slice(0,-7);
      }
      for(const path of ['/','/assets/chunk-a.js','/assets/index-a.css','/assets/history.js','/assets/HomeDashboardPage-a.css',...additional]){
        const original=files[path];files[path]='<!doctype html>';await assert.rejects(smoke820(op.candidateSha,read));files[path]=original;
      }
    `,
    ));
});
