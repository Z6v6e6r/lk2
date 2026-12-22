import { publicPlayerName } from '@phub/domain';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { cardChannel, customerLevel, entitlementCode } from './customer-card.js';
import { eligible } from './customer-events-common.js';

const id = z.uuid().regex(/^[a-f0-9-]+$/);
export const searchSchema = z.strictObject({
  action: z.literal('search'),
  directoryOnly: z.literal(true).optional(),
  query: z
    .string()
    .max(120)
    .regex(/^[^\p{Cc}]*$/u),
  after: id.optional(),
  level: customerLevel.optional(),
  entitlement: entitlementCode.optional(),
  channel: cardChannel.optional(),
  activity: z.enum(['ACTIVE', 'INACTIVE']).optional(),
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
  // Signed only by the station bridge. Even an exact operational reference
  // must not disclose a relationship to someone with directory access only.
  const limited = command.action === 'card' || search?.directoryOnly === true;
  if (
    limited &&
    search &&
    (search.activity || search.level || search.channel || search.entitlement)
  )
    return null;
  // Old reader roles still support ordinary directory searches during the grants rollout.
  const journey =
    !limited &&
    /^(?:B|TRN|GAME|L|A|SUB|Q|Z|ORDER|ORD)-[0-9]{1,9}$/i.test(query) &&
    (
      await client.query(
        `select 1 where has_table_privilege('integration.customer_journey_visible','SELECT')
   and has_table_privilege('integration.customer_journey','SELECT')`,
      )
    ).rowCount;
  const byReference = journey
    ? `or exists(select 1 from integration.customer_journey_visible j
   where j.tenant_id=l.tenant_id and j.station_id=l.station_id and j.user_id=l.user_id
   and j.kind<>'MONEY' and (j.reference=upper($6) or
    (j.kind='RIGHT' and j.payload->'quote'->>'ref'=upper($6))))`
    : '';
  // Unused SQL branches still require SELECT. Do not reference operational data in the pilot.
  const filters = limited
    ? ''
    : ` and ($10::text is null or $10=(select level_label from integration.customer_card_current c
 where c.tenant_id=l.tenant_id and c.station_id=l.station_id and c.user_id=l.user_id and kind='LEVEL' order by occurred_at desc,object_id limit 1))
 and ($11::text is null or exists(select 1 from integration.customer_card_current c
 where c.tenant_id=l.tenant_id and c.station_id=l.station_id and c.user_id=l.user_id and kind='SUBSCRIPTION' and status='ACTIVE' and entitlement=$11))
 and ($12::text is null or exists(select 1 from integration.customer_card_current c
 where c.tenant_id=l.tenant_id and c.station_id=l.station_id and c.user_id=l.user_id and channel=$12))
 and ($13::text is null or ($13='ACTIVE')=(select bool_or(status='ATTENDED' and occurred_at between now()-interval '30 days' and now())
 from integration.customer_card_current c where c.tenant_id=l.tenant_id and c.station_id=l.station_id and c.user_id=l.user_id and kind='VISIT'))`;
  const references = limited
    ? ''
    : ` or exists(select 1 from integration.customer_card_current c where c.tenant_id=l.tenant_id
 and c.station_id=l.station_id and c.user_id=l.user_id and lower(c.ref)=lower($14::text))
 ${byReference}
 or l.user_id in (select s.user_id from integration.customer_event_subjects s
 join integration.customer_events e on (e.tenant_id,e.id)=(s.tenant_id,s.event_id)
 ${eligible}
 and s.tenant_id=$1 and s.station_id=$2 and s.participant='LOGIN_ACTOR' and e.requester_id=s.user_id and e.operation_id::text=lower($14::text))
 or exists(select 1 from integration.customer_facts f where f.tenant_id=l.tenant_id and f.station_id=l.station_id
 and f.source_id=l.source_id and f.object_id::text=lower($14::text) and
 ((l.state='GUEST' and f.candidate_id is null) or (f.candidate_id=l.user_id and not exists(
 select 1 from integration.customer_facts x where (x.tenant_id,x.station_id,x.source_id,x.object_id,x.participant)=
 (f.tenant_id,f.station_id,f.source_id,f.object_id,f.participant) and x.candidate_id<>l.user_id))))`;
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
 ${filters}
 and ($6='' ${references} or l.source_id::text=lower($6) or l.user_id::text=lower($6)
 or (normalize(p.display_name,NFKC) !~ '[0-9@_[:cntrl:]]'
 and strpos(translate(lower(normalize(p.display_name,NFKC)),
 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмнопрстуфхцчшщъыьэюя'),$9)>0) or p.phone_e164=$7 or lower(p.email)=$7
 or exists(select 1 from profile.contacts c where c.tenant_id=l.tenant_id and c.user_id=l.user_id and c.normalized_value=$7)
)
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
      ...(limited
        ? []
        : [
            search?.level ?? null,
            search?.entitlement ?? null,
            search?.channel ?? null,
            search?.activity ?? null,
            query,
          ]),
    ],
  );
  const { items, total } = result.rows[0]!;
  for (const item of items) item.name = publicPlayerName(item.name);
  if (!search) return items[0] ?? null;
  return { items: items.slice(0, 30), total, next: items.length > 30 ? items[29]!.id : null };
}
