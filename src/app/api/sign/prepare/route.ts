import { randomUUID } from "node:crypto";
import { errorJson, isUuid, json, loadRoleWithTemplate, loadContractSettings, newSecret, sha256, templateLetterhead } from "@/lib/server-data";
import { cleanFieldValue, missingValuesMessage, resolveForEmployee, templateVersion, UNKNOWN_VARIABLES_MESSAGE, usedVariables, variableLabel } from "@/lib/custom-variables";
import { personRecords, pickRecord } from "@/lib/employee-records";
import { getServiceSupabase } from "@/lib/supabase/server";
import { BUCKET_SIGNED, LAYOUT } from "@/lib/types";
import { directPutUrl } from "@/lib/storage/server";
import {
  contractFileName,
  isGender,
  isIqama,
  isNonSaudiRole,
  normalizeEmail,
  normalizeNationalAddress,
  normalizeName,
  normalizeNationalId,
  normalizePhone,
  validateEmail,
  validateFullName,
  validateNationalAddress,
  validateNationalId,
  validatePhone,
} from "@/lib/utils";

interface PrepareBody {
  full_name?: string;
  national_id?: string;
  phone?: string;
  email?: string;
  national_address?: string;
  role_id?: string;
  gender?: string;
  token?: string;
  /** العقد المختار لمن له أكثر من وظيفة */
  record?: string;
  template_version?: string;
  /** قيم المتغيرات التي يكتبها الموظف */
  fields?: Record<string, string>;
}

/**
 * الخطوة 1 من الإرسال: التحقق من هوية الموظف وإنشاء سجل العقد
 * وإصدار روابط رفع موقعة (Signed Upload URLs) لملفات العقد.
 */
