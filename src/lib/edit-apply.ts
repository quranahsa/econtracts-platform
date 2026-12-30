import "server-only";
import type { DbClient as SupabaseClient } from "@/lib/db/client-types";
import { newSecret, sha256 } from "./server-data";
import { toPublicTemplate } from "./template-public";
import { BUCKET_SIGNED, type AssociationSignatory, type AppSettings, type ContractTemplate, type ContractVariable, type PublicTemplate, type RestyledLook, type TemplateSnapshot } from "./types";
import {
  contractFileName,
  fillVariables,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  validateEmail,
  validateFullName,
  validatePhone,
} from "./utils";
import { contractLinks, EDIT_APPROVED_MESSAGE, EDIT_REJECTED_MESSAGE, notifyEmployee, type NotifyResult } from "./notify";

export interface EditData {
  full_name: string;
  phone: string;
  email: string | null;
}

/** تنظيف بيانات التعديل والتحقق منها. تُرجع رسالة خطأ أو البيانات */
export function cleanEditData(raw: Partial<Record<keyof EditData, string | null>>, cc: string): EditData | string {
  const full_name = normalizeName(raw.full_name ?? "");
  const phone = normalizePhone(raw.phone ?? "", cc);
  const email = normalizeEmail(raw.email ?? "");
  const err = validateFullName(full_name) || validatePhone(phone) || validateEmail(email);
  if (err) return err;
  return { full_name, phone, email };
}

export interface RegenPayload {
  template: PublicTemplate;
  signature_data_url: string;
  signed_at: string;
  year: number;
  role_name: string;
  national_id: string;
  national_address: string | null;
  association: (AssociationSignatory & { signed_at: string }) | null;
  uploads: Record<"pdf" | "image", { path: string; token: string }>;
  bucket: string;
}

/** العقد الموقّع للسنة الحالية لموظف */
export async function currentSignedContract(sb: SupabaseClient, employeeId: string, year: number) {
  const { data } = await sb
    .from("contracts")
    .select("*")
    .eq("employee_id", employeeId)
    .eq("contract_year", year)
    .eq("status", "signed")
    .maybeSingle();
  return data;
}

/**
 * تطبيق التعديل على سجل الموظف وسجل العقد (الاسم/الجوال/البريد + اسم الملف).
 * يُرجع بيانات إعادة توليد ملف العقد إن أمكن (القالب لم يتغير منذ التوقيع).
 * إن عدّل الموظف بنفسه (byEmployee) عقداً وقّعته الجمعية، يسقط توقيعها ويعود العقد للاعتماد:
 * لا يُطبع توقيع الجمعية على بيانات لم تراجعها، ولا تُرسل صورة توقيعها إلى متصفح الموظف.
 */
export async function applyEdit(
  sb: SupabaseClient,
  settings: AppSettings,
  employeeId: string,
  data: EditData,
  opts: { byEmployee?: boolean } = {},
): Promise<{ contract: Record<string, unknown> | null; regen: RegenPayload | null }> {
  const { error } = await sb.from("employees").update({ full_name: data.full_name, phone: data.phone, email: data.email }).eq("id", employeeId);
  if (error) throw new Error("تعذر تحديث بيانات الموظف: " + error.message);

  const c = await currentSignedContract(sb, employeeId, settings.contract_year);
  if (!c) return { contract: null, regen: null };
  const file_name = contractFileName(data.full_name, c.contract_year);
  await sb.from("contracts").update({ full_name: data.full_name, phone: data.phone, email: data.email, file_name }).eq("id", c.id);
  c.file_name = file_name;

  // إعادة توليد الملف ممكنة فقط إذا كان القالب كما هو وقت التوقيع
  const source = await loadRegenSource(sb, settings, c);
  if (!source) return { contract: c, regen: null };

  let association: RegenPayload["association"] = null;
  if (c.assoc_signed_at && opts.byEmployee) {
    const old = [c.pdf_path, c.image_path, c.assoc_signature_path, c.assoc_stamp_path, c.signed_pdf_path, c.signed_image_path].filter(Boolean) as string[];
    const reset = {
      approval_status: "pending",
      pdf_path: c.original_pdf_path,
      image_path: c.original_image_path,
      original_pdf_path: null,
      original_image_path: null,
      signed_pdf_path: null,
      signed_image_path: null,
      assoc_name: null,
      assoc_title: null,
      assoc_signature_path: null,
      assoc_stamp_path: null,
      assoc_signed_at: null,
      assoc_signed_by: null,
    };
    const { error: re } = await sb.from("contracts").update(reset).eq("id", c.id);
    if (re) throw new Error("تعذر تحديث العقد: " + re.message);
    Object.assign(c, reset);
    await sb.storage.from(BUCKET_SIGNED).remove(old);
  } else if (c.assoc_signed_at) {
    const sig = c.assoc_signature_path ? await readDataUrl(sb, c.assoc_signature_path) : null;
    const stamp = c.assoc_stamp_path ? await readDataUrl(sb, c.assoc_stamp_path) : null;
    // لا يُعاد إصدار عقد مختوم بلا ختمه
    if (!sig || (c.assoc_stamp_path && !stamp)) return { contract: c, regen: null };
    association = { name: c.assoc_name, title: c.assoc_title, signature_data_url: sig, stamp_data_url: stamp, signed_at: c.assoc_signed_at };
  }

  const uploads = {} as RegenPayload["uploads"];
  for (const [k, path] of [["pdf", c.pdf_path], ["image", c.image_path]] as const) {
    const { data: u, error: ue } = await sb.storage.from(BUCKET_SIGNED).createSignedUploadUrl(path, { upsert: true });
    if (ue || !u) return { contract: c, regen: null };
    uploads[k] = { path, token: u.token };
  }
  return {
    contract: c,
    regen: {
      template: source.template,
      signature_data_url: source.signature_data_url,
      signed_at: c.signed_at,
      year: c.contract_year,
      role_name: c.role_name,
      national_id: c.national_id,
      national_address: c.national_address ?? null,
      association,
      uploads,
      bucket: BUCKET_SIGNED,
    },
  };
}

