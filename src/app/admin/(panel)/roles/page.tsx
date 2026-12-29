"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FileText, FolderOpen, Loader2, Pencil, Plus, Trash2, FileType2 } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import Modal from "@/components/admin/Modal";
import { confirmDialog } from "@/components/admin/confirm";
import { toast } from "@/components/admin/toast";
import type { JobRole } from "@/lib/types";
import { cn, CONTRACT_TYPES, contractTypeLabel, formatDateTime, type Gender, slugify } from "@/lib/utils";

type TplInfo = { id: string; mode: string; updated_at: string; background_path: string | null; source_file_type: string | null };

interface RoleRow extends JobRole {
  contract_templates: TplInfo | TplInfo[] | null;
}

export default function RolesPage() {
  const { supabase, can, access } = useAdmin();
  const scope = access.gender_scope;
  // من حُدّد نطاقه يعدّل عقود نوعه فقط، والمشترك للقراءة
  const mine = (r: JobRole) => !scope || r.gender === scope;
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [counts, setCounts] = useState<Map<string, number>>(new Map());
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<JobRole> | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("job_roles")
      .select("*, contract_templates(id,mode,updated_at,background_path,source_file_type)")
      .order("sort_order")
      .order("name");
    if (error) toast(error.message, "error");
    setRoles((data as RoleRow[]) ?? []);
    const rc = await fetch("/api/admin/employees?role_counts=1", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json())
      .catch(() => ({ counts: {} }));
    setCounts(new Map(Object.entries((rc.counts ?? {}) as Record<string, number>)));
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!editing?.name?.trim()) return toast("اسم الوظيفة مطلوب", "error");
    const payload = {
      name: editing.name.trim(),
      folder_name: (editing.folder_name || editing.name).trim(),
      sort_order: Number(editing.sort_order ?? 0),
      is_active: editing.is_active ?? true,
      gender: scope ?? editing.gender ?? null,
    };
    if (editing.id) {
      const ok = await confirmDialog({
        title: "تأكيد تعديل الوظيفة",
        message: (
          <>
            سيتم حفظ التعديلات على وظيفة <b>{payload.name}</b>.
            {payload.gender && payload.gender !== roles.find((r) => r.id === editing.id)?.gender && (
              <> سيُسجَّل جميع موظفيها ({counts.get(editing.id) ?? 0}) في قسم {payload.gender === "male" ? "الرجال" : "النساء"}.</>
            )}
          </>
        ),
      });
      if (!ok) return;
      const { error } = await supabase.from("job_roles").update(payload).eq("id", editing.id);
      if (error) return toast(error.code === "23505" ? "اسم الوظيفة موجود مسبقاً" : error.message, "error");
    } else {
      const { data, error } = await supabase
        .from("job_roles")
        .insert({ ...payload, slug: slugify() })
        .select("id")
        .single();
      if (error) return toast(error.code === "23505" ? "اسم الوظيفة موجود مسبقاً" : error.message, "error");
      await supabase.from("contract_templates").insert({ role_id: data.id, title: `عقد عمل — ${payload.name}`, body_html: "" });
    }
    toast("تم الحفظ");
    setEditing(null);
    void load();
  };

  const remove = async (r: RoleRow) => {
    const ok = await confirmDialog({
      title: "تأكيد حذف الوظيفة",
      message: (
        <>
          سيتم حذف وظيفة <b>{r.name}</b> وقالب عقدها. العقود الموقّعة تبقى في الأرشيف.
        </>
      ),
      danger: true,
    });
    if (!ok) return;
    const { error } = await supabase.from("job_roles").delete().eq("id", r.id);
    if (error) toast(error.message, "error");
    else {
      toast("تم الحذف");
      void load();
    }
  };

  return (
    <div>
      <PageHeader
        title="الوظائف وقوالب العقود"
        subtitle="لكل وظيفة عقد خاص ومجلد أرشفة مستقل"
        actions={
          can("roles.edit") && (
            <button className="btn-primary" onClick={() => setEditing({ is_active: true, sort_order: roles.length + 1 })}>
              <Plus className="size-4" /> وظيفة جديدة
            </button>
          )
        }
      />
      {loading ? (
        <div className="flex justify-center p-10">
          <Loader2 className="size-6 animate-spin text-gray-400" />
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {roles.map((r) => {
            const t = Array.isArray(r.contract_templates) ? r.contract_templates[0] : r.contract_templates;
            const count = counts.get(r.id) ?? 0;
            return (
              <div key={r.id} className={cn("card flex flex-col p-4", !r.is_active && "opacity-60")}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-bold text-gray-900">{r.name}</h3>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-gray-500">
                      <FolderOpen className="size-3.5" /> مجلد: {r.folder_name}
                    </p>
                  </div>
                  <span className={cn("badge", r.is_active ? "bg-brand-50 text-brand-700" : "bg-gray-100 text-gray-500")}>
                    {r.is_active ? "مفعلة" : "معطلة"}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                  <span className="badge bg-gray-100 text-gray-600">{count} موظف</span>
                  <span className={cn("badge", r.gender ? "bg-sky-50 text-sky-800" : "bg-gray-100 text-gray-600")}>عقد {contractTypeLabel(r.gender)}</span>
                  {t ? (
                    <span className="badge bg-gold-100 text-gold-700">
                      {t.mode === "pdf" ? (
                        <>
                          <FileType2 className="size-3" /> ملف PDF
                        </>
                      ) : (
                        <>
                          <FileText className="size-3" /> محرر نصوص{t.source_file_type === "docx" ? " (Word)" : ""}
                        </>
                      )}
                    </span>
                  ) : (
                    <span className="badge bg-red-50 text-red-600">بدون عقد</span>
                  )}
                  {t?.background_path && <span className="badge bg-blue-50 text-blue-700">كليشة</span>}
                </div>
                {t && <p className="mt-2 text-[11px] text-gray-400">آخر تعديل: {formatDateTime(t.updated_at)}</p>}
                <div className={cn("mt-4 flex gap-2 border-t border-gray-100 pt-3", !(can(["roles.edit", "roles.delete"]) && mine(r)) && "hidden")}>
                  {can("roles.edit") && (
                    <Link href={`/admin/roles/template?role=${r.id}`} className="btn-primary flex-1 py-2 text-xs">
                      <FileText className="size-4" /> تحرير العقد
                    </Link>
                  )}
                  {can("roles.edit") && (<button className="btn-outline px-3 py-2" onClick={() => setEditing(r)} aria-label="تعديل">
                    <Pencil className="size-4" />
                  </button>)}
                  {can("roles.delete") && (<button className="btn-outline px-3 py-2 text-red-600" onClick={() => remove(r)} aria-label="حذف">
                    <Trash2 className="size-4" />
                  </button>)}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <Modal title={editing.id ? "تعديل الوظيفة" : "وظيفة جديدة"} onClose={() => setEditing(null)}>
          <div className="space-y-3">
            <div>
              <label className="label">اسم الوظيفة</label>
              <input className="input" placeholder="مثال: معلم" value={editing.name ?? ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </div>
            <div>
              <label className="label">اسم مجلد الأرشفة</label>
              <input
                className="input"
                placeholder="مثال: المعلمين"
                value={editing.folder_name ?? ""}
                onChange={(e) => setEditing({ ...editing, folder_name: e.target.value })}
              />
              <p className="mt-1 text-xs text-gray-500">تُحفظ عقود هذه الوظيفة داخل هذا المجلد عند التصدير.</p>
            </div>
            {!scope && (
              <div>
                <label className="label" htmlFor="role-gender">نوع العقد</label>
                <select id="role-gender" className="input" value={editing.gender ?? ""} onChange={(e) => setEditing({ ...editing, gender: (e.target.value || null) as Gender | null })}>
                  {CONTRACT_TYPES.map((t) => (
                    <option key={t.label} value={t.value ?? ""}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-gray-500">الرجالي والنسائي يحددان قسم موظفي الوظيفة تلقائياً، ولا يظهر العقد إلا للقسم نفسه.</p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">الترتيب</label>
                <input
                  className="input"
                  type="number"
                  value={editing.sort_order ?? 0}
                  onChange={(e) => setEditing({ ...editing, sort_order: Number(e.target.value) })}
                />
              </div>
              <label className="mt-7 flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  className="size-4 accent-brand-600"
                  checked={editing.is_active ?? true}
                  onChange={(e) => setEditing({ ...editing, is_active: e.target.checked })}
                />
                مفعلة للتوقيع
              </label>
            </div>
          </div>
          <div className="mt-5 flex gap-2">
            <button className="btn-primary flex-1" onClick={save}>
              حفظ
            </button>
            <button className="btn-outline" onClick={() => setEditing(null)}>
              إلغاء
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
