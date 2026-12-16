import { useId, useRef, useEffect } from 'react';

export function GiftCheckoutDialog(props: {
  readonly orderStatus?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly title?: string | undefined;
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
      <button
        type="button"
        className="gift-sale-open-checkout"
        onClick={() => {
          props.onOpenChange?.(true);
          openCheckout();
        }}
      >
        {props.orderStatus ? 'Открыть заказ' : 'Открыть оформление'}
      </button>
      <dialog
        onClose={() => props.onOpenChange?.(false)}
        ref={dialog}
        className="gift-sale-dialog"
        aria-labelledby={titleId}
      >
        <header className="gift-sale-dialog-header">
          <h1 id={titleId}>{props.title || 'Подарочный сертификат'}</h1>
          <button
            type="button"
            aria-label={props.orderStatus ? 'Закрыть заказ' : 'Закрыть оформление'}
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
