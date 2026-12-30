"use client";
import { useState } from "react";
import Link from "next/link";
import AssociationCard from "@/components/admin/AssociationCard";
import BackupsCard from "@/components/admin/BackupsCard";
import LetterheadCard from "@/components/admin/LetterheadCard";
import RestyleCard from "@/components/admin/RestyleCard";
import SanadCard from "@/components/admin/SanadCard";
import { Building2, ChevronLeft, ImagePlus, Loader2, MessageCircle, Save, Send, ShieldCheck, Trash2, Users } from "lucide-react";
import { PageHeader, useAdmin } from "@/components/admin/AdminShell";
import { toast } from "@/components/admin/toast";
import { confirmDialog } from "@/components/admin/confirm";
import { BUCKET_TEMPLATES } from "@/lib/types";
import { compressImage } from "@/lib/file-tools";
import { normalizeOrigin } from "@/lib/origin";
import type { AppSettings } from "@/lib/types";
import { cn, normalizeContactNumber, validateContactNumber } from "@/lib/utils";

type Preset = {
  name: string;
  note: string;
  values: Partial<AppSettings>;
};

const PRESETS: Preset[] = [
  {
    name: "بوابة عامة (JSON)",
    note: "أي بوابة تستقبل JSON مع توكن في الترويسة.",
    values: {
      whatsapp_endpoint: "https://your-gateway.example.com/api/send",
      whatsapp_text_endpoint: null,
      whatsapp_body_format: "json",
      whatsapp_auth_header: "Authorization",
      whatsapp_token_prefix: "Bearer ",
      whatsapp_body_template: JSON.stringify(
        { phone: "{{phone}}", message: "{{message}}", media_url: "{{media_url}}", file_name: "{{file_name}}" },
        null,
        2,
      ),
      whatsapp_text_body_template: JSON.stringify({ phone: "{{phone}}", message: "{{message}}" }, null, 2),
    },
  },
  {
    name: "UltraMsg",
    note: "استبدل INSTANCE_ID برقم المثيل، وضع التوكن في خانة التوكن.",
    values: {
      whatsapp_endpoint: "https://api.ultramsg.com/INSTANCE_ID/messages/image",
      whatsapp_text_endpoint: "https://api.ultramsg.com/INSTANCE_ID/messages/chat",
      whatsapp_body_format: "form",
      whatsapp_auth_header: "",
      whatsapp_token_prefix: "",
      whatsapp_body_template: JSON.stringify(
        { token: "{{token}}", to: "{{phone_plus}}", image: "{{image_url}}", caption: "{{message}}" },
        null,
        2,
      ),
      whatsapp_text_body_template: JSON.stringify({ token: "{{token}}", to: "{{phone_plus}}", body: "{{message}}" }, null, 2),
    },
  },
  {
    name: "WhatsApp Cloud API (Meta)",
    note: "استبدل PHONE_NUMBER_ID. تنبيه: Meta تشترط قوالب رسائل معتمدة لبدء المحادثة.",
    values: {
      whatsapp_endpoint: "https://graph.facebook.com/v21.0/PHONE_NUMBER_ID/messages",
      whatsapp_text_endpoint: null,
      whatsapp_body_format: "json",
      whatsapp_auth_header: "Authorization",
      whatsapp_token_prefix: "Bearer ",
      whatsapp_body_template: JSON.stringify(
        {
          messaging_product: "whatsapp",
          to: "{{phone}}",
          type: "document",
          document: { link: "{{pdf_url}}", filename: "{{file_name}}", caption: "{{message}}" },
        },
        null,
        2,
      ),
      whatsapp_text_body_template: JSON.stringify(
        { messaging_product: "whatsapp", to: "{{phone}}", type: "text", text: { body: "{{message}}" } },
        null,
        2,
      ),
    },
  },
];

export default function SettingsPage() {
  const { can } = useAdmin();
  // من يملك صلاحية النسخ الاحتياطية فقط لا تظهر له بقية الإعدادات
  if (can("settings.manage")) return <SettingsForm />;
  return (
    <div className="max-w-3xl">
      <PageHeader title="الإعدادات" />
      <BackupsCard />
    </div>
  );
}

