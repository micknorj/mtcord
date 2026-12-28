import { useEffect, useRef } from "react";

export interface ConfirmDeleteDialogProps {
  count: number | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDeleteDialog({ count, onCancel, onConfirm }: ConfirmDeleteDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (count !== null && count > 0) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [count]);

  const label = count === 1 ? "message" : "messages";

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby="delete-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      {count !== null && count > 0 && (
        <>
          <h2 id="delete-title">
            Delete {count} {label}?
          </h2>
          <p className="warning">
            These messages will be permanently deleted from Discord. This action cannot be undone.
          </p>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn danger" onClick={onConfirm}>
              Delete {count} {label}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
