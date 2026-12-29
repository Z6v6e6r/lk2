"""Mock regression scenarios and owned process checks; no Docker/provider/database calls."""
import base64
from contextlib import ExitStack
import copy
import importlib.util
import io
import zipfile
import re
import shutil
import json
import os
import socket
import signal
import time
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('backup',Path(__file__).with_name('control-timeweb-database-backup.py'))
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
ORIGINAL_FILE_IDENTITY=m.identity
API=copy.deepcopy(m.API_BASELINE)
PG={'id':m.PG_ID,'image':m.PG_IMAGE,'imageId':m.PG_IMAGE.split('@')[1],'releaseId':None,'revision':None,'restarts':0,'startedAt':'2026-08-28T16:49:17.916395698Z'}
LEDGER=[['0001_initial.sql','c'*64],['0002_next.sql','d'*64]]
OP={'schema':'PHUB_TIMEWEB_BACKUP_OPERATION_V1','target':m.TARGET,'toolCommit':'1'*40,'toolFileSha256':'2'*64,'releaseId':'3'*40+'-38060874880-1','controllerSha':'3'*40,'controllerTree':'4'*40,'controllerConfigSha256':'5'*64,'expectedBoundarySha256':'6'*64,'toolProofSha256':'7'*64,'toolInstallationSha256':'8'*64,'expectedApi':API,'expectedPostgres':PG,'expiresAt':'2026-10-10T16:00:00.000Z','confirmation':'BACKUP_RESTORE_'+'3'*12+'_KEEP_API_0D6078BE7A50'}
NOW=m.utc('2026-10-10T15:20:00.000Z')
# The old release's synthetic ledger must not grow when main gains a new migration.
FROZEN_API_WORKER=json.loads(Path(__file__).with_name('fixtures').joinpath('timeweb-api-worker-ledger-8158ac44.json').read_text())
assert FROZEN_API_WORKER['sourceSha']==m.API_WORKER_CANDIDATE.split('-',1)[0]
API_WORKER_LEDGER=[[row['filename'],row['checksum']] for row in FROZEN_API_WORKER['ledger']]
assert len(API_WORKER_LEDGER)==102
assert m.digest(m.encoded(API_WORKER_LEDGER))==m.API_WORKER_LEDGER_SHA256
OP_API={**OP,'schema':'PHUB_TIMEWEB_BACKUP_OPERATION_API_WORKER_V2','candidateReleaseId':m.API_WORKER_CANDIDATE,
        'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256,
        'controllerSourceCiRunId':'38170498441','migrationPlanSha256':'a'*64,'migrationSuccessSha256':'b'*64,
        'confirmation':'BACKUP_RESTORE_API_WORKER_8158AC445C9F_KEEP_API_0D6078BE7A50'}
del OP_API['releaseId']


def v2_operation(plan_sha='a'*64, success_sha='b'*64):
    return {**OP_API,'toolCommit':OP_API['controllerSha'],'migrationPlanSha256':plan_sha,'migrationSuccessSha256':success_sha}


def location_photo_operation():
    revision='b6bd6b38c54381e7eb1a0fd62d885b3f475b9f48'
    api_digest='a'*64
    return {**copy.deepcopy(OP),'schema':m.LOCATION_PHOTO_PRE0102_SCHEMA,'profile':'beta',
            'toolCommit':OP['controllerSha'],'releaseId':OP['controllerSha']+'-40400000000-1',
            'controllerSourceCiRunId':'40400000000','expectedLedgerSha256':m.LOCATION_PHOTO_PRE0102_LEDGER,
            'expectedDatabaseTarget':copy.deepcopy(m.LOCATION_PHOTO_DATABASE_TARGET),
            'packageDescriptorSha256':'9'*64,
            'migratorPrefetch':{'requestSha256':'1'*64,'receiptSha256':'2'*64,
                                'migratorImage':'ghcr.io/z6v6e6r/phub-migrator@sha256:'+'3'*64,
                                'imageId':'sha256:'+'4'*64},
            'expectedApi':{'id':'b'*64,'image':'ghcr.io/z6v6e6r/phub-api@sha256:'+api_digest,
                           'imageId':'sha256:'+api_digest,'releaseId':revision+'-40270245314-1',
                           'revision':revision,'restarts':0,'startedAt':'2026-10-26T07:15:00.000Z'},
            'confirmation':'BACKUP_RESTORE_LOCATION_PHOTO_PRE0102_PRIVATE_NAMESPACE_KEEP_RUNTIME'}


def closed_application_operation(kind):
    definition=next(value for value in m.CLOSED_APPLICATION_BACKUPS.values() if value['kind']==kind)
    op=location_photo_operation()
    op.update(schema=next(key for key,value in m.CLOSED_APPLICATION_BACKUPS.items() if value['kind']==kind),
              expectedLedgerSha256=definition['ledger'],catalogBuilderSha256='a'*64,catalogVariant='SCENARIO_EDITOR_V1',
              confirmation='BACKUP_RESTORE_'+kind.upper()+'_PRIVATE_NAMESPACE_KEEP_RUNTIME')
    # Routing-tier structural sample. Deep intent/ACL validation is the Node bridge's contract.
    op['migrationIntent']={key:copy.deepcopy(op[key]) for key in ('profile','target','expectedDatabaseTarget','controllerSha','controllerTree',
        'controllerSourceCiRunId','expectedApi','expectedPostgres','packageDescriptorSha256','catalogBuilderSha256','catalogVariant')}
    op['migrationIntent'].update(schema=definition['migrationSchema'],migrationProfile=kind,
        publishedMigrator={'image':op['migratorPrefetch']['migratorImage'],'imageId':op['migratorPrefetch']['imageId']},
        expiresAt=op['expiresAt'],confirmation='SYNTHETIC_MIGRATION_INTENT')
    return op


def r1_closed_application_operation(kind,generation=None):
    op=closed_application_operation(kind)
    op['schema']=op['schema'].replace('PHUB_TIMEWEB_','PHUB_TIMEWEB_R1_',1)
    op['migrationIntent']['schema']=op['migrationIntent']['schema'].replace('PHUB_TIMEWEB_','PHUB_TIMEWEB_R1_',1)
    if generation is not None:op['migrationIntent']['backupGeneration']=generation
    return op


class ClosedApplicationBackupProfileTests(unittest.TestCase):
    def test_each_profile_has_a_distinct_preledger_canonical_namespace_and_schema_family(self):
        plans=[]
        for kind in ('game_start_0103','subject_link_0104'):
            op=closed_application_operation(kind);definition=m.CLOSED_APPLICATION_BACKUPS[op['schema']]
            self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
            self.assertTrue(m.is_owner_acl_backup(op));self.assertFalse(m.is_notification_backup(op))
            self.assertTrue(m.is_namespace_operation(op));self.assertTrue(m.is_disk_operation(op))
            self.assertEqual(m.operation_mode(op),(definition['mode'],op['releaseId']))
            self.assertEqual(m.disk_ledger_sha(op),definition['ledger'])
            self.assertEqual(m.owner_acl_receipt_schema(op),definition['receiptSchema'])
            self.assertEqual(m.owner_acl_terminal_schema(op),definition['terminalSchema'])
            self.assertEqual(m.owner_acl_supervisor_schema(op),definition['supervisorSchema'])
            plan=m.disk_plan(op,m.encoded(op),m.disk_sizing(4096,8*1024**3,64*1024**3))
            self.assertTrue(plan['canonical'].endswith('-'+definition['mode']));plans.append(plan)
        for key in ('canonical','work','pendingLock','mapperName','luksUuid','filesystemUuid'):
            self.assertNotEqual(plans[0][key],plans[1][key])
        self.assertNotEqual(plans[0]['expectedLedgerSha256'],plans[1]['expectedLedgerSha256'])

    def test_wrong_stage_source_scope_runtime_and_preledger_are_rejected(self):
        for kind in ('game_start_0103','subject_link_0104'):
            op=closed_application_operation(kind)
            for change in [
                {'expectedLedgerSha256':'0'*64},{'profile':'production'},
                {'expectedDatabaseTarget':{'databaseName':'other','systemIdentifier':'1'}},
                {'catalogVariant':'AUTO'},{'catalogBuilderSha256':'missing'},
                {'controllerSha':'a'*40},{'controllerSourceCiRunId':'1'},
                {'expectedApi':{**op['expectedApi'],'id':'e'*64}},
                {'expectedPostgres':{**op['expectedPostgres'],'id':'e'*64}},
                {'migratorPrefetch':{**op['migratorPrefetch'],'migratorImage':'ghcr.io/z6v6e6r/phub-migrator@sha256:'+'e'*64}},
                {'migrationIntent':{**op['migrationIntent'],'migrationProfile':'subject_link_0104' if kind=='game_start_0103' else 'game_start_0103'}},
                {'confirmation':'BACKUP_RESTORE_OTHER'},
            ]:
                with self.subTest(kind=kind,change=change),self.assertRaises(m.Stop):m.validate_operation({**op,**change},NOW,'2'*64)

    def test_migration_expiry_renewal_preserves_backup_binding_but_not_source_drift(self):
        op=closed_application_operation('subject_link_0104');initial=m.closed_application_binding_sha(op)
        updated=copy.deepcopy(op);updated['migrationIntent']['expiresAt']='2026-10-10T17:00:00.000Z';updated['migrationIntent']['confirmation']='SYNTHETIC_RENEWED'
        self.assertEqual(m.closed_application_binding_sha(updated),initial)
        updated['migrationIntent']['catalogVariant']='DORMANT'
        self.assertNotEqual(m.closed_application_binding_sha(updated),initial)


class LocationPhotoBackupProfileTests(unittest.TestCase):
    def test_closed_profile_routes_to_owner_acl_namespace_without_widening_notification(self):
        op=location_photo_operation()
        self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
        self.assertTrue(m.is_owner_acl_backup(op));self.assertFalse(m.is_notification_backup(op))
        self.assertTrue(m.is_namespace_operation(op));self.assertTrue(m.is_disk_operation(op))
        self.assertEqual(m.operation_mode(op),('location-photo-pre0102',op['releaseId']))
        self.assertEqual(m.disk_ledger_sha(op),m.LOCATION_PHOTO_PRE0102_LEDGER)
        self.assertEqual(m.backup_baseline(op),op['expectedApi']['releaseId'])

    def test_closed_profile_rejects_target_ledger_package_runtime_and_confirmation_drift(self):
        op=location_photo_operation()
        for bad in [
            {'target':{**m.TARGET,'serverId':1}},
            {'expectedLedgerSha256':'0'*64},
            {'expectedDatabaseTarget':{'databaseName':'other','systemIdentifier':'7679125609183186977'}},
            {'expectedDatabaseTarget':{'databaseName':'phub_beta','systemIdentifier':'1'}},
            {'packageDescriptorSha256':'missing'},
            {'migratorPrefetch':{**op['migratorPrefetch'],'receiptSha256':'missing'}},
            {'profile':'production'},
            {'toolCommit':'0'*40},
            {'expectedApi':{**op['expectedApi'],'revision':'0'*40}},
            {'expectedPostgres':{**op['expectedPostgres'],'image':'postgres:latest'}},
            {'confirmation':'BACKUP_RESTORE_NOTIFICATION_PRE102_PRIVATE_NAMESPACE_KEEP_API_8158AC445C9F'},
        ]:
            with self.subTest(bad=bad),self.assertRaises(m.Stop):
                m.validate_operation({**op,**bad},NOW,'2'*64)


class LocationPhotoSourcePrelaunchTests(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory(prefix='phub-location-photo-source-')
        self.addCleanup(temporary.cleanup)
        self.root=Path(temporary.name)
        self.source=self.root/'standard/source'
        (self.source/'.git').mkdir(parents=True)
        (self.source/'.git/config').write_bytes(b'[core]\n\trepositoryformatversion = 0\n')
        self.tracked=self.source/'scripts/helper.js'
        for path in [self.tracked,self.source/'node_modules/typescript/lib/typescript.js',self.source/'node_modules/postcss/lib/postcss.js']:
            path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'synthetic fixture')
        self.op=location_photo_operation();self.files=b'scripts/helper.js\0';self.config=b'core.repositoryformatversion\n0\0'
        self.calls=[]
        for item in [patch.object(m,'ROOT',self.root),patch.object(m,'secure',side_effect=lambda path,*a,**k:Path(path).lstat()),
                     patch.object(m,'command',side_effect=self.command)]:
            item.start();self.addCleanup(item.stop)

    def command(self,args,code,**kwargs):
        self.calls.append(args)
        if 'config' in args:
            self.assertIn('--no-includes',args);return self.config
        if args[-2:]==['rev-parse','HEAD']:return self.op['controllerSha'].encode()
        if args[-2:]==['rev-parse','HEAD^{tree}']:return self.op['controllerTree'].encode()
        if args[-3:]==['status','--porcelain','--untracked-files=all']:return b''
        if args[-2:]==['ls-files','-z']:return self.files
        raise AssertionError(args)

    def test_config_and_regular_dependency_custody_precede_node_import(self):
        program,environment=m._owner_acl_source_program(self.op)
        self.assertIn('attestLocationPhotoBackupSource',program)
        self.assertNotIn('NODE_OPTIONS',environment)
        self.assertIn('config',self.calls[0]);self.assertFalse(any('-C' in call for call in self.calls[:1]))

    def test_include_path_symlink_and_dependency_drift_fail_closed(self):
        self.config=b'include.path\n/tmp/foreign\0'
        with self.assertRaisesRegex(m.Stop,'LOCATION_PHOTO_SOURCE'):m._owner_acl_source_program(self.op)
        self.assertEqual(len(self.calls),1)
        self.config=b'core.repositoryformatversion\n0\0'
        for files in [b'../outside\0',b'/absolute\0']:
            self.files=files
            with self.subTest(files=files),self.assertRaisesRegex(m.Stop,'LOCATION_PHOTO_SOURCE'):
                m._owner_acl_source_program(self.op)
        self.files=b'scripts/helper.js\0';self.tracked.unlink();self.tracked.symlink_to('/tmp')
        with self.assertRaisesRegex(m.Stop,'LOCATION_PHOTO_SOURCE'):m._owner_acl_source_program(self.op)
        self.tracked.unlink();self.tracked.write_bytes(b'synthetic fixture')
        dependency=self.source/'node_modules/typescript/lib/typescript.js'
        dependency.unlink();dependency.symlink_to('/tmp')
        with self.assertRaisesRegex(m.Stop,'LOCATION_PHOTO_SOURCE'):m._owner_acl_source_program(self.op)


def restore_row(container, operation_sha, tmpfs_bytes, state):
    return {'Id':container,'Config':{'Image':m.PG_IMAGE,'User':'postgres','Volumes':{'/var/lib/postgresql/data':{}},'Labels':{'phub.backup-operation':operation_sha}},
            'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Binds':None,'PortBindings':{},'Tmpfs':m.restore_tmpfs(tmpfs_bytes),
                          'Privileged':False,'AutoRemove':False,'RestartPolicy':{'Name':'no','MaximumRetryCount':0},'CapAdd':None,'CapDrop':['ALL'],
                          'SecurityOpt':['no-new-privileges'],'PidsLimit':128,'Memory':tmpfs_bytes+512*1024**2,'MemorySwap':tmpfs_bytes+512*1024**2,
                          'NanoCpus':1000000000,'PublishAllPorts':False,'Links':None,'Devices':[],'DeviceRequests':None,'VolumesFrom':None,'PidMode':'','IpcMode':'private'},
            'Mounts':[{'Type':'tmpfs','Destination':key,'RW':True}for key in m.restore_tmpfs(tmpfs_bytes)],'State':{'Status':state}}


def source_proof(script=b'synthetic reviewed helper'):
    import base64
    blob=m.git_oid('blob',script)
    scripts=b'100644 control-timeweb-database-backup.py\0'+bytes.fromhex(blob)
    root=b'40000 scripts\0'+bytes.fromhex(m.git_oid('tree',scripts))
    commit=b'tree '+m.git_oid('tree',root).encode()+b'\nauthor Test <synthetic@example.invalid> 1 +0000\ncommitter Test <synthetic@example.invalid> 1 +0000\n\nfixture\n'
    def obj(kind,raw):return {'oid':m.git_oid(kind,raw),'sha256':m.digest(raw),'base64':base64.b64encode(raw).decode()}
    return {'schema':'PHUB_TIMEWEB_BACKUP_SOURCE_PROOF_V1','repository':{'name':'Z6v6e6r/lk2','id':1297548073},'path':'scripts/control-timeweb-database-backup.py',
            'commit':obj('commit',commit),'rootTree':obj('tree',root),'scriptsTree':obj('tree',scripts),'blob':{'oid':blob,'sha256':m.digest(script)}}


class ClosedApplicationSourcePrelaunchTests(unittest.TestCase):
    command=LocationPhotoSourcePrelaunchTests.command
    def setUp(self):
        LocationPhotoSourcePrelaunchTests.setUp(self)
        self.op=closed_application_operation('game_start_0103')
    def test_new_profiles_use_only_pure_source_bridge_before_supervisor_host_admission(self):
        for kind in ('game_start_0103','subject_link_0104'):
            self.op=closed_application_operation(kind)
            program,environment=m._owner_acl_source_program(self.op)
            self.assertIn('attestClosedApplicationBackupSource',program)
            self.assertNotIn('attestLocationPhotoBackupSource',program)
            self.assertNotIn('attestClosedApplicationHostRuntime',program)
            self.assertNotIn('githubPublic',program)
            self.assertNotIn('NODE_OPTIONS',environment)
            self.assertNotIn('DOCKER_HOST',environment)

class ClosedR1Package119BackupTests(unittest.TestCase):
    def test_optional_generation_paths_bind_before_hashes_and_absence_preserves_exact_old_bytes(self):
        for kind in ('game_start_0103','subject_link_0104'):
            old=r1_closed_application_operation(kind);raw=m.encoded(old);mode=m.closed_application_backup_mode(old)
            self.assertEqual(m.validate_operation(old,NOW,'2'*64),old);self.assertEqual(m.encoded(old),raw)
            self.assertEqual(mode,m.CLOSED_APPLICATION_BACKUPS[old['schema']]['mode'])
            paths=[];bindings=[]
            for generation in ('0'*32,'a'*32):
                op=r1_closed_application_operation(kind,generation)
                self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
                self.assertEqual(m.closed_application_backup_mode(op),mode+'-generation-'+generation)
                plan=m.disk_plan(op,m.encoded(op),m.disk_sizing(4096,8*1024**3,64*1024**3))
                self.assertTrue(plan['canonical'].endswith(mode+'-generation-'+generation));paths.append(plan['canonical'])
                bindings.append(m.closed_application_binding_sha(op))
                renewed=copy.deepcopy(op);renewed['migrationIntent']['expiresAt']='2026-10-10T17:00:00.000Z'
                self.assertEqual(m.closed_application_binding_sha(renewed),bindings[-1])
            self.assertNotEqual(paths[0],paths[1]);self.assertNotEqual(bindings[0],bindings[1])

    def test_generation_rejects_malformed_legacy_outer_and_tail_inputs(self):
        for kind in ('game_start_0103','subject_link_0104'):
            for generation in (None,False,1,'','A'*32,'a'*31,'a'*33,'a'*32+'\n','../'+'a'*29):
                op=r1_closed_application_operation(kind);op['migrationIntent']['backupGeneration']=generation
                with self.subTest(kind=kind,generation=generation),self.assertRaisesRegex(m.Stop,'BACKUP_GENERATION'):
                    m.validate_operation(op,NOW,'2'*64)
            legacy=closed_application_operation(kind);legacy['migrationIntent']['backupGeneration']='a'*32
            with self.assertRaisesRegex(m.Stop,'BACKUP_GENERATION'):m.validate_operation(legacy,NOW,'2'*64)
            outer=r1_closed_application_operation(kind);outer['backupGeneration']='a'*32
            with self.assertRaises(m.Stop):m.validate_operation(outer,NOW,'2'*64)
        tail=R1TailBackupPrefixTests().operation();tail['migrationIntent']['backupGeneration']='a'*32
        with self.assertRaisesRegex(m.Stop,'BACKUP_GENERATION'):m.closed_application_backup_mode(tail)

    def test_distinct_generation_directories_preserve_old_evidence_and_same_generation_refuses_replay(self):
        with tempfile.TemporaryDirectory(prefix='phub-generation-custody-') as directory:
            root=Path(directory);(root/'backups').mkdir();(root/'standard').mkdir()
            old=r1_closed_application_operation('game_start_0103')
            canonical=root/'backups'/(old['releaseId']+'-'+m.closed_application_backup_mode(old));canonical.mkdir()
            evidence=canonical/'database-backup-receipt.json';evidence.write_bytes(b'IMMUTABLE VERIFIED SYNTHETIC BACKUP')
            before=(evidence.read_bytes(),evidence.stat().st_mtime_ns,evidence.stat().st_ino)
            with patch.object(m,'ROOT',root),patch.object(m,'LOCK',root/'standard/active'),patch.object(m,'disk_prerequisites'):
                for generation in ('a'*32,'b'*32):
                    op=r1_closed_application_operation('game_start_0103',generation)
                    target=root/'backups'/(op['releaseId']+'-'+m.closed_application_backup_mode(op))
                    self.assertFalse(target.exists())
                    # Stop before any source/host IO. The real canonical no-replay gate
                    # must admit a new path and reject its existing next invocation.
                    with patch.object(m,'secure',side_effect=m.Stop('AFTER_NAMESPACE_ADMISSION')):
                        with self.assertRaisesRegex(m.Stop,'AFTER_NAMESPACE_ADMISSION'):
                            m.namespace_initialize(op,m.encoded(op),'2'*64)
                    target.mkdir();(target/'synthetic-receipt').write_bytes(generation.encode())
                    with patch.object(m,'secure') as secure:
                        with self.assertRaisesRegex(m.Stop,'EXISTING_STATE'):
                            m.namespace_initialize(op,m.encoded(op),'2'*64)
                        secure.assert_not_called()
                    self.assertEqual((evidence.read_bytes(),evidence.stat().st_mtime_ns,evidence.stat().st_ino),before)
    def test_explicit119_schemas_preserve106_107_ledgers_and_refuse_mixed_families(self):
        for kind in ('game_start_0103','subject_link_0104'):
            old=closed_application_operation(kind);op=copy.deepcopy(old)
            op['schema']=old['schema'].replace('PHUB_TIMEWEB_','PHUB_TIMEWEB_R1_',1)
            op['migrationIntent']['schema']=old['migrationIntent']['schema'].replace('PHUB_TIMEWEB_','PHUB_TIMEWEB_R1_',1)
            definition=m.CLOSED_APPLICATION_BACKUPS[op['schema']]
            self.assertEqual(definition['family'],'R1_PACKAGE119')
            self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
            self.assertEqual(m.disk_ledger_sha(op),old['expectedLedgerSha256'])
            self.assertEqual(m.owner_acl_receipt_schema(op),definition['receiptSchema'])
            self.assertEqual(m.operation_mode(op),m.operation_mode(old))
            for bad in ({**op,'schema':old['schema']},{**old,'schema':op['schema']},
                        {**op,'migrationIntent':{**op['migrationIntent'],'controllerSha':'f'*40}},
                        {**op,'expectedLedgerSha256':'f'*64}):
                with self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)


class R1TailBackupPrefixTests(unittest.TestCase):
    def operation(self,count=108):
        op=closed_application_operation('subject_link_0104')
        op['schema']=f'PHUB_TIMEWEB_R1_TAIL_PRE{count}_BACKUP_NAMESPACE_V1'
        op['expectedLedgerSha256']=m.R1_TAIL_PREFIX_LEDGERS[count]
        op['confirmation']='BACKUP_RESTORE_R1_TAIL108_119_PRIVATE_NAMESPACE_KEEP_RUNTIME'
        intent=op['migrationIntent'];intent['schema']='PHUB_R1_TAIL108_119_OPERATION_V1'
        intent['migrationProfile']='r1_tail108_119';intent['fromCount']=count
        intent['attemptId']='00000000-0000-4000-8000-000000000001'
        intent['backup']={'pending':'synthetic binding is filled after the dump'}
        return op
    def test_exact_prefixes_keep_attempt_scoped_backup_and_no_foreign_ledger(self):
        for count in range(108,119):
            op=self.operation(count)
            self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
            self.assertEqual(m.operation_mode(op)[0],f'r1-tail-pre{count}-00000000-0000-4000-8000-000000000001')
            for bad in ({**op,'expectedLedgerSha256':'f'*64},
                        {**op,'migrationIntent':{**op['migrationIntent'],'fromCount':count+1}},
                        {**op,'migrationIntent':{**op['migrationIntent'],'attemptId':'../../foreign'}}):
                with self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)
    def test_binding_excludes_only_deferred_backup_and_renewable_authority(self):
        op=self.operation();first=m.closed_application_binding_sha(op)
        for key,value in [('backup',{'pending':'another exact sealed receipt'}),('expiresAt','2099-01-01T00:00:00.000Z'),('confirmation','renewed')]:
            changed=copy.deepcopy(op);changed['migrationIntent'][key]=value
            self.assertEqual(m.closed_application_binding_sha(changed),first)
        changed=copy.deepcopy(op);changed['migrationIntent']['attemptId']='00000000-0000-4000-8000-000000000002'
        self.assertNotEqual(m.closed_application_binding_sha(changed),first)


class ClosedApplicationRetainedEntryTests(unittest.TestCase):
    def test_generated_first_stage_retained_entry_binds_exact_generation_and_never_reads_shared_request(self):
        op=r1_closed_application_operation('game_start_0103','a'*32);raw=m.encoded(op)
        path=m.ROOT/'backups'/(op['releaseId']+'-'+m.closed_application_backup_mode(op))/'backup-operation.json'
        tool=m.ROOT/('operator/tools/'+op['toolCommit']+'/control-timeweb-database-backup.py');reads=[]
        def read(target,mode=0o600):
            reads.append(target);self.assertIn(target,(path,tool));return b'synthetic tool' if target==tool else raw
        with patch.object(sys,'argv',['controller','--attest-closed-retained',str(path)]),patch.object(m.os,'getuid',return_value=0),\
             patch.object(m,'__file__',str(tool)),patch.object(m,'read_secure',side_effect=read),\
             patch.object(m,'validate_operation',return_value=op),\
             patch.object(m.os,'uname',return_value=SimpleNamespace(nodename='msk-1-vm-z8ks',machine='x86_64')),\
             patch.object(m,'command',return_value=b'100.77.212.57 103.88.243.171'),\
             patch.object(m,'notification_backup_reference',return_value={'status':'READ_ONLY_TERMINAL'}) as verifier,\
             patch('sys.stdout',new_callable=io.StringIO):
            m.main();verifier.assert_called_once_with(op,raw,m.digest(b'synthetic tool'))
        self.assertNotIn(m.REQUEST,reads)
        wrong=path.parent.parent/(op['releaseId']+'-game-start-pre0103-generation-'+'b'*32)/'backup-operation.json'
        with patch.object(sys,'argv',['controller','--attest-closed-retained',str(wrong)]),patch.object(m.os,'getuid',return_value=0),\
             patch.object(m,'__file__',str(tool)),patch.object(m,'read_secure',side_effect=lambda p,*a:b'synthetic tool' if p==tool else raw),\
             patch.object(m,'validate_operation',return_value=op):
            with self.assertRaisesRegex(m.Stop,'CLOSED_RETAINED_BINDING'):m.main()

    def test_tail_predecessor_retained_reader_accepts_generated0103_and0104_but_rejects_generation_mismatch(self):
        for kind in ('game_start_0103','subject_link_0104'):
            op=r1_closed_application_operation(kind,'a'*32);raw=m.encoded(op)
            path=m.ROOT/'backups'/(op['releaseId']+'-'+m.closed_application_backup_mode(op))/'backup-operation.json'
            tail={'synthetic':'R1_TAIL_REQUEST'};tail_path=m.ROOT/'operator/r1-tail108-119-migration.json'
            tool=m.ROOT/('operator/tools/'+op['toolCommit']+'/control-timeweb-database-backup.py')
            def read(target,mode=0o600):
                self.assertIn(target,(path,tool,tail_path))
                return m.encoded(tail) if target==tail_path else b'synthetic tool' if target==tool else raw
            with patch.object(sys,'argv',['controller','--attest-r1-predecessor-backup',str(tail_path),str(path)]),\
                 patch.object(m,'read_secure',side_effect=read),patch.object(m,'validate_operation',return_value=op),\
                 patch.object(m.os,'uname',return_value=SimpleNamespace(nodename='msk-1-vm-z8ks',machine='x86_64')),\
                 patch.object(m,'command',return_value=b'100.77.212.57 103.88.243.171'),\
                 patch.object(m,'notification_backup_reference',return_value={'status':'READ_ONLY_TERMINAL'}) as verifier,\
                 patch('sys.stdout',new_callable=io.StringIO):
                m.r1_tail_retained_backup_main();verifier.assert_called_once_with(op,raw,m.digest(b'synthetic tool'),completed_by=tail)
            wrong=path.parent.parent/(op['releaseId']+'-'+m.CLOSED_APPLICATION_BACKUPS[op['schema']]['mode']+'-generation-'+'b'*32)/'backup-operation.json'
            with patch.object(sys,'argv',['controller','--attest-r1-predecessor-backup',str(tail_path),str(wrong)]),\
                 patch.object(m,'read_secure',side_effect=lambda p,*a:m.encoded(tail) if p==tail_path else b'synthetic tool' if p==tool else raw),\
                 patch.object(m,'validate_operation',return_value=op):
                with self.assertRaisesRegex(m.Stop,'R1_TAIL_BACKUP_BINDING'):m.r1_tail_retained_backup_main()
    def test_retained_entry_reads_only_canonical_first_stage_and_terminal_verifier(self):
        op=closed_application_operation('game_start_0103');raw=m.encoded(op)
        path=m.ROOT/'backups'/(op['releaseId']+'-game-start-pre0103')/'backup-operation.json'
        tool=m.ROOT/('operator/tools/'+op['toolCommit']+'/control-timeweb-database-backup.py')
        reads=[]
        def read(target,mode=0o600):
            reads.append(target)
            self.assertIn(target,(path,tool))
            return b'synthetic tool' if target==tool else raw
        with patch.object(sys,'argv',['controller','--attest-closed-retained',str(path)]), \
             patch.object(m.os,'getuid',return_value=0), \
             patch.object(m,'__file__',str(tool)),patch.object(m,'read_secure',side_effect=read), \
             patch.object(m,'validate_operation',return_value=op), \
             patch.object(m.os,'uname',return_value=SimpleNamespace(nodename='msk-1-vm-z8ks',machine='x86_64')), \
             patch.object(m,'command',return_value=b'100.77.212.57 103.88.243.171'), \
             patch.object(m,'notification_backup_reference',return_value={'status':'READ_ONLY_TERMINAL'}) as verifier, \
             patch('sys.stdout',new_callable=io.StringIO) as stdout:
            m.main()
            self.assertEqual(json.loads(stdout.getvalue()),{'status':'READ_ONLY_TERMINAL'})
            verifier.assert_called_once_with(op,raw,m.digest(b'synthetic tool'))
        self.assertNotIn(m.REQUEST,reads)
    def test_retained_entry_rejects_arbitrary_second_stage_and_traversal_paths_before_read(self):
        for path in ('/tmp/arbitrary.json',str(m.REQUEST),
                     str(m.ROOT/'backups'/('a'*40+'-123-1-subject-link-pre0104')/'backup-operation.json'),
                     str(m.ROOT/'backups'/('a'*40+'-123-1-game-start-pre0103')/'..'/'backup-operation.json')):
            with patch.object(sys,'argv',['controller','--attest-closed-retained',path]), \
                 patch.object(m.os,'getuid',return_value=0),patch.object(m,'read_secure') as reader:
                with self.assertRaisesRegex(m.Stop,'CLOSED_RETAINED_PATH'):m.main()
                reader.assert_not_called()


class NotificationTerminalCustodyTests(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory(prefix='phub-notification-terminal-')
        self.addCleanup(temporary.cleanup)
        self.root=Path(temporary.name)
        for name in ['operator','backups']:(self.root/name).mkdir()
        self.source=self.root/'standard/source'
        (self.source/'.git').mkdir(parents=True)
        self.tracked=self.source/'scripts/helper.js'
        for path in [self.tracked,self.source/'node_modules/typescript/lib/typescript.js',self.source/'node_modules/postcss/lib/postcss.js']:
            path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'synthetic fixture')
        self.op={**OP,'schema':m.NOTIFICATION_PRE105_SCHEMA,'controllerSourceCiRunId':'100'}
        self.head=self.op['controllerSha'];self.tree=self.op['controllerTree'];self.status=b''
        self.files=b'scripts/helper.js\0';self.programs=[];self.node_failure=None
        for item in [patch.object(m,'ROOT',self.root),patch.object(m,'secure',side_effect=lambda path,*a,**k:Path(path).lstat()),
                     patch.object(m,'command',side_effect=self.command),patch.object(m,'_NOTIFICATION_SOURCE_CI',set())]:
            item.start();self.addCleanup(item.stop)

    def command(self,args,code,**kwargs):
        if args[0]=='/usr/bin/node':
            self.programs.append(args[-1])
            self.assertEqual(json.loads(kwargs['input_data']),self.op)
            self.assertNotIn('NODE_OPTIONS',kwargs['environment'])
            if self.node_failure:raise m.Stop(self.node_failure)
            return b'NOTIFICATION_SOURCE_VERIFIED'
        if args[-2:]==['rev-parse','HEAD']:return self.head.encode()
        if args[-2:]==['rev-parse','HEAD^{tree}']:return self.tree.encode()
        if args[-3:]==['status','--porcelain','--untracked-files=all']:return self.status
        if args[-2:]==['ls-files','-z']:return self.files
        raise AssertionError(args)

    def test_terminal_is_offline_and_never_populates_forward_authority_cache(self):
        for _ in range(2):m.notification_terminal_source(self.op)
        self.assertEqual(m._NOTIFICATION_SOURCE_CI,set())
        for program in self.programs:
            self.assertIn('attestNotificationSource(op,{git,read,secure,present})',program)
            self.assertNotIn('githubPublic',program);self.assertNotIn('readControllerSourceAuthority',program)
        m.notification_source(self.op)
        self.assertIn('await readControllerSourceAuthority(op,git,githubPublic)',self.programs[-1])
        self.assertEqual(len(m._NOTIFICATION_SOURCE_CI),1)
        m.notification_source(self.op)
        self.assertNotIn('await readControllerSourceAuthority',self.programs[-1])
        self.status=b' M scripts/helper.js'
        with self.assertRaisesRegex(m.Stop,'NOTIFICATION_SOURCE'):m.notification_source(self.op)

    def test_terminal_rejects_git_path_and_local_attestation_drift(self):
        for field,value in [('head','f'*40),('tree','f'*40),('status',b'?? unexpected'),('files',b'../outside\0')]:
            original=getattr(self,field);setattr(self,field,value)
            with self.subTest(field=field),self.assertRaisesRegex(m.Stop,'NOTIFICATION_SOURCE'):
                m.notification_terminal_source(self.op)
            setattr(self,field,original)
        self.tracked.unlink();self.tracked.mkdir()
        with self.assertRaisesRegex(m.Stop,'NOTIFICATION_SOURCE'):m.notification_terminal_source(self.op)
        self.tracked.rmdir();self.tracked.write_bytes(b'synthetic fixture')
        # Enrollment/config, catalog, descriptor and import custody are checked by this local JS attestation.
        for code in ['SOURCE_CONFIG','SOURCE_PACKAGE_DESCRIPTOR','SOURCE_GOLDEN','SOURCE_TRACKED_MODE']:
            self.node_failure=code
            with self.subTest(code=code),self.assertRaisesRegex(m.Stop,code):m.notification_terminal_source(self.op)
        self.assertEqual(m._NOTIFICATION_SOURCE_CI,set())

    def test_failed_remote_authority_never_caches_and_execute_stops_before_first_write(self):
        self.node_failure='CONTROLLER_SOURCE_CI'
        with self.assertRaisesRegex(m.Stop,'CONTROLLER_SOURCE_CI'):m.notification_source(self.op)
        self.assertEqual(m._NOTIFICATION_SOURCE_CI,set())
        with patch.object(m,'disk_prerequisites'),patch.object(m.os.path,'lexists',return_value=False),\
             patch.object(m,'_tool_custody_local',return_value=b'installation'),\
             patch.object(m.Path,'mkdir') as mkdir,patch.object(m,'atomic_exclusive') as write:
            with self.assertRaisesRegex(m.Stop,'CONTROLLER_SOURCE_CI'):
                m.disk_initialize(self.op,m.encoded(self.op),'a'*64)
            mkdir.assert_not_called();write.assert_not_called()
        self.assertIn('await readControllerSourceAuthority',self.programs[-1])

    def test_only_notification_terminal_reference_uses_offline_custody(self):
        with patch.object(m,'notification_terminal_tool_custody',side_effect=m.Stop('TERMINAL_CUSTODY')) as terminal,\
             patch.object(m,'tool_custody') as forward:
            with self.assertRaisesRegex(m.Stop,'TERMINAL_CUSTODY'):
                m.notification_backup_reference(self.op,m.encoded(self.op),'a'*64)
            terminal.assert_called_once_with(self.op);forward.assert_not_called()
        with patch.object(m,'_tool_custody_local',return_value=b'installation') as local,\
             patch.object(m,'notification_terminal_source') as source:
            self.assertEqual(m.notification_terminal_tool_custody(self.op),b'installation')
            local.assert_called_once_with(self.op);source.assert_called_once_with(self.op)
            for schema in [OP['schema'],m.NS_WEB8158_SCHEMA,m.NS_POST_SCHEMA]:
                with self.assertRaisesRegex(m.Stop,'NOTIFICATION_BACKUP_PROFILE'):
                    m.notification_terminal_tool_custody({**self.op,'schema':schema})


class PureTests(unittest.TestCase):
    def test_ledger_query_survives_real_shell_quoting(self):
        with tempfile.TemporaryDirectory(prefix='phub-ledger-shell-') as directory:
            psql=Path(directory)/'psql'
            psql.write_text('#!/bin/sh\nprintf \'%s\\n\' "$@"\n')
            psql.chmod(0o700)
            result=subprocess.run(['/bin/sh','-eu','-c',m.SOURCE_LEDGER],
                                  env={'PATH':directory,'POSTGRES_USER':'synthetic_role','POSTGRES_DB':'synthetic_db'},
                                  capture_output=True,text=True,timeout=5)
            self.assertEqual(result.returncode,0,result.stderr)
            arguments=result.stdout.splitlines()
            self.assertIn('--username=synthetic_role',arguments)
            self.assertIn('--dbname=synthetic_db',arguments)
            self.assertIn('--command='+m.LEDGER_SQL,arguments)
            self.assertIn("'[]'::json",arguments[-1])

    def test_command_real_node_stdin_uses_clean_environment(self):
        env={key:m.ENV[key] for key in ['PATH','HOME','LANG','LC_ALL','GIT_CONFIG_NOSYSTEM','GIT_CONFIG_GLOBAL','GIT_OPTIONAL_LOCKS','GIT_NO_REPLACE_OBJECTS','GIT_NO_LAZY_FETCH','GIT_NO_PROMISOR_FETCH','GIT_ALTERNATE_OBJECT_DIRECTORIES']}
        program="import fs from 'node:fs';process.stdout.write(JSON.stringify({stdin:fs.readFileSync(0,'utf8'),docker:process.env.DOCKER_HOST??null,compose:process.env.COMPOSE_FILE??null,node:process.env.NODE_OPTIONS??null}));"
        node=shutil.which('node')
        self.assertIsNotNone(node)
        result=json.loads(m.command([node,'--input-type=module','-e',program],'NODE_TEST',input_data=b'fixture',environment=env))
        self.assertEqual(result,{'stdin':'fixture','docker':None,'compose':None,'node':None})

    def test_v2_controller_allowlist_matches_the_js_contract_exactly(self):
        contract=Path(__file__).with_name('timeweb-api-worker-contract.js').read_text()
        section=contract.split('export const API_WORKER_MIGRATION_CONTROLLER_FILES = new Set([',1)[1].split(']);',1)[0]
        self.assertEqual(set(re.findall(r"'([^']+)'",section)),m.API_WORKER_MIGRATION_CONTROLLER_FILES)

    def test_restore_image_accepts_only_frozen_official_digest_aliases(self):
        canonical = {'Os': 'linux', 'Architecture': 'amd64', 'RepoDigests': [m.PG_IMAGE]}
        short = m.PG_IMAGE.removeprefix('docker.io/library/')
        self.assertTrue(m.restore_image_admitted(canonical))
        self.assertTrue(m.restore_image_admitted({**canonical, 'RepoDigests': [short]}))
        invalid = [
            {'Os': 'windows'}, {'Architecture': 'arm64'}, {'RepoDigests': []},
            {'RepoDigests': None}, {'RepoDigests': short},
            {'RepoDigests': ['postgres:latest']}, {'RepoDigests': ['postgres@sha256:' + '0' * 64]},
            {'RepoDigests': ['untrusted.example/library/' + short]},
            {'RepoDigests': ['library/' + short]}, {'RepoDigests': [m.PG_IMAGE.upper()]},
        ]
        for changes in invalid:
            with self.subTest(changes=changes):
                self.assertFalse(m.restore_image_admitted({**canonical, **changes}))

    def test_notification_pre102_profile_is_closed_and_keeps_legacy_profiles_frozen(self):
        op={**copy.deepcopy(OP),'schema':m.NOTIFICATION_PRE105_SCHEMA,'profile':'production',
            'toolCommit':OP['controllerSha'],'releaseId':OP['controllerSha']+'-100-1','controllerSourceCiRunId':'100',
            'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256,'packageDescriptorSha256':'a'*64,'catalogsSha256':'b'*64,
            'expectedApi':{**API,'image':m.WEB8158_IMAGE,'imageId':m.WEB8158_IMAGE.split('@')[1],
                           'revision':m.MIGRATION_BASE_SHA,'releaseId':m.API_WORKER_CANDIDATE},
            'confirmation':'BACKUP_RESTORE_NOTIFICATION_PRE102_PRIVATE_NAMESPACE_KEEP_API_8158AC445C9F'}
        self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
        self.assertEqual(m.operation_mode(op),('notification-pre105',op['releaseId']))
        self.assertTrue(m.is_namespace_operation(op));self.assertTrue(m.is_disk_operation(op))
        self.assertEqual(m.disk_ledger_sha(op),m.API_WORKER_LEDGER_SHA256)
        for change in ({'expectedLedgerSha256':m.API_WORKER_PRE_LEDGER_SHA256},{'expectedLedgerSha256':'0'*64},
                       {'controllerPromotion':{}},{'profile':'beta'},{'catalogsSha256':'missing'},
                       {'confirmation':'BACKUP'},{'unexpected':True},
                       {'expectedPostgres':{**PG,'id':'a'*64}}):
            with self.subTest(change=change):
                with self.assertRaises(m.Stop):m.validate_operation({**op,**change},NOW,'2'*64)

    def test_notification_restore_role_closure_is_private_restricted_and_quotes_ddl(self):
        acl=[{'grantor':'phub_beta','grantee':'phub_beta','privilege':'CONNECT','grantable':False}]
        security={'schema':'PHUB_NOTIFICATION_BACKUP_SECURITY_V1','roles':['phub_beta'],
          'unsupported':{'largeObjects':0,'securityLabels':0},
          'objects':[{'key':'database','kind':'database','owner':'phub_beta','props':{},'acl':acl}]}
        self.assertEqual(m.validate_notification_security(security),security)
        sql=m.notification_restore_prerequisites(security)
        self.assertIn('nologin nosuperuser nobypassrls nocreatedb nocreaterole noreplication noinherit',sql)
        self.assertIn('alter database phub_restore owner to "phub_beta"',sql)
        self.assertNotIn('password',sql.lower());self.assertNotIn('membership',sql.lower())
        missing_database_create={**security,'roles':['phub_beta','phub_runtime'],'objects':security['objects']+[{'key':'extension:pg_trgm','kind':'extension','owner':'phub_runtime','acl':[],'props':{'name':'pg_trgm','schema':'public','version':'1.6'}}]}
        with self.assertRaisesRegex(m.Stop,'NOTIFICATION_SECURITY_EXTENSION_DATABASE_CREATE'):
            m.notification_restore_prerequisites(missing_database_create)
        for patch in ({'roles':['phub_restore']},{'roles':['unreviewed_role']},
                      {'unsupported':{'largeObjects':1,'securityLabels':0}},
                      {'unsupported':{'largeObjects':0,'securityLabels':1}}):
            with self.assertRaises(m.Stop):m.notification_restore_prerequisites({**security,**patch})

    def test_exact_request(self):
        self.assertEqual(m.validate_operation(copy.deepcopy(OP),NOW,'2'*64),OP)

    def test_request_negative_boundaries(self):
        changes=[('schema','OTHER'),('target',{'hostname':'other'}),('toolFileSha256','f'*64),('toolCommit','main'),('releaseId','3'*40+'-123-2'),('controllerSha','4'*40),('confirmation','BACKUP'),('expiresAt','2026-10-10T15:30:00.000Z'),('expiresAt','2026-10-10T16:30:00.000Z')]
        for key,value in changes:
            with self.subTest(key=key,value=value):
                op=copy.deepcopy(OP);op[key]=value
                with self.assertRaises(m.Stop):m.validate_operation(op,NOW,'2'*64)
        op=copy.deepcopy(OP);op['unknown']='value'
        with self.assertRaises(m.Stop):m.validate_operation(op,NOW,'2'*64)

    def test_api_worker_request_is_closed_to_the_candidate_and_json_ledger(self):
        actual=m.validate_operation(v2_operation(),NOW,'2'*64)
        self.assertEqual(m.operation_mode(actual),('api-worker',m.API_WORKER_CANDIDATE))
        for key,value in [('candidateReleaseId','4'*40+'-39366813227-1'),('expectedLedgerSha256','f'*64),
                          ('confirmation','BACKUP_RESTORE_API_WORKER_KEEP_API')]:
            with self.subTest(key=key):
                op=copy.deepcopy(OP_API);op[key]=value
                with self.assertRaises(m.Stop):m.validate_operation(op,NOW,'2'*64)

    def test_v2_requires_bound_migration_proof_hashes(self):
        self.assertEqual(m.validate_operation(v2_operation(),NOW,'2'*64)['schema'],'PHUB_TIMEWEB_BACKUP_OPERATION_API_WORKER_V2')
        for key,value in [('migrationPlanSha256','x'),('migrationSuccessSha256','f'*63),('controllerSourceCiRunId','0')]:
            op=v2_operation();op[key]=value
            with self.assertRaises(m.Stop):m.validate_operation(op,NOW,'2'*64)

    def test_v2_migration_proof_requires_lineage_capsule_success_and_reconciliation(self):
        with tempfile.TemporaryDirectory(prefix='phub-v2-proof-') as directory:
            root=Path(directory);tx=root/'backups'/(m.API_WORKER_CANDIDATE+'-migration');tx.mkdir(parents=True)
            operation_bytes=b'{"migration":"operation"}\n'
            plan={'schema':'PHUB_TIMEWEB_API_WORKER_MIGRATION_PLAN_V1','controllerSha':OP['controllerSha'],'controllerTree':OP['controllerTree'],'controllerSourceCiRunId':'38170498441','candidate':m.API_WORKER_CANDIDATE,'migratorImage':'sha256:fixed','imageId':'sha256:fixed','preLedgerSha256':m.API_WORKER_PRE_LEDGER_SHA256,'postLedgerSha256':m.API_WORKER_LEDGER_SHA256,'operationSha256':m.digest(operation_bytes),'secretSet':{},'runtime':{},'backup':{},'roleProbeSourceSha256':'e'*64}
            plan_bytes=m.encoded(plan);capsule=m.encoded({'schema':'PHUB_TIMEWEB_API_WORKER_MIGRATION_CAPSULE_V1','operation':base64.b64encode(operation_bytes).decode(),'plan':base64.b64encode(plan_bytes).decode()})
            role=m.encoded({'schema':'PHUB_TIMEWEB_MIGRATION_ROLE_PROOF_V1','planSha256':m.digest(plan_bytes),'operationSha256':m.digest(operation_bytes),'observedAt':'2026-10-10T15:00:00.000Z','target':{},'runtime':{},'migrator':{}})
            success=m.encoded({'schema':'PHUB_TIMEWEB_API_WORKER_MIGRATION_SUCCESS_V1','status':'SUCCESS','planSha256':m.digest(plan_bytes),'operationSha256':m.digest(operation_bytes),'containerId':'c'*64,'roleProofSha256':m.digest(role),'observedAt':'2026-10-10T15:00:00.000Z'})
            receipt=m.encoded({'schema':'PHUB_TIMEWEB_API_WORKER_MIGRATION_RECEIPT_V1','status':'RECONCILED','planSha256':m.digest(plan_bytes),'operationSha256':m.digest(operation_bytes),'observedAt':'2026-10-10T15:00:00.000Z','containerId':'c'*64,'successSha256':m.digest(success),'reconciledStatus':'SUCCESS'})
            files={tx/'preparation.json':capsule,tx/'plan.json':plan_bytes,tx/'role-proof.json':role,tx/'migration-success.json':success,tx/'migration-receipt.json':receipt}
            op=v2_operation(m.digest(plan_bytes),m.digest(success));op['controllerSha']=OP['controllerSha'];op['controllerTree']=OP['controllerTree']
            for path,data in files.items():path.write_bytes(data)
            raw=b':000000 100644 '+b'0'*40+b' '+b'b'*40+b' A\0scripts/control-timeweb-database-backup.py\0'
            def command(args,code,**kwargs):
                if args[0]=='/usr/bin/node':
                    valid=files[tx/'migration-success.json']==success and files[tx/'migration-receipt.json']==receipt
                    return m.encoded({'schema':'PHUB_TIMEWEB_MIGRATION_BACKUP_ATTESTATION_V1' if valid else 'invalid','containerId':'c'*64,'imageId':'sha256:'+'e'*64,'proofSha256':'f'*64})
                if 'rev-parse' in args:return (m.MIGRATION_BASE_TREE+'\n').encode()
                if 'merge-base' in args:return b''
                if 'diff' in args:return raw
                raise AssertionError(args)
            def read(path,*args):return files[Path(path)]
            with patch.object(m,'ROOT',root),patch.object(m,'LOCK',root/'standard/active'),patch.object(m,'command',side_effect=command),patch.object(m,'read_secure',side_effect=read),patch.object(m,'secure',return_value=SimpleNamespace()):
                m.v2_migration_proof(op,b'backup request',root/'source')
                for path,data in [(tx/'migration-success.json',m.encoded({**m.strict(success),'status':'FAILED'})),(tx/'migration-receipt.json',m.encoded({**m.strict(receipt),'successSha256':'e'*64}))]:
                    files[path]=data
                    with self.assertRaises(m.Stop):m.v2_migration_proof(op,b'backup request',root/'source')
                    files[path]=success if path.name=='migration-success.json' else receipt

    def test_frozen_ci_download_pair_requires_exact_oids_modes_atomic_paths(self):
        pair=list(m.API_WORKER_CI_DOWNLOAD_PATCH.values())+list(m.API_WORKER_CI_READER_PATCH.values())
        def raw(rows):return b''.join((':'+v['oldMode']+' '+v['newMode']+' '+v['oldOid']+' '+v['newOid']+' '+v['status']+'\0'+v['path']+'\0').encode()for v in rows)
        m.validate_migration_controller_delta(raw(pair))
        invalid=[pair[:1],pair[:2],pair[2:],pair[:-1],[dict(v,newOid=v['oldOid'])if i==2 else v for i,v in enumerate(pair)],pair+[pair[0]],pair+[dict(pair[0],path='.github/workflows/other.yaml')]]
        for field,value in [('oldOid','a'*40),('newOid','b'*40),('newMode','100755'),('newMode','120000'),('oldMode','000000'),('status','A'),('status','D'),('status','R100')]:
            invalid.append([dict(pair[0],**{field:value})]+pair[1:])
        for rows in invalid:
            with self.assertRaises(m.Stop):m.validate_migration_controller_delta(raw(rows))
        contract=(Path(__file__).parent/'timeweb-api-worker-contract.js').read_text()
        section=contract.split('export const API_WORKER_CI_DOWNLOAD_PATCH = Object.freeze([',1)[1].split(']);',1)[0]
        js={}
        for item in re.findall(r'Object.freeze\(\{(.*?)\}\)',section,re.S):
            value=dict(re.findall(r"(path|status|oldMode|newMode|oldOid|newOid):\s*'([^']+)'",item));js[value['path']]=value
        self.assertEqual(js,m.API_WORKER_CI_DOWNLOAD_PATCH)
        section=contract.split('export const API_WORKER_CI_READER_PATCH = Object.freeze([',1)[1].split(']);',1)[0]
        js={}
        for item in re.findall(r'Object.freeze\(\{(.*?)\}\)',section,re.S):
            value=dict(re.findall(r"(path|status|oldMode|newMode|oldOid|newOid):\s*'([^']+)'",item));js[value['path']]=value
        self.assertEqual(js,m.API_WORKER_CI_READER_PATCH)

    def test_promotion_and_android_test_groups_are_exact_atomic_and_match_both_languages(self):
        import hashlib
        contract=(Path(__file__).parent/'timeweb-api-worker-contract.js').read_text()
        for name in ['API_WORKER_CONTROLLER_PROMOTION_PATCH','API_WORKER_ANDROID_CHAT_TEST_PATCH']:
            pins=getattr(m,name);rows=list(pins.values())
            def raw(items):return b''.join((':'+v['oldMode']+' '+v['newMode']+' '+v['oldOid']+' '+v['newOid']+' '+v['status']+'\0'+v['path']+'\0').encode()for v in items)
            ordinary=dict(rows[0],path='scripts/timeweb-api-worker-contract.js')
            for case in [rows,rows+[ordinary],[ordinary]]:m.validate_migration_controller_delta(raw(case))
            invalid=[rows+[rows[0]],rows+[dict(rows[0],path='scripts/unreviewed-promotion.js')]]
            if len(rows)>1:invalid.append(rows[1:])
            for index in range(len(rows)):
                for field,value in [('oldOid','a'*40),('newOid','b'*40),('oldMode','000000'),('newMode','100755'),('newMode','120000'),('status','A'),('status','D')]:
                    invalid.append([dict(row,**{field:value})if i==index else row for i,row in enumerate(rows)])
            for case in invalid:
                with self.subTest(group=name,case=case),self.assertRaises(m.Stop):m.validate_migration_controller_delta(raw(case))
            section=contract.split('export const '+name+' = Object.freeze([',1)[1].split(']);',1)[0]
            js={}
            for item in re.findall(r'Object.freeze\(\{(.*?)\}\)',section,re.S):
                value=dict(re.findall(r"(path|status|oldMode|newMode|oldOid|newOid):\s*'([^']+)'",item));js[value['path']]=value
            self.assertEqual(js,pins)
            for row in rows:
                self.assertNotIn(row['path'],m.API_WORKER_MIGRATION_CONTROLLER_FILES)
                current=(Path(__file__).parents[1]/row['path']).read_bytes()
                # This approval freezes the historical Android fixture, not future product tests.
                data=(Path(__file__).parent/'fixtures/timeweb-android-chat-test-541fe96a.fixture').read_bytes() if name=='API_WORKER_ANDROID_CHAT_TEST_PATCH' else current
                self.assertEqual(hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest(),row['newOid'])
                if name=='API_WORKER_ANDROID_CHAT_TEST_PATCH':
                    current_oid=hashlib.sha1(b'blob '+str(len(current)).encode()+b'\0'+current).hexdigest()
                    if current_oid!=row['newOid']:
                        with self.assertRaisesRegex(m.Stop,'ANDROID_CHAT_TEST_PATCH'):
                            m.validate_migration_controller_delta(raw([dict(row,newOid=current_oid)]))

    def test_inert_rehearsal_pair_is_exact_atomic_and_matches_source_and_javascript(self):
        import hashlib
        rows=list(m.API_WORKER_REHEARSAL_READINESS_PATCH.values())
        def raw(items):return b''.join((':'+v['oldMode']+' '+v['newMode']+' '+v['oldOid']+' '+v['newOid']+' '+v['status']+'\0'+v['path']+'\0').encode()for v in items)
        ordinary=dict(rows[0],path='scripts/timeweb-api-worker-contract.js')
        for case in [rows,rows+[ordinary],[ordinary]]:m.validate_migration_controller_delta(raw(case))
        invalid=[rows[:1],rows[1:],rows+[rows[0]],rows+[dict(rows[0],path='scripts/unreviewed-compose.js')]]
        for index in range(2):
            for field,value in [('oldOid','a'*40),('newOid','b'*40),('oldMode','000000'),('oldMode','100755'),('oldMode','120000'),('newMode','100755'),('newMode','120000'),('newMode','160000'),('status','A'),('status','D'),('status','R100'),('path','scripts/unreviewed-compose.js')]:
                invalid.append([dict(row,**{field:value})if i==index else row for i,row in enumerate(rows)])
        for case in invalid:
            with self.subTest(case=case),self.assertRaises(m.Stop):m.validate_migration_controller_delta(raw(case))
        for row in rows:
            self.assertNotIn(row['path'],m.API_WORKER_MIGRATION_CONTROLLER_FILES)
            data=(Path(__file__).parents[1]/row['path']).read_bytes()
            self.assertEqual(hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest(),row['newOid'])
        import subprocess
        js="import {API_WORKER_REHEARSAL_READINESS_PATCH as p} from './scripts/timeweb-api-worker-contract.js';process.stdout.write(JSON.stringify(p));"
        result=subprocess.run([shutil.which('node'),'--input-type=module','-e',js],cwd=Path(__file__).parents[1],env={'PATH':os.environ.get('PATH','')},capture_output=True,check=True)
        self.assertEqual(json.loads(result.stdout),rows)

    def test_runtime_negative_boundaries(self):
        for service,key,value in [('expectedApi','restarts',1),('expectedApi','releaseId','other'),('expectedApi','revision','4'*40),('expectedPostgres','id','5'*64),('expectedPostgres','image','postgres:latest'),('expectedPostgres','imageId','sha256:'+'6'*64)]:
            with self.subTest(service=service,key=key):
                op=copy.deepcopy(OP);op[service][key]=value
                with self.assertRaises(m.Stop):m.validate_operation(op,NOW,'2'*64)

    def test_duplicate_and_nonfinite_json(self):
        for value in ['{"a":1,"a":2}','{"nested":{"a":1,"a":2}}','{"a":NaN}','{"a":Infinity}','invalid']:
            with self.subTest(value=value):
                with self.assertRaises(m.Stop):m.strict(value)

    def test_canonical_ledger(self):
        self.assertEqual(m.ledger_bytes(json.dumps(list(reversed(LEDGER)))),m.encoded(LEDGER))

    def test_ledger_refuses_malformed_empty_ambiguous(self):
        invalid=[[],{},[LEDGER[0],LEDGER[0]],[['0001_foo.sql','bad']],[['../0001_foo.sql','c'*64]],[['0001_foo\n.sql','c'*64]],[['0001_foo.sql','c'*64,'extra']],[[1,'c'*64]]]
        for rows in invalid:
            with self.subTest(rows=rows):
                with self.assertRaises(m.Stop):m.ledger_bytes(json.dumps(rows))

    def test_capacity_with_reserve(self):
        value=m.capacity(1024**3,8*1024**3,20*1024**3)
        self.assertEqual(value,3*1024**3+256*1024**2)
        for args in [(0,10**12,10**12),(True,10**12,10**12),(m.MAX_DUMP+1,10**12,10**12),(1024**3,1024**3,20*1024**3),(1024**3,8*1024**3,1024**3)]:
            with self.subTest(args=args):
                with self.assertRaises(m.Stop):m.capacity(*args)

    def test_path_custody_refuses_owner_mode_links_type(self):
        base={'st_uid':0,'st_gid':0,'st_mode':stat.S_IFREG|0o600,'st_nlink':1}
        m.secure_info(SimpleNamespace(**base),'file',0o600)
        for key,value in [('st_uid',1),('st_gid',1),('st_mode',stat.S_IFLNK|0o600),('st_mode',stat.S_IFREG|0o620),('st_nlink',2),('st_mode',stat.S_IFDIR|0o700)]:
            with self.subTest(key=key,value=value):
                info=SimpleNamespace(**{**base,key:value})
                with self.assertRaises(m.Stop):m.secure_info(info,'file',0o600)

    def test_restore_plan_is_networkless_unmounted_and_never_pulls(self):
        args=m.restore_create_args('phub-timeweb-restore-'+('3'*12)+'-38060874880-1','2'*64,1024**3)
        self.assertEqual(args[args.index('--network')+1],'none')
        self.assertEqual(args[args.index('--pull')+1],'never')
        self.assertIn('--read-only',args)
        self.assertEqual(args[-1],m.PG_IMAGE)
        for forbidden in ['--rm','--privileged','--volume','--mount','--publish','--net=host']:
            self.assertNotIn(forbidden,args)
        self.assertEqual(sum(1 for arg in args if arg=='--tmpfs'),3)
        with self.assertRaises(m.Stop):m.restore_create_args('foreign','2'*64,1024**3)

    def test_command_redacts_error_and_uses_fixed_environment(self):
        with patch.object(m.subprocess,'run',return_value=SimpleNamespace(returncode=1,stdout=b'SECRET_CANARY')) as run:
            with self.assertRaisesRegex(m.Stop,'DUMP') as error:m.command(['/fixed'],'DUMP')
            self.assertNotIn('SECRET_CANARY',str(error.exception))
            self.assertEqual(run.call_args.kwargs['stderr'],m.subprocess.DEVNULL)
            self.assertEqual(run.call_args.kwargs['env'],m.ENV)


    def test_source_proof_and_negative_object_chain(self):
        script=b'synthetic reviewed helper';proof=source_proof(script);op=copy.deepcopy(OP)
        op.update(toolCommit=proof['commit']['oid'],toolProofSha256=m.digest(m.encoded(proof)),toolFileSha256=m.digest(script))
        m.verify_source_proof(proof,op,script)
        for key in ['commit','rootTree','scriptsTree','blob']:
            with self.subTest(key=key):
                bad=copy.deepcopy(proof);bad[key]['oid']='f'*40
                changed=copy.deepcopy(op);changed['toolProofSha256']=m.digest(m.encoded(bad))
                with self.assertRaises(m.Stop):m.verify_source_proof(bad,changed,script)
        for key,value in [('repository',{'name':'other/repo','id':1297548073}),('path','scripts/other.py')]:
            bad=copy.deepcopy(proof);bad[key]=value
            changed=copy.deepcopy(op);changed['toolProofSha256']=m.digest(m.encoded(bad))
            with self.assertRaises(m.Stop):m.verify_source_proof(bad,changed,script)
        with self.assertRaises(m.Stop):m.verify_source_proof(proof,op,script+b'changed')

    def test_binary_tree_rejects_duplicate_truncation_modes_and_paths(self):
        entry=b'100644 helper.py\0'+bytes.fromhex('f'*40)
        self.assertEqual(m.tree_entries(entry),{'helper.py':('100644','f'*40)})
        for raw in [entry+entry,entry[:-1],b'100600 file\0'+b'x'*20,b'100644 ../file\0'+b'x'*20,b'100644 \xff\0'+b'x'*20,entry+b'junk']:
            with self.subTest(raw=raw):
                with self.assertRaises(m.Stop):m.tree_entries(raw)

    def test_restore_inspection_rejects_each_containment_drift(self):
        row=restore_row('e'*64,'2'*64,1024**3,'running')
        def check(value):
            with patch.object(m,'docker',return_value=m.encoded(value)):m.inspect_restore('e'*64,'2'*64,1024**3,'running')
        check(row)
        fields={'NetworkMode':'host','ReadonlyRootfs':False,'Binds':['/live:/live'],'PortBindings':{'5432/tcp':[]},'Tmpfs':{},'Privileged':True,'AutoRemove':True,
                'RestartPolicy':{'Name':'always','MaximumRetryCount':0},'CapAdd':['SYS_ADMIN'],'CapDrop':[],'SecurityOpt':[],'PidsLimit':0,'Memory':0,'MemorySwap':-1,
                'NanoCpus':0,'PublishAllPorts':True,'Links':['other'],'Devices':[{}],'DeviceRequests':[{}],'VolumesFrom':['other'],'PidMode':'host','IpcMode':'host'}
        for key,value in fields.items():
            with self.subTest(field=key):
                bad=copy.deepcopy(row);bad['HostConfig'][key]=value
                with self.assertRaises(m.Stop):check(bad)
        for group,key,value in [('Config','User','root'),('Config','Volumes',{'/foreign':{}}),('State','Status','exited')]:
            bad=copy.deepcopy(row);bad[group][key]=value
            with self.assertRaises(m.Stop):check(bad)
        invalid_mounts=[[],row['Mounts'][:1],row['Mounts'][:2],[row['Mounts'][0]]*3,[{'Type':'tmpfs','Destination':'/foreign','RW':True}]*3,[{'Type':'volume','Destination':'/var/lib/postgresql/data','RW':True}]]
        for mounts in invalid_mounts:
            with self.subTest(mounts=mounts):
                bad=copy.deepcopy(row);bad['Mounts']=mounts
                with self.assertRaises(m.Stop):check(bad)
        bad=copy.deepcopy(row);bad['Mounts'][0]['RW']=False
        with self.assertRaises(m.Stop):check(bad)


    def test_installation_receipt_pins_file_inode_and_source_proof(self):
        script=b'synthetic reviewed helper';proof=source_proof(script);op=copy.deepcopy(OP)
        op.update(toolCommit=proof['commit']['oid'],toolProofSha256=m.digest(m.encoded(proof)),toolFileSha256=m.digest(script))
        path=m.ROOT/('operator/tools/'+op['toolCommit']+'/control-timeweb-database-backup.py')
        metadata={'dev':1,'ino':2,'uid':0,'gid':0,'mode':stat.S_IFREG|0o755,'nlink':1,'size':len(script)}
        receipt={'schema':'PHUB_TIMEWEB_BACKUP_INSTALLATION_V1','sourceProof':proof,'installedPath':str(path),'installedAt':'2026-10-10T15:00:00.000Z','installationPlanSha256':'a'*64,'metadata':metadata}
        encoded=m.encoded(receipt);op['toolInstallationSha256']=m.digest(encoded)
        info=SimpleNamespace(**{'st_'+k:v for k,v in metadata.items()})
        with patch.object(m,'read_secure',side_effect=lambda p,*args:script if p==path else encoded),patch.object(m,'secure',return_value=info):
            self.assertEqual(m.tool_custody(op),encoded)
            info.st_ino=3
            with self.assertRaisesRegex(m.Stop,'TOOL_METADATA'):m.tool_custody(op)
        with patch.object(m,'read_secure',side_effect=lambda p,*args:script+b'changed' if p==path else encoded):
            with self.assertRaisesRegex(m.Stop,'TOOL_CUSTODY'):m.tool_custody(op)

        notification={**op,'schema':m.NOTIFICATION_PRE105_SCHEMA}
        info.st_ino=metadata['ino']
        with patch.object(m,'read_secure',side_effect=lambda p,*args:script if p==path else encoded),\
             patch.object(m,'secure',return_value=info),patch.object(m,'notification_terminal_source') as source:
            self.assertEqual(m.notification_terminal_tool_custody(notification),encoded)
            source.assert_called_once_with(notification)
            info.st_ino=3
            with self.assertRaisesRegex(m.Stop,'TOOL_METADATA'):m.notification_terminal_tool_custody(notification)
        with patch.object(m,'read_secure',side_effect=lambda p,*args:script+b'changed' if p==path else encoded):
            with self.assertRaisesRegex(m.Stop,'TOOL_CUSTODY'):m.notification_terminal_tool_custody(notification)

    def test_fixed_source_commands_are_read_only_and_noninteractive(self):
        for shell in [m.SOURCE_LEDGER,m.SOURCE_SIZE,m.SOURCE_DUMP]:
            self.assertIn('default_transaction_read_only=on',shell)
            self.assertIn('--no-password',shell)
        with self.assertRaises(m.Stop):m.source_query('arbitrary')

    def test_service_refuses_short_id_and_wrong_labels(self):
        with patch.object(m,'docker',return_value=b'a'*12):
            with self.assertRaisesRegex(m.Stop,'SERVICE_COUNT'):m.service('project','api')
        row={'Config':{'Labels':{},'Image':API['image']},'State':{'Status':'running','Health':{'Status':'healthy'}},'Id':API['id']}
        with patch.object(m,'docker',side_effect=[API['id'].encode(),m.encoded(row)]):
            with self.assertRaisesRegex(m.Stop,'SERVICE_IDENTITY'):m.service('project','api')


class Scenario:
    def __init__(self, directory, fault=None, operation=OP, ledger=LEDGER):
        self.runtime_api=copy.deepcopy(operation['expectedApi']);self.root=Path(directory);self.fault=fault;self.calls=[];self.container='e'*64
        self.runtime_pg=copy.deepcopy(operation['expectedPostgres'])
        self.ledger=ledger
        self.created=False;self.running=False;self.query_count=0;self.api_reads=0
        for path in ['operator','standard','backups','standard/source','standard/source/.git']:(self.root/path).mkdir(parents=True,exist_ok=True)
        self.request=self.root/'operator/database-backup-restore.json'
        self.request.write_bytes(m.encoded(operation))
        self.config=m.encoded({'controllerSha':operation['controllerSha'],'enabled':True})
        self.op=copy.deepcopy(operation);self.op['controllerConfigSha256']=m.digest(self.config)
        self.op['expectedBoundarySha256']=m.digest(m.encoded(sorted([self.service_row(True),self.service_row(False)],key=lambda r:r['Id'])))
        self.request.write_bytes(m.encoded(self.op))
        self.tmpfs=m.capacity(1024,10**12,10**12)

    def read(self,path,mode=0o600):
        if str(path)=='/etc/phub/timeweb-beta-standard-delivery.json':return self.config
        return Path(path).read_bytes()

    def command(self,args,code,**kwargs):
        self.calls.append(args)
        if args[0]=='/usr/bin/git':
            if args[-1]=='HEAD':return (self.op['controllerSha']+'\n').encode()
            if args[-1]=='HEAD^{tree}':return (self.op['controllerTree']+'\n').encode()
            return b''
        raise AssertionError('unmocked command: '+repr(args))

    def service_row(self,api):
        v=self.runtime_api if api else self.runtime_pg
        return {'Id':v['id'],'Image':v['imageId'],'Config':{'Image':v['image'],'Labels':{'phub.release-id':v['releaseId'],'org.opencontainers.image.revision':v['revision'],'com.docker.compose.project':'phub-timeweb-beta' if api else 'phub-timeweb-beta-dependencies','com.docker.compose.service':'api' if api else 'postgres'}},'RestartCount':v['restarts'],'State':{'Status':'running','StartedAt':v['startedAt'],'Health':{'Status':'healthy'}}}

    def docker(self,args,code='DOCKER_READ',**kwargs):
        self.calls.append(['/usr/bin/docker']+args)
        if self.fault==code and code not in ['DOCKER_READ','SOURCE_QUERY']:raise m.Stop(code)
        if args[0]=='ps':
            assert '--no-trunc' in args
            if '--filter' in args and '-aq' in args:return self.container.encode() if self.created else b''
            if '--filter' in args:
                filters=' '.join(args)
                if 'migrator' in filters:return b'a'*64 if self.fault=='migrator' else b''
                return self.runtime_api['id'].encode() if 'service=api' in filters else self.runtime_pg['id'].encode()
            return ('\n'.join([self.runtime_api['id'],self.runtime_pg['id']]+([self.container]if self.created else []))).encode()
        if args[0]=='inspect':
            target=args[-1]
            self.assert_no_environment(args)
            if target==self.container:
                row=restore_row(self.container,m.digest(m.encoded(self.op)),self.tmpfs,'running' if self.running else 'created')
                if not self.running and any(a[1]=='stop' for a in self.calls if len(a)>1):row['State']['Status']='exited'
                if self.fault=='foreign-restore':row['Config']['Labels']['phub.backup-operation']='f'*64
            else:
                row=self.service_row(target==self.runtime_api['id'])
                if target==self.runtime_api['id']:
                    self.api_reads+=1
                    if self.fault=='runtime-drift' and self.api_reads>=4:row['RestartCount']=1
            return m.encoded(row)
        if args[:2]==['image','inspect']:return m.encoded({'Os':'linux','Architecture':'amd64','RepoDigests':[m.PG_IMAGE]})
        if args[0]=='create':self.created=True;return (self.container+'\n').encode()
        if args[0]=='start':self.running=True;return b''
        if args[0]=='stop':self.running=False;return b''
        if args[0]=='rm':self.created=False;return b''
        if args[0]=='exec':
            if 'pg_stat_activity' in args[-1] and 'phub_lk2_cutover_' in args[-1]:
                assert args[1]==self.runtime_pg['id']
                return b'1' if self.fault=='dump-still-active' else b'0'
            if m.SOURCE_CUTOVER_TARGET in args:
                assert args[1]==self.runtime_pg['id']
                return m.encoded({**m.LOCATION_PHOTO_DATABASE_TARGET,'inRecovery':False})
            if m.SOURCE_CUTOVER_ACCOUNTS in args:
                assert args[1]==self.runtime_pg['id']
                return m.encoded(['a'*32,'b'*32])
            if '--command='+m.CUTOVER_ACCOUNTS_SQL in args:
                assert args[1]==self.container
                return m.encoded(['c'*32,'d'*32] if self.fault=='restore-accounts-mismatch' else ['a'*32,'b'*32])
            if m.SOURCE_DUMP in args or m.cutover_dump_shell(m.digest(m.encoded(self.op))) in args:
                assert kwargs['file_limit']==2048+256*1024**2
                if m.SOURCE_DUMP not in args:assert kwargs['timeout']==620
                kwargs['stdout'].write(b'PGDMP synthetic fixture only')
                return b''
            if m.SOURCE_SIZE in args:return b'1024\n'
            if m.SOURCE_LEDGER in args:
                self.query_count+=1
                return m.encoded([['0001_changed.sql','f'*64]]) if self.fault=='source-ledger-drift' and self.query_count>1 else m.encoded(self.ledger)
            if 'pg_restore' in args:
                assert args[2]==self.container
                kwargs['stdin'].read()
                return b''
            if 'pg_isready' in args:return b''
            if args[-2:]==['/bin/cat','/proc/1/comm']:return b'postgres\n'
            if '--command='+m.LEDGER_SQL in args:
                return m.encoded([['0001_changed.sql','f'*64]]) if self.fault=='restore-ledger-mismatch' else m.encoded(self.ledger)
        raise AssertionError('unmocked docker command: '+repr(args))

    def assert_no_environment(self,args):
        assert '.Config.Env' not in args[args.index('--format')+1]

    def invoke(self,reconcile=False):
        real_read_text=Path.read_text
        original_exclusive=m.exclusive
        def exclusive(path,raw):
            if self.fault=='cutover-before-capsule' and Path(path).name=='backup-operation.json':raise m.Stop('CRASH')
            original_exclusive(path,raw)
            if self.fault=='cutover-after-pending-marker' and Path(path).parent.name=='pending-lock':raise m.Stop('CRASH')
        def rename(source,destination):
            retiring=Path(destination).name=='retired-lock'
            if self.fault=='cutover-before-retire' and retiring:raise m.Stop('CRASH')
            assert not Path(destination).exists()
            os.rename(source,destination)
            if self.fault==('cutover-after-retire' if retiring else 'cutover-after-publish'):raise m.Stop('CRASH')
        def read_text(path,*args,**kwargs):
            return 'MemAvailable: 10000000 kB\n' if str(path)=='/proc/meminfo' else real_read_text(path,*args,**kwargs)
        with patch.object(m,'ROOT',self.root),patch.object(m,'REQUEST',self.request),patch.object(m,'LOCK',self.root/'standard/active'),patch.object(m,'secure',side_effect=lambda path,*args,**kwargs:Path(path).lstat()),patch.object(m,'read_secure',side_effect=self.read),patch.object(m,'docker',side_effect=self.docker),patch.object(m,'command',side_effect=self.command),patch.object(m,'tool_custody',return_value=b'validated-installation'),patch.object(m,'v2_migration_proof',return_value=None),patch.object(m.time,'time',return_value=NOW),patch.object(m.os,'statvfs',return_value=SimpleNamespace(f_bavail=50*1024**3,f_frsize=1)),patch.object(Path,'read_text',new=read_text),patch.object(m,'rename_noreplace',side_effect=rename),patch.object(m,'exclusive',side_effect=exclusive):
            if reconcile:return m.execute_tmpfs(copy.deepcopy(self.op),m.encoded(self.op),'2'*64,reconcile=True)
            return m.execute(copy.deepcopy(self.op),m.encoded(self.op),'2'*64)


class PipelineTests(unittest.TestCase):
    def scenario(self,fault=None,operation=OP,ledger=LEDGER):
        tmp=tempfile.TemporaryDirectory(prefix='phub-backup-mock-')
        self.addCleanup(tmp.cleanup)
        return Scenario(tmp.name,fault,operation,ledger)

    def test_complete_mock_pipeline_emits_exact_receipt_then_removes_only_owned_restore(self):
        scenario=self.scenario()
        result=scenario.invoke()
        transaction=scenario.root/'backups'/('3'*40+'-38060874880-1-web')
        receipt=json.loads((transaction/'database-backup-receipt.json').read_bytes())
        self.assertEqual(set(receipt),{'schema','baselineReleaseId','completedAt','backupFile','backupSha256','restoreVerified','restoreImage','restoredLedgerSha256','sourceLedgerSha256'})
        self.assertEqual(receipt['schema'],'PHUB_TIMEWEB_DATABASE_BACKUP_RESTORE_V1')
        self.assertEqual(receipt['sourceLedgerSha256'],receipt['restoredLedgerSha256'])
        self.assertFalse(result['authorizesDeploy'])
        self.assertFalse((scenario.root/'standard/active').exists())
        mutations=[a for a in scenario.calls if a[0]=='/usr/bin/docker' and a[1] in ['create','start','stop','rm']]
        self.assertEqual([a[1]for a in mutations],['create','start','stop','rm'])
        self.assertTrue(all(a[-1]==scenario.container for a in mutations[1:]))

    def test_failures_preserve_lock_and_never_false_success(self):
        for fault in ['DUMP','RESTORE_CREATE','RESTORE_START','DUMP_TOC','RESTORE','RESTORE_STOP','RESTORE_REMOVE','runtime-drift','source-ledger-drift','restore-ledger-mismatch']:
            with self.subTest(fault=fault):
                scenario=self.scenario(fault)
                expected={'runtime-drift':'RUNTIME_DRIFT','source-ledger-drift':'SOURCE_LEDGER_DRIFT','restore-ledger-mismatch':'LEDGER_MISMATCH'}.get(fault,fault)
                with self.assertRaisesRegex(m.Stop,'^'+expected+'$'):scenario.invoke()
                transaction=scenario.root/'backups'/('3'*40+'-38060874880-1-web')
                self.assertTrue((scenario.root/'standard/active').is_dir())
                self.assertFalse((transaction/'SUCCESS_CLEANUP_VERIFIED.json').exists())
                if fault not in ['RESTORE_STOP','RESTORE_REMOVE']:self.assertFalse((transaction/'database-backup-receipt.json').exists())

    def test_foreign_lock_is_preserved_before_commands(self):
        scenario=self.scenario();lock=scenario.root/'standard/active';lock.write_text('foreign')
        with self.assertRaisesRegex(m.Stop,'EXISTING_STATE'):scenario.invoke()
        self.assertEqual(lock.read_text(),'foreign');self.assertEqual(scenario.calls,[])

    def test_existing_transaction_refuses_replay(self):
        scenario=self.scenario();transaction=scenario.root/'backups'/('3'*40+'-38060874880-1-web');transaction.mkdir()
        with self.assertRaisesRegex(m.Stop,'EXISTING_STATE'):scenario.invoke()
        self.assertEqual(scenario.calls,[])

    def test_active_migrator_stops_before_lock_and_dump(self):
        scenario=self.scenario('migrator')
        with self.assertRaisesRegex(m.Stop,'ACTIVE_MIGRATOR'):scenario.invoke()
        self.assertFalse((scenario.root/'standard/active').exists())
        self.assertFalse(any(m.SOURCE_DUMP in a for a in scenario.calls))

    def test_api_worker_backup_uses_the_candidate_path_and_exact_101_row_ledger(self):
        scenario=self.scenario(operation=OP_API,ledger=API_WORKER_LEDGER)
        result=scenario.invoke()
        transaction=scenario.root/'backups'/(m.API_WORKER_CANDIDATE+'-api-worker')
        receipt=json.loads((transaction/'database-backup-receipt.json').read_bytes())
        self.assertEqual(result['releaseId'],m.API_WORKER_CANDIDATE)
        self.assertEqual(receipt['sourceLedgerSha256'],m.API_WORKER_LEDGER_SHA256)
        self.assertEqual(receipt['restoredLedgerSha256'],m.API_WORKER_LEDGER_SHA256)

    def test_api_worker_rejects_99_row_ledger_before_dump_or_restore_creation(self):
        scenario=self.scenario(operation=OP_API,ledger=API_WORKER_LEDGER[:-2])
        with self.assertRaisesRegex(m.Stop,'^API_WORKER_LEDGER$'):scenario.invoke()
        self.assertFalse(any(m.SOURCE_DUMP in args for args in scenario.calls))
        self.assertFalse(any(args[0]=='/usr/bin/docker' and args[1] in ['create','start','stop','rm'] for args in scenario.calls))


def cutover_backup_operation():
    op=copy.deepcopy(OP)
    op.update(schema=m.CUTOVER_BACKUP_SCHEMA,profile='production',toolCommit=OP['controllerSha'],
              candidateSha=OP['controllerSha'],publicationRunId='500000001',
              releaseId=OP['controllerSha']+'-500000001-1',
              expectedLedgerSha256=m.digest(m.encoded(CUTOVER_LEDGER)),
              expectedDatabaseTarget=copy.deepcopy(m.LOCATION_PHOTO_DATABASE_TARGET),
              predecessorAttestationSha256='9'*64,
              confirmation='BACKUP_RESTORE_ATTESTED_BETA122_'+'3'*12+'_FROM_LK2_BETA_759083E37B40')
    op['expectedApi'].update(image='ghcr.io/z6v6e6r/phub-api@sha256:'+'a'*64,
                            imageId='sha256:'+'a'*64,releaseId='lk2-beta-759083e37b40',revision=None)
    op['expectedPostgres']['id']='b'*64
    return op


CUTOVER_LEDGER=[[f'{n:04d}_synthetic.sql','c'*64] for n in range(1,123)]

def schedule_backup_operation():
    op=copy.deepcopy(OP)
    op.update(schema=m.SCHEDULE_BACKUP_SCHEMA,profile='production',toolCommit=OP['controllerSha'],
              publicationRunId='500000001',releaseId=OP['controllerSha']+'-500000001-1',
              expectedLedgerSha256=m.SCHEDULE_LEDGER_SHA256,
              expectedDatabaseTarget=copy.deepcopy(m.LOCATION_PHOTO_DATABASE_TARGET),
              confirmation='BACKUP_RESTORE_SCHEDULE_'+'3'*12+'_KEEP_API_0A4D640965E9')
    op['expectedApi'].update(image='ghcr.io/z6v6e6r/phub-api@'+m.SCHEDULE_API_DIGEST,
                             imageId=m.SCHEDULE_API_DIGEST,releaseId=m.SCHEDULE_BASELINE,
                             revision=m.SCHEDULE_BASELINE[:40])
    op['expectedPostgres']['id']='b'*64
    return op


class ScheduleBackupTests(unittest.TestCase):
    def test_engine_without_mount_inventory_requires_namespace_size_and_mode(self):
        container,operation='a'*64,'b'*64
        size=512*1024**2
        row=restore_row(container,operation,size,'running')
        row['Mounts']=[]
        mounts=(
            b'1 0 0:1 / /tmp rw,nosuid,nodev,noexec - tmpfs tmpfs rw,size=16384k\n'
            b'2 0 0:2 / /run/postgresql rw,nosuid,nodev,noexec - tmpfs tmpfs rw,size=16384k\n'
            b'3 0 0:3 / /var/lib/postgresql/data rw,nosuid,nodev,noexec - tmpfs tmpfs rw,size=524288k\n'
        )
        with patch.object(m,'docker',side_effect=[m.encoded(row),mounts,b'1777\n1777\n1777\n']):
            m.inspect_restore(container,operation,size,'running',schedule=True)
        with patch.object(m,'docker',side_effect=[m.encoded(row),mounts.replace(b'524288k',b'32768k')]):
            with self.assertRaisesRegex(m.Stop,'RESTORE_MOUNTINFO'):
                m.inspect_restore(container,operation,size,'running',schedule=True)
        with patch.object(m,'docker',side_effect=[m.encoded(row),mounts,b'1777\n0777\n1777\n']):
            with self.assertRaisesRegex(m.Stop,'RESTORE_MOUNT_MODES'):
                m.inspect_restore(container,operation,size,'running',schedule=True)
        with patch.object(m,'docker',return_value=m.encoded(row)):
            with self.assertRaisesRegex(m.Stop,'RESTORE_CUSTODY'):
                m.inspect_restore(container,operation,size,'running')

    def fixture(self,directory,fault=None):
        op=schedule_backup_operation()
        op['expectedLedgerSha256']=m.digest(m.encoded(CUTOVER_LEDGER))
        scenario=Scenario(directory,fault=fault,operation=op,ledger=CUTOVER_LEDGER)
        with patch.object(m,'SCHEDULE_LEDGER_SHA256',op['expectedLedgerSha256']):
            m.validate_operation(scenario.op,NOW,'2'*64)
        path=scenario.root/'backups'/(op['releaseId']+'-api-web')
        return scenario,path

    def test_exact_profile_and_candidate_path(self):
        op=schedule_backup_operation()
        self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
        self.assertEqual(m.operation_mode(op),('api-web',op['releaseId']))
        self.assertEqual(m.backup_baseline(op),m.SCHEDULE_BASELINE)
        for change in [lambda v:v.update(profile='beta'),lambda v:v.update(publicationRunId='1'),
                       lambda v:v.update(expectedLedgerSha256='f'*64),
                       lambda v:v['expectedApi'].update(releaseId=m.BASELINE),
                       lambda v:v['expectedApi'].update(image=API['image']),
                       lambda v:v['expectedApi'].update(revision='a'*40),
                       lambda v:v.update(expiresAt='2026-10-10T15:20:00.000Z')]:
            bad=copy.deepcopy(op);change(bad)
            with self.subTest(bad=bad),self.assertRaises(m.Stop):
                m.validate_operation(bad,NOW,'2'*64)

    def test_completed_restore_binds_the_operation_and_proves_cleanup(self):
        with tempfile.TemporaryDirectory(prefix='phub-schedule-backup-') as directory:
            scenario,tx=self.fixture(directory)
            result=scenario.invoke()
            receipt=(tx/'database-backup-receipt.json').read_bytes()
            terminal=m.strict((tx/'SUCCESS_CLEANUP_VERIFIED.json').read_bytes())
            self.assertEqual(m.strict(receipt)['baselineReleaseId'],m.SCHEDULE_BASELINE)
            self.assertEqual(terminal['receiptSha256'],m.digest(receipt))
            self.assertEqual(terminal['operationSha256'],m.digest(m.encoded(scenario.op)))
            self.assertTrue((tx/'retired-lock').is_dir())
            self.assertFalse((scenario.root/'standard/active').exists())
            self.assertFalse(result['authorizesDeploy'])

    def test_failed_restore_cannot_create_terminal_proof(self):
        with tempfile.TemporaryDirectory(prefix='phub-schedule-backup-') as directory:
            scenario,tx=self.fixture(directory,'restore-ledger-mismatch')
            with self.assertRaisesRegex(m.Stop,'LEDGER_MISMATCH'):scenario.invoke()
            self.assertFalse((tx/'SUCCESS_CLEANUP_VERIFIED.json').exists())
            self.assertTrue((scenario.root/'standard/active').is_dir())

    def test_reconciliation_does_not_repeat_a_dump_or_release_a_foreign_lock(self):
        for fault in ('DUMP','RESTORE','RESTORE_STOP'):
            with self.subTest(fault=fault),tempfile.TemporaryDirectory(prefix='phub-schedule-recovery-') as directory:
                scenario,tx=self.fixture(directory,fault)
                with self.assertRaisesRegex(m.Stop,'^'+fault+'$'):scenario.invoke()
                lock=scenario.root/'standard/active'/'backup-restore.json'
                original=lock.read_bytes()
                lock.write_bytes(b'{}')
                with self.assertRaises(m.Stop):scenario.invoke(reconcile=True)
                self.assertTrue(lock.exists())
                lock.write_bytes(original)
                scenario.fault='dump-still-active'
                with self.assertRaisesRegex(m.Stop,'CUTOVER_DUMP_STILL_ACTIVE'):scenario.invoke(reconcile=True)
                self.assertTrue(lock.exists())
                scenario.fault=None
                before=len(scenario.calls)
                result=scenario.invoke(reconcile=True)
                self.assertEqual(result['status'],'CUTOVER_BACKUP_RECONCILED')
                self.assertFalse(result['replayAllowed'])
                self.assertFalse((tx/'SUCCESS_CLEANUP_VERIFIED.json').exists())
                dump=m.cutover_dump_shell(m.digest(m.encoded(scenario.op)))
                self.assertFalse(any(dump in call for call in scenario.calls[before:]))


class ProductionCutoverBackupTests(unittest.TestCase):
    def test_exact_profile_is_production_only_tmpfs_and_uses_truthful_legacy_predecessor(self):
        op=cutover_backup_operation()
        self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
        self.assertEqual(m.operation_mode(op),('api-web',op['releaseId']))
        self.assertFalse(m.is_disk_operation(op));self.assertFalse(m.is_namespace_operation(op))
        self.assertEqual(m.backup_baseline(op),'lk2-beta-759083e37b40')
        for change in [lambda v:v.update(profile='beta'),lambda v:v.update(candidateSha='f'*40),
                       lambda v:v.update(expectedLedgerSha256='bad'),lambda v:v.update(predecessorAttestationSha256='bad'),
                       lambda v:v['expectedApi'].update(revision='f'*40),lambda v:v['expectedApi'].update(releaseId='other'),
                       lambda v:v['expectedApi'].update(imageId='sha256:'+'f'*64),
                       lambda v:v['expectedPostgres'].update(revision='f'*40),
                       lambda v:v['expectedDatabaseTarget'].update(systemIdentifier='1'),
                       lambda v:v.update(confirmation='yes'),lambda v:v.update(extra=True)]:
            bad=copy.deepcopy(op);change(bad)
            with self.subTest(change=change),self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)

    def test_isolated_restore_binds_ledger_accounts_and_attestation_and_uses_request_pg(self):
        with tempfile.TemporaryDirectory(prefix='phub-cutover-backup-') as directory:
            scenario=Scenario(directory,operation=cutover_backup_operation(),ledger=CUTOVER_LEDGER)
            result=scenario.invoke()
            receipt=json.loads((scenario.root/'backups'/(scenario.op['releaseId']+'-api-web')/'database-backup-receipt.json').read_bytes())
            self.assertEqual(receipt['schema'],'PHUB_TIMEWEB_CUTOVER_BACKUP_RESTORE_V1')
            self.assertEqual(receipt['baselineReleaseId'],'lk2-beta-759083e37b40')
            self.assertEqual(receipt['predecessorAttestationSha256'],scenario.op['predecessorAttestationSha256'])
            self.assertEqual(receipt['operationSha256'],m.digest(m.encoded(scenario.op)))
            self.assertEqual(receipt['sourceAccountsSha256'],receipt['restoredAccountsSha256'])
            self.assertEqual(receipt['sourceLedgerSha256'],scenario.op['expectedLedgerSha256'])
            self.assertFalse(result['authorizesDeploy']);self.assertFalse((scenario.root/'standard/active').exists())
            source_execs=[c for c in scenario.calls if c[:2]==['/usr/bin/docker','exec'] and any(q in c for q in [m.SOURCE_DUMP,m.SOURCE_SIZE,m.SOURCE_LEDGER,m.SOURCE_CUTOVER_TARGET,m.SOURCE_CUTOVER_ACCOUNTS])]
            self.assertTrue(source_execs);self.assertTrue(all(c[2]==scenario.op['expectedPostgres']['id'] for c in source_execs))

    def test_wrong_ledger_or_restore_accounts_never_publishes_success(self):
        for fault,ledger in [(None,CUTOVER_LEDGER[:-1]),('restore-accounts-mismatch',CUTOVER_LEDGER)]:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory(prefix='phub-cutover-backup-') as directory:
                scenario=Scenario(directory,fault=fault,operation=cutover_backup_operation(),ledger=ledger)
                with self.assertRaises(m.Stop):scenario.invoke()
                transaction=scenario.root/'backups'/(scenario.op['releaseId']+'-api-web')
                self.assertFalse((transaction/'database-backup-receipt.json').exists())
                self.assertTrue((scenario.root/'standard/active').is_dir())

    def test_failed_cutover_can_cleanup_only_owned_tmpfs_without_replaying_dump(self):
        for fault in ['DUMP','RESTORE_CREATE','RESTORE_START','DUMP_TOC','RESTORE','restore-accounts-mismatch','RESTORE_STOP','RESTORE_REMOVE','dump-still-active']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory(prefix='phub-cutover-reconcile-') as directory:
                scenario=Scenario(directory,fault=fault,operation=cutover_backup_operation(),ledger=CUTOVER_LEDGER)
                with self.assertRaises(m.Stop):scenario.invoke()
                scenario.fault=None;before=len(scenario.calls)
                result=scenario.invoke(reconcile=True)
                self.assertEqual(result['status'],'CUTOVER_BACKUP_RECONCILED')
                self.assertFalse(result['authorizesDeploy']);self.assertFalse(result['replayAllowed'])
                self.assertFalse(scenario.created);self.assertFalse(scenario.running)
                self.assertFalse((scenario.root/'standard/active').exists())
                new=scenario.calls[before:]
                self.assertFalse(any(c[:2]==['/usr/bin/docker','create'] or m.SOURCE_DUMP in c or m.cutover_dump_shell(m.digest(m.encoded(scenario.op))) in c for c in new))
                self.assertEqual(scenario.invoke(reconcile=True)['status'],'CUTOVER_BACKUP_RECONCILED')

    def test_cutover_cleanup_refuses_foreign_restore_lock_and_live_dump(self):
        for fault in ['foreign-restore','foreign-lock','dump-still-active','RESTORE_STOP','RESTORE_REMOVE']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory(prefix='phub-cutover-foreign-') as directory:
                scenario=Scenario(directory,fault='RESTORE',operation=cutover_backup_operation(),ledger=CUTOVER_LEDGER)
                with self.assertRaises(m.Stop):scenario.invoke()
                scenario.fault=fault
                lock=scenario.root/'standard/active'
                if fault=='foreign-lock':
                    value=json.loads((lock/'backup-restore.json').read_bytes());value['operationSha256']='f'*64
                    (lock/'backup-restore.json').write_bytes(m.encoded(value))
                before=len(scenario.calls)
                with self.assertRaises(m.Stop):scenario.invoke(reconcile=True)
                self.assertTrue(lock.is_dir())
                self.assertFalse((scenario.root/'backups'/(scenario.op['releaseId']+'-api-web')/'CUTOVER_RECONCILED.json').exists())
                if fault in ['foreign-restore','foreign-lock','dump-still-active']:
                    self.assertFalse(any(c[:2] in [['/usr/bin/docker','stop'],['/usr/bin/docker','rm']] for c in scenario.calls[before:]))

    def test_cutover_dump_is_named_and_bounded_inside_container(self):
        sha='a'*64;shell=m.cutover_dump_shell(sha)
        self.assertIn('PGAPPNAME=phub_lk2_cutover_'+sha[:40],shell)
        self.assertIn('exec /usr/bin/timeout -s TERM -k 10 580 pg_dump',shell)
        self.assertIn('--serializable-deferrable',shell)
        self.assertNotIn('--table',shell)

    @unittest.skipUnless(sys.platform=='linux' and Path('/usr/bin/timeout').exists(), 'requires Linux timeout/procfs')
    def test_in_container_timeout_kills_term_ignoring_serial_dump(self):
        with tempfile.TemporaryDirectory(prefix='phub-cutover-timeout-') as directory:
            root=Path(directory);script=root/'dump-fixture.py'
            script.write_text('#!/usr/bin/python3\nimport signal,time,os,pathlib\nsignal.signal(signal.SIGTERM,signal.SIG_IGN)\npathlib.Path(os.environ["PID_DIR"],"parent").write_text(str(os.getpid()))\nwhile True: time.sleep(1)\n')
            script.chmod(0o700)
            shell=m.cutover_dump_shell('a'*64).split(' pg_dump ',1)[0]+' '+m.shlex.quote(str(script))
            shell=shell.replace('-k 10 580 ','-k 0.3 0.3 ')
            process=subprocess.Popen(['/bin/sh','-eu','-c',shell],env={'PATH':'/usr/bin:/bin','PID_DIR':directory},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
            try:
                self.assertNotEqual(process.wait(timeout=5),0)
                pids=[int((root/name).read_text()) for name in ('parent',)]
                for pid in pids:
                    path=Path(f'/proc/{pid}/stat')
                    if path.exists():self.assertIn(path.read_text().rsplit(')',1)[1].split()[0],('Z','X'))
            finally:
                try:os.killpg(process.pid,signal.SIGKILL)
                except ProcessLookupError:pass
                process.wait(timeout=5)

    def test_cutover_lock_is_never_published_empty_and_retirement_survives_lost_ack(self):
        for fault in ['cutover-before-capsule','cutover-after-pending-marker','cutover-after-publish','cutover-before-retire','cutover-after-retire']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory(prefix='phub-cutover-lock-crash-') as directory:
                scenario=Scenario(directory,fault=fault,operation=cutover_backup_operation(),ledger=CUTOVER_LEDGER)
                with self.assertRaisesRegex(m.Stop,'CRASH'):scenario.invoke()
                lock=scenario.root/'standard/active'
                if lock.exists():self.assertTrue((lock/'backup-restore.json').is_file())
                scenario.fault=None
                result=scenario.invoke(reconcile=True)
                self.assertEqual(result['status'],'CUTOVER_PREPARATION_NOT_STARTED' if fault=='cutover-before-capsule' else 'CUTOVER_BACKUP_RECONCILED')
                self.assertFalse(lock.exists());self.assertFalse(scenario.created)


class SourceWitnessTests(unittest.TestCase):
    def test_local_git_proof_roundtrip_refuses_dirty_and_overridden_sources(self):
        import subprocess
        source_spec=importlib.util.spec_from_file_location('prepare',Path(__file__).with_name('prepare-timeweb-database-backup-source.py'))
        source=importlib.util.module_from_spec(source_spec);source_spec.loader.exec_module(source)
        with tempfile.TemporaryDirectory(prefix='phub-backup-source-') as directory:
            repo=Path(directory);(repo/'scripts').mkdir()
            helper=repo/'scripts/control-timeweb-database-backup.py';helper.write_bytes(Path(m.__file__).read_bytes())
            environment={**m.ENV,'GIT_AUTHOR_NAME':'Synthetic Test','GIT_AUTHOR_EMAIL':'synthetic@example.invalid','GIT_COMMITTER_NAME':'Synthetic Test','GIT_COMMITTER_EMAIL':'synthetic@example.invalid'}
            def git(args):
                result=subprocess.run(['/usr/bin/git','-C',str(repo),'-c','core.hooksPath=/dev/null',*args],env=environment,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=False)
                self.assertEqual(result.returncode,0)
                return result.stdout
            git(['init','--initial-branch=main']);git(['remote','add','origin','https://github.com/Z6v6e6r/lk2.git']);git(['add','scripts/control-timeweb-database-backup.py']);git(['commit','-m','synthetic fixture'])
            commit=git(['rev-parse','HEAD']).decode().strip()
            proof=source.prepare(repo,commit)
            self.assertEqual(proof['commit']['oid'],commit)
            self.assertEqual(proof['blob']['sha256'],m.digest(helper.read_bytes()))
            op={'toolCommit':commit,'toolProofSha256':m.digest(m.encoded(proof)),'toolFileSha256':proof['blob']['sha256']}
            m.verify_source_proof(proof,op,helper.read_bytes())
            with self.assertRaisesRegex(source.backup.Stop,'SOURCE_NOT_CLEAN'):source.prepare(repo,'f'*40)
            helper.write_bytes(helper.read_bytes()+b'changed')
            with self.assertRaisesRegex(source.backup.Stop,'SOURCE_NOT_CLEAN'):source.prepare(repo,commit)
            git(['restore','scripts/control-timeweb-database-backup.py'])
            (repo/'.git/info/grafts').write_text('synthetic ambiguity')
            with self.assertRaisesRegex(source.backup.Stop,'SOURCE_OBJECT_OVERRIDE'):source.prepare(repo,commit)

def disk_operation(post=False):
    if post:
        return {**v2_operation(), 'schema': m.DISK_POST_SCHEMA,
                'confirmation': 'BACKUP_RESTORE_API_WORKER_DISK_LUKS2_8158AC445C9F_KEEP_API_0D6078BE7A50'}
    op = {**OP, 'schema': m.DISK_PRE_SCHEMA, 'toolCommit': OP['controllerSha'],
          'controllerSourceCiRunId': '38060874880', 'expectedLedgerSha256': m.API_WORKER_PRE_LEDGER_SHA256,
          'confirmation': 'BACKUP_RESTORE_PRE99_DISK_LUKS2_KEEP_API_0D6078BE7A50'}
    return op


def disk_restore_row(plan, container='e'*64, state='running'):
    row = restore_row(container, plan['operationSha256'], 512*1024**2, state)
    row['Config'].update(Env=['PGDATA=/var/lib/postgresql/data/phub-restore','POSTGRES_USER=phub_restore','POSTGRES_DB=phub_restore','POSTGRES_HOST_AUTH_METHOD=trust'], Cmd=m.cutover_restore_command() if plan['schema']==m.CUTOVER_DISK_PLAN else ['postgres'], Entrypoint=['docker-entrypoint.sh'])
    row['HostConfig']['LogConfig'] = {'Type':'none','Config':{}}
    row['HostConfig']['Tmpfs'] = m.DISK_COMMON_TMPFS.copy()
    row['HostConfig']['Memory'] = row['HostConfig']['MemorySwap'] = m.DISK_MEMORY
    row['Mounts'] = [{'Type': 'bind', 'Source': plan['mount'], 'Destination': '/var/lib/postgresql/data', 'RW': True, 'Propagation': 'rprivate'}]
    if state != 'created':
        row['Mounts'] += [{'Type': 'tmpfs', 'Destination': key, 'RW': True} for key in m.DISK_COMMON_TMPFS]
    row['State'].update(Pid=221 if state == 'running' else 0, StartedAt='2026-10-10T15:25:00.000Z')
    return row


class DiskPureTests(unittest.TestCase):
    def plan(self):
        op = disk_operation()
        return m.disk_plan(op, m.encoded(op), m.disk_sizing(1024**3, 8*1024**3, 30*1024**3))

    def mapper_readback(self, keysize='512 [bits]', status_changes=None, uuid=None, dm_uuid=None):
        plan=self.plan();loop='/dev/loop7';major,minor=253,2
        fields={'type':'LUKS2','cipher':'aes-xts-plain64','keysize':keysize,'device':loop,'mode':'read/write'}
        fields.update(status_changes or {})
        status=''.join('  '+key+': '+value+'\n' for key,value in fields.items()).encode()
        expected_uuid='CRYPT-LUKS2-'+plan['luksUuid'].replace('-','')+'-'+plan['mapperName']
        def tool(name,args,code,**kwargs):
            if name=='crypt' and args==['status',plan['mapperName']]:return status
            if name=='crypt' and args==['luksUUID',loop]:return ((uuid or plan['luksUuid'])+'\n').encode()
            if name=='dmsetup' and args==['info','--columns','--noheadings','--separator',':','--options','name,major,minor,uuid',plan['mapperName']]:
                return (plan['mapperName']+':'+str(major)+':'+str(minor)+':'+(dm_uuid or expected_uuid)+'\n').encode()
            raise AssertionError('unexpected mapper read command')
        block=SimpleNamespace(st_mode=stat.S_IFBLK|0o600,st_rdev=os.makedev(major,minor))
        with patch.object(m.os.path,'lexists',return_value=True),patch.object(m.os,'stat',return_value=block),patch.object(m,'disk_tool',side_effect=tool):
            return m.disk_mapper(plan,loop)

    def test_mapper_accepts_legacy_and_bracketed_cryptsetup_bit_units(self):
        for keysize in ['512 bits','512 [bits]']:
            with self.subTest(keysize=keysize):
                result=self.mapper_readback(keysize)
                self.assertEqual(result['device'],253)
                self.assertEqual(result['minor'],2)
                self.assertEqual(result['uuid'],'CRYPT-LUKS2-'+self.plan()['luksUuid'].replace('-','')+'-'+self.plan()['mapperName'])

    def test_mapper_rejects_wrong_sizes_units_and_extra_status_content(self):
        for keysize in ['256 bits','1024 [bits]','512 bytes','512 [bytes]','512bits','512 [bits] trailing','']:
            with self.subTest(keysize=keysize),self.assertRaisesRegex(m.Stop,'DISK_MAPPER_CUSTODY'):
                self.mapper_readback(keysize)

    def test_mapper_unit_compatibility_preserves_device_cipher_mode_and_uuid_checks(self):
        for change in [{'type':'LUKS1'},{'cipher':'aes-cbc-essiv:sha256'},{'device':'/dev/loop8'},{'mode':'readonly'}]:
            with self.subTest(change=change),self.assertRaisesRegex(m.Stop,'DISK_MAPPER_CUSTODY'):
                self.mapper_readback(status_changes=change)
        for changes in [{'uuid':'00000000-0000-0000-0000-000000000000'},{'dm_uuid':'CRYPT-LUKS2-foreign-device'}]:
            with self.subTest(changes=changes),self.assertRaisesRegex(m.Stop,'DISK_MAPPER_ID'):
                self.mapper_readback(**changes)

    def test_closed_pre_and_post_disk_schemas_bind_actual_ledger_and_distinct_authority(self):
        for post in (False, True):
            op = disk_operation(post)
            m.validate_operation(op, NOW, '2'*64)
            for key, value in [('expectedLedgerSha256', 'f'*64), ('confirmation', OP['confirmation']),
                               ('controllerSourceCiRunId', '0'), ('toolCommit', 'f'*40)]:
                bad = copy.deepcopy(op); bad[key] = value
                with self.subTest(post=post,key=key), self.assertRaises(m.Stop):
                    m.validate_operation(bad, NOW, '2'*64)
            bad = copy.deepcopy(op); bad['mountPath'] = '/live/pgdata'
            with self.assertRaises(m.Stop):m.validate_operation(bad, NOW, '2'*64)
        bad = disk_operation();bad['releaseId'] = OP['controllerSha']+'-1-1'
        with self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)

    def test_disk_fields_cannot_widen_existing_tmpfs_modes(self):
        for op in (OP, v2_operation()):
            bad = copy.deepcopy(op);bad['restoreStorage'] = 'disk'
            with self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)
            self.assertFalse(m.is_disk_operation(op))

    def test_disk_capacity_two_stage_allows_current_ram_but_preserves_full_data_and_reserve(self):
        db = 7021263895
        first = m.disk_sizing(db, 9348202496, 34485190656)
        self.assertEqual(first['restoreDataBytes'],21332227141)
        self.assertGreater(first['imageBytes'],first['restoreDataBytes'])
        self.assertEqual(first['imageBytes']%(4*1024**2),0)
        with self.assertRaises(m.Stop):m.capacity(db,9348202496,34485190656)
        self.assertEqual(m.disk_sizing(db,9348202496,34485190656,True),first)
        for args in [(db,m.DISK_MEMORY+2*1024**3-1,10**12),(db,10**12,first['dumpLimitBytes']+m.DISK_HEADROOM-1),
                     (0,10**12,10**12),(True,10**12,10**12)]:
            with self.subTest(args=args),self.assertRaises(m.Stop):m.disk_sizing(*args)
        with self.assertRaises(m.Stop):m.disk_sizing(db,10**12,first['imageBytes']+m.DISK_HEADROOM-1,True)

    def test_names_paths_uuid_and_sizes_derive_from_operation_bytes_not_operator_paths(self):
        p=self.plan();other=m.disk_plan(disk_operation(),m.encoded({**disk_operation(),'expiresAt':'2026-10-10T16:01:00.000Z'}),
                                       m.disk_sizing(1024**3,8*1024**3,30*1024**3))
        self.assertEqual(p['canonical'],str(m.ROOT/'backups'/(OP['releaseId']+'-web')))
        self.assertNotEqual(p['work'],other['work']);self.assertNotEqual(p['luksUuid'],other['luksUuid'])
        self.assertNotEqual(p['filesystemUuid'],p['luksUuid'])
        self.assertTrue(p['work'].endswith(p['operationSha256']))

    def test_disk_container_has_only_operation_storage_fixed_memory_and_two_tmpfs(self):
        p=self.plan();args=m.disk_container_args(p)
        self.assertEqual(args.count('--mount'),1);self.assertEqual(args.count('--tmpfs'),2)
        self.assertEqual(args[args.index('--memory')+1],str(m.DISK_MEMORY))
        self.assertEqual(args[args.index('--memory-swap')+1],str(m.DISK_MEMORY))
        self.assertIn('type=bind,src='+p['mount']+',dst=/var/lib/postgresql/data,bind-propagation=rprivate',args)
        for forbidden in ['--privileged','--volume','--device','--env-file','--publish','--rm']:self.assertNotIn(forbidden,args)
        with patch.object(m,'disk_expected_environment',return_value=disk_restore_row(p)['Config']['Env']):
            for state in ['created','running','exited']:m.validate_disk_container(disk_restore_row(p,state=state),p)

    def test_disk_container_rejects_all_containment_drift_and_extra_mounts(self):
        p=self.plan();row=disk_restore_row(p)
        changes={'NetworkMode':'host','ReadonlyRootfs':False,'Privileged':True,'AutoRemove':True,
                 'CapAdd':['SYS_ADMIN'],'CapDrop':[],'SecurityOpt':[],'PidsLimit':0,'Memory':0,'MemorySwap':-1,
                 'NanoCpus':0,'PublishAllPorts':True,'Links':['other'],'Devices':[{}],'DeviceRequests':[{}],
                 'VolumesFrom':['other'],'PidMode':'host','IpcMode':'host','Binds':['/live:/var/lib/postgresql/data'],
                 'Tmpfs':{},'PortBindings':{'5432/tcp':[]},'LogConfig':{'Type':'json-file','Config':{}}}
        for key,val in changes.items():
            bad=copy.deepcopy(row);bad['HostConfig'][key]=val
            with self.subTest(key=key),patch.object(m,'disk_expected_environment',return_value=row['Config']['Env']),self.assertRaises(m.Stop):m.validate_disk_container(bad,p)
        for key,val in [('Source','/live/pgdata'),('Propagation','rshared'),('RW',False),('Type','volume')]:
            bad=copy.deepcopy(row);bad['Mounts'][0][key]=val
            with self.subTest(key=key),patch.object(m,'disk_expected_environment',return_value=row['Config']['Env']),self.assertRaises(m.Stop):m.validate_disk_container(bad,p)
        for extra in [copy.deepcopy(row['Mounts'][0]),{'Type':'bind','Source':'/etc','Destination':'/etc','RW':False}]:
            bad=copy.deepcopy(row);bad['Mounts'].append(extra)
            with patch.object(m,'disk_expected_environment',return_value=row['Config']['Env']),self.assertRaises(m.Stop):m.validate_disk_container(bad,p)

    def test_mountinfo_parser_and_match_reject_shared_nested_wrong_device_root_and_options(self):
        raw='42 1 253:7 / /private/pgdata rw,nosuid,nodev,noexec,noatime - ext4 /dev/mapper/owned rw\n'
        rows=m.mountinfo_records(raw);mapper={'device':253,'minor':7}
        self.assertEqual(m.mountinfo_match(rows,'/private/pgdata',mapper,'/dev/mapper/owned')['id'],'42')
        escaped=m.mountinfo_records(raw.replace('/private/pgdata','/private/has\\040space'))
        self.assertEqual(escaped[0]['target'],'/private/has space')
        for bad in [raw.replace('253:7','253:8'),raw.replace(' / /private',' /other /private'),
                    raw.replace('noexec,',''),raw.replace(' - ext4',' shared:4 - ext4'),
                    raw+'43 42 253:7 / /private/pgdata/nested rw - ext4 /dev/mapper/owned rw\n']:
            with self.subTest(raw=bad),self.assertRaises(m.Stop):m.mountinfo_match(m.mountinfo_records(bad),'/private/pgdata',mapper,'/dev/mapper/owned')
        with self.assertRaises(m.Stop):m.mountinfo_records(raw.replace('/private/pgdata','/private/\\q'))

    def test_journal_is_append_only_and_detects_missing_reordered_or_mutated_events(self):
        with tempfile.TemporaryDirectory(prefix='phub-disk-journal-') as directory:
            with patch.object(m,'secure',side_effect=lambda p,*a:Path(p).lstat()),patch.object(m,'read_secure',side_effect=lambda p,*a:Path(p).read_bytes()),patch.object(m,'rename_noreplace',side_effect=lambda a,b:os.rename(a,b)):
                j=m.DiskJournal(directory,'a'*64);j.add('PREPARED');j.add('LOCKED',identity={'ino':1})
                self.assertEqual(m.DiskJournal(directory,'a'*64).find('LOCKED'),{'identity':{'ino':1}})
                p=Path(directory)/'disk-event-0001.json';raw=p.read_bytes();value=json.loads(raw);value['previousSha256']='f'*64;p.write_bytes(m.encoded(value))
                with self.assertRaises(m.Stop):m.DiskJournal(directory,'a'*64)
                p.write_bytes(raw);(Path(directory)/'disk-event-0000.json').unlink()
                with self.assertRaises(m.Stop):m.DiskJournal(directory,'a'*64)

    def test_image_requires_preexisting_inode_proof_exact_allocation_and_no_replacement(self):
        p=self.plan();info=SimpleNamespace(st_dev=1,st_ino=2,st_uid=0,st_gid=0,st_mode=stat.S_IFREG|0o600,st_nlink=1,
                                         st_size=p['imageBytes'],st_blocks=p['imageBytes']//512)
        journal=SimpleNamespace(find=lambda phase:{'identity':m.storage_identity(info)})
        with patch.object(m.os.path,'lexists',return_value=True),patch.object(m,'secure',return_value=info):
            m.disk_image(p,journal)
            info.st_blocks=0
            with self.assertRaisesRegex(m.Stop,'SPARSE'):m.disk_image(p,journal)
            info.st_blocks=p['imageBytes']//512;expected=m.storage_identity(info);info.st_ino=3
            with self.assertRaises(m.Stop):m.disk_image(p,SimpleNamespace(find=lambda phase:{'identity':expected}))
        with patch.object(m.os.path,'lexists',return_value=True):
            with self.assertRaises(m.Stop):m.disk_image(p,SimpleNamespace(find=lambda phase:None))

    def test_ephemeral_key_prerequisites_are_not_required_for_abort_cleanup(self):
        fake=SimpleNamespace(st_mode=stat.S_IFREG|0o755)
        with patch.object(m.sys,'platform','linux'), patch.object(m.os,'uname',return_value=SimpleNamespace(machine='x86_64')), \
             patch.object(m,'secure',return_value=fake) as custody, patch.object(m.Path,'is_dir',return_value=True), \
             patch.object(m.Path,'exists',return_value=True), patch.object(m.Path,'read_text',return_value='nodev ext4'), \
             patch.object(m.resource,'setrlimit'), patch('ctypes.CDLL',return_value=SimpleNamespace(renameat2=lambda:None)), \
             patch.object(m,'disk_tool',side_effect=AssertionError('create-only command')):
            m.disk_prerequisites(cleanup=True)
        self.assertNotIn(m.DISK_TOOLS['mkfs'],[v.args[0]for v in custody.call_args_list])
        self.assertNotIn(m.DISK_TOOLS['mount'],[v.args[0]for v in custody.call_args_list])

    def test_cleanup_requires_atomic_publication_primitive_but_not_key_custody(self):
        fake=SimpleNamespace(st_mode=stat.S_IFREG|0o755)
        with patch.object(m.sys,'platform','linux'), patch.object(m.os,'uname',return_value=SimpleNamespace(machine='x86_64')), \
             patch.object(m,'secure',return_value=fake), patch.object(m.Path,'is_dir',return_value=True), \
             patch.object(m.Path,'exists',return_value=True), patch.object(m.Path,'read_text',return_value='nodev ext4'), \
             patch.object(m.resource,'setrlimit'), patch('ctypes.CDLL',return_value=SimpleNamespace()):
            with self.assertRaisesRegex(m.Stop,'DISK_NOREPLACE_UNAVAILABLE'):m.disk_prerequisites(cleanup=True)

    def test_docker_namespace_is_proven_before_any_database_writer(self):
        fake_stat='44 (dockerd) '+ ' '.join(['S']+['0']*18+['123'])
        with patch.object(m,'secure'),patch.object(m,'command',return_value=b'44\n'), \
             patch.object(m.Path,'read_text',return_value=fake_stat),patch.object(m.os,'readlink',return_value='/usr/bin/dockerd'), \
             patch.object(m.os,'stat',return_value=SimpleNamespace(st_ino=11)):
            self.assertEqual(m.disk_daemon_namespace(),{'pid':44,'startTicks':'123','namespace':11})
        with patch.object(m,'secure'),patch.object(m,'command',return_value=b'44\n'), \
             patch.object(m.Path,'read_text',return_value=fake_stat),patch.object(m.os,'readlink',return_value='/usr/bin/dockerd'), \
             patch.object(m.os,'stat',side_effect=lambda p:SimpleNamespace(st_ino=12 if p=='/proc/44/ns/mnt' else 11)):
            with self.assertRaisesRegex(m.Stop,'DISK_DAEMON_NAMESPACE'):m.disk_daemon_namespace()

    def test_atomic_journal_partial_temporary_write_is_never_a_committed_event(self):
        with tempfile.TemporaryDirectory(prefix='phub-disk-atomic-journal-') as directory:
            work=Path(directory)
            def partial(path,data):
                Path(path).write_bytes(data[:17])
                raise m.Stop('SYNTHETIC_PARTIAL_WRITE')
            with patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()),patch.object(m,'read_secure',side_effect=lambda p,*a:Path(p).read_bytes()), \
                 patch.object(m,'rename_noreplace',side_effect=lambda a,b:os.rename(a,b)):
                j=m.DiskJournal(work,'a'*64)
                with patch.object(m,'exclusive',side_effect=partial):
                    with self.assertRaises(m.Stop):j.add('PREPARED')
                self.assertFalse((work/'disk-event-0000.json').exists())
                self.assertEqual(m.DiskJournal(work,'a'*64).events,[])
                self.assertEqual(len(list(work.glob('.disk-write-*.tmp'))),1)
                m.DiskJournal(work,'a'*64).add('PREPARED')
                self.assertEqual(len(m.DiskJournal(work,'a'*64).events),1)

    def test_same_operation_mutators_are_serialized_and_lock_is_never_deleted(self):
        with tempfile.TemporaryDirectory(prefix='phub-disk-process-lock-') as directory:
            root=Path(directory);(root/'standard').mkdir()
            with patch.object(m,'ROOT',root),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()),patch.object(m,'secure_info'):
                with m.disk_mutation_lock():
                    with self.assertRaisesRegex(m.Stop,'DISK_PROCESS_BUSY'):
                        with m.disk_mutation_lock():self.fail('parallel mutator entered')
                with m.disk_mutation_lock():pass
                self.assertTrue((root/'standard/database-backup-disk-process.lock').exists())

    def test_fixed_environment_and_command_cannot_be_replaced_in_a_lost_ack_container(self):
        p=self.plan();row=disk_restore_row(p)
        with patch.object(m,'disk_expected_environment',return_value=row['Config']['Env']):
            for key,val in [('Cmd',['sh','-c','foreign']),('Entrypoint',['sh']),('Env',row['Config']['Env']+['LD_PRELOAD=/foreign']),
                            ('Labels',{**row['Config']['Labels'],'foreign':'label'})]:
                bad=copy.deepcopy(row);bad['Config'][key]=val
                with self.subTest(key=key),self.assertRaises(m.Stop):m.validate_disk_container(bad,p)



class DiskScenario(Scenario):
    """Only Linux/Docker primitives are simulated; capsule/journal/publish/lock I/O is real."""
    def __init__(self,directory,post=False,fault=None):
        super().__init__(directory,None,disk_operation(post),API_WORKER_LEDGER if post else API_WORKER_LEDGER[:-3])
        self.fault=fault;self.loop=None;self.mapper=None;self.mounted=False;self.stopped=False
        with patch.object(m,'ROOT',self.root):
            self.plan=m.disk_plan(self.op,m.encoded(self.op),m.disk_sizing(1024,10**12,50*1024**3))
        self.secret=b'SYNTHETIC_EPHEMERAL_KEY_CANARY_'*2+b'!!!!!!'
        self.secret=self.secret[:64].ljust(64,b'!')

    def trip(self,code,after=False):
        if self.fault==('after:'if after else 'before:')+code:raise m.Stop(code+'_UNCERTAIN')

    def docker(self,args,code='DOCKER_READ',**kwargs):
        self.trip(code)
        if args[0]=='inspect' and args[-1]==self.container:
            self.calls.append(['/usr/bin/docker']+args)
            state='running'if self.running else 'exited'if self.stopped else 'created'
            result=m.encoded(disk_restore_row(self.plan,self.container,state))
        else:
            saved=self.fault;self.fault=None
            try:result=super().docker(args,code,**kwargs)
            finally:self.fault=saved
            if args[0]=='stop':self.stopped=True
        self.trip(code,True)
        return result

    def tool(self,name,args,code,**kwargs):
        self.calls.append([m.DISK_TOOLS[name],*args]);self.trip(code)
        result=b''
        if name=='loop':
            if '--json' in args:
                rows=[]
                if self.loop:
                    info=Path(self.plan['image']).lstat()
                    rows=[{'name':self.loop,'back-file':self.plan['image'],'back-ino':info.st_ino,
                           'back-maj:min':f'{os.major(info.st_dev)}:{os.minor(info.st_dev)}','offset':0,
                           'sizelimit':self.plan['imageBytes'],'ro':False,'autoclear':False}]
                result=m.encoded({'loopdevices':rows})
            elif '--detach' in args:self.loop=None
            else:self.loop='/dev/loop7';result=(self.loop+'\n').encode()
        elif name=='crypt':
            if args[0]=='luksUUID':result=(self.plan['luksUuid']+'\n').encode()
            elif args[0]=='open':self.mapper={'device':253,'minor':7,'uuid':'synthetic-owned-mapper'}
            elif args[0]=='close':self.mapper=None
            if args[0] in ('open','luksFormat'):
                assert kwargs['input_data']==self.secret
                assert all(self.secret not in v.encode() for v in args)
                assert self.secret not in m.encoded(kwargs.get('environment',m.ENV))
        elif name=='blkid':result=(self.plan['filesystemUuid']+'\n').encode()
        elif name=='mount':self.mounted=True
        elif name=='umount':self.mounted=False;Path(self.plan['mount']).chmod(0o700)
        elif name=='mkfs':
            assert kwargs['environment']['MKE2FS_CONFIG']=='/dev/null'
        else:raise AssertionError((name,args,code))
        self.trip(code,True);return result

    def mapper_read(self,plan,loop,optional=False):
        if not self.mapper:m.need(optional,'DISK_MAPPER_MISSING')
        if self.mapper:m.need(loop==self.loop,'DISK_MAPPER_CUSTODY')
        return self.mapper

    def mount_read(self,plan,mapper,optional=False,complete=True):
        if not self.mounted:m.need(optional,'DISK_MOUNT_MISSING');return None
        m.need(mapper==self.mapper and self.mapper is not None,'DISK_MOUNT_CUSTODY')
        info=Path(self.plan['mount']).lstat()
        return {k:v for k,v in m.storage_identity(info).items()if k!='nlink'}

    def kernel(self,plan,mapper,row):
        m.need(row['State']['Status']=='running','DISK_RESTORE_RUNNING')
        return {'hostNamespace':11,'containerNamespace':12,'pid':row['State']['Pid'],'startedAt':row['State']['StartedAt'],
                'hostMount':{'target':plan['mount']},'containerMount':{'target':'/var/lib/postgresql/data'}}

    def journal(self):
        with patch.object(m,'read_secure',side_effect=lambda p,*a:Path(p).read_bytes()):
            return m.DiskJournal(self.plan['work'],self.plan['operationSha256'])

    def invoke(self,reconcile=False):
        from contextlib import ExitStack
        original_statvfs=os.statvfs
        original_urandom=os.urandom
        original_add=m.DiskJournal.add
        def fs(path):
            if str(path)==self.plan['mount']:return SimpleNamespace(f_bavail=self.plan['restoreDataBytes'],f_frsize=1,f_blocks=self.plan['restoreDataBytes'])
            return SimpleNamespace(f_bavail=50*1024**3,f_frsize=1,f_blocks=50*1024**3)
        def secure(path,*args,**kwargs):
            value=Path(path).lstat()
            if str(path)==self.plan['image']:
                result=SimpleNamespace(**{k:getattr(value,k)for k in dir(value)if k.startswith('st_')})
                result.st_blocks=value.st_size//512
                return result
            return value
        def phase(journal,phase,**metadata):
            self.trip('PHASE_'+phase)
            result=original_add(journal,phase,**metadata)
            self.trip('PHASE_'+phase,True);return result
        with ExitStack()as stack:
            for name,val in [('ROOT',self.root),('REQUEST',self.request),('LOCK',self.root/'standard/active')]:stack.enter_context(patch.object(m,name,val))
            for name,fn in [('secure',secure),('read_secure',self.read),('docker',self.docker),('command',self.command),('tool_custody',lambda op:b'validated-installation'),
                            ('v2_migration_proof',lambda *a:getattr(self,'preimage',None)),('disk_prerequisites',lambda **kwargs:None),('disk_private_parent',lambda p:None),
                            ('disk_daemon_namespace',lambda:{'pid':44,'startTicks':'123','namespace':11}),
                            ('disk_expected_environment',lambda:disk_restore_row(self.plan)['Config']['Env']),
                            ('disk_memory_available',lambda:10**12),('disk_tool',self.tool),('disk_mapper',self.mapper_read),('disk_mount',self.mount_read),
                            ('disk_kernel_mount_proof',self.kernel)]:stack.enter_context(patch.object(m,name,side_effect=fn))
            stack.enter_context(patch.object(m.time,'time',return_value=NOW))
            stack.enter_context(patch.object(m.os,'statvfs',side_effect=fs))
            stack.enter_context(patch.object(m.os,'posix_fallocate',side_effect=lambda fd,offset,size:os.ftruncate(fd,size),create=True))
            stack.enter_context(patch.object(m.os,'urandom',side_effect=lambda size:self.secret if size==64 else original_urandom(size)))
            stack.enter_context(patch.object(m,'rename_noreplace',side_effect=lambda source,dest:os.rename(source,dest)))
            stack.enter_context(patch.object(m.DiskJournal,'add',new=phase))
            # Only the actual Linux mapper path is virtual in this mock.
            original_lexists=m.os.path.lexists
            stack.enter_context(patch.object(m.os.path,'lexists',side_effect=lambda p:bool(self.mapper)if str(p)==self.plan['mapperPath'] else original_lexists(p)))
            return m.reconcile_disk(copy.deepcopy(self.op),m.encoded(self.op),'2'*64)if reconcile else m.execute(copy.deepcopy(self.op),m.encoded(self.op),'2'*64)


class CutoverDiskScenario(DiskScenario):
    def __init__(self,directory,fault=None,schedule=False):
        if schedule:
            op=schedule_backup_operation()
            op.update(schema=m.SCHEDULE_DISK_SCHEMA,
                      confirmation='BACKUP_RESTORE_SCHEDULE_DISK_'+op['controllerSha'][:12].upper()+'_KEEP_API_0A4D640965E9',
                      expectedLedgerSha256=m.digest(m.encoded(CUTOVER_LEDGER)))
        else:
            op=cutover_backup_operation()
            op.update(schema=m.CUTOVER_DISK_SCHEMA,confirmation='BACKUP_RESTORE_BOUNDED_DISK_BETA122_'+op['candidateSha'][:12].upper()+'_FROM_LK2_BETA_759083E37B40')
        Scenario.__init__(self,directory,None,op,CUTOVER_LEDGER)
        if schedule:
            self.op['predecessorAttestationSha256']=self.op['expectedBoundarySha256']
            self.request.write_bytes(m.encoded(self.op))
            with patch.object(m,'SCHEDULE_LEDGER_SHA256',self.op['expectedLedgerSha256']):
                m.validate_operation(self.op,NOW,'2'*64)
        self.fault=fault;self.loop=None;self.mapper=None;self.mounted=False;self.stopped=False
        with patch.object(m,'ROOT',self.root):
            self.plan=m.disk_plan(self.op,m.encoded(self.op),m.cutover_disk_sizing(1024,10**12,50*1024**3,schedule=schedule))
        self.secret=b'!'*64

    def docker(self,args,code='DOCKER_READ',**kwargs):
        if code=='CUTOVER_SOURCE_ACTIVITY':
            self.calls.append(['/usr/bin/docker']+args)
            return b'1' if self.fault=='source-active' else b'0'
        if code=='CUTOVER_RESTORE_SETTINGS':return m.encoded(['minimal','0','0','off','on','on','on'])
        if code=='CUTOVER_RESTORED_ACCOUNTS' and self.fault=='restore-accounts-mismatch':return m.encoded(['c'*32,'d'*32])
        return super().docker(args,code,**kwargs)

    def invoke(self,reconcile=False):
        from contextlib import contextmanager
        @contextmanager
        def snapshot(op,sha):
            accounts=m.digest(m.encoded(['a'*32,'b'*32]))
            witness={'schema':'PHUB_TIMEWEB_CUTOVER_SNAPSHOT_WITNESS_V1','operationSha256':sha,
                     'sourcePostgres':op['expectedPostgres'],'capturedAt':m.now_iso(),
                     'snapshotIdSha256':'a'*64,'databaseTarget':op['expectedDatabaseTarget'],
                     'ledgerSha256':op['expectedLedgerSha256'],'accountsSha256':accounts}
            if m.is_app_only_checkpoint(op):
                witness.update(schemaSha256=op['expectedSchemaSha256'],securitySha256=op['expectedSecuritySha256'],securityCatalogSha256='d'*64)
            yield {'token':'00000001-00000002-1','ledger':m.encoded(CUTOVER_LEDGER),
                   'accountsSha256':accounts,'witness':witness,'securityCatalog':{}}
        def blocking(args,code,**kwargs):
            self.trip(code)
            if code=='DUMP':
                self.calls.append(['/usr/bin/docker']+args)
                assert '--compress=zstd:level=3' in args[-1] and '--snapshot=' in args[-1]
                assert '--serializable-deferrable' not in args[-1]
                kwargs['stdout'].write(b'PGDMP synthetic bounded fixture')
            else:self.docker(args,code,**kwargs)
            self.trip(code,True)
        with patch.object(m,'cutover_source_snapshot',side_effect=snapshot),patch.object(m,'cutover_blocking_docker',side_effect=blocking),patch.object(m,'cutover_allocate',side_effect=lambda fd,size:os.ftruncate(fd,size)):
            return super().invoke(reconcile)


class FreshDumpScenario(CutoverDiskScenario):
    def __init__(self,directory,fault=None):
        super().__init__(directory,fault)
        self.clockAt='2026-11-15T20:10:00.000Z'
        self.op.update(schema=m.FRESH_SCHEMA,predecessorRuntimeSha256='a'*64,expiresAt='2026-11-15T21:00:00.000Z',
                       confirmation='FRESH_DUMP_PRIOR_RESTORE_BETA122_'+self.op['candidateSha'][:12].upper()+'_KEEP_DATA_AND_ACCOUNTS',
                       priorRestore={'releaseId':'857b6bd5af828319caa557f0304ec06f3580c4ed-43708464531-1',
                        'operationSha256':'06e07622c3e1a819a279c19311fedaa50c0bee7dad15600e53f4ced28f29a310',
                        'receiptSha256':'dd8db10375e2883e27390a676b69ec4a5c5893bdd7de689a029870ae4d929a3a',
                        'toolFileSha256':'81fc9dd660d6206939b8d8384ba3a032b75691e67b5a73d6670c940ce656e519',
                        'abortOperationSha256':'a72aaf2374907da77f7b3e853b602280be3927681ad92efe0bb85b2c24f49d5f',
                        **{k:'a'*64 for k in ['terminalSha256','dumpSha256','witnessSha256','abortMarkerSha256','legacyReleaseEnvSha256','legacyAttestationSha256']}})
        self.op['ownerRestoreDecision']={'schema':'PHUB_TIMEWEB_OWNER_PROCEDURE_DECISION_V1',
           'authority':'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1','scope':'REPEAT_PHYSICAL_RESTORE_ONLY',
           'status':'NOT_REPEATED_PRIOR_FULL_RESTORE_VERIFIED','messageSha256':m.digest(m.RESTORE_OWNER_MESSAGE.encode()),
           'scopeSha256':m.fresh_owner_scope(self.op),
           'reference':'codex-thread:00000000-0000-4000-8000-000000000000/message:00000000-0000-4000-8000-000000000001',
           'receivedAt':'2026-11-15T15:00:00.000Z'}
        self.request.write_bytes(m.encoded(self.op))
        with patch.object(m,'ROOT',self.root):self.plan=m.fresh_plan(self.op,m.encoded(self.op),1024)
        self.prior={**self.op['priorRestore'],'schema':'PHUB_TIMEWEB_EXACT_PRIOR_RESTORE_REFERENCE_V1',
                    'completedAt':'2026-11-15T14:15:58.688Z','terminalAt':'2026-11-15T14:16:03.044Z',
                    'laterPreparationAbortAt':'2026-11-15T14:37:32.106Z','databaseTarget':self.op['expectedDatabaseTarget'],
                    'ledgerSha256':self.op['expectedLedgerSha256'],'postgresImage':m.PG_IMAGE,
                    'predecessorAttestationSha256':self.op['predecessorAttestationSha256']}

    def docker(self,args,code='DOCKER_READ',**kwargs):
        if code=='CUTOVER_SOURCE_ACTIVITY':
            self.calls.append(['/usr/bin/docker']+args)
            return b'1' if self.fault=='source-active' else b'0'
        return Scenario.docker(self,args,code,**kwargs)

    def invoke(self,reconcile=False,attest=False):
        from contextlib import contextmanager
        @contextmanager
        def snapshot(op,sha):
            accounts=m.digest(m.encoded(['a'*32,'b'*32]))
            witness={'schema':'PHUB_TIMEWEB_CUTOVER_SNAPSHOT_WITNESS_V1','operationSha256':sha,
                'sourcePostgres':op['expectedPostgres'],'capturedAt':m.now_iso(),'snapshotIdSha256':'a'*64,
                'databaseTarget':op['expectedDatabaseTarget'],'ledgerSha256':op['expectedLedgerSha256'],'accountsSha256':accounts}
            if m.is_app_only_fresh(op):
                witness.update(schemaSha256=op['expectedSchemaSha256'],securitySha256=op['expectedSecuritySha256'],securityCatalogSha256='d'*64)
            yield {'token':'00000001-00000002-1','witness':witness,'accountsSha256':accounts}
        def blocking(args,code,**kwargs):
            self.calls.append(['/usr/bin/docker']+args);self.trip(code)
            if code=='DUMP':kwargs['stdout'].write(b'PGDMP complete synthetic snapshot')
            elif code=='FRESH_DUMP_TOC':
                assert args==['exec','-i',self.op['expectedPostgres']['id'],'pg_restore','--list']
                assert kwargs['stdin'].read()==b'PGDMP complete synthetic snapshot'
            else:raise AssertionError('unexpected write '+str(args))
            self.trip(code,True)
        def clock():
            if self.fault=='terminal-expiry' and (Path(self.plan['publication'])/'database-backup-receipt.json').exists():return '2026-11-15T21:01:00.000Z'
            return self.clockAt
        original_add=m.DiskJournal.add
        def phase(journal,phase,**metadata):
            self.trip('PHASE_'+phase);result=original_add(journal,phase,**metadata);self.trip('PHASE_'+phase,True);return result
        with ExitStack() as stack:
            for name,val in [('ROOT',self.root),('REQUEST',self.request),('LOCK',self.root/'standard/active')]:stack.enter_context(patch.object(m,name,val))
            for name,fn in [('secure',lambda p,*a,**kw:Path(p).lstat()),('read_secure',self.read),('docker',self.docker),('command',self.command),
                            ('tool_custody',lambda op:b'validated-installation'),('v2_migration_proof',lambda *a:None),
                            ('disk_daemon_namespace',lambda:{'pid':44,'startTicks':'123','namespace':11}),('disk_daemon_guard',lambda j:None),
                            ('disk_free',lambda:50*1024**3),('validate_prior_restore',lambda op:self.prior),
                            ('attest_app_only_source',lambda op:self.trip('APP_ONLY_SCOPE')),
                            ('validate_app_only_checkpoint',lambda op,as_of=None:self.prior),
                            ('cutover_source_snapshot',snapshot),('cutover_blocking_docker',blocking),
                            ('rename_noreplace',lambda src,dst:os.rename(src,dst)),('now_iso',clock)]:
                stack.enter_context(patch.object(m,name,side_effect=fn))
            stack.enter_context(patch.object(m.time,'time',return_value=m.utc(self.clockAt)))
            stack.enter_context(patch.object(m.DiskJournal,'add',new=phase))
            return m.fresh_dump(copy.deepcopy(self.op),m.encoded(self.op),self.op['toolFileSha256'],reconcile=reconcile,attest=attest)


def app_only_operation(base, checkpoint=False):
    op=copy.deepcopy(base)
    for key in ('ownerRestoreDecision','predecessorRuntimeSha256'):
        op.pop(key,None)
    digest='a'*64
    revision='f'*40
    for name in ('api','web'):
        op['expected'+name.capitalize()]={
            **op['expectedApi'], 'revision':revision, 'releaseId':revision+'-123-1',
            'image':'ghcr.io/z6v6e6r/phub-'+name+'@sha256:'+digest,'imageId':'sha256:'+digest}
    op.update(schema=m.APP_ONLY_RESTORE_SCHEMA if checkpoint else m.APP_ONLY_FRESH_SCHEMA,
              expectedSchemaSha256='b'*64,expectedSecuritySha256='c'*64,
              predecessorAttestationSha256=op['expectedBoundarySha256'])
    if checkpoint:
        op.pop('priorRestore',None)
    else:
        op['priorRestore']={'releaseId':'e'*40+'-123-1','operationSha256':'a'*64,
                            'receiptSha256':'b'*64,'terminalSha256':'c'*64}
    op['confirmation']=m.app_only_backup_confirmation(op)
    return op


class AppOnlyBackupTests(unittest.TestCase):
    def bind(self, scenario, checkpoint=False):
        scenario.op=app_only_operation(scenario.op,checkpoint=checkpoint)
        scenario.runtime_api=copy.deepcopy(scenario.op['expectedApi'])
        boundary=[scenario.service_row(i==scenario.runtime_api['id'])
                  for i in sorted([scenario.runtime_api['id'],scenario.runtime_pg['id']])]
        scenario.op['expectedBoundarySha256']=m.digest(m.encoded(boundary))
        scenario.op['predecessorAttestationSha256']=scenario.op['expectedBoundarySha256']
        if not checkpoint:scenario.prior.update(scenario.op['priorRestore'],restoredSecurityCatalogSha256='d'*64)
        scenario.request.write_bytes(m.encoded(scenario.op))
        with patch.object(m,'ROOT',scenario.root):
            raw=m.encoded(scenario.op)
            scenario.plan=(m.disk_plan(scenario.op,raw,m.cutover_disk_sizing(1024,10**12,50*1024**3,schedule=True))
                           if checkpoint else m.fresh_plan(scenario.op,raw,1024))
        return scenario

    def scenario(self, directory, fault=None):
        return self.bind(FreshDumpScenario(directory,fault))

    def test_scope_is_distinct_and_has_no_waiver_field(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario=self.scenario(directory)
            op=scenario.op
            now=m.utc(scenario.clockAt)
            m.validate_operation(op,now,op['toolFileSha256'])
            self.assertEqual(m.operation_mode(op),('api-web',op['releaseId']))
            full=app_only_operation(op,checkpoint=True)
            m.validate_operation(full,now,full['toolFileSha256'])
            self.assertEqual(m.operation_mode(full),('app-restore',full['releaseId']))
            for update in ({'restoreVerified':True},{'ownerRestoreDecision':{}},
                           {'profile':'beta'},{'expectedSchemaSha256':'none'},
                           {'expectedDatabaseTarget':{'databaseName':'other','systemIdentifier':'0'}},
                           {'priorRestore':{**op['priorRestore'],'releaseId':'../old'}}):
                with self.subTest(update=update),self.assertRaises(m.Stop):
                    m.validate_operation({**op,**update},now,op['toolFileSha256'])

    def test_fresh_dump_records_its_policy_and_never_restores(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario=self.scenario(directory)
            result=scenario.invoke()
            self.assertEqual(result['status'],'FRESH_DUMP_INTEGRITY_VERIFIED')
            path=Path(scenario.plan['canonical'])
            receipt=m.strict((path/'database-backup-receipt.json').read_bytes())
            self.assertIs(receipt['freshDumpRestored'],False)
            self.assertEqual(receipt['schema'],m.APP_ONLY_FRESH_RECEIPT)
            self.assertEqual(receipt['policySha256'],m.digest((path/'restore-reuse-policy.json').read_bytes()))
            self.assertNotIn('restoreVerified',receipt)
            self.assertTrue(all('--list' in args for args in scenario.calls if 'pg_restore' in args))
            self.assertEqual(scenario.invoke(attest=True)['receiptSha256'],result['receiptSha256'])

    def test_cup_support_omits_restore_only_for_the_pinned_owner_decision_and_predecessor(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario=self.scenario(directory)
            op=scenario.op
            del op['priorRestore']
            op['schema']=m.CUP_SUPPORT_FRESH_SCHEMA
            for service in ('expectedApi','expectedWeb'):
                op[service]['releaseId']=m.CUP_SUPPORT_PREDECESSOR
                op[service]['revision']=m.CUP_SUPPORT_PREDECESSOR[:40]
            scenario.runtime_api=copy.deepcopy(op['expectedApi'])
            boundary=[scenario.service_row(i==scenario.runtime_api['id'])
                      for i in sorted([scenario.runtime_api['id'],scenario.runtime_pg['id']])]
            op['expectedBoundarySha256']=op['predecessorAttestationSha256']=m.digest(m.encoded(boundary))
            message=b'synthetic owner reply'
            message_hash=m.digest(message)
            op['ownerRestoreDecision']={
                'schema':'PHUB_TIMEWEB_CUP_SUPPORT_RESTORE_DECISION_V1',
                'authority':'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1',
                'decision':'FRESH_DUMP_INTEGRITY_ONLY','messageSha256':message_hash,
                'reference':'codex-user-message-sha256:'+message_hash,'attestedAt':'2026-11-15T20:09:00.000Z'}
            op['confirmation']=m.app_only_backup_confirmation(op)
            owner_message=scenario.root/'operator/cup-support-restore-waiver.txt'
            owner_message.write_bytes(message)
            scenario.request.write_bytes(m.encoded(op))
            with patch.object(m,'ROOT',scenario.root):
                scenario.plan=m.fresh_plan(op,m.encoded(op),1024)
            now=m.utc(scenario.clockAt)
            with patch.object(m,'CUP_SUPPORT_RESTORE_MESSAGE_SHA256',message_hash):
                self.assertEqual(m.validate_operation(op,now,op['toolFileSha256']),op)
                for diff in ({'schema':m.APP_ONLY_FRESH_SCHEMA},
                             {'expectedWeb':{**op['expectedWeb'],'releaseId':'f'*40+'-123-1'}},
                             {'ownerRestoreDecision':{**op['ownerRestoreDecision'],'messageSha256':'f'*64}},
                             {'ownerRestoreDecision':{**op['ownerRestoreDecision'],'attestedAt':'2026-11-15T19:00:00.000Z'}},
                             {'priorRestore':{'releaseId':'f'*40+'-123-1'}}):
                    with self.subTest(diff=diff), self.assertRaises(m.Stop):
                        m.validate_operation({**op,**diff},now,op['toolFileSha256'])
                owner_message.write_bytes(b'changed')
                with self.assertRaisesRegex(m.Stop,'CUP_SUPPORT_RESTORE_MESSAGE'):
                    scenario.invoke()
                owner_message.write_bytes(message)
                result=scenario.invoke()
                path=Path(scenario.plan['canonical'])
                receipt=m.strict((path/'database-backup-receipt.json').read_bytes())
                self.assertEqual(receipt['schema'],m.CUP_SUPPORT_FRESH_RECEIPT)
                self.assertEqual(receipt['restoreAdmissionPolicy'],m.CUP_SUPPORT_FRESH_POLICY)
                self.assertIs(receipt['freshDumpRestored'],False)
                self.assertFalse((path/'prior-full-restore-reference.json').exists())
                self.assertTrue(all('--list' in args for args in scenario.calls if 'pg_restore' in args))
                self.assertEqual(scenario.invoke(attest=True)['receiptSha256'],result['receiptSha256'])

    def test_cup_replies_fresh_dump_uses_exact_distinct_predecessors_and_full_reserve(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario = self.scenario(directory)
            op = scenario.op
            del op['priorRestore']
            op['schema'] = m.CUP_REPLIES_FRESH_SCHEMA
            for service, release in zip(('expectedApi', 'expectedWeb'), m.CUP_REPLIES_PREDECESSORS):
                op[service]['releaseId'] = release
                op[service]['revision'] = release[:40]
            op['expectedLedgerSha256'] = m.WEB712_LEDGER
            op['confirmation'] = m.app_only_backup_confirmation(op)
            message_sha = m.CUP_REPLIES_RESTORE_MESSAGE_SHA256
            op['ownerRestoreDecision'] = {
                'schema': 'PHUB_TIMEWEB_CUP_REPLIES_RESTORE_DECISION_V1',
                'authority': 'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1',
                'decision': 'FRESH_DUMP_INTEGRITY_ONLY',
                'messageSha256': message_sha,
                'reference': 'codex-user-message-sha256:' + message_sha,
                'attestedAt': '2026-11-15T20:09:00.000Z',
                'scopeSha256': m.fresh_owner_scope(op),
            }
            m.validate_operation(op, m.utc(scenario.clockAt), op['toolFileSha256'])
            plan = m.fresh_plan(op, m.encoded(op), 24 * 1024**3)
            self.assertEqual(plan['dumpLimitBytes'], 2 * 1024**3)
            self.assertEqual(plan['diskReserveBytes'], m.DISK_HEADROOM + m.CUTOVER_CONTROL_BYTES)
            self.assertIs(m.integrity_only_restore_reference(op)['restoreVerified'], False)
            for change in ({'expectedWeb': op['expectedApi']},
                           {'candidateSha': 'a'*40},
                           {'expectedLedgerSha256': 'f'*64},
                           {'ownerRestoreDecision': {**op['ownerRestoreDecision'], 'scopeSha256': 'f'*64}}):
                with self.subTest(change=change), self.assertRaises(m.Stop):
                    m.validate_operation({**op, **change}, m.utc(scenario.clockAt), op['toolFileSha256'])

    def test_web_712_fresh_dump_is_scoped_and_retains_the_full_reserve(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario = self.scenario(directory)
            op = scenario.op
            del op['priorRestore']
            op['schema'] = m.WEB712_FRESH_SCHEMA
            for service in ('expectedApi', 'expectedWeb'):
                op[service]['releaseId'] = m.WEB712_PREDECESSOR
                op[service]['revision'] = m.WEB712_PREDECESSOR[:40]
            scenario.runtime_api = copy.deepcopy(op['expectedApi'])
            boundary = [scenario.service_row(i == scenario.runtime_api['id'])
                        for i in sorted([scenario.runtime_api['id'], scenario.runtime_pg['id']])]
            op['expectedBoundarySha256'] = op['predecessorAttestationSha256'] = m.digest(m.encoded(boundary))
            op['confirmation'] = m.app_only_backup_confirmation(op)
            message = b'synthetic Web restore authorization'
            message_sha = m.digest(message)
            op['ownerRestoreDecision'] = {
                'schema': 'PHUB_TIMEWEB_WEB_712_RESTORE_DECISION_V1',
                'authority': 'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1',
                'decision': 'FRESH_DUMP_INTEGRITY_ONLY',
                'messageSha256': message_sha,
                'reference': 'codex-user-message-sha256:' + message_sha,
                'attestedAt': '2026-11-15T20:09:00.000Z',
                'scopeSha256': m.fresh_owner_scope(op),
            }
            waiver = scenario.root / 'operator/web-712-restore-waiver.txt'
            waiver.write_bytes(message)
            scenario.request.write_bytes(m.encoded(op))
            with patch.object(m, 'ROOT', scenario.root):
                scenario.plan = m.fresh_plan(op, m.encoded(op), 1024)
            self.assertEqual(scenario.plan['dumpLimitBytes'], 4 * 1024**3)
            self.assertEqual(scenario.plan['diskReserveBytes'], m.DISK_HEADROOM + m.CUTOVER_CONTROL_BYTES)
            self.assertEqual(m.fresh_dump_limit({'schema': m.GAME_INVITATIONS_0120_FRESH_SCHEMA}),
                             m.CUTOVER_DUMP_LIMIT)
            now = m.utc(scenario.clockAt)
            with patch.object(m, 'WEB712_RESTORE_MESSAGE_SHA256', message_sha), \
                 patch.object(m, 'WEB712_LEDGER', op['expectedLedgerSha256']):
                m.validate_operation(op, now, op['toolFileSha256'])
                for change in (
                    {'expectedLedgerSha256': 'e'*64},
                    {'expectedWeb': {**op['expectedWeb'], 'releaseId': m.GAME_INVITATIONS_0120_PREDECESSOR}},
                    {'ownerRestoreDecision': {**op['ownerRestoreDecision'], 'scopeSha256': '0'*64}},
                    {'ownerRestoreDecision': {**op['ownerRestoreDecision'], 'messageSha256': m.GAME_INVITATIONS_0120_RESTORE_MESSAGE_SHA256}},
                    {'ownerRestoreDecision': {**op['ownerRestoreDecision'], 'attestedAt': '2026-11-15T19:00:00.000Z'}},
                ):
                    with self.subTest(change=change), self.assertRaises(m.Stop):
                        m.validate_operation({**op, **change}, now, op['toolFileSha256'])
                waiver.write_bytes(b'different authorization')
                with self.assertRaisesRegex(m.Stop, 'WEB_712_RESTORE_MESSAGE'):
                    scenario.invoke()
                waiver.write_bytes(message)
                result = scenario.invoke()
                receipt = m.strict((Path(scenario.plan['canonical']) / 'database-backup-receipt.json').read_bytes())
                self.assertEqual(receipt['schema'], m.WEB712_FRESH_RECEIPT)
                self.assertEqual(receipt['freshDumpIntegrityStatus'], 'PG16_TOC_PARSE_VERIFIED')
                self.assertEqual(receipt['dumpLimitBytes'], m.WEB712_DUMP_LIMIT)
                self.assertIs(receipt['freshDumpRestored'], False)
                self.assertTrue(all('--list' in args for args in scenario.calls if 'pg_restore' in args))
                self.assertEqual(scenario.invoke(attest=True)['receiptSha256'], result['receiptSha256'])

    def test_game_invitations_0120_uses_its_own_exact_predecessor_ledger_and_waiver(self):
        self.assert_scoped_integrity_only_profile('GAME_INVITATIONS_0120','game-invitations-0120')

    def test_location_courts_0121_uses_its_own_exact_predecessor_ledger_and_waiver(self):
        self.assert_scoped_integrity_only_profile('LOCATION_COURTS_0121','location-courts-0121')

    def assert_scoped_integrity_only_profile(self, name, slug):
        with tempfile.TemporaryDirectory() as directory:
            scenario=self.scenario(directory)
            op=scenario.op
            del op['priorRestore']
            op['schema']=getattr(m,name+'_FRESH_SCHEMA')
            predecessor=getattr(m,name+'_PREDECESSOR')
            for service in ('expectedApi','expectedWeb'):
                op[service]['releaseId']=predecessor
                op[service]['revision']=predecessor[:40]
            scenario.runtime_api=copy.deepcopy(op['expectedApi'])
            boundary=[scenario.service_row(i==scenario.runtime_api['id'])
                      for i in sorted([scenario.runtime_api['id'],scenario.runtime_pg['id']])]
            op['expectedBoundarySha256']=op['predecessorAttestationSha256']=m.digest(m.encoded(boundary))
            message=('synthetic owner reply for '+name).encode()
            message_hash=m.digest(message)
            op['ownerRestoreDecision']={
                'schema':'PHUB_TIMEWEB_'+name+'_RESTORE_DECISION_V1',
                'authority':'ROOT_OPERATOR_ATTESTED_OWNER_MESSAGE_V1',
                'decision':'FRESH_DUMP_INTEGRITY_ONLY','messageSha256':message_hash,
                'reference':'codex-user-message-sha256:'+message_hash,'receivedAt':'2026-11-15T17:09:00.000Z','openedAt':'2026-11-15T20:09:00.000Z'}
            op['confirmation']=m.app_only_backup_confirmation(op)
            op['ownerRestoreDecision']['scopeSha256']=m.fresh_owner_scope(op)
            (scenario.root/'operator'/(slug+'-restore-waiver.txt')).write_bytes(message)
            (scenario.root/'operator'/(slug+'-restore-window.json')).write_bytes(m.encoded({
                'schema':'PHUB_TIMEWEB_'+name+'_RESTORE_WINDOW_V1','messageSha256':message_hash,
                'candidateSha':op['candidateSha'],'controllerTree':op['controllerTree'],
                'releaseId':op['releaseId'],'receivedAt':op['ownerRestoreDecision']['receivedAt'],
                'openedAt':op['ownerRestoreDecision']['openedAt'],'expiresAt':op['expiresAt']}))
            scenario.request.write_bytes(m.encoded(op))
            with patch.object(m,'ROOT',scenario.root):
                scenario.plan=m.fresh_plan(op,m.encoded(op),1024)
            with patch.object(m,name+'_RESTORE_MESSAGE_SHA256',message_hash), \
                 patch.object(m,name+'_LEDGER',op['expectedLedgerSha256']):
                now=m.utc(scenario.clockAt)
                self.assertEqual(m.validate_operation(op,now,op['toolFileSha256']),op)
                for diff in ({'expectedLedgerSha256':'f'*64},
                             {'expectedSchemaSha256':'d'*64},
                             {'expectedApi':{**op['expectedApi'],'releaseId':m.CUP_SUPPORT_PREDECESSOR}},
                             {'ownerRestoreDecision':{**op['ownerRestoreDecision'],
                                'schema':'PHUB_TIMEWEB_CUP_SUPPORT_RESTORE_DECISION_V1'}}):
                    with self.subTest(diff=diff), self.assertRaises(m.Stop):
                        m.validate_operation({**op,**diff},now,op['toolFileSha256'])
                result=scenario.invoke()
                path=Path(scenario.plan['canonical'])
                receipt=m.strict((path/'database-backup-receipt.json').read_bytes())
                self.assertEqual(receipt['schema'],getattr(m,name+'_FRESH_RECEIPT'))
                self.assertEqual(receipt['restoreAdmissionPolicy'],getattr(m,name+'_FRESH_POLICY'))
                self.assertEqual(receipt['dumpLimitBytes'],m.CUTOVER_DUMP_LIMIT)
                self.assertIs(receipt['freshDumpRestored'],False)
                self.assertTrue(all('--list' in args for args in scenario.calls if 'pg_restore' in args))
                self.assertEqual(scenario.invoke(attest=True)['receiptSha256'],result['receiptSha256'])

    def test_ambiguous_publish_reconciles_without_a_second_dump(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario=self.scenario(directory,'after:PHASE_PUBLISHED')
            with self.assertRaises(m.Stop):
                scenario.invoke()
            scenario.fault=None
            arguments=len(scenario.calls)
            result=scenario.invoke(reconcile=True)
            self.assertEqual(result['status'],'FRESH_DUMP_RECONCILED')
            self.assertFalse(result['replayAllowed'])
            self.assertFalse(any('pg_restore' in args or 'pg_dump' in ' '.join(args)
                                 for args in scenario.calls[arguments:]))

    def test_accepts_only_a_matching_current_terminal_restore_checkpoint(self):
        with tempfile.TemporaryDirectory() as directory:
            scenario=self.bind(CutoverDiskScenario(directory),checkpoint=True)
            old=scenario.op
            with patch.object(m,'app_only_schema_sha',return_value=old['expectedSchemaSha256']), \
                 patch.object(m,'attest_app_only_database') as attest, \
                 patch.object(m,'notification_restore_prerequisites',return_value=''), \
                 patch.object(m,'notification_restore_extension_owners',return_value=''), \
                 patch.object(m,'app_only_restore_sql'), \
                 patch.object(m,'app_only_restored_security',return_value='d'*64):
                result=scenario.invoke()
                self.assertEqual(result['status'],'BACKUP_RESTORE_VERIFIED')
                attest.assert_called_once_with(old)
                dump=next(args[-1] for args in scenario.calls if '1200 pg_dump' in args[-1])
                restore=next(args for args in scenario.calls if '--single-transaction' in args)
                for flag in ('--no-owner','--no-acl'):
                    self.assertNotIn(flag,dump)
                    self.assertNotIn(flag,restore)
            canonical=Path(scenario.plan['canonical'])
            new=app_only_operation(old)
            names={'operationSha256':'backup-operation.json','receiptSha256':'database-backup-receipt.json',
                   'terminalSha256':'SUCCESS_CLEANUP_VERIFIED.json'}
            new['priorRestore']={'releaseId':old['releaseId'],**{
                key:m.digest((canonical/name).read_bytes()) for key,name in names.items()}}
            observed=m.utc(m.strict((canonical/names['terminalSha256']).read_bytes())['observedAt'])
            with patch.object(m,'ROOT',scenario.root),patch.object(m,'read_secure',side_effect=scenario.read), \
                 patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()), \
                 patch.object(m,'_tool_custody_local'),patch.object(m.time,'time',return_value=observed+1):
                new['expiresAt']=m.datetime.datetime.fromtimestamp(
                    observed+60,m.datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
                ref=m.validate_app_only_checkpoint(new)
                self.assertEqual(ref['schemaSha256'],old['expectedSchemaSha256'])
                self.assertEqual(ref['restoredSecurityCatalogSha256'],'d'*64)
                for key in ('expectedSecuritySha256','expectedSchemaSha256','expectedLedgerSha256'):
                    with self.subTest(key=key), self.assertRaisesRegex(m.Stop,'APP_ONLY_CHECKPOINT_INCOMPATIBLE'):
                        m.validate_app_only_checkpoint({**new,key:'d'*64})
                distant=m.datetime.datetime.fromtimestamp(
                    observed+m.APP_ONLY_CHECKPOINT_MAX_AGE+1,m.datetime.timezone.utc
                ).isoformat(timespec='milliseconds').replace('+00:00','Z')
                with self.assertRaisesRegex(m.Stop,'APP_ONLY_CHECKPOINT_STALE'):
                    m.validate_app_only_checkpoint({**new,'expiresAt':distant})
                (canonical/'database.pgcustom').write_bytes(b'tampered')
                with self.assertRaisesRegex(m.Stop,'CUTOVER_DUMP_CHANGED'):
                    m.validate_app_only_checkpoint(new)

    def test_definition_changes_affect_schema_hash_while_pg16_random_keys_do_not(self):
        def dump(key,definition):
            return ('--\n-- PostgreSQL database dump\n--\n\\restrict '+key+'\n'+definition+'\n-- PostgreSQL database dump complete\n'
                    '\\unrestrict '+key+'\n').encode()
        before=dump('alpha1','CREATE TABLE example (id int);')
        new_key=dump('beta2','CREATE TABLE example (id int);')
        changed=dump('beta2','CREATE TABLE example (id bigint);')
        self.assertEqual(m.app_only_schema_fingerprint(before),m.app_only_schema_fingerprint(new_key))
        self.assertNotEqual(m.app_only_schema_fingerprint(before),m.app_only_schema_fingerprint(changed))
        builtin = ('--\n-- Name: plpgsql; Type: EXTENSION; Schema: -; Owner: -\n--\n\n'
                   'CREATE EXTENSION IF NOT EXISTS plpgsql WITH SCHEMA pg_catalog;\n\n\n')
        self.assertEqual(m.app_only_schema_fingerprint(before),
                         m.app_only_schema_fingerprint(dump('beta2',builtin+'CREATE TABLE example (id int);')))
        function = '-- Name: sample; Type: FUNCTION; Schema: public; Owner: -\n'
        self.assertNotEqual(m.app_only_schema_fingerprint(dump('alpha1',function+'other body')),
                            m.app_only_schema_fingerprint(dump('alpha1',function+builtin+'other body')))
        with self.assertRaises(m.Stop):
            m.app_only_schema_fingerprint(b'incomplete')


def canonical_backup_baseline():
    images={
        'api':'f589eadccc4beeb0c629c029354acbf4d5f427517bce9d81c71fe07c4053f0e3', # gitleaks:allow -- public immutable OCI digest
        'worker':'010cc45bff9633efee72979356c7534d400becd379e86d2069307d5a39726c8b',
        'web':'3dd7c4846c3e4d65830e66b7c57de41d5a60b147b72709e70d68888b937d0f69',
        'realtime':'7e4f30ab2b8e871f459fd103a2856a801cf2796d2fe24910d9e931fda8301fed'}
    b={'schema':'PHUB_TIMEWEB_INSTALLED_CANONICAL_ROSTER_RUNTIME_V1','capturedAt':'2026-11-15T20:00:00.000Z',
       'installedReleaseId':m.CANONICAL_PRIOR_RELEASE,'sourceSha':m.CANONICAL_PRIOR_SOURCE,
       'sourceTree':'8907550c2386aaddc97b3fbda186dced43db00bd','sourceCiRunId':'43749601790',
       'publicationRunId':'43751306581','artifactId':'14176493246',
       'manifestSha256':'15465f17d7d4384ea2392fda664ff438a340389b3c5df29d2bd14d4e5ee82672',
       **{k:'a'*64 for k in ['installedDescriptorSha256','operationSha256','planSha256','receiptSha256',
           'observationSha256','backupOperationSha256','backupReceiptSha256','excludedSha256']},
       'secretSetReleaseId':'b'*40+'-10-1',
       'secretHashes':{k:'c'*64 for k in ['.release-identity.json','api.env','worker.env','realtime.env','migrator.env']},
       'containers':{},'databaseTarget':copy.deepcopy(m.LOCATION_PHOTO_DATABASE_TARGET),
       'ledgerSha256':'4dab86cb18f7e3db7a0598cd657eaebc86f07d5af497dc0eea2e33900b6526c1'}
    for i,(service,image) in enumerate(images.items()):
        b['containers'][service]={'id':str(i+1)*64,'image':f'ghcr.io/z6v6e6r/phub-{service}@sha256:{image}',
            'imageId':'sha256:'+image,'releaseId':m.CANONICAL_PRIOR_RELEASE if service in ('api','web') else None,
            'revision':None if service=='realtime' else m.CANONICAL_PRIOR_SOURCE,
            'restarts':0,'startedAt':'2026-11-15T19:00:00.000Z'}
    return b


def canonical_beta122_ledger():
    # Preserve the retained database prefix and its exact digest when application
    # migrations are appended after the captured release.
    migrations=sorted(Path(__file__).parent.parent.joinpath('packages/database/migrations').glob('*.sql'))
    ledger=[[p.name,m.digest(p.read_bytes())] for p in migrations[:122]]
    assert len(ledger)==122 and ledger[-1][0]=='0118_push_attribution.sql'
    assert m.digest(m.encoded(ledger))==canonical_backup_baseline()['ledgerSha256']
    return ledger


class CanonicalFreshDumpScenario(FreshDumpScenario):
    def __init__(self,directory,fault=None):
        super().__init__(directory,fault)
        b=canonical_backup_baseline()
        self.op.update(schema=m.CANONICAL_FRESH_SCHEMA,canonicalBaseline=b,historicalReadSetSha256='d'*64,
            expectedApi=copy.deepcopy(b['containers']['api']),predecessorAttestationSha256=m.canonical_baseline_hash(b),
            expectedLedgerSha256=b['ledgerSha256'],
            predecessorRuntimeSha256=m.legacy_runtime_hash(b),
            confirmation='FRESH_DUMP_CANONICAL_PRIOR_RESTORE_BETA122_'+self.op['candidateSha'][:12].upper()+'_KEEP_DATA_AND_ACCOUNTS')
        self.op['ownerRestoreDecision']['scopeSha256']=m.fresh_owner_scope(self.op)
        self.runtime_api=copy.deepcopy(self.op['expectedApi'])
        self.ledger=canonical_beta122_ledger()
        self.op['expectedBoundarySha256']=m.digest(m.encoded(sorted([self.service_row(True),self.service_row(False)],key=lambda r:r['Id'])))
        self.op['ownerRestoreDecision']['scopeSha256']=m.fresh_owner_scope(self.op)
        self.request.write_bytes(m.encoded(self.op))
        with patch.object(m,'ROOT',self.root):self.plan=m.fresh_plan(self.op,m.encoded(self.op),1024)
        self.prior={'schema':m.CANONICAL_HISTORY_SCHEMA,'canonicalBaselineSha256':self.op['predecessorAttestationSha256'],
            'forwardOriginalValidationBoundByRolloutReceiptSha256':b['receiptSha256'],
            'priorRolloutObservedAt':'2026-11-15T19:30:00.000Z','historicalReadSetSha256':'d'*64,
            'files':[],'originalFullRestore':self.prior,'oldFreshTerminalValidatorRerun':False}
        self.admissions=0

    def invoke(self,reconcile=False,attest=False):
        def admission(op):
            self.admissions+=1
            self.trip('CANONICAL_ADMISSION')
            self.assert_lease=bool((self.root/'standard/active/backup-restore.json').exists())
            assert self.assert_lease
        def history(op):
            if self.fault=='history-race':raise m.Stop('CANONICAL_HISTORY_RACE')
            return self.prior
        with patch.object(m,'canonical_live_admission',side_effect=admission),patch.object(m,'validate_canonical_prior_restore',side_effect=history):
            return super().invoke(reconcile,attest)


class CanonicalFreshDumpTests(unittest.TestCase):
    def test_schedule_waiver_is_bound_to_the_installed_api_and_current_owner_message(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=CanonicalFreshDumpScenario(directory)
            op=copy.deepcopy(fixture.op)
            original=copy.deepcopy(op)
            b=op['canonicalBaseline']
            b.update(installedReleaseId=m.SCHEDULE_BASELINE,sourceSha=m.SCHEDULE_BASELINE[:40],publicationRunId='45011215364')
            for service,row in b['containers'].items():
                if service in ('api','web'):row['releaseId']=m.SCHEDULE_BASELINE
                if service!='realtime':row['revision']=m.SCHEDULE_BASELINE[:40]
            b['containers']['api'].update(image='ghcr.io/z6v6e6r/phub-api@'+m.SCHEDULE_API_DIGEST,imageId=m.SCHEDULE_API_DIGEST)
            op.update(expectedApi=b['containers']['api'],predecessorAttestationSha256=m.canonical_baseline_hash(b),
                      predecessorRuntimeSha256=m.legacy_runtime_hash(b))
            op['confirmation']=m.schedule_fresh_confirmation(op)
            h=m.digest(m.SCHEDULE_RESTORE_OWNER_MESSAGE.encode())
            op['ownerRestoreDecision'].update(messageSha256=h,reference='codex-user-message-sha256:'+h)
            op['ownerRestoreDecision']['scopeSha256']=m.fresh_owner_scope(op)
            now=m.utc(fixture.clockAt)
            with patch.object(m,'installed_release_id',return_value=m.SCHEDULE_BASELINE):
                self.assertEqual(m.validate_operation(op,now,'2'*64),op)
                for field,value in [('messageSha256',original['ownerRestoreDecision']['messageSha256']),
                                    ('reference',original['ownerRestoreDecision']['reference']),
                                    ('scopeSha256','0'*64)]:
                    bad=copy.deepcopy(op);bad['ownerRestoreDecision'][field]=value
                    with self.subTest(field=field),self.assertRaisesRegex(m.Stop,'FRESH_OWNER'):
                        m.validate_operation(bad,now,'2'*64)

    def test_closed_operation_and_legacy_mutual_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory);now=m.utc(s.clockAt)
            self.assertEqual(m.validate_operation(s.op,now,'2'*64),s.op)
            for field in ['schema','historicalReadSetSha256','predecessorRuntimeSha256','predecessorAttestationSha256','confirmation']:
                bad=copy.deepcopy(s.op);bad[field]=m.FRESH_SCHEMA if field=='schema' else 'foreign'
                with self.subTest(field=field),self.assertRaises(m.Stop):m.validate_operation(bad,now,'2'*64)
            for field in ['sourceSha','sourceTree','sourceCiRunId','publicationRunId','artifactId','manifestSha256','receiptSha256','excludedSha256']:
                bad=copy.deepcopy(s.op);bad['canonicalBaseline'][field]='foreign'
                with self.subTest(field=field),self.assertRaises(m.Stop):m.validate_operation(bad,now,'2'*64)
            old=FreshDumpScenario(directory);old.op['schema']=m.CANONICAL_FRESH_SCHEMA
            with self.assertRaises(m.Stop):m.validate_operation(old.op,now,'2'*64)

    def test_distinct_truthful_receipt_and_seal_before_dump_no_live_recapture(self):
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory);s.invoke();self.assertEqual(s.admissions,1)
            r=json.loads((Path(s.plan['canonical'])/'database-backup-receipt.json').read_bytes())
            self.assertEqual(r['schema'],m.CANONICAL_FRESH_RECEIPT)
            self.assertEqual(s.plan['schema'],m.CANONICAL_FRESH_PLAN)
            self.assertFalse(r['freshDumpRestored'])
            with patch.object(m,'ROOT',s.root),patch.object(m,'read_secure',side_effect=s.read):
                phases=[e['phase'] for e in m.DiskJournal(Path(s.plan['work']),m.digest(m.encoded(s.op))).events]
            self.assertLess(phases.index('CANONICAL_LINEAGE_SEALED'),phases.index('DUMP_INTENT'))
            s.invoke(attest=True);s.invoke(reconcile=True);self.assertEqual(s.admissions,1)
            self.assertFalse(any('luks' in str(c) or 'losetup' in str(c) for c in s.calls))

    def test_crashes_never_recapture_live_predecessor_or_replay_dump(self):
        for fault in ['after:PHASE_LOCKED','before:CANONICAL_ADMISSION','after:PHASE_CANONICAL_LINEAGE_SEALED',
                      'before:DUMP','after:PHASE_DUMP_VERIFIED','after:PHASE_PUBLISH_READY','after:PHASE_PUBLISHED']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory() as directory:
                s=CanonicalFreshDumpScenario(directory,fault)
                with self.assertRaises(m.Stop):s.invoke()
                before=len(s.calls);admissions=s.admissions;s.fault=None
                s.invoke(reconcile=True);s.invoke(reconcile=True)
                self.assertEqual(s.admissions,admissions)
                self.assertFalse(any('--snapshot=' in str(c) or 'pg_restore' in c for c in s.calls[before:]))
                self.assertFalse((s.root/'standard/active').exists())

    def test_history_change_and_seal_tamper_stop_without_replay(self):
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory,'history-race')
            with self.assertRaisesRegex(m.Stop,'CANONICAL_HISTORY_RACE'):s.invoke()
            self.assertFalse(any('--snapshot=' in str(c) for c in s.calls))
            s.fault=None;s.invoke(reconcile=True)
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory);s.invoke()
            (Path(s.plan['work'])/'canonical-prior-lineage.json').write_bytes(b'{}')
            with self.assertRaisesRegex(m.Stop,'CANONICAL_LINEAGE_SEAL'):s.invoke(attest=True)


class CanonicalHistoryTests(unittest.TestCase):
    def test_actual_pinned_old_tool_publication_custody_journal_and_retirement(self):
        # Real Git objects authenticate the historical helper; only OS ownership and
        # the innermost 857 restore boundary are simulated. No provider/Docker calls.
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory);commit=m.CANONICAL_PRIOR_SOURCE
            def git(*args):return subprocess.check_output(['git',*args],cwd=Path(__file__).parent.parent)
            tool_bytes=git('show',commit+':scripts/control-timeweb-database-backup.py')
            self.assertEqual(m.digest(tool_bytes),'d927f5a75f3656f7284980bf1524edb54631cbdfc0066bd351652214dcec4379')
            tool=s.root/'operator/tools'/commit/'control-timeweb-database-backup.py';tool.parent.mkdir(parents=True)
            tool.write_bytes(tool_bytes);tool.chmod(0o755)
            proof={'schema':'PHUB_TIMEWEB_BACKUP_SOURCE_PROOF_V1','repository':{'name':'Z6v6e6r/lk2','id':1297548073},
                   'path':'scripts/control-timeweb-database-backup.py'}
            for key,kind,ref in [('commit','commit',commit),('rootTree','tree',commit+'^{tree}'),('scriptsTree','tree',commit+':scripts')]:
                oid=git('rev-parse',ref).decode().strip();raw=git('cat-file',kind,oid)
                proof[key]={'oid':oid,'sha256':m.digest(raw),'base64':base64.b64encode(raw).decode()}
            proof['blob']={'oid':m.git_oid('blob',tool_bytes),'sha256':m.digest(tool_bytes)}
            info=tool.lstat();installation=m.encoded({'schema':'PHUB_TIMEWEB_BACKUP_INSTALLATION_V1','sourceProof':proof,
                'installedPath':str(tool),'installedAt':'2026-11-15T19:00:00.000Z','installationPlanSha256':'f'*64,
                'metadata':{k:getattr(info,'st_'+k) for k in ['dev','ino','uid','gid','mode','nlink','size']}})
            (tool.parent/'installation-receipt.json').write_bytes(installation)
            s.op.update(candidateSha=commit,controllerSha=commit,toolCommit=commit,controllerTree='8907550c2386aaddc97b3fbda186dced43db00bd',
                toolFileSha256=m.digest(tool_bytes),toolProofSha256=m.digest(m.encoded(proof)),toolInstallationSha256=m.digest(installation),
                publicationRunId='43751306581',releaseId=m.CANONICAL_PRIOR_RELEASE,
                confirmation='FRESH_DUMP_PRIOR_RESTORE_BETA122_'+commit[:12].upper()+'_KEEP_DATA_AND_ACCOUNTS')
            s.config=m.encoded({'controllerSha':commit,'enabled':True});s.op['controllerConfigSha256']=m.digest(s.config)
            s.ledger=canonical_beta122_ledger()
            s.op['expectedLedgerSha256']=m.digest(m.encoded(s.ledger))
            s.op['ownerRestoreDecision']['scopeSha256']=m.fresh_owner_scope(s.op)
            s.prior['ledgerSha256']=s.op['expectedLedgerSha256']
            s.request.write_bytes(m.encoded(s.op))
            with patch.object(m,'ROOT',s.root):s.plan=m.fresh_plan(s.op,m.encoded(s.op),1024)
            s.invoke();current=Path(s.plan['canonical'])
            for name in set(m.CANONICAL_V4_FINAL_FILES)-set(m.FRESH_FILES):(current/name).write_bytes(m.encoded({'synthetic':name}))
            b=canonical_backup_baseline();b['backupOperationSha256']=m.digest(m.encoded(s.op))
            b['backupReceiptSha256']=m.digest((current/'database-backup-receipt.json').read_bytes())
            outer_op={'schema':'PHUB_TIMEWEB_API_WORKER_WEB_OWNER_DIRECTED_CUTOVER_V4','candidateSha':commit,'backupOperationSha256':b['backupOperationSha256']}
            outer_plan={'operationSha256':m.digest(m.encoded(outer_op)),'backup':{'operationSha256':b['backupOperationSha256']}}
            observation={'samplesPerService':61,'windowSeconds':900,'elapsedSeconds':901,'serverErrors':0}
            descriptor=b'synthetic installed descriptor';release=s.root/'releases'/m.CANONICAL_PRIOR_RELEASE;release.mkdir(parents=True)
            (release/'installed-components.env').write_bytes(descriptor);(release/'artifact').mkdir()
            manifest=Path(__file__).with_name('fixtures').joinpath('timeweb-release-manifest-4b8dbaa1.json').read_bytes()
            with zipfile.ZipFile(release/'artifact/canonical-artifact.zip','w') as z:
                z.writestr('release-manifest.json',manifest);z.writestr('release-manifest.sha256',m.digest(manifest)+'  release-manifest.json\n')
            outer_op.update(candidateTree=b['sourceTree'],sourceCiRunId=b['sourceCiRunId'],publicationRunId=b['publicationRunId'],artifactId=b['artifactId'],manifestSha256=b['manifestSha256'],artifactDigest='sha256:'+m.digest((release/'artifact/canonical-artifact.zip').read_bytes()))
            outer_plan['operationSha256']=m.digest(m.encoded(outer_op))
            receipt={'schema':'PHUB_TIMEWEB_API_WORKER_WEB_OWNER_DIRECTED_RECEIPT_V4','status':'RECONCILED','reconciledStatus':'SUCCESS',
                'planSha256':m.digest(m.encoded(outer_plan)),'installedBaselineSha256':m.digest(descriptor),
                'observationSha256':m.digest(m.encoded(observation)),'observedAt':'2026-11-15T20:30:00.000Z'}
            for name,value in [('operation.json',outer_op),('plan.json',outer_plan),('observation.json',observation),('rollout-receipt.json',receipt)]:
                (current/name).write_bytes(m.encoded(value))
            (current/'backup.complete').write_bytes((receipt['planSha256']+'\n').encode())
            for name,key in [('operation.json','operationSha256'),('plan.json','planSha256'),('rollout-receipt.json','receiptSha256'),('observation.json','observationSha256')]:b[key]=m.digest((current/name).read_bytes())
            b['installedDescriptorSha256']=m.digest(descriptor)
            op=CanonicalFreshDumpScenario(directory).op
            op.update(canonicalBaseline=b,expectedPostgres=s.op['expectedPostgres'],priorRestore=s.op['priorRestore'])
            real_module_from_spec=importlib.util.module_from_spec;loaded=[]
            def module_from_spec(spec):
                module=real_module_from_spec(spec);execute=spec.loader.exec_module
                def configured(value):
                    execute(value);value.ROOT=s.root;value.LOCK=s.root/'standard/active'
                    value.secure=lambda p,*a,**kw:Path(p).lstat();value.read_secure=s.read
                    value.validate_prior_restore=unittest.mock.Mock(return_value=s.prior);loaded.append(value)
                spec.loader.exec_module=configured;return module
            def outer(*args,**kwargs):
                self.assertEqual(args[1],'CANONICAL_HISTORY_OUTER')
                return m.encoded({'schema':'PHUB_TIMEWEB_CANONICAL_HISTORY_OUTER_VALIDATION_V1','rolloutReceiptSha256':b['receiptSha256'],'runtimeConsulted':False})
            with patch.object(m,'ROOT',s.root),patch.object(m,'LOCK',s.root/'standard/active'),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()),patch.object(m,'read_secure',side_effect=s.read),patch.object(importlib.util,'module_from_spec',side_effect=module_from_spec),patch.object(m,'canonical_node_source_guard',return_value=s.root/'standard/source'),patch.object(m,'command',side_effect=outer):
                context=m.canonical_history_context(op)
                self.assertEqual(m.validate_canonical_history_predicates(op,context),s.prior)
                self.assertEqual(loaded[-1].validate_prior_restore.call_count,2)
                for call in loaded[-1].validate_prior_restore.call_args_list:self.assertEqual(call.args,(s.op,))
                for path in [current/'database.pgcustom',current/'database-backup-receipt.json',current/'FRESH_DUMP_INTEGRITY_VERIFIED.json',
                             Path(s.plan['work'])/'retired-lock/backup-restore.json',Path(s.plan['work'])/'disk-event-0006.json',tool]:
                    before=path.read_bytes();path.write_bytes(b'changed')
                    with self.subTest(path=path.name),self.assertRaisesRegex(Exception,'CANONICAL_|FRESH_|DISK_|TOOL_|INVALID_JSON|SOURCE_'):
                        c=m.canonical_history_context(op);m.validate_canonical_history_predicates(op,c)
                    path.write_bytes(before)
                extra=current/'foreign.json';extra.write_bytes(b'{}')
                with self.assertRaisesRegex(m.Stop,'CANONICAL_HISTORY_INVENTORY'):m.canonical_history_context(op)
                extra.unlink()

    def test_absent_owned_and_foreign_leases_are_distinct(self):
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory,'before:DUMP')
            with patch.object(m,'ROOT',s.root),patch.object(m,'LOCK',s.root/'standard/active'),patch.object(m,'read_secure',side_effect=s.read),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()):
                self.assertEqual(m.canonical_own_lock(s.op),'ABSENT')
                with self.assertRaises(m.Stop):s.invoke()
                self.assertEqual(m.canonical_own_lock(s.op),'OWNED_NEW')
                marker=s.root/'standard/active/backup-restore.json';raw=marker.read_bytes()
                changed=json.loads(raw);changed['operationSha256']='f'*64;marker.write_bytes(m.encoded(changed))
                with self.assertRaises((m.Stop,FileNotFoundError)):m.canonical_own_lock(s.op)
                self.assertEqual(marker.read_bytes(),m.encoded(changed))
                marker.write_bytes(raw)
                capsule=Path(s.plan['work'])/'backup-operation.json';capsule.write_bytes(b'{}')
                with self.assertRaisesRegex(m.Stop,'CANONICAL_FOREIGN_LOCK'):m.canonical_own_lock(s.op)

    def test_historical_read_set_binds_all_retained_files_and_original_restore_closure(self):
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory);ref=s.op['priorRestore']
            current=s.root/'backups'/(m.CANONICAL_PRIOR_RELEASE+'-api-web');current.mkdir()
            work=s.root/'backups'/'.old-fresh';work.mkdir();(work/'retired-lock').mkdir()
            original=s.root/'backups'/(ref['releaseId']+'-api-web');original.mkdir()
            original_work=s.root/'backups'/('.disk-restore-'+ref['operationSha256']);original_work.mkdir()
            original_commit='e'*40;old_commit='f'*40
            for path in [*[current/n for n in m.CANONICAL_V4_FINAL_FILES],work/'disk-plan.json',work/'retired-lock/backup-restore.json',
                         original/'database.pgcustom',original_work/'disk-event-0000.json',
                         s.root/'releases'/m.CANONICAL_PRIOR_RELEASE/'installed-components.env',
                         s.root/'releases'/m.CANONICAL_PRIOR_RELEASE/'artifact/canonical-artifact.zip',
                         *[s.root/'operator/tools'/c/n for c in [original_commit,old_commit] for n in ['control-timeweb-database-backup.py','installation-receipt.json']]]:
                path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'synthetic retained bytes')
            (original/'backup-operation.json').write_bytes(m.encoded({'toolCommit':original_commit}))
            context={'directory':current,'work':work,'prior':{'priorRestore':ref,'toolCommit':old_commit}}
            with patch.object(m,'ROOT',s.root),patch.object(m,'read_secure',side_effect=s.read),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()):
                before=m.canonical_history_read_set(context)
                paths={r['path'] for r in before}
                self.assertIn(str((original/'database.pgcustom').relative_to(s.root)),paths)
                self.assertIn(str((work/'retired-lock/backup-restore.json').relative_to(s.root)),paths)
                for row in before:
                    path=s.root/row['path'];raw=path.read_bytes()
                    fresh=m.canonical_history_read_set(context)
                    path.write_bytes(raw+b'changed')
                    # The original operation must remain parseable to enumerate its fixed tool.
                    if path==original/'backup-operation.json':path.write_bytes(m.encoded({'toolCommit':original_commit,'changed':True}))
                    with self.subTest(path=row['path']):self.assertNotEqual(next(r for r in m.canonical_history_read_set(context) if r['path']==row['path']),next(r for r in fresh if r['path']==row['path']))
                    path.write_bytes(raw)

    def test_lineage_requires_matching_preimage_and_post_validation_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            s=CanonicalFreshDumpScenario(directory);rows=[{'path':'synthetic','sha256':'a'*64,'identity':[1,2,3]}]
            s.op['historicalReadSetSha256']=m.digest(m.encoded(rows));s.op['ownerRestoreDecision']['scopeSha256']=m.fresh_owner_scope(s.op)
            current=s.root/'history';current.mkdir();(current/'rollout-receipt.json').write_bytes(m.encoded({'observedAt':'2026-11-15T19:30:00.000Z'}))
            context={'baseline':s.op['canonicalBaseline'],'directory':current}
            with patch.object(m,'canonical_history_context',return_value=context),patch.object(m,'canonical_history_read_set',return_value=rows),patch.object(m,'read_secure',side_effect=s.read),patch.object(m,'validate_canonical_history_predicates',return_value={'original':'verified'}) as predicates:
                r=m.validate_canonical_prior_restore(s.op)
                self.assertFalse(r['oldFreshTerminalValidatorRerun']);self.assertEqual(r['originalFullRestore'],{'original':'verified'})
                self.assertEqual(predicates.call_count,1)
                with patch.object(m,'canonical_history_read_set',side_effect=[rows,[{**rows[0],'sha256':'b'*64}]]):
                    with self.assertRaisesRegex(m.Stop,'CANONICAL_HISTORY_RACE'):m.validate_canonical_prior_restore(s.op)
                with patch.object(m,'canonical_history_read_set',return_value=[]):
                    with self.assertRaisesRegex(m.Stop,'CANONICAL_HISTORY_PREIMAGE'):m.validate_canonical_prior_restore(s.op)


class CanonicalArchiveTests(unittest.TestCase):
    def fixture(self,directory,entries=None):
        root=Path(directory);b=canonical_backup_baseline();release=root/'releases'/b['installedReleaseId'];artifact=release/'artifact';artifact.mkdir(parents=True)
        (release/'installed-components.env').write_bytes(b'preserved descriptor')
        tx=root/'backups'/(b['installedReleaseId']+'-api-web');tx.mkdir(parents=True)
        manifest=Path(__file__).with_name('fixtures').joinpath('timeweb-release-manifest-4b8dbaa1.json').read_bytes()
        if entries is None:entries=[('release-manifest.json',manifest),('release-manifest.sha256',(m.digest(manifest)+'  release-manifest.json\n').encode())]
        path=artifact/'canonical-artifact.zip'
        with zipfile.ZipFile(path,'w',zipfile.ZIP_DEFLATED) as z:
            for name,data in entries:z.writestr(name,data)
        operation={'schema':'PHUB_TIMEWEB_API_WORKER_WEB_OWNER_DIRECTED_CUTOVER_V4','candidateSha':b['sourceSha'],
                   'candidateTree':b['sourceTree'],'publicationRunId':b['publicationRunId'],'artifactId':b['artifactId'],
                   'manifestSha256':b['manifestSha256'],'artifactDigest':'sha256:'+m.digest(path.read_bytes())}
        (tx/'operation.json').write_bytes(m.encoded(operation));b['operationSha256']=m.digest(m.encoded(operation))
        return root,{'baseline':b,'directory':tx},path,manifest

    def test_real_retained_layout_is_read_only_and_repeatable(self):
        with tempfile.TemporaryDirectory() as td:
            root,c,path,manifest=self.fixture(td)
            before={str(p):[p.read_bytes(),m.identity(p.lstat())] for p in root.rglob('*') if p.is_file()}
            with patch.object(m,'ROOT',root),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()):
                for _ in range(2):self.assertEqual(m.canonical_prior_manifest(c),(path.read_bytes(),manifest))
            self.assertFalse((path.parent.parent/'release-manifest.json').exists())
            self.assertEqual(before,{str(p):[p.read_bytes(),m.identity(p.lstat())] for p in root.rglob('*') if p.is_file()})

    def test_missing_changed_foreign_duplicate_traversal_checksum_source_and_race_stop(self):
        for case in ['missing','changed','foreign-root','standalone-only','extra','duplicate','traversal','checksum','manifest','source','operation','custody','race']:
            with self.subTest(case=case),tempfile.TemporaryDirectory() as td:
                root,c,path,manifest=self.fixture(td)
                if case in ['extra','duplicate','traversal','checksum','manifest','source']:
                    checksum=(m.digest(manifest)+'  release-manifest.json\n').encode()
                    entries=[('release-manifest.json',manifest),('release-manifest.sha256',checksum)]
                    if case in ['extra','duplicate','traversal']:entries.append(({'extra':'foreign','duplicate':'release-manifest.json','traversal':'../release-manifest.json'}[case],b'x'))
                    if case=='checksum':entries[1]=('release-manifest.sha256',b'wrong')
                    if case=='manifest':entries[0]=('release-manifest.json',b'{}')
                    if case=='source':
                        v=json.loads(manifest);v['publication']['runId']='999';manifest=m.encoded(v);entries=[('release-manifest.json',manifest),('release-manifest.sha256',(m.digest(manifest)+'  release-manifest.json\n').encode())]
                    with zipfile.ZipFile(path,'w') as z:
                        for name,data in entries:z.writestr(name,data)
                    operation=m.strict((c['directory']/'operation.json').read_bytes());operation['artifactDigest']='sha256:'+m.digest(path.read_bytes())
                    if case=='source':operation['manifestSha256']=c['baseline']['manifestSha256']=m.digest(manifest)
                    raw=m.encoded(operation);(c['directory']/'operation.json').write_bytes(raw);c['baseline']['operationSha256']=m.digest(raw)
                if case in ['missing','standalone-only']:
                    path.unlink()
                    if case=='standalone-only':(path.parent.parent/'release-manifest.json').write_bytes(manifest)
                if case=='changed':path.write_bytes(path.read_bytes()+b'changed')
                if case=='foreign-root':(path.parent.parent/'foreign').write_bytes(b'x')
                if case=='operation':(c['directory']/'operation.json').write_bytes(b'{}')
                calls=0
                def secure(p,*a,**k):
                    if case=='custody' and Path(p)==path:raise m.Stop('CANONICAL_TEST_CUSTODY')
                    return Path(p).lstat()
                def read(p,*a,**k):
                    nonlocal calls
                    raw=Path(p).read_bytes()
                    if Path(p)==path:
                        calls+=1
                        if case=='race' and calls==2:return raw+b'changed'
                    return raw
                with patch.object(m,'ROOT',root),patch.object(m,'secure',side_effect=secure),patch.object(m,'read_secure',side_effect=read):
                    with self.assertRaises((m.Stop,FileNotFoundError)):m.canonical_prior_manifest(c)


class FreshDumpTests(unittest.TestCase):
    def test_owner_scope_closed_schema_and_no_cross_admission(self):
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory);op=s.op
            self.assertEqual(m.validate_operation(op,m.utc('2026-11-15T20:10:00.000Z'),'2'*64),op)
            for key in ['schema','target','candidateSha','controllerTree','priorRestore','expectedBoundarySha256','expiresAt']:
                bad=copy.deepcopy(op);bad[key]='foreign'
                with self.subTest(key=key),self.assertRaises((m.Stop,KeyError,TypeError)):m.validate_operation(bad,NOW,'2'*64)
            for schema in [m.CUTOVER_DISK_SCHEMA,m.CUTOVER_BACKUP_SCHEMA]:
                bad=copy.deepcopy(op);bad['schema']=schema
                with self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)
            for field in op['ownerRestoreDecision']:
                bad=copy.deepcopy(op);bad['ownerRestoreDecision'][field]='PASS'
                with self.subTest(field=field),self.assertRaises(m.Stop):m.validate_fresh_owner(bad)

    def test_complete_fresh_dump_is_truthful_and_never_creates_restore_storage_or_replays(self):
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory);result=s.invoke()
            self.assertEqual(result['status'],'FRESH_DUMP_INTEGRITY_VERIFIED')
            canonical=Path(s.plan['canonical']);r=json.loads((canonical/'database-backup-receipt.json').read_bytes())
            self.assertFalse(r['freshDumpRestored']);self.assertNotIn('restoreVerified',r);self.assertNotIn('restoredAccountsSha256',r)
            self.assertEqual(r['freshDumpIntegrityStatus'],'PG16_TOC_PARSE_VERIFIED')
            self.assertEqual(sorted(p.name for p in canonical.iterdir()),sorted(m.FRESH_FILES))
            self.assertFalse((s.root/'standard/active').exists())
            self.assertFalse(any(c[:2] in (['/usr/bin/docker','create'],['/usr/bin/docker','start'],['/usr/bin/docker','rm']) for c in s.calls))
            self.assertFalse(any('luks' in str(c) or 'losetup' in str(c) for c in s.calls))
            s.invoke(attest=True)
            with self.assertRaisesRegex(m.Stop,'EXISTING_STATE'):s.invoke()
            s.invoke(reconcile=True)
            for field,value in [('freshDumpRestored',True),('schema',m.CUTOVER_DISK_RECEIPT),('sourceAccountsSha256','f'*64),('priorReferenceSha256','f'*64)]:
                original=(canonical/'database-backup-receipt.json').read_bytes()
                (canonical/'database-backup-receipt.json').write_bytes(m.encoded({**r,field:value}))
                with self.subTest(field=field),self.assertRaises(m.Stop):s.invoke(attest=True)
                (canonical/'database-backup-receipt.json').write_bytes(original)

    def test_crash_reconciles_owned_metadata_without_repeating_dump_or_toc(self):
        for fault in ['before:DUMP','before:FRESH_DUMP_TOC','after:PHASE_DUMP_VERIFIED','after:PHASE_TOC_VERIFIED','after:PHASE_PUBLISH_READY','after:PHASE_PUBLISHED','after:PHASE_UNLOCK_INTENT','before:PHASE_RECONCILED']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory() as directory:
                s=FreshDumpScenario(directory,fault)
                with self.assertRaises(m.Stop):s.invoke()
                s.fault=None;before=len(s.calls);s.invoke(reconcile=True)
                self.assertFalse((s.root/'standard/active').exists())
                self.assertFalse(any('--snapshot=' in str(c) or 'pg_restore' in c for c in s.calls[before:]))
                s.invoke(reconcile=True)

    def test_expiry_between_receipt_and_terminal_is_never_published_by_reconciliation(self):
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory,'terminal-expiry')
            with self.assertRaisesRegex(m.Stop,'FRESH_TERMINAL'):s.invoke()
            self.assertFalse(Path(s.plan['canonical']).exists())
            s.fault=None;s.clockAt='2026-11-15T21:10:00.000Z'
            s.invoke(reconcile=True)
            self.assertFalse(Path(s.plan['canonical']).exists())
            self.assertFalse((s.root/'standard/active').exists())
            self.assertTrue((Path(s.plan['publication'])/'database.pgcustom').exists())

    def test_retirement_publication_inventory_dump_and_witness_tamper_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory);s.invoke();canonical=Path(s.plan['canonical'])
            for path in [canonical/'database.pgcustom',canonical/'snapshot-witness.json',
                         canonical/'prior-full-restore-reference.json',Path(s.plan['work'])/'retired-lock'/'backup-restore.json']:
                before=path.read_bytes();path.write_bytes(b'foreign')
                with self.subTest(path=path.name),self.assertRaises((m.Stop,ValueError)):s.invoke(attest=True)
                path.write_bytes(before)
            extra=canonical/'unexpected.json';extra.write_text('{}')
            with self.assertRaisesRegex(m.Stop,'FRESH_PUBLICATION_INVENTORY'):s.invoke(attest=True)
            extra.unlink();s.invoke(attest=True)
            retired=Path(s.plan['work'])/'retired-lock';saved=retired.with_name('retired-lock-original');retired.rename(saved)
            retired.mkdir();(retired/'backup-restore.json').write_bytes((saved/'backup-restore.json').read_bytes())
            with self.assertRaisesRegex(m.Stop,'FRESH_RETIRED_LOCK'):s.invoke(attest=True)

    def test_earliest_crash_layouts_are_readonly_classified_and_never_replayed(self):
        for entries in [None,{}, {'.disk-write-'+('a'*32)+'.tmp':b'partial JSON'}, {'backup-operation.json':None}]:
            with self.subTest(entries=entries),tempfile.TemporaryDirectory() as directory:
                s=FreshDumpScenario(directory);work=Path(s.plan['work'])
                if entries is not None:
                    work.mkdir()
                    for name,value in entries.items():(work/name).write_bytes(m.encoded(s.op) if value is None else value)
                before={str(p):p.read_bytes() for p in work.iterdir()} if work.exists() else {}
                for _ in range(2):
                    r=s.invoke(reconcile=True);self.assertFalse(r['replayAllowed']);self.assertFalse(r['authorizesDeploy'])
                after={str(p):p.read_bytes() for p in work.iterdir()} if work.exists() else {}
                self.assertEqual(before,after);self.assertFalse(any('--snapshot=' in str(c) or 'pg_restore' in c for c in s.calls))
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory);work=Path(s.plan['work']);work.mkdir();(work/'foreign').write_text('keep')
            with self.assertRaisesRegex(m.Stop,'FRESH_EARLY_INVENTORY'):s.invoke(reconcile=True)
            self.assertEqual((work/'foreign').read_text(),'keep')

    def test_prelock_faults_never_replay_dump_and_foreign_lock_is_retained(self):
        for fault in ['after:PHASE_PREPARED','after:PHASE_DAEMON_NAMESPACE','after:PHASE_LOCK_PREPARED','after:PHASE_LOCK_PUBLISH_INTENT','after:PHASE_LOCKED']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory() as directory:
                s=FreshDumpScenario(directory,fault)
                with self.assertRaises(m.Stop):s.invoke()
                s.fault=None;s.invoke(reconcile=True)
                self.assertFalse(any('--snapshot=' in str(c) for c in s.calls))
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory,'before:DUMP')
            with self.assertRaises(m.Stop):s.invoke()
            lock=s.root/'standard/active';marker=lock/'backup-restore.json';marker.write_text('{}')
            s.fault=None
            with self.assertRaisesRegex(m.Stop,'DISK_LOCK_DRIFT'):s.invoke(reconcile=True)
            self.assertEqual(marker.read_text(),'{}')

    def test_foreign_lock_source_activity_and_capacity_stop_without_external_mutation(self):
        for fault in ['source-active','runtime-drift','migrator','source-ledger-drift']:
            with self.subTest(fault=fault),tempfile.TemporaryDirectory() as directory:
                s=FreshDumpScenario(directory,fault)
                with self.assertRaises(m.Stop):s.invoke()
        with tempfile.TemporaryDirectory() as directory:
            s=FreshDumpScenario(directory);lock=s.root/'standard/active';lock.mkdir();(lock/'foreign').write_text('retained')
            with self.assertRaisesRegex(m.Stop,'EXISTING_STATE'):s.invoke()
            self.assertEqual((lock/'foreign').read_text(),'retained')


class CutoverProcessTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform=='linux','posix_fallocate is a Linux producer prerequisite')
    def test_allocation_real_child_preserves_fd_and_allocates_only_owned_file(self):
        with tempfile.TemporaryFile() as stream,patch.object(m,'cutover_disk_reserve'):
            m.cutover_allocate(stream.fileno(),1024**2)
            self.assertEqual(os.fstat(stream.fileno()).st_size,1024**2)

    @unittest.skipUnless(sys.platform=='linux','Linux PDEATHSIG custody')
    def test_allocation_parent_death_binding_kills_owned_child(self):
        import subprocess
        with tempfile.TemporaryDirectory() as directory:
            pidfile=Path(directory)/'child.pid'
            program="import importlib.util,os,subprocess,sys,time;spec=importlib.util.spec_from_file_location('m',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);parent=os.getpid();child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)'],preexec_fn=lambda:m.namespace_client_death(parent));from pathlib import Path;ready=Path(sys.argv[2]+'.tmp');ready.write_text(str(child.pid));ready.replace(sys.argv[2]);time.sleep(60)"
            parent=subprocess.Popen([sys.executable,'-I','-S','-B','-c',program,str(Path(m.__file__).resolve()),str(pidfile)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            child=None
            try:
                deadline=time.monotonic()+5
                while not pidfile.exists() and time.monotonic()<deadline:time.sleep(.02)
                self.assertTrue(pidfile.exists());child=int(pidfile.read_text())
                parent.kill();parent.wait(timeout=5)
                deadline=time.monotonic()+5
                while time.monotonic()<deadline:
                    status=Path('/proc')/str(child)/'stat'
                    try:
                        state=status.read_text().split()[2]
                    except (FileNotFoundError, ProcessLookupError):
                        # Linux can reap the child after procfs open and before read (ESRCH).
                        break
                    if state=='Z':break
                    time.sleep(.02)
                else:self.fail('owned child survived controller death')
            finally:
                if parent.poll() is None:parent.kill();parent.wait(timeout=5)
                if child is not None:
                    try:os.kill(child,9)
                    except ProcessLookupError:pass

    def test_reserve_drop_kills_and_reaps_only_allocation_child(self):
        import subprocess
        real=subprocess.Popen;children=[]
        def child(args,**kwargs):
            process=real([sys.executable,'-I','-S','-B','-c','import time;time.sleep(60)'],**kwargs);children.append(process);return process
        with tempfile.TemporaryFile() as stream,patch.object(m.subprocess,'Popen',side_effect=child),patch.object(m,'cutover_disk_reserve',side_effect=m.Stop('CUTOVER_DISK_RESERVE')):
            with self.assertRaisesRegex(m.Stop,'CUTOVER_DISK_RESERVE'):m.cutover_allocate(stream.fileno(),1024**2)
        self.assertIsNotNone(children[0].poll())

    def test_reserve_drop_reaps_docker_client_without_unjournaled_container_stop(self):
        import subprocess
        real=subprocess.Popen;children=[]
        def child(args,**kwargs):
            self.assertEqual(kwargs['stderr'],subprocess.DEVNULL)
            process=real([sys.executable,'-I','-S','-B','-c','import time;time.sleep(60)'],**kwargs);children.append(process);return process
        with patch.object(m.subprocess,'Popen',side_effect=child),patch.object(m,'cutover_disk_reserve',side_effect=m.Stop('CUTOVER_DISK_RESERVE')),patch.object(m,'docker') as docker:
            with self.assertRaisesRegex(m.Stop,'CUTOVER_DISK_RESERVE'):m.cutover_blocking_docker(['exec','owned','pg_restore'],'RESTORE')
            docker.assert_not_called()
        self.assertIsNotNone(children[0].poll())
        for limit in (True,0,-1,m.CUTOVER_DUMP_LIMIT+1):
            with self.assertRaisesRegex(m.Stop,'CUTOVER_FILE_LIMIT'):m.cutover_blocking_docker([], 'DUMP',file_limit=limit)

    def test_exporter_normal_rollback_and_nonzero_exit_are_distinguished(self):
        import subprocess
        real=subprocess.Popen;op=cutover_backup_operation()
        responses=['00000001-00000002-1',json.dumps({**op['expectedDatabaseTarget'],'inRecovery':False}),json.dumps(CUTOVER_LEDGER),json.dumps(['fixture-hash'])]
        for exit_code in (0,3):
            children=[]
            program="import sys,json;responses=json.loads(sys.argv[1]);\nfor reply in responses:\n sys.stdin.readline();print(reply,flush=True)\nfor line in sys.stdin:\n if line.startswith('ROLLBACK'):break\nsys.exit(int(sys.argv[2]))"
            def child(args,**kwargs):
                self.assertIn('idle_in_transaction_session_timeout=1400000',args[-1])
                self.assertIn('-k 10 1500 psql',args[-1])
                process=real([sys.executable,'-I','-S','-B','-c',program,json.dumps(responses),str(exit_code)],**kwargs);children.append(process);return process
            with patch.object(m.subprocess,'Popen',side_effect=child),patch.object(m,'cutover_disk_reserve'),patch.object(m,'cutover_disk_source_stopped') as stopped:
                if exit_code:
                    with self.assertRaisesRegex(m.Stop,'CUTOVER_SNAPSHOT_EXIT'):
                        with m.cutover_source_snapshot(op,'a'*64):pass
                else:
                    with m.cutover_source_snapshot(op,'a'*64) as snapshot:
                        self.assertEqual(snapshot['token'],responses[0])
                        self.assertNotIn(snapshot['token'],m.encoded(snapshot['witness']).decode())
                self.assertEqual(stopped.call_count,2)
            self.assertIsNotNone(children[0].poll())


class CutoverDiskTests(unittest.TestCase):
    def scenario(self,fault=None):
        tmp=tempfile.TemporaryDirectory(prefix='phub-cutover-disk-');self.addCleanup(tmp.cleanup)
        return CutoverDiskScenario(tmp.name,fault)

    def test_closed_caps_and_combined_capacity(self):
        op=self.scenario().op
        self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
        self.assertTrue(m.is_disk_operation(op));self.assertFalse(m.is_namespace_operation(op))
        required=m.CUTOVER_DUMP_LIMIT+m.CUTOVER_IMAGE_BYTES+m.DISK_HEADROOM+m.CUTOVER_CONTROL_BYTES
        sizing=m.cutover_disk_sizing(m.CUTOVER_DATABASE_LIMIT,4*1024**3,required)
        self.assertEqual(sizing['dumpLimitBytes'],13*1024**3//2)
        self.assertEqual(m.CUTOVER_DATABASE_LIMIT,19_327_352_832)
        self.assertEqual(sizing['imageBytes'],19*1024**3)
        self.assertEqual(sizing['diskReserveBytes'],5*1024**3+256*1024**2)
        self.assertEqual(required,33_017_561_088)
        current=m.cutover_disk_sizing(18_317_433_879,4*1024**3,required)
        self.assertEqual(current['restoreDataBytes'],18_317_433_879+256*1024**2)
        self.assertEqual(m.cutover_disk_sizing(m.CUTOVER_DATABASE_LIMIT,4*1024**3,required-m.CUTOVER_DUMP_LIMIT,True),sizing)
        for db,mem,free in [(m.CUTOVER_DATABASE_LIMIT+1,10**12,10**12),(True,10**12,10**12),(0,10**12,10**12),(1024,4*1024**3-1,10**12),(1024,10**12,required-1)]:
            with self.assertRaises(m.Stop):m.cutover_disk_sizing(db,mem,free)
        with self.assertRaisesRegex(m.Stop,'CUTOVER_DISK_CAPACITY'):
            m.cutover_disk_sizing(m.CUTOVER_DATABASE_LIMIT,4*1024**3,required-m.CUTOVER_DUMP_LIMIT-1,True)
        self.assertEqual(m.disk_container_args(m.disk_plan(op,m.encoded(op),sizing))[-9:],m.cutover_restore_command())

    def test_snapshot_command_is_serial_read_only_and_compressed(self):
        shell=m.cutover_snapshot_dump_shell('a'*64,'00000001-00000002-1')
        self.assertIn('default_transaction_read_only=on',shell)
        self.assertIn('/usr/bin/timeout -s TERM -k 10 1200',shell)
        self.assertIn('--compress=zstd:level=3',shell)
        self.assertNotIn('--serializable-deferrable',shell)
        self.assertNotIn('--jobs',shell)
        with self.assertRaises(m.Stop):m.cutover_snapshot_dump_shell('a'*64,"';touch /tmp/x")

    def test_full_pipeline_snapshot_accounts_cleanup_and_terminal(self):
        s=self.scenario();result=s.invoke();canonical=Path(s.plan['canonical'])
        receipt=json.loads((canonical/'database-backup-receipt.json').read_bytes())
        self.assertEqual(receipt['schema'],m.CUTOVER_DISK_RECEIPT)
        self.assertEqual(receipt['dumpCompression'],'zstd:3')
        self.assertEqual(receipt['sourceAccountsSha256'],receipt['restoredAccountsSha256'])
        self.assertTrue((canonical/'SUCCESS_CLEANUP_VERIFIED.json').exists())
        self.assertFalse((s.root/'standard/active').exists())
        self.assertFalse(s.created or s.loop or s.mapper or s.mounted)
        self.assertFalse(result['authorizesDeploy'])
        s.invoke(True)
        with patch.object(m,'ROOT',s.root),patch.object(m,'read_secure',side_effect=s.read),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()):
            m.validate_cutover_disk_terminal(s.op,m.encoded(s.op))
            terminal=canonical/'SUCCESS_CLEANUP_VERIFIED.json';value=json.loads(terminal.read_bytes());value['observedAt']='2026-10-01T00:00:00.000Z';terminal.write_bytes(m.encoded(value))
            with self.assertRaisesRegex(m.Stop,'CUTOVER_TERMINAL_DRIFT'):m.validate_cutover_disk_terminal(s.op,m.encoded(s.op))

    def test_schedule_disk_backup_binds_current_api_and_successful_restore(self):
        with tempfile.TemporaryDirectory(prefix='phub-schedule-disk-') as root:
            scenario=CutoverDiskScenario(root,schedule=True)
            result=scenario.invoke()
            canonical=Path(scenario.plan['canonical'])
            receipt=m.strict((canonical/'database-backup-receipt.json').read_bytes())
            self.assertEqual(receipt['schema'],m.CUTOVER_DISK_RECEIPT)
            self.assertEqual(receipt['baselineReleaseId'],m.SCHEDULE_BASELINE)
            self.assertEqual(receipt['operationSha256'],m.digest(m.encoded(scenario.op)))
            self.assertEqual(receipt['sourceAccountsSha256'],receipt['restoredAccountsSha256'])
            self.assertFalse(result['authorizesDeploy'])
            self.assertFalse(scenario.created or scenario.loop or scenario.mapper or scenario.mounted)
            with patch.object(m,'ROOT',scenario.root),patch.object(m,'read_secure',side_effect=scenario.read),patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()):
                m.validate_cutover_disk_terminal(scenario.op,m.encoded(scenario.op))

    def test_schedule_disk_capacity_accepts_current_database_with_full_reserve(self):
        memory=7_117_508_608
        database=22_916_520_983
        required=m.SCHEDULE_DISK_IMAGE_BYTES+m.CUTOVER_DUMP_LIMIT+m.DISK_HEADROOM+m.CUTOVER_CONTROL_BYTES
        self.assertEqual(required,42_681_237_504)
        with self.assertRaisesRegex(m.Stop,'CUTOVER_DISK_CAPACITY'):
            m.cutover_disk_sizing(database,memory,17_716_527_104,schedule=True)
        self.assertEqual(m.cutover_disk_sizing(database,memory,required,schedule=True)['imageBytes'],28*1024**3)
        with self.assertRaisesRegex(m.Stop,'CUTOVER_DATABASE_SIZE'):
            m.cutover_disk_sizing(database,memory,required)

    def test_schedule_disk_failure_reconciles_without_second_dump(self):
        with tempfile.TemporaryDirectory(prefix='phub-schedule-disk-') as root:
            scenario=CutoverDiskScenario(root,'before:RESTORE',schedule=True)
            with self.assertRaises(m.Stop):scenario.invoke()
            mark=len(scenario.calls)
            scenario.fault=None
            result=scenario.invoke(True)
            self.assertFalse(result['replayAllowed'])
            self.assertFalse(Path(scenario.plan['canonical']).exists())
            self.assertFalse(any('pg_dump' in ' '.join(call) or 'pg_restore' in call for call in scenario.calls[mark:]))

    def test_failure_reconciles_without_dump_or_restore_replay(self):
        for fault in ['before:DUMP','after:DUMP','before:RESTORE','after:RESTORE','after:PHASE_PUBLISH_READY','after:PHASE_STORAGE_CLEANUP_VERIFIED','after:PHASE_PUBLISH_INTENT','after:PHASE_PUBLISHED','after:PHASE_UNLOCK_INTENT']:
            with self.subTest(fault=fault):
                s=self.scenario(fault)
                with self.assertRaises(m.Stop):s.invoke()
                old=len(s.calls);s.fault=None;s.invoke(True)
                self.assertFalse((s.root/'standard/active').exists())
                self.assertFalse(any('pg_restore' in a or 'pg_dump' in ' '.join(a) or (len(a)>1 and a[1] in ('create','start')) for a in s.calls[old:]))

    def test_account_mismatch_never_publishes(self):
        s=self.scenario('restore-accounts-mismatch')
        with self.assertRaisesRegex(m.Stop,'CUTOVER_ACCOUNTS_MISMATCH'):s.invoke()
        self.assertFalse(Path(s.plan['canonical']).exists())
        s.fault=None;s.invoke(True)
        self.assertIsNotNone(s.journal().find('ABORTED'))

    def test_source_backend_prevents_reconcile_unlock(self):
        s=self.scenario('before:DUMP')
        with self.assertRaises(m.Stop):s.invoke()
        s.fault='source-active'
        with self.assertRaisesRegex(m.Stop,'CUTOVER_SOURCE_STILL_ACTIVE'):s.invoke(True)
        self.assertTrue((s.root/'standard/active').exists())

    def test_closed_receipt_and_witness_reject_edits(self):
        s=self.scenario();s.invoke();canonical=Path(s.plan['canonical'])
        receipt_path=canonical/'database-backup-receipt.json';raw=receipt_path.read_bytes();receipt=json.loads(raw)
        for key,value in [('dumpCompression','gzip:9'),('dumpBytes',receipt['dumpBytes']+1),('sourceAccountsSha256','0'*64),('dumpLimitBytes',m.CUTOVER_DUMP_LIMIT+1)]:
            changed={**receipt,key:value};receipt_path.write_bytes(m.encoded(changed))
            with self.assertRaises(m.Stop):s.invoke(True)
        receipt_path.write_bytes(raw)
        witness=Path(s.plan['work'])/'snapshot-witness.json';w=json.loads(witness.read_bytes());w['unexpected']='raw-identity'
        witness.write_bytes(m.encoded(w))
        with self.assertRaises(m.Stop):s.invoke(True)


class DiskPipelineTests(unittest.TestCase):
    def scenario(self,post=False,fault=None):
        tmp=tempfile.TemporaryDirectory(prefix='phub-disk-backup-mock-');self.addCleanup(tmp.cleanup)
        return DiskScenario(tmp.name,post,fault)

    def test_both_real_consumer_paths_are_published_only_after_exact_cleanup(self):
        for post in (False,True):
            with self.subTest(post=post):
                s=self.scenario(post);result=s.invoke();canonical=Path(s.plan['canonical'])
                receipt=json.loads((canonical/'database-backup-receipt.json').read_bytes())
                self.assertEqual(len(receipt),9);self.assertEqual(receipt['sourceLedgerSha256'],s.plan['expectedLedgerSha256'])
                self.assertEqual(receipt['backupFile'],str(canonical/'database.pgcustom'))
                self.assertFalse((s.root/'standard/active').exists());self.assertFalse(s.created)
                self.assertFalse(s.loop);self.assertFalse(s.mapper);self.assertFalse(s.mounted)
                self.assertFalse(Path(s.plan['image']).exists());self.assertFalse(Path(s.plan['mount']).exists())
                self.assertFalse(result['authorizesDeploy'])
                events=s.journal().events
                phases=[v['phase']for v in events]
                self.assertLess(phases.index('STORAGE_CLEANUP_VERIFIED'),phases.index('PUBLISHED'))
                self.assertLess(phases.index('PUBLISHED'),phases.index('UNLOCK_INTENT'))
                for p in Path(s.plan['work']).glob('*.json'):self.assertNotIn(s.secret,p.read_bytes())

    def test_every_mutating_command_lost_ack_retains_lock_and_reconcile_never_replays(self):
        codes=['DUMP','DISK_LOOP_ATTACH','DISK_LUKS_FORMAT','DISK_MAPPER_OPEN','DISK_FS_FORMAT','DISK_MOUNT',
               'DISK_RESTORE_CREATE','DISK_RESTORE_START','RESTORE','DISK_RESTORE_STOP','DISK_RESTORE_REMOVE',
               'DISK_UNMOUNT','DISK_MAPPER_CLOSE','DISK_LOOP_DETACH']
        for when in ('before:','after:'):
            for code in codes:
                with self.subTest(fault=when+code):
                    s=self.scenario(True,when+code)
                    with self.assertRaises(m.Stop):s.invoke()
                    self.assertTrue((s.root/'standard/active').exists())
                    self.assertFalse(Path(s.plan['canonical']).exists())
                    old=len(s.calls);s.fault=None;s.invoke(True)
                    forbidden={'create','start'}
                    for args in s.calls[old:]:
                        self.assertFalse(args[0]=='/usr/bin/docker'and(args[1]in forbidden or m.SOURCE_DUMP in args or 'pg_restore'in args))
                        self.assertFalse(args[0]==m.DISK_TOOLS['crypt']and args[1]in ['open','luksFormat'])
                        self.assertNotEqual(args[0],m.DISK_TOOLS['mkfs'])
                    s.invoke(True)
                    self.assertFalse((s.root/'standard/active').exists())
                    self.assertFalse(Path(s.plan['image']).exists())

    def test_after_each_durable_phase_reconciliation_preserves_canonical_admission(self):
        phases=['LOCK_PREPARED','LOCK_PUBLISH_INTENT','LOCKED','DUMP_INTENT','DUMP_VERIFIED','IMAGE_CREATE_INTENT','IMAGE_CREATED',
                'IMAGE_ALLOCATE_INTENT','IMAGE_ALLOCATED','LOOP_ATTACH_INTENT','LOOP_ATTACHED','LUKS_FORMAT_INTENT',
                'LUKS_FORMATTED','MAPPER_OPEN_INTENT','MAPPER_OPENED','FS_FORMAT_INTENT','FS_FORMATTED',
                'MOUNTPOINT_CREATE_INTENT','MOUNTPOINT_CREATED','MOUNT_INTENT','MOUNTED','RESTORE_CREATE_INTENT','RESTORE_CREATED','RESTORE_START_INTENT',
                'RESTORE_STARTED','RESTORE_INTENT','RESTORE_VERIFIED','PUBLISH_READY','CONTAINER_STOP_INTENT',
                'CONTAINER_STOPPED','CONTAINER_REMOVE_INTENT','CONTAINER_REMOVED','UNMOUNT_INTENT','UNMOUNTED',
                'MOUNTPOINT_REMOVE_INTENT','MOUNTPOINT_REMOVED','MAPPER_CLOSE_INTENT','MAPPER_CLOSED','LOOP_DETACH_INTENT',
                'LOOP_DETACHED','IMAGE_UNLINK_INTENT','IMAGE_UNLINKED','STORAGE_CLEANUP_VERIFIED','PUBLISH_INTENT','PUBLISHED','UNLOCK_INTENT']
        for phase in phases:
            with self.subTest(phase=phase):
                s=self.scenario(False,'after:PHASE_'+phase)
                with self.assertRaises(m.Stop):s.invoke()
                s.fault=None;s.invoke(True)
                events=s.journal()
                self.assertIsNotNone(events.find('RECONCILED'))
                self.assertEqual(Path(s.plan['canonical']).exists(),events.find('PUBLISH_READY')is not None)
                self.assertFalse((s.root/'standard/active').exists())

    def test_foreign_lock_canonical_path_and_replay_are_never_overwritten(self):
        s=self.scenario();lock=s.root/'standard/active';lock.write_text('foreign')
        with self.assertRaises(m.Stop):s.invoke()
        self.assertEqual(lock.read_text(),'foreign');self.assertEqual(s.calls,[])
        s=self.scenario();Path(s.plan['canonical']).mkdir()
        with self.assertRaises(m.Stop):s.invoke()
        s=self.scenario();s.invoke()
        with self.assertRaises(m.Stop):s.invoke()

    def test_partial_unlock_reconciliation_finishes_only_exact_owned_empty_lock(self):
        s=self.scenario(False,'after:PHASE_UNLOCK_INTENT')
        with self.assertRaises(m.Stop):s.invoke()
        marker=s.root/'standard/active/backup-restore.json';marker.unlink()
        s.fault=None;s.invoke(True)
        self.assertFalse((s.root/'standard/active').exists())
        s=self.scenario(False,'after:PHASE_UNLOCK_INTENT')
        with self.assertRaises(m.Stop):s.invoke()
        (s.root/'standard/active/foreign').write_text('foreign')
        s.fault=None
        with self.assertRaises(m.Stop):s.invoke(True)
        self.assertTrue((s.root/'standard/active/foreign').exists())

    def test_missing_owned_lock_or_marker_before_unlock_intent_is_not_authorized_by_new_intent(self):
        for entire in (False,True):
            s=self.scenario(False,'before:PHASE_UNLOCK_INTENT')
            with self.assertRaises(m.Stop):s.invoke()
            marker=s.root/'standard/active/backup-restore.json';marker.unlink()
            if entire:marker.parent.rmdir()
            s.fault=None
            with self.assertRaises(m.Stop):s.invoke(True)
            self.assertIsNone(s.journal().find('UNLOCK_INTENT'))

    def test_mountpoint_disappearance_before_removal_intent_requires_manual_resolution(self):
        s=self.scenario(False,'after:PHASE_MOUNTPOINT_CREATED')
        with self.assertRaises(m.Stop):s.invoke()
        Path(s.plan['mount']).rmdir();s.fault=None
        with self.assertRaisesRegex(m.Stop,'DISK_MOUNTPOINT_DISAPPEARED'):s.invoke(True)
        self.assertTrue((s.root/'standard/active').exists())
        self.assertTrue(Path(s.plan['image']).exists())

    def test_raw_filesystem_gaps_stop_without_claiming_unrecorded_resources(self):
        # These crash windows deliberately need exact-owner manual incident handling.
        for phase in ('LOCK_PREPARED','IMAGE_CREATED','MOUNTPOINT_CREATED'):
            s=self.scenario(False,'before:PHASE_'+phase)
            with self.assertRaises(m.Stop):s.invoke()
            s.fault=None;before=list(s.calls)
            with self.subTest(phase=phase),self.assertRaises(m.Stop):s.invoke(True)
            self.assertFalse(Path(s.plan['canonical']).exists())
            self.assertFalse(any(v[0]==m.DISK_TOOLS['mkfs'] for v in s.calls[len(before):]))

    def test_pending_lock_with_foreign_inventory_is_never_published(self):
        s=self.scenario(False,'after:PHASE_LOCK_PREPARED')
        with self.assertRaises(m.Stop):s.invoke()
        foreign=Path(s.plan['pendingLock'])/'foreign';foreign.write_text('foreign');s.fault=None
        with self.assertRaises(m.Stop):s.invoke(True)
        self.assertTrue(foreign.exists());self.assertFalse((s.root/'standard/active').exists())

    def test_boundary_labels_affect_digest_without_persisting_unrelated_private_metadata(self):
        s=self.scenario()
        original=s.service_row
        canary='SYNTHETIC_PRIVATE_LABEL_CANARY'
        def labelled(api):
            row=original(api);row['Config']['Labels']['private-note']=canary;return row
        s.service_row=labelled
        s.op['expectedBoundarySha256']=m.digest(m.encoded(sorted([labelled(True),labelled(False)],key=lambda r:r['Id'])))
        s.request.write_bytes(m.encoded(s.op))
        with patch.object(m,'ROOT',s.root):s.plan=m.disk_plan(s.op,m.encoded(s.op),m.disk_sizing(1024,10**12,50*1024**3))
        s.invoke()
        self.assertEqual(json.loads((Path(s.plan['work'])/'boundary.json').read_bytes()),{'sha256':s.op['expectedBoundarySha256']})
        for path in Path(s.plan['work']).glob('*.json'):self.assertNotIn(canary.encode(),path.read_bytes())




def namespace_operation(post=False):
    op=disk_operation(post); op['schema']=m.NS_POST_SCHEMA if post else m.NS_PRE_SCHEMA
    op['confirmation']='BACKUP_RESTORE_API_WORKER_PRIVATE_NAMESPACE_ISOLATED_DOCKERD_8158AC445C9F_KEEP_API_0D6078BE7A50' if post else 'BACKUP_RESTORE_PRE99_PRIVATE_NAMESPACE_ISOLATED_DOCKERD_KEEP_API_0D6078BE7A50'
    return op


NS_IMAGE={'Id':'sha256:'+'9'*64,'Os':'linux','Architecture':'amd64','RepoDigests':[m.PG_IMAGE],
          'Size':300*1024**2,'RootFS':{'Type':'layers','Layers':['sha256:'+'a'*64]},'Env':['PATH=/usr/bin:/bin']}


def namespace_fixture():
    op=namespace_operation(True);raw=m.encoded(op);sha=m.digest(raw)
    plan=m.namespace_plan(op,raw,m.namespace_sizing(3*1024**3,8*1024**3,40*1024**3,NS_IMAGE),NS_IMAGE);r=plan['isolation'];cg='/'+r['slice']+'/'+r['unit']
    def process(pid,exe,args,ns=12,group=cg,root=True):
        return {'pid':pid,'startTicks':str(100+pid),'executable':exe,'cmdline':args,'mountNamespace':ns,
                'uid':[0 if root else 999]*4,'gid':[0 if root else 999]*4,'cgroup':'0::'+group}
    tool=str(m.ROOT/'operator/tools'/op['toolCommit']/'control-timeweb-database-backup.py')
    broker=process(45,'/usr/bin/python3.13',['/usr/bin/python3','-I','-S','-B',tool,'--disk-runtime-supervisor',str(m.REQUEST),sha])
    source=process(44,'/usr/bin/dockerd',['/usr/bin/dockerd'],11,'/system.slice/docker.service')
    daemon=process(46,'/usr/bin/dockerd',['/usr/bin/dockerd','--config-file',r['configFile']])
    child=process(47,'/usr/bin/containerd',['containerd','--config',r['execRoot']+'/containerd/containerd.toml'])
    cid='e'*64;shim=process(48,'/usr/bin/containerd-shim-runc-v2',['/usr/bin/containerd-shim-runc-v2','-namespace','phub-'+sha[:24],'-id',cid,'-address',r['execRoot']+'/containerd/containerd.sock'])
    pg=process(4242,'/usr/lib/postgresql/16/bin/postgres',['postgres'],13,'/'+r['slice']+'/docker-'+cid+'.scope',False)
    unit={'LoadState':'loaded','ActiveState':'active','SubState':'running','MainPID':'45','InvocationID':'a'*32,'ControlGroup':cg,
        'MemoryMax':str(2*1024**3),'MemorySwapMax':'0','TasksMax':'256','Delegate':'yes','CPUQuotaPerSecUSec':'1s','KillMode':'control-group',
        'SendSIGKILL':'yes','Restart':'no','TimeoutStopUSec':'30s','LimitCORE':'0','UMask':'0077','User':'root','Group':'root',
        'WorkingDirectory':plan['work'],'StandardInput':'null','StandardOutput':'null','StandardError':'null','Slice':r['slice'],'Transient':'yes',
        'NRestarts':'0','Result':'success','ExecMainCode':'0','ExecMainStatus':'0','PrivateNetwork':'yes','PrivateMounts':'no'}
    sl={'LoadState':'loaded','ActiveState':'active','ControlGroup':'/'+r['slice'],'Transient':'yes','MemoryMax':str(4*1024**3),'MemorySwapMax':'0','TasksMax':'384','CPUQuotaPerSecUSec':'2s'}
    def bounds(group,mem,pids,cpu):return {'identity':{'dev':29,'ino':1000+pids,'uid':0,'gid':0,'mode':0o40755},'path':'/sys/fs/cgroup'+group,
        'memory.max':str(mem),'memory.swap.max':'0','pids.max':str(pids),'cpu.max':str(cpu*100000)+' 100000'}
    b=bounds(cg,2*1024**3,256,1);sb=bounds('/'+r['slice'],4*1024**3,384,2)
    admission={'schema':'PHUB_TIMEWEB_PRIVATE_NAMESPACE_RECEIPT_V1','operationSha256':sha,'toolFileSha256':op['toolFileSha256'],
               'sourceDaemon':source,'supervisor':{'unit':unit,'process':broker,'bounds':b,'slice':{'unit':sl,'bounds':sb}},
               'network':{'sourceNamespace':21,'supervisorNamespace':22}}
    managed={'containerd':child,'config':{'version':2,'root':r['dataRoot']+'/containerd/daemon','state':r['execRoot']+'/containerd/daemon',
              'address':r['execRoot']+'/containerd/containerd.sock','disabledPlugins':['io.containerd.grpc.v1.cri']},'configSha256':'d'*64,'shims':[shim]}
    socket={'dev':64775,'ino':7003,'uid':0,'gid':0,'mode':0o140660,'nlink':1}
    isolation={'admission':admission,'process':daemon,'socket':socket,'info':{'DockerRootDir':r['dataRoot'],'Driver':'vfs','CgroupDriver':'systemd','LiveRestoreEnabled':False},'managed':managed}
    def mounts(target,root='/'):
        return '1 0 8:1 / / rw - ext4 /dev/root rw\n41 1 253:7 '+root+' '+target+' rw,nosuid,nodev,noexec,noatime - ext4 '+plan['mapperPath']+' rw\n'
    broker_m=mounts(plan['mount']);container_m=mounts('/var/lib/postgresql/data','/pgdata')
    alias_m=mounts('/media');mask_m=mounts('/run/containerd','/.runtime/run-containerd')
    runtime_m=('42 41 253:7 /.runtime/docker-data '+r['dataRoot']+' rw,nosuid,nodev,noexec,noatime shared:123 - ext4 '+plan['mapperPath']+' rw\n'
               '43 41 0:4 net:[23] '+r['execRoot']+'/netns/'+'a'*12+' rw - nsfs nsfs rw\n')
    storage={'image':{'dev':64775,'ino':7001,'uid':0,'gid':0,'mode':0o100600,'nlink':1},'loop':'/dev/loop7',
        'mapper':{'device':253,'minor':7,'uuid':'CRYPT-LUKS2-'+plan['luksUuid'].replace('-','')+'-'+plan['mapperName']},
        'mount':{'dev':64775,'ino':7002,'uid':0,'gid':0,'mode':0o40700}}
    container_bounds={'memory.max':str(2*1024**3),'memory.swap.max':'0','pids.max':'128','cpu.max':'100000 100000'}
    alias={'baseline':{'dev':2049,'ino':1687,'uid':0,'gid':0,'mode':0o40755,'nlink':2},'mount':storage['mount'],
           'brokerMount':m.mountinfo_records(alias_m)[1],'daemonMount':m.mountinfo_records(alias_m)[1]}
    mask={'baseline':{'dev':28,'ino':3582,'uid':0,'gid':0,'mode':0o40711},'source':{'dev':64775,'ino':7003,'uid':0,'gid':0,'mode':0o40700},
          'brokerMount':m.mountinfo_records(mask_m)[1],'daemonMount':m.mountinfo_records(mask_m)[1]}
    kernel={'containerProcess':pg,'containerBounds':container_bounds,'containerMembers':[pg],'containerNetworkNamespace':23,'networkSandboxKey':r['execRoot']+'/netns/'+'a'*12,'brokerMount':m.mountinfo_records(broker_m)[1],'daemonMount':m.mountinfo_records(broker_m)[1],'containerMount':m.mountinfo_records(container_m)[1]}
    row=disk_restore_row({**plan,'mount':r['pgdata']},cid);row['Image']=row['Config']['Image']=NS_IMAGE['Id']
    row['NetworkSettings']={'SandboxKey':r['execRoot']+'/netns/'+'a'*12}
    row['State']['Pid']=pg['pid'];row['HostConfig'].update(CgroupParent=r['slice'],CgroupnsMode='private')
    row['Config']['Env']=NS_IMAGE['Env']+['PGDATA=/var/lib/postgresql/data/phub-restore','POSTGRES_USER=phub_restore','POSTGRES_DB=phub_restore','POSTGRES_HOST_AUTH_METHOD=trust']
    container=m.disk_container_projection(row);container['Image']=row['Image'];container['HostConfig'].update(CgroupParent=r['slice'],CgroupnsMode='private')
    expected={k:op[k]for k in ['controllerSha','controllerTree','controllerSourceCiRunId','candidateReleaseId','migrationPlanSha256','migrationSuccessSha256']}
    value={'schema':'PHUB_TIMEWEB_DISK_RESTORE_READBACK_V2','operationSha256':sha,'storageProofSha256':'b'*64,'plan':plan,
        'readback':{'storage':storage,'alias':alias,'mask':mask,'runtimeMounts':{'dataRoot':m.mountinfo_records(runtime_m)[0],'network':m.mountinfo_records(runtime_m)[1]},'isolation':isolation,'kernel':{**kernel,'containerNetworkNamespace':23},'container':container,'image':{'source':NS_IMAGE,'imported':NS_IMAGE}},'migration':expected}
    runtime={'unit':unit,'slice':sl,'bounds':b,'sliceBounds':sb,'configSha256':managed['configSha256'],'members':[45,46,47,48],'containerBounds':container_bounds,'containerMembers':[pg]}
    processes={'broker':broker,'daemon':daemon,'source':source,'container':pg,'containerd':child,'shim':shim}
    mountinfo={'broker':broker_m+alias_m+mask_m+runtime_m,'daemon':broker_m+alias_m+mask_m+runtime_m,'source':'1 0 8:1 / / rw shared:1 - ext4 /dev/root rw\n','container':container_m,'containerd':broker_m+alias_m+mask_m+runtime_m,'shim':broker_m+alias_m+mask_m+runtime_m}
    actual={'selfNamespace':12,'afterSelfNamespace':12,'processes':processes,'afterProcesses':processes,'socket':socket,'sourceImage':NS_IMAGE,
        'privateImage':NS_IMAGE,'container':container,'afterContainer':copy.deepcopy(container),'runtime':runtime,'afterRuntime':runtime,
        'alias':{'mount':storage['mount'],'alias':storage['mount'],'sourceAlias':alias['baseline'],'sourceAliasEmpty':True,'daemonCwd':'/media','daemonCwdIdentity':storage['mount'],'mask':mask['source'],'maskSource':mask['source'],'sourceMask':mask['baseline'],'networkMountIdentity':{'dev':4,'ino':23},'containerNetworkIdentity':{'dev':4,'ino':23}},
        'afterAlias':{'mount':storage['mount'],'alias':storage['mount'],'sourceAlias':alias['baseline'],'sourceAliasEmpty':True,'daemonCwd':'/media','daemonCwdIdentity':storage['mount'],'mask':mask['source'],'maskSource':mask['source'],'sourceMask':mask['baseline'],'networkMountIdentity':{'dev':4,'ino':23},'containerNetworkIdentity':{'dev':4,'ino':23}},
        'network':{'source':21,'broker':22,'daemon':22,'containerd':22,'shim':22,'container':23},'afterNetwork':{'source':21,'broker':22,'daemon':22,'containerd':22,'shim':22,'container':23},'networkSandboxKey':row['NetworkSettings']['SandboxKey'],'afterNetworkSandboxKey':kernel['networkSandboxKey'],
        'mountinfo':mountinfo,'afterMountinfo':copy.deepcopy(mountinfo)}
    return {'nativePatch':list(m.API_WORKER_NATIVE_BOOKINGS_PATCH.values()),'operationBase64':base64.b64encode(raw).decode(),'expected':expected,'reference':{'schema':'PHUB_TIMEWEB_DISK_RESTORE_EXCLUSION_V2','storageProofSha256':'b'*64},'value':value,'actual':actual}


class NamespacePureTests(unittest.TestCase):
    def plan(self,post=False):
        op=namespace_operation(post)
        return m.namespace_plan(op,m.encoded(op),m.namespace_sizing(1024**3,8*1024**3,40*1024**3,NS_IMAGE),NS_IMAGE)

    def test_unix_socket_relative_alias_survives_absolute_path_limit(self):
        with tempfile.TemporaryDirectory(prefix='phub-unix-socket-') as directory:
            deep=Path(directory)/('a'*60)/('b'*60);deep.mkdir(parents=True)
            absolute=deep/'.runtime'/'docker.sock';absolute.parent.mkdir()
            self.assertGreater(len(str(absolute).encode()),107)
            blocked=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
            try:
                with self.assertRaises(OSError):blocked.bind(str(absolute))
            finally:blocked.close()
            old=os.getcwd();os.chdir(deep)
            try:
                relative=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
                try:
                    try:relative.bind('./.runtime/docker.sock')
                    except PermissionError:self.skipTest('execution sandbox forbids AF_UNIX bind')
                finally:relative.close()
            finally:os.chdir(old)

    def test_admission_does_not_load_implicit_units(self):
        p=self.plan();loaded=set();calls=[]
        def listing(args,*unused,**options):
            calls.append(args)
            self.assertEqual(args[0],'/usr/bin/systemctl')
            self.assertIn('--no-legend',args);self.assertIn('--no-pager',args)
            if args[1]=='list-unit-files':
                self.assertEqual(args[-1],'--no-pager')
                return b'unrelated.service disabled enabled\nother.target static -\n'
            self.assertEqual(args[1],'list-units');self.assertEqual(args[-2],'--')
            return (args[-1]+' loaded inactive\n').encode() if args[-1] in loaded else b''
        def loading(name,*unused):
            loaded.add(name)
            return {'LoadState':'loaded','ActiveState':'inactive','Transient':'no'}
        with patch.object(m,'command',side_effect=listing),patch.object(m,'namespace_show',side_effect=loading) as show:
            m.namespace_require_absent(p['isolation']['unit'])
            m.namespace_require_absent(p['isolation']['slice'])
            show.assert_not_called()
        self.assertEqual(loaded,set());self.assertEqual(len(calls),4)

    def test_admission_rejects_existing_loaded_or_file_backed_units(self):
        p=self.plan()
        for kind in ('unit','slice'):
            name=p['isolation'][kind]
            for state in ('inactive','active','transient'):
                with self.subTest(kind=kind,state=state),patch.object(m,'command',return_value=(name+' loaded '+state+'\n').encode()):
                    with self.assertRaisesRegex(m.Stop,'NS_SLICE_EXISTS' if kind=='slice' else 'NS_UNIT_EXISTS'):
                        m.namespace_require_absent(name)
            for state in ('static','enabled-runtime','generated','transient','masked','linked-runtime'):
                def listing(args,*unused,**options):
                    return b'' if args[1]=='list-units' else (name+' '+state+'\n').encode()
                with self.subTest(kind=kind,file=state),patch.object(m,'command',side_effect=listing):
                    with self.assertRaisesRegex(m.Stop,'NS_SLICE_EXISTS' if kind=='slice' else 'NS_UNIT_EXISTS'):
                        m.namespace_require_absent(name)

    def test_admission_rejects_bad_names_responses_and_command_failure(self):
        name=self.plan()['isolation']['slice']
        for bad in ('docker.service','../foreign.slice','--all',None,5):
            with self.subTest(name=bad),patch.object(m,'command') as command:
                with self.assertRaisesRegex(m.Stop,'NS_ADMISSION_UNIT_NAME'):m.namespace_require_absent(bad)
                command.assert_not_called()
        with patch.object(m,'command',return_value=b'malformed response'):
            with self.assertRaisesRegex(m.Stop,'NS_SLICE_EXISTS'):m.namespace_require_absent(name)
        for verb in ('list-units','list-unit-files'):
            def failure(args,*unused,**options):
                if args[1]==verb:raise m.Stop('NS_UNIT_ADMISSION')
                return b''
            with self.subTest(verb=verb),patch.object(m,'command',side_effect=failure):
                with self.assertRaisesRegex(m.Stop,'NS_UNIT_ADMISSION'):m.namespace_require_absent(name)

    def test_unit_file_inventory_accepts_unrelated_names_and_known_states(self):
        name=self.plan()['isolation']['slice']
        states=('enabled','enabled-runtime','linked','linked-runtime','alias','masked','masked-runtime',
                'static','disabled','indirect','generated','transient','bad')
        rows=''.join('unrelated'+str(i)+'.service '+state+'\n' for i,state in enumerate(states))
        rows+='prefix'+name+' disabled enabled\n'+name+'.service static -\n'
        with patch.object(m,'command',side_effect=lambda args,*a,**kw: b'' if args[1]=='list-units' else rows.encode()):
            m.namespace_require_absent(name)

    def test_unit_file_inventory_rejects_malformed_empty_duplicate_or_unknown(self):
        name=self.plan()['isolation']['slice']
        bad_rows=(b'',b'\n',b'a'*(1024**2+1),b'a.service static\n'*16385,b'a.service static\na.service disabled\n',
                  b'invalid static\n',b'a.service\n',b'a.service static - extra\n',b'a.service unknown -\n',
                  b'a.service static unknown\n',b'a.service static -\n\n',b'\xff.service static\n')
        for rows in bad_rows:
            with self.subTest(bytes=len(rows)),patch.object(m,'command',side_effect=lambda args,*a,**kw: b'' if args[1]=='list-units' else rows):
                with self.assertRaisesRegex(m.Stop,'NS_UNIT_ADMISSION_OUTPUT'):m.namespace_require_absent(name)

    def test_admission_failure_precedes_control_directory_and_start_intent(self):
        for kind in ('unit','slice'):
            with self.subTest(kind=kind),tempfile.TemporaryDirectory() as directory:
                p=self.plan();p['work']=directory;p['isolation']['controlRoot']=directory+'/runtime-control'
                name=p['isolation'][kind];journal=unittest.mock.Mock()
                def listing(args,*unused,**options):
                    if args[1]=='list-unit-files':return b'unrelated.service static -\n'
                    return (name+' loaded inactive\n').encode() if args[-1]==name else b''
                with patch.object(m,'secure',return_value=SimpleNamespace(st_mode=0o100755)),patch.object(m,'command',side_effect=listing),patch.object(m,'namespace_frozen_source') as frozen:
                    with self.assertRaisesRegex(m.Stop,'NS_SLICE_EXISTS' if kind=='slice' else 'NS_UNIT_EXISTS'):
                        m.namespace_start(p,{},journal)
                self.assertFalse(Path(p['isolation']['controlRoot']).exists())
                journal.add.assert_not_called();frozen.assert_not_called()

    def test_slice_start_ack_loss_keeps_only_durable_intent(self):
        with tempfile.TemporaryDirectory() as directory:
            p=self.plan();p['work']=directory;p['isolation']['controlRoot']=directory+'/runtime-control'
            journal=unittest.mock.Mock();calls=[]
            def command(args,*unused,**options):
                calls.append(args)
                if args[0]=='/usr/bin/busctl':raise m.Stop('NS_SLICE_START')
                return b'unrelated.service static -\n' if args[1]=='list-unit-files' else b''
            with patch.object(m,'secure',return_value=SimpleNamespace(st_mode=0o100755)),patch.object(m,'command',side_effect=command),patch.object(m,'namespace_frozen_source'),patch.object(m,'namespace_slice') as slice_read:
                with self.assertRaisesRegex(m.Stop,'NS_SLICE_START'):m.namespace_start(p,{},journal)
            journal.add.assert_called_once_with('NAMESPACE_SLICE_START_INTENT')
            slice_read.assert_not_called()
            self.assertEqual(calls[-1][calls[-1].index(p['isolation']['slice'])+1],'fail')
            self.assertFalse(any(args[0]=='/usr/bin/systemd-run' for args in calls))

    def test_closed_namespace_authority_never_downgrades_to_v1(self):
        for post in (False,True):
            op=namespace_operation(post);m.validate_operation(op,NOW,'2'*64)
            for key,value in [('schema',disk_operation(post)['schema']),('confirmation',disk_operation(post)['confirmation']),
                              ('expectedLedgerSha256','f'*64),('containerdSocket','/run/containerd/containerd.sock')]:
                bad=copy.deepcopy(op);bad[key]=value
                with self.subTest(post=post,key=key),self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)

    def test_capacity_reserves_vfs_and_aggregate_memory_without_changing_v1(self):
        p=self.plan();self.assertGreater(p['imageBytes'],m.disk_sizing(1024**3,8*1024**3,40*1024**3)['imageBytes'])
        for memory,free,after in [(6*1024**3-1,40*1024**3,False),(8*1024**3,p['imageBytes']+m.DISK_HEADROOM-1,True)]:
            with self.assertRaises(m.Stop):m.namespace_sizing(1024**3,memory,free,NS_IMAGE,after)
        altered=copy.deepcopy(NS_IMAGE);altered['RepoDigests']=[]
        m.namespace_image(altered,NS_IMAGE)
        with self.assertRaises(m.Stop):m.namespace_image(altered)
        # A containerd-image-store host reports the manifest digest while a classic isolated daemon
        # assigns the config digest: the exact ID may differ, the import binding is the journal event.
        drift=copy.deepcopy(altered);drift['Id']='sha256:'+'b'*64;m.namespace_image(drift,NS_IMAGE)
        for key,value in [('RootFS',{'Type':'layers','Layers':['sha256:'+'b'*64]}),('Env',['PATH=/foreign'])]:
            bad=copy.deepcopy(altered);bad[key]=value
            with self.subTest(key=key),self.assertRaises(m.Stop):m.namespace_image(bad,NS_IMAGE)

    def test_image_discovery_accepts_docker_prefixed_digests_only(self):
        digest='sha256:'+'a'*64
        self.assertEqual(m.namespace_image_id(digest),digest)
        for value in ['a'*64,digest.upper(),'sha256:'+'a'*63,'']:
            with self.subTest(value=value),self.assertRaises(m.Stop):m.namespace_image_id(value)

    @unittest.skipUnless(Path('/proc/self/stat').exists(),'requires Linux procfs')
    def test_transient_zombie_children_are_not_runtime_members(self):
        proc=subprocess.Popen([sys.executable,'-c','pass']);self.addCleanup(lambda:proc.wait())
        deadline=time.monotonic()+5
        while time.monotonic()<deadline:
            state=(Path('/proc')/str(proc.pid)/'stat').read_text().rsplit(')',1)[1].split()[0]
            if state=='Z':break
            time.sleep(0.02)
        self.assertEqual(state,'Z')
        self.assertEqual(m.namespace_live_pids([proc.pid,os.getpid()]),[os.getpid()])
        self.assertEqual(m.namespace_live_pids([2**30]),[])

    def test_closed_unit_slice_and_daemon_paths_cannot_touch_host_runtime(self):
        p=self.plan();cfg=m.namespace_config(p);args=m.namespace_unit_args(p,'/reviewed/helper.py')
        self.assertRegex(p['isolation']['slice'],r'^phubdiskrestore[a-f0-9]{24}\.slice$')
        self.assertIn('--slice='+p['isolation']['slice'],args)
        self.assertIn('--property=SendSIGKILL=yes',args);self.assertIn('--property=Restart=no',args)
        # systemd 259 otherwise creates a private mount namespace for PrivateNetwork=yes; the
        # supervisor's initial-namespace proof requires the host mount namespace, while network
        # isolation must remain enabled.
        self.assertIn('--property=PrivateNetwork=yes',args);self.assertIn('--property=PrivateMounts=no',args)
        self.assertIn('--property=MemoryMax=2147483648',args);self.assertIn('--property=TasksMax=256',args)
        self.assertEqual(cfg['hosts'],['unix:///media/.runtime/docker.sock']);self.assertEqual(cfg['cgroup-parent'],p['isolation']['slice'])
        self.assertEqual(cfg['storage-driver'],'vfs');self.assertFalse(cfg['iptables']);self.assertFalse(cfg['live-restore'])
        for key in ['data-root','exec-root','pidfile']:self.assertTrue(cfg[key].startswith('/media/.runtime/'))
        self.assertNotIn('containerd-plugins-namespace',cfg);self.assertNotIn('containerd-plugin-namespace',cfg)
        for endpoint in [cfg['hosts'][0].removeprefix('unix://'),p['isolation']['socket'],
                         p['isolation']['execRoot']+'/containerd/containerd.sock',
                         p['isolation']['execRoot']+'/containerd/debug.sock',
                         p['isolation']['execRoot']+'/containerd/s/'+'f'*64]:
            self.assertLessEqual(len(endpoint.encode()),107)
        self.assertNotIn('containerd',cfg);self.assertNotIn('/run/containerd/containerd.sock',m.encoded(cfg).decode())
        create=m.namespace_container_args(p)
        self.assertEqual(create[create.index('--cgroup-parent')+1],p['isolation']['slice'])
        self.assertIn(NS_IMAGE['Id'],create);self.assertNotIn(m.PG_IMAGE,create)
        self.assertIn('--pull',create);self.assertEqual(create[create.index('--pull')+1],'never')
        bus=m.namespace_slice_args(p)
        self.assertIn('ssa(sv)a(sa(sv))',bus);self.assertEqual(bus[-1],'0')
        self.assertIn('4294967296',bus);self.assertIn('384',bus);self.assertIn('2000000',bus)

    def test_private_socket_uses_fixed_relative_uri_and_owned_mount_cwd(self):
        p=self.plan(); calls=[]
        with patch.object(m,'namespace_socket',return_value={'socket':'custody'}),patch.object(m,'namespace_client_cwd',return_value=Path('/media')) as cwd,patch.object(m,'command',side_effect=lambda args,code,**kwargs:calls.append((args,code,kwargs)) or b'{}'):
            self.assertEqual(m.namespace_docker(p,['info'],'NS_TEST'),b'{}')
        self.assertEqual(calls,[(['/usr/bin/docker','--host','unix:///media/.runtime/docker.sock','info'],'NS_TEST',
            {'environment':{**m.ENV,'DOCKER_HOST':'unix:///media/.runtime/docker.sock'},'cwd':Path('/media')})])
        cwd.assert_called_once_with(p)
        with patch.object(m,'namespace_socket'),patch.object(m,'namespace_client_cwd') as owned,patch.object(m,'command') as command:
            with self.assertRaisesRegex(m.Stop,'NS_DOCKER_CWD_OVERRIDE'):m.namespace_docker(p,['info'],cwd='/foreign')
        owned.assert_not_called();command.assert_not_called()

    def test_private_client_cwd_requires_mounted_receipt_namespace_and_identity(self):
        p=self.plan()
        with patch.object(m,'DiskJournal'),patch.object(m,'namespace_alias_attest',return_value={'mount':{}}) as attest,patch.object(m,'namespace_mask_attest',return_value={'source':{}}) as mask:
            self.assertEqual(m.namespace_client_cwd(p),Path('/media'))
        attest.assert_called_once()
        mask.assert_called_once()
        with patch.object(m,'DiskJournal'),patch.object(m,'namespace_alias_attest',side_effect=m.Stop('NS_ALIAS_IDENTITY')),patch.object(m,'namespace_mask_attest'):
            with self.assertRaisesRegex(m.Stop,'NS_ALIAS_IDENTITY'):m.namespace_client_cwd(p)

    def test_private_daemon_cwd_is_exact_owned_mount(self):
        p=self.plan(); expected=SimpleNamespace(st_dev=1,st_ino=2,st_uid=0,st_gid=0,st_mode=0o40700,st_nlink=2)
        actual=copy.copy(expected)
        with patch.object(m,'namespace_client_cwd',return_value=Path('/owned/mount')),patch.object(m.os,'readlink',return_value='/owned/mount'),patch.object(Path,'stat',return_value=actual),patch.object(Path,'lstat',return_value=expected):
            self.assertEqual(m.namespace_daemon_cwd(p,46),m.storage_identity(expected))
        for link,info in [('/foreign/mount',actual),('/owned/mount',SimpleNamespace(**{**actual.__dict__,'st_ino':3}))]:
            with self.subTest(link=link),patch.object(m,'namespace_client_cwd',return_value=Path('/owned/mount')),patch.object(m.os,'readlink',return_value=link),patch.object(Path,'stat',return_value=info),patch.object(Path,'lstat',return_value=expected):
                with self.assertRaisesRegex(m.Stop,'NS_DAEMON_CWD'):m.namespace_daemon_cwd(p,46)

    def test_network_inode_is_fail_closed_when_process_disappears(self):
        with patch.object(m.os,'stat',side_effect=FileNotFoundError):
            with self.assertRaisesRegex(m.Stop,'NS_NETWORK_READ'):m.namespace_network(46)

    def test_runtime_root_attests_alias_before_any_filesystem_access(self):
        journal=unittest.mock.Mock();journal.find.return_value={}
        with patch.object(m,'namespace_alias_attest',side_effect=m.Stop('NS_ALIAS_NAMESPACE')),patch.object(Path,'mkdir') as mkdir,patch.object(m,'secure') as secure:
            with self.assertRaisesRegex(m.Stop,'NS_ALIAS_NAMESPACE'):m.namespace_runtime_root(self.plan(),journal)
        mkdir.assert_not_called();secure.assert_not_called();journal.add.assert_not_called()

    def test_runtime_root_retains_directory_custody_after_owned_children_and_rejects_replacement(self):
        with tempfile.TemporaryDirectory(prefix='phub-runtime-root-owned-') as directory:
            alias=Path(directory);events={'ALIAS_MOUNTED':{}};journal=unittest.mock.Mock()
            journal.find.side_effect=events.get
            journal.add.side_effect=lambda phase,**value:events.__setitem__(phase,value)
            def local_secure(path,kind,mode):
                info=Path(path).lstat()
                self.assertTrue(stat.S_ISDIR(info.st_mode));self.assertEqual(stat.S_IMODE(info.st_mode),mode)
                return info
            with patch.object(m,'NS_ALIAS',alias),patch.object(m,'namespace_alias_attest') as attest,patch.object(m,'secure',side_effect=local_secure):
                root=m.namespace_runtime_root(self.plan(),journal)
                self.assertEqual(set(events['RUNTIME_ROOT_CREATED']['identity']),{'dev','ino','uid','gid','mode'})
                for name in ['run-containerd','docker-data','docker-exec']:(root/name).mkdir(mode=0o700)
                self.assertEqual(m.namespace_runtime_root(self.plan(),journal),root)
                root.rename(alias/'retained-runtime');root.mkdir(mode=0o700)
                with self.assertRaisesRegex(m.Stop,'NS_RUNTIME_ROOT_DRIFT'):m.namespace_runtime_root(self.plan(),journal)
                self.assertEqual(attest.call_count,3)

    def test_startup_stderr_drain_caps_receipt_payload(self):
        stream=SimpleNamespace(fileno=lambda: 9); captured=bytearray(); chunks=[b'x'*65536,b'y'*8192,b'']
        with patch.object(m.os,'read',side_effect=chunks):
            m.namespace_startup_drain(stream,captured)
        self.assertEqual(len(captured),65536)

    def test_startup_stderr_drain_returns_for_continuously_readable_pipe(self):
        stream=SimpleNamespace(fileno=lambda: 9); captured=bytearray()
        with patch.object(m.os,'read',return_value=b'x'*8192) as read:
            m.namespace_startup_drain(stream,captured)
        self.assertEqual(read.call_count,16);self.assertEqual(len(captured),65536)

    def test_startup_error_receipt_never_persists_stderr(self):
        p=self.plan();saved=[]
        with patch.object(m,'atomic_exclusive',side_effect=lambda _path,raw:saved.append(raw)):
            m.namespace_startup_error(p,'NS_DAEMON_START_EXIT',7,b'private-marker')
        self.assertNotIn(b'private-marker',saved[0]);value=json.loads(saved[0])
        self.assertEqual(set(value),{'schema','operationSha256','code','exitCode','stderrByteCount','truncated','stderrSha256'})

    def test_runtime_mount_classifier_rejects_unowned_descendants_and_netns_drift(self):
        p=self.plan();p['mapperPath']='/dev/mapper/synthetic';j=unittest.mock.Mock()
        j.find.side_effect=lambda phase:{} if phase in ('DAEMON_START_INTENT','RESTORE_CREATE_INTENT','RESTORE_START_INTENT') else None
        rows=[
            {'id':'41','parent':'1','device':'253:7','root':'/','target':'/media','options':['rw','nosuid','nodev','noexec','noatime'],'optional':[],'fstype':'ext4','source':p['mapperPath'],'superOptions':['rw']},
            {'id':'42','parent':'41','device':'253:7','root':'/.runtime/docker-data','target':p['isolation']['dataRoot'],'options':['rw','nosuid','nodev','noexec','noatime'],'optional':['shared:77'],'fstype':'ext4','source':p['mapperPath'],'superOptions':['rw']},
            {'id':'43','parent':'41','device':'0:4','root':'net:[23]','target':p['isolation']['execRoot']+'/netns/'+'a'*12,'options':['rw'],'optional':[],'fstype':'nsfs','source':'nsfs','superOptions':['rw']},
        ]
        inode=SimpleNamespace(st_ino=23,st_dev=4)
        with patch.object(Path,'stat',return_value=inode),patch.object(m.os,'major',return_value=0),patch.object(m.os,'minor',return_value=4):
            value=m.namespace_runtime_mounts(p,j,rows)
        self.assertEqual(value['network'],rows[2])
        with patch.object(Path,'stat',return_value=inode),patch.object(m.os,'major',return_value=0),patch.object(m.os,'minor',return_value=4):
            with self.assertRaisesRegex(m.Stop,'NS_RUNTIME_DESCENDANT'):m.namespace_runtime_mounts(p,j,[*rows,{**rows[1],'id':'44','target':'/media/foreign'}])
        with patch.object(Path,'stat',return_value=SimpleNamespace(st_ino=24,st_dev=4)),patch.object(m.os,'major',return_value=0),patch.object(m.os,'minor',return_value=4):
            with self.assertRaisesRegex(m.Stop,'NS_RUNTIME_NET_IDENTITY'):m.namespace_runtime_mounts(p,j,rows)
        early=unittest.mock.Mock();early.find.side_effect=lambda phase:{} if phase=='DAEMON_START_INTENT' else None
        with self.assertRaisesRegex(m.Stop,'NS_RUNTIME_NET_EARLY'):m.namespace_runtime_mounts(p,early,[rows[0],rows[2]])
        before_start=unittest.mock.Mock();before_start.find.side_effect=lambda phase:{} if phase in ('DAEMON_START_INTENT','RESTORE_CREATE_INTENT') else None
        with self.assertRaisesRegex(m.Stop,'NS_RUNTIME_NET_EARLY'):m.namespace_runtime_mounts(p,before_start,rows)

    def test_lost_remove_ack_with_lingering_netns_stops_before_cleanup(self):
        p=self.plan();events={'DAEMON_START_INTENT':{},'RESTORE_CREATED':{'containerId':'e'*64},
                               'CONTAINER_REMOVE_INTENT':{}}
        journal=unittest.mock.Mock();journal.find.side_effect=events.get;guard=unittest.mock.Mock()
        control=SimpleNamespace(exists=lambda:True)
        with patch.object(m,'disk_image',return_value={'synthetic':True}),patch.object(m,'namespace_control',return_value=control),patch.object(m,'namespace_container_lookup',return_value=None),patch.object(m,'namespace_alias_rows',return_value=[]),patch.object(m,'namespace_runtime_mounts',return_value={'dataRoot':None,'network':{'target':'/media/.runtime/docker-exec/netns/'+'a'*12}}),patch.object(m,'namespace_daemon_stop') as daemon,patch.object(m,'namespace_mask_unmount') as mask,patch.object(m,'namespace_alias_unmount') as alias,patch.object(m,'disk_cleanup_storage') as storage:
            with self.assertRaisesRegex(m.Stop,'NS_RUNTIME_UNBOUND'):m.namespace_cleanup(p,namespace_operation(),journal,guard)
        journal.once.assert_not_called();guard.assert_not_called();daemon.assert_not_called();mask.assert_not_called();alias.assert_not_called();storage.assert_not_called()

    def test_source_restart_is_not_adopted_and_is_detected_before_mutation(self):
        p=self.plan();frozen={'pid':44,'startTicks':'123','mountNamespace':11}
        with patch.object(m,'DiskJournal') as journal,patch.object(m,'namespace_source_daemon',return_value={**frozen,'startTicks':'124'}):
            journal.return_value.find.return_value={'identity':frozen}
            with self.assertRaisesRegex(m.Stop,'NS_SOURCE_DAEMON_DRIFT'):m.namespace_frozen_source(p)

    def test_enter_rejects_wrong_caller_and_closes_fd_even_when_target_open_fails(self):
        from contextlib import ExitStack
        p=self.plan();ad={'sourceDaemon':{'mountNamespace':11},'supervisor':{'process':{'pid':45,'mountNamespace':12}}}
        for inode,side in [(99,[7]),(11,[7,OSError('synthetic target disappearance')])]:
            with self.subTest(inode=inode),ExitStack() as stack:
                stack.enter_context(patch.object(m,'namespace_admission',return_value=ad))
                stack.enter_context(patch.object(m.os,'open',side_effect=side))
                stack.enter_context(patch.object(m.os,'fstat',return_value=SimpleNamespace(st_ino=inode)))
                closed=stack.enter_context(patch.object(m.os,'close'));switch=stack.enter_context(patch.object(m,'namespace_syscall'))
                with self.assertRaises((m.Stop,OSError)):
                    with m.namespace_enter(p,namespace_operation()):self.fail('must not enter')
                closed.assert_called_once_with(7);switch.assert_not_called()

    def test_release_requires_cleanup_and_never_stops_an_unproven_unit(self):
        p=self.plan()
        with patch.object(m,'command') as cmd:
            journal=unittest.mock.Mock();journal.find.side_effect=lambda phase: {} if phase=='NAMESPACE_SLICE_START_INTENT' else None
            with self.assertRaisesRegex(m.Stop,'NS_RELEASE_PREREQUISITES'):m.namespace_release(p,namespace_operation(),journal)
            cmd.assert_not_called()

    def test_every_unit_property_drift_stops_before_cgroup_or_daemon_use(self):
        f=namespace_fixture();p=f['value']['plan'];u=f['value']['readback']['isolation']['admission']['supervisor']['unit']
        for key in m.NS_UNIT_KEYS:
            bad={**u,key:'foreign'}
            with self.subTest(key=key),patch.object(m,'namespace_unit',return_value=bad),patch.object(m,'namespace_process') as proc:
                with self.assertRaises((m.Stop,ValueError)):m.namespace_supervisor_identity(p,namespace_operation(True))
                proc.assert_not_called()

    def test_managed_containerd_rejects_host_socket_foreign_process_and_config(self):
        f=namespace_fixture();p=f['value']['plan'];i=f['value']['readback']['isolation'];a=i['admission'];managed=i['managed']
        members=[a['supervisor']['process'],i['process'],managed['containerd'],*managed['shims']]
        cfg={'version':2,'root':managed['config']['root'],'state':managed['config']['state'],'grpc':{'address':managed['config']['address']},'disabled_plugins':['io.containerd.grpc.v1.cri']}
        import tomllib
        for key,value in [('grpc',{'address':'/run/containerd/containerd.sock'}),('root','/var/lib/containerd'),('imports',['/etc/containerd/config.toml']),('proxy_plugins',{'foreign':{}})]:
            with self.subTest(key=key),patch.object(m,'namespace_members',return_value=[v['pid'] for v in members]),patch.object(m,'namespace_process',side_effect=lambda pid:next(v for v in members if v['pid']==pid)),patch.object(m,'namespace_network',return_value=22),patch.object(m,'read_secure',return_value=b'synthetic'),patch.object(tomllib,'loads',return_value={**cfg,key:value}):
                with self.assertRaises(m.Stop):m.namespace_managed(p,a,i['process'])
        extra=copy.deepcopy(managed['containerd']);extra['pid']=88;extra['executable']='/usr/bin/runc'
        allmembers=[*members,extra]
        with patch.object(m,'namespace_members',return_value=[v['pid'] for v in allmembers]),patch.object(m,'namespace_process',side_effect=lambda pid:next(v for v in allmembers if v['pid']==pid)),patch.object(m,'namespace_network',return_value=22),patch.object(m,'read_secure',return_value=b'synthetic'),patch.object(tomllib,'loads',return_value=cfg):
            with self.assertRaisesRegex(m.Stop,'NS_SHIM_CUSTODY'):m.namespace_managed(p,a,i['process'])

    def test_daemon_no_start_request_is_reconciled_without_private_api_or_replay(self):
        p=self.plan();journal=unittest.mock.Mock();journal.find.side_effect=lambda phase:{}if phase=='DAEMON_START_INTENT' else None
        with patch.object(m,'namespace_control',return_value=Path('/proc/phub-synthetic-absent')),patch.object(m,'namespace_daemon_absent') as absent,patch.object(m,'namespace_container_lookup') as lookup,patch.object(m,'command') as cmd:
            m.namespace_daemon_stop(p,namespace_operation(),journal)
            absent.assert_called_once();lookup.assert_not_called();cmd.assert_not_called();journal.once.assert_called_with('DAEMON_STOPPED',neverStarted=True)

    def test_quiescence_reaps_adopted_zombie_then_waits_for_lingering_child(self):
        p=self.plan();order=[]
        with patch.object(m.os,'waitpid',side_effect=[(88,0),(0,0),ChildProcessError(),ChildProcessError()]) as wait,patch.object(m,'namespace_daemon_absent',side_effect=[m.Stop('NS_DAEMON_CHILDREN_REMAIN'),None]) as absent,patch.object(m.time,'sleep',side_effect=lambda _:order.append('wait')):
            m.namespace_daemon_quiescence(p,namespace_operation())
            self.assertEqual(wait.call_count,4);self.assertEqual(absent.call_count,2);self.assertEqual(order,['wait'])

    def test_child_exit_between_reap_and_empty_cgroup_read_requires_echild_before_receipt(self):
        p=self.plan()
        with patch.object(m.os,'waitpid',side_effect=[(0,0),(88,0),ChildProcessError(),ChildProcessError()]) as wait,patch.object(m,'namespace_daemon_absent') as absent,patch.object(m.time,'sleep') as delay:
            m.namespace_daemon_quiescence(p,namespace_operation())
            self.assertEqual(wait.call_count,4);self.assertEqual(absent.call_count,2);delay.assert_called_once()

    def test_quiescence_timeout_and_foreign_drift_never_publish_exit_receipt(self):
        p=self.plan()
        for code in ['NS_DAEMON_CHILDREN_REMAIN','NS_UNIT_CUSTODY']:
            with self.subTest(code=code),patch.object(m.os,'waitpid',side_effect=ChildProcessError()),patch.object(m,'namespace_daemon_absent',side_effect=m.Stop(code)),patch.object(m.time,'monotonic',side_effect=[1,12]):
                with self.assertRaises(m.Stop):m.namespace_daemon_quiescence(p,namespace_operation())
        with patch.object(m,'namespace_daemon_quiescence',side_effect=m.Stop('NS_DAEMON_QUIESCENCE_UNKNOWN')),patch.object(m,'atomic_exclusive') as write:
            with self.assertRaises(m.Stop):m.namespace_daemon_exit(p,namespace_operation(),{'process':{'pid':46}},0)
            write.assert_not_called()

    def test_exit_receipt_is_written_only_after_quiescence(self):
        p=self.plan();order=[]
        with patch.object(m,'namespace_daemon_quiescence',side_effect=lambda *a:order.append('quiescence')),patch.object(m,'read_secure',return_value=b'plan'),patch.object(m,'atomic_exclusive',side_effect=lambda *a:order.append('receipt')):
            m.namespace_daemon_exit(p,namespace_operation(),{'process':{'pid':46}},0)
        self.assertEqual(order,['quiescence','receipt'])

    def test_actual_unit_and_slice_stop_ack_loss_terminalizes_only_after_readback(self):
        from contextlib import ExitStack
        f=namespace_fixture();p=f['value']['plan'];a=f['value']['readback']['isolation']['admission'];sl=a['supervisor']['slice'];original_stat=m.os.stat;original_exists=Path.exists
        for action in ['NS_UNIT_STOP','NS_SLICE_STOP']:
            for applied in (False,True):
                with self.subTest(action=action,applied=applied):
                    events={'NAMESPACE_SLICE_START_INTENT':{},'NAMESPACE_SLICE_READY':{'identity':sl},'NAMESPACE_UNIT_START_INTENT':{},
                            'NAMESPACE_STORAGE_CLEANED':{},'DAEMON_START_INTENT':{},'DAEMON_STOPPED':{}}
                    state={'unit':True,'slice':True,'fault':True};calls=[]
                    def record(phase,**metadata):events.setdefault(phase,metadata)
                    def command(args,code,**kwargs):
                        calls.append(code)
                        if state['fault'] and code==action and not applied:raise m.Stop('SYNTHETIC_ACK_UNKNOWN')
                        state['unit'if code=='NS_UNIT_STOP' else 'slice']=False
                        if state['fault'] and code==action:raise m.Stop('SYNTHETIC_ACK_UNKNOWN')
                    journal=unittest.mock.Mock();journal.find.side_effect=events.get;journal.add.side_effect=record;journal.once.side_effect=record
                    with ExitStack()as stack:
                        stack.enter_context(patch.object(m,'namespace_frozen_source',return_value=a['sourceDaemon']))
                        stack.enter_context(patch.object(m.os,'stat',side_effect=lambda path,*args,**kwargs:SimpleNamespace(st_ino=11)if str(path)=='/proc/self/ns/mnt'else original_stat(path,*args,**kwargs)))
                        stack.enter_context(patch.object(m.os.path,'lexists',return_value=False))
                        # Synthetic PIDs/cgroups never read the real Linux runner inventory.
                        stack.enter_context(patch.object(Path,'exists',new=lambda path:False if str(path)=='/proc/45' or str(path).startswith('/sys/fs/cgroup/phubdiskrestore') else original_exists(path)))
                        stack.enter_context(patch.object(m,'namespace_admission',return_value=a))
                        stack.enter_context(patch.object(m,'namespace_unit',side_effect=lambda _:{**a['supervisor']['unit']}if state['unit']else {'LoadState':'not-found','ActiveState':'inactive','MainPID':'0'}))
                        stack.enter_context(patch.object(m,'namespace_slice',return_value=sl))
                        stack.enter_context(patch.object(m,'namespace_show',side_effect=lambda *args:sl['unit']if state['slice']else slice_terminal_fixture('not-found')))
                        stack.enter_context(patch.object(m,'namespace_require_no_unit_file'))
                        stack.enter_context(patch.object(m,'namespace_members',side_effect=lambda _: [45]if state['unit']else []))
                        stack.enter_context(patch.object(m,'command',side_effect=command))
                        with self.assertRaises(m.Stop):m.namespace_release(p,namespace_operation(True),journal)
                        self.assertNotIn('NAMESPACE_SLICE_RELEASED',events)
                        count=calls.count(action);state['fault']=False;m.namespace_release(p,namespace_operation(True),journal)
                        self.assertEqual(calls.count(action),count+(0 if applied else 1))
                        self.assertIn('NAMESPACE_RELEASED',events);self.assertIn('NAMESPACE_SLICE_RELEASED',events)

    def test_actual_daemon_stop_lost_ack_uses_same_request_and_exit_receipt_without_replay(self):
        from contextlib import ExitStack
        for applied,drift in [(False,False),(True,False),(True,True)]:
            with self.subTest(applied=applied,drift=drift),tempfile.TemporaryDirectory(prefix='phub-ns-stop-ack-') as directory:
                f=namespace_fixture();p=f['value']['plan'];p['isolation']['controlRoot']=directory
                i=f['value']['readback']['isolation'];i['managed']['shims']=[];state={'active':True,'fault':True};events={'DAEMON_START_INTENT':{}}
                for name in ['daemon-start.json','daemon-receipt.json']:Path(directory,name).write_bytes(b'{}')
                journal=unittest.mock.Mock();journal.find.side_effect=events.get
                def record(phase,**metadata):events.setdefault(phase,metadata)
                journal.add.side_effect=record;journal.once.side_effect=record
                def read(path,*args):return b'plan' if str(path).endswith('/disk-plan.json') else Path(path).read_bytes()
                def wait(path,predicate,seconds):
                    if not state['fault'] or applied:
                        state['active']=False;process=copy.deepcopy(i['process'])
                        if drift:process['startTicks']='99999'
                        Path(path).write_bytes(m.encoded({'schema':'PHUB_PRIVATE_DAEMON_EXIT_V1','operationSha256':p['operationSha256'],
                            'planSha256':m.digest(b'plan'),'process':process,'exitCode':0}))
                    if state['fault']:raise m.Stop('SYNTHETIC_ACK_UNKNOWN')
                    return json.loads(Path(path).read_bytes())
                def absent(*args):m.need(not state['active'],'NS_DAEMON_CHILDREN_REMAIN')
                with ExitStack() as stack:
                    stack.enter_context(patch.object(m,'read_secure',side_effect=read))
                    stack.enter_context(patch.object(m,'secure',side_effect=lambda path,*args:Path(path).lstat()))
                    stack.enter_context(patch.object(m,'rename_noreplace',side_effect=lambda source,dest:os.rename(source,dest)))
                    stack.enter_context(patch.object(m,'namespace_container_lookup',return_value=None))
                    stack.enter_context(patch.object(m,'namespace_daemon_identity',return_value=i))
                    stack.enter_context(patch.object(m,'namespace_wait',side_effect=wait))
                    stack.enter_context(patch.object(m,'namespace_daemon_absent',side_effect=absent))
                    command=stack.enter_context(patch.object(m,'command'))
                    with self.assertRaisesRegex(m.Stop,'SYNTHETIC_ACK_UNKNOWN'):m.namespace_daemon_stop(p,namespace_operation(True),journal)
                    request=Path(directory,'daemon-stop.json').read_bytes();state['fault']=False
                    if drift:
                        with self.assertRaisesRegex(m.Stop,'NS_DAEMON_EXIT'):m.namespace_daemon_stop(p,namespace_operation(True),journal)
                        self.assertNotIn('DAEMON_STOPPED',events)
                    else:
                        m.namespace_daemon_stop(p,namespace_operation(True),journal);self.assertIn('DAEMON_STOPPED',events)
                    self.assertEqual(Path(directory,'daemon-stop.json').read_bytes(),request);command.assert_not_called()

    def test_native_tuple_is_atomic_exact_and_matches_javascript(self):
        rows=list(m.API_WORKER_NATIVE_BOOKINGS_PATCH.values())
        raw=lambda items:b''.join((':'+v['oldMode']+' '+v['newMode']+' '+v['oldOid']+' '+v['newOid']+' '+v['status']+'\0'+v['path']+'\0').encode()for v in items)
        self.assertEqual(len(rows),20);m.validate_migration_controller_delta(raw(rows))
        for case in [rows[:-1],rows+[rows[0]],*[rows[:i]+[dict(rows[i],newOid='f'*40)]+rows[i+1:]for i in range(20)],
                     [dict(rows[0],newMode='100755')]+rows[1:], [dict(rows[0],status='D')]+rows[1:]]:
            with self.subTest(case=case[0]['path']),self.assertRaises(m.Stop):m.validate_migration_controller_delta(raw(case))
        import subprocess
        js="import {API_WORKER_NATIVE_BOOKINGS_PATCH as p} from './scripts/timeweb-api-worker-contract.js';process.stdout.write(JSON.stringify(p));"
        result=subprocess.run([shutil.which('node'),'--input-type=module','-e',js],cwd=Path(__file__).parents[1],env={'PATH':os.environ.get('PATH','')},capture_output=True,check=True)
        self.assertEqual(json.loads(result.stdout),rows)


class NamespaceScenario(DiskScenario):
    """Real source/backup journal and publication; all kernel/daemon primitives are mocks."""
    def __init__(self,directory,post=False,fault=None):
        super().__init__(directory,post,fault)
        self.op['schema']=m.NS_POST_SCHEMA if post else m.NS_PRE_SCHEMA
        self.op['confirmation']=namespace_operation(post)['confirmation'];self.request.write_bytes(m.encoded(self.op))
        with patch.object(m,'ROOT',self.root):self.plan=m.namespace_plan(self.op,m.encoded(self.op),m.namespace_sizing(1024,10**12,50*1024**3,NS_IMAGE),NS_IMAGE)
        self.unit=False;self.daemon=False;self.private=False;self.privcalls=[];self.host_collision=False;self.unit_receipt=False

    def docker(self,args,code='DOCKER_READ',**kwargs):
        if args[:2]==['image','inspect']:
            return m.encoded(NS_IMAGE if m.NS_IMAGE_FORMAT in args else {'Os':'linux','Architecture':'amd64','RepoDigests':[m.PG_IMAGE]})
        if args[0]=='ps' and '--filter' not in args:
            return ('\n'.join([self.runtime_api['id'],m.PG_ID]+([self.container] if self.host_collision and self.created else []))).encode()
        return super().docker(args,code,**kwargs)

    def private_docker(self,plan,args,code='NS_READ',**kwargs):
        assert self.unit and self.daemon and self.private, 'private client before daemon/readiness'
        assert m.PG_ID not in args and m.SOURCE_DUMP not in args, 'source crossed private socket'
        self.privcalls.append(args)
        if args[0]=='ps':return self.container.encode() if self.created else b''
        return DiskScenario.docker(self,args,code,**kwargs)

    def row(self,plan,image_id=None):
        if not self.created:return None
        state='running'if self.running else 'exited'if self.stopped else 'created'
        row=disk_restore_row({**plan,'mount':plan['isolation']['pgdata']},self.container,state)
        row['Image']=row['Config']['Image']=image_id or NS_IMAGE['Id'];row['HostConfig'].update(CgroupParent=plan['isolation']['slice'],CgroupnsMode='private')
        return row

    def start(self,p,op,j):
        Path(p['isolation']['controlRoot']).mkdir(mode=0o700)
        j.add('NAMESPACE_SLICE_START_INTENT');self.trip('NS_SLICE_START');self.trip('NS_SLICE_START',True)
        j.add('NAMESPACE_SLICE_READY',identity={'synthetic':True})
        j.add('NAMESPACE_UNIT_START_INTENT');self.trip('NS_UNIT_START');self.unit=True;self.trip('NS_UNIT_START',True)
        self.unit_receipt=True;j.add('NAMESPACE_READY',receipt={'synthetic':True})

    def enter(self,p,op):
        from contextlib import contextmanager
        @contextmanager
        def owned():
            assert self.unit
            self.private=True
            try:yield {'synthetic':True}
            finally:self.private=False
        return owned()

    def admission(self,*args):
        m.need(self.unit_receipt,'NS_NAMESPACE_RECEIPT_MANUAL_STOP')
        return {'synthetic':True}

    def alias_baseline(self,*args):
        return {'dev':64775,'ino':7002,'uid':0,'gid':0,'mode':0o40755,'nlink':2}

    def alias_mount(self,p,j):
        j.add('ALIAS_MOUNT_INTENT');j.add('ALIAS_MOUNTED',alias={'synthetic':True})

    def alias_unmount(self,p,j):
        if j.find('ALIAS_MOUNT_INTENT') is not None:
            j.once('ALIAS_UNMOUNT_INTENT');j.once('ALIAS_UNMOUNTED')

    def mask_baseline(self,*args):
        return {'dev':28,'ino':3582,'uid':0,'gid':0,'mode':0o40711}

    def mask_mount(self,p,j):
        j.add('CONTAINERD_MASK_INTENT');j.add('CONTAINERD_MASKED',mask={'synthetic':True})

    def mask_unmount(self,p,j):
        if j.find('CONTAINERD_MASK_INTENT') is not None:
            j.once('CONTAINERD_MASK_UNMOUNT_INTENT');j.once('CONTAINERD_MASK_UNMOUNTED')

    def daemon_start(self,p,op,j):
        assert self.mounted and self.private
        j.add('DAEMON_START_INTENT');self.trip('NS_DAEMON_REQUEST')
        m.atomic_exclusive(m.namespace_control(p,'daemon-start.json'),b'{}');self.daemon=True;self.trip('NS_DAEMON_REQUEST',True)
        m.atomic_exclusive(m.namespace_control(p,'daemon-receipt.json'),b'{}');j.add('DAEMON_READY',identity={'synthetic':True})

    def image_transfer(self,p,op,j):
        assert self.daemon;j.add('IMAGE_TRANSFER_INTENT');self.trip('NS_IMAGE_TRANSFER');self.trip('NS_IMAGE_TRANSFER',True);j.add('IMAGE_LOADED',source=NS_IMAGE,imported=NS_IMAGE)

    def attest(self,p,op,j):
        return {'storage':m.disk_storage_attest(p,j),'container':self.row(p,m.namespace_current_image_id(p,j)),'synthetic':True}

    def daemon_stop(self,p,op,j):
        assert not self.created
        j.once('DAEMON_STOP_INTENT');self.daemon=False;j.once('DAEMON_STOPPED')

    def release(self,p,op,j):
        assert not self.private and not self.created and not self.daemon and not self.mounted and self.loop is None and self.mapper is None
        assert j.find('NAMESPACE_STORAGE_CLEANED') is not None
        j.once('NAMESPACE_RELEASE_INTENT');self.unit=False;j.once('NAMESPACE_RELEASED');j.once('NAMESPACE_SLICE_RELEASE_INTENT');j.once('NAMESPACE_SLICE_RELEASED')

    def invoke(self,reconcile=False):
        from contextlib import ExitStack
        original_stat=m.os.stat
        def stat_value(path,*args,**kwargs):
            if str(path)=='/proc/self/ns/mnt':return SimpleNamespace(st_ino=11)
            return original_stat(path,*args,**kwargs)
        with ExitStack() as stack:
            for name,fn in [('namespace_source_daemon',lambda:{'pid':44,'startTicks':'123','mountNamespace':11}),
                ('namespace_frozen_source',lambda p:{'pid':44,'startTicks':'123','mountNamespace':11}),('namespace_start',self.start),
                ('namespace_enter',self.enter),('namespace_admission',self.admission),('namespace_daemon_start',self.daemon_start),
                ('namespace_docker',self.private_docker),('namespace_container_lookup',self.row),('namespace_image_transfer',self.image_transfer),
                ('namespace_running_attestation',self.attest),('namespace_daemon_stop',self.daemon_stop),('namespace_release',self.release)]:
                stack.enter_context(patch.object(m,name,side_effect=fn))
            stack.enter_context(patch.object(m,'namespace_alias_baseline',side_effect=self.alias_baseline))
            stack.enter_context(patch.object(m,'namespace_alias_mount',side_effect=self.alias_mount))
            stack.enter_context(patch.object(m,'namespace_alias_unmount',side_effect=self.alias_unmount))
            stack.enter_context(patch.object(m,'namespace_mask_baseline',side_effect=self.mask_baseline))
            stack.enter_context(patch.object(m,'namespace_mask_mount',side_effect=self.mask_mount))
            stack.enter_context(patch.object(m,'namespace_mask_unmount',side_effect=self.mask_unmount))
            stack.enter_context(patch.object(m,'namespace_runtime_mounts_empty'))
            stack.enter_context(patch.object(m,'namespace_runtime_mounts',return_value={'dataRoot':None,'network':None}))
            stack.enter_context(patch.object(m,'namespace_alias_rows',return_value=[]))
            stack.enter_context(patch.object(m,'namespace_network',return_value=21))
            stack.enter_context(patch.object(m.os,'stat',side_effect=stat_value))
            stack.enter_context(patch.object(m,'reconcile_disk',side_effect=m.reconcile_namespace))
            return super().invoke(reconcile)


class NamespacePipelineTests(unittest.TestCase):
    def scenario(self,post=False,fault=None):
        tmp=tempfile.TemporaryDirectory(prefix='phub-namespace-backup-mock-');self.addCleanup(tmp.cleanup)
        return NamespaceScenario(tmp.name,post,fault)

    def test_pre99_and_post101_use_host_dump_and_private_restore_then_publish_after_release(self):
        for post in (False,True):
            with self.subTest(post=post):
                s=self.scenario(post);result=s.invoke();self.assertEqual(result['status'],'BACKUP_RESTORE_VERIFIED')
                self.assertFalse(s.unit or s.created or s.daemon);self.assertFalse((s.root/'standard/active').exists())
                self.assertTrue(any(m.SOURCE_DUMP in args for args in s.calls))
                self.assertFalse(any(m.SOURCE_DUMP in args for args in s.privcalls))
                phases=[v['phase']for v in s.journal().events]
                self.assertLess(phases.index('NAMESPACE_SLICE_RELEASED'),phases.index('PUBLISHED'))
                for file in Path(s.plan['work']).rglob('*.json'):self.assertNotIn(s.secret,file.read_bytes())

    def test_matching_host_container_is_never_hidden_by_private_restore_reference(self):
        s=self.scenario();s.host_collision=True
        with self.assertRaisesRegex(m.Stop,'CONTAINER_BOUNDARY_DRIFT'):s.invoke()
        self.assertTrue((s.root/'standard/active').exists())
        self.assertFalse(Path(s.plan['canonical']).exists())

    def test_new_start_ack_windows_preserve_lock_and_do_not_replay_creation(self):
        for code in ['NS_SLICE_START','NS_UNIT_START','NS_DAEMON_REQUEST']:
            for after in (False,True):
                with self.subTest(code=code,after=after):
                    s=self.scenario(fault=('after:'if after else 'before:')+code)
                    with self.assertRaises(m.Stop):s.invoke()
                    self.assertTrue((s.root/'standard/active').exists());s.fault=None
                    if code=='NS_DAEMON_REQUEST' and not after:
                        s.invoke(True);self.assertFalse((s.root/'standard/active').exists())
                    else:
                        with self.assertRaises(m.Stop):s.invoke(True)
                        self.assertTrue((s.root/'standard/active').exists())
                    self.assertFalse(Path(s.plan['canonical']).exists());self.assertFalse(s.created)

    def test_private_create_start_remove_ack_loss_reconciles_by_lookup_without_replay(self):
        for code in ['DISK_RESTORE_CREATE','DISK_RESTORE_START','NS_CONTAINER_STOP','NS_CONTAINER_REMOVE']:
            for after in (False,True):
                with self.subTest(code=code,after=after):
                    s=self.scenario(fault=('after:'if after else 'before:')+code)
                    with self.assertRaises(m.Stop):s.invoke()
                    self.assertTrue((s.root/'standard/active').exists())
                    before=[a for a in s.privcalls if a[0] in ('create','start') or 'pg_restore' in a]
                    s.fault=None;s.invoke(True)
                    self.assertEqual(before,[a for a in s.privcalls if a[0] in ('create','start') or 'pg_restore' in a])
                    self.assertFalse(s.created or s.daemon or s.unit)

    def test_partial_image_transfer_never_creates_a_container_or_replays_transfer(self):
        for after in (False,True):
            with self.subTest(after=after):
                s=self.scenario(fault=('after:'if after else 'before:')+'NS_IMAGE_TRANSFER')
                with self.assertRaises(m.Stop):s.invoke()
                self.assertIsNotNone(s.journal().find('IMAGE_TRANSFER_INTENT'));self.assertIsNone(s.journal().find('IMAGE_LOADED'))
                s.fault=None;s.invoke(True)
                self.assertFalse(any(a[0]=='create' for a in s.privcalls));self.assertFalse(Path(s.plan['canonical']).exists())

    def test_phase_interruptions_preserve_lock_and_reconcile_never_replays_dump_restore(self):
        for phase in ['NAMESPACE_READY','DUMP_VERIFIED','MOUNTED','ALIAS_MOUNTED','CONTAINERD_MASKED','DAEMON_READY','IMAGE_LOADED','RESTORE_CREATED','RESTORE_STARTED',
                      'RESTORE_VERIFIED','PUBLISH_READY','CONTAINER_REMOVED','DAEMON_STOPPED','NAMESPACE_STORAGE_CLEANED','NAMESPACE_RELEASED','PUBLISHED']:
            with self.subTest(phase=phase):
                s=self.scenario(fault='after:PHASE_'+phase)
                with self.assertRaises(m.Stop):s.invoke()
                self.assertTrue((s.root/'standard/active').exists())
                before=len([a for a in s.calls if m.SOURCE_DUMP in a])+len([a for a in s.privcalls if 'pg_restore' in a])
                s.fault=None;s.invoke(True)
                after=len([a for a in s.calls if m.SOURCE_DUMP in a])+len([a for a in s.privcalls if 'pg_restore' in a])
                self.assertEqual(before,after);self.assertFalse((s.root/'standard/active').exists())




def slice_terminal_fixture(load='loaded'):
    return {'LoadState':load,'ActiveState':'inactive','SubState':'dead','ControlGroup':'',
        'Transient':'no','MemoryMax':'infinity','MemorySwapMax':'infinity','TasksMax':'infinity',
        'CPUQuotaPerSecUSec':'infinity','FragmentPath':'','SourcePath':'','DropInPaths':'',
        'UnitFileState':'','Job':'','InvocationID':''}


class NamespaceSliceTerminalTests(unittest.TestCase):
    def test_exact_implicit_and_not_found_terminal_properties(self):
        for load in ('loaded','not-found'):
            with self.subTest(load=load):
                value=slice_terminal_fixture(load)
                self.assertEqual(m.namespace_slice_terminal_properties(value),value)

    def test_every_foreign_terminal_property_and_missing_extra_fields_fail(self):
        fields={'LoadState':'error','ActiveState':'active','SubState':'running','ControlGroup':'/foreign',
            'Transient':'yes','MemoryMax':'4096','MemorySwapMax':'0','TasksMax':'384',
            'CPUQuotaPerSecUSec':'2s','FragmentPath':'/etc/systemd/system/foreign.slice',
            'SourcePath':'/run/foreign','DropInPaths':'/run/systemd/foreign.conf',
            'UnitFileState':'static','Job':'123','InvocationID':'a'*32}
        for key,value in fields.items():
            with self.subTest(key=key),self.assertRaises(m.Stop):
                m.namespace_slice_terminal_properties({**slice_terminal_fixture(),key:value})
        for value in ({k:v for k,v in slice_terminal_fixture().items()if k!='Job'},
                      {**slice_terminal_fixture(),'foreign':''},None):
            with self.subTest(value=value),self.assertRaises(m.Stop):m.namespace_slice_terminal_properties(value)

    def test_terminal_requires_existing_owned_release_history_and_absent_files_cgroups_members(self):
        from contextlib import ExitStack
        p=namespace_fixture()['value']['plan']
        initial={'NAMESPACE_SLICE_READY':{},'NAMESPACE_SLICE_RELEASE_INTENT':{},
            'NAMESPACE_STORAGE_CLEANED':{},'NAMESPACE_UNIT_START_INTENT':{},'NAMESPACE_RELEASED':{}}
        for drift in [None,*[k for k in initial if k!='NAMESPACE_UNIT_START_INTENT'],'cgroup','member','unit-file']:
            with self.subTest(drift=drift),ExitStack()as stack:
                events=dict(initial)
                if drift in events:events.pop(drift)
                journal=unittest.mock.Mock();journal.find.side_effect=events.get
                stack.enter_context(patch.object(m,'namespace_show',return_value=slice_terminal_fixture()))
                stack.enter_context(patch.object(m.os.path,'lexists',return_value=drift=='cgroup'))
                stack.enter_context(patch.object(m,'namespace_members',return_value=[99]if drift=='member'else []))
                rows=(p['isolation']['slice']+' static -\n')if drift=='unit-file'else 'system.slice static -\n'
                cmd=stack.enter_context(patch.object(m,'command',return_value=rows.encode()))
                if drift:
                    with self.assertRaises(m.Stop):m.namespace_slice_terminal(p,journal)
                else:self.assertEqual(m.namespace_slice_terminal(p,journal),slice_terminal_fixture())
                self.assertFalse(any(c.args[0][1]=='stop'for c in cmd.call_args_list))
                journal.add.assert_not_called();journal.once.assert_not_called()

    def test_actual_resume_from_slice_release_intent_is_read_only_except_journal_completion(self):
        from contextlib import ExitStack
        f=namespace_fixture();p=f['value']['plan'];a=f['value']['readback']['isolation']['admission']
        events={'NAMESPACE_SLICE_START_INTENT':{},'NAMESPACE_SLICE_READY':{'identity':a['supervisor']['slice']},
            'NAMESPACE_UNIT_START_INTENT':{},'NAMESPACE_RELEASED':{},'NAMESPACE_STORAGE_CLEANED':{},
            'NAMESPACE_SLICE_RELEASE_INTENT':{}}
        journal=unittest.mock.Mock();journal.find.side_effect=events.get;added=[]
        def record(phase,**metadata):events.setdefault(phase,metadata);added.append(phase)
        journal.once.side_effect=record;journal.add.side_effect=record;original=m.os.stat
        with ExitStack()as stack:
            stack.enter_context(patch.object(m,'namespace_frozen_source',return_value=a['sourceDaemon']))
            stack.enter_context(patch.object(m.os,'stat',side_effect=lambda path,*args,**kw:SimpleNamespace(st_ino=11)if str(path)=='/proc/self/ns/mnt'else original(path,*args,**kw)))
            stack.enter_context(patch.object(m.os.path,'lexists',return_value=False))
            stack.enter_context(patch.object(m,'namespace_members',return_value=[]))
            stack.enter_context(patch.object(m,'namespace_show',side_effect=lambda name,keys:{k:slice_terminal_fixture()[k]for k in keys}))
            stack.enter_context(patch.object(m,'command',return_value=b'system.slice static -\n'))
            stop=stack.enter_context(patch.object(m,'namespace_unit'));adopt=stack.enter_context(patch.object(m,'namespace_admission'))
            m.namespace_release(p,namespace_operation(),journal);m.namespace_release(p,namespace_operation(),journal)
            stop.assert_not_called();adopt.assert_not_called()
        self.assertEqual(added,['NAMESPACE_SLICE_RELEASED'])

    def test_canonical_reconciler_completes_metadata_after_exact_storage_release_without_repeating_cleanup(self):
        with tempfile.TemporaryDirectory(prefix='phub-slice-terminal-resume-')as directory:
            s=NamespaceScenario(directory,fault='after:DISK_MAPPER_OPEN')
            with self.assertRaises(m.Stop):s.invoke()
            s.fault=None;canonical_release=m.namespace_release
            def interrupt(p,op,j):
                j.once('NAMESPACE_RELEASE_INTENT');s.unit=False;j.once('NAMESPACE_RELEASED')
                j.once('NAMESPACE_SLICE_RELEASE_INTENT');raise m.Stop('NS_SLICE_RELEASE_UNPROVEN')
            s.release=interrupt
            with self.assertRaises(m.Stop):s.invoke(True)
            self.assertEqual(s.journal().events[-1]['phase'],'NAMESPACE_SLICE_RELEASE_INTENT')
            self.assertFalse(s.mapper or s.loop or s.unit);self.assertFalse(Path(s.plan['image']).exists())
            calls=len(s.calls);private=len(s.privcalls);s.release=canonical_release
            with patch.object(m,'namespace_require_no_unit_file'),patch.object(m,'namespace_members',return_value=[]),patch.object(m,'namespace_show',side_effect=lambda name,keys:{k:slice_terminal_fixture()[k]for k in keys}):
                result=s.invoke(True)
            self.assertEqual(result['status'],'DISK_RECONCILED');self.assertEqual(s.journal().events[-1]['phase'],'RECONCILED')
            self.assertFalse((s.root/'standard/active').exists())
            self.assertTrue((Path(s.plan['work'])/'database.pgcustom.incoming').exists());self.assertTrue((Path(s.plan['work'])/'backup-operation.json').exists())
            self.assertEqual(s.privcalls[private:],[])
            self.assertFalse(any(a[0]in (m.DISK_TOOLS['mkfs'],m.DISK_TOOLS['mount']) or 'luksFormat'in a or a[0]==m.DISK_TOOLS['crypt']and a[1]in ('open','close') or a[0]==m.DISK_TOOLS['loop']and '--detach'in a for a in s.calls[calls:]))



class NotificationSupervisorAuthorityTests(unittest.TestCase):
    def setUp(self):
        temporary=tempfile.TemporaryDirectory(prefix='phub-notification-supervisor-')
        self.addCleanup(temporary.cleanup);self.root=Path(temporary.name)
        self.op={**copy.deepcopy(OP),'schema':m.NOTIFICATION_PRE105_SCHEMA,'profile':'production',
            'toolCommit':OP['controllerSha'],'releaseId':OP['controllerSha']+'-100-1','controllerSourceCiRunId':'100',
            'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256,'packageDescriptorSha256':'a'*64,'catalogsSha256':'b'*64,
            'expectedApi':{**API,'image':m.WEB8158_IMAGE,'imageId':m.WEB8158_IMAGE.split('@')[1],
                           'revision':m.MIGRATION_BASE_SHA,'releaseId':m.API_WORKER_CANDIDATE},
            'confirmation':'BACKUP_RESTORE_NOTIFICATION_PRE102_PRIVATE_NAMESPACE_KEEP_API_8158AC445C9F'}
        self.op['migratorPrefetch']={'requestSha256':'1'*64,'receiptSha256':'2'*64,
            'migratorImage':'ghcr.io/z6v6e6r/phub-migrator@sha256:'+'3'*64,'imageId':'sha256:'+'4'*64}
        self.raw=m.encoded(self.op);self.request=self.root/'operator/database-backup-restore.json'
        self.request.parent.mkdir();self.request.write_bytes(self.raw)
        for item in [patch.object(m,'ROOT',self.root),patch.object(m,'REQUEST',self.request),
                     patch.object(m,'secure',side_effect=lambda path,*a,**k:Path(path).lstat()),
                     patch.object(m,'rename_noreplace',side_effect=lambda source,dest:os.rename(source,dest)),
                     patch.object(m,'_NOTIFICATION_SOURCE_CI',set()),patch.object(m,'_NOTIFICATION_BACKUP_AUTHORITY',None)]:
            item.start();self.addCleanup(item.stop)
        self.plan=m.namespace_plan(self.op,self.raw,m.namespace_sizing(3*1024**3,8*1024**3,40*1024**3,NS_IMAGE),NS_IMAGE)
        self.work=Path(self.plan['work']);self.work.mkdir(parents=True)
        for name,value in [('backup-operation.json',self.raw),('disk-plan.json',m.encoded(self.plan))]:
            path=self.work/name;path.write_bytes(value);path.chmod(0o600)
        self.request.chmod(0o600)
        self.journal=m.DiskJournal(self.work,m.digest(self.raw));self.journal.add('LOCKED')

    def host_custody(self,op):
        self.assertEqual(op,self.op)
        m._NOTIFICATION_SOURCE_CI.add((op['controllerSha'],op['controllerTree'],op['controllerSourceCiRunId']))

    def handoff(self):
        with patch.object(m,'tool_custody',side_effect=self.host_custody),\
             patch.object(m,'_notification_source_program',return_value=('',{})),\
             patch.object(m,'command',return_value=b'MIGRATOR_PREFETCH_VERIFIED'):
            m.notification_host_backup_authority(self.op)
            m.notification_seal_supervisor_authority(self.plan,self.op,self.journal)
        for phase in ['NAMESPACE_SLICE_START_INTENT','NAMESPACE_SLICE_READY','NAMESPACE_UNIT_START_INTENT']:
            self.journal.add(phase)

    def verify(self,journal=None):
        with patch.object(m,'tool_custody',side_effect=AssertionError('network forbidden')) as network,\
             patch.object(m,'notification_terminal_tool_custody',return_value=b'installation') as local,\
             patch.object(m,'namespace_supervisor_identity',return_value={'process':{'pid':os.getpid()}}):
            value=m.namespace_supervisor_custody(self.op,self.raw,self.plan,journal or self.journal)
            network.assert_not_called();local.assert_called_once_with(self.op)
            return value

    def test_exact_handoff_reaches_supervisor_without_network_or_forward_cache(self):
        self.handoff();m._NOTIFICATION_SOURCE_CI.clear();m._NOTIFICATION_BACKUP_AUTHORITY=None
        self.assertEqual(self.verify(),b'installation')
        self.assertEqual(m._NOTIFICATION_SOURCE_CI,set());self.assertIsNone(m._NOTIFICATION_BACKUP_AUTHORITY)
        self.assertIn('--property=PrivateNetwork=yes',m.namespace_unit_args(self.plan,'/fixed/tool'))

    def test_remote_failure_never_seals_event_or_accepts_cached_authority(self):
        with patch.object(m,'tool_custody',side_effect=m.Stop('CONTROLLER_SOURCE_CI')):
            with self.assertRaisesRegex(m.Stop,'CONTROLLER_SOURCE_CI'):m.notification_host_backup_authority(self.op)
        self.assertIsNone(self.journal.find('SOURCE_AUTHORITY_VERIFIED'))
        self.assertIsNone(m._NOTIFICATION_BACKUP_AUTHORITY)
        with patch.object(m,'tool_custody') as cached:
            with self.assertRaisesRegex(m.Stop,'FRESH_HOST_AUTHORITY'):
                m.notification_seal_supervisor_authority(self.plan,self.op,self.journal)
            m._NOTIFICATION_SOURCE_CI.add((self.op['controllerSha'],self.op['controllerTree'],self.op['controllerSourceCiRunId']))
            with self.assertRaisesRegex(m.Stop,'FRESH_HOST_AUTHORITY'):m.notification_host_backup_authority(self.op)
            self.assertEqual(cached.call_count,1)

    def test_missing_or_each_altered_event_field_is_rejected(self):
        with self.assertRaisesRegex(m.Stop,'SUPERVISOR_AUTHORITY'):self.verify()
        self.handoff();original=copy.deepcopy(self.journal.events)
        for key in self.journal.find('SOURCE_AUTHORITY_VERIFIED'):
            for change in ['missing','altered']:
                with self.subTest(key=key,change=change):
                    self.journal.events=copy.deepcopy(original)
                    event=self.journal.find('SOURCE_AUTHORITY_VERIFIED')
                    if change=='missing':del event[key]
                    else:event[key]='drift'
                    with self.assertRaisesRegex(m.Stop,'SUPERVISOR_AUTHORITY'):self.verify()
        self.journal.events=original;self.journal.find('SOURCE_AUTHORITY_VERIFIED')['unexpected']=True
        with self.assertRaisesRegex(m.Stop,'SUPERVISOR_AUTHORITY'):self.verify()

    def test_reordered_duplicate_or_missing_intents_are_rejected(self):
        self.handoff();original=copy.deepcopy(self.journal.events)
        for phase in ['LOCKED','NAMESPACE_SLICE_START_INTENT','NAMESPACE_SLICE_READY','NAMESPACE_UNIT_START_INTENT']:
            for change in ['missing','duplicate','reordered']:
                with self.subTest(phase=phase,change=change):
                    events=copy.deepcopy(original);index=next(i for i,e in enumerate(events) if e['phase']==phase)
                    event=events.pop(index)
                    if change=='duplicate':events.extend([event,event])
                    elif change=='reordered':events.insert(0 if index else len(events),event)
                    self.journal.events=events
                    with self.assertRaisesRegex(m.Stop,'AUTHORITY_ORDER'):self.verify()

    def test_exact_caller_and_local_custody_are_required(self):
        self.handoff()
        with patch.object(m,'notification_terminal_tool_custody',side_effect=m.Stop('LOCAL_DRIFT')),patch.object(m,'namespace_supervisor_identity',return_value={'process':{'pid':os.getpid()}}):
            with self.assertRaisesRegex(m.Stop,'LOCAL_DRIFT'):
                m.namespace_supervisor_custody(self.op,self.raw,self.plan,self.journal)
        with patch.object(m,'notification_terminal_tool_custody'),patch.object(m,'namespace_supervisor_identity',return_value={'process':{'pid':os.getpid()+1}}):
            with self.assertRaisesRegex(m.Stop,'SUPERVISOR_CALLER'):
                m.namespace_supervisor_custody(self.op,self.raw,self.plan,self.journal)

    def test_changed_request_capsule_and_plan_reject_before_child_work(self):
        self.handoff()
        for path in [self.request,self.work/'backup-operation.json',self.work/'disk-plan.json']:
            before=path.read_bytes();path.write_bytes(b'{}')
            try:
                with self.subTest(path=path.name),self.assertRaises(m.Stop):self.verify()
            finally:path.write_bytes(before)

    def test_missing_handoff_or_wrong_process_never_imports_local_source(self):
        with patch.object(m,'notification_terminal_tool_custody') as local:
            with self.assertRaises(m.Stop):m.namespace_supervisor_custody(self.op,self.raw,self.plan,self.journal)
            local.assert_not_called()
        self.handoff()
        with patch.object(m,'notification_terminal_tool_custody') as local,patch.object(m,'namespace_supervisor_identity',return_value={'process':{'pid':os.getpid()+1}}):
            with self.assertRaises(m.Stop):m.namespace_supervisor_custody(self.op,self.raw,self.plan,self.journal)
            local.assert_not_called()

    def test_namespace_initialize_remote_failure_has_no_work_capsule_or_lock_writes(self):
        with patch.object(m,'disk_prerequisites'),patch.object(m.os.path,'lexists',return_value=False),patch.object(m,'secure'),\
             patch.object(m,'tool_custody',side_effect=m.Stop('CONTROLLER_SOURCE_CI')),\
             patch.object(m.Path,'mkdir') as mkdir,patch.object(m,'atomic_exclusive') as write:
            with self.assertRaisesRegex(m.Stop,'CONTROLLER_SOURCE_CI'):m.namespace_initialize(self.op,self.raw,'a'*64)
            mkdir.assert_not_called();write.assert_not_called()

    def test_namespace_start_cannot_start_slice_when_handoff_missing_or_drifted(self):
        for altered in [False,True]:
            if altered:
                self.handoff();self.journal.events=self.journal.events[:2]
                self.journal.find('SOURCE_AUTHORITY_VERIFIED')['controllerSha']='f'*40
            with patch.object(m,'secure',return_value=SimpleNamespace(st_mode=0o100755)),patch.object(m,'namespace_require_absent'),\
                 patch.object(m.Path,'mkdir'),patch.object(m,'sync_directory'),patch.object(m,'namespace_frozen_source'),\
                 patch.object(m,'notification_seal_supervisor_authority'),patch.object(m,'read_secure',side_effect=lambda path,*a:Path(path).read_bytes()),patch.object(m,'command') as command:
                with self.assertRaises(m.Stop):m.namespace_start(self.plan,self.op,self.journal)
                command.assert_not_called()

    def test_legacy_supervisor_retains_full_authority(self):
        legacy=namespace_operation(True)
        with patch.object(m,'tool_custody',return_value=b'legacy') as forward,\
             patch.object(m,'notification_terminal_tool_custody') as local:
            self.assertEqual(m.namespace_supervisor_custody(legacy,b'ignored',{},None),b'legacy')
            forward.assert_called_once_with(legacy);local.assert_not_called()



def join_post105_operation():
    return {**copy.deepcopy(OP),'schema':m.JOIN_POST105_SCHEMA,'profile':'production',
        'toolCommit':OP['controllerSha'],'releaseId':OP['controllerSha']+'-100-1','controllerSourceCiRunId':'100',
        'expectedLedgerSha256':m.JOIN_POST105_LEDGER,'packageDescriptorSha256':'a'*64,'catalogsSha256':'b'*64,
        'notificationBundleSha256':'c'*64,
        'expectedApi':{**API,'image':'ghcr.io/z6v6e6r/phub-api@sha256:'+'d'*64,'imageId':'sha256:'+'d'*64,
                       'revision':'e'*40,'releaseId':'e'*40+'-200-1'},
        'confirmation':'BACKUP_RESTORE_JOIN_POST105_PRIVATE_NAMESPACE_KEEP_RUNTIME'}


def join_post105_baseline(op):
    return {'schema':'PHUB_TIMEWEB_JOIN_NOTIFICATION_BASELINE_V1','notificationBundleSha256':op['notificationBundleSha256'],
            'notificationOperationSha256':'1'*64,'notificationPlanSha256':'2'*64,
            'notificationReceiptSha256':'3'*64,'installedDescriptorSha256':'4'*64}


class JoinPost105Scenario(NamespaceScenario):
    """Real namespace orchestrator/receipt/journal; synthetic Linux/DB/source readback only."""
    def __init__(self,directory,fault=None):
        super().__init__(directory,True,fault)
        self.op=join_post105_operation();self.runtime_api=copy.deepcopy(self.op['expectedApi'])
        self.config=m.encoded({'schema':1,'enabled':True,'owner':'synthetic','controllerSha':self.op['controllerSha']})
        self.op['controllerConfigSha256']=m.digest(self.config)
        self.op['expectedBoundarySha256']=m.digest(m.encoded(sorted([self.service_row(True),self.service_row(False)],key=lambda r:r['Id'])))
        descriptor=json.loads(Path(__file__).parents[1].joinpath('deploy/timeweb/notification-migrations-0099-0101.v1.json').read_text())
        self.ledger=copy.deepcopy(API_WORKER_LEDGER)+[[v['filename'],v['checksum']] for v in descriptor['steps']]
        assert m.digest(m.encoded(self.ledger))==m.JOIN_POST105_LEDGER
        self.request.write_bytes(m.encoded(self.op))
        with patch.object(m,'ROOT',self.root):self.plan=m.namespace_plan(self.op,m.encoded(self.op),m.namespace_sizing(1024,10**12,50*1024**3,NS_IMAGE),NS_IMAGE)
        self.preimage={'state':{'phase':'post','synthetic':True},'target':{'databaseName':'synthetic','systemIdentifier':'123'},
                       'security':{'schema':'PHUB_NOTIFICATION_BACKUP_SECURITY_V1','roles':['phub_beta'],
                         'objects':[{'key':'database','kind':'database','owner':'phub_beta','props':{},'acl':[]}],
                         'unsupported':{'largeObjects':0,'securityLabels':0}}}
        self.baseline_reads=0;self.baseline_drift=False;self.state_drift=False

    def start(self,p,op,j):
        proof=m.notification_supervisor_authority(p,op,m.encoded(op))
        j.add('SOURCE_AUTHORITY_VERIFIED', **proof)
        return super().start(p,op,j)

    def baseline(self,op):
        self.baseline_reads+=1
        if self.baseline_drift and self.baseline_reads>1:raise m.Stop('JOIN_POST105_BASELINE_DRIFT')
        return join_post105_baseline(op)

    def docker(self,args,code='DOCKER_READ',**kwargs):
        if code=='DUMP' and m.SOURCE_DUMP.replace(' --no-owner --no-acl','') in args:
            self.calls.append(['/usr/bin/docker']+args);self.trip(code)
            kwargs['stdout'].write(b'PGDMP synthetic full owner ACL fixture');self.trip(code,True);return b''
        return super().docker(args,code,**kwargs)

    def private_docker(self,plan,args,code='NS_READ',**kwargs):
        if code in ('NOTIFICATION_RESTORE_ROLES','NOTIFICATION_RESTORE_EXTENSION_OWNERS','NOTIFICATION_RESTORED_SECURITY'):
            assert self.private and self.unit and self.daemon
            self.privcalls.append(args)
            return m.encoded(self.preimage['security']) if code=='NOTIFICATION_RESTORED_SECURITY' else b''
        return super().private_docker(plan,args,code,**kwargs)

    def invoke(self,reconcile=False):
        preimage={**self.preimage,'target':{'databaseName':'changed','systemIdentifier':'123'}} if self.state_drift else self.preimage
        with patch.object(m,'notification_host_backup_authority'),patch.object(m,'join_post105_baseline',side_effect=self.baseline),\
             patch.object(m,'notification_preimage',return_value=preimage),patch.object(m,'notification_security_sql',return_value='select synthetic'),patch.object(m,'now_iso',return_value='2026-10-10T15:30:00.000Z'):
            return super().invoke(reconcile)


class JoinPost105Tests(unittest.TestCase):
    def scenario(self,fault=None):
        tmp=tempfile.TemporaryDirectory(prefix='phub-join-post105-');self.addCleanup(tmp.cleanup)
        return JoinPost105Scenario(tmp.name,fault)

    def test_config_drift_or_invalid_schema_precedes_first_host_write(self):
        op=join_post105_operation()
        config={'schema':1,'enabled':True,'owner':'synthetic','controllerSha':op['controllerSha']}
        for changes,refresh_hash in [({'owner':'changed'},False),({'enabled':False},True),({'schema':2},True),({'extra':True},True),({'owner':''},True)]:
            raw=m.encoded({**config,**changes})
            op['controllerConfigSha256']=m.digest(raw if refresh_hash else m.encoded(config))
            with patch.object(m,'_NOTIFICATION_BACKUP_AUTHORITY',None),patch.object(m,'_NOTIFICATION_SOURCE_CI',set()),\
                 patch.object(m,'read_secure',return_value=raw),patch.object(m,'tool_custody') as custody,\
                 patch.object(m,'disk_prerequisites'),patch.object(m.os.path,'lexists',return_value=False),patch.object(m,'secure'),\
                 patch.object(m.Path,'mkdir') as mkdir,patch.object(m,'atomic_exclusive') as write:
                with self.subTest(changes=changes),self.assertRaises(m.Stop):m.namespace_initialize(op,m.encoded(op),'2'*64)
                mkdir.assert_not_called();write.assert_not_called();custody.assert_not_called()

    def test_closed_profile_dynamic_api_and_only_post105_ledger(self):
        op=join_post105_operation();self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
        self.assertTrue(m.is_namespace_operation(op));self.assertEqual(m.operation_mode(op),('join-post105',op['releaseId']))
        self.assertEqual(m.disk_ledger_sha(op),m.JOIN_POST105_LEDGER)
        for bad in [{'schema':m.NOTIFICATION_PRE105_SCHEMA},{'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256},
                    {'notificationBundleSha256':'missing'},{'profile':'beta'},{'controllerPromotion':{}},
                    {'confirmation':'BACKUP_RESTORE_NOTIFICATION_PRE102_PRIVATE_NAMESPACE_KEEP_API_8158AC445C9F'},
                    {'expectedPostgres':{**PG,'id':'f'*64}}, {'expectedApi':{**op['expectedApi'],'image':'api:latest'}},
                    {'expectedApi':{**op['expectedApi'],'startedAt':'2026-02-31T00:00:00.000Z'}}]:
            with self.subTest(bad=bad),self.assertRaises(m.Stop):m.validate_operation({**op,**bad},NOW,'2'*64)

    def test_owner_acl_restore_publishes_original_rich_receipt_after_cleanup(self):
        s=self.scenario();self.assertEqual(s.invoke()['status'],'BACKUP_RESTORE_VERIFIED')
        self.assertEqual(s.baseline_reads,2)
        canonical=Path(s.plan['canonical']);receipt=json.loads((canonical/'database-backup-receipt.json').read_bytes())
        self.assertEqual(len(receipt),19);self.assertEqual(receipt['schema'],'PHUB_TIMEWEB_JOIN_POST105_BACKUP_RESTORE_V1')
        self.assertEqual(receipt['notificationBundleSha256'],s.op['notificationBundleSha256'])
        self.assertEqual(receipt['sourceLedgerSha256'],m.JOIN_POST105_LEDGER)
        self.assertEqual(receipt['baselineReleaseId'],s.op['expectedApi']['releaseId'])
        self.assertEqual((canonical/'backup-operation.json').read_bytes(),m.encoded(s.op))
        self.assertEqual((canonical/'preimage-proof.json').read_bytes(),m.encoded(s.preimage))
        dump=next(a for a in s.calls if m.SOURCE_DUMP.replace(' --no-owner --no-acl','') in a)
        self.assertNotIn('--no-owner',dump[-1]);self.assertNotIn('--no-acl',dump[-1])
        restore=next(a for a in s.privcalls if 'pg_restore' in a and '--list' not in a)
        self.assertIn('--single-transaction',restore);self.assertNotIn('--no-owner',restore);self.assertNotIn('--no-acl',restore)
        phases=[v['phase'] for v in s.journal().events]
        self.assertLess(phases.index('POST105_BASELINE_ADMITTED'),phases.index('LOCKED'))
        self.assertLess(phases.index('DUMP_VERIFIED'),phases.index('POST105_BASELINE_RECHECKED'))
        self.assertLess(phases.index('POST105_BASELINE_RECHECKED'),phases.index('RESTORE_INTENT'))
        self.assertLess(phases.index('STORAGE_CLEANUP_VERIFIED'),phases.index('PUBLISHED'))

    def test_postdump_runtime_or_state_drift_preserves_lock_and_never_restores(self):
        for field in ('baseline_drift','state_drift'):
            s=self.scenario();setattr(s,field,True)
            with self.subTest(field=field),self.assertRaisesRegex(m.Stop,'JOIN_POST105_BASELINE_DRIFT'):s.invoke()
            self.assertTrue((s.root/'standard/active').exists());self.assertFalse(Path(s.plan['canonical']).exists())
            self.assertFalse(any('pg_restore' in a for a in s.privcalls))

    def test_baseline_failure_precedes_first_namespace_write(self):
        s=self.scenario()
        with patch.object(s,'baseline',side_effect=m.Stop('JOIN_POST105_BASELINE')):
            with self.assertRaisesRegex(m.Stop,'JOIN_POST105_BASELINE'):s.invoke()
        self.assertFalse(Path(s.plan['work']).exists());self.assertFalse((s.root/'standard/active').exists())

    def test_admission_and_recheck_are_exact_operation_bound_and_historical(self):
        s=self.scenario();s.invoke();journal=s.journal()
        with patch.object(m,'join_post105_baseline',side_effect=AssertionError('fresh baseline forbidden')),\
             patch.object(m,'notification_preimage',side_effect=AssertionError('fresh DB forbidden')):
            admitted=m.join_post105_admission(s.plan,s.op,journal,rechecked=True)
            self.assertEqual(admitted['operationSha256'],s.plan['operationSha256'])
            original=copy.deepcopy(journal.events)
            for phase in ('POST105_BASELINE_ADMITTED','POST105_BASELINE_RECHECKED'):
                journal.events=copy.deepcopy(original)
                journal.find(phase)['operationSha256']='f'*64
                with self.assertRaises(m.Stop):m.join_post105_admission(s.plan,s.op,journal,rechecked=True)
            journal.events=copy.deepcopy(original)
            journal.find('POST105_BASELINE_ADMITTED')['baseline']['notificationBundleSha256']='f'*64
            with self.assertRaises(m.Stop):m.join_post105_admission(s.plan,s.op,journal,rechecked=True)

    def test_missing_duplicate_or_reordered_admission_and_recheck_reject(self):
        s=self.scenario();s.invoke();journal=s.journal();original=copy.deepcopy(journal.events)
        for phase in ('POST105_BASELINE_ADMITTED','POST105_BASELINE_RECHECKED'):
            for change in ('missing','duplicate','reordered'):
                journal.events=copy.deepcopy(original)
                index=next(i for i,v in enumerate(journal.events) if v['phase']==phase)
                event=journal.events.pop(index)
                if change=='duplicate':journal.events.insert(index,event);journal.events.insert(index,copy.deepcopy(event))
                elif change=='reordered':journal.events.insert(0,event)
                with self.subTest(phase=phase,change=change),self.assertRaises(m.Stop):
                    m.join_post105_admission(s.plan,s.op,journal,rechecked=True)

    def test_lost_publication_ack_recovery_never_repeats_dump_or_restore(self):
        s=self.scenario('after:PHASE_PUBLISHED')
        with self.assertRaises(m.Stop):s.invoke()
        canonical=Path(s.plan['canonical']);self.assertTrue(canonical.exists());before=(canonical/'database-backup-receipt.json').read_bytes()
        dumps=len([a for a in s.calls if m.SOURCE_DUMP.replace(' --no-owner --no-acl','') in a])
        restores=len([a for a in s.privcalls if 'pg_restore' in a]);s.fault=None
        s.invoke(reconcile=True)
        self.assertEqual(before,(canonical/'database-backup-receipt.json').read_bytes())
        self.assertEqual(dumps,len([a for a in s.calls if m.SOURCE_DUMP.replace(' --no-owner --no-acl','') in a]))
        self.assertEqual(restores,len([a for a in s.privcalls if 'pg_restore' in a]))
        self.assertIsNotNone(s.journal().find('RECONCILED'))

    def test_terminal_after_app_change_is_offline_and_rejects_boundary_config_and_receipt_drift(self):
        s=self.scenario();s.invoke();canonical=Path(s.plan['canonical'])
        raw=m.encoded(s.op);read=s.read
        with ExitStack() as stack:
            for name,val in [('ROOT',s.root),('REQUEST',s.request)]:stack.enter_context(patch.object(m,name,val))
            for name,fn in [('read_secure',read),('secure',lambda path,*a,**k:Path(path).lstat()),
                ('notification_terminal_tool_custody',lambda op:b'installed'),('namespace_terminal',lambda *a:None),
                ('namespace_require_no_unit_file',lambda *a:None),('namespace_slice_terminal',lambda *a:None),
                ('namespace_unit',lambda *a:{'LoadState':'not-found','ActiveState':'inactive','MainPID':'0','ControlGroup':''})]:
                stack.enter_context(patch.object(m,name,side_effect=fn))
            for name in ('tool_custody','notification_source','join_post105_baseline','notification_preimage','service'):
                stack.enter_context(patch.object(m,name,side_effect=AssertionError('forward/live read forbidden')))
            terminal=m.notification_backup_reference(s.op,raw,'2'*64)
            self.assertEqual(terminal['schema'],'PHUB_TIMEWEB_JOIN_POST105_BACKUP_TERMINAL_V1')
            self.assertEqual(terminal['sourceLedgerSha256'],m.JOIN_POST105_LEDGER)
            for path in (Path(s.plan['work'])/'boundary.json',canonical/'backup-operation.json',canonical/'database.pgcustom'):
                before=path.read_bytes();path.write_bytes(b'{}')
                with self.subTest(path=path.name),self.assertRaises(m.Stop):m.notification_backup_reference(s.op,raw,'2'*64)
                path.write_bytes(before)
            journal=s.journal();original=copy.deepcopy(journal.events)
            for phase in ('SOURCE_AUTHORITY_VERIFIED','SECURITY_RESTORE_VERIFIED','RESTORE_VERIFIED','STORAGE_CLEANUP_VERIFIED','PUBLISHED','RECONCILED'):
                journal.events=[v for v in copy.deepcopy(original) if v['phase']!=phase]
                with patch.object(m,'DiskJournal',return_value=journal):
                    with self.subTest(phase=phase),self.assertRaises(m.Stop):m.notification_backup_reference(s.op,raw,'2'*64)
            journal.events=copy.deepcopy(original)
            journal.find('SOURCE_AUTHORITY_VERIFIED')['baselineAdmissionSha256']='f'*64
            with patch.object(m,'DiskJournal',return_value=journal):
                with self.assertRaises(m.Stop):m.notification_backup_reference(s.op,raw,'2'*64)
            s.config=m.encoded({**json.loads(s.config),'owner':'changed'})
            with self.assertRaisesRegex(m.Stop,'CONTROLLER'):m.notification_backup_reference(s.op,raw,'2'*64)


class NotificationEarlyExitRecoveryTests(unittest.TestCase):
    def request(self):
        return {'schema':'PHUB_NOTIFICATION_EARLY_EXIT_RECOVERY_V1','target':m.TARGET,
            'toolCommit':'a'*40,'toolFileSha256':'b'*64,'toolProofSha256':'c'*64,
            'toolInstallationSha256':'d'*64,'controllerSourceCiRunId':'123',
            'operationSha256':m.NOTIFICATION_EARLY_OPERATION,'planSha256':m.NOTIFICATION_EARLY_PLAN,
            'dryRunSha256':None,'expiresAt':'2026-10-23T10:30:00.000Z',
            'confirmation':'RECONCILE_39DA_EARLY_EXIT_KEEP_SOURCE_518_NO_REPLAY'}

    def test_recovery_accepts_only_closed_incident_request_and_source(self):
        value=self.request();self.assertEqual(m.notification_early_request(value),value)
        for key in value:
            bad=copy.deepcopy(value);del bad[key]
            with self.subTest(key=key),self.assertRaises(m.Stop):m.notification_early_request(bad)
        for key,val in [('schema','OTHER'),('operationSha256','f'*64),('planSha256','f'*64),
                        ('toolCommit',m.NOTIFICATION_EARLY_SOURCE),('controllerSourceCiRunId','main'),
                        ('confirmation','REPLAY'),('dryRunSha256','invalid'),('target',{})]:
            with self.subTest(key=key),self.assertRaises(m.Stop):m.notification_early_request({**value,key:val})
        with self.assertRaises(m.Stop):m.notification_early_request({**value,'bypass':True})

    def systemd_fixture(self):
        p={'isolation':{'unit':'phub-disk-runtime-'+m.NOTIFICATION_EARLY_OPERATION[:24]+'.service'}}
        tool=m.ROOT/'operator/tools'/m.NOTIFICATION_EARLY_SOURCE/'control-timeweb-database-backup.py'
        message='Started '+p['isolation']['unit']+' - [systemd-run] /usr/bin/python3 -I -S -B '+str(tool)+' --disk-runtime-supervisor '+str(m.REQUEST)+' '+m.NOTIFICATION_EARLY_OPERATION+'.'
        ids=['7d4958e842da4a758f6c1cdc7b36dcc5','39f53479d3a045ac8e11786248231fbf','98e322203f7a4ed290d09fe03c09fe15','d9b373ed55a64feb8242e02dbe79a49c','ae8f7b866b0347b9af31fe1c80b127c0']
        rows=[{'_PID':'1','_UID':'0','_COMM':'systemd','_EXE':'/usr/lib/systemd/systemd',
            'UNIT':p['isolation']['unit'],'MESSAGE_ID':mid,'_BOOT_ID':'0'*32,
            'INVOCATION_ID':'a55ee92665594d59a2a247d6cbd6e818',
            '__REALTIME_TIMESTAMP':str(1792741146000000+i),'__MONOTONIC_TIMESTAMP':str(100+i),
            '__SEQNUM':str(10+i)} for i,mid in enumerate(ids)]
        rows[1].update(MESSAGE=message,JOB_RESULT='done');rows[2].update(EXIT_CODE='exited',EXIT_STATUS='1')
        journal=SimpleNamespace(events=[{}]*11+[{'observedAt':'2026-10-23T07:39:06.000Z'}])
        return p,rows,journal

    def systemd_verify(self,rows,p,journal,*,freeze=None):
        frozen=m.digest((json.dumps(rows,sort_keys=True,separators=(',',':'))+'\n').encode()) if freeze is None else freeze
        with patch.object(m,'command',return_value=b'\n'.join(m.encoded(r).strip() for r in rows)),\
             patch.object(m,'NOTIFICATION_EARLY_SYSTEMD',frozen),\
             patch.object(m.Path,'read_text',return_value='0'*32):
            return m.notification_early_systemd(p,journal)

    def test_trusted_systemd_exit_proof_requires_exact_argv_origin_order_and_single_invocation(self):
        p,rows,journal=self.systemd_fixture();self.systemd_verify(rows,p,journal)
        for key,bad in [('_PID','2'),('_UID','1'),('_COMM','other'),('_EXE','/tmp/systemd'),
                        ('UNIT','other'),('MESSAGE_ID','other'),('_BOOT_ID','1'*32),('INVOCATION_ID','1'*32),
                        ('__REALTIME_TIMESTAMP','1'),('__MONOTONIC_TIMESTAMP','1'),('__SEQNUM','1')]:
            altered=copy.deepcopy(rows);altered[1][key]=bad
            with self.subTest(key=key),self.assertRaises(m.Stop):self.systemd_verify(altered,p,journal)
        for index,key,bad in [(1,'MESSAGE','other argv'),(1,'JOB_RESULT','failed'),(2,'EXIT_CODE','killed'),(2,'EXIT_STATUS','0')]:
            altered=copy.deepcopy(rows);altered[index][key]=bad
            with self.subTest(key=key),self.assertRaises(m.Stop):self.systemd_verify(altered,p,journal)
        for altered in [[],rows[:2],rows+[rows[0]],list(reversed(rows))]:
            with self.assertRaises(m.Stop):self.systemd_verify(altered,p,journal)
        with self.assertRaisesRegex(m.Stop,'FROZEN'):self.systemd_verify(rows,p,journal,freeze='f'*64)

    def test_readonly_dry_run_never_mutates_or_releases(self):
        probe=(None,None,None,None,None,'a'*64,{})
        with patch.object(m,'notification_early_probe',return_value=probe),\
             patch.object(m,'namespace_release') as release,patch.object(m,'disk_release') as unlock,\
             patch.object(m,'atomic_exclusive') as write:
            result=m.notification_early_reconcile(self.request(),b'request')
            self.assertEqual(result['status'],'EARLY_EXIT_DRY_RUN_ELIGIBLE');self.assertFalse(result['authorizesMutation'])
            release.assert_not_called();unlock.assert_not_called();write.assert_not_called()

    def test_probe_failure_or_changed_dry_run_stops_before_first_write(self):
        with patch.object(m,'notification_early_probe',side_effect=m.Stop('EARLY_FOREIGN_STATE')),\
             patch.object(m,'atomic_exclusive') as write:
            with self.assertRaisesRegex(m.Stop,'FOREIGN_STATE'):m.notification_early_reconcile(self.request(),b'request',True)
            write.assert_not_called()
        journal=unittest.mock.Mock();guard=unittest.mock.Mock();probe=(None,None,journal,guard,None,'a'*64,{})
        with patch.object(m,'notification_early_probe',return_value=probe):
            with self.assertRaisesRegex(m.Stop,'EARLY_DRY_RUN'):m.notification_early_reconcile(self.request(),b'request',True)
            journal.once.assert_not_called();guard.assert_not_called()

    def test_reconcile_only_releases_owned_slice_then_aborts_and_unlocks_without_replay(self):
        events={};order=[]
        def once(phase,**metadata):
            if phase in events:self.assertEqual(events[phase],metadata)
            events[phase]=metadata;order.append(phase)
        journal=SimpleNamespace(find=events.get,once=once)
        guard=unittest.mock.Mock();owner=unittest.mock.Mock();op={};plan={}
        classification={'recoveryRequestSha256':'f'*64}
        probe=(op,plan,journal,guard,owner,'a'*64,classification)
        value={**self.request(),'dryRunSha256':'a'*64}
        def release(*args):once('NAMESPACE_SLICE_RELEASE_INTENT');once('NAMESPACE_SLICE_RELEASED')
        def unlock(*args):once('UNLOCK_INTENT');once('RECONCILED')
        with patch.object(m,'notification_early_probe',return_value=probe),patch.object(m,'namespace_release',side_effect=release),\
             patch.object(m,'namespace_terminal'),patch.object(m,'disk_release',side_effect=unlock),\
             patch.object(m.time,'time',return_value=m.utc(value['expiresAt'])-60),\
             patch.object(m,'namespace_start') as start,patch.object(m,'namespace_enter') as enter,\
             patch.object(m,'disk_cleanup_storage') as cleanup,patch.object(m,'docker') as docker:
            result=m.notification_early_reconcile(value,b'request',True)
            self.assertEqual(order,m.NOTIFICATION_EARLY_SUFFIX)
            self.assertEqual(result['outcome'],'ABORTED_BEFORE_DUMP')
            self.assertFalse(result['replayAllowed']);self.assertFalse(result['authorizesDeploy'])
            start.assert_not_called();enter.assert_not_called();cleanup.assert_not_called();docker.assert_not_called()


    def scenario(self):
        # Production probe/context/journal/unlock execute against private fixture files;
        # only external source/DB/kernel observations and slice stop are adapters.
        stack=ExitStack();temporary=stack.enter_context(tempfile.TemporaryDirectory(prefix='phub-early-matrix-'))
        root=Path(temporary);request=root/'operator/database-backup-restore.json';request.parent.mkdir()
        source=root/'standard/source';(source/'.git').mkdir(parents=True)
        lock=root/'standard/active';lock.mkdir(mode=0o700)
        config=m.encoded({'schema':1,'enabled':True,'owner':'fixture','controllerSha':m.NOTIFICATION_EARLY_SOURCE})
        op={**copy.deepcopy(OP),'schema':m.NOTIFICATION_PRE105_SCHEMA,'profile':'production',
            'toolCommit':m.NOTIFICATION_EARLY_SOURCE,'controllerSha':m.NOTIFICATION_EARLY_SOURCE,
            'toolFileSha256':'a88e88482052d5dbd39df1241b2aa4531be1014bbd5de9b2d94ef052be652909',
            'controllerConfigSha256':m.digest(config),'releaseId':m.NOTIFICATION_EARLY_SOURCE+'-100-1','controllerSourceCiRunId':'100',
            'expectedBoundarySha256':m.digest(m.encoded([])),
            'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256,'packageDescriptorSha256':'a'*64,'catalogsSha256':'b'*64,
            'expectedApi':{**API,'image':m.WEB8158_IMAGE,'imageId':m.WEB8158_IMAGE.split('@')[1],
                           'revision':m.MIGRATION_BASE_SHA,'releaseId':m.API_WORKER_CANDIDATE},
            'confirmation':'BACKUP_RESTORE_NOTIFICATION_PRE102_PRIVATE_NAMESPACE_KEEP_API_8158AC445C9F'}
        raw=m.encoded(op);request.write_bytes(raw);request.chmod(0o600)
        def read(path,*args):return config if str(path)=='/etc/phub/timeweb-beta-standard-delivery.json' else Path(path).read_bytes()
        def git(args,code,**kwargs):
            if args[-2:]==['rev-parse','HEAD']:return op['controllerSha'].encode()
            if args[-2:]==['rev-parse','HEAD^{tree}']:return op['controllerTree'].encode()
            if args[-3:]==['status','--porcelain','--untracked-files=all'] or args[-2:]==['ls-files','-z']:return b''
            raise AssertionError(args)
        for item in [patch.object(m,'ROOT',root),patch.object(m,'REQUEST',request),patch.object(m,'LOCK',lock),
                     patch.object(m,'NOTIFICATION_EARLY_OPERATION',m.digest(raw)),
                     patch.object(m,'secure',side_effect=lambda path,*a,**k:Path(path).lstat()),
                     patch.object(m,'read_secure',side_effect=read),patch.object(m,'command',side_effect=git),
                     patch.object(m,'rename_noreplace',side_effect=lambda a,b:os.rename(a,b)),
                     patch.object(m,'notification_early_source'),patch.object(m,'tool_custody',return_value=b'installation'),
                     patch.object(m,'service',side_effect=lambda project,kind:op['expectedApi'] if kind=='api' else op['expectedPostgres']),
                     patch.object(m,'docker',return_value=b''),patch.object(m,'v2_migration_proof',return_value={'fixture':True}),
                     patch.object(m,'source_query',return_value=m.encoded(API_WORKER_LEDGER)),
                     patch.object(m,'namespace_frozen_source',return_value={'fixture':True}),
                     patch.object(m,'namespace_alias_baseline',return_value={'alias':True}),
                     patch.object(m,'namespace_mask_baseline',return_value={'mask':True}),
                     patch.object(m,'namespace_require_absent'),patch.object(m,'namespace_members',return_value=[]),
                     patch.object(m,'disk_loop_rows',return_value=[]),
                     patch.object(m,'notification_early_systemd',return_value=m.NOTIFICATION_EARLY_SYSTEMD)]:stack.enter_context(item)
        plan=m.namespace_plan(op,raw,m.namespace_sizing(3*1024**3,8*1024**3,40*1024**3,NS_IMAGE),NS_IMAGE)
        work=Path(plan['work']);work.mkdir(parents=True);Path(plan['isolation']['controlRoot']).mkdir(mode=0o700)
        for name,data in [('backup-operation.json',raw),('disk-plan.json',m.encoded(plan)),('boundary.json',m.encoded({'sha256':op['expectedBoundarySha256']}))]:
            (work/name).write_bytes(data);(work/name).chmod(0o600)
        stack.enter_context(patch.object(m,'NOTIFICATION_EARLY_PLAN',m.digest(m.encoded(plan))))
        journal=m.DiskJournal(work,m.digest(raw));marker={'fixture':True};(lock/'backup-restore.json').write_bytes(m.encoded(marker))
        slice_id={'unit':{'fixture':True},'bounds':{'fixture':True}}
        for phase in m.NOTIFICATION_EARLY_PHASES:
            metadata={'identity':{'alias':True}} if phase=='ALIAS_BASELINE' else {'identity':{'mask':True}} if phase=='CONTAINERD_MASK_BASELINE' else {'proof':{'fixture':True}} if phase=='MIGRATION_ATTESTATION' else {'identity':m.storage_identity(lock.lstat()),'marker':marker} if phase=='LOCK_PREPARED' else {'identity':slice_id} if phase=='NAMESPACE_SLICE_READY' else {}
            journal.add(phase,**metadata)
        hashes=[m.digest((work/('disk-event-%04d.json'%i)).read_bytes()) for i in range(12)]
        stack.enter_context(patch.object(m,'NOTIFICATION_EARLY_EVENTS',m.digest(m.encoded(hashes))))
        state={'sliceActive':True,'stopFault':None,'faultApplied':False}
        def show(name,keys):
            if name==plan['isolation']['slice']:return {'ActiveState':'active' if state['sliceActive'] else 'inactive'}
            fields={'LoadState':'not-found','ActiveState':'inactive','SubState':'dead','MainPID':'0'}
            return {key:fields.get(key,'') for key in keys}
        def terminal(*args):
            if state['sliceActive']:raise m.Stop('SYNTHETIC_SLICE_ACTIVE')
        def release(p,old,j):
            if j.find('NAMESPACE_SLICE_RELEASED') is not None:return terminal()
            j.once('NAMESPACE_SLICE_RELEASE_INTENT')
            if state['stopFault'] is not None and not state['faultApplied']:
                state['faultApplied']=True
                if state['stopFault']=='after':state['sliceActive']=False
                raise m.Stop('SYNTHETIC_ACK_UNKNOWN')
            state['sliceActive']=False;j.once('NAMESPACE_SLICE_RELEASED')
        for item in [patch.object(m,'namespace_show',side_effect=show),patch.object(m,'namespace_slice',return_value=slice_id),
                     patch.object(m,'namespace_slice_terminal',side_effect=terminal),patch.object(m,'namespace_release',side_effect=release)]:stack.enter_context(item)
        value=self.request();proof=m.notification_early_probe(value,b'preview')[5];value['dryRunSha256']=proof;recovery=m.encoded(value)
        stack.enter_context(patch.object(m.time,'time',return_value=m.utc(value['expiresAt'])-60))
        return stack,SimpleNamespace(root=root,work=work,lock=lock,op=op,raw=raw,plan=plan,journal=journal,state=state,value=value,recovery=recovery)

    def test_real_probe_and_journal_cover_every_suffix_and_unlock_boundary(self):
        for count in range(len(m.NOTIFICATION_EARLY_SUFFIX)+1):
            lock_states=['present','empty','removed'] if count>=8 else ['present']
            slice_states=[True,False] if count==4 else [count<5]
            for lock_state in lock_states:
                for active in slice_states:
                    with self.subTest(count=count,lock=lock_state,active=active):
                        stack,s=self.scenario()
                        with stack:
                            classification=m.notification_early_probe(s.value,s.recovery)[6]
                            for index,phase in enumerate(m.NOTIFICATION_EARLY_SUFFIX[:count]):s.journal.add(phase,**(classification if index==0 else {}))
                            s.state['sliceActive']=active
                            if lock_state!='present':(s.lock/'backup-restore.json').unlink()
                            if lock_state=='removed':s.lock.rmdir()
                            result=m.notification_early_reconcile(s.value,s.recovery,True)
                            self.assertEqual(result['outcome'],'ABORTED_BEFORE_DUMP');self.assertFalse(s.lock.exists())
                            self.assertEqual([e['phase'] for e in m.DiskJournal(s.work,m.digest(s.raw)).events],m.NOTIFICATION_EARLY_PHASES+m.NOTIFICATION_EARLY_SUFFIX)
                            self.assertEqual((s.work/'backup-operation.json').read_bytes(),s.raw)

    def test_real_probe_resumes_before_and_after_slice_stop_lost_ack(self):
        for fault in ['before','after']:
            stack,s=self.scenario()
            with stack:
                s.state['stopFault']=fault
                with self.assertRaisesRegex(m.Stop,'SYNTHETIC_ACK_UNKNOWN'):m.notification_early_reconcile(s.value,s.recovery,True)
                self.assertTrue(s.lock.exists());self.assertEqual(s.state['sliceActive'],fault=='before')
                result=m.notification_early_reconcile(s.value,s.recovery,True)
                self.assertEqual(result['status'],'DISK_RECONCILED');self.assertFalse(s.lock.exists())

    def test_real_probe_rejects_foreign_control_storage_events_and_missing_lock(self):
        for drift in ['control','storage','phase','request','lock','systemd','member']:
            stack,s=self.scenario()
            with stack:
                if drift=='control':(Path(s.plan['isolation']['controlRoot'])/'foreign.json').write_text('{}')
                elif drift=='storage':Path(s.plan['image']).write_bytes(b'foreign')
                elif drift=='phase':s.journal.add('DUMP_INTENT')
                elif drift=='request':m.REQUEST.write_text('{}')
                elif drift=='lock':(s.lock/'backup-restore.json').unlink();s.lock.rmdir()
                elif drift=='systemd':stack.enter_context(patch.object(m,'notification_early_systemd',side_effect=m.Stop('EARLY_SYSTEMD_FROZEN')))
                elif drift=='member':stack.enter_context(patch.object(m,'namespace_members',return_value=[123]))
                before=sorted(p.name for p in s.work.iterdir())
                with self.subTest(drift=drift),self.assertRaises(m.Stop):m.notification_early_reconcile(s.value,s.recovery,True)
                self.assertEqual(sorted(p.name for p in s.work.iterdir()),before)

    def test_recovery_entry_rejects_missing_host_ip_or_prerequisite_before_request_or_write(self):
        for ips in [b'100.77.212.57',b'103.88.243.171']:
            with patch.object(m.os,'getuid',return_value=0),patch.object(m.os,'uname',return_value=SimpleNamespace(nodename='msk-1-vm-z8ks',machine='x86_64')),patch.object(m,'command',return_value=ips),patch.object(m,'read_secure') as read,patch.object(m,'disk_prerequisites') as prerequisites:
                with self.assertRaisesRegex(m.Stop,'EARLY_HOST'):m.notification_early_main()
                read.assert_not_called();prerequisites.assert_not_called()
        with patch.object(m.os,'getuid',return_value=0),patch.object(m.os,'uname',return_value=SimpleNamespace(nodename='msk-1-vm-z8ks',machine='x86_64')),patch.object(m,'command',return_value=b'100.77.212.57 103.88.243.171'),patch.object(m,'read_secure') as read,patch.object(m,'disk_prerequisites',side_effect=m.Stop('DISK_TOOL_CUSTODY')),patch.object(m,'disk_mutation_lock') as lock:
            with self.assertRaisesRegex(m.Stop,'DISK_TOOL_CUSTODY'):m.notification_early_main()
            read.assert_not_called();lock.assert_not_called()


class MainEntryRegressionTests(unittest.TestCase):
    """Exercise the production entry point with only custody-safe memory fixtures."""

    def entry_fixture(self):
        source=b'isolated supervisor entry fixture\n'
        op=namespace_operation(True)
        op['toolFileSha256']=m.digest(source)
        raw=m.encoded(op)
        plan=m.namespace_plan(op,raw,m.namespace_sizing(3*1024**3,8*1024**3,40*1024**3,NS_IMAGE),NS_IMAGE)
        tool=m.ROOT/'operator'/'tools'/op['toolCommit']/'control-timeweb-database-backup.py'
        work=m.ROOT/'backups'/('.disk-restore-'+m.digest(raw))
        return SimpleNamespace(source=source,op=op,raw=raw,plan=plan,tool=tool,work=work,
                               now=m.utc('2026-10-10T15:20:00.000Z'))

    def run_entry(self, fixture, argv, *, nodename='msk-1-vm-z8ks', machine='x86_64',
                  hostname=b'100.77.212.57 103.88.243.171\n', intent=True, now=None):
        reads=[]
        def read(path, mode=0o600):
            path=Path(path);reads.append((path,mode))
            if path==fixture.tool:return fixture.source
            if path==m.REQUEST:return fixture.raw
            if path==fixture.work/'backup-operation.json':return fixture.raw
            if path==fixture.work/'disk-plan.json':return m.encoded(fixture.plan)
            raise AssertionError(path)
        journal=SimpleNamespace(find=lambda phase:{} if intent and phase=='NAMESPACE_UNIT_START_INTENT' else None)
        return reads,[patch.multiple(m,
            __file__=str(fixture.tool),
            read_secure=read,
            DiskJournal=lambda work, operation_sha:journal,
            tool_custody=unittest.mock.Mock(),
            namespace_supervisor=unittest.mock.Mock(),
            execute=unittest.mock.Mock()),patch.object(m.sys,'argv',argv),patch.object(
            m.sys,'flags',SimpleNamespace(optimize=0,isolated=1)),patch.object(
            m.os,'getuid',return_value=0),patch.object(m.os,'umask'),patch.object(
            m.os,'uname',return_value=SimpleNamespace(nodename=nodename,machine=machine)),patch.object(
            m.time,'time',return_value=fixture.now if now is None else now),patch.object(
            m,'command',side_effect=lambda args,code:hostname if args==['/usr/bin/hostname','-I'] else (_ for _ in ()).throw(AssertionError(args)))]

    def test_supervisor_entry_skips_host_ip_probe_after_exact_custody_validation(self):
        f=self.entry_fixture();sha=m.digest(f.raw)
        reads,patches=self.run_entry(f,[str(f.tool),'--disk-runtime-supervisor',str(m.REQUEST),sha],hostname=b'')
        with ExitStack() as stack:
            for item in patches:stack.enter_context(item)
            m.main()
            m.namespace_supervisor.assert_called_once_with(f.op,f.raw,f.plan)
            self.assertEqual(reads,[(f.tool,0o755),(m.REQUEST,0o600),(f.work/'backup-operation.json',0o600),(f.work/'disk-plan.json',0o600)])
            m.tool_custody.assert_called_once_with(f.op)

    def test_normal_execution_rejects_missing_each_required_host_ip_before_mutation(self):
        for hostname in (b'100.77.212.57\n',b'103.88.243.171\n'):
            with self.subTest(hostname=hostname):
                f=self.entry_fixture();reads,patches=self.run_entry(f,[str(f.tool),'--execute',str(m.REQUEST)],hostname=hostname)
                with ExitStack() as stack:
                    for item in patches:stack.enter_context(item)
                    with self.assertRaisesRegex(m.Stop,'HOST'):m.main()
                    m.execute.assert_not_called();m.namespace_supervisor.assert_not_called()
                    self.assertEqual(reads,[(f.tool,0o755),(m.REQUEST,0o600)])

    def test_nodename_and_architecture_remain_required_for_normal_and_supervisor_entries(self):
        for argv_kind,nodename,machine in [('supervisor','other','x86_64'),('supervisor','msk-1-vm-z8ks','arm64'),
                                           ('normal','other','x86_64'),('normal','msk-1-vm-z8ks','arm64')]:
            with self.subTest(argv_kind=argv_kind,nodename=nodename,machine=machine):
                f=self.entry_fixture();argv=([str(f.tool),'--disk-runtime-supervisor',str(m.REQUEST),m.digest(f.raw)]
                    if argv_kind=='supervisor' else [str(f.tool),'--execute',str(m.REQUEST)])
                reads,patches=self.run_entry(f,argv,nodename=nodename,machine=machine)
                with ExitStack() as stack:
                    for item in patches:stack.enter_context(item)
                    with self.assertRaisesRegex(m.Stop,'HOST'):m.main()
                    m.namespace_supervisor.assert_not_called();m.execute.assert_not_called()
                    self.assertEqual(reads,[(f.tool,0o755),(m.REQUEST,0o600)])

    def test_invalid_supervisor_arguments_and_custody_fail_before_supervisor(self):
        f=self.entry_fixture();sha=m.digest(f.raw)
        cases=[
            ('argv',[str(f.tool),'--disk-runtime-supervisor','/wrong',sha],True,None),
            ('request-hash',[str(f.tool),'--disk-runtime-supervisor',str(m.REQUEST),'0'*64],True,None),
            ('expired',[str(f.tool),'--disk-runtime-supervisor',str(m.REQUEST),sha],True,m.utc(f.op['expiresAt'])),
            ('intent',[str(f.tool),'--disk-runtime-supervisor',str(m.REQUEST),sha],False,None),
        ]
        for name,argv,intent,now in cases:
            with self.subTest(name=name):
                reads,patches=self.run_entry(f,argv,intent=intent,now=now)
                with ExitStack() as stack:
                    for item in patches:stack.enter_context(item)
                    with self.assertRaises(m.Stop):m.main()
                    m.namespace_supervisor.assert_not_called();m.execute.assert_not_called()
                    self.assertEqual(len(reads),0 if name=='argv' else 2 if name in ('request-hash','expired') else 4)


class ControllerPromotionBindingTests(unittest.TestCase):
    def promotion(self, op):
        value = {'schema': 1, 'controllerSha': op['controllerSha'], 'controllerTree': op['controllerTree'],
                 'prNumber': 402, 'headBranch': 'codex/synthetic-controller', 'baseSha': 'a'*40,
                 'prCiRunId': op['controllerSourceCiRunId'], 'mergeSha': 'b'*40, 'mergeTree': 'c'*40,
                 'mainCiRunId': '123456789', 'executableManifestSha256': 'd'*64,
                 'resolutionManifestSha256': 'e'*64}
        value['sha256'] = m.digest(m.encoded({k: value[k] for k in sorted(value)}))
        return value

    def test_optional_promotion_preserves_legacy_and_binds_pre99_post101(self):
        for factory in (disk_operation, namespace_operation):
            for post in (False, True):
                op = factory(post)
                self.assertEqual(m.validate_operation(op, NOW, '2'*64), op)
                op['controllerPromotion'] = self.promotion(op)
                self.assertEqual(m.validate_operation(op, NOW, '2'*64), op)
                self.assertEqual(m.promotion_expected(op), {'controllerPromotionSha256': op['controllerPromotion']['sha256']})
        self.assertEqual(m.promotion_expected({}), {})

    def test_promotion_cannot_be_null_partial_extra_or_digest_drifted(self):
        op = namespace_operation()
        good = self.promotion(op)
        for bad in (None, {}, {**good, 'unknown': True}, {**good, 'sha256': '0'*64}):
            with self.subTest(value=bad), self.assertRaises(m.Stop):
                m.validate_operation({**op, 'controllerPromotion': bad}, NOW, '2'*64)

    def test_promotion_identity_and_source_bindings_are_strict(self):
        op = namespace_operation()
        for key, value in [('controllerSha', 'f'*40), ('controllerTree', 'f'*40),
                           ('prCiRunId', '1234'), ('prNumber', True), ('schema', True),
                           ('headBranch', 'codex/../escape'), ('headBranch', 'main'),
                           ('mainCiRunId', op['controllerSourceCiRunId']), ('baseSha', 'F'*40),
                           ('executableManifestSha256', 'nope')]:
            bad = self.promotion(op); bad[key] = value
            bad['sha256'] = m.digest(m.encoded({k: bad[k] for k in sorted(bad) if k != 'sha256'}))
            with self.subTest(key=key, value=value), self.assertRaises(m.Stop):
                m.validate_operation({**op, 'controllerPromotion': bad}, NOW, '2'*64)

    def test_promotion_cannot_expand_legacy_tmpfs_web_schema(self):
        op = copy.deepcopy(OP)
        op['controllerPromotion'] = self.promotion({**op, 'controllerSourceCiRunId': '1234'})
        with self.assertRaisesRegex(m.Stop, 'CONTROLLER_PROMOTION_SCHEMA'):
            m.validate_operation(op, NOW, '2'*64)



class ProfileIdentity(unittest.TestCase):
    def test_beta_ignores_restart_posture_but_not_image(self):
        restarted = dict(API, id='f' * 64, restarts=2, startedAt='2026-10-21T04:00:00.000000000Z')
        self.assertFalse(m.same_api_worker_identity(restarted, API, 'production'))
        self.assertTrue(m.same_api_worker_identity(restarted, API, 'beta'))
        for key in ('image', 'imageId', 'releaseId', 'revision'):
            changed = dict(API, **{key: 'changed'})
            self.assertFalse(m.same_api_worker_identity(changed, API, 'beta'))


CURRENT_API = {**API, 'id':'9'*64, 'image':m.WEB8158_IMAGE, 'imageId':'sha256:'+'8'*64,
               'releaseId':m.API_WORKER_CANDIDATE, 'revision':m.MIGRATION_BASE_SHA,
               'startedAt':'2026-10-21T08:00:00.000000000Z'}
OP_WEB8158 = {**OP, 'schema':m.WEB8158_SCHEMA, 'profile':'production',
              'toolCommit':OP['controllerSha'], 'releaseId':OP['controllerSha']+'-11-1',
              'controllerSourceCiRunId':'11', 'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256,
              'expectedApi':CURRENT_API,
              'confirmation':'BACKUP_RESTORE_WEB8158_'+'3'*12+'_KEEP_API_8158AC445C9F'}


def current_web_scenario(directory, namespace=False, fault=None):
    if not namespace:
        return Scenario(directory, fault, OP_WEB8158, API_WORKER_LEDGER)
    scenario = NamespaceScenario(directory, post=True, fault=fault)
    scenario.op = copy.deepcopy(OP_WEB8158)
    scenario.op['schema'] = m.NS_WEB8158_SCHEMA
    scenario.op['confirmation'] = 'BACKUP_RESTORE_WEB8158_PRIVATE_NAMESPACE_'+'3'*12+'_KEEP_API_8158AC445C9F'
    scenario.runtime_api = copy.deepcopy(CURRENT_API)
    scenario.op['controllerConfigSha256'] = m.digest(scenario.config)
    scenario.op['expectedBoundarySha256'] = m.digest(m.encoded(sorted([scenario.service_row(True),scenario.service_row(False)],key=lambda r:r['Id'])))
    scenario.request.write_bytes(m.encoded(scenario.op))
    with patch.object(m,'ROOT',scenario.root):
        scenario.plan=m.namespace_plan(scenario.op,m.encoded(scenario.op),m.namespace_sizing(1024,10**12,50*1024**3,NS_IMAGE),NS_IMAGE)
    return scenario


class CurrentWebBackupTests(unittest.TestCase):
    def test_exact_strict_request_and_mode_routing(self):
        for schema in (m.WEB8158_SCHEMA,m.NS_WEB8158_SCHEMA):
            op=copy.deepcopy(OP_WEB8158);op['schema']=schema
            if schema==m.NS_WEB8158_SCHEMA:
                op['confirmation']='BACKUP_RESTORE_WEB8158_PRIVATE_NAMESPACE_'+'3'*12+'_KEEP_API_8158AC445C9F'
            self.assertEqual(m.validate_operation(op,NOW,'2'*64),op)
            self.assertEqual(m.operation_mode(op),('web',op['releaseId']))
            self.assertEqual(m.is_namespace_operation(op),schema==m.NS_WEB8158_SCHEMA)
            self.assertEqual(m.is_disk_operation(op),schema==m.NS_WEB8158_SCHEMA)
            self.assertEqual(m.disk_ledger_sha(op),m.API_WORKER_LEDGER_SHA256)
            self.assertIsNone(m.v2_migration_proof(op,b'capsule',Path('/not-used')))
            changes=[lambda v:v.pop('profile'),lambda v:v.update(profile='beta'),lambda v:v.update(profile='unknown'),
                     lambda v:v.update(expectedLedgerSha256=m.API_WORKER_PRE_LEDGER_SHA256),
                     lambda v:v['expectedApi'].update(image=API['image']),lambda v:v['expectedApi'].update(releaseId=m.BASELINE),
                     lambda v:v['expectedApi'].update(restarts=1),lambda v:v['expectedApi'].update(revision='f'*40),
                     lambda v:v['expectedApi'].update(startedAt='unbound'),lambda v:v.update(toolCommit='f'*40),
                     lambda v:v.update(controllerSourceCiRunId='12'),lambda v:v.update(confirmation='yes'),
                     lambda v:v.update(migrationPlanSha256='a'*64),lambda v:v.update(extra=True)]
            for change in changes:
                bad=copy.deepcopy(op);change(bad)
                with self.subTest(schema=schema,change=change):
                    with self.assertRaises(m.Stop):m.validate_operation(bad,NOW,'2'*64)

    def test_raw_capacity_selection_and_fail_closed_limits(self):
        self.assertEqual(m.web8158_restore_schema(1024,10**12,10**12,NS_IMAGE),m.WEB8158_SCHEMA)
        self.assertEqual(m.web8158_restore_schema(3*1024**3,8*1024**3,60*1024**3,NS_IMAGE),m.NS_WEB8158_SCHEMA)
        for db,memory,disk in [(0,10**12,10**12),(3*1024**3,1024**3,60*1024**3),(3*1024**3,8*1024**3,1024)]:
            with self.assertRaises(m.Stop):m.web8158_restore_schema(db,memory,disk,NS_IMAGE)

    def test_both_engines_publish_current_api_ledger_and_bound_request(self):
        for namespace in (False,True):
            with self.subTest(namespace=namespace),tempfile.TemporaryDirectory(prefix='phub-current-web-') as directory:
                scenario=current_web_scenario(directory,namespace)
                result=scenario.invoke()
                canonical=scenario.root/'backups'/(OP_WEB8158['releaseId']+'-web')
                receipt=json.loads((canonical/'database-backup-receipt.json').read_bytes())
                self.assertEqual(receipt['baselineReleaseId'],m.API_WORKER_CANDIDATE)
                self.assertEqual(receipt['sourceLedgerSha256'],m.API_WORKER_LEDGER_SHA256)
                self.assertEqual(receipt['restoredLedgerSha256'],m.API_WORKER_LEDGER_SHA256)
                self.assertEqual((canonical/'backup-operation.json').read_bytes(),m.encoded(scenario.op))
                self.assertEqual(receipt['backupFile'],str(canonical/'database.pgcustom'))
                self.assertFalse(result['authorizesDeploy'])
                self.assertFalse((scenario.root/'standard/active').exists())

    def test_tmpfs_wrong_ledger_stops_before_dump_and_preserves_uncertainty(self):
        with tempfile.TemporaryDirectory(prefix='phub-current-web-') as directory:
            scenario=current_web_scenario(directory);scenario.ledger=API_WORKER_LEDGER[:-1]
            with self.assertRaisesRegex(m.Stop,'API_WORKER_LEDGER'):scenario.invoke()
            self.assertTrue((scenario.root/'standard/active').exists())
            self.assertFalse(any(m.SOURCE_DUMP in a for a in scenario.calls))

    def test_current_api_runtime_drift_never_dumps_or_false_succeeds(self):
        with tempfile.TemporaryDirectory(prefix='phub-current-web-') as directory:
            scenario=current_web_scenario(directory,fault='runtime-drift')
            with self.assertRaisesRegex(m.Stop,'RUNTIME_DRIFT'):scenario.invoke()
            self.assertFalse(any(m.SOURCE_DUMP in a for a in scenario.calls))

    def test_snapshot_drift_is_detected_at_entry_and_during_guards(self):
        for namespace in (False,True):
            for field in ('id','imageId','startedAt','restarts'):
                with self.subTest(namespace=namespace,field=field),tempfile.TemporaryDirectory(prefix='phub-current-web-') as directory:
                    scenario=current_web_scenario(directory,namespace)
                    original=scenario.service_row
                    reads=[0]
                    def row(api):
                        value=original(api)
                        if api:
                            reads[0]+=1
                            if reads[0]>=3:
                                if field=='id':value['Id']='f'*64
                                elif field=='imageId':value['Image']='sha256:'+'f'*64
                                elif field=='startedAt':value['State']['StartedAt']='2026-10-21T09:00:00.000000000Z'
                                else:value['RestartCount']=1
                        return value
                    scenario.service_row=row
                    with self.assertRaises(m.Stop):scenario.invoke()
                    self.assertFalse((scenario.root/'backups'/(OP_WEB8158['releaseId']+'-web')/'database-backup-receipt.json').exists())

    def test_namespace_lost_ack_reconciles_without_replaying_dump_or_restore(self):
        for phase in ('RESTORE_STARTED','PUBLISH_READY','PUBLISHED'):
            with self.subTest(phase=phase),tempfile.TemporaryDirectory(prefix='phub-current-web-') as directory:
                scenario=current_web_scenario(directory,True,'after:PHASE_'+phase)
                with self.assertRaises(m.Stop):scenario.invoke()
                self.assertTrue((scenario.root/'standard/active').exists())
                before=[a for a in scenario.privcalls if a[0] in ('create','start') or 'pg_restore' in a]
                dumps=[a for a in scenario.calls if m.SOURCE_DUMP in a]
                scenario.fault=None;scenario.invoke(True)
                self.assertEqual(before,[a for a in scenario.privcalls if a[0] in ('create','start') or 'pg_restore' in a])
                self.assertEqual(dumps,[a for a in scenario.calls if m.SOURCE_DUMP in a])
                self.assertFalse((scenario.root/'standard/active').exists())

    def test_source_is_authenticated_before_fixed_node_import(self):
        calls=[]
        def command(args,code,**kw):
            calls.append((args,kw))
            if args[0]=='/usr/bin/node':return b'WEB8158_SOURCE_VERIFIED'
            if args[-1]=='HEAD':return OP_WEB8158['controllerSha'].encode()
            if args[-1]=='HEAD^{tree}':return OP_WEB8158['controllerTree'].encode()
            if args[-2:]==['ls-files','-z']:return b'scripts/timeweb-critical-web.js\0'
            return b''
        info=SimpleNamespace(st_mode=stat.S_IFREG|0o644)
        with patch.object(m,'command',side_effect=command),patch.object(m,'secure',return_value=info):
            m.web8158_source(OP_WEB8158)
        args,kw=calls[-1]
        self.assertEqual(args[:2],['/usr/bin/node','--input-type=module'])
        self.assertIn('/opt/phub/timeweb-beta/standard/source/scripts/timeweb-critical-web.js',args[-1])
        self.assertEqual(kw['input_data'],m.encoded(OP_WEB8158));self.assertEqual(kw['timeout'],30)
        self.assertNotIn('NODE_OPTIONS',kw['environment']);self.assertNotIn('DOCKER_HOST',kw['environment'])
        for failure in ('dirty','wrong-head','bad-output','node-failure'):
            def bad(args,code,**kw):
                if failure=='dirty' and '--porcelain' in args:return b'M scripts/timeweb-critical-web.js'
                if failure=='wrong-head' and args[-1]=='HEAD':return b'f'*40
                if args[0]=='/usr/bin/node':
                    if failure=='node-failure':raise m.Stop('WEB8158_SOURCE')
                    if failure=='bad-output':return b'WEB8158_SOURCE_VERIFIED trailing'
                return command(args,code,**kw)
            calls.clear()
            with patch.object(m,'command',side_effect=bad),patch.object(m,'secure',return_value=info):
                with self.assertRaises(m.Stop):m.web8158_source(OP_WEB8158)
            if failure in ('dirty','wrong-head'):self.assertFalse(any(a[0]=='/usr/bin/node' for a,k in calls))


class Pre105RetirementContainerTests(unittest.TestCase):
    def fixture(self):
        ids=['171d1f4502062c18989dea8b848992af4db19cab64a4026da0505d0db76375b8',
             '282a39825fb79107fa28b2a6bcdea8308676c78c6f196ae20982a7a82b33884c']
        rows=[{'Id':i,'Image':'sha256:'+str(n+1)*64,
               'Config':{'Image':'registry.invalid/migrator@sha256:'+str(n+1)*64,
                         'Labels':{'com.docker.compose.service':'migrator'}},
               'RestartCount':0,'State':{'Status':'exited','StartedAt':'2026-01-01T00:00:00Z',
                                        'Health':{'Status':None}}}for n,i in enumerate(ids)]
        states={i:{'Id':i,'Status':'exited','Running':False,'ExitCode':0,'Dead':False,
                   'Restarting':False,'Paused':False,'Pid':0}for i in ids}
        baseline=m.digest(m.encoded(rows));calls=[];sample=[0]
        def docker(args):
            calls.append(args)
            if args==['ps','-aq','--no-trunc']:
                sample[0]+=1
                return ('\n'.join(r['Id']for r in rows)+'\n').encode()
            if args[0]=='ps':
                if 'name=^/phub-timeweb-migration-4e8280deb8a1-39931088343-1$'in args:return b''
                if args[1]=='-q':return b''
                return ('\n'.join(ids)+'\n').encode()
            if args[0]=='inspect':
                if args[2]==m.INSPECT_FORMAT:return m.encoded(next(r for r in rows if r['Id']==args[-1]))
                return m.encoded(states[args[-1]])
            raise AssertionError(args)
        return ids,rows,states,{'expectedBoundarySha256':baseline},docker,calls,sample

    def test_exact_retained_successful_migrators_are_read_only_and_stable(self):
        ids,rows,states,op,docker,calls,sample=self.fixture()
        with patch.object(m,'docker',side_effect=docker),patch.object(m,'pre105_retirement_seal',side_effect=AssertionError('write')),\
             patch.object(m,'atomic_exclusive',side_effect=AssertionError('write')),patch.object(Path,'unlink',side_effect=AssertionError('unlink')):
            self.assertEqual(m.pre105_retirement_containers(op),rows)
        self.assertEqual(sample[0],2)
        self.assertEqual(sum(a[0]=='inspect'and a[2]!=m.INSPECT_FORMAT for a in calls),4)

    def test_candidate_or_foreign_or_drift_or_unsafe_state_stops_before_write(self):
        variants=['candidate','running-filter','foreign','disappeared','duplicate','malformed','label-filter',
                  'image','label','started','restart-count','state-status','running','dead','restarting','paused',
                  'pid','exit-code','exit-bool','inspect-id','second-state','second-membership','second-candidate',
                  'second-running','second-image']
        for variant in variants:
            ids,rows,states,op,original,calls,sample=self.fixture()
            if variant=='image':rows[0]['Image']='sha256:'+'f'*64
            if variant=='label':rows[0]['Config']['Labels']={}
            if variant=='started':rows[0]['State']['StartedAt']='changed'
            if variant=='restart-count':rows[0]['RestartCount']=1
            if variant=='state-status':states[ids[0]]['Status']='created'
            if variant in ['running','dead','restarting','paused']:states[ids[0]][variant.capitalize()]=True
            if variant=='pid':states[ids[0]]['Pid']=42
            if variant=='exit-code':states[ids[0]]['ExitCode']=1
            if variant=='exit-bool':states[ids[0]]['ExitCode']=False
            if variant=='inspect-id':states[ids[0]]['Id']='f'*64
            def docker(args):
                candidate=args[0]=='ps'and any(a.startswith('name=')for a in args)
                label=args[0]=='ps'and 'label=com.docker.compose.service=migrator'in args
                if candidate and(variant=='candidate'or variant=='second-candidate'and sample[0]>=1):return (ids[0]+'\n').encode()
                if label and args[1]=='-q'and(variant=='running-filter'or variant=='second-running'and sample[0]>=2):return(ids[0]+'\n').encode()
                if args==['ps','-aq','--no-trunc']:
                    if variant in ['foreign','duplicate','malformed','disappeared']:
                        return ('\n'.join(ids+(['f'*64]if variant=='foreign'else[ids[0]]if variant=='duplicate'else['bad'])
                                              if variant!='disappeared'else ids[:1])+'\n').encode()
                    if variant=='second-membership'and sample[0]>=1:return(ids[0]+'\n').encode()
                if label and args[1]=='-aq'and variant=='label-filter':return b''
                if variant=='foreign'and args[0]=='inspect'and args[-1]=='f'*64:
                    return m.encoded({**rows[0],'Id':'f'*64})
                if args[0]=='inspect'and sample[0]>=2:
                    if variant=='second-state'and args[2]!=m.INSPECT_FORMAT:return m.encoded({**states[args[-1]],'Running':True})
                    if variant=='second-image'and args[2]==m.INSPECT_FORMAT:return m.encoded({**rows[0],'Image':'changed'})
                return original(args)
            with self.subTest(variant=variant),patch.object(m,'docker',side_effect=docker),\
                 patch.object(m,'pre105_retirement_seal',side_effect=AssertionError('write')),\
                 patch.object(m,'atomic_exclusive',side_effect=AssertionError('write')),\
                 patch.object(Path,'unlink',side_effect=AssertionError('unlink')):
                with self.assertRaises(m.Stop):m.pre105_retirement_containers(op)


class Pre105RetirementTests(unittest.TestCase):
    """Real metadata state machine/syscalls; source/DB/kernel proof is synthetic."""
    def fixture(self):
        temporary=tempfile.TemporaryDirectory(prefix='phub-pre105-retire-');self.addCleanup(temporary.cleanup)
        root=Path(temporary.name);(root/'operator').mkdir(mode=0o700);(root/'standard').mkdir(mode=0o700)
        raw=b'original synthetic backup request';migration=b'original synthetic migration request'
        value={'schema':'PHUB_NOTIFICATION_PRE105_RETIREMENT_V1','target':m.TARGET,'toolCommit':'a'*40,
            'toolFileSha256':'b'*64,'toolProofSha256':'c'*64,'toolInstallationSha256':'d'*64,
            'controllerSourceCiRunId':'123','backupOperationSha256':m.PRE105_RETIRED_BACKUP,
            'migrationOperationSha256':m.PRE105_RETIRED_MIGRATION,'dryRunSha256':None,
            'expiresAt':m.now_iso(),'confirmation':'RETIRE_EXPIRED_UNADMITTED_4E_KEEP_7CC_CANONICAL_BACKUP'}
        packet={'canonicalIdentities':{'dump':[1,2,3]},'ledger':'102','canonicalBackupRetained':True}
        value['dryRunSha256']=m.digest(m.encoded(packet));value['expiresAt']=m.datetime.datetime.fromtimestamp(time.time()+2400,m.datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        request_bytes=m.encoded(value)
        for p,b in [(root/'operator/database-backup-restore.json',raw),(root/'operator/api-worker-migration.json',migration),
                    (root/'operator/notification-pre105-retirement.json',request_bytes)]:p.write_bytes(b);p.chmod(0o600)
        original_identity=ORIGINAL_FILE_IDENTITY
        def root_identity(info):
            row=list(original_identity(info));row[2:4]=[0,0];return tuple(row)
        for item in [patch.object(m,'identity',side_effect=root_identity),patch.object(m,'ROOT',root),patch.object(m,'REQUEST',root/'operator/database-backup-restore.json'),
                     patch.object(m,'secure',side_effect=lambda p,*a,**k:Path(p).lstat()),
                     patch.object(m,'pre105_retirement_probe',return_value=(raw,migration,packet)),
                     patch.object(m,'rename_noreplace',side_effect=lambda a,b:os.rename(a,b))]:
            item.start();self.addCleanup(item.stop)
        return root,raw,migration,packet,request_bytes

    def run_transition(self,f,fail=None):
        counts={};original_fsync=os.fsync;original_rename=m.rename_noreplace;original_unlink=Path.unlink;original_mkdir=Path.mkdir;original_write=os.write
        def hit(name):
            counts[name]=counts.get(name,0)+1
            if fail==(name,counts[name]):raise RuntimeError('ACK_LOST')
        def fsync(fd):original_fsync(fd);hit('fsync')
        def rename(a,b):original_rename(a,b);hit('rename')
        def unlink(p,*a,**k):original_unlink(p,*a,**k);hit('unlink')
        def mkdir(p,*a,**k):original_mkdir(p,*a,**k);hit('mkdir')
        def write(fd,b):n=original_write(fd,b[:max(1,len(b)//2)]);hit('write');return n
        with patch.object(m.os,'fsync',side_effect=fsync),patch.object(m,'rename_noreplace',side_effect=rename),\
             patch.object(m.Path,'unlink',new=unlink),patch.object(m.Path,'mkdir',new=mkdir),patch.object(m.os,'write',side_effect=write):
            result=m.pre105_retirement_transition(*f[1:],execute=True)
        return result,counts

    def test_each_write_fsync_mkdir_rename_unlink_ack_resumes_only_owned_prefix(self):
        f=self.fixture();result,counts=self.run_transition(f)
        self.assertEqual(result['status'],'PRE_ADMISSION_EXPIRED_RETIRED');self.assertFalse(result['databaseMutated'])
        # Reuse the same fixture root with all root patches unwound per subtest.
        for name,count in counts.items():
            for point in range(1,count+1):
                with self.subTest(syscall=name,point=point):
                    f=self.fixture()
                    with self.assertRaisesRegex(RuntimeError,'ACK_LOST'):self.run_transition(f,(name,point))
                    resumed,_=self.run_transition(f);again,_=self.run_transition(f)
                    self.assertEqual(resumed,again);self.assertEqual(resumed['status'],'PRE_ADMISSION_EXPIRED_RETIRED')
                    self.assertFalse((f[0]/'operator/database-backup-restore.json').exists())
                    self.assertFalse((f[0]/'operator/api-worker-migration.json').exists())
                    _,archive,_=m.pre105_retirement_paths()
                    self.assertEqual((archive/'backup-request.json').read_bytes(),f[1]);self.assertEqual((archive/'migration-request.json').read_bytes(),f[2])
        print('PRE105_RETIREMENT_ACK_WINDOWS_PASS',sum(counts.values()),counts)

    def test_readonly_plan_and_every_request_field_fail_closed(self):
        f=self.fixture();before=sorted(p.name for p in (f[0]/'operator').iterdir())
        result=m.pre105_retirement_transition(*f[1:],execute=False)
        self.assertEqual(result['status'],'READONLY_PRE_ADMISSION_EXPIRED_RETIREMENT')
        self.assertEqual(sorted(p.name for p in (f[0]/'operator').iterdir()),before)
        value=m.strict(f[4])
        for key in value:
            bad=dict(value);del bad[key]
            with self.subTest(key=key),self.assertRaises(m.Stop):m.pre105_retirement_request(bad)
        for key,val in [('schema','OTHER'),('backupOperationSha256','1'*64),('migrationOperationSha256','1'*64),
                        ('toolCommit',m.PRE105_RETIRED_SOURCE),('controllerSourceCiRunId','main'),('confirmation','OVERWRITE')]:
            with self.subTest(key=key),self.assertRaises(m.Stop):m.pre105_retirement_request({**value,key:val})

    def test_foreign_partial_archive_unproven_absence_and_terminal_reappearance_stop(self):
        for variant in ['foreign-incoming','foreign-empty-incoming','foreign-empty-archive','foreign-ready','foreign-ready-incoming','absent-migration','absent-backup','expired','proof-drift','foreign-archive','reappeared']:
            f=self.fixture();request,archive,preparation=m.pre105_retirement_paths()
            if variant=='foreign-ready':preparation.with_name(preparation.name+'.archive-ready.json').write_bytes(b'foreign')
            if variant=='foreign-ready-incoming':preparation.with_name(preparation.name+'.archive-ready.json.incoming').write_bytes(b'foreign')
            if variant=='foreign-empty-incoming':archive.with_name(archive.name+'.incoming').mkdir()
            if variant=='foreign-empty-archive':archive.mkdir()
            if variant=='foreign-incoming':preparation.with_name(preparation.name+'.incoming').write_bytes(b'foreign')
            if variant=='absent-migration':(f[0]/'operator/api-worker-migration.json').unlink()
            if variant=='absent-backup':m.REQUEST.unlink()
            if variant=='expired':
                value=m.strict(f[4]);value['expiresAt']='2026-01-01T00:00:00.000Z';f=(*f[:4],m.encoded(value));request.write_bytes(f[4])
            if variant=='proof-drift':f=(*f[:3],{'ledger':'103'},f[4])
            if variant=='foreign-archive':archive.mkdir();(archive/'foreign').write_bytes(b'unknown')
            if variant=='reappeared':self.run_transition(f);m.REQUEST.write_bytes(f[1])
            if variant in ['foreign-empty-incoming','foreign-empty-archive','foreign-ready','foreign-ready-incoming','foreign-incoming']:
                with self.subTest(readonly=variant),self.assertRaises(m.Stop):m.pre105_retirement_transition(*f[1:],execute=False)
            with self.subTest(variant=variant),self.assertRaises(m.Stop):self.run_transition(f)
            if variant!='reappeared':self.assertFalse((archive/'receipt.json').exists())

    def test_existing_lock_descriptors_reject_missing_and_replacement_after_flock(self):
        import fcntl
        f=self.fixture();root=f[0]
        with self.assertRaises(FileNotFoundError):
            with m.pre105_retirement_locks():pass
        for name in ['database-backup-disk-process.lock','api-worker-executor.lock']:
            path=root/'standard'/name;path.write_bytes(b'');path.chmod(0o600)
        real=fcntl.flock
        def replace(fd,flags):
            real(fd,flags);path=root/'standard/database-backup-disk-process.lock'
            path.rename(path.with_name(path.name+'.preserved'));path.write_bytes(b'new')
        with patch.object(fcntl,'flock',side_effect=replace),self.assertRaisesRegex(m.Stop,'RETIREMENT_LOCK'):
            with m.pre105_retirement_locks():pass


class PostCleanupLostAck(Exception):pass
class PostCleanupCase:
 def __init__(self):
  self.tmp=tempfile.TemporaryDirectory(prefix='7cc-tail-test-',dir=tempfile.gettempdir());self.root=Path(self.tmp.name);self.work=self.root/'backups'/('.disk-restore-'+m.digest(m.encoded({'schema':m.NOTIFICATION_PRE105_SCHEMA})));self.work.mkdir(mode=0o700,parents=True);self.pub=self.work/'publication';self.pub.mkdir(mode=0o700);self.lock=self.root/'active';self.lock.mkdir(mode=0o700);self.cg=self.root/'service-cgroup';self.cg.mkdir();self.op={'schema':m.NOTIFICATION_PRE105_SCHEMA};self.raw=m.encoded(self.op);self.sha=m.digest(self.raw);self.unit=True;self.slice=True;self.foreign=False;self.count={};self.fail=None;self.stack=ExitStack()
  self.plan={'operationSha256':self.sha,'work':str(self.work),'canonical':str(self.root/'canonical'),'publication':str(self.pub),'image':str(self.root/'image'),'mount':str(self.root/'mount'),'mapperPath':str(self.root/'mapper'),'pendingLock':str(self.root/'never-created-pending-lock'),'expectedLedgerSha256':m.API_WORKER_LEDGER_SHA256,'isolation':{'unit':'owned.service','slice':'owned.slice'}}
  self.admission={'supervisor':{'process':{'pid':885000000},'bounds':{'path':str(self.cg)}}}
  for p,b in [(self.work/'backup-operation.json',self.raw),(self.work/'disk-plan.json',m.encoded(self.plan)),(self.pub/'backup-operation.json',self.raw),(self.pub/'preimage-proof.json',b'{}'),(self.pub/'database.pgcustom',b'IMMUTABLE SYNTHETIC DUMP'),(self.lock/'backup-restore.json',b'owned')]:p.write_bytes(b);p.chmod(0o600)
  self.dumpSha=m.digest((self.pub/'database.pgcustom').read_bytes());r={'backupFile':str(Path(self.plan['canonical'])/'database.pgcustom'),'backupSha256':self.dumpSha,'sourceLedgerSha256':m.API_WORKER_LEDGER_SHA256,'restoredLedgerSha256':m.API_WORKER_LEDGER_SHA256,'preimageSha256':m.digest(b'{}')};self.receipt=m.encoded(r);(self.pub/'database-backup-receipt.json').write_bytes(self.receipt);(self.pub/'database-backup-receipt.json').chmod(0o600)
  def secure(p,kind='file',mode=None):
   p=Path(p);s=p.lstat();m.need(not p.is_symlink()and s.st_uid==os.getuid()and s.st_nlink>=1,'FIXTURE_CUSTODY');m.need(stat.S_ISDIR(s.st_mode)if kind=='dir'else stat.S_ISREG(s.st_mode),'FIXTURE_TYPE');m.need(mode is None or stat.S_IMODE(s.st_mode)==mode,'FIXTURE_MODE');return s
  self.stack.enter_context(patch.object(m,'secure',side_effect=secure));self.stack.enter_context(patch.object(m,'LOCK',self.lock));self.stack.enter_context(patch.object(m,'ROOT',self.root))
  # Kernel/syscall fixtures only; actual release, journal, publication, unlock and reconciliation execute.
  original_stat=os.stat
  def osstat(p,*a,**k):return SimpleNamespace(st_ino=1)if str(p)=='/proc/self/ns/mnt'else original_stat(p,*a,**k)
  self.stack.enter_context(patch.object(m.os,'stat',side_effect=osstat))
  for name,value in [('namespace_alias_restored',None),('namespace_mask_restored',None),('namespace_runtime_mounts_empty',None),('namespace_alias_baseline',{'alias':True}),('namespace_mask_source_baseline',None),('namespace_daemon_absent',None)]:self.stack.enter_context(patch.object(m,name,return_value=value))
  self.stack.enter_context(patch.object(m,'namespace_frozen_source',return_value={'mountNamespace':1}))
  self.stack.enter_context(patch.object(m,'namespace_admission',side_effect=lambda *a:self.admission))
  self.stack.enter_context(patch.object(m,'namespace_members',side_effect=lambda *a:([885000000,999]if self.foreign else[885000000])if self.unit else[]))
  self.stack.enter_context(patch.object(m,'namespace_unit',side_effect=lambda p:{'ActiveState':'active'if self.unit else'inactive','LoadState':'loaded'if self.unit else'not-found','MainPID':'885000000'if self.unit else'0'}))
  self.stack.enter_context(patch.object(m,'namespace_show',side_effect=lambda *a:{'ActiveState':'active'if self.slice else'inactive'}));self.stack.enter_context(patch.object(m,'namespace_slice',return_value={'exact':True}))
  def slice_terminal(*a):m.need(not self.slice and not self.unit,'SLICE_NOT_TERMINAL')
  self.stack.enter_context(patch.object(m,'namespace_slice_terminal',side_effect=slice_terminal));self.stack.enter_context(patch.object(m,'disk_loop',return_value=None))
  def command(args,*a,**k):
   assert args[:2]==['/usr/bin/systemctl','stop'];self.hit('stop_before')
   if args[2]=='owned.service':self.unit=False;self.cg.rmdir()
   elif args[2]=='owned.slice':self.slice=False
   else:raise AssertionError('foreign stop')
   self.hit('stop_after');return b''
  self.stack.enter_context(patch.object(m,'command',side_effect=command))
  self.stack.enter_context(patch.object(m,'disk_prerequisites'));self.stack.enter_context(patch.object(m,'namespace_validate_plan',side_effect=lambda op,raw,plan:plan));self.stack.enter_context(patch.object(m,'disk_context',side_effect=lambda *a,**k:(self.guard,self.owned)))
  def initial_rename(a,b):m.need(not os.path.lexists(b),'NOREPLACE');os.rename(a,b);m.sync_directory(Path(a).parent)
  self.stack.enter_context(patch.object(m,'rename_noreplace',side_effect=initial_rename))
  self.j=m.DiskJournal(self.work,self.sha)
  for phase,meta in [('LOCK_PREPARED',{}),('NAMESPACE_SLICE_START_INTENT',{}),('NAMESPACE_SLICE_READY',{'identity':{'exact':True}}),('NAMESPACE_UNIT_START_INTENT',{}),('NAMESPACE_READY',{'receipt':self.admission}),('ALIAS_BASELINE',{'identity':{'alias':True}}),('CONTAINERD_MASK_BASELINE',{'identity':{'mask':True}}),('CONTAINERD_MASK_INTENT',{}),('CONTAINERD_MASK_UNMOUNTED',{}),('ALIAS_MOUNT_INTENT',{}),('ALIAS_UNMOUNTED',{}),('DAEMON_START_INTENT',{}),('DAEMON_STOPPED',{'identity':{'original':True}}),('RESTORE_CREATED',{'containerId':'original'}),('CONTAINER_REMOVE_INTENT',{}),('CONTAINER_REMOVED',{'containerId':'original'}),('RESTORE_VERIFIED',{}),('PUBLISH_READY',{'receiptSha256':m.digest(self.receipt),'dumpSha256':self.dumpSha}),('NAMESPACE_STORAGE_CLEANED',{})]:self.j.add(phase,**meta)
  self.initial=(self.work/'backup-operation.json').read_bytes();self.baseCount=len(self.j.events)
 def hit(self,key):
  self.count[key]=self.count.get(key,0)+1
  if self.fail==(key,self.count[key]):raise PostCleanupLostAck(self.fail)
 def owned(self,optional=False):
  j=m.DiskJournal(self.work,self.sha)
  if not self.lock.exists():m.need(optional and j.find('UNLOCK_INTENT')is not None,'LOCK_MISSING');return False
  marker=self.lock/'backup-restore.json';m.need((marker.exists()and marker.read_bytes()==b'owned')or(j.find('UNLOCK_INTENT')is not None and not list(self.lock.iterdir())),'LOCK_DRIFT');return True
 def guard(self,**kwargs):
  assert(self.work/'backup-operation.json').read_bytes()==self.initial;self.owned(kwargs.get('optional_lock',False))
 def run(self,kind='compat',fail=None):
  self.count={};self.fail=fail;realfsync=os.fsync;realrename=os.rename;realunlink=Path.unlink;realrmdir=Path.rmdir
  def fsync(fd):realfsync(fd);self.hit('fsync')
  def rename(a,b):m.need(not os.path.lexists(b),'NOREPLACE');realrename(a,b);self.hit('rename');m.sync_directory(Path(a).parent)
  def unlink(p,*a,**k):r=realunlink(p,*a,**k);self.hit('unlink');return r
  def rmdir(p,*a,**k):r=realrmdir(p,*a,**k);self.hit('rmdir');return r
  with patch.object(m.os,'fsync',side_effect=fsync),patch.object(m,'rename_noreplace',side_effect=rename),patch.object(Path,'unlink',new=unlink),patch.object(Path,'rmdir',new=rmdir):
   j=m.DiskJournal(self.work,self.sha)
   m.reconcile_namespace(self.op,self.raw,'fixture-tool')
  return dict(self.count)
 def check(self):
  j=m.DiskJournal(self.work,self.sha);assert j.find('RECONCILED')is not None;assert not self.lock.exists()and not self.unit and not self.slice
  canonical=Path(self.plan['canonical']);assert m.digest((canonical/'database.pgcustom').read_bytes())==self.dumpSha;assert(canonical/'backup-operation.json').read_bytes()==self.raw;assert(self.work/'backup-operation.json').read_bytes()==self.initial
 def close(self):self.stack.close();self.tmp.cleanup()

class PostCleanupReleaseTests(unittest.TestCase):
 def test_canonical_tail_and_each_ack_boundary_without_reentering_removed_alias(self):
  c=PostCleanupCase()
  try:
   with patch.object(m,'namespace_enter',side_effect=AssertionError('ALIAS_REENTRY_FORBIDDEN')):
    counts=c.run();c.check()
  finally:c.close()
  resumed=0;owned=0
  for name,total in counts.items():
   for point in range(1,total+1):
    with self.subTest(syscall=name,point=point):
     c=PostCleanupCase()
     try:
      with self.assertRaises(PostCleanupLostAck):c.run(fail=(name,point))
      j=m.DiskJournal(c.work,c.sha)
      if j.find('NAMESPACE_RELEASE_INTENT') is not None:
       c.run();c.check();c.run();c.check();resumed+=1
      else:
       # Existing journal protocol retains uncertain pre-intent temporary files.
       self.assertTrue(c.lock.exists() and c.unit and c.slice);owned+=1
     finally:c.close()
  print('POST_CLEANUP_CANONICAL_ACK_WINDOWS_PASS',sum(counts.values()),resumed,owned)
 def test_missing_admission_storage_foreign_member_or_unfinished_cleanup_cannot_release(self):
  for variant in ['ready','storage','foreign','daemon','alias']:
   c=PostCleanupCase()
   try:
    j=m.DiskJournal(c.work,c.sha)
    if variant=='ready':j.events=[e for e in j.events if e['phase']!='NAMESPACE_READY']
    if variant=='daemon':j.events=[e for e in j.events if e['phase']!='DAEMON_STOPPED']
    if variant=='alias':j.events=[e for e in j.events if e['phase']!='ALIAS_UNMOUNTED']
    if variant=='storage':Path(c.plan['image']).write_bytes(b'foreign')
    if variant=='foreign':c.foreign=True
    with self.subTest(variant=variant),self.assertRaises(m.Stop):
     m.namespace_postcleanup_attest(c.plan,c.op,j)
     m.namespace_release(c.plan,c.op,j)
    self.assertTrue(c.lock.exists() and c.unit and c.slice)
   finally:c.close()


class Pre105RetiredCustodyTests(unittest.TestCase):
    fixture=Pre105RetirementTests.fixture
    run_transition=Pre105RetirementTests.run_transition

    def terminal(self):
        root,raw,migration,_,request=self.fixture()
        raw=m.encoded({'synthetic':'original backup operation'})
        (root/'operator/database-backup-restore.json').write_bytes(raw)
        canonical=root/'backups'/(m.PRE105_RETIRED_SOURCE+'-39927484426-1-notification-pre105');canonical.mkdir(parents=True,mode=0o700)
        dump=b'isolated synthetic canonical dump';preimage=b'synthetic full-owner ACL preimage'
        backup_receipt=m.encoded({'backupSha256':m.digest(dump)})
        for name,data in [('backup-operation.json',raw),('preimage-proof.json',preimage),
                          ('database-backup-receipt.json',backup_receipt),('database.pgcustom',dump)]:
            path=canonical/name;path.write_bytes(data);path.chmod(0o600)
        for name,value in [('PRE105_RETIRED_BACKUP',m.digest(raw)),('PRE105_RETIRED_MIGRATION',m.digest(migration)),
                           ('PRE105_RETIRED_PREIMAGE',m.digest(preimage)),('PRE105_RETIRED_RECEIPT',m.digest(backup_receipt))]:
            item=patch.object(m,name,value);item.start();self.addCleanup(item.stop)
        packet={'backupOperationSha256':m.PRE105_RETIRED_BACKUP,'migrationOperationSha256':m.PRE105_RETIRED_MIGRATION,
                'canonicalPath':str(canonical),'canonicalIdentities':{p.name:list(m.identity(p.lstat())) for p in canonical.iterdir()},
                'preimageSha256':m.PRE105_RETIRED_PREIMAGE,'ledgerSha256':m.API_WORKER_LEDGER_SHA256}
        value=m.strict(request);value.update(backupOperationSha256=m.PRE105_RETIRED_BACKUP,
            migrationOperationSha256=m.PRE105_RETIRED_MIGRATION,dryRunSha256=m.digest(m.encoded(packet)))
        request=m.encoded(value);(root/'operator/notification-pre105-retirement.json').write_bytes(request)
        for item in [patch.object(m,'pre105_retirement_probe',return_value=(raw,migration,packet)),patch.object(m,'_tool_custody_local')]:
            item.start();self.addCleanup(item.stop)
        self.run_transition((root,raw,migration,packet,request))
        return value,canonical,m.pre105_retirement_paths()[1]

    def test_offline_canonical_attest_after_enrollment_never_queries_old_source_or_writes(self):
        value,canonical,archive=self.terminal()
        with patch.object(m,'notification_early_source',side_effect=AssertionError('old source no longer enrolled')),\
             patch.object(m,'pre105_retirement_seal',side_effect=AssertionError('read-only')),\
             patch.object(m.Path,'read_text',return_value='different-host-boot'):
            proof=m.pre105_retired_backup_attest(value)
            self.assertEqual(proof['status'],'RETIRED_CANONICAL_BACKUP_VERIFIED')
            self.assertFalse(proof['databaseMutated']);self.assertTrue((canonical/'database.pgcustom').exists())

    def test_terminal_extra_members_unlink_schema_identity_and_member_hash_drift_reject(self):
        for variant in ['foreign','incoming','missing-identity','extra-field','forged-identity','member-hash','canonical-drift']:
            value,canonical,archive=self.terminal()
            if variant in ['foreign','incoming']:(archive/('foreign' if variant=='foreign' else 'receipt.json.incoming')).write_bytes(b'unknown')
            if variant in ['missing-identity','extra-field','forged-identity','member-hash']:
                intent=archive/'migration-unlink-intent.json';entry=m.strict(intent.read_bytes())
                if variant=='missing-identity':del entry['identity']
                if variant=='extra-field':entry['unknown']=True
                if variant=='forged-identity':entry['identity']=[1,2]
                if variant=='member-hash':entry['identity'][0]+=1
                for name in ['migration-unlink-intent.json','migration-unlinked.json']:(archive/name).write_bytes(m.encoded(entry))
                # Even rehashed foreign entry schemas/identities must be rejected independently.
                if variant!='member-hash':
                    receipt=m.strict((archive/'receipt.json').read_bytes())
                    for name in ['migration-unlink-intent.json','migration-unlinked.json']:receipt['memberSha256'][name]=m.digest((archive/name).read_bytes())
                    (archive/'receipt.json').write_bytes(m.encoded(receipt))
            if variant=='canonical-drift':(canonical/'database.pgcustom').write_bytes(b'changed')
            with self.subTest(variant=variant),self.assertRaises(m.Stop):m.pre105_retired_backup_attest(value)


class CompletedNotificationBackupCustodyTests(unittest.TestCase):
    def fixture(self):
        old={'schema':'PHUB_TIMEWEB_NOTIFICATION_PRE0105_BACKUP_NAMESPACE_V1','controllerSha':'a'*40,'controllerTree':'b'*40,
             'controllerSourceCiRunId':'100','toolCommit':'a'*40,'toolFileSha256':'c'*64,
             'packageDescriptorSha256':'d'*64,'catalogsSha256':'e'*64,
             'expectedApi':{'id':'1'*64},'expectedPostgres':{'id':'2'*64}}
        raw=m.encoded(old)
        reference={k:old[k] for k in ('controllerSha','controllerTree','controllerSourceCiRunId','packageDescriptorSha256','catalogsSha256')}
        reference.update(backup={'operationSha256':m.digest(raw),'sha256':'f'*64,'preimageSha256':'3'*64},target={'databaseName':'synthetic','systemIdentifier':'123'})
        rollout={'schema':'PHUB_TIMEWEB_API_WORKER_NOTIFICATION_0105_OPERATION_V3','controllerSha':'4'*40,'controllerTree':'5'*40,
                 'controllerSourceCiRunId':'400','completedMigration':reference,'expectedApi':old['expectedApi'],'expectedPostgres':old['expectedPostgres']}
        return old,raw,rollout

    def context(self,old,raw,rollout):
        stack=ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(m,'__file__',str(m.ROOT/'standard/source/scripts/control-timeweb-database-backup.py')))
        stack.enter_context(patch.object(m.os,'getuid',return_value=0));stack.enter_context(patch.object(m.os,'getgid',return_value=0))
        stack.enter_context(patch.object(m.sys,'flags',SimpleNamespace(isolated=1,no_site=1,dont_write_bytecode=1,optimize=0)))
        stack.enter_context(patch.object(m.os,'uname',return_value=SimpleNamespace(nodename='msk-1-vm-z8ks',machine='x86_64')))
        source=stack.enter_context(patch.object(m,'_notification_source_program',return_value=('NEW_SOURCE_AUTH;',{})))
        command=stack.enter_context(patch.object(m,'command',return_value=b'COMPLETED_BACKUP_SOURCE_VERIFIED'))
        helper=stack.enter_context(patch.object(m,'_tool_custody_local'))
        reads={m.ROOT/'operator/api-worker-upgrade.json':m.encoded(rollout),m.REQUEST:raw}
        read=stack.enter_context(patch.object(m,'read_secure',side_effect=lambda path,*a:reads[Path(path)]))
        for name in ('execute','execute_disk','execute_namespace','reconcile_disk','reconcile_namespace','notification_source','notification_terminal_source'):
            stack.enter_context(patch.object(m,name,side_effect=AssertionError('FORWARD_OR_OLD_SOURCE_FORBIDDEN')))
        return source,command,helper,reads,read

    def test_new_source_authenticates_only_old_immutable_helper_and_raw_request_no_forward(self):
        old,raw,rollout=self.fixture();source,command,helper,reads,read=self.context(old,raw,rollout)
        m.completed_notification_terminal_tool_custody(old,raw,rollout)
        source.assert_called_once_with(rollout);helper.assert_called_once_with(old)
        self.assertIn('validateNotificationOperation(op)',command.call_args.args[0][-1])
        self.assertEqual(command.call_args.kwargs['input_data'],m.encoded(rollout))

    def test_foreign_current_request_wrong_old_raw_source_or_expected_target_reject(self):
        for kind in ('request','old_raw','tool','source','tree','ci','descriptor','catalog','api','postgres'):
            with self.subTest(kind=kind):
                old,raw,rollout=self.fixture();source,command,helper,reads,read=self.context(old,raw,rollout)
                if kind=='request':reads[m.ROOT/'operator/api-worker-upgrade.json']=m.encoded({**rollout,'controllerSha':'9'*40})
                elif kind=='old_raw':reads[m.REQUEST]=raw+b' '
                elif kind=='tool':old={**old,'toolCommit':'9'*40}
                elif kind in ('api','postgres'):old={**old,'expected'+('Api' if kind=='api' else 'Postgres'):{'id':'9'*64}}
                else:
                    key={'source':'controllerSha','tree':'controllerTree','ci':'controllerSourceCiRunId','descriptor':'packageDescriptorSha256','catalog':'catalogsSha256'}[kind]
                    old={**old,key:'9'*len(old[key])}
                with self.assertRaises(m.Stop):m.completed_notification_terminal_tool_custody(old,raw,rollout)
                helper.assert_not_called()

    def test_source_or_helper_object_failure_stops_before_terminal_proof(self):
        old,raw,rollout=self.fixture();source,command,helper,reads,read=self.context(old,raw,rollout)
        command.return_value=b'FOREIGN_SOURCE'
        with self.assertRaisesRegex(m.Stop,'COMPLETED_BACKUP_SOURCE'):m.completed_notification_terminal_tool_custody(old,raw,rollout)
        helper.assert_not_called();command.return_value=b'COMPLETED_BACKUP_SOURCE_VERIFIED';helper.side_effect=m.Stop('OLD_OBJECT_DRIFT')
        with self.assertRaisesRegex(m.Stop,'OLD_OBJECT_DRIFT'):m.completed_notification_terminal_tool_custody(old,raw,rollout)

    def test_completed_reference_keeps_terminal_dump_preimage_acl_target_and_journal_checks(self):
        with tempfile.TemporaryDirectory(prefix='completed-backup-proof-') as directory:
            root=Path(directory);old,raw,rollout=self.fixture()
            work=root/'backups'/('.disk-restore-'+m.digest(raw));work.mkdir(parents=True)
            canonical=root/'backups'/'canonical';canonical.mkdir()
            dump=b'synthetic verified pgcustom bytes'
            security={'roles':[{'rolname':'synthetic_owner'}],'acl':'synthetic_full_owner_acl'}
            initial={'target':rollout['completedMigration']['target'],'security':security,'state':{'ledger':'102'}}
            preimage=m.encoded(initial)
            receipt={'preimageSha256':m.digest(preimage),'backupSha256':m.digest(dump),'operationSha256':m.digest(raw),
                     'sourceLedgerSha256':m.API_WORKER_PRE_LEDGER_SHA256,'restoredLedgerSha256':m.API_WORKER_PRE_LEDGER_SHA256,
                     'target':initial['target'],'restoreVerified':True,'securityPreimageSha256':m.digest(m.encoded(security)),
                     'restoredSecuritySha256':m.digest(m.encoded(security)),'roleClosureSha256':m.digest(m.encoded(security['roles'])),
                     'restoreImage':m.PG_IMAGE,'schema':'PHUB_TIMEWEB_NOTIFICATION_PRE105_BACKUP_RESTORE_V1'}
            receipt_raw=m.encoded(receipt)
            members={'backup-operation.json':raw,'preimage-proof.json':preimage,'database-backup-receipt.json':receipt_raw,'database.pgcustom':dump}
            for name,data in members.items():(canonical/name).write_bytes(data);(canonical/name).chmod(0o600)
            (work/'backup-operation.json').write_bytes(raw);(work/'disk-plan.json').write_bytes(b'{}')
            plan={'operationSha256':m.digest(raw),'canonical':str(canonical),'isolation':{'unit':'synthetic'}}
            events={phase:{} for phase in ('SECURITY_RESTORE_VERIFIED','RESTORE_VERIFIED','STORAGE_CLEANUP_VERIFIED','PUBLISHED','UNLOCK_INTENT','RECONCILED')}
            events.update(MIGRATION_ATTESTATION={'proof':initial},PUBLISH_READY={'receiptSha256':m.digest(receipt_raw)},PUBLISHED={'receiptSha256':m.digest(receipt_raw)},RESTORE_VERIFIED={'dumpSha256':m.digest(dump)},SECURITY_RESTORE_VERIFIED={'securitySha256':receipt['securityPreimageSha256'],'roleClosureSha256':receipt['roleClosureSha256']})
            with ExitStack() as stack:
                stack.enter_context(patch.object(m,'ROOT',root))
                stack.enter_context(patch.object(m,'secure',side_effect=lambda path,*a,**kw:Path(path).lstat()))
                completed=stack.enter_context(patch.object(m,'completed_notification_terminal_tool_custody'))
                stack.enter_context(patch.object(m,'notification_terminal_tool_custody',side_effect=AssertionError('old source forbidden')))
                stack.enter_context(patch.object(m,'namespace_validate_plan',return_value=plan))
                stack.enter_context(patch.object(m,'DiskJournal',return_value=SimpleNamespace(find=lambda phase:events.get(phase))))
                for name in ('namespace_terminal','namespace_require_no_unit_file','namespace_slice_terminal'):
                    stack.enter_context(patch.object(m,name))
                stack.enter_context(patch.object(m,'namespace_unit',return_value={'LoadState':'not-found','ActiveState':'inactive','MainPID':'0','ControlGroup':''}))
                stack.enter_context(patch.object(m,'disk_ledger_sha',return_value=m.API_WORKER_PRE_LEDGER_SHA256))
                for name in ('execute','execute_namespace','reconcile_namespace','notification_source'):
                    stack.enter_context(patch.object(m,name,side_effect=AssertionError('forward forbidden')))
                proof=m.notification_backup_reference(old,raw,'c'*64,completed_by=rollout)
                self.assertEqual(proof['receiptSha256'],m.digest(receipt_raw));completed.assert_called_once_with(old,raw,rollout)
                for name in members:
                    path=canonical/name;before=path.read_bytes();path.write_bytes(b'foreign')
                    with self.subTest(member=name),self.assertRaises(m.Stop):m.notification_backup_reference(old,raw,'c'*64,completed_by=rollout)
                    path.write_bytes(before)
                for key,value in [('target',{'databaseName':'foreign','systemIdentifier':'9'}),('restoredSecuritySha256','0'*64),('roleClosureSha256','0'*64)]:
                    changed=m.encoded({**receipt,key:value});(canonical/'database-backup-receipt.json').write_bytes(changed)
                    events['PUBLISH_READY']['receiptSha256']=events['PUBLISHED']['receiptSha256']=m.digest(changed)
                    with self.subTest(field=key),self.assertRaises(m.Stop):m.notification_backup_reference(old,raw,'c'*64,completed_by=rollout)
                (canonical/'database-backup-receipt.json').write_bytes(receipt_raw)
                events['PUBLISH_READY']['receiptSha256']=events['PUBLISHED']['receiptSha256']=m.digest(receipt_raw)
                for phase in ('RESTORE_VERIFIED','SECURITY_RESTORE_VERIFIED','RECONCILED'):
                    event=events.pop(phase)
                    with self.subTest(phase=phase),self.assertRaises(m.Stop):m.notification_backup_reference(old,raw,'c'*64,completed_by=rollout)
                    events[phase]=event

    def test_completed_main_is_fixed_readonly_entry_and_expiry_exception_does_not_execute(self):
        old,raw,rollout=self.fixture();source,command,helper,reads,read=self.context(old,raw,rollout)
        result={'operationSha256':rollout['completedMigration']['backup']['operationSha256'],'receiptSha256':'f'*64,'preimageSha256':'3'*64,'target':rollout['completedMigration']['target']}
        with patch.object(m.sys,'argv',['tool','--attest-completed-notification-backup',str(m.ROOT/'operator/api-worker-upgrade.json')]),\
             patch.object(m,'validate_operation',return_value=old) as validate,\
             patch.object(m,'notification_backup_reference',return_value=result) as proof,patch('sys.stdout',new_callable=io.StringIO) as output:
            m.completed_notification_backup_main()
            self.assertTrue(validate.call_args.kwargs['allow_expired']);proof.assert_called_once_with(old,raw,old['toolFileSha256'],completed_by=rollout)
            self.assertEqual(json.loads(output.getvalue()),result)
            proof.return_value={**result,'receiptSha256':'0'*64}
            with self.assertRaisesRegex(m.Stop,'COMPLETED_BACKUP_TERMINAL'):m.completed_notification_backup_main()
        with patch.object(m.sys,'argv',['tool','--attest-completed-notification-backup','/tmp/foreign']),patch.object(m,'read_secure',side_effect=AssertionError('read before fixed entry')):
            with self.assertRaisesRegex(m.Stop,'COMPLETED_BACKUP_ENTRY'):m.completed_notification_backup_main()


if __name__=='__main__':
    if len(sys.argv)==2 and sys.argv[1]=='--emit-namespace-fixture':
        print(json.dumps(namespace_fixture()))
    elif len(sys.argv)==3 and sys.argv[1] in ('--emit-web8158-fixture','--emit-web8158-namespace-fixture'):
        destination=Path(sys.argv[2]).resolve(strict=True)
        m.need(destination.is_relative_to(Path(tempfile.gettempdir()).resolve()) and destination.name.startswith('phub-backup-consumer-'), 'TEST_FIXTURE_PATH')
        scenario=current_web_scenario(destination,sys.argv[1]=='--emit-web8158-namespace-fixture')
        scenario.invoke()
        print(json.dumps({'transaction':str(destination/'backups'/(OP_WEB8158['releaseId']+'-web'))}))
    elif len(sys.argv)==3 and sys.argv[1]=='--emit-consumer-fixture':
        destination=Path(sys.argv[2]).resolve(strict=True)
        m.need(destination.is_relative_to(Path(tempfile.gettempdir()).resolve()) and destination.name.startswith('phub-backup-consumer-'), 'TEST_FIXTURE_PATH')
        scenario=Scenario(destination)
        scenario.invoke()
        print(json.dumps({'transaction':str(destination/'backups'/(OP['releaseId']+'-web'))}))
    elif len(sys.argv)==3 and sys.argv[1]=='--emit-api-worker-consumer-fixture':
        destination=Path(sys.argv[2]).resolve(strict=True)
        m.need(destination.is_relative_to(Path(tempfile.gettempdir()).resolve()) and destination.name.startswith('phub-backup-consumer-'), 'TEST_FIXTURE_PATH')
        scenario=Scenario(destination,operation=OP_API,ledger=API_WORKER_LEDGER)
        scenario.invoke()
        print(json.dumps({'transaction':str(destination/'backups'/(m.API_WORKER_CANDIDATE+'-api-worker'))}))
    elif len(sys.argv)==3 and sys.argv[1] in ('--emit-disk-pre99-consumer-fixture','--emit-disk-post101-consumer-fixture'):
        destination=Path(sys.argv[2]).resolve(strict=True)
        m.need(destination.is_relative_to(Path(tempfile.gettempdir()).resolve()) and destination.name.startswith('phub-backup-consumer-'), 'TEST_FIXTURE_PATH')
        scenario=DiskScenario(destination,post=sys.argv[1]=='--emit-disk-post101-consumer-fixture')
        scenario.invoke()
        print(json.dumps({'transaction':scenario.plan['canonical']}))
    else:
        unittest.main()
