import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const actorId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9._:@-]+$/);
const identity = z.strictObject({ actorId, phone: z.string().regex(/^\+7\d{10}$/) });
const key = (lookup: Buffer) =>
  createHmac('sha256', lookup).update('gift04/local-activation/v1').digest();

export function sealActivation(
  lookup: Buffer,
  tenant: string,
  certificate: string,
  data: z.infer<typeof identity>,
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(lookup), iv);
  cipher.setAAD(Buffer.from(tenant + certificate));
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(identity.parse(data))),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

export function readActivation(lookup: Buffer, tenant: string, certificate: string, data: Buffer) {
  const cipher = createDecipheriv('aes-256-gcm', key(lookup), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(tenant + certificate));
  cipher.setAuthTag(data.subarray(-16));
  return identity.parse(
    JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString()),
  );
}
