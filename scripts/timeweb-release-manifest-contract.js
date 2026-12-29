import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  baseImageEvidence,
  parseBaseImageLock,
  validateBaseImageLock,
} from './verify-timeweb-base-images.js';
import { runTimewebSourceGit } from './verify-timeweb-frozen-source.js';

export class ReleaseManifestContractError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'ReleaseManifestContractError';
    this.reason = reason;
  }
}

function reject(reason) {
  throw new ReleaseManifestContractError(reason);
}

function readSchema(relativePath) {
  try {
    return JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8'));
  } catch {
    reject('schema_unavailable');
  }
}

export const currentSchema = readSchema('../deploy/timeweb/release-manifest.schema.json');
export const legacyV1Schema = readSchema('../deploy/timeweb/release-manifest.v1.schema.json');

const CURRENT_VERSION = currentSchema.properties.schemaVersion.const;
const LEGACY_VERSION = legacyV1Schema.properties.schemaVersion.const;
const COMPONENTS = currentSchema.properties.images.items.properties.component.enum;
const DIGEST_PATTERN = new RegExp(
  currentSchema.properties.images.items.properties.digest.pattern,
  'u',
);
const SHA_PATTERN = new RegExp(
  currentSchema.properties.publication.properties.workflowSha.pattern,
  'u',
);
const RUN_ID_PATTERN = new RegExp(
  currentSchema.properties.publication.properties.runId.pattern,
  'u',
);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value, expected) {
  return Object.keys(value).sort().join(',') === [...expected].sort().join(',');
}

function validateImages(images, schema, version) {
  if (!Array.isArray(images) || images.length !== COMPONENTS.length) reject('component_set');
  const itemSchema = schema.properties.images.items;
  const imageKeys = itemSchema.required;
  const seen = new Set();
  for (const image of images) {
    if (!isRecord(image)) reject('image_shape');
    if (!hasExactKeys(image, imageKeys)) reject('image_keys');
    if (!COMPONENTS.includes(image.component) || seen.has(image.component)) reject('component_set');
    seen.add(image.component);
    if (image.repository !== `ghcr.io/z6v6e6r/phub-${image.component}`) reject('repository');
    if (typeof image.digest !== 'string' || !DIGEST_PATTERN.test(image.digest)) reject('digest');
    if (
      image.architecture !== itemSchema.properties.architecture.const ||
      image.provenance !== true ||
      image.sbom !== true
    )
      reject('image_verification');
    if (version === CURRENT_VERSION) {
      if (typeof image.revision !== 'string' || !SHA_PATTERN.test(image.revision))
        reject('image_revision');
      if (typeof image.runtimeDigest !== 'string' || !DIGEST_PATTERN.test(image.runtimeDigest))
        reject('runtime_digest');
      if (image.publication !== true) reject('publication_verification');
      if (
        image.revision !== image.sourceMaterialSha ||
        image.runtimeDigest !== image.provenanceSubject ||
        image.runtimeDigest !== image.sbomSubject
      )
        reject('image_subjects');
    } else {
      if (image.revision !== itemSchema.properties.revision.const) reject('image_revision');
      if (image.reconciliation !== true) reject('reconciliation_verification');
    }
  }
  if (COMPONENTS.some((component) => !seen.has(component))) reject('component_set');
}

export function resolveApplicationTree(commit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit)) reject('git_commit');
  try {
    const tree = runTimewebSourceGit(['rev-parse', '--verify', `${commit}^{tree}`]);
    if (!/^[0-9a-f]{40}$/u.test(tree)) reject('git_tree');
    return tree;
  } catch (error) {
    if (error instanceof ReleaseManifestContractError) throw error;
    reject('git_tree_unavailable');
  }
}

