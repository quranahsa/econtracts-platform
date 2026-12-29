import "server-only";
import { SANAD_API } from "./sanad";
import type { AppSettings } from "./types";
import { fillVariables, waMeLink } from "./utils";

export interface WhatsAppPayload {
  phone: string; // دولي بدون +
  message: string;
  /** اسم المستلم (لمتغيرات القوالب المعتمدة) */
  name?: string;
  /** نوع الرسالة: invite = دعوة/تذكير بالتوقيع مع الرابط الشخصي (يستخدم "__invite" في قالب الرسائل النصية إن وُجد) */
  kind?: "invite";
  /** الرابط الشخصي للتوقيع */
  link?: string;
  mediaUrl?: string; // رابط الصورة (أو الملف) المرسل
  pdfUrl?: string;
  imageUrl?: string;
  fileName?: string;
}

export interface WhatsAppResult {
  ok: boolean;
  status: number;
  response: string;
}

function deepFill(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === "string") return fillVariables(value, vars, false);
  if (Array.isArray(value)) return value.map((v) => deepFill(v, vars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, deepFill(v, vars)]),
    );
  }
  return value;
}

/**
 * إرسال رسالة عبر بوابة واتساب عامة (UltraMsg / WATI / Whapi / بوابة مخصصة ...)
 * يتم بناء جسم الطلب من القالب المحفوظ في الإعدادات مع استبدال المتغيرات:
 * {{phone}} {{phone_plus}} {{message}} {{caption}} {{media_url}} {{pdf_url}} {{image_url}} {{file_name}} {{token}}
 */
/**
 * إرسال رسالة؛ إذا فشل إرسال الملف (PDF/صورة) يُعاد الإرسال تلقائياً كرسالة نصية تحتوي رابط العقد.
 */
export async function sendWhatsApp(
  settings: AppSettings,
  p: WhatsAppPayload,
  /** noFallback: للتجربة، حتى يظهر سبب فشل الملف بدل إخفائه خلف الرسالة البديلة */
  opts: { noFallback?: boolean } = {},
): Promise<WhatsAppResult> {
  const first = await sendWhatsAppOnce(settings, p);
  const hasMedia = Boolean(p.mediaUrl || p.imageUrl || p.pdfUrl);
  if (first.ok || opts.noFallback || !hasMedia || !settings.whatsapp_endpoint) return first;
  const fallback = await sendWhatsAppOnce(settings, { phone: p.phone, message: p.message, name: p.name, link: p.link });
  return {
    ok: fallback.ok,
    status: fallback.status,
    response: `تعذر إرسال الملف (${first.status}: ${first.response.slice(0, 300)})، ${fallback.ok ? "وأُرسل الرابط بدلاً منه" : "وفشل إرسال الرابط أيضاً: " + fallback.response.slice(0, 300)}`,
  };
}

// ---------------------------------------------------------------------------
// قاطع الدائرة (Circuit breaker): إذا تعطلت البوابة لا ننتظر 10 ثوانٍ في كل طلب،
// بل نتوقف عن مراسلتها دقيقة كاملة بعد 5 إخفاقات متتالية، ويستمر التطبيق (التوقيع يعمل والرسائل تُعاد لاحقاً من الطابور)
// ---------------------------------------------------------------------------
const gb = globalThis as unknown as { __ecWaBreaker?: { failures: number; openUntil: number } };
const breaker = (gb.__ecWaBreaker ??= { failures: 0, openUntil: 0 });
const BREAKER_THRESHOLD = 5;
const BREAKER_COOLDOWN_MS = 60_000;

export function whatsappCircuit() {
  return { open: breaker.openUntil > Date.now(), failures: breaker.failures };
}

const RETRYABLE = new Set([0, 408, 425, 429, 500, 502, 503, 504]);
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;

/** طلب واحد للبوابة مع Timeout، وإعادة المحاولة (Retry) عند الأخطاء المؤقتة بتأخير متزايد */
async function postWithRetry(endpoint: string, init: RequestInit): Promise<WhatsAppResult> {
  if (breaker.openUntil > Date.now()) {
    return { ok: false, status: 0, response: "بوابة واتساب متوقفة مؤقتاً (فشلت عدة مرات متتالية)، سيُعاد الإرسال لاحقاً" };
  }
  let last: WhatsAppResult = { ok: false, status: 0, response: "" };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(endpoint, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), cache: "no-store" });
      const text = (await res.text()).slice(0, 1000);
      last = { ok: res.ok, status: res.status, response: text };
    } catch (e) {
      const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      last = { ok: false, status: 0, response: timeout ? "انتهت مهلة الاتصال ببوابة واتساب" : e instanceof Error ? e.message : String(e) };
    }
    if (last.ok || !RETRYABLE.has(last.status) || attempt === MAX_ATTEMPTS) break;
    await new Promise((r) => setTimeout(r, last.status === 429 ? 2_000 * attempt : 500 * 3 ** (attempt - 1)));
  }
  if (last.ok) breaker.failures = 0;
  else if (RETRYABLE.has(last.status) && ++breaker.failures >= BREAKER_THRESHOLD) {
    breaker.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
    breaker.failures = 0;
  }
  return last;
}

