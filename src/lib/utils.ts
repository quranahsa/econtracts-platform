// أدوات مشتركة (تعمل في الخادم والمتصفح)

/** تحويل الأرقام العربية/الفارسية إلى أرقام لاتينية */
export function toLatinDigits(input: string): string {
  return (input ?? "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function onlyDigits(input: string): string {
  return toLatinDigits(input ?? "").replace(/\D/g, "");
}

/** الاسم الثلاثي: ثلاثة مقاطع على الأقل، كل مقطع حرفان فأكثر */
export function validateFullName(name: string): string | null {
  const n = normalizeName(name);
  if (!n) return "الاسم الكامل مطلوب";
  const parts = n.split(" ").filter(Boolean);
  if (parts.length < 3 || parts.some((p) => p.length < 2)) return "يرجى إدخال الاسم الثلاثي (الاسم، اسم الأب، العائلة)";
  return null;
}

export function normalizeEmail(input: string): string {
  return toLatinDigits(input ?? "").trim().toLowerCase();
}

export function validateEmail(email: string): string | null {
  if (!email) return "البريد الإلكتروني مطلوب";
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return "البريد الإلكتروني غير صحيح";
  return null;
}

/** تنظيف رقم الهوية */
export function normalizeNationalId(input: string): string {
  return onlyDigits(input);
}

/**
 * التحقق من رقم الهوية الوطنية / الإقامة السعودية:
 * 10 أرقام، يبدأ بـ 1 (مواطن) أو 2 (مقيم)، مع خوارزمية رقم التحقق.
 */
export function isValidSaudiId(id: string): boolean {
  if (!/^[12]\d{9}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const n = Number(id[i]);
    if (i % 2 === 0) {
      const d = n * 2;
      sum += d > 9 ? d - 9 : d;
    } else {
      sum += n;
    }
  }
  return sum % 10 === 0;
}

/** رقم من 10 خانات لا يجتاز التحقق: يستطيع المشرف قبوله بعد مطابقته بصورة الهوية */
export function isConfirmableId(id: string): boolean {
  return /^\d{10}$/.test(id) && !isValidSaudiId(id);
}

/** confirmed: قبِله المشرف صراحة (employees.id_confirmed) */
export function validateNationalId(id: string, strict: boolean, confirmed = false): string | null {
  if (!id) return "رقم الهوية مطلوب";
  if (confirmed && isConfirmableId(id)) return null;
  if (strict) {
    if (!/^\d{10}$/.test(id)) return "رقم الهوية يجب أن يتكون من 10 أرقام";
    if (!/^[12]/.test(id)) return "رقم الهوية يجب أن يبدأ بـ 1 أو 2";
    if (!isValidSaudiId(id)) return "رقم الهوية غير صحيح، يرجى التأكد منه";
    return null;
  }
  if (!/^\d{6,15}$/.test(id)) return "رقم الهوية غير صحيح";
  return null;
}

/**
 * توحيد رقم الجوال بالصيغة الدولية بدون + (مثال: 966501234567)
 * يقبل: 0501234567 / 501234567 / +966501234567 / 00966501234567
 */
export function normalizePhone(input: string, countryCode = "966"): string {
  let d = onlyDigits(input);
  if (!d) return "";
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith(countryCode)) return d;
  if (d.startsWith("0")) d = d.slice(1);
  return countryCode + d;
}

export function validatePhone(phone: string): string | null {
  if (!phone) return "رقم الجوال مطلوب";
  if (!/^\d{10,15}$/.test(phone)) return "رقم الجوال غير صحيح";
  if (phone.startsWith("966") && !/^9665\d{8}$/.test(phone))
    return "رقم الجوال السعودي يجب أن يكون بصيغة 05XXXXXXXX";
  return null;
}

/** هل الرقم المدخل هو أحد جوالَي الموظف المسجلين؟ */
export function phoneMatches(input: string | null | undefined, emp: { phone?: string | null; phone2?: string | null }, countryCode = "966"): boolean {
  const p = normalizePhone(input ?? "", countryCode);
  return Boolean(p) && (p === emp.phone || p === emp.phone2);
}

