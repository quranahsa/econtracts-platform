"use client";
/** أدوات معالجة ملفات القوالب في المتصفح (PDF → صور، Word → HTML، ضغط الصور) */
import { continueNumbering } from "./tidy-html";

export async function canvasToBlob(c: HTMLCanvasElement, type = "image/jpeg", q = 0.9): Promise<Blob> {
  const b = await new Promise<Blob | null>((r) => c.toBlob(r, type, q));
  if (!b) throw new Error("تعذر معالجة الصورة");
  return b;
}

/** تحويل صفحات PDF إلى صور JPEG عالية الدقة (افتراضياً بعرض 1654px ≈ 200dpi لـ A4) */
export async function pdfToImages(
  file: File | ArrayBuffer,
  opts: { width?: number; maxPages?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<Blob[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const data = file instanceof File ? await file.arrayBuffer() : file;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const total = Math.min(doc.numPages, opts.maxPages ?? 30);
  const out: Blob[] = [];
  for (let i = 1; i <= total; i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (opts.width ?? 1654) / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, viewport }).promise;
    out.push(await canvasToBlob(canvas, "image/jpeg", 0.9));
    canvas.width = canvas.height = 0;
    opts.onProgress?.(i, total);
  }
  await doc.cleanup?.();
  return out;
}

/** تصغير/ضغط صورة الكليشة إلى عرض أقصى (افتراضياً 2480px ≈ 300dpi لـ A4) */
export async function compressImage(file: Blob, maxWidth = 2480, quality = 0.9): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const f = Math.min(1, maxWidth / img.naturalWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * f);
    c.height = Math.round(img.naturalHeight * f);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await canvasToBlob(c, "image/jpeg", quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** تحويل ملف Word (.docx) إلى HTML مع الحفاظ على التنسيق الأساسي والصور */
export async function docxToHtml(file: File): Promise<{ html: string; warnings: string[] }> {
  const mammoth = await import("mammoth");
  const res = await mammoth.convertToHtml(
    { arrayBuffer: await file.arrayBuffer() },
    {
      styleMap: [
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='العنوان'] => h1:fresh",
        "p[style-name='Heading 1'] => h2:fresh",
        "p[style-name='Heading 2'] => h3:fresh",
      ],
    },
  );
  const body = new DOMParser().parseFromString(res.value, "text/html").body;
  continueNumbering(body);
  return { html: body.innerHTML, warnings: res.messages.map((m) => m.message) };
}

export function fileExt(name: string): string {
  return (name.split(".").pop() ?? "").toLowerCase();
}
