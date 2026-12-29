"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, ClipboardEdit, FileText, Link2, Loader2, UserPlus, X } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import { confirmDialog } from "@/components/admin/confirm";
import AssociationSignModal from "@/components/admin/AssociationSignModal";
import { toast } from "@/components/admin/toast";
import { approveEditRequest, openSigned, rejectEditRequest, rejectPendingContract } from "@/lib/admin-actions";
import { cn, displayPhone, formatDateTime } from "@/lib/utils";

interface Req {
  id: string;
  employee_id: string;
  contract_id: string | null;
  source: "request" | "link";
  status: "pending" | "approved" | "rejected";
  old_data: { full_name?: string; phone?: string | null; email?: string | null };
  new_data: { full_name?: string; phone?: string | null; email?: string | null };
  employee_note: string | null;
  admin_note: string | null;
  created_at: string;
  decided_at: string | null;
  employees: { national_id: string } | null;
}

interface PendingContract {
  id: string;
  full_name: string;
  national_id: string;
  phone: string;
  email: string | null;
  national_address: string | null;
  role_name: string;
  contract_year: number;
  status: string;
  signed_at: string | null;
  created_at: string;
  pdf_path: string | null;
  unregistered: boolean | null;
}

const FIELDS: Array<[keyof Req["new_data"], string]> = [
  ["full_name", "الاسم"],
  ["phone", "الجوال"],
  ["email", "البريد"],
];