function readExpectedBaseEvidence(lockPath) {
  if (typeof lockPath !== 'string' || lockPath.length === 0) reject('base_lock_path');
  try {
    const bytes = readFileSync(lockPath);
    const lock = validateBaseImageLock(parseBaseImageLock(bytes));
    return baseImageEvidence(lock, bytes);
  } catch (error) {
    if (error?.reason) reject(`base_lock_${error.reason}`);
    reject('base_lock_unavailable');
  }
}

function validateBaseEvidence(baseLock, baseImages, expected) {
  if (!isRecord(baseLock) || !hasExactKeys(baseLock, ['schema', 'sha256']))
    reject('base_lock_shape');
  if (!Array.isArray(baseImages) || baseImages.length !== expected.baseImages.length)
    reject('base_image_set');
  if (JSON.stringify(baseLock) !== JSON.stringify(expected.baseLock)) reject('base_lock_identity');
  const expectedById = new Map(expected.baseImages.map((image) => [image.id, image]));
  const seen = new Set();
  for (const image of baseImages) {
    if (!isRecord(image) || !hasExactKeys(image, Object.keys(expected.baseImages[0])))
      reject('base_image_shape');
    if (!expectedById.has(image.id) || seen.has(image.id)) reject('base_image_set');
    seen.add(image.id);
    if (JSON.stringify(image) !== JSON.stringify(expectedById.get(image.id)))
      reject('base_image_identity');
  }
  if (expected.baseImages.some((image) => !seen.has(image.id))) reject('base_image_set');
}

// Only the checked-out publisher may bind the reviewed recovery tree to a distinct workflow.
// Downstream consumers must supply an independent exact publication identity for this case.
function publicationMatchesSource(source, tree, workflow) {
  if (source === workflow) return true;
  return (
    ((source === 'cff1a3dfe5b02b933ab8e10b3ee8917711013f8e' &&
      tree === 'cc1f8b4fa3279f1b451bb2241f8770acb983f76d') ||
      (source === '922e2347ba76b4520fb1a9cf655cbd700ff356ba' &&
        tree === '0827254e728e415a2c1549198d983d0447b4a006') ||
      (source === '96afbe8b4ddf14d88dc378a1e96080853c59fcfe' &&
        tree === 'a2fe9ffcba5ef2190153ba958830d908e7c6f7d0')) &&
    workflow === runTimewebSourceGit(['rev-parse', '--verify', 'HEAD'])
  );
}

