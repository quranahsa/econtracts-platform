"use client";
import type { DbClient as SupabaseClient } from "@/lib/db/client-types";
import { BUCKET_SIGNED, type AppSettings, type AssociationSignatory } from "./types";
import { normalizeOrigin } from "./origin";
import { COMPLETE_PROFILE_MESSAGE, fillVariables, waMeLink } from "./utils";

export function siteBase(settings: AppSettings): string {
  return normalizeOrigin(settings.public_base_url) ?? window.location.origin;
}

export function signLink(settings: AppSettings, inviteToken: string): string {
  return `${siteBase(settings)}/sign?t=${inviteToken}`;
}

async function callWhatsApp(body: Record<string, unknown>) {
  const res = await fetch("/api/admin/whatsapp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "تعذر الإرسال");
  return data as { ok: boolean; channel: "api" | "manual"; manual_url?: string; error?: string };
}

/**
 * تذكير موظف بالتوقيع:
 * - عند تفعيل البوابة: إرسال تلقائي عبر API.
 * - وإلا: فتح واتساب ويب (wa.me) فوراً برسالة جاهزة (يُفتح قبل أي انتظار لتجنب حظر النوافذ المنبثقة).
 */
export async function sendReminder(
  settings: AppSettings,
  emp: { id: string; full_name: string; phone: string | null; invite_token: string; role_name?: string | null },
): Promise<"api" | "manual"> {
  if (!emp.phone) throw new Error("لا يوجد رقم جوال لهذا الموظف، أضفه من قسم الموظفين");
  if (!settings.whatsapp_enabled || !settings.whatsapp_endpoint) {
    const msg = fillVariables(
      settings.whatsapp_reminder_message,
      {
        الاسم: emp.full_name,
        الجهة: settings.org_name,
        الوظيفة: emp.role_name ?? "",
        السنة: String(settings.contract_year),
        رابط_التوقيع: signLink(settings, emp.invite_token),
      },
      false,
    );
    window.open(waMeLink(emp.phone, msg), "_blank", "noopener");
    void callWhatsApp({ action: "reminder", employee_id: emp.id, force_manual: true }).catch(() => undefined);
    return "manual";
  }
  const r = await callWhatsApp({ action: "reminder", employee_id: emp.id });
  if (!r.ok) {
    if (r.manual_url) window.open(r.manual_url, "_blank", "noopener");
    throw new Error("فشل الإرسال عبر البوابة: " + (r.error ?? "").slice(0, 120));
  }
  return "api";
}

/** طلب إكمال بيانات الملف من الموظف عبر واتساب (مع رابط التوقيع الشخصي) */
export async function requestCompletion(
  settings: AppSettings,
  emp: { id: string; full_name: string; phone: string; invite_token: string; role_name?: string | null },
  missing: string[],
): Promise<"api" | "manual"> {
  if (!settings.whatsapp_enabled || !settings.whatsapp_endpoint) {
    const msg = fillVariables(
      COMPLETE_PROFILE_MESSAGE,
      {
        الاسم: emp.full_name || "",
        الجهة: settings.org_name,
        الناقص: missing.join("، "),
        رابط_التوقيع: signLink(settings, emp.invite_token),
      },
      false,
    );
    window.open(waMeLink(emp.phone, msg), "_blank", "noopener");
    void callWhatsApp({ action: "complete", employee_id: emp.id, force_manual: true }).catch(() => undefined);
    return "manual";
  }
  const r = await callWhatsApp({ action: "complete", employee_id: emp.id });
  if (!r.ok) {
    if (r.manual_url) window.open(r.manual_url, "_blank", "noopener");
    throw new Error("فشل الإرسال عبر البوابة: " + (r.error ?? "").slice(0, 120));
  }
  return "api";
}

export async function resendContract(settings: AppSettings, employeeId: string, forceManual = false) {
  const manual = forceManual || !settings.whatsapp_enabled || !settings.whatsapp_endpoint;
  // نفتح النافذة مسبقاً في الوضع اليدوي لتجنب حظرها
  const win = manual ? window.open("about:blank", "_blank") : null;
  try {
    const r = await callWhatsApp({ action: "contract", employee_id: employeeId, force_manual: manual });
    if (manual && r.manual_url) {
      if (win) win.location.href = r.manual_url;
      else window.open(r.manual_url, "_blank");
      return "manual" as const;
    }
    if (!r.ok) throw new Error("فشل الإرسال عبر البوابة: " + (r.error ?? "").slice(0, 120));
    return "api" as const;
  } catch (e) {
    win?.close();
    throw e;
  }
}

export async function downloadSigned(supabase: SupabaseClient, path: string, fileName: string) {
  const { data, error } = await supabase.storage.from(BUCKET_SIGNED).createSignedUrl(path, 300, { download: fileName });
  if (error || !data) throw new Error(`تعذر تحميل الملف: ${error?.message ?? "رد غير متوقع"}`);
  const a = document.createElement("a");
  a.href = data.signedUrl;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function openSigned(supabase: SupabaseClient, path: string) {
  const win = window.open("about:blank", "_blank");
  const { data, error } = await supabase.storage.from(BUCKET_SIGNED).createSignedUrl(path, 600);
  if (error || !data) {
    win?.close();
    throw new Error(`تعذر فتح الملف: ${error?.message ?? "رد غير متوقع"}`);
  }
  if (win) win.location.href = data.signedUrl;
}

/** جلب جميع الصفوف على دفعات (لتجاوز حد 1000 صف) */
export async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// تعديل بيانات الموظفين الموقّعين
// ---------------------------------------------------------------------------
interface WaResult {
  ok: boolean;
  channel: "api" | "manual";
  status?: string;
  manual_url?: string;
  error?: string;
}

async function callEdit<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/edit-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "تعذر تنفيذ الطلب");
  return data as T;
}

