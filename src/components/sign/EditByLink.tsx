"use client";
import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Save } from "lucide-react";
import { regenerateAndUpload, type RegenPayloadClient } from "@/lib/contract-regen";
import type { PublicConfig } from "@/lib/types";
import { normalizeEmail, normalizeName, normalizePhone, validateEmail, validateFullName, validatePhone } from "@/lib/utils";

interface Emp {
  full_name: string;
  national_id: string;
  phone: string;
  email: string;
  role_name: string;
}

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/sign/edit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error ?? "حدث خطأ غير متوقع");
  return d as T;
}

/** تعديل البيانات مباشرة عبر رابط ترسله الإدارة (/sign?e=TOKEN) */
export default function EditByLink({ token, config }: { token: string; config: PublicConfig }) {
  const cc = config.default_country_code;
  const [emp, setEmp] = useState<Emp | null>(null);
  const [v, setV] = useState({ full_name: "", phone: "", email: "" });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ manual_url?: string; status?: string } | null>(null);

  useEffect(() => {
    post<{ employee: Emp }>({ action: "load", token })
      .then((r) => {
        setEmp(r.employee);
        setV({ full_name: r.employee.full_name, phone: r.employee.phone, email: r.employee.email });
      })
      .catch((e) => setLoadError(e.message));
  }, [token]);

  const save = async () => {
    const e: Record<string, string> = {};
    const n = validateFullName(normalizeName(v.full_name));
    if (n) e.full_name = n;
    const p = validatePhone(normalizePhone(v.phone, cc));
    if (p) e.phone = p;
    const m = validateEmail(normalizeEmail(v.email));
    if (m) e.email = m;
    setErrors(e);
    if (Object.keys(e).length) return;
    setError(null);
    try {
      setBusy("جارٍ حفظ البيانات…");
      const r = await post<{
        request_id?: string;
        secret?: string;
        regen?: RegenPayloadClient;
        data?: { full_name: string; phone: string; email: string | null };
        whatsapp?: { manual_url?: string; status?: string };
      }>({ action: "apply", token, ...v });
      if (r.regen && r.request_id && r.secret && r.data) {
        setBusy("جارٍ تحديث ملف العقد الموقّع…");
        await regenerateAndUpload(r.regen, r.data, config.org_name, cc);
        setBusy("جارٍ إرسال التأكيد…");
        const f = await post<{ whatsapp?: { manual_url?: string; status?: string } }>({
          action: "finish",
          request_id: r.request_id,
          secret: r.secret,
        });
        setDone(f.whatsapp ?? {});
      } else {
        setDone(r.whatsapp ?? {});
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (loadError) {
    return (
      <div className="card flex items-start gap-3 p-5 text-red-700">
        <AlertCircle className="mt-0.5 size-5 shrink-0" />
        <p className="text-sm">{loadError}</p>
      </div>
    );
  }
  if (!emp) {
    return (
      <div className="card flex items-center justify-center gap-2 p-10 text-gray-500">
        <Loader2 className="size-5 animate-spin" /> جارٍ التحميل…
      </div>
    );
  }
  if (done) {
    return (
      <section className="card p-6 text-center">
        <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-brand-50">
          <CheckCircle2 className="size-10 text-brand-600" />
        </div>
        <h2 className="mt-4 text-xl font-bold text-gray-900">تم تعديل بياناتك بنجاح</h2>
        <p className="mt-1 text-sm text-gray-500">
          {done.status === "sent" ? "أرسلنا لك رسالة تأكيد عبر واتساب مع نسخة عقدك المحدّثة." : "تم حفظ التعديل في سجلك لدى الموارد البشرية."}
        </p>
        {done.manual_url && done.status !== "sent" && (
          <a href={done.manual_url} target="_blank" rel="noreferrer" className="btn-whatsapp mt-4 w-full py-3">
            استلام رسالة التأكيد عبر واتساب
          </a>
        )}
      </section>
    );
  }

  const field = (k: "full_name" | "phone" | "email", label: string, extra: React.InputHTMLAttributes<HTMLInputElement>) => (
    <div>
      <label className="label" htmlFor={`edit-link-${k}`}>
        {label}
        <span className="ms-0.5 text-red-500" aria-hidden="true">*</span>
      </label>
      <input
        id={`edit-link-${k}`}
        className="input"
        value={v[k]}
        onChange={(e) => {
          setV((x) => ({ ...x, [k]: e.target.value }));
          setErrors((x) => ({ ...x, [k]: "" }));
        }}
        {...extra}
      />
      {errors[k] && <p className="mt-1.5 text-xs font-medium text-red-600">{errors[k]}</p>}
    </div>
  );

  return (
    <section className="card p-5 sm:p-6">
      <h2 className="text-lg font-bold text-gray-900">تعديل البيانات</h2>
      <p className="mt-1 text-sm text-gray-500">
        صحّح بياناتك ثم احفظ. سيتم تحديث سجلك ونسخة عقدك الموقّع، وتصلك رسالة تأكيد.
      </p>
      <div className="mt-4 rounded-xl bg-gray-50 p-3 text-sm text-gray-600">
        رقم الهوية: <b className="tabular-nums">{emp.national_id}</b>
        {emp.role_name && <> · الوظيفة: <b>{emp.role_name}</b></>}
      </div>
      <div className="mt-4 space-y-4">
        {field("full_name", "الاسم الثلاثي", { autoComplete: "name" })}
        {field("phone", "رقم الجوال", { dir: "ltr", inputMode: "tel", placeholder: "05XXXXXXXX" })}
        {field("email", "البريد الإلكتروني", { dir: "ltr", type: "email", inputMode: "email", placeholder: "name@example.com" })}
      </div>
      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <button type="button" className="btn-primary mt-6 w-full py-3.5 text-base" onClick={save} disabled={Boolean(busy)}>
        {busy ? <Loader2 className="size-5 animate-spin" /> : <Save className="size-5" />}
        {busy ?? "حفظ التعديلات"}
      </button>
    </section>
  );
}