export function buildCurrentManifest(evidence, { expectedBaseLockPath } = {}) {
  if (!isRecord(evidence)) reject('publication_shape');
  const requiredEvidenceKeys = [
    'schemaVersion',
    'kind',
    'sourceSha',
    'sourceTree',
    'workflowSha',
    'repository',
    'platform',
    'runId',
    'runAttempt',
    'authorizesDeploy',
    'authorizesVpsProvisioning',
    'authorizesDatabaseMutation',
    'baseLock',
    'baseImages',
    'images',
  ];
  if (!hasExactKeys(evidence, requiredEvidenceKeys)) reject('publication_keys');
  const resolvedTree = resolveApplicationTree(evidence.sourceSha);
  const expectedBase = readExpectedBaseEvidence(expectedBaseLockPath);
  if (
    evidence.schemaVersion !== 1 ||
    evidence.kind !== 'phub-timeweb-amd64-publication' ||
    !publicationMatchesSource(evidence.sourceSha, resolvedTree, evidence.workflowSha) ||
    evidence.sourceTree !== resolvedTree ||
    evidence.repository !== currentSchema.properties.repository.const ||
    evidence.platform !== currentSchema.properties.platform.const ||
    typeof evidence.workflowSha !== 'string' ||
    !SHA_PATTERN.test(evidence.workflowSha) ||
    typeof evidence.runId !== 'string' ||
    !RUN_ID_PATTERN.test(evidence.runId) ||
    evidence.runAttempt !== currentSchema.properties.publication.properties.runAttempt.const ||
    evidence.authorizesDeploy !== false ||
    evidence.authorizesVpsProvisioning !== false ||
    evidence.authorizesDatabaseMutation !== false
  )
    reject('publication_header');
  validateBaseEvidence(evidence.baseLock, evidence.baseImages, expectedBase);
  if (!Array.isArray(evidence.images) || evidence.images.length !== COMPONENTS.length)
    reject('component_set');

  const byComponent = new Map();
  for (const image of evidence.images) {
    if (!isRecord(image)) reject('publication_image_shape');
    if (!COMPONENTS.includes(image.service) || byComponent.has(image.service))
      reject('component_set');
    if (
      image.sourceSha !== evidence.sourceSha ||
      image.sourceTree !== resolvedTree ||
      image.workflowSha !== evidence.workflowSha ||
      image.repository !== `ghcr.io/z6v6e6r/phub-${image.service}` ||
      image.publicationTag !==
        `amd64-sha-${evidence.sourceSha}-${evidence.runId}-${evidence.runAttempt}` ||
      image.platform !== currentSchema.properties.platform.const ||
      image.runId !== evidence.runId ||
      image.runAttempt !== evidence.runAttempt ||
      image.provenance !== 'slsa-v1-max' ||
      image.sbom !== 'spdx' ||
      typeof image.indexDigest !== 'string' ||
      !DIGEST_PATTERN.test(image.indexDigest) ||
      typeof image.runtimeDigest !== 'string' ||
      !DIGEST_PATTERN.test(image.runtimeDigest) ||
      image.provenanceSubject !== image.runtimeDigest ||
      image.sbomSubject !== image.runtimeDigest ||
      image.sourceMaterialSha !== evidence.sourceSha
    )
      reject('publication_image_identity');
    byComponent.set(image.service, image);
  }
  if (COMPONENTS.some((component) => !byComponent.has(component))) reject('component_set');

  return {
    schemaVersion: CURRENT_VERSION,
    repository: currentSchema.properties.repository.const,
    gitCommit: evidence.sourceSha,
    gitTree: resolvedTree,
    platform: currentSchema.properties.platform.const,
    publication: {
      workflow: currentSchema.properties.publication.properties.workflow.const,
      workflowSha: evidence.workflowSha,
      runId: evidence.runId,
      runAttempt: evidence.runAttempt,
    },
    baseLock: evidence.baseLock,
    baseImages: evidence.baseImages,
    images: COMPONENTS.map((component) => {
      const image = byComponent.get(component);
      return {
        component,
        repository: image.repository,
        digest: image.indexDigest,
        runtimeDigest: image.runtimeDigest,
        architecture: currentSchema.properties.images.items.properties.architecture.const,
        revision: evidence.sourceSha,
        provenance: true,
        provenanceSubject: image.provenanceSubject,
        sbom: true,
        sbomSubject: image.sbomSubject,
        sourceMaterialSha: image.sourceMaterialSha,
        publication: true,
      };
    }),
  };
}

