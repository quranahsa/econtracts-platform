"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, HelpCircle, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ConfirmOptions {
  title: string;
  message?: React.ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** إجراء خطِر (حذف) يظهر باللون الأحمر */
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

let open: ((p: Pending) => void) | null = null;

/** نافذة تأكيد قبل التعديل أو الحذف. تُرجع true عند الموافقة. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!open) return resolve(window.confirm(opts.title));
    open({ ...opts, resolve });
  });
}

export function ConfirmHost() {
  const [p, setP] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    open = (x) => {
      setBusy(false);
      setP(x);
    };
    return () => {
      open = null;
    };
  }, []);
  const close = (ok: boolean) => {
    if (!p) return;
    if (ok) setBusy(true);
    p.resolve(ok);
    setP(null);
  };
  useEffect(() => {
    if (!p) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!p) return null;
  const Icon = p.danger ? AlertTriangle : HelpCircle;
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={() => close(false)}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={p.message ? "confirm-message" : undefined}
        className="w-full rounded-t-2xl bg-white p-5 shadow-xl sm:max-w-sm sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-full", p.danger ? "bg-red-50 text-red-600" : "bg-brand-50 text-brand-600")}>
            <Icon className="size-5" />
          </span>
          <div className="min-w-0">
            <h3 id="confirm-title" className="font-bold text-gray-900">{p.title}</h3>
            {p.message && <div id="confirm-message" className="mt-1 text-sm leading-6 text-gray-600">{p.message}</div>}
          </div>
        </div>
        <div className="mt-5 flex gap-2">
          <button
            autoFocus
            className={cn("flex-1 py-2.5", p.danger ? "btn bg-red-600 text-white hover:bg-red-700" : "btn-primary")}
            onClick={() => close(true)}
            disabled={busy}
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            {p.confirmText ?? (p.danger ? "نعم، احذف" : "نعم، احفظ التعديل")}
          </button>
          <button className="btn-outline flex-1 py-2.5" onClick={() => close(false)}>
            {p.cancelText ?? "إلغاء"}
          </button>
        </div>
      </div>
    </div>
  );
}
