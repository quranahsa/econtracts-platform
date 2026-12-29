"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Radio,
  Search,
  Send,
  Users,
} from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import { toast } from "@/components/admin/toast";
import { confirmDialog } from "@/components/admin/confirm";
import { WhatsAppIcon } from "@/components/sign/SignFlow";
import {
  downloadSigned,
  openSigned,
  resendContract,
  sendReminder,
  signLink,
} from "@/lib/admin-actions";
import type { EmployeeStatusRow, JobRole } from "@/lib/types";
import { cn, displayPhone, formatDateTime } from "@/lib/utils";

type StatusFilter = "all" | "signed" | "pending" | "signed_complete" | "incomplete" | "self";

const PAGE_SIZE = 20;

interface TrackingResponse {
  rows: EmployeeStatusRow[];
  total: number;
  pending_with_phone: number;
  page: number;
  stats: { total: number; signed: number; by_role: Array<{ name: string; total: number; signed: number }> } | null;
  error?: string;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

export default function DashboardPage() {
  const { supabase, settings, can } = useAdmin();
  const [rows, setRows] = useState<EmployeeStatusRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [page, setPage] = useState(1);
  const [srvStats, setSrvStats] = useState<TrackingResponse["stats"]>(null);
  const [roles, setRoles] = useState<JobRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);
  const [q, setQ] = useState("");
  const [qDebounced, setQDebounced] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cc = settings.default_country_code;

