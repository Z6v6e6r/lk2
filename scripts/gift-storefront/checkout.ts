import { createHash } from 'node:crypto';
import type {
  StorefrontCatalog,
  StorefrontOrder,
  StorefrontStatus,
} from '../../packages/gift-certificates/src/storefront.js';

export const site = 'https://padlhub.su/giftcard/';
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export interface Sale {
  id: string;
  owner: string;
  operation: string;
  openingHash?: string;
  amount: number;
  order: StorefrontOrder;
}
export interface Shop {
  catalog: StorefrontCatalog;
  publicHundred?: boolean;
  published?: () => StorefrontCatalog | undefined;
  artwork?: (id: string, version?: string) => Buffer | undefined;
  allowed: () => boolean;
  opened?: (openingHash: string, design: StorefrontCatalog['designs'][number]) => Promise<void>;
  start: (row: Sale) => Promise<void>;
  status: (id: string, owner: string, preview?: boolean) => Promise<StorefrontStatus | undefined>;
  download: (id: string, owner: string) => Promise<Buffer | undefined>;
}
