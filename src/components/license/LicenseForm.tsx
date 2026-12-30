"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, BookOpen, CheckCircle2, ExternalLink, FileCheck2, Loader2, Send, Upload } from "lucide-react";
import ContactNumbers from "@/components/ContactNumbers";
import SignatureInput from "@/components/SignatureInput";
import { compressImage } from "@/lib/file-tools";
import { GREGORIAN_MONTHS, HIJRI_MONTHS, switchCalendar, toHijri, type FormDate } from "@/lib/hijri";
import {
  LICENSE_CONSENT,
  LICENSE_FIELDS,
  LICENSE_FILES,
  LICENSE_NOTE,
  LICENSE_SECTIONS,
  MAX_LICENSE_FILE,
  NONE,
  parseLicense,
  requiredFiles,
  type LicenseField,
  type LicenseFileKey,
  type LicenseInput,
} from "@/lib/license";
import { cn } from "@/lib/utils";

interface Props {
  orgName: string;
  logo: string;
  materialsUrl: string | null;
  strictId: boolean;
  countryCode: string;
  men?: string | null;
  women?: string | null;
}

const EMPTY_DATE: FormDate = { cal: "hijri", y: "", m: "", d: "" };

export default function LicenseForm({ orgName, logo, materialsUrl, strictId, countryCode, men, women }: Props) {
  const [values, setValues] = useState<LicenseInput>({});
  const [files, setFiles] = useState<Partial<Record<LicenseFileKey, File>>>({});
  const [signature, setSignature] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const clearError = (k: string) =>
    setErrors((e) => {
      if (!e[k]) return e;
      const n = { ...e };
      delete n[k];
      return n;
    });
  const set = (k: string, v: string | FormDate) => {
    setValues((x) => ({ ...x, [k]: v }));
    clearError(k);
  };

  const showErrors = (errs: Record<string, string>) => {
    setErrors(errs);
    const first = [...LICENSE_FIELDS, ...LICENSE_FILES, { key: "consent" }].find((f) => errs[f.key]);
    if (first) document.getElementById(`f-${first.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const submit = async () => {
    setFormError(null);
    const { errors: errs } = parseLicense(values, { strictId, countryCode });
    const needed = requiredFiles(values.gender);
    for (const f of needed) {
      if (f.key === "signature" ? !signature : !files[f.key])
        errs[f.key] = f.key === "signature" ? "ارسم توقيعك ثم اضغط «حفظ التوقيع»" : "هذا المرفق مطلوب";
    }
    if (!consent) errs.consent = "يرجى الإقرار بصحة البيانات";
    if (Object.keys(errs).length) return showErrors(errs);
    setErrors({});
    setBusy(true);
    try {
      const form = new FormData();
      form.set("data", JSON.stringify(values));
      form.set("consent", "1");
      for (const f of needed) {
        if (f.key === "signature") form.set("signature", await (await fetch(signature!)).blob(), "signature.png");
        else form.set(f.key, files[f.key]!);
      }
      const res = await fetch("/api/license/apply", { method: "POST", body: form });
      const d = (await res.json().catch(() => ({}))) as { error?: string; errors?: Record<string, string> };
      if (!res.ok) {
        if (d.errors) showErrors(d.errors);
        throw new Error(d.error ?? "تعذر إرسال الطلب، حاول مرة أخرى");
      }
      setDone(true);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setFormError(e instanceof TypeError ? "تعذر الاتصال، تحقق من الإنترنت ثم حاول مرة أخرى" : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh pb-10">
      <header className="bg-gradient-to-bl from-brand-700 via-brand-800 to-brand-900 px-4 pb-16 pt-6 text-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1 shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logo} alt="شعار الجهة" className="max-h-full max-w-full object-contain" />
          </div>
          <div>
            <p className="text-xs text-white/70">{orgName}</p>
            <h1 className="text-lg font-bold leading-tight">التقديم على الرخصة المهنية</h1>
          </div>
        </div>
      </header>

      <main className="mx-auto -mt-10 max-w-3xl px-3 sm:px-4">
        {done ? (
          <div className="card p-8 text-center">
            <CheckCircle2 className="mx-auto size-14 text-brand-600" />
            <h2 className="mt-3 text-xl font-bold">تم استلام طلبك</h2>
            <p className="mt-2 text-sm leading-7 text-gray-600">{LICENSE_NOTE}</p>
            <Link href="/" className="btn-outline mt-5">
              العودة إلى الصفحة الرئيسية
            </Link>
          </div>
        ) : (
          <div className="card p-4 sm:p-6">
            <h2 className="text-center text-xl font-bold">استمارة معلومات شخصية</h2>
            <p className="mt-1 text-center text-sm text-gray-500">
              تعبئة جميع الحقول إلزامية، واضغط «{NONE}» لما لا ينطبق عليك.
            </p>

            {materialsUrl && (
              <a
                href={materialsUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-5 flex items-center gap-3 rounded-2xl border border-gray-200 bg-gray-50 p-4 transition hover:border-brand-300"
              >
                <BookOpen className="size-6 shrink-0 text-brand-600" />
                <span className="flex-1">
                  <span className="block font-bold">المواد العلمية</span>
                  <span className="block text-xs text-gray-500">اطّلع على المواد العلمية الخاصة بالجمعية</span>
                </span>
                <ExternalLink className="size-4 shrink-0 text-gray-400" />
              </a>
            )}

            {LICENSE_SECTIONS.map((s) => (
              <Section key={s.title} title={s.title}>
                {s.fields.map((f) => (
                  <FieldRow key={f.key} field={f} value={values[f.key]} error={errors[f.key]} onChange={(v) => set(f.key, v)} />
                ))}
              </Section>
            ))}

            <Section title="المرفقات والتوقيع">
              {requiredFiles(values.gender).map((f) =>
                f.key === "signature" ? null : (
                  <FileRow
                    key={f.key}
                    id={f.key}
                    label={f.label}
                    hint={f.menOnly ? "للرجال فقط" : undefined}
                    pdf={f.pdf}
                    file={files[f.key]}
                    error={errors[f.key]}
                    onFile={(file) => {
                      setFiles((x) => ({ ...x, [f.key]: file }));
                      clearError(f.key);
                    }}
                    onError={(m) => setErrors((e) => ({ ...e, [f.key]: m }))}
                  />
                ),
              )}
              <div id="f-signature" className="sm:col-span-2">
                <Label text="التوقيع" />
                <SignatureInput
                  value={signature}
                  savedText="تم حفظ التوقيع"
                  onChange={(v) => {
                    setSignature(v);
                    clearError("signature");
                  }}
                />
                <ErrorText text={errors.signature} />
              </div>
            </Section>

            <p className="mt-6 rounded-xl bg-amber-50 p-4 text-sm leading-7 text-amber-900">{LICENSE_NOTE}</p>
            <div id="f-consent" className="mt-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  className="size-5 accent-brand-600"
                  checked={consent}
                  onChange={(e) => {
                    setConsent(e.target.checked);
                    clearError("consent");
                  }}
                />
                {LICENSE_CONSENT}
              </label>
              <ErrorText text={errors.consent} />
            </div>

            {(formError || Object.keys(errors).length > 0) && (
              <p role="alert" className="mt-4 flex items-center gap-2 rounded-xl bg-red-50 p-3 text-sm font-medium text-red-700">
                <AlertCircle className="size-5 shrink-0" /> {formError ?? "بعض الخانات ناقصة أو غير صحيحة، وهي محددة بالأحمر"}
              </p>
            )}
            <button type="button" className="btn-primary mt-4 w-full py-3.5 text-base" onClick={() => void submit()} disabled={busy}>
              {busy ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />} {busy ? "جارٍ الإرسال…" : "إرسال البيانات"}
            </button>
          </div>
        )}
        <ContactNumbers men={men} women={women} className="mt-5" />
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-3 rounded-xl bg-brand-50 px-4 py-2.5 font-bold text-brand-800">{title}</h3>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Label({ text, htmlFor, children }: { text: string; htmlFor?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
      <label htmlFor={htmlFor} className="text-sm font-semibold text-gray-700">
        {text} <span className="text-red-600">*</span>
      </label>
      {children}
    </div>
  );
}

function ErrorText({ text }: { text?: string }) {
  return text ? <p className="mt-1 text-xs font-medium text-red-600">{text}</p> : null;
}

function FieldRow({
  field: f,
  value,
  error,
  onChange,
}: {
  field: LicenseField;
  value: string | FormDate | undefined;
  error?: string;
  onChange: (v: string | FormDate) => void;
}) {
  const id = `i-${f.key}`;
  const bad = error && "border-red-400";
  if (f.type === "date") {
    const v = (value as FormDate | undefined) ?? EMPTY_DATE;
    const hijri = v.cal === "hijri";
    const now = hijri ? toHijri(new Date())[0] : new Date().getFullYear();
    const years = Array.from({ length: f.years[0] - f.years[1] + 1 }, (_, i) => now + f.years[0] - i);
    // الأقرب إلى اليوم أولاً في تاريخ الانتهاء
    if (f.years[0] > 0) years.reverse();
    const part = (k: "d" | "m" | "y", label: string, options: Array<[number, string]>) => (
      <select aria-label={`${f.label}: ${label}`} className={cn("input px-2", bad)} value={v[k]} onChange={(e) => onChange({ ...v, [k]: e.target.value })}>
        <option value="">{label}</option>
        {options.map(([n, t]) => (
          <option key={n} value={n}>
            {t}
          </option>
        ))}
      </select>
    );
    return (
      <div id={`f-${f.key}`}>
        <Label text={`${f.label} (${hijri ? "هجري" : "ميلادي"})`} />
        <div className="grid grid-cols-[1fr_1.5fr_1.2fr] gap-2">
          {part("d", "اليوم", Array.from({ length: hijri ? 30 : 31 }, (_, i) => [i + 1, String(i + 1)]))}
          {part("m", "الشهر", (hijri ? HIJRI_MONTHS : GREGORIAN_MONTHS).map((t, i) => [i + 1, t]))}
          {part("y", "السنة", years.map((y) => [y, String(y)]))}
        </div>
        <ErrorText text={error} />
        <button type="button" className="mt-1.5 text-xs font-semibold text-brand-700 underline" onClick={() => onChange(switchCalendar(v))}>
          {hijri ? "عندي التاريخ بالميلادي" : "عندي التاريخ بالهجري"}
        </button>
      </div>
    );
  }
  const v = (value as string | undefined) ?? "";
  if (f.type === "select") {
    return (
      <div id={`f-${f.key}`}>
        <Label text={f.label} htmlFor={id} />
        <select id={id} className={cn("input", bad)} value={v} onChange={(e) => onChange(e.target.value)}>
          <option value="">اختر</option>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ErrorText text={error} />
      </div>
    );
  }
  const none = Boolean(f.none) && v === NONE;
  return (
    <div id={`f-${f.key}`} className={f.wide ? "sm:col-span-2" : undefined}>
      <Label text={f.label} htmlFor={id}>
        {f.none && (
          <button
            type="button"
            aria-pressed={none}
            onClick={() => onChange(none ? "" : NONE)}
            className={cn(
              "rounded-full border px-3 py-0.5 text-xs font-semibold",
              none ? "border-brand-600 bg-brand-600 text-white" : "border-gray-300 text-gray-600 hover:bg-gray-50",
            )}
          >
            {NONE}
          </button>
        )}
      </Label>
      <input
        id={id}
        className={cn("input", bad, f.ltr && v && !none && "text-right")}
        dir={f.ltr && v && !none ? "ltr" : undefined}
        type={f.type === "email" ? "email" : f.type === "phone" ? "tel" : "text"}
        inputMode={f.type === "digits" || f.type === "id" ? "numeric" : undefined}
        maxLength={200}
        placeholder={f.placeholder}
        disabled={none}
        value={v}
        onChange={(e) => onChange(e.target.value)}
      />
      <ErrorText text={error} />
    </div>
  );
}

function FileRow({
  id,
  label,
  hint,
  pdf,
  file,
  error,
  onFile,
  onError,
}: {
  id: string;
  label: string;
  hint?: string;
  pdf?: boolean;
  file?: File;
  error?: string;
  onFile: (f: File) => void;
  onError: (m: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const pick = async (f: File) => {
    const isPdf = f.type === "application/pdf";
    if (isPdf ? !pdf : !f.type.startsWith("image/")) return onError(pdf ? "يُقبل ملف PDF أو صورة" : "يرجى اختيار صورة");
    setBusy(true);
    try {
      // الصور تُصغَّر وتُحوَّل إلى JPG في الجوال قبل الرفع
      const out = isPdf ? f : new File([await compressImage(f, 1800, 0.85)], f.name, { type: "image/jpeg" });
      if (out.size > MAX_LICENSE_FILE) return onError("حجم الملف أكبر من 10MB");
      onFile(out);
    } catch {
      onError("تعذر قراءة الصورة، جرّب صيغة JPG أو PNG");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div id={`f-${id}`}>
      <Label text={label} />
      <button
        type="button"
        onClick={() => ref.current?.click()}
        disabled={busy}
        className={cn(
          "flex w-full items-center gap-2 rounded-xl border border-dashed bg-white px-3.5 py-3 text-sm",
          error ? "border-red-400" : file ? "border-brand-400 text-brand-800" : "border-gray-300 text-gray-500",
        )}
      >
        {busy ? <Loader2 className="size-5 shrink-0 animate-spin" /> : file ? <FileCheck2 className="size-5 shrink-0" /> : <Upload className="size-5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate text-right">{file ? file.name : pdf ? "اختر صورة أو ملف PDF" : "اختر صورة"}</span>
        {file && <span className="shrink-0 text-xs font-semibold underline">تغيير</span>}
      </button>
      {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
      <ErrorText text={error} />
      <input
        ref={ref}
        type="file"
        className="hidden"
        aria-label={label}
        accept={pdf ? "image/*,application/pdf" : "image/*"}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void pick(f);
        }}
      />
    </div>
  );
}
