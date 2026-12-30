"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, Download, Eye, FileText, GraduationCap, Loader2, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import Modal from "@/components/admin/Modal";
import { confirmDialog } from "@/components/admin/confirm";
import { toast } from "@/components/admin/toast";
import { fetchAll } from "@/lib/admin-actions";
import {
  BUCKET_LICENSE,
  LICENSE_FIELDS,
  LICENSE_FILES,
  LICENSE_SECTIONS,
  LICENSE_STATUS,
  licenseValue,
  type LicenseApplication,
  type LicenseField,
  type LicenseStatus,
} from "@/lib/license";
import { cn, displayPhone, formatDateTime, safeFileName, toLatinDigits } from "@/lib/utils";

const STATUSES = Object.keys(LICENSE_STATUS) as LicenseStatus[];

export default function LicensePage() {
  const { supabase, settings } = useAdmin();
  const [rows, setRows] = useState<LicenseApplication[] | null>(null);
  const [status, setStatus] = useState<LicenseStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const cc = settings.default_country_code;

  const load = useCallback(async () => {
    try {
      setRows(
        await fetchAll<LicenseApplication>((from, to) =>
          supabase
            .from("license_applications")
            .select("id,national_id,full_name,phone,gender,data,files,status,admin_note,created_at")
            .order("created_at", { ascending: false })
            .order("id")
            .range(from, to),
        ),
      );
    } catch (e) {
      toast((e as Error).message, "error");
      setRows((r) => r ?? []);
    }
  }, [supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const list = useMemo(() => {
    const s = toLatinDigits(search).trim();
    return (rows ?? []).filter(
      (r) =>
        (status === "all" || r.status === status) &&
        (!s || r.full_name.includes(s) || r.national_id.includes(s) || displayPhone(r.phone, cc).includes(s)),
    );
  }, [rows, status, search, cc]);

  const show = (f: LicenseField, r: LicenseApplication) => (f.key === "phone" ? displayPhone(r.phone, cc) : licenseValue(f, r.data));

  const exportExcel = async () => {
    setExporting(true);
    try {
      const XLSX = await import("xlsx");
      const ws = XLSX.utils.aoa_to_sheet([
        [...LICENSE_FIELDS.map((f) => f.label), "الحالة", "ملاحظة الإدارة", "تاريخ التقديم"],
        ...list.map((r) => [
          ...LICENSE_FIELDS.map((f) => show(f, r)),
          LICENSE_STATUS[r.status].label,
          r.admin_note ?? "",
          formatDateTime(r.created_at),
        ]),
      ]);
      ws["!cols"] = [...LICENSE_FIELDS.map((f) => ({ wch: f.type === "date" ? 34 : f.type === "name" || f.type === "email" ? 30 : 16 })), { wch: 14 }, { wch: 30 }, { wch: 22 }];
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(wb, ws, "طلبات الرخصة");
      XLSX.writeFile(wb, "طلبات الرخصة المهنية.xlsx");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setExporting(false);
    }
  };

  const copyLink = async () => {
    const url = `${window.location.origin}/license`;
    try {
      await navigator.clipboard.writeText(url);
      toast("تم نسخ رابط الاستمارة");
    } catch {
      toast(url, "info");
    }
  };

  const open = rows?.find((r) => r.id === openId);

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="الرخصة المهنية"
        subtitle="طلبات التقديم على الرخصة المهنية ومرفقاتها."
        actions={
          <>
            <button className="btn-outline" onClick={() => void copyLink()}>
              <Copy className="size-4" /> نسخ رابط الاستمارة
            </button>
            <button className="btn-outline" onClick={() => void load()} aria-label="تحديث القائمة">
              <RefreshCw className="size-4" />
            </button>
            <button className="btn-primary" onClick={() => void exportExcel()} disabled={!list.length || exporting}>
              {exporting ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} تصدير Excel
            </button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        {(["all", ...STATUSES] as const).map((k) => (
          <button
            key={k}
            onClick={() => setStatus(k)}
            className={cn("rounded-xl px-4 py-2 text-sm font-semibold", status === k ? "bg-brand-600 text-white" : "bg-white text-gray-600 ring-1 ring-gray-200")}
          >
            {k === "all" ? "الكل" : LICENSE_STATUS[k].label} ({(rows ?? []).filter((r) => k === "all" || r.status === k).length})
          </button>
        ))}
      </div>
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-gray-400" />
        <input className="input pr-9" placeholder="بحث بالاسم أو الهوية أو الجوال" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {!rows ? (
        <div className="flex justify-center p-10">
          <Loader2 className="size-6 animate-spin text-gray-400" />
        </div>
      ) : list.length ? (
        <div className="space-y-2">
          {list.map((r) => (
            <button key={r.id} onClick={() => setOpenId(r.id)} className="card flex w-full flex-wrap items-center gap-x-4 gap-y-2 p-4 text-right hover:border-brand-300">
              <span className="min-w-0 flex-1 basis-52">
                <span className="block font-bold text-gray-900">{r.full_name}</span>
                <span className="block text-xs text-gray-500">
                  الهوية <span className="tabular-nums">{r.national_id}</span> · <span dir="ltr">{displayPhone(r.phone, cc)}</span> · {formatDateTime(r.created_at)}
                </span>
              </span>
              <span className={cn("badge", LICENSE_STATUS[r.status].tone)}>{LICENSE_STATUS[r.status].label}</span>
              <Eye className="size-4 text-gray-400" />
            </button>
          ))}
        </div>
      ) : (
        <div className="card flex flex-col items-center gap-2 p-10 text-center text-sm text-gray-500">
          <GraduationCap className="size-8 text-gray-300" />
          {rows.length ? "لا توجد طلبات مطابقة" : "لا توجد طلبات بعد"}
        </div>
      )}
      {open && <Details key={open.id} row={open} show={(f) => show(f, open)} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}

function Details({
  row,
  show,
  onClose,
  onChanged,
}: {
  row: LicenseApplication;
  show: (f: LicenseField) => string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const { supabase, can } = useAdmin();
  const [status, setStatus] = useState(row.status);
  const [note, setNote] = useState(row.admin_note ?? "");
  const [busy, setBusy] = useState(false);

  const openFile = async (path: string, label: string, download: boolean) => {
    // النافذة تُفتح قبل الانتظار حتى لا يحجبها المتصفح
    const win = download ? null : window.open("about:blank", "_blank");
    const name = `${safeFileName(`${row.full_name} - ${label}`)}.${path.split(".").pop()}`;
    const { data, error } = await supabase.storage.from(BUCKET_LICENSE).createSignedUrl(path, 600, download ? { download: name } : undefined);
    if (error || !data) {
      win?.close();
      return toast("تعذر فتح الملف", "error");
    }
    if (win) win.location.href = data.signedUrl;
    else window.location.href = data.signedUrl;
  };

  const act = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, ...body }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? "حدث خطأ غير متوقع");
      toast(ok);
      onClose();
      await onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: "تأكيد حذف الطلب",
      message: (
        <>
          سيُحذف طلب <b>{row.full_name}</b> ومرفقاته نهائياً. لا يمكن التراجع عن هذا الإجراء.
        </>
      ),
      confirmText: "نعم، احذف",
      danger: true,
    });
    if (ok) await act({ action: "delete" }, "تم حذف الطلب");
  };

  return (
    <Modal title={row.full_name} onClose={onClose} wide>
      {LICENSE_SECTIONS.slice(1).map((s) => (
        <section key={s.title} className="mb-4">
          <h4 className="mb-2 rounded-lg bg-brand-50 px-3 py-1.5 text-sm font-bold text-brand-800">{s.title}</h4>
          <dl className="grid gap-x-4 gap-y-2 px-1 text-sm sm:grid-cols-2">
            {s.fields.map((f) => (
              <div key={f.key} className="flex gap-1.5">
                <dt className="shrink-0 text-gray-500">{f.label}:</dt>
                <dd className="min-w-0 break-words font-medium text-gray-900">
                  <bdi>{show(f)}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <h4 className="mb-2 rounded-lg bg-brand-50 px-3 py-1.5 text-sm font-bold text-brand-800">المرفقات</h4>
      <div className="mb-5 grid gap-2 sm:grid-cols-2">
        {LICENSE_FILES.map((f) => {
          const path = row.files[f.key];
          if (!path) return null;
          return (
            <div key={f.key} className="flex items-center gap-1 rounded-xl border border-gray-200 p-1.5">
              <button className="btn-ghost min-w-0 flex-1 justify-start px-2 py-1.5" onClick={() => void openFile(path, f.label, false)}>
                <FileText className="size-4 shrink-0 text-brand-600" /> <span className="truncate">{f.label}</span>
              </button>
              <button className="btn-ghost p-2" aria-label={`تنزيل ${f.label}`} onClick={() => void openFile(path, f.label, true)}>
                <Download className="size-4" />
              </button>
            </div>
          );
        })}
      </div>
      {can("license.manage") ? (
        <div className="space-y-3 border-t border-gray-100 pt-4">
          <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
            <div>
              <label className="label" htmlFor="lic-status">حالة الطلب</label>
              <select id="lic-status" className="input" value={status} onChange={(e) => setStatus(e.target.value as LicenseStatus)}>
                {STATUSES.map((k) => (
                  <option key={k} value={k}>
                    {LICENSE_STATUS[k].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="lic-note">ملاحظة داخلية (لا تصل للمتقدم)</label>
              <input id="lic-note" className="input" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <button className="btn-primary" disabled={busy} onClick={() => void act({ action: "update", status, admin_note: note }, "تم حفظ الطلب")}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} حفظ
            </button>
            <button className="btn-ghost text-red-600" disabled={busy} onClick={() => void remove()}>
              <Trash2 className="size-4" /> حذف الطلب
            </button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-gray-500">
          الحالة: {LICENSE_STATUS[row.status].label}
          {row.admin_note && ` · ${row.admin_note}`}
        </p>
      )}
    </Modal>
  );
}
