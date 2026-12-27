# Контур «Чаты и оповещения»

Статус: целевая архитектура, expand-only фундамент, feature-gated direct-chat
HTTP M1 и recoverable realtime M2 с Web UI, in-app, Web Push/VAPID и ручная отправка из ЦУП. Остальные публичные
операции остаются закрытыми, пока не реализованы авторизация, идемпотентность, аудит и
обработчики соответствующего вертикального среза.

Локально собранный direct-chat M1 включает User API, типизированный SDK и Web-маршруты
для list/create/history/send/read cursor. Каноническая пара PadlHub UUID дедуплицируется;
создание повторно проверяет current permission, active target и его `chatPolicy`; отправка и чтение
проверяют current permission, active membership и block policy. Участник, у которого нет хранимого
`chat.direct.create`, не может открыть ни один direct-чат, поэтому создание нового диалога с ним
отказывает стабильным `CHAT_PARTICIPANT_CHAT_ACCESS_REQUIRED` и не пишет ни тред, ни
`messaging.conversation.created.v1`: событие не публикуется для того, кто на момент создания не смог бы
открыть тред. Отзыв гранта между публикацией события и проекцией уведомления не перепроверяется —
проектор проверяет только статус учётной записи получателя, поэтому такая ссылка может устареть.
Различимый отказ выбран намеренно, как и существующий `CHAT_PARTICIPANT_UNREACHABLE`: он раскрывает
только состояние прав авторизованного клиента с доступом к чатам, а не персональные данные.
Хранимый грант сводится к клиентскому каталогу беты в момент выдачи client-токена, пока действует
`BETA_FULL_CLIENT_ACCESS_ENABLED`: `identity.user_access_profiles` только пополняется, роли и
admin-only права не меняются, а аккаунт без строки получает её. Так аккаунты, зарегистрированные
после последнего операторского `user:access:beta-full`, перестают держать пустой профиль при
непустых claims токена. Сходимость наступает при следующей выдаче client-токена (вход или refresh
сессии), поэтому до неё `CHAT_PARTICIPANT_CHAT_ACCESS_REQUIRED` остаётся корректным описанием
состояния гранта партнёра, а операторский backfill по-прежнему ускоряет разблокировку. Пока флаг
включён, сужение любого из бета-прав через `set-user-access` снимается на следующей выдаче
client-токена: хранимый профиль — то, что читают гейты чатов и сообществ. Неудачная запись
сходимости не отменяет выдачу токена — он подписывается из хранимого профиля, как до сходимости, —
иначе сбой записи после ротации refresh-токена стоил бы аккаунту повторного входа.
Уже существующая каноническая пара гейтом не затрагивается, поэтому потеря гранта одной стороной не
отбирает принятый membership. `chatPolicy` участника — правило
входящих новых диалогов: он закрывает создание разговора с ним, но не скрывает и не блокирует уже
принятый membership, поэтому смена политики одной стороной не может оставить переписку без второй
стороны. Tenant gates по умолчанию выключены. Наличие кода не доказывает, что срез активирован
или проверен в целевой среде. Tenant-local directed block-list теперь закрывает DIRECT create/list/
history/send/read/realtime в обе стороны, но не удаляет историю и не меняет GAME roster policy.
Мутации block-list дополнительно закрыты глобальным
`MESSAGING_USER_BLOCK_COMMANDS_ENABLED=false`, пока все API/realtime readers не обновлены.
Tournament/station contextual chats, attachments, edit/delete, connectors и moderation в M1/M2 не
входят. Realtime M2 добавляет одноразовый session-bound ticket, повторную проверку сессии/прав/
membership/active target/privacy, identifier-only fanout и HTTP gap recovery. Web подключает
realtime для загруженных DIRECT и GAME; GAME subscription/fanout дополнительно перепроверяют
`games.play` и текущую `ACTIVE` participation, а 5-секундный HTTP polling остаётся fallback. Все
команды и каноническая история остаются в HTTP/PostgreSQL. Durable booking reminder scheduler
реализован отдельно и default-off; он не
заменяет отсутствующий authoritative booking event producer и сам по себе не разрешает активацию.

Переход из Games в GAME chat переносит только одноразовую, tenant/user-bound подсказку позиции
истории без body сообщения; Web использует её лишь после успешной текущей HTTP-авторизации.
Холодный bookmark очень старого диалога, отсутствующего в первых 50 summaries, не имеет
authoritative newest-sequence lookup в текущем контракте и остаётся вне beta closure до появления
backward/selected-summary API.

GAME summary несёт игровой контекст строки списка: `stationName` из проекции карточки,
`startsAt`/`timezone` канонической игры и `participants` — действующий состав с ролями и
first-party URL фото, организатор первым. Строка чата игры показывает этот состав как компактный
стек аватаров и подпись «станция · дата» вместо превью последнего сообщения, поэтому игру узнают по
месту и времени; поля опциональны, а роли/состав повторно проверяются теми же gates, что list,
history и send. Реплики и тело сообщений остаются в `messaging`.

Следующий feature-gated slice реализует только `GAME`: canonical `games.games.id`, актуальная
`games.participations(state='ACTIVE')` и `games.play` повторно проверяются перед list/history/send/
read cursor. Tournament остаётся закрыт без identity-linked canonical roster; Station остаётся
закрыт как **вид разговора PadlHub**: он не добавляется в enum разговоров без утверждённой
membership/privacy модели. Матрица
доказательств и открытые вопросы: [contextual-chats-evidence-2026-08-03.md](../plans/contextual-chats-evidence-2026-08-03.md).

Отдельно от вида разговора вкладка «Станции» в Web уже показывает обращения к станциям, которые
операторы отвечают в текущем ЦУП: `apps/api` обращается к выделенному API ЦУП
(`/support/lk2/...`) через `GET /support/stations`, `GET /support/dialogs`,
`GET /support/dialogs/{dialogId}/messages` и идемпотентный `POST /support/messages`
([ADR 0024](../adr/0024-station-support-dialogs-bridge.md)). Границы среза: телефон зрителя
резолвится на сервере из integration custody (первично подтверждённый телефон входа, затем
провайдерский `legacy_viewer_phone`) и в браузер не попадает, номер уходит только при отправке,
история привязана к организации, пользователю и станции,
идентификаторы диалогов и сообщений провайдера заменяются производными PadlHub UUID, станция
берётся из опубликованных `locations.profiles`, а её legacy-ключ — из
`integration.external_entity_map` (`LK_LEGACY_SNAPSHOT`/`game_station`). Вкладка показывает **все опубликованные станции** как
направления переписки, а не только те, куда зритель уже писал: первое сообщение создаёт его
собственный диалог со станцией (один диалог на зрителя и станцию), станция без истории открывает
пустой тред, а диалог, который не маппится на опубликованную станцию, остаётся видимым, чтобы не
терять историю. Срез выключен по умолчанию
(`SUPPORT_STATIONS_ENABLED=false`), живёт вне контракта разговоров (без realtime, политики
уведомлений и курсора прочтения) и не пишет локальное бизнес-состояние: идемпотентность
отправки держит сам провайдер по `externalMessageId`. Фотографии в этом контуре идут через тот же
media bucket: входящая картинка оператора материализуется в WebP при чтении истории (inline base64
разбирается локально, ссылка скачивается только с хоста `SUPPORT_LEGACY_BASE_URL`), исходящая
загружается через `POST /support/attachments` и уходит в CUP inline data URL вместе с
`attachmentIds`; ключ объекта всегда собирается из идентичности читателя, а браузер получает только
короткоживущий redirect. Сообщение отдаёт `authorName` — имя оператора, которое сохранил провайдер,
поэтому в ЛК видно, кто отвечает, а не безликая «Станция». Перенос станционных обращений в нативные
`SUPPORT`-разговоры PadlHub с рабочим местом поддержки в ЦУП остаётся целью.