  // البحث يُرسل للخادم بعد توقف الكتابة 350ms
  useEffect(() => {
    const t = setTimeout(() => setQDebounced(q), 350);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => setPage(1), [qDebounced, roleFilter, status]);

  const filterQs = useMemo(
    () => new URLSearchParams({ q: qDebounced, role: roleFilter, status }).toString(),
    [qDebounced, roleFilter, status],
  );

  // Pagination: 20 صفاً فقط في كل طلب، والإحصائيات تُحسب في قاعدة البيانات
  const load = useCallback(async () => {
    try {
      const data = await getJson<TrackingResponse>(`/api/admin/tracking?${filterQs}&page=${page}`);
      setRows(data.rows);
      setTotal(data.total);
      setPendingCount(data.pending_with_phone);
      if (data.stats) setSrvStats(data.stats);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [filterQs, page]);

  useEffect(() => {
    void supabase
      .from("job_roles")
      .select("id,name,sort_order")
      .order("sort_order")
      .then((r) => setRoles((r.data as JobRole[]) ?? []));
  }, [supabase]);

  useEffect(() => {
    void load();
    // تحديث لحظي: يُعاد التحميل فقط عند حدوث توقيع أو تعديل فعلي (فحص خفيف كل 15 ثانية)
    const schedule = () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => void load(), 600);
    };
    const ch = supabase
      .channel("tracking")
      .on("postgres_changes", { event: "*", schema: "public", table: "contracts" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "employees" }, schedule)
      .subscribe((s) => setLive(s === "SUBSCRIBED"));
    return () => {
      supabase.removeChannel(ch);
    };
  }, [supabase, load]);

  const stats = useMemo(() => {
    const t = srvStats?.total ?? 0;
    const signed = srvStats?.signed ?? 0;
    return { total: t, signed, pending: t - signed, pct: t ? Math.round((signed / t) * 100) : 0, byRole: srvStats?.by_role ?? [] };
  }, [srvStats]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const remind = async (r: EmployeeStatusRow) => {
    setBusy(r.id);
    try {
      const ch = await sendReminder(settings, r);
      toast(ch === "api" ? `تم إرسال التذكير إلى ${r.full_name}` : "تم فتح واتساب برسالة التذكير");
      void load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  // التذكير الجماعي يُرسل في الخلفية من الخادم (لا يلزم إبقاء الصفحة مفتوحة)
  const remindAll = async () => {
    if (!pendingCount) return;
    const ok0 = await confirmDialog({
      title: "تأكيد إرسال التذكير",
      message: `سيتم إرسال تذكير عبر بوابة واتساب إلى ${pendingCount} موظف في الخلفية (رسالة كل ثانية تقريباً).`,
      confirmText: "نعم، أرسل",
    });
    if (!ok0) return;
    setBulk({ done: 0, total: pendingCount });
    try {
      const r = await getJson<{ queued: number }>("/api/admin/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: qDebounced, role: roleFilter, status }),
      });
      toast(`تمت جدولة ${r.queued} تذكير، وستُرسل خلال ${Math.ceil(r.queued / 60)} دقيقة تقريباً`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBulk(null);
    }
  };

  const copyLink = async (r: EmployeeStatusRow) => {
    await navigator.clipboard.writeText(signLink(settings, r.invite_token));
    toast("تم نسخ رابط التوقيع الشخصي");
  };

  const exportExcel = async () => {
    setExporting(true);
    let all: EmployeeStatusRow[];
    try {
      all = (await getJson<{ rows: EmployeeStatusRow[] }>(`/api/admin/tracking?${filterQs}&export=1`)).rows;
    } catch (e) {
      setExporting(false);
      return toast((e as Error).message, "error");
    }
    const XLSX = await import("xlsx");
    const data = all.map((r) => ({
      الاسم: r.full_name,
      "رقم الهوية": r.national_id,
      "رقم الجوال": displayPhone(r.phone ?? "", cc),
      "البريد الإلكتروني": r.email ?? "",
      الوظيفة: r.role_name ?? "",
      الحالة: r.is_signed ? "تم التوقيع" : "بانتظار التوقيع",
      "البيانات الناقصة": r.missing?.join("، ") ?? "",
      التسجيل: r.source === "self" ? "ذاتي" : "من الإدارة",
      "تاريخ التوقيع": r.signed_at ? formatDateTime(r.signed_at) : "",
      "عدد التذكيرات": r.reminders_sent,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 30 }, { wch: 14 }, { wch: 14 }, { wch: 26 }, { wch: 16 }, { wch: 16 }, { wch: 34 }, { wch: 12 }, { wch: 22 }, { wch: 12 }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, "حالة التوقيع");
    XLSX.writeFile(wb, `حالة توقيع العقود - ${settings.contract_year}.xlsx`);
    setExporting(false);
  };

  return (
    <div>
      <PageHeader
        title="لوحة المتابعة"
        subtitle={`متابعة توقيع عقود عام ${settings.contract_year}`}
        actions={
          <>
            <span
              className={cn(
                "badge",
                live ? "bg-brand-50 text-brand-700" : "bg-gray-100 text-gray-500",
              )}
              title="التحديث اللحظي"
            >
              <Radio className={cn("size-3.5", live && "animate-pulse")} /> {live ? "مباشر" : "غير متصل"}
            </span>
            {can("report.view") && (
              <Link href="/admin/report" className="btn-outline">
                <FileText className="size-4" /> تقرير المعلمين
              </Link>
            )}
            {can("tracking.export") && (
              <button className="btn-outline" onClick={exportExcel} disabled={!total || exporting}>
                {exporting ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />} تصدير Excel
              </button>
            )}
          </>
        }
      />

      {/* الإحصائيات */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={Users} label="إجمالي المستهدفين" value={stats.total} tone="gray" />
        <StatCard icon={CheckCircle2} label="تم التوقيع" value={stats.signed} tone="green" />
        <StatCard icon={Clock} label="بانتظار التوقيع" value={stats.pending} tone="amber" />
        <div className="card p-4">
          <p className="text-xs font-medium text-gray-500">نسبة الإنجاز</p>
          <p className="mt-1 text-2xl font-bold text-brand-700">{stats.pct}%</p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100">
            <div className="h-full rounded-full bg-gradient-to-l from-brand-500 to-brand-700 transition-all" style={{ width: `${stats.pct}%` }} />
          </div>
        </div>
      </div>

      {stats.byRole.length > 0 && (
        <div className="card mt-3 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
          {stats.byRole.map((r) => {
            const pct = r.total ? Math.round((r.signed / r.total) * 100) : 0;
            return (
              <div key={r.name}>
                <div className="flex items-center justify-between text-sm">
                  <span className="font-semibold text-gray-700">{r.name}</span>
                  <span className="text-xs text-gray-500">
                    {r.signed} / {r.total}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-100">
                  <div className="h-full rounded-full bg-gold-500" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* الفلاتر */}
      <div className="card mt-4 p-3">
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-gray-400" />
            <input className="input pr-9" placeholder="بحث بالاسم أو الهوية أو الجوال أو البريد" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="input sm:w-44" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="all">كل الوظائف</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
            <option value="none">بدون وظيفة</option>
          </select>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-gray-100 p-1 text-sm sm:col-span-2 sm:grid-cols-3 lg:grid-cols-6">
            {(
              [
                ["all", "الكل"],
                ["signed", "وقّع"],
                ["pending", "لم يوقّع"],
                ["signed_complete", "موقّع وبياناته مكتملة"],
                ["incomplete", "بياناته ناقصة"],
                ["self", "مسجّل ذاتياً"],
              ] as Array<[StatusFilter, string]>
            ).map(([k, l]) => (
              <button
                key={k}
                onClick={() => setStatus(k)}
                className={cn("rounded-lg px-3 py-1.5 font-medium", status === k ? "bg-white shadow-sm text-gray-900" : "text-gray-500")}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
          <span>
            {total ? `عرض ${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} من ${total}` : "لا نتائج"}
            {total !== stats.total && ` (الإجمالي ${stats.total})`}
          </span>
          {can("messages.send") && settings.whatsapp_enabled && pendingCount > 0 && (
            <button className="btn-whatsapp px-3 py-1.5 text-xs" onClick={remindAll} disabled={Boolean(bulk)}>
              {bulk ? <Loader2 className="size-3.5 animate-spin" /> : <WhatsAppIcon className="size-3.5" />}
              {bulk ? "جارٍ الجدولة…" : `${status === "all" || status === "pending" ? "تذكير جميع من لم يوقّع" : "تذكير من لم يوقّع في هذا الفرز"} (${pendingCount})`}
            </button>
          )}
        </div>
      </div>

      {/* الجدول */}
      <div className="card mt-3 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-gray-500">
            <Loader2 className="size-5 animate-spin" /> جارٍ التحميل…
          </div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-gray-500">
            {stats.total === 0 ? "لا يوجد موظفون بعد — ابدأ برفع ملف Excel من صفحة الموظفين." : "لا توجد نتائج مطابقة."}
          </div>
        ) : (
          <>
            {/* سطح المكتب */}
            <table className="hidden w-full text-sm md:table">
              <thead className="bg-gray-50 text-xs text-gray-500">
                <tr>
                  <th className="px-4 py-3 text-right font-semibold">الموظف</th>
                  <th className="px-4 py-3 text-right font-semibold">الهوية</th>
                  <th className="px-4 py-3 text-right font-semibold">الجوال</th>
                  <th className="px-4 py-3 text-right font-semibold">الوظيفة</th>
                  <th className="px-4 py-3 text-right font-semibold">الحالة</th>
                  <th className="px-4 py-3 text-left font-semibold">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50/60">
                    <td className="px-4 py-3 font-medium text-gray-900">
                      {r.full_name}
                      <RowNotes row={r} />
                    </td>
                    <td className="px-4 py-3 tabular-nums text-gray-600">{r.national_id}</td>
                    <td className="px-4 py-3 tabular-nums text-gray-600" dir="ltr" style={{ textAlign: "right" }}>
                      {displayPhone(r.phone ?? "", cc)}
                    </td>
                    <td className="px-4 py-3 text-gray-600">{r.role_name ?? "—"}</td>
                    <td className="px-4 py-3">
                      <StatusBadge row={r} />
                    </td>
                    <td className="px-4 py-3">
                      {renderActions(r)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* الجوال */}
            <ul className="divide-y divide-gray-100 md:hidden">
              {rows.map((r) => (
                <li key={r.id} className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-gray-900">{r.full_name}</p>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {r.role_name ?? "بدون وظيفة"} · <span className="tabular-nums">{r.national_id}</span>
                      </p>
                      <RowNotes row={r} />
                    </div>
                    <StatusBadge row={r} />
                  </div>
                  <div className="mt-3">
                    {renderActions(r)}
                  </div>
                </li>
              ))}
            </ul>
            {pages > 1 && (
              <div className="flex items-center justify-between gap-2 border-t border-gray-100 p-3 text-sm">
                <button className="btn-outline px-3 py-1.5 text-xs" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  السابق
                </button>
                <span className="text-xs text-gray-500">
                  صفحة {page} من {pages}
                </span>
                <button className="btn-outline px-3 py-1.5 text-xs" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                  التالي
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  function renderActions(row: EmployeeStatusRow) {
    const isBusy = busy === row.id;
    if (row.is_signed && row.pdf_path) {
      return (
        <div className="flex flex-wrap items-center gap-1.5 md:justify-end">
          {can("archive.view") && (
            <button
              className="btn-outline px-2.5 py-1.5 text-xs"
              onClick={() => downloadSigned(supabase, row.pdf_path!, `${row.file_name}.pdf`).catch((e) => toast(e.message, "error"))}
            >
              <Download className="size-3.5" /> PDF
            </button>
          )}
          {row.image_path && can("archive.view") && (
            <button
              className="btn-outline px-2.5 py-1.5 text-xs"
              onClick={() => openSigned(supabase, row.image_path!).catch((e) => toast(e.message, "error"))}
            >
              <ImageIcon className="size-3.5" /> صورة
            </button>
          )}
          {can("messages.send") && (
            <button
              className="btn-ghost px-2.5 py-1.5 text-xs text-[#128C7E]"
              onClick={() =>
                resendContract(settings, row.id)
                  .then((c) => toast(c === "api" ? "تم إرسال العقد عبر واتساب" : "تم فتح واتساب"))
                  .catch((e) => toast(e.message, "error"))
              }
            >
              <Send className="size-3.5" /> إرسال للموظف
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-1.5 md:justify-end">
        {can("messages.send") && (
          <>
            <button className="btn-whatsapp px-2.5 py-1.5 text-xs" disabled={isBusy} onClick={() => remind(row)}>
              {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <WhatsAppIcon className="size-3.5" />}
              تذكير
            </button>
            <button className="btn-outline px-2.5 py-1.5 text-xs" onClick={() => copyLink(row)}>
              <Copy className="size-3.5" /> نسخ الرابط
            </button>
          </>
        )}
        {row.reminders_sent > 0 && (
          <span className="text-[11px] text-gray-400" title={formatDateTime(row.last_reminded_at)}>
            ذُكّر {row.reminders_sent}×
          </span>
        )}
      </div>
    );
  }
}

/** ملاحظات تحت الاسم: التسجيل الذاتي وحالة اعتماده، والخانات الناقصة */
function RowNotes({ row }: { row: EmployeeStatusRow }) {
  const self = row.source === "self";
  if (!self && !row.missing?.length) return null;
  return (
    <div className="mt-0.5 space-y-0.5 text-[11px] font-normal leading-5">
      {self && (
        <p className="text-sky-700">سجّل ذاتياً{row.is_signed && row.approval_status === "pending" && "، وعقده بانتظار الاعتماد"}</p>
      )}
      {Boolean(row.missing?.length) && <p className="text-amber-700">ينقصه: {row.missing!.join("، ")}</p>}
    </div>
  );
}

function StatusBadge({ row }: { row: EmployeeStatusRow }) {
  return row.is_signed ? (
    <span className="badge bg-brand-50 text-brand-700" title={formatDateTime(row.signed_at)}>
      تم التوقيع ✅
    </span>
  ) : (
    <span className="badge bg-amber-50 text-amber-700">بانتظار التوقيع ⏳</span>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: typeof Users;
  label: string;
  value: number;
  tone: "gray" | "green" | "amber";
}) {
  const tones = {
    gray: "bg-gray-100 text-gray-600",
    green: "bg-brand-50 text-brand-600",
    amber: "bg-amber-50 text-amber-600",
  };
  return (
    <div className="card flex items-center gap-3 p-4">
      <div className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", tones[tone])}>
        <Icon className="size-5" />
      </div>
      <div>
        <p className="text-xs font-medium text-gray-500">{label}</p>
        <p className="text-2xl font-bold tabular-nums text-gray-900">{value.toLocaleString("en")}</p>
      </div>
    </div>
  );
}
