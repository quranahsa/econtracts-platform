"use client";
import { useCallback, useEffect, useState } from "react";
import { DatabaseBackup, Download, Loader2 } from "lucide-react";
import { toast } from "./toast";
import { formatDateTime } from "@/lib/utils";

interface Backup {
  name: string;
  size: number;
  created_at: string;
  url: string;
}

interface FileStatus {
  total: number;
  database: number;
  bucket: number | null;
  missing: number;
}

/** بطاقة النسخ الاحتياطية (صفحة الإعدادات) */
export default function BackupsCard() {
  const [list, setList] = useState<Backup[] | null>(null);
  const [last, setLast] = useState<{ status: string; last_error: string | null; created_at?: string } | null>(null);
  const [files, setFiles] = useState<FileStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/backups", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setList(j.backups);
      setLast(j.last_job);
      setFiles(j.contract_files ?? null);
    } catch (e) {
      setList([]);
      toast("تعذر تحميل النسخ الاحتياطية: " + (e as Error).message, "error");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const runNow = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/admin/backups", { method: "POST" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
      toast("بدأت النسخة الاحتياطية، ستظهر هنا خلال دقيقة", "success");
      setLast(null);
      // تحديث القائمة عدة مرات حتى تظهر النسخة الجديدة
      [5_000, 15_000, 35_000, 70_000].forEach((ms) => setTimeout(() => void load(), ms));
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card mb-4 space-y-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold">
          <DatabaseBackup className="size-5 text-brand-600" /> النسخ الاحتياطية
        </h2>
        <button className="btn-outline px-3 py-1.5 text-xs" onClick={runNow} disabled={busy}>
          {busy && <Loader2 className="size-3.5 animate-spin" />} نسخة احتياطية الآن
        </button>
      </div>
      <p className="text-xs text-gray-500">
        نسخة من بيانات المنصة تلقائياً كل يوم الساعة 3 فجراً، وتُحفظ آخر 14 يوماً. ملفات العقود (PDF والصور) لا تدخل فيها، ولها نسخة مستقلة هنا.
      </p>
      {files && (
        <div className="space-y-2 rounded-lg border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">ملفات العقود: {files.total}</span>
            {files.total > 0 && (
              <a className="btn-outline px-3 py-1.5 text-xs" href="/api/admin/backups/files">
                <Download className="size-3.5" /> تنزيل نسخة من ملفات العقود (ZIP)
              </a>
            )}
          </div>
          <p className="text-xs text-gray-500">
            داخل قاعدة البيانات: {files.database} · في مساحة التخزين: {files.bucket ?? "تعذر الفحص (المفتاح مرفوض)"}
          </p>
          {files.missing > 0 && (
            <p className="rounded-lg bg-red-50 p-2 text-xs text-red-700">
              {files.bucket === null ? "ملفات ليست في قاعدة البيانات وتعذر التحقق منها" : "ملفات مفقودة"}: {files.missing}
            </p>
          )}
          {files.bucket === null && files.database > 0 && (
            <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
              ملفات العقود محفوظة في مكان واحد فقط. نزّل نسخة منها واحفظها خارج المنصة، وكرر ذلك كلما وُقّعت عقود جديدة.
            </p>
          )}
        </div>
      )}
      {last?.status === "failed" && (
        <p className="rounded-lg bg-red-50 p-2 text-xs text-red-700">
          فشلت آخر محاولة
          {last.created_at ? ` (${new Date(last.created_at).toLocaleString("ar-SA-u-nu-latn", { dateStyle: "medium", timeStyle: "short" })})` : ""}:{" "}
          {last.last_error}. اضغط «نسخة احتياطية الآن» لإعادة المحاولة.
        </p>
      )}
      {list === null ? (
        <Loader2 className="size-4 animate-spin text-gray-400" />
      ) : list.length === 0 ? (
        <p className="text-sm text-gray-500">لا توجد نسخ بعد.</p>
      ) : (
        <ul className="max-h-60 divide-y overflow-auto rounded-lg border text-sm">
          {list.map((b) => (
            <li key={b.name} className="flex items-center justify-between gap-2 p-2.5">
              <span>
                {formatDateTime(b.created_at)} · <span className="text-gray-500">{(b.size / 1048576).toFixed(1)} MB</span>
              </span>
              <a className="btn-ghost px-2 py-1 text-xs" href={b.url}>
                <Download className="size-3.5" /> تنزيل
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