Реализованный in-app срез включает rule/template consumer, транзакционные intent/inbox/delivery,
RabbitMQ inbox-дедупликацию, tenant gate, `GET /notifications`, идемпотентный `PUT
/notifications/read-cursor` и типизированный SDK. Пользовательские настройки каналов —
`GET/PUT /notifications/preferences`: ответ перечисляет только те пары `category/channel`, которые
тенант сейчас действительно может доставить (активные правила шаблонов плюс `ADMIN_MESSAGE` ручных
кампаний), отсутствующая строка означает серверный default «включено», а `available` отражает
tenant gate канала, а не выбор получателя. `PUT` заменяет только переданные категории,
идемпотентен по содержимому (повтор не создаёт ни audit, ни outbox), принимает только доставляемые
пары, требует актуальный `quiet_from`/`quiet_until` в паре и валидный IANA `timezone`. Тихие часы
применяются исключительно к `PUSH`: inbox item остаётся durable, а правило с `mandatory = true`
игнорирует и настройку, и окно — поэтому сервисное сообщение нельзя замолчать. Отдельно от
категорий действует политика конкретного разговора: `PUT
/conversations/{conversationId}/notification-policy` меняет только собственную строку участника
(`conversation_members.notification_level` и `muted_until`), команда идемпотентна по содержимому и
пишет audit плюс identifier-only outbox только при реальном изменении. Fan-out уведомлений о
сообщении берёт лишь участников с `level = ALL` и закрытым/истёкшим `muted_until`; realtime
доставка, история и unread count от этой политики не зависят, поэтому приглушённый чат продолжает
открываться вживую. Упоминаний в сообщениях пока нет, поэтому `MENTIONS` тоже не получает
уведомление; эффективное состояние (`muted`) считает сервер и отдаёт в summary разговора.
Direct-chat family
добавляет ruleset
`messaging.ru-ru.v2`: `messaging.conversation.created.v1` и `messaging.message.created.v1` идут по
generic source-event схеме, их payload остаётся identifier-only (tenant, conversation, message,
sequence и `recipientUserIds`), а получатели резолвятся правилом
`EVENT_USERS/recipientUserIds` из активных участников разговора, кроме автора. Шаблон не цитирует
текст сообщения: inbox-item ведёт ссылкой `/chats/{{conversationId}}`, категория `MESSAGING`
опциональна для получателя. Direct message — это разговор, в который человека нужно вернуть,
поэтому каналы шаблона и правила — `IN_APP` и `PUSH`; версия ruleset и шаблона поднята, потому что
провижиненная версия шаблона не может изменить свои каналы. Провижининг —
`npm run notifications:messaging:provision`, отдельная очередь проектора —
`phub.messaging-notification-intent-projector.v1`.

Входящая заявка в друзья описана отдельным ruleset `friendship.ru-ru.v1`
(`profile.friend_request.created.v1`): событие несёт адресованный аккаунт в `recipientUserIds`,
правило резолвит его через `EVENT_USERS/recipientUserIds`, шаблон не называет ни отправителя, ни
данные профиля, ведёт ссылкой `/notifications` и просит оба канала `IN_APP` и `PUSH`, потому что
заявка бесполезна, если адресат увидит её только после входа в кабинет. Категория `FRIENDSHIP`
опциональна для получателя. Провижининг — `npm run notifications:friendship:provision`, очередь
проектора — `phub.friendship-notification-intent-projector.v1`. Заявка, сохранённая для
импортированного legacy-игрока, становится настоящим `profile.friend_requests` только после
доставки, поэтому уведомление появляется вместе с ней, а не в момент сохранения.
Реализованный Web Push срез добавляет
зашифрованные subscription endpoint, capability/register/revoke API, браузерный service worker,
PUSH delivery jobs, VAPID adapter, bounded retries, circuit breaker и инвалидирование 404/410.
Ручной срез ЦУП добавляет отдельный `phub-admin` JWT audience, tenant-scoped permission
`notifications.manage`, поиск получателей по телефону без сохранения входных номеров,
идемпотентную кампанию и прямую транзакционную проекцию в inbox/Web Push/Android FCM deliveries.
Android использует существующий зашифрованный endpoint и FCM HTTP v1 worker; канал закрывают
global/tenant/provider gates. APNs и нативные `DISPLAYED`/`OPENED` receipts остаются следующими этапами.

Пользовательская лента перепроверяется при возврате фокуса/видимости вкладки и каждые 15 секунд,
поэтому новые inbox items появляются без ручной перезагрузки. Системное уведомление вне вкладки
остаётся отдельной Web Push доставкой и требует поддерживаемый браузер, разрешение пользователя и
активную `PushSubscription`.

Шапка Главной читает `unreadCount` из того же notifications API: колокольчик ведёт на
`/notifications`, показывает красную точку и запускает ненавязчивую анимацию при непрочитанных
элементах. Счётчик перепроверяется отдельно от Home projection, не смешивая агрегаты.

## 1. Граница продукта

Контур показывается в клиентах отдельным разделом **«Чаты и оповещения»**, но внутри состоит из
двух агрегатов и отдельного модуля контроля:

| Агрегат         | Что хранит                                                                     | Чего не делает                                      |
| --------------- | ------------------------------------------------------------------------------ | --------------------------------------------------- |
| `messaging`     | разговоры, участников, сообщения, вложения, правки, курсор прочтения           | не управляет push/SMS/email и правилами триггеров   |
| `notifications` | шаблоны, триггеры, персональные intents, inbox, предпочтения, доставки         | не добавляет записи в историю чата автоматически    |
| `moderation`    | жалобы, версии политик, очередь кейсов и неизменяемые решения                  | не отдаёт право изменения чатов внешнему провайдеру |
| `integration`   | коннекторы, внешние контакты/thread/message IDs, зашифрованные endpoint-адреса | не владеет сообщениями и статусом прочтения         |

В Web/iOS/Android пользователь видит вкладки «Чаты» и «Оповещения». В ЦУП контур включает support
inbox, триггерные рассылки, состояние доставок и отдельную очередь модерации/внешнего контроля.

Поддерживаются пять видов разговоров:

| Вид          | Создание                                   | Участники и доступ                                            |
| ------------ | ------------------------------------------ | ------------------------------------------------------------- |
| `DIRECT`     | идемпотентная команда по двум PadlHub UUID | только два пользователя; пара нормализуется, дубль невозможен |
| `GAME`       | обработчик события создания игры           | действующие участники игры и уполномоченные модераторы        |
| `TOURNAMENT` | обработчик события создания турнира        | участники/организаторы турнира по политике турнира            |
| `COMMUNITY`  | команда владельца сообщества               | активные участники сообщества по ролям                        |
| `SUPPORT`    | первый входящий контакт или команда ЦУП    | внешний контакт, назначенные агенты и руководители поддержки  |

Один контекстный агрегат получает один основной чат `(tenant, kind, context_id)`. Если позже
потребуются несколько комнат, это вводится отдельной сущностью channel, а не снятием уникальности
без миграционного плана.

## 2. Владение данными и модель хранения

PostgreSQL — единственный источник истины. Во всех строках есть `tenant_id`, cross-table связи
используют составные tenant-aware foreign keys, RLS включён и принудителен для владельца таблиц.

Основные сущности:

- `messaging.conversations`: вид, контекст, состояние и следующий монотонный `sequence`;
- `messaging.direct_conversations`: нормализованная пара пользователей для защиты от дублей;
- `messaging.user_blocks` и `user_block_commands`: directed pair policy и durable idempotency;
- `messaging.conversation_members`: внутренний пользователь, внешний контакт или system actor,
  роль, состояние, mute/notification policy и `last_read_sequence`;
- `messaging.messages`: неизменный ID, порядковый номер внутри разговора, тип, текущий body/payload,
  reply, edit/delete timestamps;
- `messaging.message_revisions`: неизменная история предыдущих версий;
- `messaging.message_attachments`: закрытый object key, hash, размер и статус проверки;
- `notifications.templates` и `notifications.trigger_rules`: версионированный контент и политика;
- `notifications.intents`: дедуплицированное решение доставить конкретному получателю;
- `notifications.inbox_items`: долговечная лента оповещений приложения;
- `notifications.deliveries` и `notifications.delivery_attempts`: состояние канала и история попыток;
- `notifications.booking_notification_projection_fences` и `booking_reminder_schedules`:
  монотонная lifecycle revision, текущий canonical booking snapshot, два leased reminder window и
  terminal state без зависимости от браузерной booking projection;
- `notifications.booking_reminder_recipients`: ordered recipient set с составным
  tenant/user foreign key; raw cross-tenant UUID array в schedule не хранится;
- `notifications.delivery_receipts`: раздельные provider accepted/delivered, client displayed и
  user opened факты;
- `notifications.admin_campaigns`, `admin_campaign_recipients` и `admin_campaign_commands`:
  ручная отправка из ЦУП, внутренние получатели и durable idempotency без хранения введённых
  телефонных номеров;
- `moderation.policies`, `moderation.reports`, `moderation.cases` и `moderation.actions`: правила,
  входные жалобы/сигналы, очередь рассмотрения и неизменяемые решения;
- `integration.messaging_*` и `integration.notification_*`: только адаптерные данные и внешние IDs.
- `integration.moderation_*`: аккаунты внешнего контроля и дедуплицированные signal IDs без права
  прямого изменения бизнес-состояния.

Provider accounts (`WEB_PUSH`, `APNS`, `FCM` и будущие email/SMS adapters) хранят только ссылку на
секрет в secret manager, app ID, окружение и operational state. Endpoint установки ссылается на
provider account и хранит зашифрованный subscription/token; credential и endpoint не смешиваются.

Тело сообщения хранится в PostgreSQL; файлы — в приватном S3-compatible storage. Redis содержит
только TTL-состояние presence/typing, маршрутизацию активных соединений, rate limits и короткие
locks. RabbitMQ содержит транзитные события/retry/DLQ и не используется для восстановления истории.

## 3. Команды и транзакционные инварианты

### Отправка сообщения пользователем или агентом ЦУП

1. API проверяет PadlHub JWT, tenant, членство/роль, блокировки, лимиты и размер контента.
2. Команда требует `Idempotency-Key`; клиент также передаёт стабильный `clientMessageId`.
3. В одной транзакции API блокирует строку разговора, берёт `next_sequence`, увеличивает его,
   записывает сообщение, audit и `messaging.message.created.v1` в outbox.
