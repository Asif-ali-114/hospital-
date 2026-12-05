import { X, AlertTriangle } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useId, useRef } from 'react';
import Button from './Button';

export function Modal({ open, onClose, title, children, footer, size = 'md' }) {
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  const dialogRef = useRef(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    const appRoot = document.getElementById('root');
    const wasInert = appRoot?.inert;
    const previousFocus = document.activeElement;
    const onKey = (e) => e.key === 'Escape' && onCloseRef.current?.();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    if (appRoot) appRoot.inert = true;
    dialogRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      if (appRoot) appRoot.inert = wasInert;
      previousFocus?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  const widths = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };

  return createPortal(
    <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        className="absolute inset-0 cursor-default bg-black/40"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : 'Confirmation dialog'}
        tabIndex={-1}
        ref={dialogRef}
        className={`relative z-[2001] flex max-h-[90vh] w-full flex-col rounded-2xl bg-white shadow-xl ${widths[size]}`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-lifeline-border px-5 py-4 sm:px-6">
          <h3 id={titleId} className="text-lg font-bold text-lifeline-ink">{title}</h3>
          <button type="button" aria-label="Close dialog" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X size={20} />
          </button>
        </div>
        <div className="px-5 sm:px-6 py-5 overflow-y-auto">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-lifeline-border px-5 py-4 sm:px-6">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ open, onClose, onConfirm, title = 'Are you sure?', description, confirmLabel = 'Confirm', variant = 'danger', loading = false }) {
  return (
    <Modal open={open} onClose={onClose} title="" size="sm" footer={
      <>
        <Button variant="outline" onClick={onClose} disabled={loading}>Cancel</Button>
        <Button variant={variant} onClick={onConfirm} loading={loading}>{confirmLabel}</Button>
      </>
    }>
      <div className="flex gap-3">
        <div className="w-10 h-10 rounded-full bg-red-50 flex items-center justify-center shrink-0">
          <AlertTriangle size={20} className="text-lifeline-red" />
        </div>
        <div>
          <p className="font-bold text-lifeline-ink">{title}</p>
          {description && <p className="text-sm text-lifeline-sub mt-1">{description}</p>}
        </div>
      </div>
    </Modal>
  );
}
