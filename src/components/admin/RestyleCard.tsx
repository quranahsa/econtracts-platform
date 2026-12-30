"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, Paintbrush } from "lucide-react";
import { loadRestyle, restyleContract, type RestyleItem } from "@/lib/admin-actions";
import { useAdmin } from "./AdminShell";
import { confirmDialog } from "./confirm";
import { toast } from "./toast";

/** زر واحد يطبّق الكليشة والتنسيق الحاليين على العقود الموقّعة بشكل سابق. لا يظهر إن لم يوجد منها شيء */
export default function RestyleCard({ onDone, refresh }: { onDone?: () => void; refresh?: unknown }) {
  const { settings, can } = useAdmin();
  const [items, setItems] = useState<RestyleItem[]>([]);
  const [unsupported, setUnsupported] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const stop = useRef(false);
  const allowed = can("archive.edit") && can("requests.decide");

  const load = useCallback(async () => {
    if (!allowed) return;
    try {
      const r = await loadRestyle();
      setItems(r.items);
      setUnsupported(r.unsupported);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }, [allowed]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, refresh]);

  const changedText = items.filter((i) => i.text_changed).length;

  const run = async () => {
    const ok = await confirmDialog({
      title: `تحديث شكل ${items.length} عقد موقّع`,
      message: (
        <>
          يُعاد إصدار ملفات هذه العقود بالكليشة والتنسيق الحاليين. لا يتغير نص ما وقّعه الموظف ولا التواقيع وتواريخها، وتبقى نسخة كل عقد قبل التحديث محفوظة.
          <br />
          لا تُرسل أي رسائل للموظفين. أبقِ الصفحة مفتوحة حتى ينتهي التحديث.
        </>
      ),
      confirmText: "تحديث الكل",
    });
    if (!ok) return;
    stop.current = false;
    setFailed([]);
    const errors: string[] = [];
    let done = 0;
    for (const [i, c] of items.entries()) {
      if (stop.current) break;
      setProgress(i + 1);
      try {
        await restyleContract(settings, c.id);
        done++;
      } catch (e) {
        errors.push(`${c.name}: ${(e as Error).message}`);
      }
    }
    setProgress(null);
    setFailed(errors);
    if (done) toast(`تم تحديث شكل ${done} عقد`);
    await load();
    onDone?.();
  };

  if (!allowed || (!items.length && !failed.length)) return null;
  return (
    <div className="card mb-4 space-y-3 p-4" data-restyle>
      <div className="flex flex-wrap items-center gap-3">
        <Paintbrush className="size-5 shrink-0 text-brand-600" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold text-gray-900">{items.length} عقد موقّع بشكل سابق</p>
          <p className="text-xs leading-5 text-gray-500">
            طبّق عليها الكليشة والتنسيق الحاليين مع بقاء النص الموقّع والتواقيع كما هي.
            {changedText > 0 && <> عُدّل نص القالب بعد توقيع {changedText} منها، فيتحدث شكلها فقط.</>}
            {unsupported > 0 && <> ولا يشمل {unsupported} عقداً من ملف PDF أو حُذف قالبه.</>}
          </p>
        </div>
        {progress === null ? (
          <button className="btn-primary" onClick={run} disabled={!items.length}>
            تحديث شكل كل العقود الموقّعة
          </button>
        ) : (
          <div className="flex items-center gap-2 text-sm text-gray-700">
            <Loader2 className="size-4 animate-spin" /> {progress} من {items.length}
            <button className="btn-outline px-2.5 py-1.5 text-xs" onClick={() => (stop.current = true)}>
              إيقاف
            </button>
          </div>
        )}
      </div>
      {failed.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <ul className="max-h-40 flex-1 space-y-1 overflow-auto">
            {failed.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