4. Ответ возвращается после commit. Успех WebSocket или внешнего коннектора не входит в HTTP SLA.
5. Повтор с тем же ключом/`clientMessageId` в том же диалоге возвращает исходный результат, а не
   создаёт сообщение; повторное использование `clientMessageId` этим tenant user в другом диалоге
   отклоняется как idempotency conflict.

Порядок определяется только серверным `sequence`, не клиентским временем. Для edit/delete
применяется optimistic predicate по текущей версии; удаление создаёт tombstone и не переиспользует
sequence.

### Вложения в сообщении (срез 1: изображения и файлы)

1. Клиент запрашивает upload intent для конкретного разговора: `fileName`, `contentType`,
   `byteSize` (не более 15 МиБ) и `sha256`. Сервер проверяет текущее членство, лимиты загрузок
   (10 незавершённых, 20 в pipeline, 100 запросов и 150 МиБ в сутки на пользователя, 100 объектов
   на tenant), создаёт `messaging.media_assets` в состоянии `UPLOADING` и выдаёт одноразовый
   signed PUT в приватный quarantine (`If-None-Match: *`, `x-amz-checksum-sha256`).
   Композер пережимает выбранное фото JPEG/PNG в WebP (длинная сторона до 1600 px, quality 0,82)
   до запроса intent, поэтому и в хранилище, и читателю уходит одна и та же уменьшенная версия;
   сервер байты не перекодирует и отдаёт ровно загруженный объект. Перекодирование best effort:
   уже готовый WebP, нечитаемые браузером байты, картинка выше бюджета декодирования и результат
   не меньше исходного сохраняют исходный файл, то есть загрузка деградирует к прежнему поведению.
2. Клиент кладёт байты напрямую в S3, затем вызывает finalize. Сервер делает HEAD точной версии
   объекта и требует совпадения content type, размера и sha256 с заявленными; только после этого
   запись переходит в `SCANNING`.
3. Worker читает объект точной версии с ограничением по размеру, проверяет sha256 и magic bytes
   изображения, сканирует ClamAV и либо переносит байты в `chat-media/ready/...` с версией
   `READY`, либо фиксирует `REJECTED` с кодом отказа. Истёкшие и непривязанные объекты удаляются
   по точной версии через `messaging.media_gc_jobs`.
4. Отправка сообщения принимает до четырёх `attachmentIds`. В одной транзакции с сообщением сервер
   проверяет владельца, разговор, состояние `READY` и отсутствие привязки, пишет
   `messaging.message_attachments` с позицией 1..4 и обновляет привязку актива. Отложенный
   constraint trigger `message_attachments_ready_guard` не даёт привязать не-`READY` или чужой
   объект даже будущему писателю; при нарушении сообщение не создаётся.
5. `message_type` выводится сервером: `TEXT` без вложений, `IMAGE` когда все вложения —
   JPEG/PNG/WebP, иначе `FILE`. Текст может быть пустым, если есть вложения.
6. Чтение отдаётся только через API: `GET .../media/{mediaId}/content` проверяет текущее членство,
   активного пользователя, `READY`, отсутствие `deleted_at`/`hidden_at` и отсутствие block в любую
   сторону, после чего отвечает `302` на короткоживущий signed URL точной версии. Изображения
   отдаются `inline`, файлы всегда `attachment`; object key и signed URL не попадают в DTO,
   события и логи.
7. Запрещённые типы (`text/html`, `application/xhtml+xml`, `image/svg+xml`,
   `application/javascript`, `text/javascript`) отклоняются на входе и запрещены check-констрейнтом.
   Любой другой `image/*` вне трёх поддерживаемых форматов тоже отклоняется: он не должен
   превращаться в «файл» вопреки запросу клиента.

### Жалоба на сообщение и скрытие по модерации

1. Пользователь-участник разговора подаёт `POST .../messages/{messageId}/report` с reason code из
   фиксированного списка и необязательными деталями (до 2000 символов). Своё сообщение пожаловать
   нельзя; неизвестное сообщение или отсутствие членства отвечает `404`, чтобы не раскрывать
   существование.
2. Первая жалоба создаёт `moderation.cases` с `source = USER_REPORT` и
   `dedupe_key = 'chat-message:<messageId>'`; жалобы других пользователей на то же сообщение
   присоединяются к этому же case. Повторная жалоба того же пользователя с тем же reason —
   `duplicate` без второй записи.
3. ЦУП читает очередь по permission `chat.moderation.read` и решает по `chat.moderation.decide`:
   `HIDE_MESSAGE` (`REDACT_MESSAGE`), `RESTORE_MESSAGE` или `DISMISS`. Команда требует
   `Idempotency-Key`; уникальность `(tenant_id, idempotency_key)` в `moderation.actions` делает
   повтор идемпотентным, а другой payload с тем же ключом — конфликтом.
4. Скрытие не удаляет данные: `messaging.messages.hidden_at` и `hidden_by_action_id` заполняются
   парой, строка, вложения и audit остаются. Все читатели — история, оба last-message lateral,
   readback, fan-out получателей и выдача вложений — фильтруют `hidden_at is null`, поэтому
   скрытое сообщение не возвращается и не порождает событий. `RESTORE_MESSAGE` снимает пару и
   возвращает case в `OPEN`.
5. Автоматического скрытия без решения модератора в срезе 1 нет: жалоба сама по себе не меняет
   видимость. Reversible auto-quarantine (`cases.quarantine_until`) остаётся отдельным флагом.

### Входящее сообщение коннектора

1. Webhook ingress проверяет подпись, timestamp/replay window, лимит тела и connector account.
2. `(connector_account_id, external_message_id)` дедуплицирует повторную доставку.
3. Адаптер находит PadlHub conversation/contact по таблицам `integration`; при первом обращении
   создаёт `SUPPORT` conversation и membership.
4. Нормализованное сообщение и outbox фиксируются одной транзакцией; HTTP 2xx выдаётся только
   после commit.
5. Raw payload не пишется в логи. Если он нужен для разбора инцидента, используется отдельное
   зашифрованное quarantine-хранилище с коротким retention и аудитом доступа.

### Исходящее сообщение в коннектор

Worker получает identifier-only событие, создаёт/захватывает delivery job, читает канонический
контент из PostgreSQL и вызывает connector adapter с provider idempotency key. Таймауты, retry и
circuit breaker ограничены. Успех фиксируется в `integration.messaging_message_links`; после
исчерпания попыток запись уходит в DLQ и ЦУП показывает стабильный error code и действие retry.

### Триггерное оповещение

1. Домен публикует факт, например `game.starting_soon.v1`, без телефона, токена устройства и
   готового текста.
2. Worker выбирает активную версию rule/template и строит recipient set по tenant-aware query.
3. На каждого получателя создаётся intent с уникальным `dedupe_key`. Предпочтения, quiet hours и
   обязательность категории определяют каналы.
4. Рендерится неизменный snapshot. In-app item и channel deliveries создаются в одной транзакции с
   outbox; адреса разрешаются только перед вызовом provider adapter.
5. Повторы события не создают повторных intents. Delivery attempts сохраняют только стабильные
   коды результата; provider response/body и адрес получателя не логируются.

### Durable booking reminder scheduler

Расписание формируется только из принятого canonical `booking.confirmed.v1` или
`booking.changed.v1`. В одной PostgreSQL-транзакции notification projector фиксирует inbox claim,
монотонный booking fence и две строки `HOURS_24`/`HOURS_2`. Более новая revision полностью заменяет
snapshot, due time, event UUID и lease; replay/stale/conflict расписание не меняют. Принятый
`booking.cancelled.v1` под тем же booking advisory lock закрывает все ещё pending reminders и
сбрасывает claims. `booking.upcoming_booking_projection`, браузерный Viva snapshot и Redis никогда
не являются producer или repair source.

Отдельный tenant-fair worker cycle захватывает due-строки короткой арендой и перед эмиссией под тем
же booking advisory lock повторно проверяет claim token, tenant gate, текущую fence revision и
отсутствие cancellation. `booking.reminder.due.v1` с заранее сохранённым event UUID и перевод
schedule в `EMITTED` коммитятся одной транзакцией; outbox доставляется at-least-once с тем же event
ID. Crash до finalize оставляет reclaimable lease, а rollback finalize не может оставить только
outbox или только terminal state.

Выключенный tenant gate не меняет `PENDING` даже после expiry. После включения expired
terminalization и due claims делят один bounded batch и используют `FOR UPDATE SKIP LOCKED`.
Process scheduler metrics несут `service.instance.id` и freshness heartbeat, а потерянные
окна обнаруживаются DB-derived `latest MISSED` timestamp, а не только process counter.