export async function readDataUrl(sb: SupabaseClient, path: string): Promise<string | null> {
  const { data } = await sb.storage.from(BUCKET_SIGNED).download(path);
  if (!data) return null;
  return `data:${data.type || "image/png"};base64,${Buffer.from(await data.arrayBuffer()).toString("base64")}`;
}

/** قالب عقد حُدّث شكله: نص ما وُقّع عليه وقيم متغيراته، بالشكل المحفوظ معه */
export function restyledTemplate(t: ContractTemplate, settings: AppSettings, variables: ContractVariable[], look: RestyledLook): PublicTemplate {
  return toPublicTemplate(
    { ...t, ...look.format, mode: "editor", body_html: look.body_html },
    { ...settings, contract_variables: variables, representative: look.representative },
    look.letterhead,
    look.layout,
  );
}

/** القالب وتوقيع الموظف لإعادة إصدار العقد، أو null إن تغيّر القالب بعد التوقيع */
export async function loadRegenSource(
  sb: SupabaseClient,
  settings: AppSettings,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: any,
): Promise<{ template: PublicTemplate; signature_data_url: string } | null> {
  if (!c.template_id || !c.signature_path || !c.pdf_path || !c.image_path) return null;
  const { data: t } = await sb.from("contract_templates").select("*").eq("id", c.template_id).maybeSingle();
  const snapshot = c.template_snapshot as TemplateSnapshot | null;
  // حُدّث شكل العقد بعد توقيعه: نصه وشكله محفوظان معه، فلا يلزم بقاء القالب كما كان
  const look = snapshot?.restyled;
  if (t && look && (t.background_path ?? null) === look.format.background_path) {
    const signature = await readDataUrl(sb, c.signature_path);
    return signature ? { template: restyledTemplate(t as ContractTemplate, settings, snapshot?.variables ?? [], look), signature_data_url: signature } : null;
  }
  if (look) return null;
  const snapVersion = snapshot?.updated_at;
  // نفس اللحظة قد تُقرأ بصيغتين (‎.614155+00:00 مع الوظيفة، و ‎.614Z مباشرة)، فتُقارن كوقت لا كنص
  if (!t || !snapVersion || Date.parse((t as ContractTemplate).updated_at) !== Date.parse(snapVersion)) return null;
  const signature_data_url = await readDataUrl(sb, c.signature_path);
  if (!signature_data_url) return null;
  // المتغيرات الخاصة والكليشة كما كانت وقت التوقيع (عقد وُقّع قبل الكليشة العامة يبقى بدونها)
  return { template: toPublicTemplate(t as ContractTemplate, { ...settings, contract_variables: snapshot?.variables ?? [], representative: snapshot?.representative ?? null }, snapshot?.letterhead ?? null, snapshot?.layout ?? 1), signature_data_url };
}

/** سرّ مؤقت يُسمح به بإنهاء رفع الملف المحدّث وإرسال الإشعار */
export async function issueFinishSecret(sb: SupabaseClient, requestId: string): Promise<string> {
  const secret = newSecret();
  await sb.from("edit_requests").update({ upload_secret_hash: sha256(secret) }).eq("id", requestId);
  return secret;
}

/** رسالة اعتماد التعديل (مع رابط العقد المحدّث إن وجد) */
export async function notifyEditApproved(
  sb: SupabaseClient,
  settings: AppSettings,
  employeeId: string,
  data: EditData,
  forceManual = false,
): Promise<NotifyResult> {
  const c = await currentSignedContract(sb, employeeId, settings.contract_year);
  // عقد لم تعتمده الجمعية بعد لا يُرسل ملفه، ويصل بعد الاعتماد
  const pending = c?.approval_status === "pending";
  const links = c && !pending ? await contractLinks(sb, c) : null;
  const message = fillVariables(
    EDIT_APPROVED_MESSAGE,
    {
      الاسم: data.full_name,
      الجهة: settings.org_name,
      سطر_العقد: links?.pdf ? ` نسخة عقدك المحدّثة: ${links.pdf}` : pending ? " ستصلك نسخة عقدك المحدّثة بعد اعتمادها." : "",
    },
    false,
  );
  return notifyEmployee(sb, settings, {
    employeeId,
    contractId: c?.id ?? null,
    phone: data.phone,
    message,
    name: data.full_name,
    media: links ?? undefined,
    forceManual,
  });
}

export async function notifyEditRejected(
  sb: SupabaseClient,
  settings: AppSettings,
  emp: { id: string; full_name: string; phone: string },
  reason: string | null,
  forceManual = false,
): Promise<NotifyResult> {
  const message = fillVariables(
    EDIT_REJECTED_MESSAGE,
    { الاسم: emp.full_name, الجهة: settings.org_name, سبب: reason ? ` السبب: ${reason}.` : "" },
    false,
  );
  return notifyEmployee(sb, settings, { employeeId: emp.id, phone: emp.phone, message, name: emp.full_name, forceManual });
}
