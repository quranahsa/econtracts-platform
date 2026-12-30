import { hasPermission } from "@/lib/auth/permissions";
import { cleanFieldValue } from "@/lib/custom-variables";
import { invalidateTable } from "@/lib/cache";
import { withTransaction } from "@/lib/db/sql";
import { importEmployees, type ImportRow } from "@/lib/employee-import";
import { errorJson, isUuid, json, loadSettings } from "@/lib/server-data";
import { currentAccess } from "@/lib/supabase/server";
import {
  isConfirmableId,
  isGender,
  normalizeEmail,
  normalizeName,
  normalizeNationalAddress,
  normalizeNationalId,
  normalizePhone,
  validateEmail,
  validateNationalAddress,
  validateNationalId,
  validatePhone,
} from "@/lib/utils";

const MAX_ROWS = 20000;

/**
 * استيراد الموظفين من ملف Excel (يقرؤه المتصفح).
 * apply = false: معاينة ما سيحدث لكل صف دون حفظ. الحفظ كله في عملية واحدة: ينجح كله أو لا يتغير شيء.
 */
export async function POST(req: Request) {
  const access = await currentAccess();
  if (!access || !hasPermission(access, "employees.import")) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const b = (await req.json().catch(() => ({}))) as { rows?: Partial<Record<keyof ImportRow, unknown>>[]; apply?: boolean };
    if (!Array.isArray(b.rows) || !b.rows.length) return errorJson("لا توجد صفوف للاستيراد");
    if (b.rows.length > MAX_ROWS) return errorJson(`الحد الأقصى ${MAX_ROWS} صف في الملف الواحد`);
    const settings = await loadSettings();
    const cc = settings.default_country_code;
    const scope = access.gender_scope;
    const apply = b.apply === true;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const ok = (v: string, err: string | null) => (v && !err ? v : "");

    const rows: ImportRow[] = [];
    for (const r of b.rows) {
      const line = Number(r.line);
      const national_id = normalizeNationalId(str(r.national_id));
      const id_confirmed = r.id_confirmed === true && isConfirmableId(national_id);
      // في المعاينة تصل أيضاً الهويات التي يمكن للمشرف قبولها
      if (validateNationalId(national_id, settings.strict_id_validation, id_confirmed || (!apply && isConfirmableId(national_id))))
        return errorJson(`الصف ${line}: رقم الهوية غير صحيح`);
      const gender = isGender(r.gender) ? r.gender : null;
      if (scope && gender && gender !== scope) return errorJson(`الصف ${line}: خارج نطاق صلاحيتك`, 403);
      const role = str(r.role);
      if (role && (apply || !role.startsWith("new:")) && !isUuid(role)) return errorJson(`الصف ${line}: الوظيفة غير صحيحة`);
      const phone = normalizePhone(str(r.phone), cc);
      const phone2 = normalizePhone(str(r.phone2), cc);
      const email = normalizeEmail(str(r.email));
      const address = normalizeNationalAddress(str(r.national_address));
      rows.push({
        line,
        national_id,
        id_confirmed,
        full_name: normalizeName(str(r.full_name)),
        phone: ok(phone, validatePhone(phone)),
        phone2: ok(phone2, validatePhone(phone2)),
        email: ok(email, validateEmail(email)),
        national_address: ok(address, validateNationalAddress(address)),
        gender,
        role,
        extra: Object.fromEntries(
          Object.entries((r.extra ?? {}) as Record<string, unknown>).map(([k, v]) => [k, cleanFieldValue(str(v))]).filter(([, v]) => v),
        ),
      });
    }

    const plan = await withTransaction(async (c) => {
      const ids = [...new Set(rows.map((r) => r.role).filter(isUuid))];
      const roles = await c.query(`select id from job_roles where id = any($1::uuid[]) and ($2::text is null or gender is null or gender = $2)`, [ids, scope]);
      if (roles.rows.length !== ids.length) throw new Error("إحدى الوظائف غير موجودة أو خارج نطاق صلاحيتك، حدّث الصفحة وأعد رفع الملف");
      return importEmployees(c, rows, { scope, year: settings.contract_year, apply });
    });
    if (apply) invalidateTable("employees");
    return json({ rows: plan });
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err.code === "23505") return errorJson("تغيّرت بيانات الموظفين أثناء الاستيراد ولم يُحفظ شيء، أعد المحاولة", 409);
    return errorJson(err.message ?? "خطأ في الخادم", 500);
  }
}