Tenant activation принимает только provisioned canonical ruleset `booking.ru-ru.v3`: ровно один
активный `booking.reminder.default`, template `booking.reminder` v2/`ru-RU` с каноническими
category, audience, content, deep link и каналами. Effective channels обязаны пересекаться с
желаемым включённым IN_APP/Web Push transport. Provisioner и activation используют один
content-addressed contract и общий tenant runtime advisory lock, поэтому old/custom/extra rule,
template drift, отсутствие provision journal или несовместимый канал fail closed до изменения
tenant gate. V3 расширяет fingerprint до каждого поля template/rule/event definition; существующий
v2 provision journal не является доказательством v3 и требует нового preview/apply с новым
idempotency key. Tenant runtime row связывает `booking_reminders_enabled=true` с exact v3
ruleset version/hash; OFF хранит только `false/null/null`. Scheduler проверяет binding до expired
sweep/claim и повторно перед finalize. Старый/чужой hash не меняет schedule, после claim приводит к
commit lease release без outbox и отмечает tenant cycle failed.

Eligibility использует время PostgreSQL и полуоткрытое окно `due_at <= now < expires_at`:

- `HOURS_24`: `expires_at = min(due_at + max24, starts_at - 2 hours)`;
- `HOURS_2`: `expires_at = min(due_at + max2, starts_at)`.

На границе `expires_at` запись атомарно становится `MISSED` без outbox. Глобальный
`BOOKING_REMINDER_SCHEDULER_ENABLED` и tenant-local `booking_reminders_enabled` по умолчанию
выключены. Staging/production не запускают scheduler без двух явно заданных max-lateness values;
все worker replicas одного окружения обязаны использовать одинаковые значения и exact contract
binding. Tenant ON запрещён, пока хотя бы один worker игнорирует version/hash; rollback сначала
записывает tenant `false/null/null` текущей командой, затем выключает global scheduler. Пока write owner
бронирований не публикует lifecycle event в одной транзакции с authoritative change, booking
notifications остаются NO-GO независимо от наличия scheduler-а.

### Ручная кампания из ЦУП

1. ЦУП получает только короткоживущий PadlHub JWT с audience `phub-admin`. Токен выдаётся лишь
   пользователю с ролью `admin` и permission `notifications.manage`; обычный `phub-api` токен не
   принимается Admin API.
2. `POST /admin/api/v1/{tenantKey}/notifications/recipients/resolve` принимает два селектора —
   `phones[]` и `userIds[]` (PadlHub UUID) — суммой до 100 значений, нормализует и дедуплицирует их,
   разрешает только активных PadlHub users и возвращает masked номер или его отсутствие.
   Переданные значения не сохраняются в кампании, audit или broker payload.
   `userIds` — авторитетный селектор: он не зависит от привязки телефона и не может быть
   перенаправлен телефонным claim со стороны клиента. Телефонный селектор имеет два источника с
   разной силой доказательства: всегда побеждает подтверждённый вход по телефону
   (`profile.user_summaries.phone_e164`), а provider-привязка
   `integration.external_entity_map` (`VIVA`/`legacy_viewer_phone`) служит fallback и именно она
   делает достижимым OAuth-аккаунт, у которого колонка входа пуста. Provider-значение клиент
   передаёт сам, поэтому оно не имеет права перекрывать проверенный вход. Неоднозначность внутри
   источника остаётся fail-closed: два пользователя с одним телефоном дают unresolved, а телефон,
   привязанный провайдером к неактивному пользователю, не откатывается на угадывание. Ответ
   разделяет `unresolvedPhones` и `unresolvedUserIds`; неактивный или неизвестный UUID не
   подменяется телефоном. Один человек, названный несколькими селекторами, даёт одного получателя:
   кампания пишет одну recipient-строку, один intent и один dedupe-ключ на пользователя;
   `matchedCount` считает людей, а `unresolvedCount` сохраняет инвариант схемы
   `unresolved_count = input_count - matched_count`, поэтому второе значение, назвавшее уже
   найденного человека, попадает в счётчик как не добавившее получателя, тогда как preview
   возвращает точные списки `unresolvedPhones` и `unresolvedUserIds`.
3. Команда кампании требует `Idempotency-Key`. API ещё раз разрешает получателей внутри tenant
   transaction, проверяет runtime/provider gates и отклоняет APNs, пока adapter не реализован.
   Android выбирает только активные `ANDROID/FCM` endpoints текущего app/environment, независимо
   от Web Push. Request hash включает `userIds` только когда они переданы, поэтому телефонный
   запрос сохраняет прежний hash и повтор уже начатой команды остаётся replay, а не conflict.
4. Campaign, recipient rows, intents, inbox items, pending Web Push deliveries, audit и outbox
   записываются в одной PostgreSQL transaction. RabbitMQ получает только campaign/intent/delivery
   UUID и безопасные счётчики, но не title/body/phone/endpoint.
5. Повтор того же запроса и ключа возвращает исходный campaign ID. Пользовательские preferences
   `ADMIN_MESSAGE` соблюдаются; отсутствие активной Web Push установки фиксируется как suppression,
   а не как ложная отправка.

### Web, iOS и Android push

Push — три реализации одного delivery port, а не один «универсальный токен»:

| Платформа | Регистрация                                                        | Доставка         | Клиентская механика                                                         |
| --------- | ------------------------------------------------------------------ | ---------------- | --------------------------------------------------------------------------- |
| Web       | `PushSubscription` endpoint + `p256dh/auth`, зашифрованные целиком | Web Push с VAPID | service worker показывает notification и обрабатывает `notificationclick`   |
| iOS       | APNs device token, bundle/app ID и `sandbox/production`            | APNs HTTP/2      | Capacitor/native bridge регистрирует token, показывает/открывает deep link  |
| Android   | FCM registration token и app ID                                    | FCM HTTP v1      | Capacitor/native bridge обновляет token и передаёт displayed/opened receipt |

Регистрация/замена endpoint — авторизованная идемпотентная команда. Число живых Web Push установок
ограничено server-owned quota (по умолчанию 5). Физическая подписка имеет одного живого владельца
в `(tenant, provider account, address hash)`: перенос между аккаунтами отзывает старую строку и
создаёт/активирует строку нового пользователя, не меняя owner у endpoint, на который уже могут
ссылаться старые deliveries. Logout отвязывает конкретную установку; reinstall, token refresh и
ответы `invalid/unregistered` атомарно инвалидируют старую запись. Endpoint payload шифруется
envelope key, а hash используется только для дедупликации и сериализации, не как credential.
Полный URL Web Push endpoint один раз канонизируется до шифрования, command hash и address hash;
эквивалентные записи host case и явного `:443` не создают новую физическую идентичность.

Нарушение exact-origin/connect-time public-egress policy завершает текущую delivery и переводит
endpoint в обратимый `SUSPENDED_POLICY`, а не в provider-invalid. Projector создаёт delivery только
для `ACTIVE`; claimant отправляет провайдеру только `ACTIVE`, а `INVALID`/`REVOKED` забирает лишь для
локальной terminalization без decrypt/provider call. `SUSPENDED_POLICY` остаётся pending для
обратимого review. Повторная валидная регистрация может вернуть endpoint в `ACTIVE`; перед этим
оператор проверяет retained pending backlog и причину policy denial. `INVALID` и `REVOKED` такой
политикой автоматически не оживляются.

`SENT` означает только принятие провайдером. `PROVIDER_DELIVERED` пишется лишь при наличии
достоверного receipt. `DISPLAYED` и `OPENED` приходят отдельными идемпотентными событиями клиента;
ни Web Push, ни APNs/FCM acceptance не трактуются как просмотр пользователем. Push payload содержит
notification UUID, безопасный preview и deep-link route; полный чувствительный текст клиент
получает из User API после авторизации. Worker берёт заголовок и preview из неизменяемого
`notifications.intents` snapshot, ограничивает их 300 символами и общим размером payload; при
слишком длинном deep-link он опускается, и service worker возвращается к своему безопасному
маршруту `/notifications`, а не к усечённому адресу. Категория шаблона задаёт только расписание
доставки: `BOOKING` и `GAME` уходят с `Urgency: high` и TTL 3600 секунд, остальные — с обычным
приоритетом и TTL контура. Service worker показывает уведомление с иконкой приложения, монохромным
badge, вибрацией и `renotify`, но баннер, его приоритет, звук и режим «Не беспокоить» определяет
операционная система пользователя, а не PadlHub.

Android-доставка остаётся data-only: FCM несёт идентификаторы и два PII-free текста для экрана
блокировки — статический заголовок шаблона (только если title_template не содержит подстановок
{{…}}) и короткую строку категории: BOOKING — «Не пропусти занятие», GAME — «Не пропусти игру»,
MESSAGING — «Новое сообщение в чате», FRIENDSHIP — «Новая заявка в друзья», ADMIN_MESSAGE —
«Оповещение ПадлХАБ». Рендеренный body, имя игрока, корт, адрес и текст сообщения на экран
блокировки не попадают: их показывает приложение после авторизации. Native service санитизирует
строки (control characters, лимиты 120/160 символов) и при отсутствии полей показывает безопасные
«ПадлхАБ» / «У вас новое уведомление».

