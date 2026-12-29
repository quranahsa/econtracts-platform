/** المتغيرات الخاصة التي تضيفها الإدارة لنصوص العقود — مشترك بين الخادم والمتصفح */
import { LAYOUT, type ContractTemplate, type ContractVariable, type Letterhead, type Representative } from "./types";
import { CONTRACT_VARIABLES, escapeHtml } from "./utils";

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const RESERVED = new Set<string>([...CONTRACT_VARIABLES.map((v) => v.key), "التوقيع", "توقيع_الجمعية"]);

/** المسافات تصبح شرطة سفلية مثل بقية المتغيرات */
export function normalizeVariableKey(input: string): string {
  return input.replace(/[{}]/g, "").trim().replace(/\s+/g, "_");
}

export function validateVariableKey(key: string, existing: ContractVariable[]): string | null {
  if (!key) return "اكتب اسم المتغير";
  if (key.length > 40) return "اسم المتغير طويل (40 حرفاً كحد أقصى)";
  if (!/^[\p{L}\p{M}\p{N}_]+$/u.test(key)) return "اسم المتغير يقبل الحروف والأرقام فقط";
  if (RESERVED.has(key)) return "هذا الاسم مستخدم لمتغير جاهز في المنصة";
  if (existing.some((v) => v.key === key)) return "يوجد متغير بهذا الاسم";
  return null;
}

/** متغيران يُملآن من بطاقة «توقيع الجمعية» في الإعدادات، ما لم تُضف الإدارة متغيراً بالاسم نفسه */
export const REPRESENTATIVE_VARIABLES = [
  { key: "اسم_الممثل", label: "اسم ممثل الجمعية (من الإعدادات)" },
  { key: "وظيفة_الممثل", label: "وظيفة ممثل الجمعية (من الإعدادات)" },
] as const;

/** متغيرات العقد وممثل الجمعية معاً: كلٌّ منهما يكمل ما ينقص الآخر */
export function withRepresentative(
  vars: ContractVariable[] | null | undefined,
  saved: Representative | null,
): { contract_variables: ContractVariable[]; representative: Representative | null } {
  const own = vars ?? [];
  const find = (...keys: string[]) => own.find((v) => keys.includes(v.key) && v.value.trim())?.value.trim() ?? "";
  const name = saved?.name.trim() || find("اسم_الممثل");
  const title = saved?.title.trim() || find("وظيفة_الممثل", "صفة_الممثل", "منصب_الممثل");
  const extra = [
    { key: REPRESENTATIVE_VARIABLES[0].key, value: name },
    { key: REPRESENTATIVE_VARIABLES[1].key, value: title },
  ].filter((v) => v.value && !own.some((o) => o.key === v.key));
  return { contract_variables: [...own, ...extra], representative: name || title ? { name, title } : null };
}

/** متغيرات في النص لا يعرفها النظام، فتظهر في العقد كما كُتبت */
export function unknownVariables(html: string, vars: ContractVariable[]): string[] {
  const known = new Set([...RESERVED, ...vars.map((v) => v.key)]);
  return [...new Set([...(html ?? "").matchAll(TOKEN)].map((m) => m[1]))].filter((k) => !known.has(k));
}

/** المتغيرات الخاصة المستخدمة فعلاً داخل النص */
export function usedVariables(html: string, vars: ContractVariable[] | null | undefined): ContractVariable[] {
  if (!vars?.length) return [];
  const keys = new Set([...(html ?? "").matchAll(TOKEN)].map((m) => m[1]));
  return vars.filter((v) => keys.has(v.key) && !RESERVED.has(v.key));
}

/**
 * يستبدل المتغيرات الخاصة بقيمها قبل دمج بيانات الموظف،
 * فيمكن أن تحتوي القيمة على متغير جاهز مثل {{الاسم}}.
 */
export function expandCustomVariables(html: string, vars: ContractVariable[] | null | undefined): string {
  const used = usedVariables(html, vars);
  if (!used.length) return html;
  const map = new Map(used.map((v) => [v.key, escapeHtml(v.value).replace(/\r?\n/g, "<br>")]));
  return html.replace(TOKEN, (m, key: string) => map.get(key) ?? m);
}

// قيم ثابتة الترتيب: قاعدة البيانات قد تعيد مفاتيح jsonb بترتيب مختلف
const letterheadKey = ({ url, margins: m }: Letterhead) => JSON.stringify([url, m.top, m.right, m.bottom, m.left]);

/** إصدار العقد: يتغير بتغيّر القالب أو الكليشة العامة أو قيمة متغير مستخدم فيه، حتى لا يُوقَّع عقد غير المعروض */
export function templateVersion(
  t: Pick<ContractTemplate, "mode" | "body_html" | "updated_at">,
  vars: ContractVariable[] | null | undefined,
  letterhead: Letterhead | null,
  representative: Representative | null,
): string {
  const used = t.mode === "editor" ? usedVariables(t.body_html, vars) : [];
  const extra = [
    ...(used.length ? [JSON.stringify(used.map((v) => [v.key, v.value]))] : []),
    ...(letterhead ? [letterheadKey(letterhead)] : []),
    ...(t.mode === "editor" && representative ? [JSON.stringify([representative.name, representative.title])] : []),
  ];
  return [t.updated_at, `L${LAYOUT}`, ...extra].join("#");
}
