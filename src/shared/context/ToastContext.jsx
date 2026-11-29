import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, Info, X } from 'lucide-react';

const ToastContext = createContext(null);
let idCounter = 0;

const ICONS = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
};

const STYLES = {
  success: 'bg-white border-l-4 border-emerald-500 text-emerald-700',
  error: 'bg-white border-l-4 border-lifeline-red text-lifeline-red-dark',
  warning: 'bg-white border-l-4 border-amber-500 text-amber-700',
  info: 'bg-white border-l-4 border-slate-400 text-slate-700',
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const dismiss = useCallback((id) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const push = useCallback((message, type = 'info', duration = 4200, action = null) => {
    const id = ++idCounter;
    setToasts((t) => [...t, { id, message, type, action }]);
    if (duration) setTimeout(() => dismiss(id), duration);
    return id;
  }, [dismiss]);

  const toast = useMemo(() => ({
    success: (m) => push(m, 'success'),
    error: (m) => push(m, 'error'),
    warning: (m) => push(m, 'warning'),
    info: (m, action) => push(m, 'info', action?.duration ?? 4200, action),
  }), [push]);

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm">
        {toasts.map((t) => {
          const Icon = ICONS[t.type];
          return (
            <div key={t.id} className={`shadow-lg rounded-lg px-4 py-3 flex items-start gap-3 ${STYLES[t.type]} animate-[fadeIn_0.15s_ease-out]`}>
              <Icon size={18} className="mt-0.5 shrink-0" />
              <p className="text-sm font-medium flex-1 text-slate-800">{t.message}</p>
              {t.action && (
                <button
                  type="button"
                  onClick={() => {
                    dismiss(t.id);
                    t.action.onClick();
                  }}
                  className="shrink-0 rounded px-2 py-1 text-xs font-bold underline underline-offset-2 hover:bg-slate-100"
                >
                  {t.action.label}
                </button>
              )}
              <button onClick={() => dismiss(t.id)} className="text-slate-400 hover:text-slate-600">
                <X size={16} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
