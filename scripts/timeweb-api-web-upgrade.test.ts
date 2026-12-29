import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type * as NativeFs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { validateCupSupportProviderEvidence } from './timeweb-api-web-upgrade.js';
import {
  NOW as NATIVE_CAPTURE_AT,
  SOURCE as NATIVE_SOURCE,
  NATIVE_ADAPTER_SHA256,
  encodedNativeFixture,
  reviewedNativeBatchFixture,
} from './timeweb-native-observability-fixtures.js';

function scenario(body: string) {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import {validateApiWebOperation,validateDirectApiWebOperation,validateDirectObservation,observeDirectApiWeb,directOwnerBytes,validateDirectInstalledEvidence,validateControllerDelta,apiWebComposeArgs,apiWebArtifactSmokeArgs,runApiWebTransition,recoverApiWebTransition,githubPublic,overlayBytes,validateRuntimeDelta,validateAppOnlyRuntimeDelta,validateUpgradeReceipt,assertOverlayBytes,recoverApiWebPhase,validateUnchangedImages,writeUpgradeAtomic,reconcileApiWebPhase,normalizeUpgradeHardlink,hashUpgradeDescriptor,INERT_CONTROLLER_BRIDGE,validateControllerBridge,CALLBACK_RUNTIME_BRIDGE,parseRuntimeDelta,validateRuntimeUpgrade,validateScheduleRuntimeBridge,buildApiWebInstalledDescriptor,scheduleMonitoringScopeSha256,validateScheduleDirectObservation,validateScheduleSidecarArchiveReceipt,cupRepliesCompose} from './scripts/timeweb-api-web-upgrade.js';
    ${body}
  `,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
}

it('allows fresh reviewed native CUP monitoring without asserting a provider exact-200 policy', () => {
  const fixture = reviewedNativeBatchFixture();
  const evidence = {
    schema: 'PHUB_TIMEWEB_CUP_SUPPORT_NATIVE_MONITOR_EVIDENCE_V1',
    captureBundle: encodedNativeFixture(fixture.f.bundle).toString(),
    captureReview: encodedNativeFixture(fixture.review).toString(),
    captureTrace: encodedNativeFixture(fixture.trace).toString(),
  };
  const validate = (input: unknown, observedAt = NATIVE_CAPTURE_AT, source = NATIVE_SOURCE) =>
    validateCupSupportProviderEvidence(input, {}, observedAt, source, NATIVE_ADAPTER_SHA256);
  expect(() => validate(evidence)).not.toThrow();
  expect(() => validate(evidence, '2026-11-14T12:00:55.001Z')).toThrow('capture_age');
  expect(() => validate(evidence, NATIVE_CAPTURE_AT, 'f'.repeat(40))).toThrow();
  expect(() => validate({ ...evidence, captureTrace: '{}' })).toThrow();
  expect(() => validate({ ...evidence, alertTestStatus: 'PASSED' })).toThrow();
});
const operation = {
  schema: 'PHUB_TIMEWEB_API_WEB_OPERATION_V1',
  target: 'lk2.padlhub.su',
  controllerSha: 'c'.repeat(40),
  candidateSha: 'a'.repeat(40),
  candidateTree: 'b'.repeat(40),
  sourceCiRunId: '123',
  publicationRunId: '456',
  artifactId: '789',
  artifactDigest: `sha256:${'d'.repeat(64)}`,
  manifestSha256: 'e'.repeat(64),
  expectedApi: {
    id: 'f'.repeat(64),
    image: `ghcr.io/z6v6e6r/phub-api@sha256:${'1'.repeat(64)}`,
    releaseId: `${'2'.repeat(40)}-111-1`,
  },
  expectedWeb: {
    id: '3'.repeat(64),
    image: `ghcr.io/z6v6e6r/phub-web@sha256:${'4'.repeat(64)}`,
    releaseId: `${'5'.repeat(40)}-222-1`,
  },
  confirmation: 'DEPLOY_API_WEB_AAAAAAAAAAAA_FROM_222222222222_555555555555',
};
const directOperation = {
  schema: 'PHUB_TIMEWEB_API_WEB_OPERATION_V2',
  target: 'lk2.padlhub.su',
  controllerSha: 'c'.repeat(40),
  candidateSha: '0d6078be7a50ed3f5761d66071527be003bd568f',
  candidateTree: '5e50be3cb680e0c9db5faf3fcf3fca57ccdedaa4',
  sourceCiRunId: '37034485776',
  publicationRunId: '37038298584',
  artifactId: '11241473445',
  artifactDigest: 'sha256:64b2cbf7f6613d62f3aa08d6da6c65c6d5ff50ebc88e19c5bcbd2239237913e9',
  manifestSha256: '9d631c9adf4ffce0ab68527bcf99828faa72ee1c51f655bf5325c97f435d042e',
  expectedApi: {
    id: 'a'.repeat(64),
    image:
      'ghcr.io/z6v6e6r/phub-api@sha256:c798c0f881daecca72500d0e3e2d525f77ee4df500c2f662a346b521fa9d1681',
    releaseId: 'c43e9dc8da3eb19a1684ed28e989aafacdb5d8bf-36629104876-1',
  },
  expectedWeb: {
    id: 'b'.repeat(64),
    image:
      'ghcr.io/z6v6e6r/phub-web@sha256:887455ea273abc6138bdb176f4af82295c37d56ac9a7a96b83c006e5f4d72b9e',
    releaseId: 'c43e9dc8da3eb19a1684ed28e989aafacdb5d8bf-36629104876-1',
  },
  evidencePolicy: 'CALLBACK_DIRECT_OBSERVATION_V1',
  expiresAt: '2026-10-06T00:00:00.000Z',
  confirmation:
    'DEPLOY_API_WEB_0D6078BE7A50_FROM_C43E9DC8DA3E_C43E9DC8DA3E_DIRECT_15M_NO_PROVIDER_EVIDENCE',
};

describe('application-only prior restore policy', () => {
  it('binds CUP reply activation, direct observation and rollback to the API/Web pilot', () => {
    scenario(`const base=${JSON.stringify(operation)};
      const op={...base,profile:'production',schema:'PHUB_TIMEWEB_API_WEB_APP_ONLY_OPERATION_V1',
        controllerSha:base.candidateSha,backupOperationSha256:'b'.repeat(64),
        expectedApi:{...base.expectedApi,releaseId:'492937113c0f8a7a4c6a3ebf14a512f81f50d873-45892594868-1'},
        expectedWeb:{...base.expectedWeb,releaseId:'6acd50687cbf0c41afede860425cfe3703f97e67-45990361333-1'},
        expiresAt:'2026-11-27T12:00:00.000Z',
        confirmation:'DEPLOY_API_WEB_AAAAAAAAAAAA_FROM_492937113C0F_6ACD50687CBF_CUP_REPLIES_FRESH_DUMP',
        cupReplies:{pilotUserId:'49d4e88c-7d52-4c1c-8f80-2fc99b42f9ca',
          tokenSha256:'1'.repeat(64),tlsSha256:'2'.repeat(64),ownerRestoreDecisionSha256:'3'.repeat(64)}};
      assert.equal(validateApiWebOperation(op),op);
      const config=JSON.parse(cupRepliesCompose(op));
      assert.deepEqual(Object.keys(config.services),['api']);
      assert.equal(config.services.api.environment.CUP_SUPPORT_STAGING_REPLIES_PILOT_USER_ID,op.cupReplies.pilotUserId);
      assert(config.services.api.volumes.every(v=>v.read_only && !v.bind.create_host_path));
      assert(config.services.api.environment.CUP_SUPPORT_STAGING_REPLIES_URL.includes(':19446/'));
      assert(apiWebComposeArgs('/baseline','/transaction/candidate.env','up','api',false,true)
        .includes('/transaction/cup-replies.compose.json'));
      assert.throws(()=>apiWebComposeArgs('/baseline','/transaction/previous-api.env','up','api',false,true));
      assert.throws(()=>apiWebComposeArgs('/baseline','/transaction/candidate.env','up','worker',true,true));
      assert.throws(()=>validateApiWebOperation({...op,expectedWeb:base.expectedWeb}));
      assert.throws(()=>validateApiWebOperation({...op,cupReplies:{...op.cupReplies,pilotUserId:'invalid'}}));
      assert.throws(()=>validateApiWebOperation({...op,cupReplies:{...op.cupReplies,endpoint:'https://other.example'}}));
      let t=Date.parse('2026-11-27T11:00:00.000Z');
      const result=await observeDirectApiWeb({cupPilotOperation:op, inspectService(){},
        probeService:()=>100,attest(){},now:()=>t,sleep:(ms)=>{t+=ms}});
      assert.equal(result.candidateSha,op.candidateSha);
      assert.equal(result.samples.api.privateMs.length,61);
      assert.throws(()=>validateDirectObservation(result));
      assert.throws(()=>validateDirectObservation({...result,candidateSha:'f'.repeat(40)},undefined,op));
    `);
  });

  it('requires its own bound backup and preserves provider monitoring requirements', () => {
    scenario(`const base=${JSON.stringify(operation)};
      const op={...base,profile:'production',schema:'PHUB_TIMEWEB_API_WEB_APP_ONLY_OPERATION_V1',
        controllerSha:base.candidateSha,backupOperationSha256:'b'.repeat(64),
        expiresAt:'2026-11-25T12:00:00.000Z',confirmation:base.confirmation+'_APP_ONLY_PRIOR_RESTORE'};
      assert.equal(validateApiWebOperation(op),op);
      for(const override of [{backupOperationSha256:'missing'},{schema:base.schema},
        {profile:'beta'},{controllerSha:base.controllerSha},{expiresAt:'never'},
        {restoreVerified:true},{ownerProviderMonitoringWaiver:{}},{ownerRestoreDecision:{}}])
        assert.throws(()=>validateApiWebOperation({...op,...override}));
    `);
  });

  it('rejects DB and command changes, unsafe file modes and unreviewed shared schema edits', () => {
    scenario(`const delta={oldMode:'100644',newMode:'100644',oldOid:'a'.repeat(40),
      newOid:'b'.repeat(40),oldType:'blob',newType:'blob',status:'M'};
      assert(validateAppOnlyRuntimeDelta([{...delta,path:'apps/web/src/styles.css'}]));
      assert(validateAppOnlyRuntimeDelta([{...delta,path:'docs/locations.md'}]));
      assert(validateAppOnlyRuntimeDelta([{...delta,path:'scripts/timeweb-api-web-upgrade.js'}]));
      assert(validateAppOnlyRuntimeDelta([{...delta,path:'packages/locations/src/index.ts',
        oldOid:'b7fa4d093ce4a66624e919db649559ba3c43df7c',
        newOid:'c17679b5ac2d5e9867decc9c504290f3c120bd96'}]));
      for(const path of ['packages/database/migrations/0119_cup_calculated_player_levels.sql',
        'packages/database/src/permissions.ts','apps/api/src/locations/location-routes.ts',
        'apps/api/src/payments.ts','scripts/run-timeweb-standard-delivery.js',
        '.github/workflows/publish-timeweb-amd64-images.yaml',
        'contracts/openapi/user/v1/openapi.yaml','deploy/timeweb/compose.beta.yaml',
        'packages/locations/src/index.ts','package-lock.json'])
        assert.throws(()=>validateAppOnlyRuntimeDelta([{...delta,path}]),path);
      assert.throws(()=>validateAppOnlyRuntimeDelta([{...delta,path:'apps/web/src/styles.css',newMode:'120000'}]));
      assert.throws(()=>validateAppOnlyRuntimeDelta([{...delta,path:'apps/web/src/styles.css',status:'D'}]));
    `);
  });

  it('rolls back both images and removes only the candidate descriptor after a lost receipt ACK', () => {
    scenario(`const calls=[];
      const mark=async name=>calls.push(name);
      const ops={backupMode:'app-only',preflight:()=>mark('preflight'),pullAndSmoke:()=>mark('smoke'),
        journal:async phase=>{await mark(phase);if(phase==='SUCCESS')throw Error('lost ACK');},
        activate:svc=>mark('activate '+svc),observe:()=>mark('observe'),attest:()=>mark('attest'),
        installBaseline:()=>mark('descriptor'),restore:svc=>mark('restore '+svc),
        removeCandidateBaseline:()=>mark('remove descriptor'),attestRestored:()=>mark('restored')};
      await assert.rejects(()=>runApiWebTransition(ops),/lost ACK/);
      assert(calls.indexOf('BASELINE_INTENT')<calls.indexOf('descriptor'));
      assert.deepEqual(calls.slice(-5),['restore web','restore api','remove descriptor','restored','ROLLED_BACK']);
    `);
  });

  it('checks invitation eligibility before activation and verifies the schema after binary rollback', () => {
    scenario(`for (const failsAt of [null,'api','web','baseline','rollback']) {
      const calls=[];
      const mark=async name=>calls.push(name);
      const ops={backupMode:'app-only',preflight:()=>mark('preflight'),pullAndSmoke:()=>mark('smoke'),
        journal:phase=>mark(phase),activate:svc=>mark('start:'+svc),
        observe:async ()=>{await mark('monitor');if(failsAt==='rollback')throw Error('provider stale')},
        attest:()=>mark('attest'),installBaseline:()=>mark('descriptor'),
        restore:svc=>mark('restore:'+svc),removeCandidateBaseline:()=>mark('remove descriptor'),
        attestRestored:()=>mark('restored'),
        attestGameInvitationsTransition:async phase=>{
          await mark('verify:'+phase);
          if(phase===failsAt)throw Error('invitation evidence drift');
        }};
      if(failsAt) await assert.rejects(()=>runApiWebTransition(ops),
        failsAt==='rollback'?/rollback_failed/:/invitation evidence drift/);
      else await runApiWebTransition(ops);
      for(const [phase,next] of [['api','start:api'],['web','start:web'],['baseline','descriptor']]){
        assert(!calls.includes(next)||calls.indexOf(next)===calls.indexOf('verify:'+phase)+1);
        if(failsAt===phase)assert(!calls.includes(next));
      }
      assert.equal(calls.includes('SUCCESS'),!failsAt);
      if(failsAt)assert.deepEqual(calls.slice(-6),['restore:web','restore:api',
        'remove descriptor','restored','verify:rollback',failsAt==='rollback'?'ROLLBACK_FAILED':'ROLLED_BACK']);
    }`);
  });
});

describe('explicit API/Web upgrade boundary', () => {
  it('admits the one bounded direct-observation operation and no V1 fallback', () => {
    scenario(
      `const op=${JSON.stringify(directOperation)}; assert.equal(validateDirectApiWebOperation(op),op); for(const change of [v=>v.candidateSha='a'.repeat(40),v=>v.candidateTree='a'.repeat(40),v=>v.sourceCiRunId='1',v=>v.artifactDigest='sha256:'+'a'.repeat(64),v=>v.expectedApi.image=v.expectedWeb.image,v=>v.expectedWeb.releaseId='a'.repeat(40)+'-1-1',v=>v.evidencePolicy='OTHER',v=>v.confirmation='yes',v=>delete v.expiresAt]){const x=structuredClone(op);change(x);assert.throws(()=>validateApiWebOperation(x));} const v1=${JSON.stringify(operation)};assert.throws(()=>validateDirectApiWebOperation(v1));`,
    );
  });
  it('requires 61 real-shape rounds and threshold-safe direct observation', () => {
    scenario(
      `let now=Date.parse('2026-10-03T00:00:00.000Z'); const evidence=await observeDirectApiWeb({inspectService:()=>{},probeService:async()=>10,attest:async()=>{},now:()=>now,sleep:async ms=>{now+=ms;}});assert.equal(evidence.elapsedSeconds,900);assert.equal(evidence.samples.api.privateMs.length,61);validateDirectObservation(evidence);for(const [name,change] of Object.entries({short:v=>v.elapsedSeconds=1,count:v=>v.samples.api.privateMs.pop(),nan:v=>v.samples.web.publicMs[0]=NaN,p95:v=>v.samples.api.p95PublicMs=1501,tail:v=>v.samples.api.privateMs.splice(57,4,2000,2000,2000,2000),provider:v=>v.providerEvidence='PASS',expiry:v=>v.completedAt='2026-10-07T00:00:00.000Z'})){const x=structuredClone(evidence);change(x);assert.throws(()=>validateDirectObservation(x),name);}`,
    );
  });
  it('keeps V1 provider receipts and V2 owner receipts mutually exclusive', () => {
    scenario(
      `const plan='a'.repeat(64);const base={schema:'PHUB_TIMEWEB_API_WEB_RECEIPT_V2',status:'SUCCESS',planSha256:plan,evidencePolicy:'CALLBACK_DIRECT_OBSERVATION_V1',providerEvidenceStatus:'NOT_COLLECTED_EXPLICIT_OVERRIDE',observedAt:new Date().toISOString(),installedBaselineSha256:'b'.repeat(64),observationSha256:'c'.repeat(64),ownerObservationSha256:'d'.repeat(64),evidencePolicySha256:'e'.repeat(64)};validateUpgradeReceipt(base,plan);for(const change of [v=>v.providerReadbackSha256='f'.repeat(64),v=>delete v.ownerObservationSha256,v=>v.schema='PHUB_TIMEWEB_API_WEB_RECEIPT_V1']){const x=structuredClone(base);change(x);assert.throws(()=>validateUpgradeReceipt(x,plan));}`,
    );
  });
  it('requires exact target, candidate, independent previous identities and confirmation', () => {
    scenario(`const op=${JSON.stringify(operation)}; assert.equal(validateApiWebOperation(op),op);
      for(const change of [v=>v.target='elsewhere',v=>v.controllerSha='main',v=>v.publicationRunId='1;id',v=>v.expectedApi.image='latest',v=>v.expectedWeb.releaseId=v.expectedApi.releaseId,v=>v.confirmation='yes',v=>v.extra=true]) {
        const v=structuredClone(op);change(v);assert.throws(()=>validateApiWebOperation(v));
      }
    `);
  });
  it('allows controller-only ancestry delta and rejects runtime, policy widening and deletions', () => {
    scenario(`validateControllerDelta([{status:'M',path:'scripts/run-timeweb-standard-delivery.js'},{status:'A',path:'scripts/timeweb-api-web-upgrade.js'}]);
      for(const path of ['package-lock.json','apps/web/src/App.tsx','deploy/timeweb/compose.beta.yaml','scripts/timeweb-standard-policy.js','.github/workflows/pull-request.yaml'])
        assert.throws(()=>validateControllerDelta([{status:'M',path}]));
      for(const status of ['D','R100','T'])assert.throws(()=>validateControllerDelta([{status,path:'scripts/timeweb-api-web-upgrade.js'}]));
      assert.throws(()=>validateControllerDelta([]));
    `);
  });
  it('renders all profiles for config and limits mutating stages to exact API/Web', () => {
    scenario(`for(const s of ['api','web']) {
      const args=apiWebComposeArgs('/baseline','/overlay','up',s);
      const prefix=['compose','--env-file','/baseline','--env-file','/overlay','-f','/opt/phub/timeweb-beta/standard/source/deploy/timeweb/compose.beta.yaml'];
      assert.deepEqual(args,[...prefix,'up','-d','--no-deps',s]);
      assert(!args.includes('--profile'));assert(!args.includes('--remove-orphans'));
      const pull=apiWebComposeArgs('/baseline','/overlay','pull',s);
      assert.deepEqual(pull,[...prefix,'pull',s]);assert(!pull.includes('--profile'));
      const config=apiWebComposeArgs('/baseline','/overlay','config',s);
      assert.deepEqual(config,[...prefix,'--profile','*','config','--format','json']);
      assert.equal(config.filter(v=>v==='--profile').length,1);
      assert(!config.includes('up'));assert(!config.includes('pull'));
    }
    for(const s of ['worker','realtime','migrator','caddy'])for(const action of ['config','pull','up'])assert.throws(()=>apiWebComposeArgs('/baseline','/overlay',action,s));
    for(const action of ['down','restart','exec','run','build','create','start','rm'])assert.throws(()=>apiWebComposeArgs('/baseline','/overlay',action,'api'));
    `);
  });
  it('keeps artifact smoke offline and read-only with bounded Web-only scratch paths', () => {
    scenario(`const digest='a'.repeat(64);
      const api='ghcr.io/z6v6e6r/phub-api@sha256:'+digest;
      const web='ghcr.io/z6v6e6r/phub-web@sha256:'+digest;
      const prefix=['run','--rm','--network','none','--read-only'];
      assert.deepEqual(apiWebArtifactSmokeArgs('api',api),[...prefix,'--entrypoint','node',api,'--check','/app/apps/api/dist/main.js']);
      assert.deepEqual(apiWebArtifactSmokeArgs('web',web),[...prefix,'--tmpfs','/run:rw,noexec,nosuid,nodev,size=1m,mode=0755','--tmpfs','/var/cache/nginx:rw,noexec,nosuid,nodev,size=8m,mode=0755','--entrypoint','/bin/sh',web,'-ec','nginx -t && test -s /usr/share/nginx/html/index.html']);
      for(const service of ['worker','realtime','migrator','caddy','web;id'])assert.throws(()=>apiWebArtifactSmokeArgs(service,web));
      for(const image of [web.replace('@sha256:'+digest,':latest'),web+';id',web.replace('ghcr.io','elsewhere.io'),api])assert.throws(()=>apiWebArtifactSmokeArgs('web',image));
      assert.throws(()=>apiWebArtifactSmokeArgs('api',web));
    `);
  });
  it('reads public metadata without credentials and stops on unavailable authority', () => {
    scenario(`const calls=[];
      globalThis.fetch=async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({id:1})};};
      await githubPublic('actions/runs/123');assert.equal(calls.length,1);assert.equal(calls[0].options.headers.Authorization,undefined);assert.equal(calls[0].options.redirect,'error');
      await assert.rejects(()=>githubPublic('actions/workflows/publish/dispatches'));
      for(const status of [401,403,404,429,500]){globalThis.fetch=async()=>({ok:false,status});await assert.rejects(()=>githubPublic('actions/runs/123'));}
    `);
  });
  it('protects runtime definition even when candidate image references are unchanged', () => {
    scenario(`validateRuntimeDelta(['apps/web/src/App.tsx','package-lock.json']);
      for(const path of ['deploy/timeweb/compose.beta.yaml','deploy/timeweb/runtime-environment.contract.json','apps/api/Dockerfile','contracts/openapi/user/v1/openapi.yaml','packages/database/migrations/0097.sql','scripts/produce-timeweb-api-web-observability-evidence.js','scripts/verify-timeweb-api-web-observability.js'])assert.throws(()=>validateRuntimeDelta([path]));
    `);
  });
  it('accepts only the reviewed callback runtime bridge and rejects every changed trust field', () => {
    scenario(`const bridge=CALLBACK_RUNTIME_BRIDGE;
      const identity={previousSha:bridge.previousSha,candidateSha:bridge.candidateSha,candidateTree:bridge.candidateTree};
      const entries=structuredClone(bridge.transitions);
      validateRuntimeUpgrade(identity,entries);
      for(const key of Object.keys(identity))assert.throws(()=>validateRuntimeUpgrade({...identity,[key]:'f'.repeat(40)},entries));
      for(let i=0;i<entries.length;i++)for(const [key,value] of Object.entries({path:'other',status:'D',oldMode:'120000',newMode:'100755',oldOid:'f'.repeat(40),newOid:'f'.repeat(40),oldType:'tree',newType:'commit'})){
        const altered=structuredClone(entries);altered[i][key]=value;
        assert.throws(()=>validateRuntimeUpgrade(identity,altered),i+':'+key);
      }
      for(let i=0;i<entries.length;i++)assert.throws(()=>validateRuntimeUpgrade(identity,entries.filter((_,j)=>i!==j)));
      assert.throws(()=>validateRuntimeUpgrade(identity,[...entries,entries[0]]));
      for(const path of ['packages/database/migrations/0097.sql','contracts/openapi/user/v1/openapi.yaml','apps/api/Dockerfile','deploy/timeweb/compose.beta.yaml','scripts/produce-timeweb-api-web-observability-evidence.js'])
        assert.throws(()=>validateRuntimeUpgrade(identity,[...entries,{path}]),/runtime_definition_changed/);
      validateRuntimeUpgrade(identity,[...entries,{path:'apps/web/nginx.conf'}]);
      // API and Web baselines are validated independently before either can activate.
      for(const changed of ['api','web'])for(const service of ['api','web']){
        if(service===changed)assert.throws(()=>validateRuntimeUpgrade({...identity,previousSha:'f'.repeat(40)},entries));
        else validateRuntimeUpgrade(identity,entries);
      }
      for(const path of ['apps/api/src/app.ts','apps/api/src/main.ts','packages/database/package.json','packages/database/src/contact-reader.ts','contracts/openapi/user/v1/openapi.yaml','tsconfig.json'])
        assert.throws(()=>validateControllerDelta([{status:'M',path}]));
    `);
  });
  it('reads the actual reviewed Git range, including full modes and both blob types', () => {
    scenario(`const {execFileSync}=await import('node:child_process');
      const bridge=CALLBACK_RUNTIME_BRIDGE;
      const git=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
      assert.equal(git(['rev-parse',bridge.candidateSha+'^{tree}']),bridge.candidateTree);
      const raw=git(['diff','--raw','--no-abbrev','--no-renames','-z',bridge.previousSha,bridge.candidateSha]);
      const entries=parseRuntimeDelta(raw).map(v=>({...v,oldType:v.oldOid==='0'.repeat(40)?null:git(['cat-file','-t',v.oldOid]),newType:v.newOid==='0'.repeat(40)?null:git(['cat-file','-t',v.newOid])}));
      validateRuntimeUpgrade(bridge,entries);
      assert.throws(()=>validateRuntimeDelta(entries.map(v=>v.path)),/runtime_definition_changed/);
      const identityPaths=['apps/api/src/app.ts','apps/api/src/main.ts','apps/api/Dockerfile','apps/migrator/Dockerfile','packages/database/package.json','packages/database/src/index.ts'];
      assert.equal(git(['diff','--name-only',bridge.previousSha,bridge.candidateSha,'--',...identityPaths]),'');
      const index=git(['show',bridge.candidateSha+':packages/database/src/index.ts']);
      assert(!index.includes('contact-repository'));
    `);
  });
  it('admits the released canonical 4b upgrade without changing the protected renderer', () => {
    scenario(`const {execFileSync}=await import('node:child_process');
      const git=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
      const previousSha='4b8dbaa12c1ec3fea478a5e661465955e4b0c7c0';
      const candidateSha='0a4d640965e921e6d06eeb22de6cc6dcae07f0b1';
      const candidateTree=git(['rev-parse',candidateSha+'^{tree}']);
      const renderer='scripts/render-timeweb-beta-release-env.js';
      assert.equal(git(['rev-parse',previousSha+':'+renderer]),'9ad2df84d16f1683e54f79870ccfbc79d345ca12');
      assert.equal(git(['rev-parse',candidateSha+':'+renderer]),git(['rev-parse',previousSha+':'+renderer]));
      const entries=parseRuntimeDelta(git(['diff','--raw','--no-abbrev','--no-renames','-z',previousSha,candidateSha])).map(v=>({...v,oldType:v.oldOid==='0'.repeat(40)?null:git(['cat-file','-t',v.oldOid]),newType:v.newOid==='0'.repeat(40)?null:git(['cat-file','-t',v.newOid])}));
      assert(!entries.some(v=>v.path===renderer));
      for(const service of ['api','web']){
        validateRuntimeUpgrade({previousSha,candidateSha,candidateTree},entries);
        assert.throws(()=>validateRuntimeUpgrade({previousSha,candidateSha,candidateTree},[...entries,{path:renderer}]),service);
      }
      assert.throws(()=>validateRuntimeDelta([renderer]),/runtime_definition_changed/);
      for(const path of ['packages/database/migrations/0123.sql','contracts/openapi/user/v1/openapi.yaml','contracts/openapi/user/v1/tournament-local.yaml','apps/api/Dockerfile','deploy/timeweb/compose.beta.yaml'])
        assert.throws(()=>validateRuntimeUpgrade({previousSha,candidateSha,candidateTree},[...entries,{path}]));
    `);
  });
  it('fails closed on malformed or renamed raw Git transitions', () => {
    scenario(`const header=':100644 100644 '+'a'.repeat(40)+' '+'b'.repeat(40)+' M';
      assert.deepEqual(parseRuntimeDelta(''),[]);
      assert.equal(parseRuntimeDelta(header+'\\0path\\0')[0].path,'path');
      for(const raw of [header+'\\0path',header+'\\0\\0',header+'\\0path\\0extra\\0',header.replace(' M',' R100')+'\\0old\\0new\\0',header.replace('a'.repeat(40),'a'.repeat(7))+'\\0path\\0'])assert.throws(()=>parseRuntimeDelta(raw));
    `);
  });
  it('admits only the pinned #693 OpenAPI and pilot environment transition', () => {
    scenario(String.raw`
      const {execFileSync}=await import('node:child_process');
      const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
      const previousSha='0a4d640965e921e6d06eeb22de6cc6dcae07f0b1';
      const application='fa6253a5e87bacd36502d077162b3e1fa11f8935';
      const path='deploy/timeweb/runtime-environment.contract.json';
      const config={path,status:'M',oldMode:'100644',newMode:'100644',oldType:'blob',newType:'blob',
        oldOid:git('rev-parse',previousSha+':'+path),newOid:git('rev-parse','e771e8c7a:'+path)};
      const entries=[...parseRuntimeDelta(git('diff','--raw','--no-abbrev','--no-renames','-z',previousSha,application))
        .map(v=>({...v,oldType:v.oldMode==='000000'?null:'blob',newType:'blob'})),config];
      const identity={previousSha,candidateSha:git('rev-parse','HEAD'),candidateTree:git('rev-parse','HEAD^{tree}')};
      const tail=[{status:'M',path},{status:'M',path:'scripts/timeweb-api-web-upgrade.js'}];
      validateRuntimeUpgrade(identity,entries,tail);
      assert.throws(()=>validateRuntimeUpgrade(identity,entries),/callback_runtime_bridge/);
      assert.throws(()=>validateRuntimeUpgrade({...identity,previousSha:application},entries,tail),/whole_court_runtime_bridge/);
      assert.throws(()=>validateRuntimeUpgrade(identity,entries,[...tail,{status:'M',path:'apps/api/src/main.ts'}]),/whole_court_runtime_bridge/);
      assert.throws(()=>validateRuntimeUpgrade(identity,entries.map(v=>v.path===path?{...v,newOid:v.oldOid}:v),tail),/whole_court_runtime_bridge/);
      assert.throws(()=>validateRuntimeUpgrade(identity,[...entries,{path:'packages/database/migrations/0123.sql'}],tail),/runtime_definition_changed/);
    `);
  });
  it('admits only the pinned #695 application and controller file set', () => {
    scenario(String.raw`
      const {execFileSync}=await import('node:child_process');
      const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
      const previousSha='0a4d640965e921e6d06eeb22de6cc6dcae07f0b1';
      const applicationSha='55f38b09d828f81e905f4c3b8709e29dbbba8bac';
      const applicationTree=git('rev-parse',applicationSha+'^{tree}');
      const scheduleController='e82467c16';
      const identity={previousSha,applicationSha,applicationTree};
      const definition='deploy/timeweb/runtime-environment.contract.json';
      const regular={status:'M',oldMode:'100644',newMode:'100644',oldType:'blob',newType:'blob'};
      const entries=[...parseRuntimeDelta(git('diff','--raw','--no-abbrev','--no-renames','-z',previousSha,applicationSha))
        .filter(row=>row.path!==definition)
        .map(row=>({...row,oldType:row.oldMode==='000000'?null:'blob',newType:'blob'})),
        {...regular,path:definition,oldOid:git('rev-parse',previousSha+':'+definition),newOid:git('rev-parse',scheduleController+':'+definition)}];
      const tail=[definition,'scripts/timeweb-api-web-upgrade.js','scripts/timeweb-api-web-upgrade.test.ts',
        'scripts/timeweb-api-web-upgrade.d.ts','scripts/timeweb-commercial-runtime-contract.js',
        'scripts/provision-timeweb-beta-runtime-secrets.js','scripts/provision-timeweb-beta-runtime-secrets.d.ts',
        'scripts/provision-timeweb-beta-runtime-secrets.test.ts','docs/runbooks/timeweb-standard-delivery.md',
        'apps/api/src/main.ts','apps/api/src/games/game-create-schedule-routes.ts',
        'apps/api/src/games/game-create-schedule-routes.test.ts','apps/api/src/subscriptions/subscription-runtime-actor-delegation-issuer.ts',
        'scripts/control-timeweb-database-backup.py','scripts/build-timeweb-canonical-backup-request.py',
        'scripts/test-timeweb-database-backup.py']
        .map(path=>({...regular,path}));
      validateScheduleRuntimeBridge(identity,entries,tail);
      const fixture='scripts/timeweb-closed-application-source.test.ts';
      const ciFix={...regular,path:fixture,oldOid:'51b39d77653eccd8ea7a35e964f299046aaf82c7',newOid:'bba0007c041117a0bd67943661ff32f5e9bdfd95'};
      validateScheduleRuntimeBridge(identity,[...entries,ciFix],[...tail,ciFix]);
      for(const change of [{oldOid:'f'.repeat(40)},{newOid:'f'.repeat(40)},{newMode:'100755'},{path:'scripts/foreign.test.ts'}]){
        assert.throws(()=>validateScheduleRuntimeBridge(identity,entries,[...tail,{...ciFix,...change}]),/schedule_runtime_bridge/);
      }
      assert.throws(()=>validateRuntimeUpgrade(identity,entries),/callback_runtime_bridge/);
      assert.throws(()=>validateScheduleRuntimeBridge({...identity,previousSha:applicationSha},entries,tail),/schedule_runtime_bridge/);
      assert.throws(()=>validateScheduleRuntimeBridge({...identity,applicationTree:'f'.repeat(40)},entries,tail),/schedule_runtime_bridge/);
      assert.throws(()=>validateScheduleRuntimeBridge(identity,entries,tail.slice(1)),/schedule_runtime_bridge/);
      for(const change of [{path:'apps/api/src/app.ts'},{status:'A'},{status:'T'},{newMode:'100755'},{newType:'tree'}]){
        assert.throws(()=>validateScheduleRuntimeBridge(identity,entries,[{...tail[0],...change},...tail.slice(1)]),/schedule_runtime_bridge/);
      }
      assert.throws(()=>validateScheduleRuntimeBridge(identity,entries.map(row=>row.path===definition?{...row,newOid:row.oldOid}:row),tail),/schedule_runtime_bridge/);
      assert.throws(()=>validateScheduleRuntimeBridge(identity,[...entries,{...regular,path:'packages/database/migrations/0123.sql'}],tail),/runtime_definition_changed/);
    `);
  });
  it('derives independent previous overlay bytes and detects changed command inputs', () => {
    scenario(`const op=${JSON.stringify(operation)};const plan={candidate:{api:{releaseId:op.candidateSha+'-456-1',image:op.expectedApi.image},web:{releaseId:op.candidateSha+'-456-1',image:op.expectedWeb.image}},previous:{api:op.expectedApi,web:op.expectedWeb}};
      assert.equal(overlayBytes(plan,'previous-api'), 'PHUB_RELEASE_ID='+op.expectedApi.releaseId+'\\nAPI_IMAGE_DIGEST='+op.expectedApi.image.split('@')[1]+'\\n');
      assert.equal(overlayBytes(plan,'previous-web'), 'PHUB_RELEASE_ID='+op.expectedWeb.releaseId+'\\nWEB_IMAGE_DIGEST='+op.expectedWeb.image.split('@')[1]+'\\n');
      assertOverlayBytes(plan,'candidate',Buffer.from(overlayBytes(plan,'candidate')));
      for(const name of ['candidate','previous-api','previous-web']) {const altered=overlayBytes(plan,name).replace('sha256:','sha512:');assert.throws(()=>assertOverlayBytes(plan,name,Buffer.from(altered)));}
      assert.throws(()=>overlayBytes(plan,'worker'));
    `);
  });
  it('rejects unknown/corrupt receipts and binds terminal reconciliation to its prior status', () => {
    scenario(`const hash='a'.repeat(64);const base={schema:'PHUB_TIMEWEB_API_WEB_RECEIPT_V1',status:'PREPARING',planSha256:hash,observedAt:new Date().toISOString()};
      validateUpgradeReceipt(base,hash);
      for(const change of [v=>v.status='UNKNOWN',v=>v.schema='anything',v=>v.planSha256='b'.repeat(64),v=>v.extra=true,v=>v.observedAt='invalid']){const v=structuredClone(base);change(v);assert.throws(()=>validateUpgradeReceipt(v,hash));}
      validateUpgradeReceipt({...base,status:'RECONCILED',reconciledStatus:'ROLLED_BACK'},hash);
      assert.throws(()=>validateUpgradeReceipt({...base,status:'RECONCILED',reconciledStatus:'OBSERVING'},hash));
      validateUpgradeReceipt({...base,status:'SUCCESS',installedBaselineSha256:'c'.repeat(64),observationSha256:'d'.repeat(64),providerReadbackSha256:'e'.repeat(64),alertReadbackSha256:'f'.repeat(64)},hash);
      assert.throws(()=>validateUpgradeReceipt({...base,status:'SUCCESS'},hash));
    `);
  });
  it('refuses tagged or foreign excluded images before recording installed baseline', () => {
    scenario(`validateUnchangedImages({worker:null,realtime:'ghcr.io/z6v6e6r/phub-realtime@sha256:'+'a'.repeat(64)});
      for(const image of ['ghcr.io/z6v6e6r/phub-worker:latest','ghcr.io/other/phub-worker@sha256:'+'a'.repeat(64),'undefined'])assert.throws(()=>validateUnchangedImages({worker:image,realtime:null}));
    `);
  });
  it('leaves automatic eligibility and forced numeric launcher outside manual mode', () => {
    scenario(`const {standardReleasePlan}=await import('./scripts/timeweb-standard-policy.js');
      assert.equal(standardReleasePlan({paths:['apps/web/src/App.tsx','package-lock.json'],presentationVerified:false,safeWebVerified:false,backendUnchanged:false}).eligible,false);
    `);
    const launcher = readFileSync('deploy/timeweb/operator-entry.sh', 'utf8');
    expect(launcher).not.toContain('--critical-api-web');
  });
});

describe('API/Web transaction recovery', () => {
  it.each([
    'preflight',
    'pullAndSmoke',
    'PREPARED',
    'API_INTENT',
    'api',
    'API_ACTIVE',
    'WEB_INTENT',
    'web',
    'OBSERVING',
    'observe',
    'attest',
    'installBaseline',
    'SUCCESS',
  ])('failure at %s never propagates or declares success', (point) => {
    scenario(`const calls=[];let failed=false;const point=${JSON.stringify(point)};
        const call=async name=>{calls.push(name);if(name===point&&!failed){failed=true;throw Error('fixture');}};
        const ops={preflight:()=>call('preflight'),pullAndSmoke:()=>call('pullAndSmoke'),journal:s=>call(s),activate:s=>call(s),observe:()=>call('observe'),attest:()=>call('attest'),restore:s=>call('restore-'+s),abort:()=>call('abort'),installBaseline:()=>call('installBaseline')};
        await assert.rejects(()=>runApiWebTransition(ops));
        assert(failed);assert.notEqual(calls.at(-1),'SUCCESS');
        if(['preflight','pullAndSmoke','PREPARED'].includes(point)){assert(!calls.includes('api'));assert(!calls.includes('restore-api'));assert(calls.includes('ABORTED'));assert(calls.includes('abort'));}
        else {assert(calls.includes('ROLLED_BACK'));assert(calls.indexOf('restore-web')<calls.indexOf('restore-api'));}
      `);
  });
  it('activates API then Web and fsyncs an intent before each action', () => {
    scenario(`const calls=[];const call=async s=>{calls.push(s);};
      await runApiWebTransition({preflight:()=>call('preflight'),pullAndSmoke:()=>call('pull'),journal:call,activate:call,observe:()=>call('observe'),attest:()=>call('attest'),installBaseline:()=>call('installBaseline'),abort:()=>{throw Error('unexpected');},restore:()=>{throw Error('unexpected');}});
      assert.deepEqual(calls,['preflight','pull','PREPARED','API_INTENT','api','API_ACTIVE','WEB_INTENT','web','OBSERVING','observe','attest','installBaseline','SUCCESS']);
    `);
  });
  it.each(['PREPARING', 'PREPARED'])(
    'crash recovery at %s uses readback abort and never restarts services',
    (phase) => {
      scenario(`const calls=[];const status=await recoverApiWebPhase(${JSON.stringify(phase)},{abort:async()=>calls.push('readback'),journal:async status=>calls.push(status),restore:async()=>{throw Error('must not restart');}});
      assert.equal(status,'ABORTED');assert.deepEqual(calls,['readback','ABORTED']);
    `);
    },
  );
  it('crash recovery restores both independent previous services and never activates candidate', () => {
    scenario(`const calls=[];await recoverApiWebTransition({journal:async s=>calls.push(s),restore:async s=>calls.push(s),attest:async()=>calls.push('unchanged')});
      assert.deepEqual(calls,['ROLLBACK_INTENT','web','api','unchanged','ROLLED_BACK']);
    `);
  });
  it('attempts API restoration after a failed Web restore and retains failed state', () => {
    scenario(`const calls=[];await assert.rejects(()=>recoverApiWebTransition({journal:async s=>calls.push(s),restore:async s=>{calls.push(s);if(s==='web')throw Error('fixture');},attest:async()=>calls.push('attest')}));
      assert.deepEqual(calls,['ROLLBACK_INTENT','web','api','ROLLBACK_FAILED']);
    `);
  });
  it('never declares recovery safe when excluded components or secrets drift', () => {
    scenario(`const calls=[];await assert.rejects(()=>recoverApiWebTransition({journal:async s=>calls.push(s),restore:async()=>{},attest:async()=>{throw Error('drift');}}));
      assert.deepEqual(calls,['ROLLBACK_INTENT','ROLLBACK_FAILED']);
    `);
  });
});

describe('durable exclusion and terminal recovery', () => {
  it('admits exactly one concurrent candidate and leaves no loser plan or partial pointer', () => {
    scenario(`
      const {mkdtempSync,readFileSync,existsSync,readdirSync,lstatSync,rmSync}=await import('node:fs');
      const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {spawn}=await import('node:child_process');
      const root=mkdtempSync(join(tmpdir(),'phub-upgrade-lock-'));const lock=join(root,'active');
      try {
        const script="import {writeUpgradeAtomic} from './scripts/timeweb-api-web-upgrade.js';const [lock,plan,name]=process.argv.slice(1);try{writeUpgradeAtomic(lock,name,true);writeUpgradeAtomic(plan,'plan',true);}catch{process.exitCode=23;}";
        const results=await Promise.all(['a','b'].map(name=>new Promise(resolve=>{const child=spawn(process.execPath,['--input-type=module','-e',script,lock,join(root,'plan-'+name),name]);child.on('exit',resolve);})));
        assert.deepEqual(results.sort((a,b)=>a-b),[0,23]);
        const winner=readFileSync(lock,'utf8');assert(['a','b'].includes(winner));
        assert(existsSync(join(root,'plan-'+winner)));assert(!existsSync(join(root,'plan-'+(winner==='a'?'b':'a'))));
        assert.equal(lstatSync(lock).nlink,1);assert.equal(lstatSync(lock).mode&0o777,0o600);
        assert(!readdirSync(root).some(name=>name.includes('.incoming-')));
      } finally {rmSync(root,{recursive:true,force:true});}
    `);
  });
  it.each(['SUCCESS', 'ROLLED_BACK', 'ABORTED'])(
    'reconciles terminal %s after a crash without activation',
    (status) => {
      scenario(`const calls=[];const ops={attestTerminal:async s=>calls.push('attest-'+s),journalReconciled:async s=>calls.push('journal-'+s),releaseLock:async()=>calls.push('unlock')};
      assert.equal(await reconcileApiWebPhase({status:${JSON.stringify(status)}},ops),'RECONCILED');
      assert.deepEqual(calls,['attest-'+${JSON.stringify(status)},'journal-'+${JSON.stringify(status)},'unlock']);
      calls.length=0;await reconcileApiWebPhase({status:'RECONCILED',reconciledStatus:${JSON.stringify(status)}},ops);assert.equal(calls.at(-1),'unlock');
      calls.length=0;await assert.rejects(()=>reconcileApiWebPhase({status:'OBSERVING'},ops));assert.equal(calls.length,0);
    `);
    },
  );
  it('retains the lock when terminal readback or durable reconciliation fails', () => {
    scenario(`for(const point of ['attestTerminal','journalReconciled']) {
      let unlocked=false;const ops={attestTerminal:async()=>{},journalReconciled:async()=>{},releaseLock:async()=>{unlocked=true;}};ops[point]=async()=>{throw Error('fixture');};
      await assert.rejects(()=>reconcileApiWebPhase({status:'SUCCESS'},ops));assert.equal(unlocked,false);
    }`);
  });
});

it('admits only the pinned CUP Support application and exact API environment contract', () => {
  scenario(`
    const {execFileSync}=await import('node:child_process');
    const {validateCupSupportRuntimeBridge}=await import('./scripts/timeweb-api-web-upgrade.js');
    const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
    const previousSha='b81a2ec93f384d3d40aeb9b39eabdeaa4929ff61';
    const applicationSha='62da4b92e65a02488f893b7ebc53d8b86faca9c9';
    const identity={previousSha,applicationSha,applicationTree:git('rev-parse',applicationSha+'^{tree}')};
    const entries=parseRuntimeDelta(git('diff','--raw','--no-abbrev','--no-renames','-z',previousSha,applicationSha))
      .map(v=>({...v,oldType:v.oldMode==='000000'?null:'blob',newType:'blob'}));
    const path='deploy/timeweb/runtime-environment.contract.json';
    const contract={path,status:'M',oldMode:'100644',newMode:'100644',oldType:'blob',newType:'blob',
      oldOid:git('rev-parse',applicationSha+':'+path),
      newOid:git('rev-parse','c6d2521f509397dc396865143db32a88d36363fb:'+path)};
    const helper={...contract,path:'scripts/timeweb-api-web-upgrade.js'};
    validateCupSupportRuntimeBridge(identity,entries,[contract,helper]);
    // The later history flag must not be admitted by the historical CUP Support bridge.
    assert.throws(()=>validateCupSupportRuntimeBridge(identity,entries,[{...contract,newOid:git('hash-object',path)},helper]),/cup_support_runtime_bridge/);
    const openapi=entries.find(entry=>entry.path==='contracts/openapi/user/v1/openapi.yaml');
    assert.throws(()=>validateCupSupportRuntimeBridge({...identity,previousSha:applicationSha},entries,[contract]),/cup_support_runtime_bridge/);
    assert.throws(()=>validateCupSupportRuntimeBridge(identity,entries.map(e=>e===openapi?{...openapi,newMode:'120000'}:e),[contract]),/cup_support_runtime_bridge/);
    assert.throws(()=>validateCupSupportRuntimeBridge(identity,entries,[{...contract,newOid:contract.oldOid}]),/cup_support_runtime_bridge/);
    assert.throws(()=>validateCupSupportRuntimeBridge(identity,entries,[contract,contract]),/cup_support_runtime_bridge/);
    for(const path of ['apps/api/src/main.ts','apps/worker/src/main.ts','deploy/timeweb/compose.beta.yaml','packages/database/migrations/0123.sql']){
      assert.throws(()=>validateCupSupportRuntimeBridge(identity,entries,[contract,{...helper,path}]),/cup_support_runtime_bridge/);
    }
  `);
});

it('recovers writer hardlink custody after child loss and rejects unrelated twins', () => {
  scenario(`const {mkdtempSync,openSync,writeFileSync,closeSync,linkSync,readFileSync,lstatSync,existsSync,rmSync,chmodSync}=await import('node:fs');const {spawnSync}=await import('node:child_process');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
    const root=mkdtempSync(join(tmpdir(),'phub-hardlink-crash-'));const path=join(root,'active');const twin=path+'.incoming-'+'a'.repeat(24);
    try {
      const script="import {openSync,writeFileSync,fsyncSync,closeSync,linkSync} from 'node:fs';const [path,twin]=process.argv.slice(1);const fd=openSync(twin,'wx',0o600);writeFileSync(fd,'owned-pointer');fsyncSync(fd);closeSync(fd);linkSync(twin,path);process.kill(process.pid,'SIGKILL');";
      const crash=spawnSync(process.execPath,['--input-type=module','-e',script,path,twin]);assert.equal(crash.signal,'SIGKILL');assert.equal(lstatSync(path).nlink,2);
      assert(normalizeUpgradeHardlink(path,process.getuid(),process.getgid()));assert.equal(lstatSync(path).nlink,1);assert(!existsSync(twin));assert.equal(readFileSync(path,'utf8'),'owned-pointer');
      assert.equal(normalizeUpgradeHardlink(path,process.getuid(),process.getgid()),false);
      const other=join(root,'unrelated');linkSync(path,other);assert.throws(()=>normalizeUpgradeHardlink(path,process.getuid(),process.getgid()));
    }finally{rmSync(root,{recursive:true,force:true});}
  `);
});

it('pins nonexecuted bridge additions without admitting runtime or later drift', () => {
  scenario(`const b=INERT_CONTROLLER_BRIDGE;const entries=Object.entries(b.blobs).map(([path,oid])=>({status:'A',mode:'100644',type:'blob',path,oid}));
    validateControllerBridge(b.candidate,b.sha,entries);
    for(const change of [v=>v.status='M',v=>v.status='D',v=>v.status='R100',v=>v.mode='100755',v=>v.mode='120000',v=>v.type='tree',v=>v.oid='0'.repeat(40),v=>v.path='packages/database/migrations/0097.sql']) {
      const altered=structuredClone(entries);change(altered[0]);assert.throws(()=>validateControllerBridge(b.candidate,b.sha,altered));
    }
    assert.throws(()=>validateControllerBridge('a'.repeat(40),b.sha,entries));assert.throws(()=>validateControllerBridge(b.candidate,'b'.repeat(40),entries));
    assert.throws(()=>validateControllerBridge(b.candidate,b.sha,entries.slice(1)));assert.throws(()=>validateControllerBridge(b.candidate,b.sha,[...entries,entries[0]]));
    assert.throws(()=>validateControllerDelta(entries));assert.throws(()=>validateRuntimeDelta(entries.map(v=>v.path)));
  `);
});
it('hashes backups above 1 GiB with bounded memory and rejects invalid size', () => {
  scenario(`const {mkdtempSync,openSync,closeSync,ftruncateSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');
    const root=mkdtempSync(join(tmpdir(),'phub-backup-hash-'));const fd=openSync(join(root,'backup'),'wx+',0o600);
    try {
      assert.throws(()=>hashUpgradeDescriptor(fd));
      const size=1024**3+1;ftruncateSync(fd,size);assert.throws(()=>hashUpgradeDescriptor(fd,1024**3));
      const expected=createHash('sha256');const block=Buffer.alloc(1024**2);for(let i=0;i<1024;i++)expected.update(block);expected.update(Buffer.alloc(1));
      assert.equal(hashUpgradeDescriptor(fd),expected.digest('hex'));
    }finally{closeSync(fd);rmSync(root,{recursive:true,force:true});}
  `);
});

function directScenario(body: string) {
  scenario(`
    const {createHash}=await import('node:crypto');
    const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
    const bytes=value=>Buffer.from(JSON.stringify(value)+'\\n');
    const op=${JSON.stringify(directOperation)};
    const operationBytes=bytes(op);
    const ownerBytes=directOwnerBytes(op,sha(operationBytes));
    const owner=JSON.parse(ownerBytes);
    let clock=Date.parse('2026-10-03T00:00:00.000Z');
    const probes={inspectService:()=>{},probeService:async()=>10,attest:async()=>{},now:()=>clock,sleep:async ms=>{clock+=ms;}};
    const observation=await observeDirectApiWeb(probes);
    const observationBytes=bytes(observation);
    const releaseId=op.candidateSha+'-'+op.publicationRunId+'-1';
    const images={api:'ghcr.io/z6v6e6r/phub-api@sha256:'+'7'.repeat(64),web:'ghcr.io/z6v6e6r/phub-web@sha256:'+'8'.repeat(64)};
    const plan={schema:'PHUB_TIMEWEB_API_WEB_PLAN_V2',controllerSha:op.controllerSha,operationSha256:sha(operationBytes),evidencePolicy:op.evidencePolicy,evidencePolicySha256:owner.policySha256,ownerObservationSha256:sha(ownerBytes),manifestSha256:op.manifestSha256,artifactDigest:op.artifactDigest,previous:{api:op.expectedApi,web:op.expectedWeb},candidate:{api:{releaseId,image:images.api},web:{releaseId,image:images.web}}};
    const planBytes=bytes(plan);
    const receipt={schema:'PHUB_TIMEWEB_API_WEB_RECEIPT_V2',status:'SUCCESS',planSha256:sha(planBytes),observedAt:observation.completedAt,evidencePolicy:op.evidencePolicy,providerEvidenceStatus:'NOT_COLLECTED_EXPLICIT_OVERRIDE',installedBaselineSha256:'b'.repeat(64),observationSha256:sha(observationBytes),ownerObservationSha256:sha(ownerBytes),evidencePolicySha256:owner.policySha256};
    ${body}
  `);
}

describe('direct observation custody and failure recovery', () => {
  it('binds contextual receipts to persisted plan bytes including the newline', () => {
    directScenario(`validateUpgradeReceipt(receipt,sha(planBytes),op,plan,planBytes);
      assert.throws(()=>validateUpgradeReceipt(receipt,sha(planBytes),op,plan,Buffer.from(JSON.stringify(plan))),/receipt_context/);
      assert.throws(()=>validateUpgradeReceipt(receipt,sha(planBytes),op,{...plan,controllerSha:'f'.repeat(40)},planBytes),/receipt_context/);
      assert.throws(()=>validateUpgradeReceipt(receipt,sha(planBytes),${JSON.stringify(operation)},plan,planBytes),/receipt_context/);
      assert.throws(()=>validateUpgradeReceipt({...receipt,evidencePolicy:'OTHER'},sha(planBytes),op,plan,planBytes));`);
  });
  it('accepts historical evidence after current-time expiry but refuses a new deployment', () => {
    directScenario(`const original=Date.now;Date.now=()=>Date.parse('2026-10-07T00:00:00.000Z');try{
      assert.throws(()=>validateDirectApiWebOperation(op,true));
      validateDirectApiWebOperation(op);
      validateDirectInstalledEvidence(receipt,planBytes,operationBytes,ownerBytes,observationBytes,releaseId,images);
      const late=structuredClone(observation);late.completedAt='2026-10-07T00:00:00.000Z';late.elapsedSeconds=(Date.parse(late.completedAt)-Date.parse(late.startedAt))/1000;
      assert.throws(()=>validateDirectObservation(late));
      const calls=[];await recoverApiWebPhase('OBSERVING',{journal:async s=>calls.push(s),restore:async s=>calls.push(s),attest:async()=>{}});
      assert.deepEqual(calls,['ROLLBACK_INTENT','web','api','ROLLED_BACK']);
    }finally{Date.now=original;}`);
  });
  it('rejects changed exact scope, policy and prior service identities', () => {
    directScenario(`for(const change of [v=>v.controllerSha='main',v=>v.target='other',v=>v.publicationRunId='1',v=>v.artifactId='1',v=>v.manifestSha256='f'.repeat(64),v=>v.expectedApi.releaseId='f'.repeat(40)+'-1-1',v=>v.expectedWeb.image=v.expectedApi.image,v=>v.expiresAt='2026-10-04T00:00:00.000Z',v=>v.expiresAt='2026-10-07T00:00:00.000Z',v=>v.confirmation=v.confirmation.replace('_DIRECT_15M_NO_PROVIDER_EVIDENCE',''),v=>delete v.evidencePolicy]){
      const altered=structuredClone(op);change(altered);assert.throws(()=>validateApiWebOperation(altered));
    }`);
  });
  it.each(['private', 'public', 'identity', 'attest'])(
    'rolls back a %s direct-observation failure',
    (point) => {
      directScenario(`const point=${JSON.stringify(point)};const calls=[];
      const failing={...probes,inspectService:s=>{if(point==='identity')throw Error('restart');},probeService:async(s,publicProbe)=>{if((point==='public'&&publicProbe)||(point==='private'&&!publicProbe))throw Error('readiness');return 10;},attest:async()=>{if(point==='attest')throw Error('owner_drift');}};
      await assert.rejects(()=>runApiWebTransition({preflight:async()=>{},pullAndSmoke:async()=>{},journal:async s=>calls.push(s),activate:async()=>{},observe:()=>observeDirectApiWeb(failing),attest:async()=>{},installBaseline:async()=>{},restore:async s=>calls.push('restore-'+s),abort:async()=>{}}));
      assert(!calls.includes('SUCCESS'));assert(calls.includes('ROLLED_BACK'));assert(calls.indexOf('restore-web')<calls.indexOf('restore-api'));`);
    },
  );
  it('derives latency and timing evidence from raw samples', () => {
    directScenario(`for(const change of [v=>v.samples.api.privateMs[0]=-1,v=>v.elapsedSeconds=NaN,v=>v.samples.api.p95PrivateMs=0,v=>v.samples.api.timestamps[1]=v.samples.api.timestamps[0],v=>v.samples.web.timestamps[0]='2026-09-01T00:00:00.000Z']){const altered=structuredClone(observation);change(altered);assert.throws(()=>validateDirectObservation(altered));}
      const split=structuredClone(observation);split.samples.api.privateMs.splice(0,3,1600,1600,1600);split.samples.api.publicMs.splice(3,3,1600,1600,1600);assert.throws(()=>validateDirectObservation(split));
      await assert.rejects(()=>observeDirectApiWeb({...probes,sleep:async()=>{}}));`);
  });
  it('binds historical operation, plan, owner and component descriptors', () => {
    directScenario(`validateDirectInstalledEvidence(receipt,planBytes,operationBytes,ownerBytes,observationBytes,releaseId,images);
      for(const change of [v=>v.operationSha256='f'.repeat(64),v=>v.ownerObservationSha256='f'.repeat(64),v=>v.controllerSha='f'.repeat(40),v=>v.schema='PHUB_TIMEWEB_API_WEB_PLAN_V1',v=>v.evidencePolicy='OTHER',v=>v.candidate.api.image=images.web,v=>v.candidate.web.releaseId='f'.repeat(40)+'-1-1',v=>v.previous.api.id='f'.repeat(64),v=>v.manifestSha256='f'.repeat(64)]){
        const altered=structuredClone(plan);change(altered);const alteredBytes=bytes(altered);const alteredReceipt={...receipt,planSha256:sha(alteredBytes)};
        assert.throws(()=>validateDirectInstalledEvidence(alteredReceipt,alteredBytes,operationBytes,ownerBytes,observationBytes,releaseId,images));
      }
      assert.throws(()=>validateDirectInstalledEvidence(receipt,planBytes,operationBytes,Buffer.from('tampered'),observationBytes,releaseId,images));
      assert.throws(()=>validateDirectInstalledEvidence(receipt,planBytes,operationBytes,ownerBytes,Buffer.from('tampered'),releaseId,images));
      assert.throws(()=>validateDirectInstalledEvidence(receipt,planBytes,operationBytes,ownerBytes,observationBytes,'f'.repeat(40)+'-1-1',images));`);
  });
});

describe('dormant JOIN hooks in the existing API/Web transition', () => {
  const fixture = `
    const calls=[];let secrets='previous';let failed=false;
    const event=async name=>{calls.push(name);if(name===failure&&!failed){failed=true;throw Error('injected')}};
    const ops={secretMode:'join-dormant',preflight:()=>event('preflight'),pullAndSmoke:()=>event('pull'),journal:s=>event('journal:'+s),
      installSecrets:async()=>{await event('installSecrets');secrets='candidate'},restoreSecrets:async()=>{await event('restoreSecrets');secrets='previous'},
      activate:async s=>{assert.equal(secrets,'candidate');await event('activate:'+s)},observe:()=>event('observe'),attest:()=>event('attest'),
      installBaseline:()=>event('baseline'),removeCandidateBaseline:()=>event('removeBaseline'),abort:()=>event('abort'),
      restore:async s=>{assert.equal(secrets,'previous');await event('restore:'+s)},attestRestored:()=>event('restored')};
  `;
  it('seals secret intent before swapping and never starts Worker or a migrator', () => {
    scenario(
      `const failure='';${fixture}await runApiWebTransition(ops);assert.deepEqual(calls,['preflight','pull','journal:PREPARED','journal:SECRET_SWAP_INTENT','installSecrets','journal:SECRETS_ACTIVE','journal:API_INTENT','activate:api','journal:API_ACTIVE','journal:WEB_INTENT','activate:web','journal:OBSERVING','observe','attest','journal:BASELINE_INTENT','baseline','journal:SUCCESS']);`,
    );
  });
  it.each([
    'journal:SECRET_SWAP_INTENT',
    'installSecrets',
    'journal:SECRETS_ACTIVE',
    'journal:API_INTENT',
    'activate:api',
    'journal:API_ACTIVE',
    'journal:WEB_INTENT',
    'activate:web',
    'journal:OBSERVING',
    'observe',
    'attest',
    'journal:BASELINE_INTENT',
    'baseline',
    'journal:SUCCESS',
  ])('recovers lost ACK/failure at %s with old secrets before the previous API', (failure) => {
    scenario(
      `const failure=${JSON.stringify(failure)};${fixture}await assert.rejects(()=>runApiWebTransition(ops));const start=calls.indexOf('journal:ROLLBACK_INTENT');assert.ok(start>=0);assert.deepEqual(calls.slice(start),['journal:ROLLBACK_INTENT','restoreSecrets','restore:web','restore:api','removeBaseline','restored','journal:ROLLED_BACK']);assert.equal(secrets,'previous');`,
    );
  });
  it.each(['preflight', 'pull', 'journal:PREPARED'])(
    'aborts without secret or service writes before intent at %s',
    (failure) => {
      scenario(
        `const failure=${JSON.stringify(failure)};${fixture}await assert.rejects(()=>runApiWebTransition(ops));assert.ok(calls.includes('abort'));assert.ok(!calls.includes('installSecrets'));assert.ok(!calls.some(v=>v.startsWith('activate:')));`,
      );
    },
  );
  it('continues API restoration when restoring Web fails, retaining failed ownership', () => {
    scenario(
      `const failure='restore:web';${fixture}await assert.rejects(()=>recoverApiWebTransition(ops),/rollback_failed/);assert.ok(calls.includes('restore:api'));assert.ok(!calls.includes('removeBaseline'));assert.equal(calls.at(-1),'journal:ROLLBACK_FAILED');`,
    );
  });
  it('never recreates the old API if restoring the old secret inode failed', () => {
    scenario(
      `const failure='restoreSecrets';${fixture}await assert.rejects(()=>recoverApiWebTransition(ops),/rollback_failed/);assert.ok(!calls.includes('restore:api'));assert.equal(calls.at(-1),'journal:ROLLBACK_FAILED');`,
    );
  });
  it.each(['SECRET_SWAP_INTENT', 'SECRETS_ACTIVE', 'BASELINE_INTENT'])(
    'recognizes %s only for the bounded JOIN operation',
    (phase) => {
      scenario(
        `const failure='';${fixture}assert.equal(await recoverApiWebPhase(${JSON.stringify(phase)},ops),'ROLLED_BACK');delete ops.secretMode;await assert.rejects(()=>recoverApiWebPhase(${JSON.stringify(phase)},ops),/invalid_recovery_phase/);`,
      );
    },
  );
  it('does not let legacy receipts claim secret swap phases or the JOIN schema', () => {
    scenario(
      `for(const schema of ['PHUB_TIMEWEB_API_WEB_RECEIPT_V1','PHUB_TIMEWEB_API_WEB_RECEIPT_V2'])assert.throws(()=>validateUpgradeReceipt({schema,status:'SECRET_SWAP_INTENT',planSha256:'a'.repeat(64),observedAt:new Date().toISOString()},'a'.repeat(64)));`,
    );
  });
  it.each(['activate:web', 'observe'])(
    'preserves rollback ordering on API/Web schedule failure at %s',
    (failure) => {
      scenario(
        `const failure=${JSON.stringify(failure)};${fixture}ops.secretMode='schedule-read';await assert.rejects(()=>runApiWebTransition(ops));assert(calls.indexOf('installSecrets')<calls.indexOf('activate:api'));assert(calls.indexOf('restoreSecrets')<calls.indexOf('restore:api'));assert(!calls.some(v=>v.includes('worker')||v.includes('migrator')));assert.equal(calls.at(-1),'journal:ROLLED_BACK');ops.secretMode='unknown';await assert.rejects(()=>runApiWebTransition(ops),/invalid_secret_mode/);`,
      );
    },
  );
  it('restores the prior CUP Support environment before restoring the API', () => {
    scenario(
      `const failure='activate:web';${fixture}ops.secretMode='cup-support-staging';await assert.rejects(()=>runApiWebTransition(ops));assert.deepEqual(calls.slice(calls.indexOf('journal:ROLLBACK_INTENT')),['journal:ROLLBACK_INTENT','restoreSecrets','restore:web','restore:api','removeBaseline','restored','journal:ROLLED_BACK']);assert.equal(secrets,'previous');`,
    );
  });

  it('binds CUP Support operation, backup proof, and secret receipt to the running predecessor', () => {
    scenario(`
      const {createHash}=await import('node:crypto');
      const {cupSupportAlertScopeSha256,validateCupSupportDirectObservation}=await import('./scripts/timeweb-api-web-upgrade.js');
      const {CUP_SUPPORT_LEGACY_RUNTIME_SET_ID}=await import('./scripts/provision-timeweb-beta-runtime-secrets.js');
      const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const previousId='b81a2ec93f384d3d40aeb9b39eabdeaa4929ff61-45606826648-1';
      const op=${JSON.stringify(operation)};
      Object.assign(op,{schema:'PHUB_TIMEWEB_API_WEB_CUP_SUPPORT_OPERATION_V1',profile:'production',controllerSha:op.candidateSha,
        backupOperationSha256:'b'.repeat(64),ownerRestoreDecisionSha256:'c'.repeat(64),expiresAt:'2030-01-01T00:00:00.000Z',
        expectedCurrentSecretSetReleaseId:CUP_SUPPORT_LEGACY_RUNTIME_SET_ID,
        candidateSecretHashes:Object.fromEntries(['api.env','worker.env','realtime.env','migrator.env','.release-identity.json'].map(key=>[key,'a'.repeat(64)])),
        confirmation:'DEPLOY_API_WEB_AAAAAAAAAAAA_FROM_B81A2EC93F38_B81A2EC93F38_CUP_SUPPORT_STAGING'});
      op.expectedApi.releaseId=previousId;
      op.expectedWeb.releaseId=previousId;
      const messageSha256='a6414dc35154adabb89b9d04b3e446f1ec85746bbaf0f0a74677f7eeb2546446';
      op.ownerAlertDecision={schema:'PHUB_TIMEWEB_CUP_SUPPORT_ALERT_DECISION_V1',
        authority:'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1',messageSha256,
        reference:'codex-user-message-sha256:'+messageSha256,receivedAt:'2029-12-31T23:00:00.000Z',
        scopeSha256:cupSupportAlertScopeSha256(op)};
      validateApiWebOperation(op);
      for(const modify of [
        v=>v.profile='beta',
        v=>delete v.backupOperationSha256,
        v=>delete v.ownerRestoreDecisionSha256,
        v=>v.expectedApi.releaseId='3'.repeat(40)+'-1-1',
        v=>v.expectedCurrentSecretSetReleaseId=previousId,
        v=>v.candidateSecretHashes.extra='e'.repeat(64),
        v=>v.expectedWorker=v.expectedApi,
        v=>v.ownerProviderMonitoringWaiver={},
        v=>delete v.ownerAlertDecision,
        v=>v.ownerAlertDecision.messageSha256='e'.repeat(64),
        v=>v.ownerAlertDecision.scopeSha256='f'.repeat(64),
      ]){
        const changed=structuredClone(op);modify(changed);
        assert.throws(()=>validateApiWebOperation(changed));
      }
      const candidateId=op.candidateSha+'-456-1';
      const plan={schema:'PHUB_TIMEWEB_API_WEB_CUP_SUPPORT_PLAN_V1',controllerSha:op.controllerSha,secretSetReleaseId:previousId,
        backup:{operationSha256:op.backupOperationSha256},
        ownerAlertDecisionSha256:sha(op.ownerAlertDecision),operationSha256:sha(op),createdAt:'2029-12-31T23:15:00.000Z',
        previous:{api:op.expectedApi,web:op.expectedWeb},candidate:{api:op.expectedApi,web:op.expectedWeb},candidateSecrets:{releaseId:candidateId},unchangedServiceImages:{}};
      const bytes=Buffer.from(JSON.stringify(plan));
      const hash=createHash('sha256').update(bytes).digest('hex');
      const receipt={schema:'PHUB_TIMEWEB_API_WEB_CUP_SUPPORT_RECEIPT_V1',status:'SECRET_SWAP_INTENT',planSha256:hash,observedAt:new Date().toISOString(),
        alertTestStatus:'REPLACED_BY_OWNER_APPROVED_DIRECT_HTTP',ownerAlertDecisionSha256:sha(op.ownerAlertDecision)};
      validateUpgradeReceipt(receipt,hash,op,plan,bytes);
      assert.throws(()=>validateUpgradeReceipt({...receipt,schema:'PHUB_TIMEWEB_API_WEB_APP_ONLY_RECEIPT_V1'},hash,op,plan,bytes));
      assert(buildApiWebInstalledDescriptor({PHUB_RELEASE_ID:previousId},plan,candidateId,'/test/receipt').toString()
        .includes('PHUB_RUNTIME_SECRET_SET_RELEASE_ID='+candidateId));
      const success={...receipt,status:'SUCCESS',installedBaselineSha256:'a'.repeat(64),observationSha256:'b'.repeat(64),providerReadbackSha256:'c'.repeat(64)};
      validateUpgradeReceipt(success,hash,op,plan,bytes);
      assert.throws(()=>validateUpgradeReceipt({...success,alertReadbackSha256:'d'.repeat(64)},hash,op,plan,bytes));
      assert.throws(()=>validateUpgradeReceipt({...success,providerReadbackSha256:undefined},hash,op,plan,bytes));
      const startedAt='2029-12-31T23:20:00.000Z';
      const completedAt='2029-12-31T23:35:00.000Z';
      const sample=()=>({privateMs:Array(61).fill(40),publicMs:Array(61).fill(75),
        timestamps:Array.from({length:61},(_,i)=>new Date(Date.parse(startedAt)+15000*i).toISOString()),p95PrivateMs:40,p95PublicMs:75});
      const observation={schema:'PHUB_TIMEWEB_CUP_SUPPORT_DIRECT_OBSERVATION_V1',operationSha256:sha(op),planSha256:hash,
        candidateSha:op.candidateSha,startedAt,completedAt,elapsedSeconds:900,samples:{api:sample(),web:sample()},serverErrors:0};
      validateCupSupportDirectObservation(observation,op,plan,hash);
      for (const change of [v=>v.serverErrors=1,v=>v.samples.api.publicMs.pop(),v=>v.completedAt=startedAt,v=>v.candidateSha='e'.repeat(40)]) {
        const altered=structuredClone(observation);change(altered);
        assert.throws(()=>validateCupSupportDirectObservation(altered,op,plan,hash));
      }

      const providerMessageSha256='bdf1377968e3309bdf378c6c9962b5ece2360bddfed3808f7a82fec6d7567ff5';
      const waivedOp={...op,ownerProviderDecision:{...op.ownerAlertDecision,
        schema:'PHUB_TIMEWEB_CUP_SUPPORT_PROVIDER_DECISION_V1',
        messageSha256:providerMessageSha256,reference:'codex-user-message-sha256:'+providerMessageSha256,
        receivedAt:'2029-12-31T23:05:00.000Z'}};
      validateApiWebOperation(waivedOp);
      for (const change of [
        v=>v.ownerProviderDecision=null,
        v=>v.ownerProviderDecision=v.ownerAlertDecision,
        v=>v.ownerProviderDecision.receivedAt=v.expiresAt,
        v=>v.ownerProviderDecision.scopeSha256='f'.repeat(64),
        v=>v.publicationRunId='457',
        v=>delete v.ownerAlertDecision,
      ]) {
        const altered=structuredClone(waivedOp);change(altered);
        assert.throws(()=>validateApiWebOperation(altered));
      }
      const genericOp=${JSON.stringify(operation)};
      assert.throws(()=>validateApiWebOperation({...genericOp,ownerProviderDecision:waivedOp.ownerProviderDecision}));

      const waivedPlan={...plan,operationSha256:sha(waivedOp),ownerProviderDecisionSha256:sha(waivedOp.ownerProviderDecision)};
      const waivedBytes=Buffer.from(JSON.stringify(waivedPlan));
      const waivedHash=sha(waivedPlan);
      const waivedObservation={...observation,operationSha256:sha(waivedOp),planSha256:waivedHash};
      validateCupSupportDirectObservation(waivedObservation,waivedOp,waivedPlan,waivedHash);
      const waivedSuccess={...receipt,status:'SUCCESS',planSha256:waivedHash,observedAt:completedAt,
        installedBaselineSha256:'a'.repeat(64),observationSha256:sha(waivedObservation),
        providerMonitoringStatus:'NOT_CHECKED_OWNER_APPROVED_DIRECT_HTTP',
        ownerProviderDecisionSha256:waivedPlan.ownerProviderDecisionSha256};
      validateUpgradeReceipt(waivedSuccess,waivedHash,waivedOp,waivedPlan,waivedBytes);
      validateUpgradeReceipt({...waivedSuccess,status:'RECONCILED',reconciledStatus:'SUCCESS'},waivedHash,waivedOp,waivedPlan,waivedBytes);
      assert.throws(()=>validateUpgradeReceipt(waivedSuccess,waivedHash,op,waivedPlan,waivedBytes));
      const earlyPlan={...waivedPlan,createdAt:'2029-12-31T23:04:59.000Z'};
      assert.throws(()=>validateUpgradeReceipt({...waivedSuccess,planSha256:sha(earlyPlan)},sha(earlyPlan),waivedOp,earlyPlan,Buffer.from(JSON.stringify(earlyPlan))));
      for (const change of [
        v=>v.providerMonitoringStatus='PASS',
        v=>delete v.providerMonitoringStatus,
        v=>v.ownerProviderDecisionSha256='a'.repeat(64),
        v=>v.providerReadbackSha256='a'.repeat(64),
        v=>delete v.observationSha256,
      ]) {
        const altered=structuredClone(waivedSuccess);change(altered);
        assert.throws(()=>validateUpgradeReceipt(altered,waivedHash,waivedOp,waivedPlan,waivedBytes));
      }
    `);
  });
  it('binds the schedule schemas to production and records the candidate set', () => {
    scenario(`
      const op=${JSON.stringify(operation)};
      const predecessor='0a4d640965e921e6d06eeb22de6cc6dcae07f0b1';
      const previousId=predecessor+'-45011215364-1';
      op.schema='PHUB_TIMEWEB_API_WEB_SCHEDULE_READ_OPERATION_V1';
      op.profile='production';
      op.controllerSha=op.candidateSha;
      op.expectedApi.releaseId=previousId;
      op.expectedWeb.releaseId=previousId;
      op.expectedCurrentSecretSetReleaseId=previousId;
      op.backupOperationSha256='b'.repeat(64);
      op.expiresAt='2030-01-01T00:00:00.000Z';
      op.candidateSecretHashes=Object.fromEntries(['api.env','worker.env','realtime.env','migrator.env','.release-identity.json'].map(k=>[k,'a'.repeat(64)]));
      op.confirmation='DEPLOY_API_WEB_AAAAAAAAAAAA_FROM_0A4D640965E9_0A4D640965E9_SCHEDULE_READ';
      validateApiWebOperation(op);
      for(const change of [v=>v.profile='beta',v=>v.controllerSha='e'.repeat(40),v=>v.expectedWeb.releaseId='b'.repeat(40)+'-12-1',v=>v.candidateSecretHashes.extra='a'.repeat(64),v=>delete v.expiresAt,v=>v.expiresAt='2030-02-30T00:00:00.000Z',v=>v.confirmation=v.confirmation.replace('_SCHEDULE_READ','')]){
        const invalid=structuredClone(op);change(invalid);assert.throws(()=>validateApiWebOperation(invalid));
      }
      const {createHash}=await import('node:crypto');
      const candidateId=op.candidateSha+'-456-1';
      const plan={schema:'PHUB_TIMEWEB_API_WEB_SCHEDULE_READ_PLAN_V1',controllerSha:op.controllerSha,secretSetReleaseId:previousId,
        previous:{api:op.expectedApi,web:op.expectedWeb},candidate:{api:op.expectedApi,web:op.expectedWeb},candidateSecrets:{releaseId:candidateId},unchangedServiceImages:{}};
      const planBytes=Buffer.from(JSON.stringify(plan));
      const planSha256=createHash('sha256').update(planBytes).digest('hex');
      const receipt={schema:'PHUB_TIMEWEB_API_WEB_SCHEDULE_READ_RECEIPT_V1',status:'SECRET_SWAP_INTENT',planSha256,observedAt:new Date().toISOString()};
      validateUpgradeReceipt(receipt,planSha256,op,plan,planBytes);
      assert.throws(()=>validateUpgradeReceipt({...receipt,schema:'PHUB_TIMEWEB_API_WEB_RECEIPT_V1'},planSha256,op,plan,planBytes));
      const descriptor=buildApiWebInstalledDescriptor({PHUB_RELEASE_ID:previousId},plan,candidateId,'/test/receipt');
      assert(descriptor.toString().includes('PHUB_RUNTIME_SECRET_SET_RELEASE_ID='+candidateId));
      assert(descriptor.toString().includes('PHUB_COMPONENT_ROLLOUT_KIND=API_WEB_SCHEDULE_READ'));

      const originalOp=structuredClone(op);
      const legacySet='8158ac445c9ff3e4b4bcee95bbd8e10c564b9a8d-39366813227-1';
      const legacyOp={...originalOp,expectedCurrentSecretSetReleaseId:legacySet,preexistingSidecarArchiveSha256:'f'.repeat(64)};
      validateApiWebOperation(legacyOp);
      assert.throws(()=>validateApiWebOperation({...legacyOp,preexistingSidecarArchiveSha256:undefined}),/schedule_operation/);
      assert.throws(()=>validateApiWebOperation({...originalOp,preexistingSidecarArchiveSha256:'f'.repeat(64)}),/schedule_operation/);
      const archive={schema:'PHUB_TIMEWEB_SCHEDULE_SIDECAR_ARCHIVE_V1',status:'ARCHIVED',releaseId:candidateId,previousSecretSetReleaseId:legacySet,archivePlanSha256:'1'.repeat(64),activeFiles:originalOp.candidateSecretHashes,archivedFiles:15};
      validateScheduleSidecarArchiveReceipt(archive,legacyOp,originalOp.candidateSecretHashes);
      for(const change of [v=>v.status='RESTORED',v=>v.releaseId=previousId,v=>v.previousSecretSetReleaseId=previousId,v=>v.archivedFiles=14,v=>v.activeFiles['worker.env']='b'.repeat(64)]){
        const invalid=structuredClone(archive);change(invalid);assert.throws(()=>validateScheduleSidecarArchiveReceipt(invalid,legacyOp,originalOp.candidateSecretHashes),/schedule_sidecar_archive/);
      }
      const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const receivedAt='2029-12-31T23:00:00.000Z';
      const messageSha256='cd676c7ab14c553671966ee0feede57c53c833b3075140ac1407e8adb108334e';
      op.confirmation+='_WITHOUT_PROVIDER_MONITORING';
      op.ownerProviderMonitoringWaiver={schema:'PHUB_TIMEWEB_SCHEDULE_PROVIDER_MONITORING_WAIVER_V1',authority:'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1',messageSha256,reference:'codex-user-message-sha256:'+messageSha256,receivedAt,scopeSha256:scheduleMonitoringScopeSha256(op)};
      validateApiWebOperation(op);
      for(const change of [v=>delete v.ownerProviderMonitoringWaiver,v=>v.ownerProviderMonitoringWaiver=null,v=>v.ownerProviderMonitoringWaiver.messageSha256='e'.repeat(64),v=>v.ownerProviderMonitoringWaiver.extra=true,v=>v.ownerProviderMonitoringWaiver.receivedAt=v.expiresAt,v=>v.confirmation=originalOp.confirmation,v=>v.publicationRunId='457',v=>v.candidateTree='e'.repeat(40),v=>v.backupOperationSha256='e'.repeat(64),v=>v.schema='PHUB_TIMEWEB_API_WEB_OPERATION_V1']){
        const invalid=structuredClone(op);change(invalid);assert.throws(()=>validateApiWebOperation(invalid));
      }

      const waivedPlan={...plan,operationSha256:digest(op),ownerProviderMonitoringWaiverSha256:digest(op.ownerProviderMonitoringWaiver),createdAt:'2029-12-31T23:30:00.000Z'};
      const waivedPlanBytes=Buffer.from(JSON.stringify(waivedPlan));
      const waivedPlanHash=digest(waivedPlan);
      const startedAt='2029-12-31T23:40:00.000Z';
      const completedAt='2029-12-31T23:55:00.000Z';
      const samples=()=>({privateMs:Array(61).fill(50),publicMs:Array(61).fill(100),timestamps:Array.from({length:61},(_,i)=>new Date(Date.parse(startedAt)+15000*i).toISOString()),p95PrivateMs:50,p95PublicMs:100});
      const observed={schema:'PHUB_TIMEWEB_SCHEDULE_DIRECT_OBSERVATION_V1',operationSha256:waivedPlan.operationSha256,planSha256:waivedPlanHash,candidateSha:op.candidateSha,startedAt,completedAt,elapsedSeconds:900,samples:{api:samples(),web:samples()},serverErrors:0};
      validateScheduleDirectObservation(observed,op,waivedPlan,waivedPlanHash);
      for(const change of [v=>v.elapsedSeconds=899,v=>v.serverErrors=1,v=>v.candidateSha='f'.repeat(40),v=>v.samples.web.timestamps.pop(),v=>{v.samples.web.publicMs.fill(1000);v.samples.web.p95PublicMs=1000;},v=>v.completedAt='2030-01-01T00:00:01.000Z']){
        const invalid=structuredClone(observed);change(invalid);assert.throws(()=>validateScheduleDirectObservation(invalid,op,waivedPlan,waivedPlanHash));
      }

      const waivedReceipt={...receipt,status:'SUCCESS',observedAt:completedAt,planSha256:waivedPlanHash,installedBaselineSha256:'c'.repeat(64),observationSha256:digest(observed),monitoringPolicy:'SCHEDULE_OWNER_DIRECT_API_WEB_V1',providerMonitoringStatus:'NOT_CHECKED_OWNER_SKIPPED',alertTestStatus:'NOT_REQUIRED_OWNER_WAIVED',ownerProviderMonitoringWaiverSha256:waivedPlan.ownerProviderMonitoringWaiverSha256};
      validateUpgradeReceipt(waivedReceipt,waivedPlanHash,op,waivedPlan,waivedPlanBytes);
      validateUpgradeReceipt({...waivedReceipt,status:'RECONCILED',reconciledStatus:'SUCCESS'},waivedPlanHash,op,waivedPlan,waivedPlanBytes);
      assert.throws(()=>validateUpgradeReceipt(waivedReceipt,waivedPlanHash,originalOp,waivedPlan,waivedPlanBytes));
      assert.throws(()=>validateUpgradeReceipt({...receipt,planSha256:waivedPlanHash},waivedPlanHash,op,waivedPlan,waivedPlanBytes));
      for(const change of [v=>v.providerMonitoringStatus='PASS',v=>v.ownerProviderMonitoringWaiverSha256='a'.repeat(64),v=>v.alertReadbackSha256='a'.repeat(64),v=>delete v.observationSha256]){
        const invalid=structuredClone(waivedReceipt);change(invalid);assert.throws(()=>validateUpgradeReceipt(invalid,waivedPlanHash,op,waivedPlan,waivedPlanBytes));
      }
    `);
  });
});

it('reads a reconciled JOIN installed baseline and rejects descriptor, snapshot and measured-proof drift', async () => {
  const { JOIN_OPERATION, JOIN_PLAN, JOIN_RECEIPT, joinHash, buildJoinInstalledDescriptor } =
    await import('./timeweb-join-dormant-profile.js');
  const root = '/opt/phub/timeweb-beta',
    candidateId = `${operation.candidateSha}-${operation.publicationRunId}-1`;
  const tx = `${root}/backups/${candidateId}-api-web`,
    previousPath = `${root}/releases/${operation.expectedApi.releaseId}/installed-components.env`;
  const bytes = (v: unknown) => Buffer.from(JSON.stringify(v));
  const op = {
    ...operation,
    schema: JOIN_OPERATION,
    expectedCurrentSecretSetReleaseId: operation.expectedApi.releaseId,
    candidateSecretHashes: Object.fromEntries(
      ['.release-identity.json', 'api.env', 'worker.env', 'realtime.env', 'migrator.env'].map(
        (k) => [k, '7'.repeat(64)],
      ),
    ),
    verifierPublicKeySha256: '8'.repeat(64),
    notificationBundleSha256: '9'.repeat(64),
    expectedExcludedSha256: '0'.repeat(64),
    post105BackupOperationSha256: 'a'.repeat(64),
    expiresAt: '2026-10-23T10:00:00.000Z',
    confirmation: `DEPLOY_DORMANT_JOIN_API_WEB_${operation.candidateSha.slice(0, 12).toUpperCase()}_FROM_${operation.expectedApi.releaseId.slice(0, 12).toUpperCase()}_NO_JOIN_NO_PROVIDER_WRITES`,
  };
  const previous = {
    PHUB_RELEASE_ID: operation.expectedApi.releaseId,
    API_IMAGE_DIGEST: 'sha256:' + '1'.repeat(64),
  };
  const previousBytes = Buffer.from(
    Object.entries(previous)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
  );
  const snapshot = {
    releaseId: candidateId,
    device: 1,
    inode: 10,
    files: op.candidateSecretHashes,
  };
  const plan = {
    schema: JOIN_PLAN,
    controllerSha: op.controllerSha,
    operationSha256: joinHash(bytes(op)),
    baselinePath: previousPath,
    baselineSha256: joinHash(previousBytes),
    candidateSecrets: snapshot,
    candidate: {
      api: { image: 'ghcr.io/z6v6e6r/phub-api@sha256:' + 'a'.repeat(64) },
      web: { image: 'ghcr.io/z6v6e6r/phub-web@sha256:' + 'b'.repeat(64) },
    },
    unchangedServiceImages: {
      worker: 'ghcr.io/z6v6e6r/phub-worker@sha256:' + 'c'.repeat(64),
      realtime: 'ghcr.io/z6v6e6r/phub-realtime@sha256:' + 'd'.repeat(64),
    },
    createdAt: '2026-10-23T09:00:00.000Z',
  };
  const planBytes = bytes(plan),
    descriptor = buildJoinInstalledDescriptor(
      previous,
      plan,
      candidateId,
      `${tx}/rollout-receipt.json`,
    );
  const sample = {
    privateMs: Array(61).fill(100),
    publicMs: Array(61).fill(100),
    timestamps: Array.from({ length: 61 }, (_, i) =>
      new Date(Date.parse(plan.createdAt) + i * 15000).toISOString(),
    ),
    p95PrivateMs: 100,
    p95PublicMs: 100,
  };
  const observation = bytes({
    schema: 'PHUB_TIMEWEB_JOIN_DORMANT_OBSERVATION_V1',
    operationSha256: plan.operationSha256,
    planSha256: joinHash(planBytes),
    candidateSha: op.candidateSha,
    startedAt: plan.createdAt,
    completedAt: '2026-10-23T09:15:00.000Z',
    elapsedSeconds: 900,
    samples: { api: sample, web: sample },
    serverErrors: 0,
  });
  const provider = bytes({ synthetic: 'provider' }),
    alerts = bytes({ synthetic: 'alerts' });
  const receipt = {
    schema: JOIN_RECEIPT,
    status: 'RECONCILED',
    reconciledStatus: 'SUCCESS',
    planSha256: joinHash(planBytes),
    observedAt: '2026-10-23T09:16:00.000Z',
    installedBaselineSha256: joinHash(descriptor),
    observationSha256: joinHash(observation),
    providerReadbackSha256: joinHash(provider),
    alertReadbackSha256: joinHash(alerts),
  };
  const files = new Map<string, Buffer>([
    [previousPath, previousBytes],
    [`${root}/releases/${candidateId}/installed-components.env`, descriptor],
    [`${tx}/operation.json`, bytes(op)],
    [`${tx}/plan.json`, planBytes],
    [`${tx}/rollout-receipt.json`, bytes(receipt)],
    [`${tx}/observation.json`, observation],
    [`${tx}/timeweb-monitor-readback.json`, provider],
    [`${tx}/alert-test-readback.json`, alerts],
  ]);
  const stat = (path: string) => ({
    uid: 0,
    gid: 0,
    mode: files.has(path) ? 0o600 : 0o700,
    nlink: 1,
    ino: 1,
    dev: 1,
    size: files.get(path)?.length ?? 0,
    isSymbolicLink: () => false,
    isDirectory: () => !files.has(path),
    isFile: () => files.has(path),
  });
  const describe = vi.fn(() => snapshot),
    validatePaths = vi.fn();
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof NativeFs>();
    return {
      ...actual,
      existsSync: (p: string) => files.has(p),
      lstatSync: stat,
      openSync: (p: string) => p,
      fstatSync: stat,
      readFileSync: (p: string) => {
        const v = files.get(p);
        if (!v) {
          if (typeof p === 'string' && p.startsWith(root + '/'))
            throw Error('unexpected fixture read');
          return actual.readFileSync(p);
        }
        return v;
      },
      closeSync: () => {},
    };
  });
  vi.doMock('./provision-timeweb-beta-runtime-secrets.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    describeTimewebRuntimeSecretSet: describe,
  }));
  vi.doMock('./render-timeweb-beta-release-env.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    validateTimewebRuntimeSecretPaths: validatePaths,
  }));
  try {
    vi.resetModules();
    const { readInstalledApiBaseline } = await import('./timeweb-api-web-upgrade.js');
    expect(readInstalledApiBaseline(candidateId).bytes.equals(descriptor)).toBe(true);
    expect(validatePaths).toHaveBeenCalledWith('/etc/phub/timeweb-beta', candidateId);
    describe.mockReturnValueOnce({ ...snapshot, inode: 11 });
    expect(() => readInstalledApiBaseline(candidateId)).toThrow('installed_join_lineage');
    files.set(previousPath, Buffer.from('foreign'));
    expect(() => readInstalledApiBaseline(candidateId)).toThrow('installed_join_lineage');
    files.set(previousPath, previousBytes);
    files.set(`${tx}/rollout-receipt.json`, bytes({ ...receipt, status: 'SUCCESS' }));
    expect(() => readInstalledApiBaseline(candidateId)).toThrow();
    files.set(`${tx}/rollout-receipt.json`, bytes(receipt));
    files.set(
      `${tx}/observation.json`,
      bytes({ ...JSON.parse(observation.toString()), elapsedSeconds: 899 }),
    );
    expect(() => readInstalledApiBaseline(candidateId)).toThrow('OBSERVATION');
    files.set(`${tx}/observation.json`, observation);
    files.set(`${tx}/timeweb-monitor-readback.json`, bytes({ changed: true }));
    expect(() => readInstalledApiBaseline(candidateId)).toThrow('installed_evidence_drift');
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('./provision-timeweb-beta-runtime-secrets.js');
    vi.doUnmock('./render-timeweb-beta-release-env.js');
    vi.resetModules();
  }
});
