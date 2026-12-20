import { publicPlayerName } from '@phub/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
export const searchSchema = z.strictObject({
  action: z.literal('search'),
  query: z
    .string()
    .max(120)
    .regex(/^[^\p{Cc}]*$/u),
  after: id.optional(),
  kind: z.enum(['GUEST', 'LINKED', 'REVIEW', 'REVOKED']).optional(),
  provider: z.enum(['LUNDA', 'VIVA']).optional(),
});
type Search = z.infer<typeof searchSchema>;
export interface CustomerRow {
  id: string;
  userId: string | null;
  name: string;
  contact: string | null;
  state: string;
  provider: string;
  version: number;
  updatedAt: string;
}

function normalizeContact(query: string) {
  if (!/^[+\d ().-]+$/.test(query)) return query.toLowerCase();
  let digits = query.replace(/\D/g, '');
  if (digits.length === 10 && !query.startsWith('+')) digits = '7' + digits;
  if (digits.length === 11 && digits.startsWith('8') && !query.startsWith('+'))
    digits = '7' + digits.slice(1);
  return '+' + digits;
}

// This is the station directory. Only a confirmed owner may contribute name or contact.
// Select a representative source after filtering, so multi-provider users count once.
export async function customerDirectory(
  client: PoolClient,
  tenant: string,
  station: string,
  command: Search | { action: 'card'; id: string },
) {
  const search = command.action === 'search' ? command : undefined;
  const query = search?.query.trim() ?? '';
  const result = await client.query<{ items: CustomerRow[]; total: number }>(
    `with eligible as (
 select l.source_id id,l.user_id "userId",l.state,s.provider,l.version,l.changed_at "updatedAt",
 coalesce(p.display_name,case when l.state='GUEST' then 'Гость' else 'Без профиля' end) as name,
 case when p.phone_e164 is not null then '•• ' || right(p.phone_e164,2) end as contact
 from integration.customer_links l
 join integration.customer_sources s on s.tenant_id=l.tenant_id and s.id=l.source_id
 left join profile.user_summaries p on p.tenant_id=l.tenant_id and p.user_id=l.user_id and l.state='LINKED'
 where l.tenant_id=$1 and l.station_id=$2 and ($3::uuid is null or l.source_id=$3)
 and (l.user_id is null or exists(select 1 from identity.users u
 where u.tenant_id=l.tenant_id and u.id=l.user_id and u.status='ACTIVE'))
 and ($4::text is null or l.state=$4) and ($5::text is null or s.provider=$5)
 and ($6='' or l.source_id::text=lower($6) or l.user_id::text=lower($6)
 or (normalize(p.display_name,NFKC) !~ '[0-9@_[:cntrl:]]'
 and strpos(translate(lower(normalize(p.display_name,NFKC)),
 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмнопрстуфхцчшщъыьэюя'),$9)>0) or p.phone_e164=$7 or lower(p.email)=$7
 or exists(select 1 from profile.contacts c where c.tenant_id=l.tenant_id and c.user_id=l.user_id and c.normalized_value=$7)
 or exists(select 1 from integration.customer_facts f where f.tenant_id=l.tenant_id and f.station_id=l.station_id
 and f.source_id=l.source_id and f.object_id::text=lower($6) and
 ((l.state='GUEST' and f.candidate_id is null) or (f.candidate_id=l.user_id and not exists(
 select 1 from integration.customer_facts x where (x.tenant_id,x.station_id,x.source_id,x.object_id,x.participant)=
 (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant) and x.candidate_id<>l.user_id)))))
 ), cards as (
 select distinct on (coalesce("userId",id)) * from eligible order by coalesce("userId",id),id
 ), page as (select * from cards where $8::uuid is null or id>$8 order by id limit 31)
 select (select count(*)::integer from cards) as total,coalesce(json_agg(page order by id),'[]') as items from page`,
    [
      tenant,
      station,
      command.action === 'card' ? command.id : null,
      search?.kind ?? null,
      search?.provider ?? null,
      query,
      normalizeContact(query),
      search?.after ?? null,
      query.normalize('NFKC').toLowerCase(),
    ],
  );
  const { items, total } = result.rows[0]!;
  for (const item of items) item.name = publicPlayerName(item.name);
  if (!search) return items[0] ?? null;
  return { items: items.slice(0, 30), total, next: items.length > 30 ? items[29]!.id : null };
}