function validateCurrent(manifest, expectedPublication, expectedBaseLockPath) {
  if (!hasExactKeys(manifest, currentSchema.required)) reject('keys');
  const resolvedTree = resolveApplicationTree(manifest.gitCommit);
  if (
    manifest.repository !== currentSchema.properties.repository.const ||
    manifest.gitTree !== resolvedTree ||
    manifest.platform !== currentSchema.properties.platform.const
  )
    reject('header');
  const publication = manifest.publication;
  const publicationSchema = currentSchema.properties.publication;
  if (!isRecord(publication) || !hasExactKeys(publication, publicationSchema.required))
    reject('publication_shape');
  if (
    publication.workflow !== publicationSchema.properties.workflow.const ||
    typeof publication.workflowSha !== 'string' ||
    !SHA_PATTERN.test(publication.workflowSha) ||
    (!publicationMatchesSource(manifest.gitCommit, resolvedTree, publication.workflowSha) &&
      !(
        (manifest.gitCommit === 'cff1a3dfe5b02b933ab8e10b3ee8917711013f8e' &&
          resolvedTree === 'cc1f8b4fa3279f1b451bb2241f8770acb983f76d' &&
          publication.workflowSha === 'c7e6f7a177c4269454964d73861455dbbbe600f8' &&
          publication.runId === '49458031693' &&
          publication.runAttempt === '1' &&
          createHash('sha256')
            .update(JSON.stringify(manifest, null, 2) + '\n')
            .digest('hex') ===
            '09b989da367d52afdde3611a57261c0d5a38fe19c0bb4ec64b82e5a23c0b1df5') ||
        (manifest.gitCommit === 'e0ed12f84b4c68a506f933c00d004d0e4a4072f9' &&
          resolvedTree === '75a5a9cdefc2f376f5f55e470902cac6fada29bc' &&
          publication.workflowSha === 'beb3abb94a8b91b3ea4b4cd4b9b83f4fad193ee1' &&
          publication.runId === '49359708354' &&
          publication.runAttempt === '1' &&
          createHash('sha256')
            .update(JSON.stringify(manifest, null, 2) + '\n')
            .digest('hex') === '82c71355199fd4a2636d55696c9e5d0428128d1026aac693a2c7292b3835fb00')
      )) ||
    (manifest.gitCommit !== publication.workflowSha && !expectedPublication) ||
    typeof publication.runId !== 'string' ||
    !RUN_ID_PATTERN.test(publication.runId) ||
    publication.runAttempt !== publicationSchema.properties.runAttempt.const
  )
    reject('publication_identity');
  if (
    expectedPublication &&
    (publication.workflowSha !== expectedPublication.workflowSha ||
      publication.runId !== expectedPublication.runId ||
      publication.runAttempt !== expectedPublication.runAttempt)
  )
    reject('publication_identity_mismatch');
  validateBaseEvidence(
    manifest.baseLock,
    manifest.baseImages,
    readExpectedBaseEvidence(expectedBaseLockPath),
  );
  validateImages(manifest.images, currentSchema, CURRENT_VERSION);
  if (
    manifest.images.some(
      (image) =>
        image.revision !== manifest.gitCommit || image.sourceMaterialSha !== manifest.gitCommit,
    )
  )
    reject('image_source_identity');
}

function validateLegacyV1(manifest, expectedPublication) {
  if (expectedPublication) reject('legacy_publication_identity');
  if (!hasExactKeys(manifest, legacyV1Schema.required)) reject('keys');
  if (
    manifest.repository !== legacyV1Schema.properties.repository.const ||
    manifest.gitCommit !== legacyV1Schema.properties.gitCommit.const ||
    manifest.platform !== legacyV1Schema.properties.platform.const
  )
    reject('header');
  validateImages(manifest.images, legacyV1Schema, LEGACY_VERSION);
  const reconciliationSchema = legacyV1Schema.properties.reconciliationRuns;
  const runIdPattern = new RegExp(reconciliationSchema.items.pattern, 'u');
  if (
    !Array.isArray(manifest.reconciliationRuns) ||
    manifest.reconciliationRuns.length !== reconciliationSchema.maxItems ||
    new Set(manifest.reconciliationRuns).size !== manifest.reconciliationRuns.length ||
    !manifest.reconciliationRuns.every(
      (runId) => typeof runId === 'string' && runIdPattern.test(runId),
    )
  )
    reject('reconciliation_runs');
}

export function validateCanonicalManifest(
  manifest,
  { expectedPublication, expectedBaseLockPath } = {},
) {
  if (!isRecord(manifest)) reject('shape');
  if (manifest.schemaVersion === CURRENT_VERSION) {
    validateCurrent(manifest, expectedPublication, expectedBaseLockPath);
  } else if (manifest.schemaVersion === LEGACY_VERSION) {
    validateLegacyV1(manifest, expectedPublication);
  } else {
    reject('schema_version');
  }
  return manifest.schemaVersion;
}
