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
    const body = (await req.json().catch(() => ({}))) as { national_id?: string; token?: string };
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const cc = settings.default_country_code;

    let query = sb
      .from("employees")
      .select("id,full_name,national_id,phone,phone2,id_confirmed,email,role_id,national_address,gender,job_roles(name)");
    let byToken = false;
    if (body.token && isUuid(body.token)) {
      query = query.eq("invite_token", body.token);
      byToken = true;
    } else {
      const nid = normalizeNationalId(body.national_id ?? "");
      if (!nid) return errorJson("رقم الهوية مطلوب");
      query = query.eq("national_id", nid);
    }
    const { data: emp } = await query.maybeSingle();
    if (!emp) return json({ found: false });

    const { data: signedRows } = await sb
      .from("contracts")
      .select("id,signed_at,contract_year,role_name,approval_status")
      .eq("employee_id", emp.id)
      .eq("status", "signed")
      .order("contract_year", { ascending: false })
      .limit(5);
    const current = (signedRows ?? []).find((c) => c.contract_year === settings.contract_year);
    const previous = (signedRows ?? []).find((c) => c.contract_year !== settings.contract_year);

    // اسم الوظيفة يأتي مع الموظف في نفس الاستعلام (بدل استعلام إضافي لكل طلب)
    const role = emp.job_roles as { name: string } | null;

    return json({
      found: true,
      by_token: byToken,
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
