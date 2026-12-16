import { useId, useRef, useEffect } from 'react';

export function GiftCheckoutDialog(props: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);

  function openCheckout(): void {
    dialog.current?.showModal?.();
  }

  useEffect(() => {
    openCheckout();
  }, []);

  return (
    <>
      <button type="button" className="gift-sale-open-checkout" onClick={openCheckout}>
        Открыть оформление
      </button>
      <dialog ref={dialog} className="gift-sale-dialog" aria-labelledby={titleId}>
        <header className="gift-sale-dialog-header">
          <h1 id={titleId}>Подарочный сертификат</h1>
          <button
            type="button"
            aria-label="Закрыть оформление"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </header>
        {props.children}
      </dialog>
    </>
  );
}
