"use client";
import { useState } from "react";
import { CheckCircle2, DatabaseZap, Loader2 } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import { toast } from "@/components/admin/toast";
import { confirmDialog } from "@/components/admin/confirm";

const LABELS: Record<string, string> = {
  job_roles: "الوظائف",
  contract_templates: "قوالب العقود",
  app_settings: "الإعدادات",
  employees: "الموظفون",
  contracts: "العقود",
  edit_requests: "طلبات التعديل",
  whatsapp_logs: "سجل واتساب",
};

async function call(body: Record<string, unknown>) {
  const r = await fetch("/api/admin/migrate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  return { status: r.status, ...j };
}

/** صفحة نقل البيانات من Supabase (تُستخدم مرة واحدة عند الانتقال إلى CranL) */
export default function MigratePage() {
  const { reloadSettings } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [files, setFiles] = useState<{ done: number; total: number } | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [finished, setFinished] = useState(false);

  const run = async (force = false) => {
    setBusy(true);
    setFailed([]);
    setFinished(false);
    try {
      const t = await call({ step: "tables", force });
      if (t.needs_force) {
        setBusy(false);
        const ok = await confirmDialog({
          title: "استبدال البيانات الحالية؟",
          message: t.error + " هل تريد المتابعة؟",
          danger: true,
        });
        if (ok) return run(true);
        return;
      }
      if (t.error) throw new Error(t.error);
      setCounts(t.counts);
      const total = t.files as number;
      setFiles({ done: 0, total });
      const bad: string[] = [];
      let offset = 0;
      while (offset < total) {
        const f = await call({ step: "files", offset });
        if (f.error) throw new Error(f.error);
        bad.push(...(f.failed ?? []));
        offset = f.next;
        setFiles({ done: offset, total });
        if (f.done) break;
      }
      setFailed(bad);
      setFinished(true);
      await reloadSettings();
      toast(bad.length ? `اكتمل النقل مع ${bad.length} ملف لم يُنقل` : "اكتمل نقل البيانات والملفات", bad.length ? "error" : "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader title="نقل البيانات من Supabase" subtitle="خطوة لمرة واحدة لنقل الموظفين والعقود والملفات إلى CranL" />
      <section className="card space-y-4 p-5">
        <ol className="list-decimal space-y-1 ps-5 text-sm text-gray-600">
          <li>شغّل مشروع Supabase إن كان موقوفاً (Restore project).</li>
          <li>
            أضف مؤقتاً في متغيرات التطبيق على CranL: <code dir="ltr">SUPABASE_URL</code> و{" "}
            <code dir="ltr">SUPABASE_SERVICE_ROLE_KEY</code> ثم أعد النشر.
          </li>
          <li>اضغط الزر بالأسفل وانتظر حتى يكتمل نقل الملفات.</li>
          <li>بعد التأكد من البيانات احذف المتغيرين من CranL.</li>
        </ol>
        <button className="btn-primary" onClick={() => void run()} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <DatabaseZap className="size-4" />}
          بدء النقل
        </button>

        {counts && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {Object.entries(counts).map(([k, v]) => (
              <div key={k} className="rounded-lg bg-gray-50 p-3 text-sm">
                <div className="text-gray-500">{LABELS[k] ?? k}</div>
                <div className="text-lg font-bold">{v}</div>
              </div>
            ))}
          </div>
        )}
        {files && (
          <div className="text-sm">
            الملفات: {files.done} / {files.total}
            <div className="mt-1 h-2 overflow-hidden rounded bg-gray-100">
              <div
                className="h-full bg-brand-600 transition-[width]"
                style={{ width: `${files.total ? (files.done / files.total) * 100 : 100}%` }}
              />
            </div>
          </div>
        )}
        {finished && !failed.length && (
          <p className="flex items-center gap-2 text-sm font-medium text-green-700">
            <CheckCircle2 className="size-4" /> اكتمل النقل بنجاح
          </p>
        )}
        {failed.length > 0 && (
          <div className="rounded-lg bg-red-50 p-3 text-xs text-red-700" dir="ltr">
            {failed.map((f) => (
              <div key={f}>{f}</div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