Иконка и badge — брендовые артефакты, а не placeholder: `phub-notification-icon-{192,512}.png`
содержат белый lock-up логотипа PadlHub на фирменном градиенте (полный логотип, потому что часть
платформ обрезает аватар по кругу), `phub-notification-badge-72.png` — монохромный силуэт ракетки на
прозрачном фоне, так как Android тонирует badge в системный цвет. Та же команда
`npm run notifications:icons:generate` собирает и артворк устанавливаемого веб-приложения:
`phub-app-icon-{192,512}.png` для манифеста и `apple-touch-icon.png` 180×180 без прозрачности
(iOS накладывает его на фон экрана «Домой»). Тест `apps/web/src/notification-sw-assets.test.ts`
пинует размеры, градиент, белую заливку lock-up, монохромность badge, содержимое манифеста и
непрозрачность touch-иконки.

Операционная статистика доставки живёт только в наших таблицах: у Web Push нет ни дашборда
провайдера, ни отчёта о доставке, кроме факта приёма пуш-сервисом. `GET
/admin/api/v1/{tenantKey}/notifications/delivery-stats?days=N` (1–90) отдаёт по окну: счётчики по
каналам (в очереди, принято, failed, dead, suppressed, ещё в работе, медиана времени до приёма), топ
кодов ошибок, последние кампании с их счётчиками и исходами доставок, и текущее состояние endpoint'ов
(`ACTIVE`/`INVALID`/`REVOKED`/`SUSPENDED_POLICY`). Разрез по платформам берётся из самих endpoint'ов:
адрес расшифровывается в процессе API и сразу сводится к сервису (`CHROME` для FCM, `SAFARI` для
Apple, `OTHER` для явно разрешённого контура), поэтому хеш-адрес и полный URL по-прежнему не покидают
сервер. Тот же разрез отдаётся в списке подписчиков (`platforms`) вместе с `lastConfirmedAt` — по ним
и видно, что устройство давно не подтверждалось и потому не является живым получателем. Показы и открытия приходят от клиента: service worker после успешного `showNotification`
отправляет квитанцию `DISPLAYED`, а по клику — `OPENED`. Сессия ему недоступна (он часто работает при
закрытой странице), поэтому в payload каждого пуша воркер кладёт **подписанный токен квитанции** для
конкретной доставки: ключ выводится доменным разделением из keyring'а endpoint'ов, который есть и у
API, и у воркера, так что новых секретов и ключей конфигурации не появляется. Токен авторизует ровно
одно действие — записать квитанцию для своей доставки; чужой тенант, истёкший срок, подделанная подпись
и мусор дают один и тот же отказ `NOTIFICATION_RECEIPT_INVALID`, а повтор идемпотентен по паре
(доставка, тип). Если токен не помещается в бюджет payload вместе с deep-link'ом, побеждает само
уведомление: для этой доставки воронка просто теряется. Обе метрики — **нижняя оценка**: iOS может не
запустить воркер в фоне, а «показано» не равно «прочитано».

Web Push на iOS и iPadOS имеет собственные ограничения, и они не выводятся из поддержки браузера:
iOS доставляет push **только** веб-приложению, добавленному на экран «Домой» (iOS 16.4+), поэтому
приложение объявляет `manifest.webmanifest` с `display: standalone`, а клиент в обычной вкладке
Safari возвращает состояние `needs_install` и показывает шаги «Поделиться → На экран „Домой“»
вместо кнопки подписки: запрос разрешения в такой вкладке всё равно не сработал бы, а решение
пользователя одноразовое. Safari подписывается через `https://web.push.apple.com`, и этот origin
должен быть в `WEB_PUSH_ALLOWED_ENDPOINT_ORIGINS` контура — иначе подписка отвергается как
`WEB_PUSH_SUBSCRIPTION_INVALID` (та же проверка повторяется воркером перед отправкой). Иконку и
badge iOS игнорирует: в баннере видно только иконку установленного приложения, поэтому бюджет
заголовка для iOS (до 30 символов) и есть то, что реально влияет на вид уведомления. Service worker
показывает баннер через общий помощник с минимальным fallback: если движок отвергнет неподдерживаемый
параметр (например, `vibrate`), уведомление всё равно показывается.

Лимит 300 символов в `notifications.intents` — это лимит in-app inbox, а не баннера. Системный баннер
усекает сама ОС/браузер по ширине экрана: ориентир для оператора — заголовок до 40 символов (до 30,
чтобы уместиться на iOS), текст до 120 символов; in-app показывает полный текст, поэтому более
длинное сообщение не теряется, а только обрезается в баннере. Формат усечения (одна строка,
многоточие, несколько строк на Android) выбирает платформа, и PadlHub на него не влияет.

Один общий atomic finalizer фиксирует результат любого push delivery port. Он проверяет не только
`attempt_count`, но и непросроченный lease, а stale worker не может добавить attempt, receipt,
provider link или outbox. Необязательный внешний message ID хранится только в tenant-scoped
`integration.notification_provider_links`; конфликт ID для уже связанной delivery завершает
delivery как `DEAD` со стабильным безопасным кодом без provider ID в audit, outbox или логах;
точный replay той же связи остаётся идемпотентным. APNs/FCM смогут использовать этот finalizer, но
их adapters, encrypted token lifecycle и native client bridges в текущем срезе отсутствуют и
остаются выключенными.

MAX является messenger connector, а не push platform. Для него определён отдельный delivery-port
boundary, но network adapter отсутствует: в PadlHub пока нет подтверждённых bot account settings и
tenant-scoped согласованного mapping пользователя на MAX `user_id`/`chat_id`. До появления этих
входов MAX остаётся fail-closed. Текущая evidence/readiness matrix находится в
[плане каналов доставки](../plans/push-delivery-readiness-wave-2026-08-03.md).

### Внешний контроль и модерация

Источники: жалоба пользователя, правило PadlHub, действие сотрудника ЦУП или signed signal
внешнего moderation provider. Поток:

1. Signal/report дедуплицируется и создаёт либо дополняет `moderation.case`.
2. Автополитика может только разрешённые reversible actions: скрыть preview, временно
   quarantine message или ограничить отправку до `expires_at`.
3. ЦУП показывает исходный объект по отдельному permission, risk/reason codes, историю решений и
   SLA. Контент не копируется в логи или внешний task tracker.
4. Модератор принимает `DISMISS`, `REDACT/RESTORE_MESSAGE`, `WARN`, `MUTE/UNMUTE_MEMBER`,
   `REMOVE/RESTORE_MEMBER`, `CLOSE/REOPEN_CONVERSATION`, `BLOCK/UNBLOCK_USER` или
   `QUARANTINE/RELEASE_QUARANTINE`. Команда требует permission, `Idempotency-Key`, reason, audit и
   optimistic case version.
5. Действие записывается неизменяемо и в той же транзакции создаёт outbox. Messaging применяет
   только PadlHub action ID; внешний provider не вызывает message delete/block напрямую.
6. Ошибка/недоступность внешнего контроля не блокирует сохранение сообщения. В зависимости от
   tenant policy сообщение сразу доступно, временно quarantined либо попадает в post-moderation.

Интеграция внешнего контроля использует mTLS или короткоживущий service JWT, signature, replay
window, timeout, circuit breaker и redacted telemetry. Режим аккаунта всегда `SIGNAL_ONLY` или
`RECOMMEND_ONLY`; authoritative mode запрещён контрактом и ограничением данных.

## 4. Realtime-протокол

Клиент получает у API короткоживущий одноразовый ticket и аутентифицирует WebSocket первым
сообщением. Ticket не находится в URL. После подключения:

- `conversation.subscribe {conversationId, afterSequence}` проверяет актуальное membership в БД;
- сервер отправляет `message.created|updated|deleted` с `conversationId`, `messageId`, `sequence`
  и минимальным безопасным preview;
- `notification.created|updated` несёт `notificationId`, но не push token/адрес доставки;
- `moderation.case.created|updated` доставляется только соединениям ЦУП с permission;
- `typing` и `presence` имеют TTL, не сохраняются и не используются для бизнес-решений;
- при разрыве sequence или reconnect клиент вызывает HTTP `GET messages?afterSequence=...`;
- отправка/редактирование/удаление сообщений всегда идёт через HTTP command API, а не WebSocket.

Gateway держит connection registry в памяти своего процесса; Redis хранит только
короткоживущие one-time ticket markers. Если Redis или
RabbitMQ недоступен, история остаётся корректной, клиент восстанавливается через API.

Текущий M2 использует exclusive fanout queue на каждый realtime instance, `prefetch(1)` и keyed
serialization по conversation. Потеря ephemeral queue закрывается HTTP gap recovery, а не хранением
истории в RabbitMQ. Невалидные envelope создают publisher-confirmed запись в
`phub.realtime.messaging.quarantine.v1` только с hash/reason, без raw body; transient projection failure снимает readiness и
запускает bounded reconnect. Событие остаётся hint: пропуск, дубль или reconnect
закрываются HTTP-чтением по `sequence`. Каждый process держит bounded event-ID dedupe cache,
сохраняемый между Rabbit reconnect внутри процесса. Глобальный dedupe запрещён: он подавил бы
broadcast на другие realtime instances; после restart идемпотентность обеспечивает conversation sequence.

