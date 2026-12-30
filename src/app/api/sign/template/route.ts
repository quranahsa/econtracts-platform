import { errorJson, isUuid, json, loadRoleWithTemplate, loadContractSettings, templateLetterhead, toPublicTemplate } from "@/lib/server-data";
import { missingValuesMessage, resolveForEmployee, UNKNOWN_VARIABLES_MESSAGE } from "@/lib/custom-variables";
import { personRecords, pickRecord } from "@/lib/employee-records";
import { normalizeNationalId } from "@/lib/utils";
import type { ContractTemplate } from "@/lib/types";

/** قالب العقد الخاص بالوظيفة المختارة */
export async function POST(req: Request) {
  try {
    const { role_id, national_id, token, record } = (await req.json().catch(() => ({}))) as { role_id?: string; national_id?: string; token?: string; record?: string };
    if (!isUuid(role_id)) return errorJson("الوظيفة غير صحيحة");
    // استعلام واحد للوظيفة مع قالبها، محفوظ في الذاكرة ويُمسح فور تعديل القالب أو الوظيفة
    const role = await loadRoleWithTemplate(role_id);
    if (!role || !role.is_active) return errorJson("الوظيفة غير متاحة", 404);
    const t = role.contract_templates;
    if (!t) return errorJson("لم يتم إعداد عقد لهذه الوظيفة بعد، يرجى التواصل مع الموارد البشرية", 404);
    const tpl = t as ContractTemplate;
    if (tpl.mode === "pdf" && !tpl.pdf_page_paths?.length)
      return errorJson("ملف العقد لهذه الوظيفة غير مكتمل، يرجى التواصل مع الموارد البشرية", 404);
    if (tpl.mode === "editor" && !tpl.body_html?.trim())
      return errorJson("نص العقد لهذه الوظيفة فارغ، يرجى التواصل مع الموارد البشرية", 404);
    const settings = await loadContractSettings();
    if (tpl.mode !== "editor")
      return json({ role: { id: role.id, name: role.name }, fields: [], template: toPublicTemplate(tpl, settings, templateLetterhead(tpl, settings)) });

    const byToken = isUuid(token);
    const nid = normalizeNationalId(national_id ?? "");
    let extra: Record<string, string> | null = null;
    if (byToken || nid) {
      const ref = { national_id, token, record, role_id };
      const { rows, tokenRecord } = await personRecords(ref, "id,role_id,extra");
      extra = pickRecord(rows, ref, tokenRecord)?.extra ?? null;
    }
    const r = resolveForEmployee(tpl.body_html, settings.contract_variables, extra);
    // لا يُعرض للتوقيع عقد فيه متغير بلا قيمة
    if (r.unknown.length) return errorJson(UNKNOWN_VARIABLES_MESSAGE, 409);
    if (r.missing.length) return errorJson(missingValuesMessage(r.missing), 409);
    return json({
      role: { id: role.id, name: role.name },
      // القيم المحفوظة تُعرض لصاحب الرابط الشخصي فقط، وغيره يكتبها
      fields: r.fields.map((f) => ({ key: f.key, value: byToken ? f.value : "" })),
      template: toPublicTemplate(tpl, { ...settings, contract_variables: r.variables }, templateLetterhead(tpl, settings)),
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
