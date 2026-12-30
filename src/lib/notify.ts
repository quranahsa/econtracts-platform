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

// ---------------------------------------------------------------------------
// مهام الخلفية: إرسال نسخة العقد بعد التوقيع، والتذكير الجماعي
// ---------------------------------------------------------------------------

/** إرسال نسخة العقد الموقّع عبر بوابة واتساب (يُرمى خطأ عند الفشل ليُعاد لاحقاً من الطابور) */
export async function deliverSignedContract(
  sb: SupabaseClient,
  settings: AppSettings,
  contractId: string,
  opts: { finalAttempt: boolean },
): Promise<void> {
  const { data: c } = await sb
    .from("contracts")
    .select("id,employee_id,full_name,phone,role_name,contract_year,file_name,pdf_path,image_path,status,whatsapp_status,approval_status")
    .eq("id", contractId)
    .maybeSingle();
  if (!c || c.status !== "signed" || c.whatsapp_status === "sent" || c.approval_status === "pending") return;
  if (!settings.whatsapp_enabled || !settings.whatsapp_endpoint) {
    await sb.from("contracts").update({ whatsapp_status: "manual" }).eq("id", c.id);
    return;
  }
  const { fillVariables } = await import("./utils");
  const { messageVars } = await import("./whatsapp");
  const links = await contractLinks(sb, c);
  const message = fillVariables(
    settings.whatsapp_contract_message,
    messageVars({ name: c.full_name, orgName: settings.org_name, role: c.role_name, year: c.contract_year, contractUrl: links.pdf }),
    false,
  );
  const r = await notifyEmployee(sb, settings, {
    employeeId: c.employee_id,
    contractId: c.id,
    phone: c.phone,
    message,
    name: c.full_name,
    media: links,
  });
  if (r.ok) {
    await sb.from("contracts").update({ whatsapp_status: "sent", whatsapp_error: null }).eq("id", c.id);
    return;
  }
  await sb
    .from("contracts")
    .update({ whatsapp_status: opts.finalAttempt ? "failed" : "queued", whatsapp_error: (r.error ?? "").slice(0, 500) })
    .eq("id", c.id);
  throw new Error("WhatsApp send failed: " + (r.error ?? "").slice(0, 300));
}

/** تذكير موظف لم يوقّع (من التذكير الجماعي) */
export async function remindEmployee(
  sb: SupabaseClient,
  settings: AppSettings,
  employeeId: string,
  base: string,
): Promise<void> {
  const { data: emp } = await sb
    .from("employees")
    .select("id,national_id,full_name,phone,invite_token,reminders_sent,job_roles(name)")
    .eq("id", employeeId)
    .maybeSingle();
  if (!emp?.phone) return;
  // وقّع بعد إضافة المهمة؟ لا داعي للتذكير
  const { data: signed } = await sb
    .from("contracts")
    .select("id")
    .eq("employee_id", emp.id)
    .eq("contract_year", settings.contract_year)
    .eq("status", "signed")
    .limit(1);
  if (signed?.length) return;
  const { fillVariables } = await import("./utils");
  const { messageVars } = await import("./whatsapp");
  const signUrl = `${base}/sign?t=${emp.invite_token}`;
  const message = fillVariables(
    settings.whatsapp_reminder_message,
    messageVars({
      name: emp.full_name,
      orgName: settings.org_name,
      role: (emp.job_roles as { name?: string } | null)?.name ?? "",
      year: settings.contract_year,
      signUrl,
    }),
    false,
  );
  const r = await sendWhatsApp(settings, { phone: emp.phone, message, name: emp.full_name, kind: "invite", link: signUrl });
  await sb.from("whatsapp_logs").insert({
    employee_id: emp.id,
    kind: "reminder",
    channel: "api",
    status: r.ok ? "sent" : "failed",
    response: `${r.status} ${r.response}`.slice(0, 1000),
  });
  if (!r.ok) throw new Error("WhatsApp reminder failed: " + r.response.slice(0, 300));
  await sb
    .from("employees")
    .update({ reminders_sent: (emp.reminders_sent ?? 0) + 1, last_reminded_at: new Date().toISOString() })
    .eq("national_id", emp.national_id);
}
