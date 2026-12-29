import { applyEdit, cleanEditData, issueFinishSecret, notifyEditApproved, notifyEditRejected } from "@/lib/edit-apply";
import { contractLinks, CONTRACT_REJECTED_MESSAGE, EDIT_LINK_MESSAGE, notifyEmployee } from "@/lib/notify";
import { BUCKET_SIGNED } from "@/lib/types";
import { messageVars } from "@/lib/whatsapp";
import { baseUrl, errorJson, isUuid, json, loadSettings, sha256 } from "@/lib/server-data";
import { getServiceSupabase, requireAdmin } from "@/lib/supabase/server";
import { fillVariables } from "@/lib/utils";

/**
 * إدارة تعديل بيانات الموظفين الموقّعين:
 *  - approve: اعتماد طلب (يطبّق التعديل، ويُعيد ما يلزم لتحديث ملف العقد في المتصفح)
 *  - finish: بعد رفع ملف العقد المحدّث: إرسال رسالة التأكيد للموظف
 *  - reject: رفض الطلب مع رسالة للموظف
 *  - link: إنشاء رابط تعديل مباشر (7 أيام، لمرة واحدة) وإرساله للموظف
 *  - approve_contract: اعتماد عقد وقّعه رقم هوية غير مسجل، ثم إرسال العقد للموظف
 *  - reject_contract: رفض العقد (حذفه وملفاته) مع رسالة للموظف
 */
