/** استمارة التقديم على الرخصة المهنية: تعريف الخانات والتحقق منها (مشترك بين النموذج والخادم ولوحة التحكم) */
import { HIJRI_MONTHS, parseFormDate, type FormDate } from "./hijri";
import {
  GENDER_LABEL,
  isGender,
  normalizeEmail,
  normalizeName,
  normalizeNationalId,
  normalizePhone,
  onlyDigits,
  validateEmail,
  validateNationalId,
  validatePhone,
  type Gender,
} from "./utils";

export const BUCKET_LICENSE = "license-files";
/** قيمة زر «لا يوجد» */
export const NONE = "لا يوجد";

interface TextField {
  key: string;
  label: string;
  type: "text" | "digits" | "phone" | "email" | "name" | "id";
  /** يظهر معها زر «لا يوجد» */
  none?: boolean;
  wide?: boolean;
  placeholder?: string;
  /** عدد الأرقام المطلوب بالضبط */
  length?: number;
  ltr?: boolean;
}
interface SelectField {
  key: string;
  label: string;
  type: "select";
  options: ReadonlyArray<{ value: string; label: string }>;
}
interface DateField {
  key: string;
  label: string;
  type: "date";
  /** مدى السنوات المعروضة نسبةً إلى السنة الحالية */
  years: [from: number, to: number];
  past?: boolean;
}
export type LicenseField = TextField | SelectField | DateField;

const same = (v: string) => ({ value: v, label: v });

export const LICENSE_SECTIONS: Array<{ title: string; fields: LicenseField[] }> = [
  { title: "الاسم الرباعي", fields: [{ key: "full_name", label: "الاسم الرباعي", type: "name", wide: true }] },
  {
    title: "بيانات الهوية",
    fields: [
      { key: "national_id", label: "رقم الهوية", type: "id", ltr: true },
      { key: "id_type", label: "نوع الهوية", type: "select", options: ["هوية وطنية", "إقامة"].map(same) },
      { key: "id_expiry", label: "تاريخ الانتهاء", type: "date", years: [12, -5] },
      { key: "nationality", label: "الجنسية", type: "text" },
      {
        key: "gender",
        label: "الجنس",
        type: "select",
        options: (["male", "female"] as const).map((g) => ({ value: g, label: GENDER_LABEL[g] })),
      },
      { key: "marital_status", label: "الحالة الاجتماعية", type: "select", options: ["أعزب", "متزوج", "مطلق", "أرمل"].map(same) },
      { key: "birth_place", label: "مكان الميلاد", type: "text" },
      { key: "birth_date", label: "تاريخ الميلاد", type: "date", years: [-10, -95], past: true },
    ],
  },
  {
    title: "المؤهلات العلمية",
    fields: [
      { key: "qualification", label: "المؤهل العلمي", type: "text" },
      { key: "specialization", label: "التخصص", type: "text" },
      { key: "workplace", label: "مكان العمل", type: "text", none: true },
      { key: "job_title", label: "المسمى الوظيفي", type: "text", none: true },
    ],
  },
  {
    title: "العنوان",
    fields: [
      { key: "telephone", label: "رقم الهاتف", type: "digits", none: true, ltr: true },
      { key: "phone", label: "رقم الجوال", type: "phone", placeholder: "05xxxxxxxx", ltr: true },
      { key: "city", label: "المدينة", type: "text" },
      { key: "region", label: "المنطقة", type: "text" },
      { key: "district", label: "الحي", type: "text" },
      { key: "street", label: "الشارع", type: "text" },
      { key: "building_no", label: "رقم المبنى", type: "digits", length: 4, placeholder: "4 أرقام" },
      { key: "apartment_no", label: "رقم الشقة", type: "text", none: true },
    ],
  },
  {
    title: "عناوين مواقع التواصل الاجتماعي",
    fields: [
      { key: "twitter", label: "تويتر (X)", type: "text", none: true, ltr: true },
      { key: "facebook", label: "فيسبوك", type: "text", none: true, ltr: true },
      { key: "email", label: "البريد الإلكتروني الشخصي", type: "email", wide: true, ltr: true },
    ],
  },
];

export const LICENSE_FIELDS = LICENSE_SECTIONS.flatMap((s) => s.fields);

export type LicenseFileKey = "photo" | "id_image" | "iban" | "signature";
export const LICENSE_FILES: Array<{ key: LicenseFileKey; label: string; pdf?: boolean; menOnly?: boolean }> = [
  { key: "photo", label: "الصورة الشخصية (4×6)", menOnly: true },
  { key: "id_image", label: "صورة الهوية الوطنية / الإقامة", pdf: true },
  { key: "iban", label: "شهادة الآيبان", pdf: true },
  { key: "signature", label: "التوقيع" },
];
export const MAX_LICENSE_FILE = 10 * 1024 * 1024;

