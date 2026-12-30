import { personRecords, pickRecord } from "@/lib/employee-records";
import { errorJson, isUuid, json, loadSettings } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { displayPhone, maskPhone, normalizeNationalId, validateFullName } from "@/lib/utils";

/**
 * البحث عن الموظف برقم الهوية (أو برابط التوقيع الشخصي) وإعادة بياناته كاملة
 * ليتأكد منها الموظف ويعدّلها عند الحاجة قبل عرض العقد.
 * إن كان قد وقّع عقد السنة الحالية لا تُعاد بيانات التواصل، ويُعرض له أنه وقّع مسبقاً.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { national_id?: string; token?: string; record?: string };
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const cc = settings.default_country_code;

    if (!isUuid(body.token) && !normalizeNationalId(body.national_id ?? "")) return errorJson("رقم الهوية مطلوب");
    const { rows, byToken, tokenRecord } = await personRecords(
      body,
      "id,full_name,national_id,phone,phone2,id_confirmed,email,role_id,national_address,gender,job_roles(name)",
    );
    if (!rows.length) return json({ found: false });

    const { data: signedRows } = await sb
      .from("contracts")
      .select("id,employee_id,signed_at,contract_year,role_name,approval_status")
      .in("employee_id", rows.map((r) => r.id))
      .eq("status", "signed")
      .order("contract_year", { ascending: false });
    const signedOf = (id: string) =>
      (signedRows ?? []).find((c) => c.employee_id === id && c.contract_year === settings.contract_year);
    // بلا اختيار صريح يُفتح أول عقد لم يُوقَّع (وصاحب الرابط يبدأ بعقد الرابط إن لم يوقّعه)
    let emp = body.record ? pickRecord(rows, body) : null;
    if (!emp) {
      const linked = rows.find((r) => r.id === tokenRecord);
      emp = (linked && !signedOf(linked.id) ? linked : null) ?? rows.find((r) => !signedOf(r.id)) ?? linked ?? rows[0];
    }
    const current = signedOf(emp.id);
    const previous = (signedRows ?? []).find((c) => c.employee_id === emp.id && c.contract_year !== settings.contract_year);

    // اسم الوظيفة يأتي مع الموظف في نفس الاستعلام (بدل استعلام إضافي لكل طلب)
    const role = emp.job_roles as { name: string } | null;

    return json({
      found: true,
      by_token: byToken,
      record: emp.id,
      // كل عقود الشخص (صف لكل وظيفة)، لتظهر له القائمة إن كانت أكثر من واحد
      records: rows.map((r) => {
        const c = signedOf(r.id);
        return {
          id: r.id,
          role_name: (r.job_roles as { name: string } | null)?.name ?? c?.role_name ?? null,
          signed: Boolean(c),
          approval_pending: c?.approval_status === "pending",
        };
      }),
      employee: {
        full_name: emp.full_name,
        national_id: emp.national_id,
        role_id: emp.role_id,
        role_name: role?.name ?? null,
        // بعد التوقيع لا حاجة لإظهار بيانات التواصل كاملة
        phone: current ? undefined : displayPhone(emp.phone, cc),
        email: current ? undefined : (emp.email ?? ""),
        national_address: current ? undefined : (emp.national_address ?? ""),
        gender: current ? undefined : (emp.gender ?? null),
        name_complete: !validateFullName(emp.full_name),
        phone_masked: maskPhone(emp.phone, cc),
        phone2_masked: emp.phone2 ? maskPhone(emp.phone2, cc) : null,
        id_confirmed: Boolean(emp.id_confirmed),
      },
      already_signed: Boolean(current),
      // عقد من هوية غير مسجلة: موقّع وبانتظار اعتماد الإدارة قبل استلامه
      approval_pending: current?.approval_status === "pending",
      signed_at: current?.signed_at ?? null,
      signed_role: current?.role_name ?? null,
      last_signed_year: previous?.contract_year ?? null,
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
