import { baseUrl, errorJson, isUuid, json, loadSettings, sha256 } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { BUCKET_SIGNED } from "@/lib/types";
import { fillVariables, waMeLink } from "@/lib/utils";
import { messageVars } from "@/lib/whatsapp";
import { enqueue } from "@/lib/jobs";
import { objectExists } from "@/lib/storage/server";

const LINK_TTL = 60 * 60 * 24 * 30; // 30 يوماً

/**
 * الخطوة 2 من الإرسال: التحقق من رفع الملفات، اعتماد العقد كموقّع،
 * ثم إرسال نسخة العقد للموظف عبر واتساب (إن كان الربط مفعلاً).
 */
export async function POST(req: Request) {
  try {
    const { contract_id, secret } = (await req.json().catch(() => ({}))) as {
      contract_id?: string;
      secret?: string;
    };
    if (!isUuid(contract_id) || !secret) return errorJson("طلب غير صحيح");
    const sb = getServiceSupabase();
    const settings = await loadSettings();

    // الأعمدة المطلوبة فقط (بدون نسخة القالب الكاملة template_snapshot)
    const { data: c } = await sb
      .from("contracts")
      .select("id,employee_id,status,upload_secret_hash,pdf_path,image_path,file_name,full_name,phone,role_name,contract_year,approval_status,unregistered")
      .eq("id", contract_id)
      .maybeSingle();
    if (!c || c.upload_secret_hash !== sha256(secret)) return errorJson("طلب غير صالح", 403);
    if (c.status === "signed") return json({ ok: true, already: true });

    // التأكد من وجود الملفات المرفوعة
    const { data: pdfLink, error: pdfErr } = await sb.storage
      .from(BUCKET_SIGNED)
      .createSignedUrl(c.pdf_path, LINK_TTL, { download: `${c.file_name}.pdf` });
    const { data: imgLink, error: imgErr } = await sb.storage
      .from(BUCKET_SIGNED)
      .createSignedUrl(c.image_path, LINK_TTL);
    const uploaded = await Promise.all([objectExists(BUCKET_SIGNED, c.pdf_path), objectExists(BUCKET_SIGNED, c.image_path)]);
    if (pdfErr || imgErr || !pdfLink || !imgLink || !uploaded.every(Boolean)) {
      return errorJson("لم يكتمل رفع ملف العقد، يرجى المحاولة مرة أخرى", 400);
    }

    const { error: upErr } = await sb
      .from("contracts")
      .update({ status: "signed", signed_at: new Date().toISOString(), upload_secret_hash: null })
      .eq("id", c.id)
      .eq("status", "pending_upload");
    if (upErr) {
      if (upErr.code === "23505") return errorJson("تم توقيع عقدك لهذا العام مسبقاً", 409);
      return errorJson("تعذر اعتماد العقد: " + upErr.message, 500);
    }

    // لا يُرسل العقد حتى تعتمده الإدارة وتوقّعه (هوية غير مسجلة، أو كل العقود حسب الإعدادات)
    if (c.approval_status === "pending") {
      await sb.from("contracts").update({ whatsapp_status: "skipped" }).eq("id", c.id);
      return json({ ok: true, file_name: c.file_name, pending_approval: true, unregistered: Boolean(c.unregistered), whatsapp: { status: "pending_approval" } });
    }

    // --- واتساب ---
    const vars = messageVars({
      name: c.full_name,
      orgName: settings.org_name,
      role: c.role_name,
      year: c.contract_year,
      contractUrl: pdfLink.signedUrl,
      signUrl: `${baseUrl(req, settings)}/sign`,
    });
    const message = fillVariables(settings.whatsapp_contract_message, vars, false);
    let whatsapp: { status: string; manual_url?: string };

    if (settings.whatsapp_enabled && settings.whatsapp_endpoint) {
      // الإرسال عبر البوابة يتم في الخلفية (Background job) مع إعادة المحاولة تلقائياً عند الفشل،
      // فلا ينتظر الموظف البوابة، ولا يتعطل التوقيع إن كانت متوقفة
      await enqueue("whatsapp_contract", { contract_id: c.id }, { maxAttempts: 6 });
      whatsapp = { status: "queued", manual_url: waMeLink(c.phone, message) };
    } else {
      whatsapp = { status: "manual", manual_url: waMeLink(c.phone, message) };
    }
    await sb.from("contracts").update({ whatsapp_status: whatsapp.status }).eq("id", c.id);

    return json({
      ok: true,
      file_name: c.file_name,
      pdf_url: pdfLink.signedUrl,
      whatsapp: { status: whatsapp.status, manual_url: whatsapp.manual_url },
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
