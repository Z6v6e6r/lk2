import { useLayoutEffect, useRef, useState } from 'react';
import { belongs, type OpenGame, type OpenGamePreview, type PersonalOrder } from './open-game.js';
export type Review = { game: OpenGame; preview: OpenGamePreview };
type Documents = Awaited<ReturnType<NonNullable<OpenGamePreview['cancelledDocuments']>>>;

export function CancelledDocuments({ review, order }: { review: Review; order: PersonalOrder }) {
  const { game, preview } = review;
  const [opened, setOpened] = useState(false);
  const [reply, setDocs] = useState<{ data: Documents; owner: Review } | 'failed'>();
  const docs =
    reply === 'failed'
      ? reply
      : reply?.owner.preview === preview && reply.owner.game === game
        ? reply.data
        : undefined;
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!opened) return;
    let disposed = false;
    let timer: number | undefined;
    let deadline: number | undefined;
    function fail() {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      setDocs('failed');
    }
    function verify() {
      if (document.hidden || !belongs(game.mine.access, preview.active()))
        throw Error('ORDER_SCOPE');
    }
    async function load() {
      verify();
      const result = await preview.cancelledDocuments?.(game.gameId, order.orderId);
      if (disposed) return;
      verify();
      if (
        !result ||
        !(Date.now() < result.expires) ||
        result.order.orderId !== order.orderId ||
        result.order.orderVersion !== order.orderVersion ||
        JSON.stringify(result.order.documentIds) !== JSON.stringify(order.documentIds)
      )
        return fail();
      const verified = result;
      setDocs({ data: verified, owner: { preview, game } });
      async function check() {
        if (disposed) return;
        verify();
        if (!(await verified.recheck())) return fail();
        if (disposed) return;
        verify();
        schedule();
      }
      function schedule() {
        window.clearTimeout(deadline);
        deadline = window.setTimeout(fail, Math.min(2500, verified.expires - Date.now()));
        timer = window.setTimeout(() => void check().catch(fail), 1000);
      }
      schedule();
    }
    deadline = window.setTimeout(fail, 5000);
    void load().catch(fail);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [opened, preview, game, order]);
  if (!preview.cancelledDocuments) return <p>Для сверки заказа обновите список игр.</p>;
  return (
    <>
      <button
        type="button"
        className="og-alt"
        aria-expanded={opened}
        ref={trigger}
        onClick={() => {
          setDocs(undefined);
          setOpened(!opened);
        }}
      >
        Заказ и чеки · {order.documentIds.length}
      </button>
      {opened && (
        <div className="og-documents">
          {!docs ? (
            <p role="status">Сверяем заказ…</p>
          ) : docs === 'failed' ? (
            <p role="alert">Не удалось сверить заказ. Обновите список игр.</p>
          ) : (
            <>
              <p role="status">Заказ № {docs.order.orderId}</p>
              <p>Места · {docs.order.seats.join(', ')}</p>
              {docs.order.documentIds.length === 0 ? (
                <p>Документов пока нет.</p>
              ) : (
                <>
                  <p>Номера документов для обращения в поддержку</p>
                  {docs.order.documentIds.map((id) => (
                    <p className="og-reference" key={id}>
                      Документ № {id}
                    </p>
                  ))}
                </>
              )}
            </>
          )}
          <button
            type="button"
            className="og-alt"
            onClick={() => {
              setDocs(undefined);
              setOpened(false);
              trigger.current?.focus();
            }}
          >
            К заказам
          </button>
        </div>
      )}
    </>
  );
}