/** عرض الجوال بصيغة محلية */
export function displayPhone(phone: string, countryCode = "966"): string {
  if (!phone) return "";
  if (phone.startsWith(countryCode)) return "0" + phone.slice(countryCode.length);
  return "+" + phone;
}

/** رقم التواصل العام: جوال أو هاتف ثابت أو رقم موحّد — يُحفظ كما أُدخل بأرقام لاتينية دون فواصل */
export function normalizeContactNumber(input: string | null | undefined): string {
  const t = toLatinDigits(input ?? "").trim();
  const d = onlyDigits(t);
  return d && t.startsWith("+") ? "+" + d : d;
}

export function validateContactNumber(n: string): string | null {
  return !n || /^\+?\d{7,15}$/.test(n) ? null : "رقم التواصل غير صحيح";
}

export function contactTelHref(n: string): string {
  return "tel:" + normalizeContactNumber(n);
}

/** رابط محادثة واتساب لرقم التواصل — null للهاتف الثابت والرقم الموحّد لأنهما بلا واتساب غالباً */
export function contactWhatsAppHref(n: string): string | null {
  const t = normalizeContactNumber(n).replace(/^00/, "+");
  const intl = t.startsWith("+") && !t.startsWith("+966") ? t.slice(1) : normalizePhone(t);
  return validatePhone(intl) ? null : `https://wa.me/${intl}`;
}

export function maskPhone(phone: string, countryCode = "966"): string {
  const p = displayPhone(phone, countryCode);
  if (p.length < 6) return p;
  return p.slice(0, 3) + "•".repeat(p.length - 5) + p.slice(-2);
}

export function normalizeName(input: string): string {
  // «ھ» الأردية تشبه الهاء العربية في الشكل، وتُفشل البحث والمطابقة
  return (input ?? "").replace(/\u06BE/g, "ه").replace(/\s+/g, " ").trim();
}

/** اسم ملف آمن (يحافظ على العربية ويزيل الرموز الممنوعة في أنظمة الملفات) */
export function safeFileName(input: string): string {
  return normalizeName(input)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\.+$/, "")
    .slice(0, 150) || "عقد";
}

/** قاعدة التسمية المعتمدة: [اسم الموظف الكامل] - [سنة العقد] */
export function contractFileName(fullName: string, year: number | string): string {
  return `${safeFileName(fullName)} - ${year}`;
}

export function escapeHtml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** المتغيرات الديناميكية المدعومة داخل نص العقد */
export const CONTRACT_VARIABLES = [
  { key: "الاسم", label: "اسم الموظف" },
  { key: "الهوية", label: "رقم الهوية" },
  { key: "الجوال", label: "رقم الجوال" },
  { key: "البريد", label: "البريد الإلكتروني" },
  { key: "العنوان_الوطني", label: "العنوان الوطني المختصر" },
  { key: "الوظيفة", label: "الوظيفة" },
  { key: "اليوم", label: "اسم يوم التوقيع (مثل: الثلاثاء)" },
  { key: "التاريخ", label: "التاريخ الميلادي" },
  { key: "التاريخ_الهجري", label: "التاريخ الهجري" },
  { key: "السنة", label: "سنة العقد" },
  { key: "الجهة", label: "اسم الجهة" },
] as const;

export type ContractVars = Record<string, string>;

/** استبدال المتغيرات {{...}} بقيم (مع تهريب HTML عند الحاجة) */
export function fillVariables(text: string, vars: ContractVars, html = true): string {
  return (text ?? "").replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, key: string) => {
    const k = key.trim();
    if (!(k in vars)) return m;
    return html ? escapeHtml(vars[k]) : vars[k];
  });
}

