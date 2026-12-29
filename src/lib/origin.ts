/**
 * رابط المنصة في الرسائل الخارجية (واتساب): يجب أن يكون https كاملاً وقابلاً للفتح من الإنترنت،
 * وإلا رفضته واتساب ("link is not a valid URI").
 */

/** نطاق المنصة، يُستخدم إن لم يُضبط الرابط في الإعدادات ولا في SITE_URL */
const DEFAULT_ORIGIN = "https://mithaq.q-h.sa";

/** تصحيح ما يُكتب في خانة الرابط: "mithaq.q-h.sa/" ← "https://mithaq.q-h.sa". تُعاد null إن لم يكن عنواناً عاماً صالحاً. */
export function normalizeOrigin(value: string | null | undefined): string | null {
  // المسافات ورموز الاتجاه المخفية التي تأتي مع النسخ من نص عربي
  const v = (value ?? "").replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
  if (!v) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    // عناوين داخلية: localhost و 0.0.0.0 وأي IP لا تصل إليها واتساب ولا جوال الموظف
    if (!u.hostname.includes(".") || /^[\d.]+$/.test(u.hostname)) return null;
    return `https://${u.host}`;
  } catch {
    return null;
  }
}

export function publicOrigin(setting: string | null | undefined): string {
  return (
    normalizeOrigin(setting) ??
    normalizeOrigin(process.env.SITE_URL) ??
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL) ??
    DEFAULT_ORIGIN
  );
}
