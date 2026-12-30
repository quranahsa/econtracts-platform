"use client";
import { useState } from "react";
import { CheckCircle2, Loader2, Send } from "lucide-react";
import { fetchJson } from "@/lib/fetch-json";
import { normalizeEmail, normalizeName, normalizePhone, validateEmail, validateFullName, validatePhone } from "@/lib/utils";

/** نموذج طلب تعديل البيانات لموظف وقّع عقده (يُرسل للإدارة للاعتماد) */
export default function SignedEditRequest({
  initial,
  verify,
  countryCode,
  onClose,
}: {
  initial: { full_name: string; phone: string; email: string };
  verify: { national_id: string; verify_phone: string; token?: string; record?: string };
  countryCode: string;
  onClose: () => void;
}) {
  const [v, setV] = useState(initial);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    const e: Record<string, string> = {};
    const n = validateFullName(normalizeName(v.full_name));
    if (n) e.full_name = n;
    const p = validatePhone(normalizePhone(v.phone, countryCode));
    if (p) e.phone = p;
    const m = validateEmail(normalizeEmail(v.email));
    if (m) e.email = m;
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setError(null);
    try {
      // الطلب الجديد يحل محل السابق في الخادم، فتكراره آمن
      const { ok, data: d } = await fetchJson(
        "/api/sign/edit-request",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...verify, ...v, note }),
        },
        { retry: true },
      );
      if (!ok) throw new Error((d.error as string) ?? "تعذر إرسال الطلب");
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className="mt-3 flex items-start gap-2 rounded-xl bg-white p-4 text-sm text-brand-800 ring-1 ring-brand-200">
        <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-brand-600" />
        <div>
          <p className="font-semibold">تم إرسال طلب التعديل إلى الموارد البشرية.</p>
          <p className="mt-1 text-brand-700/80">ستصلك رسالة عبر واتساب عند اعتماد التعديل، مع نسخة عقدك المحدّثة.</p>
        </div>
      </div>
    );
  }

  const field = (k: "full_name" | "phone" | "email", label: string, extra: React.InputHTMLAttributes<HTMLInputElement>) => (
    <div>
      <label className="label">{label}</label>
      <input
        className="input bg-white"
        value={v[k]}
        onChange={(e) => {
          setV((x) => ({ ...x, [k]: e.target.value }));
          setErrors((x) => ({ ...x, [k]: "" }));
        }}
        {...extra}
      />
      {errors[k] && <p className="mt-1 text-xs font-medium text-red-600">{errors[k]}</p>}
    </div>
  );

  return (
    <div className="mt-3 space-y-3 rounded-xl bg-white p-4 text-gray-800 ring-1 ring-brand-200">
      <p className="text-sm font-semibold">طلب تعديل البيانات</p>
      <p className="text-xs leading-5 text-gray-500">صحّح البيانات غير الصحيحة. سيُراجع الطلب من الموارد البشرية، وتصلك رسالة عند اعتماده.</p>
      {field("full_name", "الاسم الثلاثي", { autoComplete: "name" })}
      {field("phone", "رقم الجوال", { dir: "ltr", inputMode: "tel", placeholder: "05XXXXXXXX" })}
      {field("email", "البريد الإلكتروني", { dir: "ltr", type: "email", inputMode: "email", placeholder: "name@example.com" })}
      <div>
        <label className="label">ملاحظة (اختياري)</label>
        <input className="input bg-white" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="مثال: خطأ في اسم العائلة" />
      </div>
      {error && <p className="text-xs font-medium text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button type="button" className="btn-primary flex-1 py-3" onClick={submit} disabled={busy}>
          {busy ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />} إرسال الطلب
        </button>
        <button type="button" className="btn-outline py-3" onClick={onClose} disabled={busy}>
          إلغاء
        </button>
      </div>
    </div>
  );
}