export function formatGregorian(d = new Date()): string {
  try {
    return new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** اسم اليوم: الثلاثاء */
export function formatWeekday(d = new Date()): string {
  return new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", { weekday: "long" }).format(d);
}

export function formatHijri(d = new Date()): string {
  try {
    return new Intl.DateTimeFormat("ar-SA-u-ca-islamic-umalqura-nu-latn", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(d);
  } catch {
    return "";
  }
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function buildContractVars(p: {
  name: string;
  nationalId: string;
  phone: string;
  email?: string;
  nationalAddress?: string;
  role: string;
  year: number | string;
  orgName: string;
  countryCode?: string;
  date?: Date;
}): ContractVars {
  const date = p.date ?? new Date();
  return {
    الاسم: p.name,
    الهوية: p.nationalId,
    الجوال: displayPhone(p.phone, p.countryCode),
    البريد: p.email ?? "",
    العنوان_الوطني: p.nationalAddress ?? "",
    الوظيفة: p.role,
    اليوم: formatWeekday(date),
    التاريخ: formatGregorian(date),
    التاريخ_الهجري: formatHijri(date),
    السنة: String(p.year),
    الجهة: p.orgName,
  };
}

/** رابط واتساب اليدوي (wa.me) */
export function waMeLink(phone: string, text: string): string {
  return `https://wa.me/${onlyDigits(phone)}?text=${encodeURIComponent(text)}`;
}

export function slugify(): string {
  return "role-" + Math.random().toString(36).slice(2, 8);
}

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export type Gender = "male" | "female";
export const GENDER_LABEL: Record<Gender, string> = { male: "ذكر", female: "أنثى" };

/** نوع العقد على الوظيفة (null: يصلح للرجال والنساء) */
export const CONTRACT_TYPES: Array<{ value: Gender | null; label: string }> = [
  { value: null, label: "مشترك" },
  { value: "male", label: "رجالي" },
  { value: "female", label: "نسائي" },
];

export function contractTypeLabel(g: Gender | null | undefined): string {
  return CONTRACT_TYPES.find((t) => t.value === (g ?? null))!.label;
}

export function isGender(v: unknown): v is Gender {
  return v === "male" || v === "female";
}

/** قراءة خانة الجنس من ملف Excel. تُرجع null إن كانت فارغة أو غير مفهومة */
export function parseGender(input: string): Gender | null {
  const t = input.trim().toLowerCase().replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/^ال/, "");
  if (["ذكر", "رجل", "رجال", "ذكور", "male", "m"].includes(t)) return "male";
  if (["انثي", "امراة", "نساء", "اناث", "female", "f"].includes(t)) return "female";
  return null;
}

/** البيانات الناقصة في ملف الموظف (لا تمنع الحفظ، وتُعرض كتنبيه) */
export function missingFields(e: {
  full_name?: string | null;
  phone?: string | null;
  email?: string | null;
  role_id?: string | null;
  national_address?: string | null;
}): string[] {
  const out: string[] = [];
  if (!e.full_name?.trim()) out.push("الاسم");
  else if (validateFullName(e.full_name)) out.push("الاسم الثلاثي");
  if (!e.phone || validatePhone(e.phone)) out.push("رقم الجوال");
  if (!e.email || validateEmail(e.email)) out.push("البريد الإلكتروني");
  if (!e.national_address || validateNationalAddress(e.national_address)) out.push("العنوان الوطني المختصر");
  if (!e.role_id) out.push("الوظيفة");
  return out;
}

export const COMPLETE_PROFILE_MESSAGE =
  "مرحباً {{الاسم}}، نأمل استكمال بيانات ملفك لدى {{الجهة}} ({{الناقص}}) ثم توقيع عقدك عبر الرابط التالي: {{رابط_التوقيع}}";

/** العنوان الوطني المختصر: 4 أحرف إنجليزية + 4 أرقام (مثال: RRRD2929) */
export function normalizeNationalAddress(input: string): string {
  const map: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
  return (input ?? "")
    .replace(/[٠-٩]/g, (d) => map[d])
    .replace(/[\s-]/g, "")
    .toUpperCase();
}

export function validateNationalAddress(addr: string): string | null {
  if (!addr) return "العنوان الوطني المختصر مطلوب";
  if (!/^[A-Z]{4}\d{4}$/.test(addr)) return "العنوان الوطني المختصر يتكون من 4 أحرف إنجليزية ثم 4 أرقام (مثال: RRRD2929)";
  return null;
}

/** رقم إقامة (غير سعودي): رقم الهوية لا يبدأ بـ 1 */
export function isIqama(nationalId: string): boolean {
  return Boolean(nationalId) && !nationalId.startsWith("1");
}

/** وظيفة مخصّصة لغير السعوديين (يُتعرّف عليها من اسمها) */
export function isNonSaudiRole(name: string | null | undefined): boolean {
  return /غير\s*سعود/.test(name ?? "");
}
