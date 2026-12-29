import { applyEdit, cleanEditData, issueFinishSecret, notifyEditApproved } from "@/lib/edit-apply";
import { errorJson, isUuid, json, loadSettings, sha256 } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { displayPhone } from "@/lib/utils";

/**
 * التعديل المباشر عبر رابط ترسله الإدارة (/sign?e=TOKEN) — بدون طلب اعتماد.
 *  - load: بيانات الموظف الحالية
 *  - apply: حفظ التعديل (ويُعاد ما يلزم لتحديث ملف العقد في المتصفح)
 *  - finish: بعد رفع ملف العقد المحدّث: إرسال رسالة التأكيد
 */
export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as {
      action?: "load" | "apply" | "finish";
      token?: string;
      full_name?: string;
      phone?: string;
      email?: string;
      request_id?: string;
      secret?: string;
    };
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const cc = settings.default_country_code;

    if (b.action === "finish") {
      if (!isUuid(b.request_id) || !b.secret) return errorJson("طلب غير صحيح");
      const { data: r } = await sb.from("edit_requests").select("*").eq("id", b.request_id).maybeSingle();
      if (!r || !r.upload_secret_hash || r.upload_secret_hash !== sha256(b.secret)) return errorJson("طلب غير صالح", 403);
      await sb.from("edit_requests").update({ upload_secret_hash: null }).eq("id", r.id);
      const wa = await notifyEditApproved(sb, settings, r.employee_id, r.new_data);
      return json({ ok: true, whatsapp: wa });
    }

    if (!isUuid(b.token)) return errorJson("رابط التعديل غير صحيح");
    const { data: emp } = await sb
      .from("employees")
      .select("id,full_name,national_id,phone,email,edit_token_expires_at,job_roles(name)")
      .eq("edit_token", b.token)
      .maybeSingle();
    if (!emp || (emp.edit_token_expires_at && new Date(emp.edit_token_expires_at) < new Date())) {
      return errorJson("رابط التعديل منتهي الصلاحية أو مستخدم مسبقاً. يرجى طلب رابط جديد من الموارد البشرية.", 410);
    }

    if (b.action === "load") {
      return json({
        employee: {
          full_name: emp.full_name,
          national_id: emp.national_id,
          phone: displayPhone(emp.phone ?? "", cc),
          email: emp.email ?? "",
          role_name: (emp.job_roles as unknown as { name?: string } | null)?.name ?? "",
        },
      });
    }

    if (b.action !== "apply") return errorJson("طلب غير صحيح");
    const data = cleanEditData(b, cc);
    if (typeof data === "string") return errorJson(data);

    const { contract, regen } = await applyEdit(sb, settings, emp.id, data, { byEmployee: true });
    // الرابط لمرة واحدة
    await sb.from("employees").update({ edit_token: null, edit_token_expires_at: null }).eq("id", emp.id);
    const { data: reqRow } = await sb
      .from("edit_requests")
      .insert({
        employee_id: emp.id,
        contract_id: (contract?.id as string | undefined) ?? null,
        source: "link",
        status: "approved",
        old_data: { full_name: emp.full_name, phone: emp.phone, email: emp.email },
        new_data: data,
        decided_at: new Date().toISOString(),
      })
      .select("id")
      .single();

    if (regen && reqRow) {
      const secret = await issueFinishSecret(sb, reqRow.id);
      return json({ ok: true, request_id: reqRow.id, secret, regen, data, settings: { org_name: settings.org_name, country_code: cc } });
    }
    const wa = await notifyEditApproved(sb, settings, emp.id, data);
    return json({ ok: true, whatsapp: wa });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
