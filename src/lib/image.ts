import "server-only";

/**
 * ضغط الصور وتحويلها إلى WebP قبل التخزين (الكليشة، صفحات ملفات PDF، شعار الجمعية).
 * WebP أصغر بنحو 30–70% من JPEG/PNG بنفس الجودة، فيقل حجم التخزين ووقت تحميل صفحة التوقيع على الجوال.
 * لا يُطبَّق على صورة العقد الموقّع (تُرسل عبر واتساب الذي لا يقبل WebP كصورة) ولا على ملفات PDF.
 */
const CONVERTIBLE = new Set(["image/jpeg", "image/jpg", "image/png"]);
const MAX_SIDE = 2480; // يكفي لصفحة A4 بدقة 300dpi

export async function toWebp(body: Uint8Array, contentType: string | null): Promise<{ body: Uint8Array; contentType: string } | null> {
  if (!contentType || !CONVERTIBLE.has(contentType.toLowerCase())) return null;
  try {
    const sharp = (await import("sharp")).default;
    const out = await sharp(body, { failOn: "none" })
      .rotate()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82, effort: 4 })
      .toBuffer();
    // لا نستبدل الملف إن لم يصبح أصغر
    if (out.byteLength >= body.byteLength) return null;
    return { body: new Uint8Array(out), contentType: "image/webp" };
  } catch (e) {
    console.warn("[image] webp conversion skipped:", (e as Error).message);
    return null;
  }
}
