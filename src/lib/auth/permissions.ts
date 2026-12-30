/** صلاحيات مستخدمي لوحة التحكم (مشتركة بين الواجهة والخادم) */
import type { Gender } from "@/lib/utils";

export const PERMISSION_GROUPS = [
  {
    title: "المتابعة والرسائل",
    items: [
      { key: "tracking.view", label: "عرض لوحة المتابعة", hint: "الإحصائيات ومن وقّع ومن لم يوقّع" },
      { key: "tracking.export", label: "تصدير المتابعة إلى Excel" },
      { key: "report.view", label: "تقرير توقيع المعلمين", hint: "عرضه وطباعته وتصديره" },
      { key: "messages.send", label: "إرسال رسائل واتساب للموظفين", hint: "التذكير، طلب إكمال البيانات، نسخة العقد، ونسخ رابط التوقيع" },
    ],
  },
  {
    title: "الموظفون",
    items: [
      { key: "employees.view", label: "عرض الموظفين" },
      { key: "employees.edit", label: "إضافة موظف وتعديل بياناته", hint: "ومنها إرسال رابط تعديل البيانات" },
      { key: "employees.import", label: "استيراد الموظفين من Excel" },
      { key: "employees.delete", label: "حذف موظف", hint: "يحذف معه عقوده الموقّعة" },
    ],
  },
  {
    title: "الوظائف وقوالب العقود",
    items: [
      { key: "roles.view", label: "عرض الوظائف" },
      { key: "roles.edit", label: "إضافة الوظائف وتعديلها وتحرير نص العقد" },
      { key: "roles.delete", label: "حذف وظيفة" },
    ],
  },
  {
    title: "أرشيف العقود",
    items: [
      { key: "archive.view", label: "عرض العقود الموقّعة وتنزيلها" },
      { key: "archive.edit", label: "تعديل بيانات عقد في الأرشيف" },
      { key: "archive.delete", label: "حذف عقد موقّع" },
    ],
  },
  {
    title: "الطلبات",
    items: [
      { key: "requests.view", label: "عرض الطلبات" },
      { key: "requests.decide", label: "اعتماد الطلبات ورفضها" },
    ],
  },
  {
    title: "الرخصة المهنية",
    items: [
      { key: "license.view", label: "عرض طلبات الرخصة المهنية", hint: "ومرفقاتها، وتصديرها إلى Excel" },
      { key: "license.manage", label: "تغيير حالة طلبات الرخصة وحذفها" },
    ],
  },
  {
    title: "الإعدادات",
    items: [
      { key: "settings.manage", label: "تعديل إعدادات المنصة وربط واتساب" },
      { key: "backups.manage", label: "النسخ الاحتياطية", hint: "النسخة تحتوي جميع بيانات المنصة" },
    ],
  },
] as const;

export type Permission = (typeof PERMISSION_GROUPS)[number]["items"][number]["key"];

export const ALL_PERMISSIONS: Permission[] = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.key));

/** صلاحيات لا معنى لها بدون صلاحية العرض */
export const REQUIRES: Partial<Record<Permission, Permission>> = {
  "tracking.export": "tracking.view",
  "report.view": "tracking.view",
  "employees.edit": "employees.view",
  "employees.import": "employees.view",
  "employees.delete": "employees.view",
  "roles.edit": "roles.view",
  "roles.delete": "roles.view",
  "archive.edit": "archive.view",
  "archive.delete": "archive.view",
  "requests.decide": "requests.view",
  "license.manage": "license.view",
};

/** يستبعد القيم غير المعروفة، ويضيف صلاحية العرض اللازمة لكل صلاحية */
export function normalizePermissions(input: unknown): Permission[] {
  const set = new Set<Permission>();
  for (const p of Array.isArray(input) ? input : []) {
    if (!ALL_PERMISSIONS.includes(p as Permission)) continue;
    set.add(p as Permission);
    const need = REQUIRES[p as Permission];
    if (need) set.add(need);
  }
  return ALL_PERMISSIONS.filter((p) => set.has(p));
}

export interface Access {
  /** مدير كامل الصلاحيات: كل شيء، ومنه إدارة المستخدمين */
  is_super: boolean;
  permissions: Permission[];
  /** يرى بيانات الرجال فقط أو النساء فقط، أو الجميع (null) */
  gender_scope: Gender | null;
}

/** النسخة الاحتياطية تحوي بيانات الجميع، فلا تُمنح لمن حُدّد نطاقه برجال أو نساء */
export function permissionsForScope(permissions: Permission[], scope: Gender | null): Permission[] {
  return scope ? permissions.filter((p) => p !== "backups.manage") : permissions;
}

export function hasPermission(a: Access | null | undefined, need: Permission | readonly Permission[]): boolean {
  if (!a) return false;
  if (a.is_super) return true;
  const list = typeof need === "string" ? [need] : need;
  return list.some((p) => a.permissions.includes(p));
}