/** يفتح نافذة واتساب مسبقاً في الوضع اليدوي (لتجنّب حظر النوافذ المنبثقة) ثم يوجّهها للرابط */
async function withManualWindow(settings: AppSettings, run: (manual: boolean) => Promise<WaResult | undefined>) {
  const manual = !settings.whatsapp_enabled || !settings.whatsapp_endpoint;
  const win = manual ? window.open("about:blank", "_blank") : null;
  try {
    const r = await run(manual);
    if (r?.manual_url && (manual || !r.ok)) {
      if (win) win.location.href = r.manual_url;
      else window.open(r.manual_url, "_blank");
    } else win?.close();
    if (r && !r.ok && !manual) throw new Error("تم الحفظ لكن فشل الإرسال عبر البوابة: " + (r.error ?? "").slice(0, 120));
    return r;
  } catch (e) {
    win?.close();
    throw e;
  }
}

/** إرسال رابط تعديل مباشر للموظف (صالح 7 أيام، لمرة واحدة) */
export function sendEditLink(settings: AppSettings, employeeId: string) {
  return withManualWindow(settings, (manual) =>
    callEdit<WaResult & { link: string }>({ action: "link", employee_id: employeeId, force_manual: manual }),
  );
}

export function rejectEditRequest(settings: AppSettings, id: string, reason: string) {
  return withManualWindow(settings, (manual) => callEdit<WaResult>({ action: "reject", id, reason, force_manual: manual }));
}

/** اعتماد الطلب: تطبيق التعديل، تحديث ملف العقد الموقّع إن أمكن، ثم إرسال رسالة التأكيد */
export function approveEditRequest(
  settings: AppSettings,
  id: string,
  onStep?: (s: string) => void,
): Promise<{ regenerated: boolean } & Partial<WaResult>> {
  return withManualWindow(settings, async (manual) => {
    onStep?.("جارٍ حفظ التعديل…");
    const r = await callEdit<{
      regen?: import("./contract-regen").RegenPayloadClient;
      secret?: string;
      data?: { full_name: string; phone: string; email: string | null };
      whatsapp?: WaResult;
    }>({ action: "approve", id, force_manual: manual });
    if (r.regen && r.secret && r.data) {
      onStep?.("جارٍ تحديث ملف العقد الموقّع…");
      const { regenerateAndUpload } = await import("./contract-regen");
      await regenerateAndUpload(r.regen, r.data, settings.org_name, settings.default_country_code);
      onStep?.("جارٍ إرسال التأكيد…");
      const w = await callEdit<WaResult>({ action: "finish", id, secret: r.secret, force_manual: manual });
      return { ...w, regenerated: true };
    }
    return { ...(r.whatsapp ?? { ok: true, channel: "manual" }), regenerated: false };
  }) as Promise<{ regenerated: boolean } & Partial<WaResult>>;
}

