/** المتغيرات الخاصة التي تضيفها الإدارة لنصوص العقود — مشترك بين الخادم والمتصفح */
import { LAYOUT, type ContractField, type ContractTemplate, type ContractVariable, type Letterhead, type Representative } from "./types";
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

/** أسماء أخرى شائعة لبيانات موجودة في المنصة */
const ALIASES: Record<string, string[]> = {
  الاسم: ["اسم_المعلم", "اسم_الموظف", "الاسم_الكامل", "اسم_الطرف_الثاني"],
  الهوية: ["رقم_الهوية", "رقم_هوية_المعلم", "هوية_المعلم", "رقم_الهوية_الوطنية"],
  الجوال: ["رقم_الجوال", "جوال_المعلم", "رقم_جوال_المعلم"],
  البريد: ["البريد_الإلكتروني", "البريد_الالكتروني"],
  العنوان_الوطني: ["عنوان_المعلم", "عنوان_الموظف", "العنوان_الوطني_المختصر"],
  الوظيفة: ["المسمى_الوظيفي"],
  اليوم: ["اسم_اليوم", "يوم_التوقيع"],
  التاريخ: ["تاريخ_اليوم", "تاريخ_التوقيع", "التاريخ_الميلادي"],
  السنة: ["سنة_العقد"],
  الجهة: ["اسم_الجهة", "اسم_الجمعية"],
};

/** بيانات لا يحفظها ملف الموظف، فيكتبها قبل التوقيع إن ذُكرت في نص عقده */
const EMPLOYEE_DEFAULTS = ["الجنسية", "تاريخ_الميلاد"];

/**
 * متغيرات الإدارة ثم ما تعرفه المنصة بأسماء أخرى. تُضاف كمتغيرات عادية فتُحفظ قيمها مع العقد عند توقيعه،
 * والعقود الموقّعة قبلها لا يتغير نصها. متغير الإدارة يغلب إن تساوى الاسم.
 */
function withKnown(own: ContractVariable[]): ContractVariable[] {
  const extra: ContractVariable[] = [
    ...Object.entries(ALIASES).flatMap(([key, names]) => names.map((n) => ({ key: n, value: `{{${key}}}` }))),
    ...EMPLOYEE_DEFAULTS.map((key) => ({ key, value: "", source: "employee" as const })),
  ];
  return [...own, ...extra.filter((v) => !own.some((o) => o.key === v.key))];
}

/** المتغيرات التي تختلف قيمتها من موظف لآخر */
export function employeeVariables(own: ContractVariable[] | null | undefined): ContractVariable[] {
  return withKnown(own ?? []).filter((v) => v.source);
}

export const variableLabel = (key: string) => key.replace(/_/g, " ");

/** قيمة خانة الموظف: سطر واحد بلا أقواس متغيرات */
export const cleanFieldValue = (v: unknown) => (typeof v === "string" ? v.replace(/[{}]/g, "").replace(/\s+/g, " ").trim().slice(0, 200) : "");

/** متغيرات ممثل الجمعية التي تُملأ من خانته */
export const REPRESENTATIVE_KEYS = ["اسم_الممثل", "وظيفة_الممثل", "صفة_الممثل", "منصب_الممثل"];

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
    ...REPRESENTATIVE_KEYS.slice(1).map((key) => ({ key, value: title })),
  ].filter((v) => v.value && !own.some((o) => o.key === v.key));
  return { contract_variables: withKnown([...own, ...extra]), representative: name || title ? { name, title } : null };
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
  // ما يكتبه الموظف يُدمج مع بياناته لاحقاً
  const used = usedVariables(html, vars).filter((v) => v.source !== "employee");
  if (!used.length) return html;
  const map = new Map(used.map((v) => [v.key, escapeHtml(v.value).replace(/\r?\n/g, "<br>")]));
  return html.replace(TOKEN, (m, key: string) => map.get(key) ?? m);
}

/** متغيرات العقد لموظف بعينه: قيمه المحفوظة، والخانات التي يكتبها، وما يمنع عرض العقد للتوقيع */
export function resolveForEmployee(
  html: string,
  vars: ContractVariable[],
  extra: Record<string, string> | null | undefined,
): { variables: ContractVariable[]; fields: ContractField[]; missing: string[]; unknown: string[] } {
  const saved = (key: string) => cleanFieldValue(extra?.[key]);
  const variables = vars.map((v) => (v.source === "admin" ? { ...v, value: saved(v.key) } : v));
  const used = usedVariables(html, variables);
  return {
    variables,
    fields: used.filter((v) => v.source === "employee").map((v) => ({ key: v.key, value: saved(v.key) })),
    missing: used.filter((v) => v.source === "admin" && !v.value).map((v) => v.key),
    unknown: unknownVariables(expandCustomVariables(html, variables), variables.filter((v) => v.source === "employee")),
  };
}

export const UNKNOWN_VARIABLES_MESSAGE = "نص هذا العقد لم يكتمل بعد لدى الإدارة، يرجى التواصل مع الموارد البشرية";
export const missingValuesMessage = (keys: string[]) =>
  `بيانات عقدك لم تكتمل لدى الإدارة (${keys.map(variableLabel).join("، ")})، يرجى التواصل مع الموارد البشرية`;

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
