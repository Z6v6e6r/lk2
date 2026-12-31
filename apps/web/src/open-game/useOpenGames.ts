import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { saleTime } from '../game-sales/order-status.js';
import {
  belongs,
  checkedFeed,
  command,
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
type View =
  | { state: 'loading' | 'unavailable' | 'expired' | 'sending' }
  | { state: 'ready'; feed: OpenGameFeed; now: number; revision: number };

export function useOpenGames(preview: OpenGamePreview) {
  const [view, setView] = useState<View>({ state: 'loading' });
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++sequence.current;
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
    window.addEventListener('pageshow', reload);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', visibility);
    const interval = window.setInterval(() => {
      const now = Date.now();
      const session = preview.active();
      setView((v) => {
        if (v.state !== 'ready') return v;
        if (!belongs(v.feed.access, session) || now < v.now || now >= saleTime(v.feed.freshUntil))
          return { state: 'expired' };
        return { ...v, now };
      });
    }, 1000);
    reload();
    return () => {
      invalidate();
      unsubscribe();
      window.clearInterval(interval);
      window.removeEventListener('pageshow', reload);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [preview, refresh]);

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
  return { view, refresh, send };
}
