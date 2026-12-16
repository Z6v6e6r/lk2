import { createHash } from 'node:crypto';
import { request } from 'node:https';
import { z } from 'zod';

export const hash = (v: string) => createHash('sha256').update(v).digest('hex');
export const digits = z.string().regex(/^[0-9]{1,32}$/);
export const hex = z.string().regex(/^[0-9a-f]{64}$/);
export const device = z
  .object({
    site: digits,
    publicIdSha: hex,
    device: digits,
    fn: digits,
    reg: digits,
    registeredPlaceSha: hex,
  })
  .strict();
export const inspection = device.extend({ profile: z.object({ innSha: hex }).strict() });
type Route = 'state/get' | 'receipt' | 'receipt/status/get' | 'receipt/get';
type Call = (route: Route, body: object, requestId?: string) => Promise<unknown>;

export function transport(publicId: string, secret: string, expected: string): Call {
  if (
    !/^[a-zA-Z0-9_-]{8,160}$/.test(publicId) ||
    hash(publicId) !== expected ||
    !/^\S{8,256}$/.test(secret)
  )
    throw new Error('CLOUD_CREDENTIAL_MISMATCH');
  return (route, body, requestId) =>
    new Promise((resolve, reject) => {
      const fail = () => reject(new Error('CLOUD_UNRESOLVED'));
      const req = request(
        {
          hostname: 'api.cloudpayments.ru',
          port: 443,
          method: 'POST',
          path: '/kkt/' + route,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          agent: false,
          signal: AbortSignal.timeout(10000),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Basic ' + Buffer.from(publicId + ':' + secret).toString('base64'),
            ...(requestId ? { 'X-Request-ID': requestId } : {}),
          },
        },
        (res) => {
          res.on('error', fail);
          res.on('aborted', fail);
          if (res.statusCode !== 200) {
            res.destroy();
            return fail();
          }
          const chunks: Buffer[] = [];
          let len = 0;
          res.on('data', (b: Buffer) => {
            len += b.length;
            if (len > 131072) {
              res.destroy();
              fail();
              return;
            }
            chunks.push(b);
          });
          res.on('end', () => {
            try {
              if (!res.complete || len > 131072) return fail();
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
            } catch {
              fail();
            }
          });
        },
      );
      req.on('error', fail);
      req.end(JSON.stringify(body));
    });
}

export async function checkDevice(s: z.infer<typeof inspection>, call: Call) {
  const result = await call('state/get', { DeviceNumber: s.device, FiscalNumber: s.fn });
  const parsed = z
    .object({
      Success: z.literal(true),
      Model: z.object({
        Inn: digits,
        DeviceNumber: z.literal(s.device),
        FiscalNumber: z.literal(s.fn),
        RegNumber: z.literal(s.reg),
        Status: z.literal(1),
        Fiscal: z.literal(true),
        IsBso: z.literal(false),
        IsReceiptProcessingBlocked: z.literal(false),
        CalculationPlace: z
          .string()
          .min(1)
          .max(256)
          .refine((v) => v.trim().length > 0 && !/^https?:/i.test(v.trim())),
        FiscalDateEnd: z.string().datetime({ offset: true }),
        OfdQueueDocsCount: z.literal(0),
        Warnings: z.array(z.unknown()).length(0).nullish(),
      }),
    })
    .safeParse(result);
  if (
    !parsed.success ||
    hash(parsed.data.Model.Inn) !== s.profile.innSha ||
    hash(parsed.data.Model.CalculationPlace) !== s.registeredPlaceSha ||
    !(Date.parse(parsed.data.Model.FiscalDateEnd) > Date.now())
  )
    throw new Error('KKT_NOT_VERIFIED');
}
