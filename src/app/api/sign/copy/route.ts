import { errorJson, isUuid, json, loadSettings } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { BUCKET_SIGNED } from "@/lib/types";
import { displayPhone, normalizeNationalId, phoneMatches } from "@/lib/utils";

/**
 * تنزيل نسخة العقد الموقّع للسنة الحالية.
 * يتطلب رقم الهوية + رقم الجوال المسجل، أو رابط التوقيع الشخصي.
 */
export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as { national_id?: string; phone?: string; token?: string };
    const sb = getServiceSupabase();
    const settings = await loadSettings();

    let q = sb.from("employees").select("id,phone,phone2,full_name,email");
    const byToken = isUuid(b.token);
    if (byToken) q = q.eq("invite_token", b.token!);
    else {
      const nid = normalizeNationalId(b.national_id ?? "");
      if (!nid) return errorJson("رقم الهوية مطلوب");
      q = q.eq("national_id", nid);
    }
    const { data: emp } = await q.maybeSingle();
    if (!emp) return errorJson("لم يتم العثور على الموظف", 404);
    if (!byToken && !phoneMatches(b.phone, emp, settings.default_country_code)) {
      return errorJson("رقم الجوال لا يطابق الرقم المسجل لدى الموارد البشرية", 403);
    }

    const { data: c } = await sb
      .from("contracts")
      .select("pdf_path,image_path,file_name,approval_status")
      .eq("employee_id", emp.id)
      .eq("contract_year", settings.contract_year)
      .eq("status", "signed")
      .maybeSingle();
    if (!c?.pdf_path) return errorJson("لا يوجد عقد موقّع لهذا العام", 404);
    if (c.approval_status === "pending")
      return errorJson("عقدك بانتظار اعتماد الموارد البشرية، وستصلك رسالة عند الاعتماد لاستلامه", 403, { approval_pending: true });

    const storage = sb.storage.from(BUCKET_SIGNED);
    const { data: pdf } = await storage.createSignedUrl(c.pdf_path, 600, { download: `${c.file_name}.pdf` });
    const { data: img } = c.image_path
      ? await storage.createSignedUrl(c.image_path, 600, { download: `${c.file_name}.jpg` })
      : { data: null };
    if (!pdf?.signedUrl) return errorJson("تعذر تجهيز رابط التنزيل", 500);
    const { data: pending } = await sb
      .from("edit_requests")
      .select("id,created_at")
      .eq("employee_id", emp.id)
      .eq("status", "pending")
      .maybeSingle();
    return json({
      file_name: c.file_name,
      pdf_url: pdf.signedUrl,
      image_url: img?.signedUrl ?? null,
      // بعد التحقق: البيانات الحالية لتعبئة نموذج طلب التعديل
      employee: {
        full_name: emp.full_name,
        phone: displayPhone(emp.phone ?? "", settings.default_country_code),
        email: emp.email ?? "",
      },
      pending_request: Boolean(pending),
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
