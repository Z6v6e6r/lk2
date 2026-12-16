import {
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  chmodSync,
  mkdtempSync,
  rmSync,
  openSync,
  fsyncSync,
  closeSync,
} from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { renderGiftCertificatePdf } from '../../apps/worker/src/gift-certificate-pdf.js';
import { checksum, readArchive, validateSource, project, imageBytes } from './catalog.js';

const origin = 'http://127.0.0.1:53007';
const endpoint = origin + '/public/api/v1/local-padel/gift-certificate-catalog';
const options = () => ({ redirect: 'error' as const, signal: AbortSignal.timeout(10000) });
function flush(dir: string) {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
async function bounded(response: Response, limit: number) {
  if (!response.ok || !response.body) throw Error('SOURCE');
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error('SIZE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}
async function load(get: typeof fetch) {
  const response = await get(endpoint, options());
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  const raw: unknown = JSON.parse((await bounded(response, 256 * 1024)).toString());
  return validateSource(raw);
}
export function publisher(dir: string, get: typeof fetch) {
  const point = (id: string | null, sha: string | null) => {
    writeFileSync(dir + '/current.new', JSON.stringify({ id, sha, checked: Date.now() }), {
      mode: 0o644,
      flush: true,
    });
    renameSync(dir + '/current.new', dir + '/current');
    flush(dir);
  };
  return async () => {
    const source = await load(get);
    if (!source) {
      point(null, null);

      return 'CLOSED';
    }
    const id = source.id,
      dest = dir + '/' + id;
    if (!existsSync(dest)) {
      const stage = mkdtempSync(dir + '/.prepare-');
      try {
        const images: string[] = [];
        for (const d of source.designs) {
          const response = await get('http://127.0.0.1:15574/giftcard-preview' + d.imageUrl, {
            ...options(),
            headers: { 'X-Gift-Preview-Client': '127.0.0.1' },
          });
          if (response.headers.get('content-type')?.split(';')[0] !== 'image/webp')
            throw Error('FORMAT');
          const bytes = await bounded(response, 8 * 1024 * 1024);
          const image = sharp(bytes, { limitInputPixels: 5000000 });
          const info = await image.metadata();
          if (info.format !== 'webp' || (info.pages ?? 1) !== 1) throw Error('FORMAT');
          const png = await image.png().toBuffer();
          const pdf = await renderGiftCertificatePdf({
            certificateNumber: 'PREVIEW',
            activationCode: 'PhuL02-XXXXXX',
            recipientName: '',
            recipientMessage: null,
            designTitle: d.title,
            amountMinor: 100000000,
            codeXPercent: d.codeXPercent,
            codeYPercent: d.codeYPercent,
            amountXPercent: d.amountXPercent,
            amountYPercent: d.amountYPercent,
            ...source.policy,
            designImagePng: png,
          });
          if (pdf.length < 4096 || pdf.length > 1950000) throw Error('PDF_SIZE');
          images.push(checksum(bytes));
          writeFileSync(stage + '/' + d.id + '.webp', bytes, {
            mode: 0o644,
            flag: 'wx',
            flush: true,
          });
        }
        const record = { source, images };
        project(record, {
          seller: 'CUP',
          offerUrl: 'https://padlhub.ru/docs',
          privacyUrl: 'https://padlhub.ru/politica',
          offerVersion: 'v1',
          privacyVersion: 'v1',
        });
        writeFileSync(stage + '/record.json', JSON.stringify(record), { mode: 0o644, flush: true });
        writeFileSync(stage + '/sha256', checksum(JSON.stringify(record)), {
          mode: 0o644,
          flush: true,
        });
        if (JSON.stringify(await load(get)) !== JSON.stringify(source)) throw Error('REPUBLISHED');
        chmodSync(stage, 0o755);
        flush(stage);
        renameSync(stage, dest);
        flush(dir);
      } finally {
        if (existsSync(stage)) rmSync(stage, { recursive: true });
      }
    }
    const record = readArchive(dir, id);
    if (JSON.stringify(source) !== JSON.stringify(record.source)) throw Error('IMMUTABLE');
    const sha = checksum(readFileSync(dest + '/record.json'));

    record.source.designs.forEach((d, i) => imageBytes(dir, id, d.id, record.images[i]!));
    point(id, sha);

    return id;
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const update = publisher('/var/lib/padlhub-gift-catalog', fetch);
  let state = '';
  for (;;) {
    const next = await update().catch(() => 'UNAVAILABLE');
    if (next !== state) console.log('GIFT_CATALOG', next);
    state = next;
    await delay(8000);
  }
}
