import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FriendDirectory,
  FriendGameList,
  FriendMeeting,
  FriendPlayer,
  FriendQuery,
} from '@phub/api-sdk';
import type { AuthGateway } from './auth-gateway.js';
import { PlayerLevelAvatar } from './PlayerLevelAvatar.js';
import { participantAccent, participantLevelProgress } from './participant-level.js';
import { RallyLine, RallyPage } from './RallyLoader.js';
import { HistorySheet } from './ProfileHistorySheet.js';
import { appendDirectory, gameCount, noun, percentage } from './friend-directory-model.js';
import './ProfileLevelHistoryPage.css';
import './ProfileGamesPage.css';
import './ProfileFriendsPage.css';

type Tab = 'friends' | 'requests' | 'recent';
type Sort = 'games' | 'date' | 'name';
type Mode = 'pair' | 'vs';
type Popup =
  { kind: 'info' | 'sort' | 'players' } | { kind: 'detail' | 'invite'; player: FriendPlayer };
type Props = { gateway: AuthGateway };
const orders = { games: 'По играм', date: 'По дате', name: 'По имени' };
const tabs = { friends: 'Мои друзья', requests: 'Заявки', recent: 'Играли вместе' };
const date = (text: string, time = false) =>
  new Date(text).toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
function useDirectory(gateway: AuthGateway, query: FriendQuery, revision: number, enabled = true) {
  const [saved, save] = useState<{ page: FriendDirectory; key: string }>();
  const [lastError, setError] = useState<string>();
  const [busy, setBusy] = useState(true);

  const serial = useRef<symbol | null>(null);
  const filterKey = JSON.stringify(query);
  const key = filterKey + ':' + revision;
  const page = saved?.key === key ? saved.page : undefined;
  const failed = lastError === key;
  const read = useCallback(
    async (current?: FriendDirectory, archive = false) => {
      const call = Symbol();
      serial.current = call;
      setBusy(true);
      setError(undefined);
      try {
        if (!gateway.getFriendDirectory) throw new Error('FRIENDS_UNAVAILABLE');
        const filter = JSON.parse(filterKey) as FriendQuery;
        const result = await gateway.getFriendDirectory({
          ...filter,
          ...(current?.next ? { after: current.next } : {}),
          ...(archive ? { archive: true } : {}),
        });
        if (serial.current === call)
          save({ key, page: current ? appendDirectory(current, result) : result });
      } catch {
        if (serial.current === call) setError(key);
      } finally {
        if (serial.current === call) setBusy(false);
      }
    },
    [gateway, key, filterKey],
  );
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => void read(), key.includes('"search"') ? 220 : 0);
    return () => {
      clearTimeout(timer);
      serial.current = null;
    };
  }, [read, revision, enabled, key]);
  return {
    page,
    summary: saved?.page,
    busy: enabled && (busy || (!page && !failed)),
    failed,
    retry: () => void read(),
    more: () => void read(page),
    extend: () => void read(undefined, true),
  };
}
function Avatar({ p, size = 52 }: { p: FriendPlayer; size?: number }) {
  return (
    <PlayerLevelAvatar
      className="fr-avatar"
      size={size}
      variant="participant"
      alt={p.displayName}
      fallbackSeed={p.userId}
      src={p.avatarUrl}
      level={p.levelLabel}
      showLevelRing={!!p.levelLabel}
      accentColor={participantAccent(p.levelLabel)}
      progress={participantLevelProgress(p.levelValue)}
    />
  );
}
function Later({ data }: { data: ReturnType<typeof useDirectory> }) {
  return data.failed ? (
    <div className="lh-message" role="alert">
      Не удалось загрузить данные.{' '}
      <button className="lh-link" onClick={data.retry}>
        Повторить
      </button>
    </div>
  ) : data.busy ? (
    <RallyLine label="Загружаем" />
  ) : data.page?.next ? (
    <button className="lh-more" onClick={data.more}>
      Показать ещё
    </button>
  ) : null;
}
function Stats({
  page,
  open,
  extend,
  busy,
}: {
  page: FriendDirectory;
  open: (x: Popup) => void;
  extend: () => void;
  busy: boolean;
}) {
  const [mode, select] = useState<Mode>('pair');
  const [id, pick] = useState('');
  const list = page[mode],
    active = list.find((p) => p.userId === id) ?? list[0];
  const count = (p: FriendPlayer) => p.record[mode].wins + p.record[mode].losses;
  const maximum = Math.max(1, ...list.map(count));
  function step(delta: number) {
    const next = active && list[list.indexOf(active) + delta];
    if (next) pick(next.userId);
  }
  return (
    <section className="lh-panel lh-main pg-stats" aria-label="Статистика игр с друзьями">
      <button
        className="lh-hero"
        aria-label="Как считаются общие игры"
        aria-haspopup="dialog"
        onClick={() => open({ kind: 'info' })}
      >
        <span className="pg-court" aria-hidden="true">
          <span />
        </span>
        <span>
          За всё время <span className="lh-small-info">i</span>
        </span>
        <span className="pg-head">
          <b>{page.friends}</b>
          <strong>{noun(page.friends, 'друг', 'друга', 'друзей')}</strong>
        </span>
        <span className="pg-best">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="7" r="3.6" />
            <path d="M2 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M16 4a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v2" />
          </svg>
          {!page.total && page.partial
            ? 'Общие игры уточняются'
            : gameCount(page.total, page.partial) + ' с друзьями'}
        </span>
      </button>
      <div className="lh-plot">
        <div className="lh-row">
          <h2>Общие игры</h2>
          <div className="lh-switch" role="group" aria-label="Как играли">
            {(['pair', 'vs'] as const).map((role) => (
              <button
                key={role}
                aria-pressed={mode === role}
                onClick={() => {
                  select(role);
                  pick('');
                }}
              >
                {role === 'pair' ? 'В паре' : 'Против'}
              </button>
            ))}
          </div>
        </div>
        {active ? (
          <>
            <div className="fr-legend">
              <span>{mode === 'pair' ? 'Победы' : 'Мои победы'}</span>
              <span>{mode === 'pair' ? 'Поражения' : 'Мои поражения'}</span>
            </div>
            <div
              className="fr-chart"
              role="group"
              aria-label={mode === 'pair' ? 'Частые партнёры' : 'Частые соперники'}
            >
              {list.map((p) => (
                <button
                  key={p.userId}
                  className="fr-column"
                  aria-label={p.displayName + ', ' + gameCount(count(p))}
                  aria-pressed={p === active}
                  onClick={() => pick(p.userId)}
                >
                  <span className="fr-rail">
                    <span className="fr-stack" style={{ height: (count(p) * 100) / maximum + '%' }}>
                      <b>{count(p)}</b>
                      <i style={{ flex: p.record[mode].losses }} />
                      <i style={{ flex: p.record[mode].wins }} />
                    </span>
                  </span>
                  <Avatar p={p} size={49} />
                  <span className="fr-name">{p.displayName.split(' ')[0]}</span>
                </button>
              ))}
            </div>
            <div className="lh-readout">
              <button
                className="lh-step"
                disabled={active === list[0]}
                aria-label="Предыдущий игрок"
                onClick={() => step(-1)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m15 5-7 7 7 7" />
                </svg>
              </button>
              <button
                className="lh-selected"
                aria-live="polite"
                aria-haspopup="dialog"
                onClick={() => open({ kind: 'detail', player: active })}
              >
                <span>
                  {active.displayName} · {gameCount(count(active))}
                </span>
                <strong>
                  <span className="fr-win">
                    {active.record[mode].wins}{' '}
                    {noun(active.record[mode].wins, 'победа', 'победы', 'побед')}
                  </span>{' '}
                  ·{' '}
                  <span className="fr-loss">
                    {active.record[mode].losses}{' '}
                    {noun(active.record[mode].losses, 'поражение', 'поражения', 'поражений')}
                  </span>{' '}
                  · {percentage(active.record[mode])}
                </strong>
              </button>
              <button
                className="lh-step"
                disabled={active === list.at(-1)}
                aria-label="Следующий игрок"
                onClick={() => step(1)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m9 5 7 7-7 7" />
                </svg>
              </button>
            </div>
          </>
        ) : (
          <p className="lh-message">
            {!page.friends
              ? 'Добавьте друзей, чтобы сравнить результаты'
              : page.total || page.partial
                ? 'Пока нет подтверждённых результатов в этом режиме'
                : 'Общих игр пока нет'}
          </p>
        )}
        {page.partial && (
          <p className="fr-note">
            История неполная. Показываем только проверенные встречи.{' '}
            {page.moreArchive && (
              <button className="lh-link" disabled={busy} onClick={extend}>
                Загрузить старые протоколы
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}
function Person({
  p,
  partial,
  byDate = false,
}: {
  p: FriendPlayer;
  partial: boolean;
  byDate?: boolean;
}) {
  const note =
    p.status === 'PENDING_DEFERRED'
      ? 'Ждём входа игрока'
      : byDate && p.record.last
        ? date(p.record.last)
        : p.record.venue;
  return (
    <>
      <Avatar p={p} />
      <span className="fr-who">
        <b>{p.displayName}</b>
        <small>
          {gameCount(p.record.games, partial)}
          {note && ' · ' + note}
        </small>
      </span>
    </>
  );
}
type Action = 'add' | 'accept' | 'decline' | 'withdraw';
type Manage = {
  busy: boolean;
  run: (p: FriendPlayer, action: Action) => void;
  open: (x: Popup) => void;
};
function People({
  data,
  manage,
  tab,
  byDate,
}: {
  data: ReturnType<typeof useDirectory>;
  manage: Manage;
  tab: Tab | 'players';
  byDate: boolean;
}) {
  const { page } = data;
  return (
    <>
      {page?.items.map((p, i) => {
        const incoming = p.status === 'PENDING_INCOMING';
        const friend = p.status === 'FRIEND';
        const person = <Person p={p} partial={page.partial} byDate={byDate} />;
        return (
          <div key={p.userId}>
            {tab === 'requests' &&
              (i === 0 || (page.items[i - 1]?.status === 'PENDING_INCOMING' && !incoming)) && (
                <h3 className="fr-title">{incoming ? 'Входящие' : 'Исходящие'}</h3>
              )}
            <div className="fr-person">
              {friend ? (
                <button
                  className="fr-open"
                  onClick={() => manage.open({ kind: 'detail', player: p })}
                >
                  {person}
                </button>
              ) : (
                <a className="fr-open" href={'/profile/' + p.userId}>
                  {person}
                </a>
              )}
              {friend ? (
                <button
                  className="fr-mini"
                  aria-label={'Позвать в игру · ' + p.displayName}
                  onClick={() => manage.open({ kind: 'invite', player: p })}
                >
                  Позвать
                </button>
              ) : incoming ? (
                <>
                  <button
                    className="fr-mini"
                    disabled={manage.busy}
                    aria-label={'Принять · ' + p.displayName}
                    onClick={() => manage.run(p, 'accept')}
                  >
                    Принять
                  </button>
                  <button
                    className="fr-mini fr-decline"
                    disabled={manage.busy}
                    aria-label={'Отклонить · ' + p.displayName}
                    onClick={() => manage.run(p, 'decline')}
                  >
                    ×
                  </button>
                </>
              ) : p.status === 'NONE' ? (
                <button
                  className="fr-mini"
                  disabled={manage.busy}
                  aria-label={'Добавить · ' + p.displayName}
                  onClick={() => manage.run(p, 'add')}
                >
                  Добавить
                </button>
              ) : (
                <button
                  className="fr-mini"
                  disabled={manage.busy}
                  aria-label={'Отозвать · ' + p.displayName}
                  onClick={() => manage.run(p, 'withdraw')}
                >
                  Отозвать
                </button>
              )}
            </div>
          </div>
        );
      })}
      <Later data={data} />
    </>
  );
}
function Search({
  value,
  change,
  label,
}: {
  value: string;
  change: (s: string) => void;
  label: string;
}) {
  return (
    <label className="fr-search">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.7" cy="10.7" r="7" />
        <path d="m16 16 5 5" />
      </svg>
      <input
        type="search"
        maxLength={80}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
function Discover({ gateway, manage, revision }: Props & { manage: Manage; revision: number }) {
  const [text, set] = useState('');
  const enabled = text.trim().length >= 2;
  const data = useDirectory(
    gateway,
    { tab: 'players', sort: 'name', search: text.trim() },
    revision,
    enabled,
  );
  return (
    <>
      <Search value={text} change={set} label="Имя игрока" />
      {!enabled ? (
        <p>Введите минимум две буквы имени.</p>
      ) : data.page && !data.page.items.length ? (
        <p>Никого не нашли</p>
      ) : (
        <People data={data} tab="players" manage={manage} byDate={false} />
      )}
    </>
  );
}
function Match({ m }: { m: FriendMeeting }) {
  const verdict = (value: FriendMeeting['pair']) =>
    value === 'W' ? (
      <span className="fr-win">Победа</span>
    ) : value === 'L' ? (
      <span className="fr-loss">Поражение</span>
    ) : (
      'Без исхода'
    );
  return (
    <div className="fr-match">
      <div>
        <b>{{ pair: 'В паре', vs: 'Против', rotation: 'Смена пар', unknown: 'Встреча' }[m.role]}</b>
        <small>
          {date(m.date)}
          {m.venue && ' · ' + m.venue}
        </small>
      </div>
      <div>
        <b>
          {m.scores.map((s, i) => (
            <span key={i} title={s.partner ? 'В паре' : 'Против'}>
              {s.own}:{s.other}{' '}
            </span>
          ))}
        </b>
        <small>
          {m.role === 'rotation' ? (
            <>
              В паре · {verdict(m.pair)}
              <br />
              Против · {verdict(m.vs)}
            </>
          ) : !m.scores.length ? (
            'Нет подтверждённого счёта'
          ) : (
            verdict(m.pair ?? m.vs)
          )}
        </small>
      </div>
    </div>
  );
}
function Details({
  gateway,
  player,
  invite,
}: Props & { player: FriendPlayer; invite: () => void }) {
  const data = useDirectory(gateway, { friend: player.userId }, 0);
  const [all, show] = useState(false);
  const p = data.page?.items[0];
  if (!p || !data.page) return <Later data={data} />;
  const { history, partial } = data.page;
  return (
    <>
      <a className="fr-open" href={'/profile/' + p.userId}>
        <Avatar p={p} size={64} />
        <span className="fr-who">
          <b>{p.displayName}</b>
          <small>
            {[p.record.venue, p.levelLabel ? 'Уровень ' + p.levelLabel : null]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </span>
      </a>
      <button className="lh-action" onClick={invite}>
        Позвать в игру
      </button>
      {(['pair', 'vs'] as const).map((mode) => {
        const record = p.record[mode],
          n = record.wins + record.losses;
        return (
          <div key={mode} className="fr-split">
            <div className="lh-row">
              <b>{mode === 'pair' ? 'В паре' : 'Друг против друга'}</b>
              <small>{gameCount(n, partial)}</small>
            </div>
            <div className="fr-ratio">
              <i style={{ width: n ? percentage(record) : '0', background: 'var(--fr-win)' }} />
              <i style={{ width: n ? (100 * record.losses) / n + '%' : '0' }} />
            </div>
            <div className="lh-row">
              <small>
                {n ? (
                  <>
                    <span className="fr-win">
                      {record.wins} {noun(record.wins, 'победа', 'победы', 'побед')}
                    </span>{' '}
                    ·{' '}
                    <span className="fr-loss">
                      {record.losses} {noun(record.losses, 'поражение', 'поражения', 'поражений')}
                    </span>
                  </>
                ) : (
                  'Нет решённых исходов'
                )}
              </small>
              <b>{percentage(record)}</b>
            </div>
          </div>
        );
      })}
      {partial && <p>Показана только подтверждённая часть истории.</p>}
      <h3 className="fr-title">{all ? 'Все встречи' : 'Последние встречи'}</h3>
      {!history.length && <p>{partial ? 'Встречи пока не подтверждены' : 'Встреч пока нет'}</p>}
      {history.slice(0, all ? undefined : 3).map((m) => (
        <Match key={m.id} m={m} />
      ))}
      {all ? (
        <Later data={data} />
      ) : (
        history.length > 3 && (
          <button className="fr-all" aria-label="Показать все встречи" onClick={() => show(true)}>
            Показать все встречи ({p.record.games})
          </button>
        )
      )}
    </>
  );
}
function Invite({ gateway, player }: Props & { player: FriendPlayer }) {
  const [items, set] = useState<FriendGameList>();
  const [selected, choose] = useState<string>();
  const [revision, refresh] = useState(0);
  const [busy, working] = useState(false);
  const [error, fail] = useState('');
  const pending = useRef(false);
  useEffect(() => {
    let active = true;
    void gateway.getFriendGames!(player.userId).then(
      (rows) => {
        if (active) set(rows);
      },
      () => {
        if (active) fail('Не удалось получить игры.');
      },
    );
    return () => {
      active = false;
    };
  }, [gateway, player, revision]);
  const choice = items?.find((i) => i.id === selected);
  async function submit() {
    if (!choice || pending.current || !gateway.actOnFriend) return;
    working(true);
    pending.current = true;
    fail('');
    try {
      await gateway.actOnFriend({
        recipient: player.userId,
        id: choice.id,
        action: choice.status === 'SENT' ? 'REVOKE' : 'SEND',
      });
    } catch {
      fail('Действие не подтверждено. Проверьте текущий статус игры.');
    } finally {
      pending.current = false;
      working(false);
      set(undefined);
      choose(undefined);
      refresh((n) => n + 1);
    }
  }
  return (
    <>
      <div className="fr-open">
        <Avatar p={player} />
        <b>{player.displayName}</b>
      </div>
      <h3 className="fr-title">Мои ближайшие игры</h3>
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            className="lh-link"
            onClick={() => {
              fail('');
              refresh((n) => n + 1);
            }}
          >
            Обновить
          </button>
        </p>
      )}
      {!items && !error && <RallyLine label="Ищем подходящие игры" />}
      {items?.length === 0 && (
        <p>
          Нет доступных приглашений. Нужна ваша открытая игра со свободным местом, которая подходит
          другу по уровню и доступу. У друга должны быть включены уведомления об играх в приложении.
        </p>
      )}
      {items?.map((item) => (
        <button
          className="fr-option"
          key={item.id}
          aria-pressed={item === choice}
          disabled={busy || item.status === 'REVOKED'}
          onClick={() => choose(item.id)}
        >
          <span>
            <b>{item.title}</b>
            <small>{date(item.startsAt, true)} мск</small>
          </span>
          <span>
            {item.status === 'SENT'
              ? 'Позвали'
              : item.status === 'REVOKED'
                ? 'Отозвано'
                : choice === item
                  ? '✓'
                  : '○'}
          </span>
        </button>
      ))}
      {choice && (
        <>
          <p>
            {choice.status === 'SENT' ? 'Отозвать приглашение' : 'Позвать'} · {player.displayName} ·{' '}
            {choice.title} · {date(choice.startsAt, true)} мск?
          </p>
          <button className="lh-action" disabled={busy} onClick={() => void submit()}>
            {choice.status === 'SENT' ? 'Отозвать приглашение' : 'Отправить приглашение'}
          </button>
        </>
      )}
      <p className="fr-note">
        Друг сам решит, записываться ли на игру. Приглашение не занимает место и не требует оплаты.
      </p>
    </>
  );
}

export function ProfileFriendsPage({ gateway }: Props) {
  const [tab, select] = useState<Tab>('friends');
  const [sort, order] = useState<Sort>('games');
  const [search, find] = useState('');
  const [popup, show] = useState<Popup>();
  const [revision, refresh] = useState(0);
  const [busy, working] = useState(false);
  const [message, notify] = useState('');
  const pending = useRef(false);
  const data = useDirectory(
    gateway,
    {
      tab,
      sort: tab === 'friends' ? sort : 'date',
      ...(search.trim() ? { search: search.trim() } : {}),
    },
    revision,
  );
  const summary = data.summary;
  useEffect(() => {
    const back = () => show(undefined);
    const updated = () => {
      if (!document.hidden && !pending.current) refresh((x) => x + 1);
    };
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) updated();
    };
    window.addEventListener('popstate', back);
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', updated);
    return () => {
      window.removeEventListener('popstate', back);
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', updated);
    };
  }, []);
  function open(item: Popup) {
    notify('');
    if (!popup) window.history.pushState({ friendSheet: true }, '');
    show(item);
  }
  function close() {
    if ((window.history.state as { friendSheet?: boolean } | null)?.friendSheet)
      window.history.back();
    show(undefined);
  }
  async function run(p: FriendPlayer, action: Action) {
    if (pending.current) return;
    pending.current = true;
    working(true);
    notify('');
    try {
      if (action === 'withdraw') {
        if (!p.requestId) throw new Error('STALE_REQUEST');
        const result = await gateway.actOnFriend!({
          recipient: p.userId,
          action: 'WITHDRAW',
          id: p.requestId,
        });
        if (result.status !== 'WITHDRAWN') throw new Error('STALE_REQUEST');
        notify('Заявка отозвана');
      } else {
        if (action !== 'add' && !p.requestId) throw new Error('STALE_REQUEST');
        const result =
          action === 'add'
            ? await gateway.addProfileFriend(p.userId)
            : action === 'accept'
              ? await gateway.acceptProfileFriendRequest(p.requestId!)
              : await gateway.declineProfileFriendRequest(p.requestId!);
        notify(
          {
            FRIEND: 'Теперь вы друзья',
            PENDING_OUTGOING: 'Заявка отправлена',
            PENDING_INCOMING: 'У вас есть входящая заявка',
            PENDING_DEFERRED: 'Заявка будет доставлена, когда игрок войдёт в ЛК',
            NONE: action === 'decline' ? 'Заявка отклонена' : 'Заявка больше не активна',
          }[result.status],
        );
      }
    } catch {
      notify('Не удалось подтвердить действие. Проверьте список и повторите попытку.');
    } finally {
      pending.current = false;
      working(false);
      refresh((x) => x + 1);
    }
  }
  const manage = { busy, open, run: (p: FriendPlayer, action: Action) => void run(p, action) };
  const notice = message && (
    <p role="status" className="fr-note">
      {message}
    </p>
  );
  if (!summary && !data.failed)
    return <RallyPage id="friends-loading" label="Загружаем друзей" variant="profile" />;
  return (
    <main className="level-history pg-page fr-page">
      <nav className="lh-nav">
        <a href="/profile" aria-label="Назад в профиль">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M21 12H3m7-7-7 7 7 7" />
          </svg>
        </a>
        <h1>Друзья</h1>
        <button
          className="lh-icon lh-share"
          aria-label="Добавить друга"
          aria-haspopup="dialog"
          onClick={() => open({ kind: 'players' })}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="9" cy="7" r="3.8" />
            <path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M19 6v6m-3-3h6" />
          </svg>
          <span className="lh-desktop">Добавить друга</span>
        </button>
      </nav>
      {!summary ? (
        <Later data={data} />
      ) : (
        <div className="lh-layout">
          <Stats page={summary} open={open} extend={data.extend} busy={data.busy} />
          <section className="lh-panel fr-list" aria-label="Друзья и заявки">
            <div role="group" aria-label="Списки игроков" className="lh-switch fr-tabs">
              {(Object.keys(tabs) as Tab[]).map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  onClick={() => {
                    select(t);
                    find('');
                    notify('');
                  }}
                >
                  {tabs[t]}
                  {t === 'requests' && summary.incoming > 0 && <b>{summary.incoming}</b>}
                </button>
              ))}
            </div>
            <div className="fr-tools">
              <Search
                value={search}
                change={find}
                label={tab === 'friends' ? 'Поиск по друзьям' : 'Имя или клуб'}
              />
              {tab === 'friends' && (
                <button
                  className="fr-order"
                  aria-label="Сортировка"
                  onClick={() => open({ kind: 'sort' })}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 5h18M3 12h12M3 19h7" />
                  </svg>
                  <span>{orders[sort]}</span>
                </button>
              )}
            </div>
            {tab === 'recent' && (
              <p className="fr-note">Игроки из ваших матчей, которых пока нет в друзьях.</p>
            )}
            {!popup && notice}
            <People
              data={data}
              manage={manage}
              tab={tab}
              byDate={tab === 'recent' || (tab === 'friends' && sort === 'date')}
            />
            {data.page && !data.page.items.length && (
              <div className="lh-message">
                {search ? (
                  <>
                    <p>Никого не нашли</p>
                    <button className="lh-link" onClick={() => find('')}>
                      Сбросить поиск
                    </button>
                  </>
                ) : tab === 'friends' ? (
                  <>
                    <p>Добавьте первого друга</p>
                    <button className="lh-link" onClick={() => open({ kind: 'players' })}>
                      Найти игрока
                    </button>
                  </>
                ) : tab === 'requests' ? (
                  'Заявок пока нет'
                ) : (
                  'Нет доступных игроков'
                )}
              </div>
            )}
          </section>
        </div>
      )}
      {popup && (
        <HistorySheet
          key={popup.kind}
          close={close}
          sheet={{
            title: {
              info: 'Общие игры',
              sort: 'Сортировка',
              players: 'Добавить друга',
              detail: 'Общие игры',
              invite: 'Позвать в игру',
            }[popup.kind],
            content:
              popup.kind === 'info' ? (
                <>
                  <p>
                    Завершённая игра с несколькими друзьями засчитывается один раз. В личной истории
                    учитываем и матчи до начала дружбы.
                  </p>
                  <p>
                    График показывает до пяти друзей с наибольшим числом подтверждённых встреч, где
                    определён победитель. Процент побед считаем только по этим исходам.
                  </p>
                  <p>
                    При смене пар считаем выигранные сеты в каждой роли отдельно. Один матч может
                    попасть в оба режима. Ничья по сетам остаётся без исхода.
                  </p>
                </>
              ) : popup.kind === 'sort' ? (
                <>
                  {(Object.keys(orders) as Sort[]).map((k) => (
                    <button
                      key={k}
                      className="fr-option"
                      aria-pressed={sort === k}
                      onClick={() => {
                        order(k);
                        close();
                      }}
                    >
                      <span>
                        <b>{orders[k]}</b>
                        <small>
                          {
                            {
                              games: 'Больше общих игр',
                              date: 'Сначала недавние встречи',
                              name: 'По алфавиту',
                            }[k]
                          }
                        </small>
                      </span>
                      {sort === k && '✓'}
                    </button>
                  ))}
                </>
              ) : popup.kind === 'players' ? (
                <>
                  {notice}
                  <Discover gateway={gateway} manage={manage} revision={revision} />
                </>
              ) : popup.kind === 'detail' ? (
                <Details
                  player={popup.player}
                  gateway={gateway}
                  invite={() => open({ kind: 'invite', player: popup.player })}
                />
              ) : popup.kind === 'invite' ? (
                <Invite player={popup.player} gateway={gateway} />
              ) : null,
          }}
        />
      )}
    </main>
  );
}