async function sendWhatsAppOnce(settings: AppSettings, p: WhatsAppPayload): Promise<WhatsAppResult> {
  if (!settings.whatsapp_endpoint) {
    return { ok: false, status: 0, response: "لم يتم ضبط رابط بوابة واتساب" };
  }
  const vars: Record<string, string> = {
    phone: p.phone,
    phone_plus: "+" + p.phone,
    message: p.message,
    // لمتغيرات قوالب واتساب الرسمية (Meta/سند): لا تقبل أسطراً جديدة أو مسافات متتالية
    message_oneline: p.message.replace(/\s*\n+\s*/g, " — ").replace(/\s{4,}/g, "   ").slice(0, 1000),
    org: settings.org_name,
    name: (p.name ?? "").trim() || "الموظف",
    sign_url: p.link ?? "",
    // رمز الرابط الشخصي فقط (لأزرار الروابط الديناميكية في قوالب واتساب: https://.../sign?t={{1}})
    sign_token: (() => {
      try {
        return p.link ? new URL(p.link).searchParams.get("t") ?? "" : "";
      } catch {
        return "";
      }
    })(),
    caption: p.message,
    media_url: p.mediaUrl ?? p.imageUrl ?? p.pdfUrl ?? "",
    pdf_url: p.pdfUrl ?? "",
    image_url: p.imageUrl ?? "",
    file_name: p.fileName ?? "",
    token: settings.whatsapp_token ?? "",
  };

  const hasMedia = Boolean(p.mediaUrl || p.imageUrl || p.pdfUrl);
  const rawTemplate = hasMedia ? settings.whatsapp_body_template : settings.whatsapp_text_body_template || settings.whatsapp_body_template;
  const rawEndpoint = (!hasMedia && settings.whatsapp_text_endpoint) || settings.whatsapp_endpoint;
  let template: unknown;
  try {
    template = JSON.parse(rawTemplate || "{}");
  } catch {
    return { ok: false, status: 0, response: "قالب جسم الطلب ليس JSON صالحاً" };
  }
  // قالب الرسائل النصية قد يحتوي نسخة خاصة بالدعوات: { ..., "__invite": { ... } }
  if (template && typeof template === "object" && !Array.isArray(template)) {
    const t = template as Record<string, unknown>;
    const invite = t.__invite;
    template = !hasMedia && p.kind === "invite" && invite && typeof invite === "object"
      ? invite
      : Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith("__")));
  }
  const body = deepFill(template, vars) as Record<string, unknown>;
  const endpoint = fillVariables(rawEndpoint, vars, false);

  const headers: Record<string, string> = {};
  if (settings.whatsapp_token && settings.whatsapp_auth_header) {
    headers[settings.whatsapp_auth_header] = `${settings.whatsapp_token_prefix ?? ""}${settings.whatsapp_token}`;
  }

  // سند (SanadWA) يدعم مفتاح منع التكرار
  if (/sanadwa\.com/i.test(endpoint)) headers["Idempotency-Key"] = crypto.randomUUID();

  let init: RequestInit;
  if (settings.whatsapp_body_format === "form") {
    const form = new URLSearchParams();
    Object.entries(body).forEach(([k, v]) => form.append(k, typeof v === "string" ? v : JSON.stringify(v)));
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    init = { method: "POST", headers, body: form.toString() };
  } else {
    headers["Content-Type"] = "application/json";
    init = { method: "POST", headers, body: JSON.stringify(body) };
  }

  // نفس مفتاح منع التكرار في كل المحاولات، فلا تصل الرسالة مرتين إن نجحت محاولة سابقة دون رد
  return postWithRetry(endpoint, init);
}

/**
 * سند ترد بـ 200 عند قبول الرسالة فقط؛ وقد تفشل بعدها (مثلاً إذا تعذر على واتساب تنزيل ملف العقد).
 * تُستخدم في التجربة لقراءة الحالة الفعلية بعد ثوانٍ من الإرسال.
 */
export async function sanadDeliveryStatus(settings: AppSettings, sendResponse: string): Promise<{ failed: boolean; text: string } | null> {
  if (!/sanadwa\.com/i.test(settings.whatsapp_endpoint ?? "") || !settings.whatsapp_token) return null;
  // النص مقصوص إلى 1000 حرف فقد لا يكون JSON كاملاً
  const id = sendResponse.match(/"message_id"\s*:\s*"([^"]+)"/)?.[1];
  if (!id) return null;
  let status = "";
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 2_500));
    try {
      const res = await fetch(`${SANAD_API}/messages/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${settings.whatsapp_token.trim()}` },
        signal: AbortSignal.timeout(5_000),
        cache: "no-store",
      });
      if (!res.ok) continue;
      const { data } = (await res.json()) as { data?: { status?: string | null; error?: string | null } };
      status = data?.status ?? "";
      if (status === "failed") return { failed: true, text: `قبلت سند الرسالة ثم فشل تسليمها: ${data?.error ?? "بدون سبب"}` };
      if (status === "delivered" || status === "read") return { failed: false, text: "وصلت الرسالة إلى الجوال" };
    } catch {
      /* نحاول مرة أخرى */
    }
  }
  return { failed: false, text: "قبلت سند الرسالة، ولم يصل تأكيد التسليم بعد" };
}

export function messageVars(p: {
  name: string;
  orgName: string;
  role?: string;
  year?: number | string;
  contractUrl?: string;
  signUrl?: string;
}): Record<string, string> {
  return {
    الاسم: p.name,
    الجهة: p.orgName,
    الوظيفة: p.role ?? "",
    السنة: String(p.year ?? ""),
    رابط_العقد: p.contractUrl ?? "",
    رابط_التوقيع: p.signUrl ?? "",
  };
}

export { waMeLink };
