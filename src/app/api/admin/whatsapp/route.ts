import { baseUrl, errorJson, isUuid, json, loadSettings } from "@/lib/server-data";
import { employeeInScope, getServiceSupabase, requireAdmin } from "@/lib/supabase/server";
import { BUCKET_SIGNED } from "@/lib/types";
import { COMPLETE_PROFILE_MESSAGE, fillVariables, missingFields, normalizePhone, waMeLink } from "@/lib/utils";
import { messageVars, sanadDeliveryStatus, sendWhatsApp } from "@/lib/whatsapp";

/**
 * إرسال رسائل واتساب من لوحة التحكم:
 *  - reminder: تذكير موظف لم يوقّع برابط التوقيع الشخصي
 *  - contract: إعادة إرسال نسخة العقد الموقع
 *  - test: رسالة تجريبية للتحقق من إعدادات البوابة
 * إذا كان الربط غير مفعل تُعاد رابط wa.me للإرسال اليدوي.
 */
export async function POST(req: Request) {
  if (!(await requireAdmin(["messages.send", "settings.manage"]))) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);

  try {
    const b = (await req.json().catch(() => ({}))) as {
      action?: "reminder" | "contract" | "test" | "complete";
      employee_id?: string;
      phone?: string;
      force_manual?: boolean;
      test_kind?: "notice" | "invite" | "contract";
    };
    if (!(await requireAdmin(b.action === "test" ? "settings.manage" : "messages.send"))) return errorJson("ليس لديك صلاحية لهذا الإجراء", 403);
    const sb = getServiceSupabase();
    const settings = await loadSettings();
    const useApi = settings.whatsapp_enabled && !!settings.whatsapp_endpoint && !b.force_manual;

    if (b.action === "test") {
      const phone = normalizePhone(b.phone ?? "", settings.default_country_code);
      if (!phone) return errorJson("أدخل رقم جوال للتجربة");
      if (!settings.whatsapp_endpoint) return errorJson("أدخل رابط البوابة أولاً واحفظ الإعدادات");
      const base = baseUrl(req, settings);
      const r = await sendWhatsApp(settings, {
        phone,
        message: `رسالة تجريبية من منصة عقود ${settings.org_name} ✅`,
        name: "تجربة",
        ...(b.test_kind === "invite" ? { kind: "invite" as const, link: `${base}/sign?t=test` } : {}),
        // ملف ثابت من المنصة نفسها، فتنجح تجربة القالب بمعزل عن تخزين العقود
        ...(b.test_kind === "contract" ? { pdfUrl: `${base}/test-contract.pdf`, fileName: "عقد تجريبي.pdf" } : {}),
      }, { noFallback: true });
      const delivery = r.ok ? await sanadDeliveryStatus(settings, r.response) : null;
      if (delivery?.failed) return json({ ok: false, status: r.status, response: delivery.text });
      return json({ ok: r.ok, status: r.status, response: delivery ? `${delivery.text}\n${r.response}` : r.response });
    }

    if (!isUuid(b.employee_id)) return errorJson("الموظف غير محدد");
    if (!(await employeeInScope(b.employee_id))) return errorJson("ليس لديك صلاحية لبيانات هذا الموظف", 403);
    const { data: emp } = await sb
      .from("employees")
      .select("*, job_roles(name)")
      .eq("id", b.employee_id)
      .maybeSingle();
    if (!emp) return errorJson("الموظف غير موجود", 404);
    if (!emp.phone) return errorJson("لا يوجد رقم جوال لهذا الموظف، أضفه أولاً");
    const roleName = (emp.job_roles as unknown as { name?: string } | null)?.name ?? "";

    let message: string;
    let media: { pdf?: string; image?: string; fileName?: string } = {};
    let contractId: string | null = null;

    if (b.action === "contract") {
      const { data: c } = await sb
        .from("contracts")
        .select("id,pdf_path,image_path,file_name,approval_status")
        .eq("employee_id", emp.id)
        .eq("contract_year", settings.contract_year)
        .eq("status", "signed")
        .maybeSingle();
      if (!c) return errorJson("لا يوجد عقد موقع لهذا الموظف", 404);
      if (c.approval_status === "pending") return errorJson("العقد بانتظار اعتماد الجمعية وتوقيعها، ويُرسل للموظف عند اعتماده من صفحة الطلبات");
      contractId = c.id;
      const ttl = 60 * 60 * 24 * 30;
      const { data: pdf } = await sb.storage
        .from(BUCKET_SIGNED)
        .createSignedUrl(c.pdf_path, ttl, { download: `${c.file_name}.pdf` });
      const { data: img } = await sb.storage.from(BUCKET_SIGNED).createSignedUrl(c.image_path, ttl);
      media = { pdf: pdf?.signedUrl, image: img?.signedUrl, fileName: `${c.file_name}.pdf` };
      message = fillVariables(
        settings.whatsapp_contract_message,
        messageVars({
          name: emp.full_name,
          orgName: settings.org_name,
          role: roleName,
          year: settings.contract_year,
          contractUrl: media.pdf,
        }),
        false,
      );
    } else if (b.action === "complete") {
      const signUrl = `${baseUrl(req, settings)}/sign?t=${emp.invite_token}`;
      message = fillVariables(
        COMPLETE_PROFILE_MESSAGE,
        {
          ...messageVars({ name: emp.full_name, orgName: settings.org_name, role: roleName, signUrl }),
          الناقص: missingFields(emp).join("، ") || "مراجعة البيانات",
        },
        false,
      );
    } else {
      const signUrl = `${baseUrl(req, settings)}/sign?t=${emp.invite_token}`;
      message = fillVariables(
        settings.whatsapp_reminder_message,
        messageVars({
          name: emp.full_name,
          orgName: settings.org_name,
          role: roleName,
          year: settings.contract_year,
          signUrl,
        }),
        false,
      );
    }

    const kind = b.action === "contract" ? "contract" : "reminder";
    let result: { ok: boolean; channel: "api" | "manual"; manual_url?: string; error?: string };

    if (useApi) {
      const r = await sendWhatsApp(settings, {
        phone: emp.phone,
        message,
        name: emp.full_name,
        ...(b.action === "contract" ? {} : { kind: "invite" as const, link: `${baseUrl(req, settings)}/sign?t=${emp.invite_token}` }),
        mediaUrl: media.image,
        imageUrl: media.image,
        pdfUrl: media.pdf,
        fileName: media.fileName,
      });
      result = r.ok
        ? { ok: true, channel: "api" }
        : { ok: false, channel: "api", error: r.response, manual_url: waMeLink(emp.phone, message) };
      await sb.from("whatsapp_logs").insert({
        employee_id: emp.id,
        contract_id: contractId,
        kind,
        channel: "api",
        status: r.ok ? "sent" : "failed",
        response: `${r.status} ${r.response}`.slice(0, 1000),
      });
    } else {
      result = { ok: true, channel: "manual", manual_url: waMeLink(emp.phone, message) };
      await sb.from("whatsapp_logs").insert({
        employee_id: emp.id,
        contract_id: contractId,
        kind,
        channel: "manual",
        status: "opened",
      });
    }

    if (kind === "reminder" && result.ok) {
      await sb
        .from("employees")
        .update({ reminders_sent: (emp.reminders_sent ?? 0) + 1, last_reminded_at: new Date().toISOString() })
        .eq("id", emp.id);
    }
    return json(result);
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
