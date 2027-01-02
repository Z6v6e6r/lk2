import { useEffect, useRef, type ReactNode } from 'react';
type Sheet = { title: string; content: ReactNode };
export function ProfileHistorySheet({ sheet, close }: { sheet: Sheet; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => {
      if (dialog.open) dialog.close?.();
    };
  }, []);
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
