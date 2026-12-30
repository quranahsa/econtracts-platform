/** تحويل التواريخ بين الهجري (تقويم أم القرى) والميلادي */

export const HIJRI_MONTHS = [
  "محرم", "صفر", "ربيع الأول", "ربيع الآخر", "جمادى الأولى", "جمادى الآخرة",
  "رجب", "شعبان", "رمضان", "شوال", "ذو القعدة", "ذو الحجة",
];
export const GREGORIAN_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];

export interface FormDate {
  cal: "hijri" | "gregorian";
  y: string;
  m: string;
  d: string;
}

const DAY = 864e5;
const fmt = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  timeZone: "UTC",
});

type Ymd = [y: number, m: number, d: number];

export function toHijri(date: Date): Ymd {
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return [Number(p.year), Number(p.month), Number(p.day)];
}

const rank = ([y, m, d]: Ymd) => y * 10000 + m * 100 + d;

/** اليوم 30 من شهر عدّته 29 في أم القرى يُحسب أول الشهر التالي (قد يكون الشهر في الهوية بعدّة مختلفة) */
export function fromHijri(y: number, m: number, d: number): Date {
  const target = rank([y, m, d]);
  // تقدير قريب بمتوسط طول السنة القمرية، ثم أول يوم يبلغ التاريخ المطلوب
  const guess = Date.UTC(622, 6, 19) + Math.floor((y - 1) * 354.36708 + (m - 1) * 29.53 + d - 1) * DAY;
  let t = guess - 6 * DAY;
  while (rank(toHijri(new Date(t))) < target) t += DAY;
  return new Date(t);
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = ([y, m, d]: Ymd) => `${y}-${pad(m)}-${pad(d)}`;

/** يعيد التاريخ بالتقويمين، أو رسالة الخطأ */
export function parseFormDate(v: FormDate | undefined): { hijri: string; gregorian: string; entered: FormDate["cal"] } | string {
  const [y, m, d] = [Number(v?.y), Number(v?.m), Number(v?.d)];
  if (!v || !y || !m || !d) return "يرجى إكمال التاريخ";
  const bad = "التاريخ غير صحيح";
  if (![y, m, d].every(Number.isInteger) || m < 1 || m > 12 || d < 1) return bad;
  if (v.cal === "hijri") {
    if (y < 1300 || y > 1500 || d > 30) return bad;
    return { hijri: iso([y, m, d]), gregorian: fromHijri(y, m, d).toISOString().slice(0, 10), entered: "hijri" };
  }
  if (v.cal !== "gregorian" || y < 1900 || y > 2076) return bad;
  const g = new Date(Date.UTC(y, m - 1, d));
  if (g.getUTCMonth() !== m - 1) return bad; // مثل 31 فبراير
  return { hijri: iso(toHijri(g)), gregorian: iso([y, m, d]), entered: "gregorian" };
}

/** تبديل التقويم في النموذج مع تحويل التاريخ إن كان مكتملاً */
export function switchCalendar(v: FormDate): FormDate {
  const cal = v.cal === "hijri" ? "gregorian" : "hijri";
  const r = parseFormDate(v);
  if (typeof r === "string") return { cal, y: "", m: "", d: "" };
  const [y, m, d] = r[cal].split("-").map((x) => String(Number(x)));
  return { cal, y, m, d };
}