export default function RequestsPage() {
  const { supabase, settings, can } = useAdmin();
  const cc = settings.default_country_code;
  const [rows, setRows] = useState<Req[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"contracts" | "pending" | "done">("pending");
  const [contracts, setContracts] = useState<PendingContract[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [signing, setSigning] = useState<PendingContract[] | null>(null);
  const [tabChosen, setTabChosen] = useState(false);
  const [busy, setBusy] = useState<{ id: string; step: string } | null>(null);
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("edit_requests")
      .select("*, employees(national_id)")
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) toast(/edit_requests/.test(error.message) ? "شغّل ملف التحديث 005_edit_requests.sql في Supabase لتفعيل طلبات التعديل" : error.message, "error");
    setRows((data as Req[]) ?? []);
    const pc = await supabase
      .from("contracts")
      .select("id,full_name,national_id,phone,email,national_address,role_name,contract_year,status,signed_at,created_at,pdf_path,unregistered")
      .eq("approval_status", "pending")
      .eq("status", "signed")
      .order("signed_at", { ascending: false })
      .limit(500);
    if (pc.error && /approval_status/.test(pc.error.message))
      toast("شغّل ملف التحديث 006_address_approval.sql في Supabase لتفعيل اعتماد العقود", "error");
    setContracts((pc.data as PendingContract[]) ?? []);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    void load();
    const ch = supabase
      .channel("edit-requests")
      .on("postgres_changes", { event: "*", schema: "public", table: "edit_requests" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "contracts" }, () => void load())
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
  }, [load, supabase]);

  const pending = useMemo(() => rows.filter((r) => r.status === "pending"), [rows]);
  const done = useMemo(() => rows.filter((r) => r.status !== "pending"), [rows]);
  const list = tab === "pending" ? pending : tab === "done" ? done : [];

  // افتح تبويب العقود تلقائياً إن وُجدت عقود بانتظار الاعتماد ولا توجد طلبات تعديل
  useEffect(() => {
    if (loading || tabChosen) return;
    if (contracts.length && !pending.length) setTab("contracts");
  }, [loading, tabChosen, contracts.length, pending.length]);

  const rejectContract = async () => {
    if (!rejecting) return;
    const c = contracts.find((x) => x.id === rejecting.id);
    const ok = await confirmDialog({
      title: "تأكيد رفض العقد",
      message: (
        <>
          سيُحذف عقد <b>{c?.full_name}</b> وملفاته نهائياً، وتُرسل له رسالة بعدم الاعتماد. لا يمكن التراجع عن هذا الإجراء.
        </>
      ),
      confirmText: "نعم، ارفض واحذف",
      danger: true,
    });
    if (!ok) return;
    const { id, reason } = rejecting;
    setRejecting(null);
    try {
      setBusy({ id, step: "جارٍ الرفض…" });
      await rejectPendingContract(settings, id, reason);
      toast("تم رفض العقد وحذفه");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const chosen = contracts.filter((c) => selected.has(c.id));
  const fmt = (k: string, v: string | null | undefined) => (k === "phone" ? displayPhone(v ?? "", cc) : v ?? "") || "—";

  const approve = async (r: Req) => {
    const ok = await confirmDialog({
      title: "تأكيد اعتماد التعديل",
      message: (
        <>
          سيتم تحديث بيانات <b>{r.new_data.full_name}</b> في سجل الموظف والعقد الموقّع، وإعادة إصدار ملف العقد بالبيانات المصححة (بنفس التوقيع
          والتاريخ)، ثم إرسال رسالة تأكيد للموظف عبر واتساب.
        </>
      ),
      confirmText: "نعم، اعتمد",
    });
    if (!ok) return;
    try {
      setBusy({ id: r.id, step: "…" });
      const res = await approveEditRequest(settings, r.id, (step) => setBusy({ id: r.id, step }));
      toast(
        res.regenerated
          ? "تم اعتماد التعديل وتحديث ملف العقد وإرسال الرسالة"
          : "تم اعتماد التعديل. ملف العقد لم يُعد إصداره لأن قالب العقد تغيّر بعد التوقيع",
        res.regenerated ? "success" : "info",
      );
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
      await load();
    } finally {
      setBusy(null);
    }
  };

  const reject = async () => {
    if (!rejecting) return;
    const ok = await confirmDialog({
      title: "تأكيد رفض الطلب",
      message: "سيُرفض الطلب وتُرسل للموظف رسالة بذلك عبر واتساب.",
      confirmText: "نعم، ارفض",
      danger: true,
    });
    if (!ok) return;
    const { id, reason } = rejecting;
    setRejecting(null);
    try {
      setBusy({ id, step: "جارٍ الرفض…" });
      await rejectEditRequest(settings, id, reason);
      toast("تم رفض الطلب");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="الطلبات"
        subtitle="عقود بانتظار اعتماد الجمعية وتوقيعها، وطلبات الموظفين الموقّعين لتصحيح بياناتهم."
      />
      <div className="mb-3 flex flex-wrap gap-2">
        {(
          [
            ["contracts", `عقود بانتظار الاعتماد (${contracts.length})`],
            ["pending", `طلبات التعديل (${pending.length})`],
            ["done", `السجل (${done.length})`],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => {
              setTab(k);
              setTabChosen(true);
            }}
            className={cn("rounded-xl px-4 py-2 text-sm font-semibold", tab === k ? "bg-brand-600 text-white" : "bg-white text-gray-600 ring-1 ring-gray-200")}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center p-10">
          <Loader2 className="size-6 animate-spin text-gray-400" />
        </div>
      ) : tab === "contracts" ? (
        <div className="space-y-3">
          {can("requests.decide") && contracts.length > 1 && (
            <div className="card flex flex-wrap items-center justify-between gap-3 p-3">
              <label className="flex items-center gap-2 text-sm font-semibold text-gray-700">
                <input
                  type="checkbox"
                  className="size-4 accent-brand-600"
                  checked={chosen.length === contracts.length}
                  onChange={(e) => setSelected(new Set(e.target.checked ? contracts.map((c) => c.id) : []))}
                />
                تحديد الكل ({contracts.length})
              </label>
              <button className="btn-primary" disabled={!chosen.length || Boolean(busy)} onClick={() => setSigning(chosen)}>
                <Check className="size-4" /> اعتماد وتوقيع المحدد ({chosen.length})
              </button>
            </div>
          )}
          {contracts.map((c) => (
            <div key={c.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-3">
                  {can("requests.decide") && contracts.length > 1 && (
                    <input
                      type="checkbox"
                      aria-label={`تحديد عقد ${c.full_name}`}
                      className="mt-1 size-4 accent-brand-600"
                      checked={selected.has(c.id)}
                      onChange={(e) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(c.id);
                          else n.delete(c.id);
                          return n;
                        })
                      }
                    />
                  )}
                  <div>
                    <p className="font-bold text-gray-900">{c.full_name}</p>
                    <p className="text-xs text-gray-500">
                      الهوية <span className="tabular-nums">{c.national_id}</span> · وقّع {formatDateTime(c.signed_at ?? c.created_at)}
                    </p>
                  </div>
                </div>
                {c.unregistered !== false && (
                  <span className="badge inline-flex items-center gap-1 bg-amber-50 text-amber-800">
                    <UserPlus className="size-3" /> هوية غير مسجلة
                  </span>
                )}
              </div>
              <div className="mt-3 grid gap-x-4 gap-y-1 rounded-xl border border-gray-100 bg-gray-50/50 p-3 text-sm sm:grid-cols-2">
                <p>
                  <span className="text-xs text-gray-500">الوظيفة: </span>
                  {c.role_name} ({c.contract_year})
                </p>
                <p>
                  <span className="text-xs text-gray-500">الجوال: </span>
                  <span dir="ltr">{displayPhone(c.phone, cc)}</span>
                </p>
                <p>
                  <span className="text-xs text-gray-500">البريد: </span>
                  <span dir="ltr">{c.email || "—"}</span>
                </p>
                <p>
                  <span className="text-xs text-gray-500">العنوان الوطني: </span>
                  <span dir="ltr">{c.national_address || "—"}</span>
                </p>
              </div>
              {busy?.id === c.id ? (
                <p className="mt-3 flex items-center gap-2 text-sm text-gray-600">
                  <Loader2 className="size-4 animate-spin" /> {busy.step}
                </p>
              ) : rejecting?.id === c.id ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    className="input flex-1"
                    placeholder="سبب الرفض (اختياري، يصل للموظف)"
                    value={rejecting.reason}
                    onChange={(e) => setRejecting({ id: c.id, reason: e.target.value })}
                  />
                  <button className="btn bg-red-600 text-white hover:bg-red-700" onClick={rejectContract}>
                    رفض
                  </button>
                  <button className="btn-ghost" onClick={() => setRejecting(null)}>
                    إلغاء
                  </button>
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap gap-2">
                  {can("requests.decide") && (<button className="btn-primary" onClick={() => setSigning([c])} disabled={Boolean(busy)}>
                    <Check className="size-4" /> اعتماد وتوقيع العقد
                  </button>)}
                  {c.pdf_path && (
                    <button
                      className="btn-outline"
                      onClick={() => openSigned(supabase, c.pdf_path!).catch((e) => toast((e as Error).message, "error"))}
                    >
                      <FileText className="size-4" /> عرض العقد
                    </button>
                  )}
                  {can("requests.decide") && (<button className="btn-outline text-red-600" onClick={() => setRejecting({ id: c.id, reason: "" })} disabled={Boolean(busy)}>
                    <X className="size-4" /> رفض
                  </button>)}
                </div>
              )}
            </div>
          ))}
          {!contracts.length && (
            <div className="card flex flex-col items-center gap-2 p-10 text-center text-sm text-gray-500">
              <UserPlus className="size-8 text-gray-300" />
              لا توجد عقود بانتظار الاعتماد
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {list.map((r) => (
            <div key={r.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-bold text-gray-900">{r.new_data.full_name || r.old_data.full_name}</p>
                  <p className="text-xs text-gray-500">
                    الهوية <span className="tabular-nums">{r.employees?.national_id}</span> · {formatDateTime(r.created_at)} ·{" "}
                    {r.source === "link" ? (
                      <span className="inline-flex items-center gap-0.5">
                        <Link2 className="size-3" /> عبر رابط تعديل مباشر
                      </span>
                    ) : (
                      "طلب من الموظف"
                    )}
                  </p>
                </div>
                {r.status !== "pending" && (
                  <span className={cn("badge", r.status === "approved" ? "bg-brand-50 text-brand-700" : "bg-red-50 text-red-700")}>
                    {r.status === "approved" ? "معتمد" : "مرفوض"}
                  </span>
                )}
              </div>

              <div className="mt-3 overflow-hidden rounded-xl border border-gray-100">
                {FIELDS.map(([k, label]) => {
                  const changed = (r.old_data[k] ?? "") !== (r.new_data[k] ?? "");
                  return (
                    <div key={k} className={cn("flex flex-wrap items-center gap-2 px-3 py-2 text-sm", changed ? "bg-amber-50/60" : "bg-white")}>
                      <span className="w-14 shrink-0 text-xs font-semibold text-gray-500">{label}</span>
                      {changed ? (
                        <>
                          <span className="text-gray-400 line-through" dir="auto">
                            {fmt(k, r.old_data[k])}
                          </span>
                          <ArrowLeft className="size-3.5 text-gray-400" />
                          <span className="font-semibold text-gray-900" dir="auto">
                            {fmt(k, r.new_data[k])}
                          </span>
                        </>
                      ) : (
                        <span className="text-gray-600" dir="auto">
                          {fmt(k, r.new_data[k])}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              {r.employee_note && <p className="mt-2 text-sm text-gray-600">ملاحظة الموظف: {r.employee_note}</p>}
              {r.admin_note && <p className="mt-2 text-sm text-red-700">سبب الرفض: {r.admin_note}</p>}

              {r.status === "pending" &&
                can("requests.decide") &&
                (busy?.id === r.id ? (
                  <p className="mt-3 flex items-center gap-2 text-sm text-gray-600">
                    <Loader2 className="size-4 animate-spin" /> {busy.step}
                  </p>
                ) : rejecting?.id === r.id ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input
                      className="input flex-1"
                      placeholder="سبب الرفض (اختياري، يصل للموظف)"
                      value={rejecting.reason}
                      onChange={(e) => setRejecting({ id: r.id, reason: e.target.value })}
                    />
                    <button className="btn bg-red-600 text-white hover:bg-red-700" onClick={reject}>
                      رفض
                    </button>
                    <button className="btn-ghost" onClick={() => setRejecting(null)}>
                      إلغاء
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 flex gap-2">
                    <button className="btn-primary" onClick={() => approve(r)} disabled={Boolean(busy)}>
                      <Check className="size-4" /> اعتماد التعديل
                    </button>
                    <button className="btn-outline text-red-600" onClick={() => setRejecting({ id: r.id, reason: "" })} disabled={Boolean(busy)}>
                      <X className="size-4" /> رفض
                    </button>
                  </div>
                ))}
            </div>
          ))}
          {!list.length && (
            <div className="card flex flex-col items-center gap-2 p-10 text-center text-sm text-gray-500">
              <ClipboardEdit className="size-8 text-gray-300" />
              {tab === "pending" ? "لا توجد طلبات بانتظار الاعتماد" : "لا يوجد سجل بعد"}
            </div>
          )}
        </div>
      )}
      {signing && (
        <AssociationSignModal
          contracts={signing}
          onClose={() => setSigning(null)}
          onDone={() => {
            setSigning(null);
            setSelected(new Set());
            void load();
          }}
        />
      )}
    </div>
  );
}