// ---------------------------------------------------------------------------
// اعتماد العقود بتوقيع الجمعية
// ---------------------------------------------------------------------------
async function callAssociation<T>(body?: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/association", {
    cache: "no-store",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "تعذر تنفيذ الطلب");
  return data as T;
}

/** موقّع الجمعية الافتراضي المحفوظ في الإعدادات */
export function loadSignatory() {
  return callAssociation<{ name: string; title: string; signature_data_url: string | null; stamp_data_url: string | null }>();
}

/** حفظ ختم الجمعية، أو حذفه بـ null */
export function saveStamp(stamp: string | null) {
  return callAssociation<{ ok: boolean }>({ action: "save_stamp", association: { stamp_data_url: stamp } });
}

export function saveSignatory(association: Omit<AssociationSignatory, "signature_data_url"> & { signature_data_url: string | null }) {
  return callAssociation<{ ok: boolean }>({ action: "save", association });
}

/** اعتماد العقد: إصدار ملفه بتوقيع الجمعية في المتصفح، رفعه، ثم إرساله للموظف عبر واتساب */
export function signContract(
  settings: AppSettings,
  contractId: string,
  association: AssociationSignatory,
  opts: { send: boolean; bulk?: boolean; onStep?: (s: string) => void },
) {
  const run = async (manual: boolean) => {
    opts.onStep?.("جارٍ إصدار العقد بتوقيع الجمعية…");
    const p = await callAssociation<import("./contract-regen").AssociationPrepare>({ action: "prepare", contract_id: contractId });
    const signedAt = new Date();
    const { buildAssociationFiles, uploadContractFiles } = await import("./contract-regen");
    const files = await buildAssociationFiles(p, association, signedAt, settings.org_name, settings.default_country_code);
    opts.onStep?.("جارٍ رفع العقد…");
    await uploadContractFiles(p.bucket, p.uploads, files);
    opts.onStep?.(opts.send ? "جارٍ الاعتماد والإرسال…" : "جارٍ الاعتماد…");
    return callAssociation<WaResult>({
      action: "finish",
      contract_id: contractId,
      key: p.key,
      version: p.version,
      association,
      signed_at: signedAt.toISOString(),
      send: opts.send,
      force_manual: manual,
    });
  };
  const manual = !settings.whatsapp_enabled || !settings.whatsapp_endpoint;
  // دون إرسال، أو اعتماد جماعي بلا بوابة: لا تُفتح نوافذ واتساب
  if (!opts.send || (opts.bulk && manual)) return run(manual).then(() => undefined);
  return withManualWindow(settings, run);
}

/** رفض العقد: يُحذف العقد وملفاته وتصل للموظف رسالة */
export function rejectPendingContract(settings: AppSettings, contractId: string, reason: string) {
  return withManualWindow(settings, (manual) =>
    callEdit<WaResult>({ action: "reject_contract", contract_id: contractId, reason, force_manual: manual }),
  );
}

export interface RestyleItem {
  id: string;
  name: string;
  text_changed: boolean;
}

/** العقود الموقّعة التي ما زالت بشكل سابق (كليشة أو تنسيق) */
export async function loadRestyle(): Promise<{ total: number; unsupported: number; items: RestyleItem[] }> {
  const r = await fetch("/api/admin/restyle", { cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "تعذر قراءة العقود الموقّعة");
  return j;
}

/** يعيد إصدار عقد موقّع بالشكل الحالي، بنفس نصه وتواقيعه */
export async function restyleContract(settings: AppSettings, id: string): Promise<void> {
  const call = async (body: object) => {
    const r = await fetch("/api/admin/restyle", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? "تعذر تحديث العقد");
    return j;
  };
  const p = await call({ action: "prepare", id });
  if (p.done) return;
  const { regenerateAndUpload } = await import("./contract-regen");
  await regenerateAndUpload(p.regen, p.data, settings.org_name, settings.default_country_code);
  await call({ action: "finish", id, key: p.key, version: p.version });
}
