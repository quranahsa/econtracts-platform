import { errorJson, isUuid, json, loadRoleWithTemplate, loadContractSettings, templateLetterhead, toPublicTemplate } from "@/lib/server-data";
import type { ContractTemplate } from "@/lib/types";

/** قالب العقد الخاص بالوظيفة المختارة */
export async function POST(req: Request) {
  try {
    const { role_id } = (await req.json().catch(() => ({}))) as { role_id?: string };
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
    return json({ role: { id: role.id, name: role.name }, template: toPublicTemplate(tpl, settings, templateLetterhead(tpl, settings)) });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
