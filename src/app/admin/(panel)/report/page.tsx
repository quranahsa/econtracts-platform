"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, FileSpreadsheet, Loader2, Printer } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import { toast } from "@/components/admin/toast";
import type { EmployeeStatusRow, JobRole } from "@/lib/types";
import { cn, displayPhone, formatDateTime, formatGregorian } from "@/lib/utils";

type Section = "signed" | "pending" | "incomplete";
const SECTIONS: Array<{ key: Section; title: string }> = [
  { key: "signed", title: "الموقّعون" },
  { key: "pending", title: "غير الموقّعين" },
  { key: "incomplete", title: "ناقصو البيانات" },
];

/** تقرير المعلمين: من وقّع، ومن لم يوقّع، ومن تنقصه بيانات (قد يكون موقّعاً أو غير موقّع) */
export default function ReportPage() {
  const { supabase, settings } = useAdmin();
  const cc = settings.default_country_code;
  const [roles, setRoles] = useState<JobRole[] | null>(null);
  const [role, setRole] = useState("");
  const [result, setResult] = useState<{ role: string; rows: EmployeeStatusRow[]; error?: string } | null>(null);
  const [section, setSection] = useState<Section>("signed");
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    void supabase
      .from("job_roles")
      .select("id,name,sort_order")
      .order("sort_order")
      .then((r) => {
        const list = (r.data as JobRole[]) ?? [];
        setRoles(list);
        setRole(list.some((x) => x.name.includes("معلم")) ? "teachers" : "all");
      });
  }, [supabase]);

  useEffect(() => {
    if (!role) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/admin/tracking?${new URLSearchParams({ role, export: "1" })}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
        if (!cancelled) setResult({ role, rows: j.rows });
      } catch (e) {
        if (!cancelled) setResult({ role, rows: [], error: (e as Error).message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [role]);

  // أثناء تغيير الوظيفة لا تُعرض أرقام الوظيفة السابقة
  const ready = result?.role === role ? result : null;
  const groups = useMemo(() => {
    const rows = ready?.rows ?? [];
    return {
      signed: rows.filter((r) => r.is_signed),
      pending: rows.filter((r) => !r.is_signed),
      incomplete: rows.filter((r) => r.missing?.length),
    };
  }, [ready]);
  const total = ready?.rows.length ?? 0;
  const roleLabel =
    role === "teachers" ? "المعلمون" : role === "all" ? "كل الوظائف" : role === "none" ? "بدون وظيفة" : (roles?.find((r) => r.id === role)?.name ?? "");
  const list = groups[section];

  const exportExcel = async () => {
    setExporting(true);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };
      const summary = XLSX.utils.aoa_to_sheet([
        [`تقرير توقيع العقود لعام ${settings.contract_year}`],
        ["الفئة", roleLabel],
        ["تاريخ التقرير", formatDateTime(new Date().toISOString())],
        [],
        ["الإجمالي", total],
        ...SECTIONS.map((s) => [s.title, groups[s.key].length]),
      ]);
      summary["!cols"] = [{ wch: 34 }, { wch: 26 }];
      XLSX.utils.book_append_sheet(wb, summary, "ملخص");
      for (const s of SECTIONS) {
        const header = ["الاسم", "رقم الهوية", "رقم الجوال", "البريد الإلكتروني", "العنوان الوطني", "الوظيفة", "الحالة", "تاريخ التوقيع", "البيانات الناقصة"];
        const ws = XLSX.utils.aoa_to_sheet([
          header,
          ...groups[s.key].map((r) => [
            r.full_name,
            r.national_id,
            displayPhone(r.phone ?? "", cc),
            r.email ?? "",
            r.national_address ?? "",
            r.role_name ?? "",
            statusText(r),
            formatDateTime(r.signed_at),
            r.missing?.join("، ") ?? "",
          ]),
        ]);
        ws["!cols"] = [30, 14, 14, 28, 16, 16, 26, 22, 36].map((wch) => ({ wch }));
        XLSX.utils.book_append_sheet(wb, ws, s.title);
      }
      XLSX.writeFile(wb, `تقرير توقيع العقود - ${roleLabel} - ${settings.contract_year}.xlsx`);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title={`تقرير توقيع العقود: ${roleLabel}`}
        subtitle={`عقود عام ${settings.contract_year}، بتاريخ ${formatGregorian()}`}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Link href="/admin" className="btn-ghost">
              <ArrowRight className="size-4" /> المتابعة
            </Link>
            <select className="input w-auto" aria-label="الوظيفة" value={role} onChange={(e) => setRole(e.target.value)}>
              {roles?.some((r) => r.name.includes("معلم")) && <option value="teachers">المعلمون (كل وظائف التعليم)</option>}
              {roles?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
              <option value="none">بدون وظيفة</option>
              <option value="all">كل الوظائف</option>
            </select>
            <button className="btn-outline" onClick={() => window.print()} disabled={!list.length}>
              <Printer className="size-4" /> طباعة / PDF
            </button>
            <button className="btn-primary" onClick={exportExcel} disabled={!total || exporting}>
              {exporting ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />} تصدير Excel
            </button>
          </div>
        }
      />

      {!ready ? (
        <div className="card flex items-center justify-center gap-2 p-10 text-gray-500">
          <Loader2 className="size-5 animate-spin" /> جارٍ التحميل…
        </div>
      ) : ready.error ? (
        <div className="card p-10 text-center text-sm text-red-600">تعذر تحميل التقرير: {ready.error}</div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {SECTIONS.map((s) => (
              <button
                key={s.key}
                onClick={() => setSection(s.key)}
                aria-pressed={section === s.key}
                className={cn("card p-3 text-right sm:p-4", section === s.key && "ring-2 ring-brand-600")}
              >
                <p className="text-xs font-medium text-gray-500">{s.title}</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-gray-900">
                  {groups[s.key].length.toLocaleString("en")}
                  <span className="mr-1 text-xs font-normal text-gray-400">من {total.toLocaleString("en")}</span>
                </p>
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-5 text-gray-500 print:hidden">
            اضغط على أي مربع لعرض أسمائه. ناقصو البيانات يشملون الموقّعين وغير الموقّعين، ومن لم تُحدَّد وظيفته يظهر في «بدون وظيفة».
          </p>

          <div className="card mt-4 overflow-x-auto print:overflow-visible">
            <h2 className="border-b border-gray-100 px-4 py-3 font-bold text-gray-900">
              {SECTIONS.find((s) => s.key === section)!.title} ({list.length})
            </h2>
            {list.length === 0 ? (
              <p className="p-10 text-center text-sm text-gray-500">لا يوجد أحد في هذه القائمة.</p>
            ) : (
              <table className="w-full min-w-[640px] text-sm print:min-w-0 print:text-xs">
                <thead className="bg-gray-50 text-xs text-gray-500">
                  <tr>
                    {["#", "الاسم", "الهوية", "الجوال", "الوظيفة", "الحالة", section === "signed" ? "تاريخ التوقيع" : "البيانات الناقصة"].map((h) => (
                      <th key={h} className="px-3 py-2.5 text-right font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {list.map((r, i) => (
                    <tr key={r.id} className="break-inside-avoid">
                      <td className="px-3 py-2 tabular-nums text-gray-400">{i + 1}</td>
                      <td className="px-3 py-2 font-medium text-gray-900">{r.full_name}</td>
                      <td className="px-3 py-2 tabular-nums text-gray-600">{r.national_id}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-gray-600" dir="ltr">
                        {displayPhone(r.phone ?? "", cc) || "—"}
                      </td>
                      <td className="px-3 py-2 text-gray-600">{r.role_name ?? "—"}</td>
                      <td className={cn("px-3 py-2", r.is_signed ? "text-brand-700" : "text-amber-700")}>{statusText(r)}</td>
                      <td className="px-3 py-2 text-gray-600">
                        {section === "signed" ? formatDateTime(r.signed_at) : r.missing?.join("، ") || "مكتملة"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function statusText(r: EmployeeStatusRow): string {
  if (!r.is_signed) return "لم يوقّع";
  return r.approval_status === "pending" ? "وقّع، بانتظار الاعتماد" : "وقّع";
}