export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as PrepareBody;
    const sb = getServiceSupabase();
    const settings = await loadContractSettings();
    const cc = settings.default_country_code;

    const nationalId = normalizeNationalId(b.national_id ?? "");
    const phone = normalizePhone(b.phone ?? "", cc);
    const fullName = normalizeName(b.full_name ?? "");
    const email = normalizeEmail(b.email ?? "");
    const nationalAddress = normalizeNationalAddress(b.national_address ?? "");

    if (!nationalId) return errorJson("رقم الهوية مطلوب");
    const phoneErr = validatePhone(phone);
    if (phoneErr) return errorJson(phoneErr);
    const nameErr = validateFullName(fullName);
    if (nameErr) return errorJson(nameErr);
    const emailErr = validateEmail(email);
    if (emailErr) return errorJson(emailErr);
    const addrErr = validateNationalAddress(nationalAddress);
    if (addrErr) return errorJson(addrErr);

    // --- الموظف ---
    const ref = { national_id: nationalId, record: b.record, role_id: b.role_id };
    const { rows: records } = await personRecords(ref, "id,full_name,national_id,phone,role_id,invite_token,source,gender,extra,id_confirmed");
    let emp = pickRecord(records, ref);
    if (!emp && records.length) return errorJson("العقد المختار غير متاح، يرجى تحديث الصفحة", 409);
    const idErr = validateNationalId(nationalId, settings.strict_id_validation, records.some((r) => r.id_confirmed));
    if (idErr) return errorJson(idErr);

    // الجنس المسجل لدى الإدارة لا يغيّره الموظف، ويُطلب ممن لم يُسجَّل له
    const gender = emp?.gender ?? b.gender;
    if (!isGender(gender)) return errorJson("يرجى تحديد الجنس (ذكر أو أنثى). إن لم تظهر لك الخانة فحدّث الصفحة");

    // عقود الموظف الموقّعة في استعلام واحد (بدل استعلامين منفصلين)
    let needsApproval = !emp;
    let roleId: string | undefined = undefined;
    if (emp) {
      const { data: signed } = await sb
        .from("contracts")
        .select("contract_year,approval_status")
        .eq("employee_id", emp.id)
        .eq("status", "signed");
      const rows = (signed ?? []) as Array<{ contract_year: number; approval_status: string }>;
      if (rows.some((c) => c.contract_year === settings.contract_year)) {
        return errorJson("تم توقيع عقدك لهذا العام مسبقاً", 409, { already_signed: true });
      }
      // هوية سجّلت ذاتياً ولم يُعتمد لها عقد بعد: العقد يحتاج اعتماد الإدارة
      if (emp.source === "self") needsApproval = !rows.some((c) => c.approval_status === "approved");
      // الموظف المسجل يؤكد بياناته المعروضة أو يعدّلها، والتعديلات تُحفظ في سجله
      roleId = emp.role_id ?? (isUuid(b.role_id) ? b.role_id : undefined);
    } else {
      if (!settings.allow_unregistered) {
        return errorJson("رقم الهوية غير مسجل في قائمة الموظفين، يرجى التواصل مع الموارد البشرية", 403);
      }
      if (!isUuid(b.role_id)) return errorJson("يرجى اختيار الوظيفة");
      roleId = b.role_id;
    }
    if (!roleId) return errorJson("يرجى اختيار الوظيفة");
    const unregistered = needsApproval;
    if (settings.approval_required_all) needsApproval = true;

    const role = await loadRoleWithTemplate(roleId);
    if (!role || !role.is_active) return errorJson("الوظيفة غير متاحة");
    if (role.gender && role.gender !== gender) {
      return errorJson(role.gender === "male" ? "عقد هذه الوظيفة رجالي" : "عقد هذه الوظيفة نسائي");
    }
    // رقم الإقامة (لا يبدأ بـ 1) لا يختار إلا وظيفة "متطوع غير سعودي"، ما لم تحددها الإدارة مسبقاً
    const roleChosenByEmployee = !emp?.role_id;
    if (roleChosenByEmployee && isIqama(nationalId) && !isNonSaudiRole(role.name)) {
      return errorJson("حاملو رقم الإقامة يمكنهم اختيار وظيفة \"متطوع غير سعودي\" فقط");
    }
    if (roleChosenByEmployee && !isIqama(nationalId) && isNonSaudiRole(role.name)) {
      return errorJson("هذه الوظيفة مخصصة لحاملي رقم الإقامة");
    }

    const template = role.contract_templates;
    if (!template) return errorJson("لا يوجد عقد لهذه الوظيفة", 404);
    const letterhead = templateLetterhead(template, settings);
    const resolved =
      template.mode === "editor"
        ? resolveForEmployee(template.body_html, settings.contract_variables, emp?.extra)
        : { variables: settings.contract_variables, fields: [], missing: [], unknown: [] };
    if (resolved.unknown.length) return errorJson(UNKNOWN_VARIABLES_MESSAGE, 409);
    if (resolved.missing.length) return errorJson(missingValuesMessage(resolved.missing), 409);
    if (b.template_version && b.template_version !== templateVersion(template, resolved.variables, letterhead, settings.representative)) {
      return errorJson("تم تحديث نص العقد من قبل الإدارة، يرجى تحديث الصفحة ومراجعة العقد من جديد", 409);
    }

    const typed = Object.fromEntries(resolved.fields.map((f) => [f.key, cleanFieldValue(b.fields?.[f.key])]));
    const blank = Object.keys(typed).filter((k) => !typed[k]);
    if (blank.length) return errorJson(`يرجى كتابة: ${blank.map(variableLabel).join("، ")}. إن لم تظهر لك الخانة فحدّث الصفحة`);
    const extra = { ...(emp?.extra ?? {}), ...typed };

    if (!emp) {
      const { data: created, error } = await sb
        .from("employees")
        .insert({ full_name: fullName, national_id: nationalId, phone, email, national_address: nationalAddress, role_id: role.id, gender, extra, source: "self" })
        .select("id,full_name,national_id,phone,role_id,invite_token,source,gender,extra,id_confirmed")
        .single();
      if (error || !created) return errorJson("تعذر تسجيل بيانات الموظف: " + (error?.message ?? ""), 500);
      emp = created;
    } else {
      // حفظ ما عدّله الموظف من بياناته (الاسم، الجوال، البريد) والوظيفة إن لم تكن محددة
      const patch: Record<string, unknown> = { email, phone, full_name: fullName, national_address: nationalAddress, gender, ...(resolved.fields.length ? { extra } : {}) };
      if (!emp.role_id) patch.role_id = role.id;
      const { error: upErr } = await sb.from("employees").update(patch).eq("id", emp.id);
      if (upErr) return errorJson("تعذر تحديث بيانات الموظف: " + upErr.message, 500);
      emp.full_name = fullName;
      emp.phone = phone;
    }
    const employee = emp!;

    const year = settings.contract_year;

    // حذف أي محاولات سابقة غير مكتملة
    await sb
      .from("contracts")
      .delete()
      .eq("employee_id", employee.id)
      .eq("contract_year", year)
      .eq("status", "pending_upload");

    const nameForFile = fullName;
    const fileName = contractFileName(nameForFile, year);
    const secret = newSecret();

    // معرّف العقد يُنشأ هنا لتُحسب مسارات الملفات قبل الإدخال (إدخال واحد بدل إدخال ثم تحديث)
    const contractId = randomUUID();
    const base = `${role.slug}/${year}/${contractId}`;
    const paths = {
      pdf: `${base}.pdf`,
      image: `${base}.jpg`,
      signature: `${base}-signature.png`,
    };

    const { data: contract, error: cErr } = await sb
      .from("contracts")
      .insert({
        id: contractId,
        pdf_path: paths.pdf,
        image_path: paths.image,
        signature_path: paths.signature,
        employee_id: employee.id,
        role_id: role.id,
        template_id: template.id,
        contract_year: year,
        status: "pending_upload",
        full_name: nameForFile,
        national_id: nationalId,
        phone,
        email,
        national_address: nationalAddress,
        approval_status: needsApproval ? "pending" : "approved",
        unregistered,
        role_name: role.name,
        folder_name: role.folder_name,
        file_name: fileName,
        consent_text: settings.consent_text,
        template_snapshot: {
          title: template.title,
          mode: template.mode,
          body_html: template.body_html,
          updated_at: template.updated_at,
          // قيم المتغيرات الخاصة وقت التوقيع (لإعادة توليد الملف بنفس النص)
          variables: usedVariables(template.body_html, resolved.variables).map((v) => ({ key: v.key, value: v.source === "employee" ? typed[v.key] : v.value })),
          // الكليشة العامة التي وقّع عليها (null: بدونها)
          letterhead,
          layout: LAYOUT,
          representative: settings.representative,
        },
        upload_secret_hash: sha256(secret),
        ip_address: (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null,
        user_agent: req.headers.get("user-agent")?.slice(0, 400) ?? null,
      })
      .select("id")
      .single();
    if (cErr || !contract) return errorJson("تعذر إنشاء سجل العقد: " + (cErr?.message ?? ""), 500);

    // مسارات التخزين لاتينية، والتسمية العربية تُطبق عند التنزيل والتصدير
    const uploads: Record<string, { path: string; token: string; direct_url?: string }> = {};
    for (const [k, path] of Object.entries(paths)) {
      const { data, error } = await sb.storage.from(BUCKET_SIGNED).createSignedUploadUrl(path, { upsert: true });
      if (error || !data) return errorJson("تعذر تجهيز رفع الملفات: " + (error?.message ?? ""), 500);
      // رفع مباشر إلى الـ Bucket إن كان مفعّلاً (والرابط العادي احتياطي)
      const direct = await directPutUrl(BUCKET_SIGNED, path).catch(() => null);
      uploads[k] = { path, token: data.token, ...(direct ? { direct_url: direct } : {}) };
    }
    return json({
      contract_id: contract.id,
      secret,
      file_name: fileName,
      bucket: BUCKET_SIGNED,
      uploads,
    });
  } catch (e) {
    return errorJson(e instanceof Error ? e.message : "خطأ في الخادم", 500);
  }
}