## 5. Целевые API-поверхности

Первые четыре direct-chat операции и read cursor реализованы за выключенными tenant
gates; остальной список — целевая карта.

### User API

- `GET /{tenantKey}/conversations`
- `POST /{tenantKey}/conversations/direct`
- `GET /{tenantKey}/conversations/{conversationId}/messages?afterSequence=`
- `POST /{tenantKey}/conversations/{conversationId}/messages`
- `PATCH|DELETE /{tenantKey}/conversations/{conversationId}/messages/{messageId}`
- `POST /{tenantKey}/conversations/{conversationId}/media/uploads`
- `POST /{tenantKey}/conversations/{conversationId}/media/{mediaId}/finalize`
- `GET /{tenantKey}/conversations/{conversationId}/media/{mediaId}`
- `GET /{tenantKey}/conversations/{conversationId}/media/{mediaId}/content` (302 на signed URL)
- `PUT /{tenantKey}/conversations/{conversationId}/read-cursor`
- `PUT /{tenantKey}/conversations/{conversationId}/notification-policy`
- `GET /{tenantKey}/notifications`
- `PUT /{tenantKey}/notifications/read-cursor`
- `GET|PUT /{tenantKey}/notifications/preferences`
- `GET /{tenantKey}/notification-endpoints/web/config`
- `POST /{tenantKey}/notification-endpoints/web`
- `DELETE /{tenantKey}/notification-endpoints/web/{installationId}`
- `POST|DELETE /{tenantKey}/notification-endpoints` для будущих iOS/Android установок
- `POST /{tenantKey}/notification-deliveries/{deliveryId}/receipts`
- `POST /{tenantKey}/conversations/{conversationId}/messages/{messageId}/report` (reason code и
  детали; своё сообщение и неизвестное сообщение отклоняются)
- `POST /{tenantKey}/messaging/realtime-ticket`
- `PUT|DELETE /{tenantKey}/messaging/users/{otherUserId}/block`

### Admin API / ЦУП

- `GET /admin/api/v1/{tenantKey}/notifications/capabilities`: эффективная готовность Web
  Push/iOS/Android/in-app;
- `POST /admin/api/v1/{tenantKey}/notifications/recipients/resolve`: masked preview по телефонам
  и/или PadlHub user id;
- `POST /admin/api/v1/{tenantKey}/notifications/campaigns`: аудируемая идемпотентная ручная
  кампания;
- inbox: список support conversations, фильтры connector/status/assignee/unread;
- conversation: история, ответ, назначение агента, закрытие/повторное открытие, internal notes;
- templates/rules: list/create-version/activate/deactivate/preview;
- deliveries: поиск по correlation/intent/user, безопасный статус, retry/dead-letter action;
- moderation: удалить сообщение, ограничить участника, получить audit trail по разрешению.
- external control: список signals/cases, назначение, PadlHub decision, срок временного ограничения,
  appeal/reopen и безопасное отключение конкретного provider account.

#### Делегирование ЦУП вместо второй операторской сессии

ЦУП-оператор уже аутентифицирован своим контуром, поэтому блок «Уведомления» больше не требует
отдельного PadlHub-логина. При включённом `CUP_ADMIN_DELEGATION_ENABLED` ЦУП вызывает
`notifications/**` (и `locations**`, см. [locations](locations.md)) server-to-server с
`Authorization: Bearer cupv1.<issuedAtMs>.<hmac>` и заголовком `X-App-Platform: cup-admin`;
браузер эти данные не получает.

- Ассерция — HMAC-SHA256 от `cupv1\n{tenantKey}\n{issuedAtMs}` на ключе
  `CUP_ADMIN_DELEGATION_TOKEN`. Секрет не передаётся; ассерция привязана к tenant и к времени и
  принимается только внутри окна `CUP_ADMIN_DELEGATION_MAX_AGE_SECONDS` (по умолчанию 120 с), так
  что перехваченный запрос бесполезен вне окна и не переносится на другую организацию. Сравнение идёт
  по двум digest фиксированной длины, без length-oracle.
- Credential принимается только этими двумя группами маршрутов и только для tenant keys из
  `CUP_ADMIN_DELEGATION_TENANT_KEYS`; остальные admin-маршруты по-прежнему требуют `phub-admin` JWT.
- Делегированный principal получает ровно `notifications.manage`, `locations.read`,
  `locations.manage`, `locations.publish` и роли `admin`; его `sub` — пользователь из
  `CUP_ADMIN_DELEGATION_ACTOR_ID`, под которым пишется аудит (`actor_user_id` имеет FK на
  `identity.users`). Нужен реальный аккаунт; для разделения «человек против консоли» в аудите
  предпочтителен отдельный нечеловеческий оператор, а не личный аккаунт владельца.
- Сессионная проверка `resolveTenant` для делегированного запроса не выполняется: у ЦУПа нет
  PadlHub-сессии, а tenant-скоуп уже проверен по allowlist. Обычные JWT-запросы сохраняют и проверку
  claims, и проверку активной сессии.
- Включение без token, actor или tenant keys отклоняется на старте API, а при выключенном флаге
  credential не принимается вообще — конфигурация может лишь отказать, но не расширить доступ.
  Поддерживается ровно один tenant key: один actor id не может существовать в двух организациях, а
  каждая аудируемая запись несёт составной FK на `identity.users`.
- Ротация: заменить `CUP_ADMIN_DELEGATION_TOKEN` (и тот же секрет в ЦУПе) и перезапустить оба
  сервиса — после этого ни одна ранее выданная ассерция не пройдёт проверку. Env-ключи объявлены в
  `deploy/timeweb/runtime-environment.contract.json` (`services.api.allowed`) и `.env.example`.

Connector webhook ingress — отдельная проверяемая machine boundary без user/admin JWT. Для каждого
провайдера обязательны signature verification, replay protection, allowlisted content types,
timeout и redacted telemetry.

Внешняя система контроля использует отдельную service API boundary: submit signal, update
recommendation и revoke signal. Она не получает user/admin JWT, не может читать произвольные чаты и
не имеет command для удаления сообщения/блокировки пользователя.

## 6. Стабильные события

| Событие                                    | Минимальный payload                          | Потребители                                       |
| ------------------------------------------ | -------------------------------------------- | ------------------------------------------------- |
| `messaging.conversation.created.v1`        | conversationId, kind, contextId?             | realtime, analytics                               |
| `messaging.message.created.v1`             | conversationId, messageId, sequence          | realtime, connector delivery, notification policy |
| `messaging.message.updated.v1`             | conversationId, messageId, sequence, version | realtime                                          |
| `messaging.message.deleted.v1`             | conversationId, messageId, sequence          | realtime, connector policy                        |
| `messaging.member.changed.v1`              | conversationId, memberId, state              | realtime, authorization cache invalidation        |
| `messaging.user-block.changed.v1`          | otherUserId, action, changed                 | authorization cache invalidation, audit analytics |
| `notifications.intent.created.v1`          | intentId, recipientUserId                    | delivery worker                                   |
| `notifications.inbox.created.v1`           | inboxItemId, recipientUserId                 | realtime                                          |
| `notifications.delivery.changed.v1`        | deliveryId, state, errorCode?                | ЦУП, metrics                                      |
| `notifications.delivery.receipt.v1`        | deliveryId, receiptType, platform            | ЦУП, analytics                                    |
| `notifications.read-cursor.updated.v1`     | recipientUserId, readThroughItemId           | home counters, analytics                          |
| `notifications.admin-campaign.accepted.v1` | campaignId, matchedCount, requestedChannels  | ЦУП, analytics                                    |
| `booking.confirmed.v1`                     | bookingId, revision, recipientUserIds        | notification policy                               |
| `booking.changed.v1`                       | bookingId, revision, recipientUserIds        | notification policy                               |
| `booking.cancelled.v1`                     | bookingId, revision, recipientUserIds        | notification policy                               |
| `booking.reminder.due.v1`                  | bookingId, revision, recipientUserIds        | notification policy                               |
| `moderation.case.created.v1`               | caseId, source, severity                     | ЦУП moderation queue                              |
| `moderation.action.applied.v1`             | caseId, actionId, actionType, target IDs     | messaging, realtime, audit projection             |

Broker payloads не содержат body, attachment URLs, телефон, email, push token или внешний contact
ID. Версия является частью имени события; несовместимое изменение создаёт новую версию.

Booking events используют только PadlHub UUID: envelope `aggregateId` равен payload
`bookingId`, `revision` содержит монотонную ревизию авторитетного booking aggregate, а
`recipientUserIds` — дедуплицированный ограниченный список PadlHub user UUID. Viva booking IDs и
browser-derived projections в этот контракт не входят.

