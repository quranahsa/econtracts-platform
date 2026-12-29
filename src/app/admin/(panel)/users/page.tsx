"use client";
import { useCallback, useEffect, useState } from "react";
import { Loader2, Pencil, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import Modal from "@/components/admin/Modal";
import { confirmDialog } from "@/components/admin/confirm";
import { toast } from "@/components/admin/toast";
import { ALL_PERMISSIONS, normalizePermissions, PERMISSION_GROUPS, permissionsForScope, REQUIRES, type Permission } from "@/lib/auth/permissions";
import { cn, formatDateTime, type Gender } from "@/lib/utils";

interface UserRow {
  id: string;
  email: string;
  full_name: string | null;
  is_super: boolean;
  permissions: Permission[];
  gender_scope: Gender | null;
  is_active: boolean;
  last_login_at: string | null;
}

interface Draft {
  id?: string;
  email: string;
  full_name: string;
  password: string;
  is_super: boolean;
  permissions: Permission[];
  gender_scope: Gender | null;
}

const SCOPES: Array<{ value: Gender | null; label: string }> = [
  { value: null, label: "الرجال والنساء" },
  { value: "male", label: "الرجال فقط" },
  { value: "female", label: "النساء فقط" },
];

const EMPTY: Draft = { email: "", full_name: "", password: "", is_super: false, permissions: [], gender_scope: null };

async function api(method: string, body?: unknown, qs = "") {
  const r = await fetch("/api/admin/admins" + qs, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

export default function UsersPage() {
  const { email: myEmail } = useAdmin();
  const [list, setList] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList((await api("GET")).admins);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const isMe = (email: string) => email === myEmail;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    if (!draft.is_super && !draft.permissions.length) return toast("اختر صلاحية واحدة على الأقل", "error");
    setBusy(true);
    try {
      const { id, email, full_name, password, is_super, permissions, gender_scope } = draft;
      if (id) await api("PATCH", { id, full_name, is_super, permissions, gender_scope, ...(password ? { password } : {}) });
      else await api("POST", { email, full_name, password, is_super, permissions, gender_scope });
      toast(id ? "تم حفظ المستخدم" : "تمت إضافة المستخدم");
      setDraft(null);
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const setActive = async (u: UserRow) => {
    const ok = await confirmDialog({
      title: u.is_active ? "إيقاف المستخدم" : "تفعيل المستخدم",
      message: u.is_active ? `لن يستطيع ${u.full_name || u.email} الدخول حتى تفعّله من جديد. صلاحياته تبقى محفوظة.` : `سيعود ${u.full_name || u.email} للدخول بصلاحياته السابقة.`,
      confirmText: u.is_active ? "نعم، أوقفه" : "نعم، فعّله",
      danger: u.is_active,
    });
    if (!ok) return;
    try {
      await api("PATCH", { id: u.id, is_active: !u.is_active });
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const remove = async (u: UserRow) => {
    const ok = await confirmDialog({ title: "حذف المستخدم", message: `سيُحذف حساب ${u.full_name || u.email} نهائياً من لوحة التحكم.`, danger: true });
    if (!ok) return;
    try {
      await api("DELETE", undefined, `?id=${encodeURIComponent(u.id)}`);
      toast("تم الحذف");
      await load();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="المستخدمون"
        subtitle="أضف من يعمل معك على المنصة، وحدد ما يستطيع كل واحد رؤيته وفعله"
        actions={
          <button className="btn-primary" onClick={() => setDraft(EMPTY)}>
            <UserPlus className="size-4" /> إضافة مستخدم
          </button>
        }
      />
      {loading ? (
        <div className="flex justify-center p-10">
          <Loader2 className="size-6 animate-spin text-gray-400" />
        </div>
      ) : (
        <ul className="card divide-y divide-gray-100">
          {list.map((u) => (
            <li key={u.id} className={cn("flex flex-wrap items-center gap-3 p-4", !u.is_active && "bg-gray-50")}>
              <div className="min-w-0 flex-1 basis-60">
                <p className="flex flex-wrap items-center gap-2 font-semibold text-gray-900">
                  {u.full_name || <span dir="ltr">{u.email}</span>}
                  {isMe(u.email) && <span className="badge bg-gray-100 text-gray-600">حسابك</span>}
                  {!u.is_active && <span className="badge bg-red-50 text-red-700">موقوف</span>}
                </p>
                <p className="mt-0.5 text-xs text-gray-500">
                  {u.full_name && (
                    <>
                      <span dir="ltr">{u.email}</span> ·{" "}
                    </>
                  )}
                  {u.last_login_at ? `آخر دخول ${formatDateTime(u.last_login_at)}` : "لم يسجّل الدخول بعد"}
                </p>
              </div>
              {u.is_super ? (
                <span className="badge inline-flex items-center gap-1 bg-brand-50 text-brand-700">
                  <ShieldCheck className="size-3.5" /> كامل الصلاحيات
                </span>
              ) : (
                <span className="flex flex-wrap gap-1">
                  {u.gender_scope && <span className="badge bg-sky-50 text-sky-800">{SCOPES.find((s) => s.value === u.gender_scope)!.label}</span>}
                  <span className="badge bg-gold-100 text-gold-700">
                    {u.permissions.length} من {ALL_PERMISSIONS.length} صلاحية
                  </span>
                </span>
              )}
              <div className="flex gap-1">
                <button
                  className="btn-outline px-3 py-1.5 text-xs"
                  onClick={() => setDraft({ id: u.id, email: u.email, full_name: u.full_name ?? "", password: "", is_super: u.is_super, permissions: normalizePermissions(u.permissions), gender_scope: u.gender_scope })}
                >
                  <Pencil className="size-3.5" /> تعديل
                </button>
                {!isMe(u.email) && (
                  <>
                    <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => void setActive(u)}>
                      {u.is_active ? "إيقاف" : "تفعيل"}
                    </button>
                    <button className="btn-ghost p-2 text-red-600" aria-label={`حذف ${u.full_name || u.email}`} onClick={() => void remove(u)}>
                      <Trash2 className="size-4" />
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {draft && (
        <Modal title={draft.id ? "تعديل المستخدم" : "إضافة مستخدم"} onClose={() => setDraft(null)} wide>
          <form onSubmit={save} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="u-name">الاسم</label>
                <input id="u-name" className="input" value={draft.full_name} onChange={(e) => setDraft({ ...draft, full_name: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="u-email">البريد الإلكتروني</label>
                <input id="u-email" className="input disabled:bg-gray-50 disabled:text-gray-500" type="email" dir="ltr" autoComplete="off" required disabled={Boolean(draft.id)} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="u-pass">{draft.id ? "كلمة مرور جديدة (اتركها فارغة لإبقاء الحالية)" : "كلمة المرور (8 أحرف على الأقل)"}</label>
                <input id="u-pass" className="input" type="password" dir="ltr" autoComplete="new-password" minLength={8} required={!draft.id} value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} />
              </div>
            </div>
            {draft.id && isMe(draft.email) ? (
              <p className="rounded-xl bg-gray-50 p-3 text-sm text-gray-600">حسابك كامل الصلاحيات، ولا يمكنك تقليل صلاحيات نفسك.</p>
            ) : (
              <PermissionPicker
                isSuper={draft.is_super}
                value={draft.permissions}
                scope={draft.gender_scope}
                onChange={(is_super, permissions) => setDraft({ ...draft, is_super, permissions })}
                onScope={(gender_scope) => setDraft({ ...draft, gender_scope, permissions: permissionsForScope(draft.permissions, gender_scope) })}
              />
            )}
            <div className="flex gap-2">
              <button className="btn-primary flex-1" disabled={busy}>
                {busy && <Loader2 className="size-4 animate-spin" />} {draft.id ? "حفظ" : "إضافة"}
              </button>
              <button type="button" className="btn-outline" onClick={() => setDraft(null)}>
                إلغاء
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function PermissionPicker({
  isSuper,
  value,
  scope,
  onChange,
  onScope,
}: {
  isSuper: boolean;
  value: Permission[];
  scope: Gender | null;
  onScope: (scope: Gender | null) => void;
  onChange: (isSuper: boolean, permissions: Permission[]) => void;
}) {
  const available = permissionsForScope(ALL_PERMISSIONS, scope);
  const toggle = (keys: Permission[], on: boolean) => {
    if (on) return onChange(false, permissionsForScope(normalizePermissions([...value, ...keys]), scope));
    // إلغاء صلاحية العرض يلغي ما يعتمد عليها
    const off = new Set(keys);
    onChange(false, value.filter((p) => !off.has(p) && !(REQUIRES[p] && off.has(REQUIRES[p]!))));
  };
  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 p-3">
        <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={isSuper} onChange={(e) => onChange(e.target.checked, value)} />
        <span>
          <span className="block text-sm font-semibold text-gray-800">مدير كامل الصلاحيات</span>
          <span className="block text-xs text-gray-500">يستطيع كل شيء، ومنه إضافة المستخدمين وتغيير صلاحياتهم</span>
        </span>
      </label>
      {!isSuper && (
        <>
          <fieldset className="rounded-xl border border-gray-200 p-3">
            <legend className="sr-only">البيانات التي يراها</legend>
            <p className="text-sm font-semibold text-gray-800">البيانات التي يراها</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {SCOPES.map((s) => (
                <label
                  key={s.label}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm",
                    scope === s.value ? "border-brand-600 bg-brand-50 font-semibold text-brand-800" : "border-gray-200 text-gray-700",
                  )}
                >
                  <input type="radio" name="scope" className="size-4 accent-brand-600" checked={scope === s.value} onChange={() => onScope(s.value)} />
                  {s.label}
                </label>
              ))}
            </div>
            {scope && (
              <p className="mt-2 text-xs leading-5 text-gray-500">
                تنطبق على الموظفين والمتابعة والتقرير والعقود والطلبات والرسائل. من لم يُحدَّد جنسه لا يظهر له.
              </p>
            )}
          </fieldset>
          <div className="flex items-center justify-between text-sm">
            <p className="font-semibold text-gray-800">
              الصلاحيات ({value.length} من {ALL_PERMISSIONS.length})
            </p>
            <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => onChange(false, value.length === available.length ? [] : [...available])}>
              {value.length === available.length ? "إلغاء الكل" : "تحديد الكل"}
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {PERMISSION_GROUPS.map((g) => {
              const keys = g.items.map((i) => i.key) as Permission[];
              const usable = keys.filter((k) => available.includes(k));
              const n = keys.filter((k) => value.includes(k)).length;
              return (
                <fieldset key={g.title} className="rounded-xl border border-gray-200 p-3">
                  <legend className="sr-only">{g.title}</legend>
                  <label className="flex cursor-pointer items-center gap-2 border-b border-gray-100 pb-2 text-sm font-bold text-gray-900">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand-600"
                      checked={n === usable.length}
                      ref={(el) => {
                        if (el) el.indeterminate = n > 0 && n < usable.length;
                      }}
                      onChange={(e) => toggle(keys, e.target.checked)}
                    />
                    {g.title}
                  </label>
                  <div className="mt-2 space-y-2">
                    {g.items.map((i) => (
                      <label key={i.key} className="flex cursor-pointer items-start gap-2 text-sm text-gray-700">
                        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" disabled={!available.includes(i.key)} checked={value.includes(i.key)} onChange={(e) => toggle([i.key], e.target.checked)} />
                        <span>
                          {i.label}
                          {"hint" in i && (
                            <span className="block text-xs text-gray-500">
                              {available.includes(i.key) ? i.hint : "غير متاحة هنا لأن النسخة تحوي بيانات الرجال والنساء"}
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
