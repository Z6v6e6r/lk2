import { useEffect, useState } from 'react';
import type { AuthGateway, BotNotificationsView } from '../auth-gateway.js';
import { brandLogoUrl } from '../chats-ui/brand-logo.js';
import styles from './NotificationsUi.module.css';

export type BotGateway = Pick<AuthGateway, 'getBotNotifications' | 'updateBotNotifications'>;
const labels = { MAX: 'MAX', TELEGRAM: 'Telegram' };
export function BotNotifications({ gateway }: { gateway: BotGateway }) {
  const [view, setView] = useState<BotNotificationsView | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const read = gateway.getBotNotifications;
    if (!read) return;
    void read().then(
      (result) => {
        if (active) setView(result);
      },
      () => {
        if (active) setMessage('Не удалось проверить подключение ботов.');
      },
    );
    return () => {
      active = false;
    };
  }, [gateway, revision]);

  function refresh() {
    setMessage('');
    setView(null);
    setRevision((value) => value + 1);
  }
  async function toggle(channel: BotNotificationsView['channels'][number]) {
    if (busy || !gateway.updateBotNotifications) return;
    setBusy(channel.provider);
    setMessage('');
    try {
      const next = await gateway.updateBotNotifications({
        provider: channel.provider,
        enabled: !channel.enabled,
      });
      setView(next);
    } catch {
      setView(null);
      setMessage('Не удалось подтвердить изменение. Проверьте подключение.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={styles.bots} aria-label="Личные уведомления через ботов">
      <h2>Личные уведомления через ботов</h2>
      <p>Бот сообщит о новых событиях и пришлёт ссылку на эту ленту.</p>
      {!view && !message ? <p role="status">Проверяем подключение…</p> : null}
      {view?.channels.map((channel) => {
        const name = labels[channel.provider];
        const action = channel.enabled ? 'Отключить' : 'Подключить';
        return (
          <div key={channel.provider} className={styles.botRow}>
            <img alt="" src={brandLogoUrl(channel.provider)} width="30" height="30" />
            <div>
              <strong>{name}</strong>
              <p>
                {!channel.available
                  ? 'Доставка временно недоступна'
                  : !channel.linked
                    ? `Для привязки войдите в ЛК через ${name} с тем же номером телефона.`
                    : channel.enabled
                      ? 'Уведомления включены'
                      : 'Уведомления выключены'}
              </p>
            </div>
            {channel.enabled || (channel.linked && channel.available) ? (
              <button
                type="button"
                disabled={busy !== null}
                aria-label={`${action} уведомления в ${name}`}
                onClick={() => void toggle(channel)}
              >
                {busy === channel.provider ? 'Сохраняем…' : action}
              </button>
            ) : null}
          </div>
        );
      })}
      {message ? <p role="alert">{message}</p> : null}
      {message || view?.channels.some((channel) => channel.available && !channel.linked) ? (
        <button type="button" disabled={busy !== null} onClick={refresh}>
          {message ? 'Повторить' : 'Проверить привязку'}
        </button>
      ) : null}
    </section>
  );
}