export const LICENSE_NOTE =
  "ملحوظة: عند ورود رسالة نصية لكم من قبل الأدلة الجنائية تتطلب موافقتكم عليها، وذلك للدخول على منصة أبشر الخاصة بكم، ثم اختيار خدماتي، ثم اختيار عامة، ثم قبول.";
export const LICENSE_CONSENT = "اطلعت على الملحوظة وأقرّ بصحة البيانات";

export type LicenseStatus = "new" | "processing" | "done" | "rejected";
export const LICENSE_STATUS: Record<LicenseStatus, { label: string; tone: string }> = {
  new: { label: "جديد", tone: "bg-blue-50 text-blue-700" },
  processing: { label: "قيد المعالجة", tone: "bg-amber-50 text-amber-800" },
  done: { label: "مكتمل", tone: "bg-brand-50 text-brand-700" },
  rejected: { label: "مرفوض", tone: "bg-red-50 text-red-700" },
};

/** التاريخ كما يُحفظ: الهجري والميلادي معاً، مع التقويم الذي أدخله المتقدم */
export interface StoredDate {
  hijri: string;
  gregorian: string;
  entered: FormDate["cal"];
}
export type LicenseData = Record<string, string | StoredDate>;
export type LicenseInput = Record<string, string | FormDate | undefined>;

export interface LicenseApplication {
  id: string;
  national_id: string;
  full_name: string;
  phone: string;
  gender: Gender;
  data: LicenseData;
  files: Partial<Record<LicenseFileKey, string>>;
  status: LicenseStatus;
  admin_note: string | null;
  created_at: string;
}

/** يتحقق من كل الخانات ويوحّد صيغتها. الأخطاء بمفتاح الخانة */
export function parseLicense(
  input: LicenseInput,
  opts: { strictId: boolean; countryCode: string },
): { data: LicenseData; errors: Record<string, string> } {
  const data: LicenseData = {};
  const errors: Record<string, string> = {};
  for (const f of LICENSE_FIELDS) {
    const raw = input[f.key];
    if (f.type === "date") {
      const r = parseFormDate(raw && typeof raw === "object" ? raw : undefined);
      if (typeof r === "string") errors[f.key] = r;
      else if (f.past && r.gregorian >= new Date().toISOString().slice(0, 10)) errors[f.key] = "التاريخ غير صحيح";
      else data[f.key] = r;
      continue;
    }
    const v = normalizeName(typeof raw === "string" ? raw : "").slice(0, 200);
    if (!v) {
      errors[f.key] = f.type === "select" ? "يرجى الاختيار" : "هذه الخانة مطلوبة";
      continue;
    }
    if (f.type === "select") {
      if (f.options.some((o) => o.value === v)) data[f.key] = v;
      else errors[f.key] = "يرجى الاختيار";
      continue;
    }
    if (f.none && v === NONE) {
      data[f.key] = NONE;
      continue;
    }
    let out = v;
    let err: string | null = null;
    if (f.type === "id") err = validateNationalId((out = normalizeNationalId(v)), opts.strictId);
    else if (f.type === "phone") err = validatePhone((out = normalizePhone(v, opts.countryCode)));
    else if (f.type === "email") err = validateEmail((out = normalizeEmail(v)));
    else if (f.type === "digits") {
      out = onlyDigits(v);
      if (f.length ? out.length !== f.length : out.length < 7 || out.length > 15)
        err = f.length ? `يتكون من ${f.length} أرقام` : "الرقم غير صحيح";
    }
    if (err) errors[f.key] = err;
    else data[f.key] = out;
  }

  // الاسم: رباعي للمواطن، وثلاثي على الأقل للمقيم (قد لا يكون في إقامته اسم رابع)
  if (typeof data.full_name === "string") {
    const need = data.id_type === "إقامة" ? 3 : 4;
    if (data.full_name.split(" ").length < need) errors.full_name = need === 4 ? "يرجى إدخال الاسم الرباعي" : "يرجى إدخال الاسم كما في الإقامة";
  }
  if (opts.strictId && typeof data.national_id === "string" && data.id_type) {
    if ((data.id_type === "إقامة") !== data.national_id.startsWith("2")) errors.id_type = "نوع الهوية لا يطابق رقمها";
  }
  return { data, errors };
}

/** الملفات المطلوبة: الصورة الشخصية للرجال فقط */
export function requiredFiles(gender: unknown) {
  return LICENSE_FILES.filter((f) => !f.menOnly || !isGender(gender) || gender === "male");
}

/** قيمة الخانة للعرض في لوحة التحكم */
export function licenseValue(f: LicenseField, data: LicenseData): string {
  const v = data[f.key];
  if (!v) return "";
  if (typeof v === "object") {
    const [y, m, d] = v.hijri.split("-").map(Number);
    return `${d} ${HIJRI_MONTHS[m - 1]} ${y} هـ (${v.gregorian} م)`;
  }
  return f.type === "select" ? (f.options.find((o) => o.value === v)?.label ?? v) : v;
}