function SettingsForm() {
  const { supabase, settings, reloadSettings, access, can } = useAdmin();
  const [s, setS] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [testPhone, setTestPhone] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setS((x) => ({ ...x, [k]: v }));

  const save = async (patch: Partial<AppSettings> = {}): Promise<boolean> => {
    const next = { ...s, ...patch };
    const fail = (msg: string) => {
      toast(msg, "error");
      return false;
    };
    for (const k of ["whatsapp_body_template", "whatsapp_text_body_template"] as const) {
      try {
        JSON.parse(next[k] || "{}");
      } catch {
        return fail("قالب جسم الطلب يجب أن يكون JSON صالحاً");
      }
    }
    if (!next.contract_year || next.contract_year < 2000) return fail("سنة العقد غير صحيحة");
    if (next.public_base_url?.trim()) {
      const origin = normalizeOrigin(next.public_base_url);
      if (!origin) return fail("رابط المنصة العام غير صحيح، مثال: https://mithaq.q-h.sa");
      next.public_base_url = origin;
    }
    next.contact_men = normalizeContactNumber(next.contact_men) || null;
    next.contact_women = normalizeContactNumber(next.contact_women) || null;
    if (validateContactNumber(next.contact_men ?? "")) return fail("رقم تواصل الرجال غير صحيح");
    if (validateContactNumber(next.contact_women ?? "")) return fail("رقم تواصل النساء غير صحيح");
    next.license_materials_url = next.license_materials_url?.trim() || null;
    if (next.license_materials_url && !/^https:\/\/\S+$/i.test(next.license_materials_url)) return fail("رابط المواد العلمية يجب أن يبدأ بـ https://");
    setSaving(true);
    // متغيرات العقد تُدار من محرر العقد، والكليشة تُحفظ من بطاقتها، فلا تُرسل من هنا حتى لا تُستبدل بنسخة قديمة
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, contract_variables, letterhead_enabled, letterhead_path, letterhead_margins, ...rest } = next;
    const { error } = await supabase
      .from("app_settings")
      .update({ ...rest, public_base_url: rest.public_base_url || null, whatsapp_text_endpoint: rest.whatsapp_text_endpoint?.trim() || null })
      .eq("id", 1);
    setSaving(false);
    if (error) return fail(error.message);
    setS(next);
    await reloadSettings();
    toast("تم حفظ الإعدادات");
    return true;
  };

  const [logoBusy, setLogoBusy] = useState(false);
  const logoSrc = settings.logo_path ? `/api/sign/asset?kind=logo&v=${encodeURIComponent(settings.logo_path)}` : null;

  /** رفع شعار الجمعية (يُحفظ مباشرة) */
  const uploadLogo = async (file: File) => {
    if (!file.type.startsWith("image/")) return toast("اختر صورة (PNG أو JPG أو SVG)", "error");
    setLogoBusy(true);
    try {
      // نحافظ على الشفافية للصور الصغيرة، ونضغط الكبيرة فقط
      const keep = file.size <= 1.5 * 1024 * 1024 || file.type === "image/svg+xml";
      const blob: Blob = keep ? file : await compressImage(file);
      const ext = keep ? (file.type === "image/svg+xml" ? "svg" : file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg") : "jpg";
      const path = `branding/logo-${Date.now()}.${ext}`;
      const store = supabase.storage.from(BUCKET_TEMPLATES);
      const { error } = await store.upload(path, blob, { contentType: keep ? file.type : "image/jpeg", upsert: true });
      if (error) throw error;
      const { error: e2 } = await supabase.from("app_settings").update({ logo_path: path }).eq("id", 1);
      if (e2) throw e2;
      if (settings.logo_path) void store.remove([settings.logo_path]);
      await reloadSettings();
      setS((x) => ({ ...x, logo_path: path }));
      toast("تم رفع الشعار");
    } catch (e) {
      const msg = (e as Error).message;
      toast(msg.includes("logo_path") ? "يرجى تشغيل ملف التحديث 003_logo.sql في Supabase أولاً" : "تعذر رفع الشعار: " + msg, "error");
    } finally {
      setLogoBusy(false);
    }
  };

  const removeLogo = async () => {
    if (!settings.logo_path) return;
    const ok = await confirmDialog({ title: "تأكيد حذف الشعار", message: "سيُزال الشعار من صفحة التوقيع ومن العقود الجديدة.", danger: true });
    if (!ok) return;
    const { error } = await supabase.from("app_settings").update({ logo_path: null }).eq("id", 1);
    if (error) return toast(error.message, "error");
    void supabase.storage.from(BUCKET_TEMPLATES).remove([settings.logo_path]);
    await reloadSettings();
    setS((x) => ({ ...x, logo_path: null }));
    toast("تم حذف الشعار");
  };

  const [testKind, setTestKind] = useState<"notice" | "invite" | "contract">("contract");
  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/admin/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test", phone: testPhone, test_kind: testKind }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      setTestResult(`${d.ok ? "✓ نجح الإرسال" : "✗ فشل الإرسال"} — HTTP ${d.status}\n${d.response ?? ""}`);
    } catch (e) {
      setTestResult("✗ " + (e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="الإعدادات"
        actions={
          <button className="btn-primary" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} حفظ الإعدادات
          </button>
        }
      />

      <Section icon={Building2} title="بيانات الجهة والعقود">
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-dashed border-gray-300 p-4">
          <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gray-50 ring-1 ring-gray-200">
            {logoSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoSrc} alt="شعار الجمعية" className="max-h-full max-w-full object-contain p-1" />
            ) : (
              <ImagePlus className="size-8 text-gray-300" />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <p className="font-semibold text-gray-900">شعار الجمعية</p>
            <p className="text-xs text-gray-500">يظهر في رأس صفحة التوقيع ولوحة التحكم، وأعلى العقود التي لا تحتوي على كليشة. يُفضّل PNG بخلفية شفافة.</p>
            <div className="flex flex-wrap gap-2">
              <label className={cn("btn-outline cursor-pointer px-3 py-1.5 text-xs", logoBusy && "pointer-events-none opacity-50")}>
                {logoBusy ? <Loader2 className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />}
                {settings.logo_path ? "تغيير الشعار" : "رفع الشعار"}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void uploadLogo(f);
                  }}
                />
              </label>
              {settings.logo_path && (
                <button type="button" className="btn-ghost px-3 py-1.5 text-xs text-red-600" onClick={removeLogo}>
                  <Trash2 className="size-3.5" /> حذف
                </button>
              )}
            </div>
          </div>
        </div>
        <Toggle
          checked={s.logo_on_contract !== false}
          onChange={(v) => set("logo_on_contract", v)}
          label="إظهار الشعار أعلى العقد"
          hint="يُطبّق على العقود المكتوبة بالمحرر بدون كليشة (الكليشة تحتوي عادةً على الشعار)"
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="اسم الجهة / الجمعية">
            <input className="input" value={s.org_name} onChange={(e) => set("org_name", e.target.value)} />
          </Field>
          <Field label="سنة العقود الحالية" hint="تُستخدم في تسمية الملفات ومتابعة التوقيع">
            <input className="input" type="number" value={s.contract_year} onChange={(e) => set("contract_year", Number(e.target.value))} />
          </Field>
          <Field label="رابط المنصة العام" hint="يُستخدم في روابط التذكير (اتركه فارغاً لاستخدام الرابط الحالي)">
            <input
              className="input"
              dir="ltr"
              placeholder="https://mithaq.q-h.sa"
              value={s.public_base_url ?? ""}
              onChange={(e) => set("public_base_url", e.target.value)}
            />
          </Field>
          <Field label="رمز الدولة الافتراضي">
            <input className="input" dir="ltr" value={s.default_country_code} onChange={(e) => set("default_country_code", e.target.value.replace(/\D/g, ""))} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="رقم تواصل الرجال" hint="يظهر في الصفحة الرئيسية وصفحة توقيع العقد (اتركه فارغاً لإخفائه)">
            <input
              className="input"
              type="tel"
              dir="ltr"
              placeholder="05XXXXXXXX"
              value={s.contact_men ?? ""}
              onChange={(e) => set("contact_men", e.target.value)}
            />
          </Field>
          <Field label="رقم تواصل النساء" hint="يظهر في الصفحة الرئيسية وصفحة توقيع العقد (اتركه فارغاً لإخفائه)">
            <input
              className="input"
              type="tel"
              dir="ltr"
              placeholder="05XXXXXXXX"
              value={s.contact_women ?? ""}
              onChange={(e) => set("contact_women", e.target.value)}
            />
          </Field>
        </div>
        <Field
          label="رابط المواد العلمية"
          hint="يظهر أعلى استمارة الرخصة المهنية (اتركه فارغاً لإخفائه). استخدم رابط مشاركة من نوع «أي شخص لديه الرابط» ليفتح للمتقدمين دون تسجيل دخول"
        >
          <input
            className="input"
            dir="ltr"
            placeholder="https://"
            value={s.license_materials_url ?? ""}
            onChange={(e) => set("license_materials_url", e.target.value)}
          />
        </Field>
        <Field label="نص الإقرار الإلزامي قبل التوقيع">
          <input className="input" value={s.consent_text} onChange={(e) => set("consent_text", e.target.value)} />
        </Field>
      </Section>

      <LetterheadCard />
      <RestyleCard refresh={`${settings.letterhead_enabled}|${settings.letterhead_path}|${JSON.stringify(settings.letterhead_margins)}`} />

      <AssociationCard>
        <Toggle
          checked={Boolean(s.approval_required_all)}
          onChange={(v) => set("approval_required_all", v)}
          label="كل العقود تنتظر اعتماد الجمعية وتوقيعها قبل إرسالها"
          hint="عند التعطيل: لا ينتظر الاعتماد إلا عقود غير المسجلين. يُحفظ بزر «حفظ الإعدادات» أعلى الصفحة"
        />
      </AssociationCard>

      <Section icon={ShieldCheck} title="التحقق من الموظفين">
        <Toggle
          checked={s.allow_unregistered}
          onChange={(v) => set("allow_unregistered", v)}
          label="السماح لغير المسجلين في القائمة بالتوقيع"
          hint="عند التعطيل: لا يمكن التوقيع إلا لمن رُفعت بياناته من الإدارة"
        />
        <Toggle
          checked={s.strict_id_validation}
          onChange={(v) => set("strict_id_validation", v)}
          label="التحقق الصارم من رقم الهوية/الإقامة"
          hint="10 أرقام تبدأ بـ 1 أو 2 مع التحقق من صحة الرقم"
        />
      </Section>

      <Section icon={MessageCircle} title="الربط مع واتساب (WhatsApp Integration)">
        <Toggle
          checked={s.whatsapp_enabled}
          onChange={(v) => set("whatsapp_enabled", v)}
          label="تفعيل الإرسال التلقائي عبر بوابة واتساب"
          hint="عند التعطيل يُستخدم الإرسال اليدوي عبر واتساب ويب (wa.me) كخيار احتياطي"
        />

        <SanadCard settings={s} onSave={save} />

        <div>
          <p className="label">بوابات أخرى</p>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className="btn-outline px-3 py-1.5 text-xs"
                title={p.note}
                onClick={() => {
                  setS((x) => ({ ...x, ...p.values }));
                  toast(p.note, "info");
                }}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        <div className={cn("space-y-4", !s.whatsapp_enabled && "opacity-60")}>
          <Field label="رابط البوابة (API Endpoint / Webhook URL) — لإرسال العقد مع الملف">
            <input className="input" dir="ltr" value={s.whatsapp_endpoint ?? ""} onChange={(e) => set("whatsapp_endpoint", e.target.value)} />
          </Field>
          <Field label="رابط الرسائل النصية (اختياري — للتذكير)">
            <input
              className="input"
              dir="ltr"
              placeholder="نفس الرابط أعلاه إن تُرك فارغاً"
              value={s.whatsapp_text_endpoint ?? ""}
              onChange={(e) => set("whatsapp_text_endpoint", e.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="التوكن (Token)">
              <input className="input" dir="ltr" type="password" autoComplete="off" value={s.whatsapp_token ?? ""} onChange={(e) => set("whatsapp_token", e.target.value)} />
            </Field>
            <Field label="ترويسة التوثيق">
              <input className="input" dir="ltr" placeholder="Authorization" value={s.whatsapp_auth_header} onChange={(e) => set("whatsapp_auth_header", e.target.value)} />
            </Field>
            <Field label="بادئة التوكن">
              <input className="input" dir="ltr" value={s.whatsapp_token_prefix} onChange={(e) => set("whatsapp_token_prefix", e.target.value)} />
            </Field>
          </div>
          <Field label="صيغة جسم الطلب">
            <select className="input" value={s.whatsapp_body_format} onChange={(e) => set("whatsapp_body_format", e.target.value as "json" | "form")}>
              <option value="json">JSON</option>
              <option value="form">Form (x-www-form-urlencoded)</option>
            </select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="جسم الطلب — رسالة العقد (مع ملف)">
              <textarea
                className="input min-h-40 font-mono text-xs"
                dir="ltr"
                value={s.whatsapp_body_template}
                onChange={(e) => set("whatsapp_body_template", e.target.value)}
              />
            </Field>
            <Field label="جسم الطلب — رسالة نصية (التذكير)">
              <textarea
                className="input min-h-40 font-mono text-xs"
                dir="ltr"
                value={s.whatsapp_text_body_template}
                onChange={(e) => set("whatsapp_text_body_template", e.target.value)}
              />
            </Field>
          </div>
          <p className="rounded-xl bg-gray-50 p-3 text-xs leading-6 text-gray-600" dir="ltr">
            {"{{phone}} {{phone_plus}} {{message}} {{media_url}} {{image_url}} {{pdf_url}} {{file_name}} {{token}} {{message_oneline}} {{org}} {{name}} {{sign_url}} {{sign_token}}"}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="رسالة إرسال العقد الموقع" hint="{{الاسم}} {{الجهة}} {{الوظيفة}} {{رابط_العقد}}">
            <textarea className="input min-h-28" value={s.whatsapp_contract_message} onChange={(e) => set("whatsapp_contract_message", e.target.value)} />
          </Field>
          <Field label="رسالة التذكير" hint="{{الاسم}} {{الجهة}} {{الوظيفة}} {{رابط_التوقيع}}">
            <textarea className="input min-h-28" value={s.whatsapp_reminder_message} onChange={(e) => set("whatsapp_reminder_message", e.target.value)} />
          </Field>
        </div>

        <div className="rounded-xl border border-gray-200 p-3">
          <p className="label">تجربة الإرسال (بعد حفظ الإعدادات)</p>
          <div className="flex flex-wrap gap-2">
            <select className="input w-auto shrink-0" aria-label="نوع الرسالة" value={testKind} onChange={(e) => setTestKind(e.target.value as typeof testKind)}>
              <option value="contract">عقد PDF</option>
              <option value="invite">دعوة</option>
              <option value="notice">رسالة</option>
            </select>
            <input className="input min-w-40 flex-1" dir="ltr" placeholder="05XXXXXXXX" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} />
            <button className="btn-whatsapp shrink-0" onClick={test} disabled={testing || !testPhone}>
              {testing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} إرسال تجربة
            </button>
          </div>
          {testResult && <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-gray-50 p-2 text-xs text-gray-700" dir="ltr">{testResult}</pre>}
        </div>
      </Section>
      {access.is_super && (
        <Link href="/admin/users" className="card mb-4 flex items-center gap-2 p-5 font-bold text-gray-900 hover:bg-gray-50">
          <Users className="size-5 text-brand-600" /> <span className="flex-1">المستخدمون وصلاحياتهم</span>
          <ChevronLeft className="size-5 text-gray-400" />
        </Link>
      )}
      {can("backups.manage") && <BackupsCard />}
      {access.is_super && (
        <p className="text-xs text-gray-500">
          نقل البيانات من المنصة القديمة (Supabase):{" "}
          <Link href="/admin/migrate" className="text-brand-600 underline">
            صفحة النقل
          </Link>
        </p>
      )}
    </div>
  );
}

function Section({ icon: Icon, title, children }: { icon: typeof Building2; title: string; children: React.ReactNode }) {
  return (
    <section className="card mb-4 space-y-4 p-5">
      <h2 className="flex items-center gap-2 font-bold text-gray-900">
        <Icon className="size-5 text-brand-600" /> {title}
      </h2>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
    </div>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-gray-200 p-3">
      <span>
        <span className="block text-sm font-semibold text-gray-800">{label}</span>
        {hint && <span className="block text-xs text-gray-500">{hint}</span>}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="h-6 w-11 rounded-full bg-gray-300 transition peer-checked:bg-brand-600" />
        <span className="absolute right-0.5 top-0.5 size-5 rounded-full bg-white shadow transition peer-checked:-translate-x-5" />
      </span>
    </label>
  );
}
