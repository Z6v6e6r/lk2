import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { saleTime } from '../game-sales/order-status.js';
import type { OrderNotice, OriginalOrder } from './order-notice.js';
import {
  belongs,
  checkedFeed,
  command,
  type Access,
  type OpenGameCommand,
  type OpenGameFeed,
  type OpenGamePreview,
} from './open-game.js';

// Only a bit under an opaque command UUID survives an interrupted navigation.
// No orders, participants, contact references, URLs or amounts are persisted.
// Repeating a read is safe. Only the server can reissue a consumed capability.
const marker = (id: string) => 'lk2-test-open-v2.' + id;
export function alreadySent(id: string) {
  try {
    return sessionStorage.getItem(marker(id)) !== null;
  } catch {
    return true;
  }
}
function active(read: () => Access | null) {
  try {
    return read();
  } catch {
    return null;
  }
}
type View =
  | {
      state:
        'loading' | 'unavailable' | 'expired' | 'sending' | 'checkingOrder' | 'unverifiedOrder';
    }
  | { state: 'order'; result: OriginalOrder; now: number }
  | { state: 'ready'; feed: OpenGameFeed; now: number; revision: number };

export function useOpenGames(preview: OpenGamePreview) {
  const [view, setView] = useState<View>({ state: 'loading' });
  const sequence = useRef(0);
  const [notice, setNotice] = useState<{ event: OrderNotice; access: Access; until: number }>();
  const refresh = useCallback(async () => {
    const revision = ++sequence.current;
    setNotice(undefined);
    setView({ state: 'loading' });
    try {
      const session = preview.active();
      if (!session) throw Error('NO_GRANT');
      const data = await preview.read();
      if (sequence.current !== revision) return;
      const now = Date.now();
      if (!belongs(session, preview.active())) throw Error('ACCESS_CHANGED');
      const feed = checkedFeed(data, session, now);
      setView({ state: 'ready', feed, now, revision });
    } catch {
      if (sequence.current === revision) setView({ state: 'unavailable' });
    }
  }, [preview]);

  useLayoutEffect(() => {
    function reload() {
      void refresh();
    }
    function invalidate() {
      ++sequence.current;
    }
    function hide() {
      invalidate();
      setView({ state: 'expired' });
    }
    function visibility() {
      if (document.hidden) hide();
      else reload();
    }
    const unsubscribe = preview.subscribe(reload);
    reload();
    const stopNotices = preview.subscribeOrderNotices?.((event, until) => {
      const access = preview.active();
      if (access && !document.hidden && Date.now() < saleTime(until))
        setNotice({ event, access: { ...access }, until: saleTime(until) });
    });
    window.addEventListener('pageshow', reload);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', visibility);
    const interval = window.setInterval(() => {
      const now = Date.now();
      const session = active(() => preview.active());
      const recipient = session && active(() => preview.orderNoticeActive?.() ?? null);
      setNotice((n) => (n && belongs(n.access, session) && now < n.until ? n : undefined));
      setView((v) => {
        if (
          v.state === 'order' &&
          (!belongs(v.result.access, session) ||
            !belongs(v.result.access, recipient) ||
            now < v.now ||
            !(now < saleTime(v.result.freshUntil)))
        )
          return { state: 'unverifiedOrder' };
        if (v.state === 'order') return { ...v, now };
        if (v.state !== 'ready') return v;
        if (!belongs(v.feed.access, session) || now < v.now || now >= saleTime(v.feed.freshUntil))
          return { state: 'expired' };
        return { ...v, now };
      });
    }, 1000);
    return () => {
      invalidate();
      stopNotices?.();
      unsubscribe();
      window.clearInterval(interval);
      window.removeEventListener('pageshow', reload);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [preview, refresh]);

  const shown = view.state === 'order' ? view.result : undefined;
  useLayoutEffect(() => {
    if (!shown) return;
    let disposed = false;
    let checking = false;
    async function checkDisplay() {
      if (checking) return;
      checking = true;
      let valid = false;
      try {
        valid = (await preview.recheckOrderNotice?.()) === true;
      } catch {
        // A missing scope or an uncertain day revision cannot authorize receipts.
      }
      if (!disposed && !valid) {
        setView((v) =>
          v.state === 'order' && v.result === shown ? { state: 'unverifiedOrder' } : v,
        );
      }
      checking = false;
    }
    const interval = window.setInterval(() => {
      void checkDisplay();
    }, 1000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [preview, shown]);

  async function send(accepted: OpenGameCommand) {
    if (view.state !== 'ready' || sequence.current !== view.revision) return;
    const revision = ++sequence.current;
    setView({ state: 'sending' });
    try {
      const now = Date.now();
      if (now < view.now || document.hidden) return;
      const data = checkedFeed(view.feed, preview.active(), now);
      const game = data.entries.find((g) => g.gameId === accepted.gameId);
      const current = game && command(game, accepted.intent, now);
      if (
        !current ||
        JSON.stringify(current) !== JSON.stringify(accepted) ||
        alreadySent(current.operationKey)
      )
        return;
      sessionStorage.setItem(marker(current.operationKey), '1');
      await preview.send(current);
    } catch {
      // Neither a transport error nor the return from a bank proves anything.
    } finally {
      if (revision === sequence.current) await refresh();
    }
  }
  async function openOrder() {
    if (
      !notice ||
      view.state !== 'ready' ||
      view.revision !== sequence.current ||
      !preview.openOrderNotice
    )
      return;
    const revision = ++sequence.current;
    setNotice(undefined);
    setView({ state: 'checkingOrder' });
    try {
      if (
        document.hidden ||
        !belongs(notice.access, preview.active()) ||
        !belongs(view.feed.access, notice.access) ||
        Date.now() >= notice.until ||
        Date.now() < view.now
      )
        throw Error('NOTICE_EXPIRED');
      const result = await preview.openOrderNotice(notice.event);
      if (sequence.current !== revision) return;
      const now = Date.now();
      if (
        document.hidden ||
        !belongs(result.access, preview.active()) ||
        !belongs(result.access, preview.orderNoticeActive?.() ?? null) ||
        !belongs(result.access, notice.access) ||
        now >= saleTime(result.freshUntil) ||
        now >= notice.until
      )
        throw Error('NOTICE_EXPIRED');
      setView({ state: 'order', result, now });
    } catch {
      if (sequence.current === revision) setView({ state: 'unverifiedOrder' });
    }
  }
  const offered =
    notice &&
    view.state === 'ready' &&
    belongs(view.feed.access, notice.access) &&
    view.now < notice.until;
  return {
    view,
    refresh,
    send,
    openOrder: offered ? openOrder : undefined,
    dismiss: () => setNotice(undefined),
  };
}