Notification projector хранит tenant-scoped booking fence в PostgreSQL. Lifecycle-событие может
перейти только на строго большую revision; семантически одинаковый replay той же revision не
создаёт второй intent, а конфликт одной revision уходит в DLQ. Напоминания не двигают lifecycle:
`HOURS_24` и `HOURS_2` имеют независимые fingerprint-слоты только для текущей revision, а reminder
впереди lifecycle повторяется bounded retry. Fence и все notification/outbox/audit записи входят в
одну транзакцию. Это не заменяет сериализацию в авторитетном booking write owner.

## 7. Авторизация, приватность и модерация

- Проверка доступа выполняется по текущему tenant-aware membership и политике контекстного домена.
  Наличие UUID или старого WebSocket subscription не даёт права чтения.
- Выход из игры/турнира/сообщества вызывает membership policy: доступ закрывается сразу либо после
  явно заданного grace/read-history правила. Решение фиксируется на уровне домена, не клиента.
- Direct chat учитывает user block policy до создания/чтения разговора, перед каждой отправкой и
  при realtime subscribe/fanout. Те же realtime checks повторно проверяют current permission и
  active peer; старый socket/subscription не обходит `chat.direct.create`. `chatPolicy` peer-а
  проверяется только при создании нового DIRECT-разговора: уже принятый membership остаётся видимым
  и доступным для записи обеим сторонам, поэтому `NOBODY` одной стороны не скрывает переписку от
  второй. Любая directed запись
  закрывает пару для обеих сторон; удаление
  A→B не отменяет существующий B→A block. Сообщение, committed до block transaction, сохраняется,
  но история недоступна, пока хотя бы один block активен.
- Вложения загружаются по короткому signed URL, проверяются по MIME/размеру/hash и malware scan;
  download URL выдаётся только после авторизации на конкретный conversation.
- Soft delete сохраняет sequence и audit. Legal hold/retention задаются tenant policy. Hard purge
  выполняется отдельной проверяемой процедурой, не обычным API endpoint.
- Поиск и аналитика не получают raw message content по умолчанию. Логи содержат только tenant,
  IDs, sequence, outcome, latency, release и correlation ID.
- Push endpoint payload, VAPID subscription keys, APNs/FCM tokens и moderation evidence шифруются;
  ЦУП показывает их только как masked metadata/статус.
- Внешнему moderation provider передаётся минимальный policy-approved content window с opaque
  PadlHub case ID. Телефон, email, push token, Viva/external IDs и лишний контекст исключаются.

## 8. Ошибки, метрики и SLO

Стабильные ошибки первой версии: `CONVERSATION_NOT_FOUND`, `CONVERSATION_ACCESS_DENIED`,
`MESSAGE_DUPLICATE`, `MESSAGE_VERSION_CONFLICT`, `MESSAGE_TOO_LARGE`, `ATTACHMENT_NOT_READY`,
`CONNECTOR_UNAVAILABLE`, `DELIVERY_RETRY_EXHAUSTED`, `NOTIFICATION_SUPPRESSED`.
`PUSH_ENDPOINT_INVALID`, `MODERATION_CASE_CONFLICT`, `MODERATION_ACTION_FORBIDDEN`,
`EXTERNAL_SIGNAL_DUPLICATE`.

Вложения: `MESSAGING_MEDIA_DISABLED`, `MESSAGING_MEDIA_PAYLOAD_INVALID`,
`MESSAGING_MEDIA_NOT_FOUND`, `MESSAGING_MEDIA_OBJECT_MISSING`, `MESSAGING_MEDIA_OBJECT_MISMATCH`,
`MESSAGING_MEDIA_UPLOAD_EXPIRED`, `MESSAGING_MEDIA_STATE_INVALID`, `MESSAGING_MEDIA_NOT_READY`,
`MESSAGING_MEDIA_FORBIDDEN`, `MESSAGING_MEDIA_ALREADY_ATTACHED`, `MESSAGING_MEDIA_DUPLICATE`,
`MESSAGING_MEDIA_LIMIT_EXCEEDED`, `MESSAGING_MEDIA_UNAVAILABLE` и лимиты с `Retry-After`.
Жалоба и модерация: `MESSAGING_REPORT_PAYLOAD_INVALID`, `MESSAGING_REPORT_SELF_TARGET`,
`MESSAGING_REPORT_DUPLICATE`, `MESSAGING_MODERATION_UNAVAILABLE`.

Минимальные метрики:

- command latency/outcome и сообщения в секунду по tenant без текста;
- outbox age, consumer lag, retry/DLQ depth;
- WebSocket connections, reconnects, gap recoveries;
- connector/provider latency, circuit state, delivery success по каналу;
- notification intent-to-delivery latency, suppressed count, unread age;
- push endpoint registrations/invalidations и accepted/displayed/opened conversion по платформе;
- moderation queue age, auto-quarantine age, decision/reversal counts и external-signal latency;
- attachment scan latency/rejections.

Начальные цели: HTTP message commit p95 < 500 ms без учёта внешнего провайдера; realtime fanout
p95 < 2 s после commit; 99.9% intent либо доставлен хотя бы в один разрешённый канал, либо имеет
объяснимое terminal state в течение 15 минут.

## 9. Поэтапное включение и rollback

1. **Foundation:** expand-only таблицы, RLS, domain interfaces, события и feature flags; routes
   закрыты. В текущей release-линии `/chats` и `/chats/new` не публикуются;
   game/profile DTO fail closed без смонтированного messaging route.
2. **Direct + contextual read/write:** direct HTTP list/create/history/send/read cursor и directed
   block policy реализованы за tenant gates; GAME использует current roster, а tournament/community
   membership остаются следующими подэтапами.
3. **Realtime:** DIRECT и GAME используют session-bound tickets, авторизованные subscriptions и
   sequence-gap recovery; HTTP остаётся канонической историей и fallback.
4. **CUP support + один connector:** inbound/outbound dedupe, assignment, retry/DLQ.
5. **In-app notifications:** templates, rules, intents, preferences и inbox. Пользовательский срез,
   настройки каналов и ручная отправка из ЦУП реализованы и закрыты tenant/admin gates; управление
   версиями templates/rules остаётся следующей задачей.
6. **Web/iOS/Android push:** Web Push endpoint API, шифрование, VAPID adapter, retry/circuit,
   provider-acceptance receipt, quiet hours канала `PUSH`, mute конкретного разговора и клиентские
   display/open receipts реализованы за выключенными global/tenant/provider gates. Android FCM
   HTTP v1 и ручная отправка из ЦУП реализованы за независимыми gates; acceptance не доказывает
   показ/открытие на устройстве. APNs остаётся следующим подэтапом.
7. **Moderation/control:** reports, ЦУП queue, reversible auto-policy, immutable decisions и затем
   один external provider в `SIGNAL_ONLY` режиме.

Каждый этап включается per tenant. Rollback выключает producer/consumer feature flags и возвращает
предыдущий immutable image digest; expand-only таблицы остаются совместимыми и не удаляются в
аварийном откате. Перед production обязательны backup, миграционная проверка, smoke send/recover,
connector sandbox, DLQ replay test и проверка отсутствия контента/адресов в telemetry.
Для push добавляются platform sandbox tests и token invalidation; для модерации — replay сигнала,
reversal/quarantine-expiry и проверка, что внешний provider не может применить действие напрямую.
Пошаговый операторский порядок закреплён в
[runbook](../runbooks/chats-notifications-moderation.md).

## 10. Не входит в первый срез

Групповые произвольные комнаты, сквозное E2E-шифрование, полнотекстовый поиск по всем сообщениям,
voice/video calls, bot marketplace, reactions/threads и federation между tenants. Эти возможности
не должны менять базовые инварианты tenant isolation, server ordering и PostgreSQL source of truth.

## Триггерные сценарии LK2 / ЦУП

Первый управляемый срез, совместимость доставки и границы доступных источников описаны в
[контракте сценариев](notification-scenarios.md). Исполнитель по умолчанию выключен; наличие
исходников не подтверждает активацию или доставку в рабочей среде.

### Ordinary FCM and Web Push dispatch policy

Ordinary queued pushes are rechecked after claim, before address decryption/provider handoff.
The delivery is locked by its original tenant, intent, endpoint and attempt; the endpoint is
locked next. A separate READ COMMITTED statement after lock waits checks the live lease using
`clock_timestamp()`, current endpoint ownership against the intent recipient, ACTIVE user and
endpoint/provider, expected channel/platform/app/environment, runtime, template and rule.
FCM acquires the existing runtime then Android-provider advisory gates before any row lock.
No endpoint-registration advisory is acquired after the endpoint row. A busy post-claim FCM
gate reuses the existing 30-second deferral without spending an attempt, but only through an
atomic ordinary-only predicate: original intent/endpoint/attempt, live lease, no scheduling or
dispatch markers and no scenarioRunId key. Retained/malformed scenarios and stale generations
are not rescheduled as ordinary (including when the scenario feature is disabled).

A present rule must remain active. Existing rule-less `ADMIN_MESSAGE` intents remain supported
as nonmandatory; other missing-rule intents fail closed. Current mandatory rules may bypass
opt-out/quiet hours, but never ownership, runtime or template checks. Nonmandatory preferences
and quiet hours use the fresh database clock. These are decision-time policy snapshots, not
locks retained until or across the external provider request. A change after transaction commit
can race the provider handoff; there is no claim of instantaneous external revocation.

