import "server-only";
import type { DbClient as SupabaseClient } from "@/lib/db/client-types";
import { BUCKET_SIGNED, type AppSettings } from "./types";
import { waMeLink } from "./utils";
import { sendWhatsApp } from "./whatsapp";

const LINK_TTL = 60 * 60 * 24 * 30;

export interface NotifyResult {
  ok: boolean;
  channel: "api" | "manual";
  status: "sent" | "failed" | "manual";
  manual_url?: string;
  error?: string;
}

/** روابط موقعة لنسخة العقد الحالية (PDF + صورة) */
export async function contractLinks(
  sb: SupabaseClient,
  c: { pdf_path: string | null; image_path: string | null; file_name: string },
): Promise<{ pdf?: string; image?: string; fileName: string }> {
  const store = sb.storage.from(BUCKET_SIGNED);
  const pdf = c.pdf_path ? (await store.createSignedUrl(c.pdf_path, LINK_TTL, { download: `${c.file_name}.pdf` })).data : null;
  const img = c.image_path ? (await store.createSignedUrl(c.image_path, LINK_TTL)).data : null;
  return { pdf: pdf?.signedUrl, image: img?.signedUrl, fileName: `${c.file_name}.pdf` };
}

/**
 * إرسال رسالة واتساب للموظف (عبر البوابة إن كانت مفعلة، وإلا رابط wa.me للإرسال اليدوي)
 * مع تسجيلها في سجل الرسائل.
 */
export async function notifyEmployee(
  sb: SupabaseClient,
  settings: AppSettings,
  p: {
    employeeId: string;
    contractId?: string | null;
    phone: string;
    message: string;
    name?: string;
    media?: { pdf?: string; image?: string; fileName?: string };
    forceManual?: boolean;
  },
): Promise<NotifyResult> {
  const useApi = settings.whatsapp_enabled && !!settings.whatsapp_endpoint && !p.forceManual;
  const kind = p.contractId ? "contract" : "reminder";
  if (!useApi) {
    await sb.from("whatsapp_logs").insert({
      employee_id: p.employeeId,
      contract_id: p.contractId ?? null,
      kind,
      channel: "manual",
      status: "opened",
    });
    return { ok: true, channel: "manual", status: "manual", manual_url: waMeLink(p.phone, p.message) };
  }
  const r = await sendWhatsApp(settings, {
    phone: p.phone,
    message: p.message,
    name: p.name,
    mediaUrl: p.media?.image,
    imageUrl: p.media?.image,
    pdfUrl: p.media?.pdf,
    fileName: p.media?.fileName,
  });
  await sb.from("whatsapp_logs").insert({
    employee_id: p.employeeId,
    contract_id: p.contractId ?? null,
    kind,
    channel: "api",
    status: r.ok ? "sent" : "failed",
    response: `${r.status} ${r.response}`.slice(0, 1000),
  });
  return r.ok
    ? { ok: true, channel: "api", status: "sent" }
    : { ok: false, channel: "api", status: "failed", error: r.response, manual_url: waMeLink(p.phone, p.message) };
}

export const EDIT_APPROVED_MESSAGE =
  "مرحباً {{الاسم}}، تم تعديل بياناتك لدى {{الجهة}} بنجاح.{{سطر_العقد}}";
export const EDIT_REJECTED_MESSAGE =
  "مرحباً {{الاسم}}، نعتذر، لم يتم اعتماد طلب تعديل بياناتك لدى {{الجهة}}.{{سبب}} للاستفسار يرجى التواصل مع الموارد البشرية.";
export const EDIT_LINK_MESSAGE =
  "مرحباً {{الاسم}}، يمكنك تعديل بياناتك لدى {{الجهة}} مباشرة عبر الرابط التالي (صالح لمدة 7 أيام): {{رابط_التعديل}}";

export const CONTRACT_REJECTED_MESSAGE =
  "مرحباً {{الاسم}}، نعتذر، لم تعتمد إدارة الموارد البشرية في {{الجهة}} العقد الذي وقّعته.{{سطر_السبب}}\nللاستفسار يرجى التواصل مع الموارد البشرية.";
