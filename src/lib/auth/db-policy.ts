import "server-only";
import type { DbResult, QueryPlan } from "@/lib/db/query";
import { CONTRACT_FILE_COLUMNS } from "@/lib/types";
import { hasPermission, type Access, type Permission } from "./permissions";

/**
 * سياسة الوصول لواجهة /api/db للمستخدمين محدودي الصلاحيات.
 * المبدأ: كل ما لم يُسمح به صراحة هنا مرفوض (الجداول الجديدة لا تُفتح تلقائياً).
 */

// أعمدة لا يصل إليها المستخدم المحدود إطلاقاً
const SECRET = new Set(["edit_token", "edit_token_expires_at", "upload_secret_hash"]);
// إعدادات البوابة (قد تحتوي مفاتيح سرية)
const GATEWAY = new Set([
  "whatsapp_token",
  "whatsapp_endpoint",
  "whatsapp_text_endpoint",
  "whatsapp_auth_header",
  "whatsapp_token_prefix",
  "whatsapp_body_template",
  "whatsapp_text_body_template",
]);
const CONTRACT_EDITABLE = new Set(["full_name", "national_id", "phone", "email", "national_address", "file_name"]);
const CONTRACT_FILES = new Set<string>(CONTRACT_FILE_COLUMNS);

const isStr = (v: unknown): v is string | undefined => v === undefined || typeof v === "string";

function hidden(a: Access, col: string): boolean {
  if (SECRET.has(col)) return true;
  if (col === "invite_token") return !hasPermission(a, "messages.send");
  return GATEWAY.has(col) && !hasPermission(a, "settings.manage");
}

/** هل يُسمح بقراءة الجدول بهذه الأعمدة والشروط؟ */
function canRead(a: Access, plan: QueryPlan, columns: string): boolean {
  const can = (p: Permission | Permission[]) => hasPermission(a, p);
  const has = (col: string, value: unknown) => plan.filters.some((f) => f.col === col && f.op === "eq" && f.value === value);

  // العلاقات المضمّنة: لكل جدول مضمّن صلاحيته
  let own = columns;
  if (plan.table === "edit_requests") own = own.replace(/\bemployees\(national_id\)/, "id");
  for (const [, rel] of own.matchAll(/([a-z_][a-z0-9_]*)(?:!inner)?\(/g)) {
    if (rel === "job_roles") continue;
    if (rel === "contract_templates" && can("roles.view")) continue;
    if (rel === "employees" && can("employees.view")) continue;
    if (rel === "contracts" && can("archive.view")) continue;
    return false;
  }

  switch (plan.table) {
    case "app_settings":
    case "job_roles":
      return true;
    case "contract_templates":
      return can("roles.view");
    case "employees":
      return can("employees.view");
    case "employee_status":
      return can("tracking.view");
    case "edit_requests":
      return can("requests.view");
    case "license_applications":
      return can("license.view");
    case "contracts":
      if (can("archive.view")) return true;
      if (can("requests.view") && has("approval_status", "pending")) return true;
      // مسارات ملفات عقود الموظف قبل حذفه
      return can("employees.delete") && columns.split(",").every((c) => CONTRACT_FILES.has(c.trim()));
    default:
      return false;
  }
}

function canWrite(a: Access, plan: QueryPlan): boolean {
  const can = (p: Permission | Permission[]) => hasPermission(a, p);
  const rows = Array.isArray(plan.values) ? plan.values : [plan.values ?? {}];
  const keys = rows.flatMap((r) => Object.keys(r));
  const { action } = plan;
  switch (plan.table) {
    case "employees":
      if (action === "delete") return can("employees.delete");
      if (keys.some((k) => k === "id" || k === "invite_token" || SECRET.has(k))) return false;
      return action === "upsert" ? can("employees.import") : can("employees.edit");
    case "job_roles":
      return action === "delete" ? can("roles.delete") : can("roles.edit");
    case "contract_templates":
      return can("roles.edit");
    case "contracts":
      if (action === "delete") return can("archive.delete");
      return action === "update" && can("archive.edit") && keys.every((k) => CONTRACT_EDITABLE.has(k));
    case "app_settings":
      if (action !== "update") return false;
      // المتغيرات الخاصة تُدار من محرر العقد
      if (keys.length > 0 && keys.every((k) => k === "contract_variables")) return can(["settings.manage", "roles.edit"]);
      return can("settings.manage");
    default:
      return false;
  }
}

export function planAllowed(a: Access, plan: QueryPlan): boolean {
  if (a.is_super) return true;
  if (!isStr(plan.columns) || !isStr(plan.returning)) return false;
  // الأعمدة المخفية لا تُستخدم في الشروط أو الترتيب (حتى لا تُستنتج قيمها)
  if ([...plan.filters, ...plan.order].some((f) => hidden(a, f.col))) return false;
  switch (plan.action) {
    case "select":
      return canRead(a, plan, plan.columns ?? "*");
    case "insert":
    case "upsert":
    case "update":
    case "delete":
      return canWrite(a, plan) && (!plan.returning || canRead(a, plan, plan.returning));
    default:
      return false;
  }
}

/** يفرّغ الأعمدة المخفية من النتيجة قبل إرسالها للمتصفح */
export function redactResult(a: Access, res: DbResult): DbResult {
  if (a.is_super || !res.data) return res;
  return { ...res, data: redact(a, res.data) };
}

export function redact<T>(a: Access, v: T): T {
  if (Array.isArray(v)) return v.map((x) => redact(a, x)) as T;
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => {
      if (!hidden(a, k)) return [k, redact(a, x)];
      // الواجهة تحتاج معرفة أن البوابة مضبوطة، دون عنوانها
      return [k, k === "whatsapp_endpoint" && x ? "configured" : null];
    }),
  ) as T;
}
