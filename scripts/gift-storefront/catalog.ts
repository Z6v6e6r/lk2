import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { publicGiftCertificateCatalogSchema } from '../../packages/gift-certificates/src/index.js';
import {
  controlDenomination,
  storefrontCatalog,
  type StorefrontCatalog,
} from '../../packages/gift-certificates/src/storefront.js';

export const directory = '/run/gift06-catalog';
export const checksum = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const archive = z.strictObject({
  source: publicGiftCertificateCatalogSchema,
  images: z.array(digest).min(1).max(20),
});
export type Archive = z.infer<typeof archive>;
export const pointer = z.strictObject({
  id: z.uuid().nullable(),
  checked: z.number().int(),
  sha: digest.nullable(),
});
export function validateSource(raw: unknown) {
  const source = publicGiftCertificateCatalogSchema.parse(raw);
  if (
    source.designs.length > 20 ||
    source.denominations.length > 20 ||
    source.denominations.some((d) => !d.active || d.amountMinor < 500000) ||
    source.designs.some(
      (d) =>
        !d.active ||
        d.codeXPercent > 85 ||
        d.codeYPercent > 93 ||
        !/^\/public\/api\/v1\/local-padel\/gift-certificate-media\/[a-f0-9-]{36}$/.test(d.imageUrl),
    ) ||
    source.policy.validityStart !== 'ISSUE' ||
    source.policy.validityDays !== 365 ||
    source.policy.scheduledDeliveryEnabled ||
    !source.policy.emailAttachmentEnabled
  )
    throw Error('UNSUPPORTED_CATALOG');
  return source;
}
export function project(input: Archive, documents: StorefrontCatalog['documents']) {
  const source = validateSource(input.source);
  if (input.images.length !== source.designs.length) throw Error('IMAGE_COUNT');
  const catalog = storefrontCatalog.parse({
    id: source.id,
    title: source.title,
    documents,
    designs: source.designs.map(
      ({ id, key, title, alt, imageUrl, amountXPercent, amountYPercent }) => ({
        id,
        key,
        title,
        alt: /^тестовый сертификат(?:\s|$)/iu.test(alt) ? title : alt,
        imageUrl,
        amountXPercent,
        amountYPercent,
      }),
    ),
    denominations: source.denominations.map(({ id, amountMinor, currency }) => ({
      id,
      amountMinor,
      currency,
    })),
  });
  return {
    catalog,
    artwork: source.designs.map((d, i) => ({
      id: d.id,
      sha: input.images[i]!,
      x: d.codeXPercent,
      y: d.codeYPercent,
    })),
    validityStart: source.policy.validityStart,
    validityDays: source.policy.validityDays,
    activationDeadlineDays: source.policy.activationDeadlineDays,
  };
}
export function readArchive(dir: string, id: string, expected?: string) {
  const bytes = readFileSync(dir + '/' + z.uuid().parse(id) + '/record.json');
  const pinned = readFileSync(dir + '/' + id + '/sha256', 'utf8');
  if ((expected && pinned !== expected) || checksum(bytes) !== pinned) throw Error('DAMAGED');
  const record = archive.parse(JSON.parse(bytes.toString()));
  if (record.source.id !== id) throw Error('VERSION');
  return record;
}
export function imageBytes(dir: string, id: string, design: string, sha: string) {
  const bytes = readFileSync(
    dir + '/' + z.uuid().parse(id) + '/' + z.uuid().parse(design) + '.webp',
  );
  if (checksum(bytes) !== sha) throw Error('IMAGE_CHANGED');
  return bytes;
}
export function publications(dir: string, docs: StorefrontCatalog['documents']) {
  function current(now = Date.now()) {
    try {
      const { checked, id, sha } = pointer.parse(
        JSON.parse(readFileSync(dir + '/current', 'utf8')),
      );
      if (!id || !sha || checked > now || now - checked > 60000) return;
      const record = readArchive(dir, id, sha);
      const s = record.source;
      if (
        s.id !== id ||
        (s.availableFrom && Date.parse(s.availableFrom) > now) ||
        (s.availableTo && Date.parse(s.availableTo) <= now)
      )
        return;
      return project(record, docs);
    } catch {
      return;
    }
  }
  return {
    current,
    historical: (id: string) => project(readArchive(dir, id), docs),
    artwork: (id: string, version?: string) => {
      const data = current();
      const art = data?.artwork.find((d) => d.id === id);
      if (data && art && (!version || version === data.catalog.id))
        return imageBytes(dir, data.catalog.id, id, art.sha);
    },
  };
}

// Only the provisioned merchant profile can supply the exceptional preset.
// CUP prices and the custom field always retain the normal minimum.
export function activeSale(
  view: StorefrontCatalog | undefined,
  base: StorefrontCatalog,
  keepFixed: boolean,
) {
  if (!view || view.id === base.id) return;
  const fixed = keepFixed && base.denominations.find((d) => d.amountMinor === controlDenomination);
  if (!fixed) return view;
  return storefrontCatalog.parse({ ...view, denominations: [fixed, ...view.denominations] });
}