A suppressed delivery atomically becomes SUPPRESSED, restores the unconsumed attempt, clears
its lease, recomputes the intent after locking it (before reading sibling states), and writes
`notifications.delivery.changed.v1`. It creates no provider attempt/receipt and performs no
decryption/send. Eligible ordinary delivery decrypts only the current approved ciphertext/key.
Its finalizer binds invalidation/policy-suspension to the exact dispatched address, key, recipient
and provider account, so a late provider result cannot invalidate a rotated or transferred endpoint.

Persisted scheduling/run/dispatch markers distinguish scenario jobs independently of runtime
flags and claim projections. They never enter the ordinary lane; valid enabled scenarios retain
the existing scenario owner, while disabled/malformed markers fail closed. APNs is unchanged.

This packet does **not** add ordinary FCM/Web no-resend UNKNOWN dispatch custody. Existing
retryable provider failures, ambiguous timeouts and expired ordinary SENDING leases retain
their prior retry semantics and can produce duplicate external sends. A stable provider key
is not a provider deduplication guarantee. No new social recipient ACL/producer is supplied.

Acceptance: unit/transport tests cover post-claim policy and scenario compatibility;
`ordinary-push-policy.pg.test.ts` uses only the already-migrated quality-full PostgreSQL16
service (exact Actions/ci/standard-verifier/loopback database guard). A mismatched target in
that CI contour fails collection. Local runs explicitly skip physical cases; no local DB is
provisioned. The physical cases must execute with zero skips before CI acceptance; mocks are
not PostgreSQL/runtime/provider/device evidence. No schema or configuration change is needed.
Rollback restores the previous worker code but loses these fresh ordinary-policy protections;
existing persisted deliveries stay schema-compatible. Do not enable new social notification
traffic on mixed workers or infer provider/device acceptance from source or CI success.

## Web STATION text requests (LK station-message.v1)

This bounded consumer uses the LK-owned community message acceptance/outbox contract from LK #279.
It does not create PostgreSQL community messages, use the Pg membership owner, or add realtime,
unread, read receipts, native UI, pagination or historical backfill. The existing timestamp history
cursor remains unchanged; UUIDs distinguish canonical messages, but do not repair timestamp ties in
older-page retrieval. Non-UUID legacy messages retain their existing display-key compatibility.

### Transport and identity

- Public POST `/user/api/v1/:tenantKey/community-views/:communityId/message-requests` accepts only
  `{requestId: UUID, text: string}` (nonblank, at most 8000 characters), with `Idempotency-Key`
  exactly equal to the original UUID. GET `.../message-requests/:requestId` has no body/query and
  performs only status restoration. Both require the normal authenticated tenant/session handlers.
- Server resolves exactly one existing `LK_LEGACY/community` external mapping for the tenant/public
  UUID (0 or multiple mappings deny before remote access). Commands never create or repair mappings.
- Only `AuthService.issueVivaAccessToken` for verified `tenantKey/tenantId/sub/sid` supplies the
  user-scoped Bearer. Browser PadlHub JWTs, caller phones/member IDs and service tokens are never
  forwarded to LK. Legacy directory/history also issue this delegation and isolate in-flight/cache
  keys by session. A failed delegation cannot return an anonymous/cross-principal fallback.
  A community-only in-flight issuer shares only the same tenant/user/sid, at most 128 outstanding
  entries with a 10-second caller deadline. It removes matching promises on settlement; no completed
  token cache or automatic issuance retry. The existing AuthService/provider retains its own
  timeout, active-session save and refresh-lock authority; a caller deadline cannot undo an
  already-running refresh. Other sessions never share issuance.
- The owner client calls only LK's distinct `/lk/communities/:id/message-requests` POST/GET routes,
  with `X-PadlHub-Community-Message-Contract: station-message.v1`. No old `/messages` send fallback,
  automatic retry or fresh identity credential for background services is introduced. Browser SDK
  disables automatic 401 refresh/replay for these two operations; after reauthentication the user
  can check the original status. Native gateway calls remain unavailable.
- Runtime requires legacy community mode, existing chat-read enablement, Viva OAuth and the actor
  token callback. Local-canonical mode has no LK message owner. `canRequestStationMessage` is an
  eligible-STATION read hint, **not proof that LK #279 is installed or available**. The owner makes
  the final type/current-membership decision. Any activation needs reviewed coherent LK/CUP owner
  installation and its prerequisites; this source change installs nothing.

### Custody and uncertainty

The strict response is `{contractVersion:1, contract:'station-message', requestId, outcome}` plus
`message` for CONFIRMED or a bounded fixed `code` for UNKNOWN. CONFIRMED includes only public message
UUID, original trimmed body, timestamp, public author name and `isViewer:true`. The consumer rejects
wrong versions, keys, body mismatch, unexpected fields and malformed IDs. Durable acceptance is not
message delivery or a read acknowledgement. Correlation-aware API audit logs contain operation,
outcome and public community/request UUIDs, never tokens, message bodies or provider identifiers.

Same-tab session storage retains at most 16 unresolved `{requestId, fingerprint}` records per
actor/community. The fingerprint is SHA-256 of trimmed text; plaintext drafts/bodies are not newly
persisted. Storage must acknowledge the original metadata before POST. Full/malformed/unavailable
custody fails closed; no expiry or eviction silently creates a replacement key. Editing a draft
preserves old unresolved records, and manually returning to the same text reuses its original key.
A CONFIRMED receipt removes only that key. Existing history cache retention remains unchanged.

Mount/reload restores keys with GET only. It never creates a candidate, replays POST, generates a
replacement key, or treats UNKNOWN, missing routes, 403/404, timeout or malformed responses as proof
of no dispatch. After reload the draft is empty; retyping text and explicitly sending can retry the
same original key. Closing the tab, clearing storage, using a second tab/device and browser storage
loss are outside this recovery promise. No server-side list-by-actor or cross-tab coordination is
added. An indefinitely UNKNOWN request can occupy capacity until the owner supplies a receipt.

A current access denial hides/clears the displayed/cached thread body but retains minimal original
request metadata. Late old-session responses and unmounted composers cannot publish a receipt into
a new account. An older in-flight history read cannot erase a newly confirmed message. Pending
metadata is never rendered as a confirmed history item.

### Evidence and boundaries

Focused synthetic owner/route/SDK, mapping, session, custody and actual Web-handler tests cover
wrong actor/session, ambiguous mapping, wrong receipt/version/body, no fallback/replay, bounded
custody, edited intents, reload GET, late ACK/logout and denied-cache removal. LOCAL rendered checks
use only synthetic CommunityThread/auth-gateway transport at narrow/wide sizes. Full automatic CI
and independent R3 review remain separate evidence; no provider/live database, deployment, owner
installation or end-to-end live delivery is asserted.

### Messaging command session retirement

Web and Android messaging commands bind their bounded network retry to the original tenant, user, session epoch and access token. Logout, account replacement (including reauthentication as the same user), or token replacement retires that attempt: late acknowledgements and failures cannot trigger a new command under the replacement session. A command receiving 401 is surfaced without automatic refresh/replay; an independent read may still refresh its own session. Retries within the unchanged principal retain the original body and idempotency key. Native media upload follows the same rule.

Direct-conversation creation also binds its UI completion to the original navigation epoch and route. Leaving and returning, unmounting or starting logout prevents a late completion from navigating or changing the current view. This does not cancel or compensate a server-side command that may already have completed; it must be reconciled under its original identity.

For Web/CUP cookie sessions, the SDK also retires pending authentication/refresh work by a session generation. Native iOS/Android adapters retain ownership of their existing revocation, credential rotation and read-drain lifecycle; these browser-generation rules do not replace it. A stale refresh success or failure cannot overwrite or clear a replacement session; stale protected JSON/media responses cannot expose the former account's data. Automatic refresh must return the established tenant/user and a consistent user/context identity before replaying a read. A mismatch retires local credentials and blocks subsequent automatic adoption. An explicit restore or verification may establish the new account; changing that identity invalidates earlier protected reads. Same-account refresh remains shared by concurrent readers and a cancelled reader does not cancel other readers' refresh.

Starting logout retires local credentials immediately, including when the network cannot confirm revocation. This is local retirement only: a lost logout response does not prove the server cookie was revoked. A late logout cannot clear a newly verified session or retry against it. The gateway delegates generation-aware cleanup to the SDK so a stale startup restore cannot erase newer credentials.

### CUP administrative request custody

CUP notification/community/catalogue/eligibility commands and support-ticket commands share the SDK admin request entry point, configured to the PadlHub admin API root. It preserves tenant/platform headers, binary content types, command keys and server authorization; it does not grant permissions. Automatic 401 replay is limited to GET/HEAD and requires the unchanged browser session and tenant/user. All other methods, including read-only POSTs, require an explicit retry after session recovery. Late protected response bodies are fenced by the original session generation. No local fence confirms whether a previously dispatched command reached the server.
