import { createHash, createHmac } from 'node:crypto';

export function normalizeGiftPhone(value: unknown): string | null {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const compact = String(value).replace(/[ ()-]/g, '');
  if (!/^(?:\+7|7|8)\d{10}$/.test(compact)) return null;
  return '+7' + compact.slice(-10);
}

export function giftPhoneDigest(key: Buffer, tenant: string, phone: string) {
  if (key.length !== 32 || normalizeGiftPhone(phone) !== phone) throw new Error('PHONE_INPUT');
  return createHmac('sha256', key)
    .update(JSON.stringify(['gift106-phone-v1', tenant, phone]))
    .digest('hex');
}

export function giftCodeDigest(code: string) {
  return createHash('sha256').update(code.toUpperCase()).digest('hex');
}

export function shortGiftCode(value: string) {
  if (!/^PHUL02-[A-Z0-9]{6}$/i.test(value)) throw new Error('CODE_INPUT');
  return 'PhuL02-' + value.slice(-6).toUpperCase();
}

export function salesDigest(key: Buffer, value: string) {
  if (key.length !== 32) throw new Error('LOOKUP_KEY');
  return createHmac('sha256', key).update(value).digest('hex');
}

// Offline only. Keep the v1 issuance key outside the networked lookup process.
// A single closed pilot was issued. No raw phone is stored in this index.
export function pilotPhoneIndex(
  tenant: string,
  phone: string,
  issuanceKey: Buffer,
  lookupKey: Buffer,
) {
  if (issuanceKey.equals(lookupKey)) throw new Error('DISTINCT_KEYS_REQUIRED');
  const stored = giftPhoneDigest(issuanceKey, tenant, phone);
  const match = salesDigest(lookupKey, phone);
  return { stored, match, proof: salesDigest(lookupKey, JSON.stringify([tenant, stored, match])) };
}
