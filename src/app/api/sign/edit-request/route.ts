import { cleanEditData, currentSignedContract } from "@/lib/edit-apply";
import { personRecords, pickRecord } from "@/lib/employee-records";
import { errorJson, isUuid, json, loadSettings } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { normalizeNationalId, phoneMatches } from "@/lib/utils";

/**
 * طلب تعديل بيانات من موظف وقّع عقده: يُحفظ كطلب "بانتظار الاعتماد" لتراجعه الإدارة.
 * التحقق: رقم الهوية + رقم الجوال المسجل، أو رابط التوقيع الشخصي.
 */
export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as {
      national_id?: string;
      verify_phone?: string;
      token?: string;
      record?: string;
      full_name?: string;
      phone?: string;
      email?: string;
      note?: string;
    };
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const cc = settings.default_country_code;

    if (!isUuid(b.token) && !normalizeNationalId(b.national_id ?? "")) return errorJson("رقم الهوية مطلوب");
    const { rows, byToken, tokenRecord } = await personRecords(b, "id,full_name,phone,phone2,email");
    const emp = pickRecord(rows, b, tokenRecord);
    if (!emp) return errorJson("لم يتم العثور على الموظف", 404);
    if (!byToken && !phoneMatches(b.verify_phone, emp, cc)) {
      return errorJson("رقم الجوال لا يطابق الرقم المسجل لدى الموارد البشرية", 403);
    }

    const data = cleanEditData(b, cc);
    if (typeof data === "string") return errorJson(data);
    const old = { full_name: emp.full_name, phone: emp.phone, email: emp.email };
    const c = await currentSignedContract(sb, emp.id, settings.contract_year);
    // من له عقدان: تعديل بياناته في أحدهما يحدّث ملفه كله، فيبقى له أن يطلب تحديث عقده الآخر بالبيانات نفسها
    const inContract = !c || (c.full_name === data.full_name && c.phone === data.phone && (c.email ?? "") === (data.email ?? ""));
    if (inContract && old.full_name === data.full_name && old.phone === data.phone && (old.email ?? "") === (data.email ?? "")) {
      return errorJson("لم تقم بتغيير أي بيانات");
    }

    // طلب واحد معلّق لكل موظف: الطلب الجديد يحل محل السابق
    await sb.from("edit_requests").delete().eq("employee_id", emp.id).eq("status", "pending");
    const { error } = await sb.from("edit_requests").insert({
      employee_id: emp.id,
      contract_id: c?.id ?? null,
      source: "request",
      status: "pending",
      old_data: old,
      new_data: data,
      employee_note: (b.note ?? "").trim().slice(0, 500) || null,
    });
    if (error) {
      if (/edit_requests/.test(error.message)) return errorJson("خدمة طلبات التعديل غير مفعلة بعد، يرجى التواصل مع الموارد البشرية", 503);
      return errorJson("تعذر إرسال الطلب: " + error.message, 500);
    }
    return json({ ok: true });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
