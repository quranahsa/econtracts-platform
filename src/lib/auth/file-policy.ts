import "server-only";
import { query } from "@/lib/db/sql";
import { BUCKET_LICENSE } from "@/lib/license";
import { currentAccess } from "@/lib/supabase/server";
import { CONTRACT_FILE_COLUMNS } from "@/lib/types";
import { hasPermission } from "./permissions";

/** صلاحيات الوصول المباشر لملفات التخزين من لوحة التحكم */

export async function canReadFile(bucket: string, path: string): Promise<boolean> {
  const a = await currentAccess();
  if (!a) return false;
  if (a.is_super) return true;
  if (bucket === "templates") return hasPermission(a, "roles.view");
  if (bucket === "backups") return hasPermission(a, "backups.manage");
  if (bucket === BUCKET_LICENSE) {
    if (!hasPermission(a, "license.view")) return false;
    if (!a.gender_scope) return true;
    const own = await query(`select 1 from license_applications where id::text = $1 and gender = $2`, [path.split("/")[0], a.gender_scope]);
    return own.length > 0;
  }
  if (bucket !== "signed-contracts") return false;
  // صورة توقيع الجمعية وختمها لا تُنزَّل منفردة (تظهر داخل العقد فقط)
  if (path.startsWith("association/") || /-assoc-(signature|stamp)\.png$/.test(path)) return false;
  if (a.gender_scope) {
    const own = await query(
      `select 1 from contracts c join employees e on e.id = c.employee_id
        where e.gender = $2 and $1 in (${CONTRACT_FILE_COLUMNS.map((k) => `c.${k}`).join(", ")}) limit 1`,
      [path, a.gender_scope],
    );
    if (!own.length) return false;
  }
  if (hasPermission(a, "archive.view")) return true;
  if (!hasPermission(a, "requests.view")) return false;
  // من يراجع الطلبات فقط يفتح العقود التي تنتظر الاعتماد دون بقية الأرشيف
  const r = await query(
    `select 1 from contracts where approval_status = 'pending' and $1 in (pdf_path, image_path, signature_path) limit 1`,
    [path],
  );
  return r.length > 0;
}

/** الكليشة وملفات القوالب لمن يحرر العقود، والشعار (branding/) لمن يعدّل الإعدادات */
export async function canUploadFile(bucket: string, path: string): Promise<boolean> {
  const a = await currentAccess();
  if (!a) return false;
  if (a.is_super) return true;
  if (bucket !== "templates") return false;
  return hasPermission(a, path.startsWith("branding/") ? "settings.manage" : "roles.edit");
}

export async function canRemoveFiles(bucket: string, paths: string[]): Promise<boolean> {
  const a = await currentAccess();
  if (!a) return false;
  if (a.is_super) return true;
  if (bucket === "signed-contracts") {
    if (!hasPermission(a, ["archive.delete", "employees.delete"])) return false;
    // تُحذف الملفات بعد حذف سجلها، فلا يُسمح بحذف ملف ما زال مرتبطاً بعقد
    const r = await query(
      `select 1 from contracts where ${CONTRACT_FILE_COLUMNS.map((c) => `${c} = any($1)`).join(" or ")} limit 1`,
      [paths],
    );
    return r.length === 0;
  }
  if (bucket !== "templates") return false;
  return paths.every((p) => hasPermission(a, p.startsWith("branding/") ? "settings.manage" : "roles.edit"));
}