export async function POST(req: Request) {
  const adminId = await requireAdmin(["employees.edit", "requests.decide"]);
  if (!adminId) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const b = (await req.json().catch(() => ({}))) as {
      action?: "approve" | "finish" | "reject" | "link" | "approve_contract" | "reject_contract";
      contract_id?: string;
      id?: string;
      employee_id?: string;
      secret?: string;
      reason?: string;
      data?: { full_name?: string; phone?: string; email?: string };
      force_manual?: boolean;
    };
    // رابط التعديل من صلاحية تعديل الموظفين، وبقية الإجراءات من صلاحية اعتماد الطلبات
    if (!(await requireAdmin(b.action === "link" ? "employees.edit" : "requests.decide"))) return errorJson("ليس لديك صلاحية لهذا الإجراء", 403);
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const cc = settings.default_country_code;
    const manual = Boolean(b.force_manual);

    if (b.action === "link") {
      if (!isUuid(b.employee_id)) return errorJson("الموظف غير محدد");
      const { data: emp } = await sb.from("employees").select("id,full_name,phone").eq("id", b.employee_id).maybeSingle();
      if (!emp) return errorJson("الموظف غير موجود", 404);
      if (!emp.phone) return errorJson("لا يوجد رقم جوال لهذا الموظف، أضفه أولاً");
      const token = crypto.randomUUID();
      const { error } = await sb
        .from("employees")
        .update({ edit_token: token, edit_token_expires_at: new Date(Date.now() + 7 * 864e5).toISOString() })
        .eq("id", emp.id);
      if (error) return errorJson("تعذر إنشاء الرابط: " + error.message, 500);
      const link = `${baseUrl(req, settings)}/sign?e=${token}`;
      const message = fillVariables(
        EDIT_LINK_MESSAGE,
        { الاسم: emp.full_name, الجهة: settings.org_name, رابط_التعديل: link },
        false,
      );
      const wa = await notifyEmployee(sb, settings, { employeeId: emp.id, phone: emp.phone, message, name: emp.full_name, forceManual: manual });
      return json({ ...wa, link });
    }

    if (b.action === "approve_contract" || b.action === "reject_contract") {
      if (!isUuid(b.contract_id)) return errorJson("العقد غير محدد");
      const { data: c } = await sb.from("contracts").select("*").eq("id", b.contract_id).maybeSingle();
      if (!c) return errorJson("العقد غير موجود", 404);
      if (c.approval_status !== "pending") return errorJson("تمت معالجة هذا العقد مسبقاً");

      if (b.action === "approve_contract") {
        const { error } = await sb
          .from("contracts")
          .update({ approval_status: "approved" })
          .eq("id", c.id)
          .eq("approval_status", "pending");
        if (error) return errorJson("تعذر اعتماد العقد: " + error.message, 500);
        if (c.status !== "signed") return json({ ok: true, channel: "manual", status: "manual" });
        const media = await contractLinks(sb, c);
        const message = fillVariables(
          settings.whatsapp_contract_message,
          messageVars({
            name: c.full_name,
            orgName: settings.org_name,
            role: c.role_name,
            year: c.contract_year,
            contractUrl: media.pdf ?? "",
            signUrl: `${baseUrl(req, settings)}/sign`,
          }),
          false,
        );
        const wa = await notifyEmployee(sb, settings, {
          employeeId: c.employee_id,
          contractId: c.id,
          phone: c.phone,
          message,
          name: c.full_name,
          media,
          forceManual: manual,
        });
        await sb
          .from("contracts")
          .update({ whatsapp_status: wa.status, whatsapp_error: wa.error?.slice(0, 500) ?? null })
          .eq("id", c.id);
        return json(wa);
      }

      // رفض: حذف العقد وملفاته، ثم إبلاغ الموظف
      const reason = (b.reason ?? "").trim().slice(0, 300);
      const paths = [c.pdf_path, c.image_path, c.signature_path].filter(Boolean) as string[];
      if (paths.length) await sb.storage.from(BUCKET_SIGNED).remove(paths);
      const { error } = await sb.from("contracts").delete().eq("id", c.id);
      if (error) return errorJson("تعذر حذف العقد: " + error.message, 500);
      if (!c.phone) return json({ ok: true, channel: "manual", status: "manual" });
      const message = fillVariables(
        CONTRACT_REJECTED_MESSAGE,
        {
          الاسم: c.full_name,
          الجهة: settings.org_name,
          سطر_السبب: reason ? `\nالسبب: ${reason}` : "",
        },
        false,
      );
      return json(
        await notifyEmployee(sb, settings, { employeeId: c.employee_id, phone: c.phone, message, name: c.full_name, forceManual: manual }),
      );
    }

    if (!isUuid(b.id)) return errorJson("الطلب غير محدد");
    const { data: r } = await sb.from("edit_requests").select("*").eq("id", b.id).maybeSingle();
    if (!r) return errorJson("الطلب غير موجود", 404);

    if (b.action === "finish") {
      if (!b.secret || r.upload_secret_hash !== sha256(b.secret)) return errorJson("طلب غير صالح", 403);
      await sb.from("edit_requests").update({ upload_secret_hash: null }).eq("id", r.id);
      return json(await notifyEditApproved(sb, settings, r.employee_id, r.new_data, manual));
    }

    if (r.status !== "pending") return errorJson("تمت معالجة هذا الطلب مسبقاً");

    if (b.action === "reject") {
      const reason = (b.reason ?? "").trim().slice(0, 300) || null;
      await sb
        .from("edit_requests")
        .update({ status: "rejected", admin_note: reason, decided_at: new Date().toISOString(), decided_by: adminId })
        .eq("id", r.id);
      const { data: emp } = await sb.from("employees").select("id,full_name,phone").eq("id", r.employee_id).maybeSingle();
      if (!emp?.phone) return json({ ok: true, channel: "manual", status: "manual" });
      return json(await notifyEditRejected(sb, settings, { ...emp, phone: emp.phone }, reason, manual));
    }

    if (b.action === "approve") {
      // يمكن للإدارة تعديل القيم المقترحة قبل الاعتماد
      const data = cleanEditData({ ...r.new_data, ...(b.data ?? {}) }, cc);
      if (typeof data === "string") return errorJson(data);
      const { regen } = await applyEdit(sb, settings, r.employee_id, data);
      await sb
        .from("edit_requests")
        .update({ status: "approved", new_data: data, decided_at: new Date().toISOString(), decided_by: adminId })
        .eq("id", r.id);
      if (regen) {
        const secret = await issueFinishSecret(sb, r.id);
        return json({ ok: true, regen, secret, data });
      }
      return json({ ok: true, whatsapp: await notifyEditApproved(sb, settings, r.employee_id, data, manual) });
    }
    return errorJson("إجراء غير معروف");
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
