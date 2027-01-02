import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
export type Sheet = { title: string; content: ReactNode };
export function HistorySheet({ sheet, close }: { sheet: Sheet; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => {
      if (dialog.open) dialog.close?.();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const panel = ref.current!;
    panel.scrollTop = 0;
    panel.querySelector('button')?.focus({ preventScroll: true });
  }, [sheet.title]);
  return (
    <dialog
      ref={ref}
      className="lh-dialog"
      aria-label={sheet.title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="lh-sheet">
        <div className="lh-row">
          <h2>{sheet.title}</h2>
          <button type="button" className="lh-step" onClick={close} aria-label="Закрыть">
            ×
          </button>
        </div>
        {sheet.content}
      </div>
    </dialog>
  );
}

export function SummaryText({ text }: { text: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Скопировано');
    } catch {
      setStatus('Выделите и скопируйте текст выше.');
    }
  }
  return (
    <>
      <p>{text}</p>
      <button
        className="lh-action"
        type="button"
        onClick={() => {
          void copy();
        }}
      >
        Скопировать текст
      </button>
      <p role="status">{status}</p>
    </>
  );
}
