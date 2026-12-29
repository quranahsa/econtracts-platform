"use client";
import { useState } from "react";
import { Loader2, Stamp, Trash2 } from "lucide-react";
import { saveStamp } from "@/lib/admin-actions";
import { cn } from "@/lib/utils";
import { confirmDialog } from "./confirm";
import { toast } from "./toast";

/** ختم الجمعية: يُحفظ فور اختياره، ويُطبع بجانب توقيع الجمعية عند اعتماد العقد */
export default function StampInput({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const [busy, setBusy] = useState(false);

  const store = async (make: () => Promise<string | null>, done: string) => {
    setBusy(true);
    try {
      const url = await make();
      await saveStamp(url);
      onChange(url);
      toast(done, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({ title: "حذف ختم الجمعية", message: "لن يظهر الختم في العقود التي تُعتمد بعد الآن. العقود المعتمدة سابقاً لا تتغير.", danger: true });
    if (ok) await store(async () => null, "تم حذف الختم");
  };

  return (
    <div className="flex flex-wrap items-center gap-4 rounded-xl border border-dashed border-gray-300 p-4">
      <div className="flex size-28 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white ring-1 ring-gray-200">
        {value ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={value} alt="ختم الجمعية" className="max-h-full max-w-full object-contain p-1" />
        ) : (
          <Stamp className="size-8 text-gray-300" />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="font-semibold text-gray-900">ختم الجمعية</p>
        <p className="text-xs text-gray-500">
          يظهر بجانب توقيع الجمعية عند اعتماد العقد، لا قبله. ارفع صورة PNG أو صورة واضحة للختم على ورقة بيضاء، وتُزال الخلفية تلقائياً.
        </p>
        <div className="flex flex-wrap gap-2">
          <label className={cn("btn-outline cursor-pointer px-3 py-1.5 text-xs", busy && "pointer-events-none opacity-50")}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Stamp className="size-3.5" />}
            {value ? "تغيير الختم" : "رفع الختم"}
            <input
              id="stamp-file"
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void store(() => processStampImage(f), "تم حفظ ختم الجمعية");
              }}
            />
          </label>
          {value && (
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs text-red-600" onClick={remove} disabled={busy}>
              <Trash2 className="size-3.5" /> حذف
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** إزالة لون الورق مع إبقاء ألوان الختم، ثم قصّ الصورة حوله */
async function processStampImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("يرجى اختيار ملف صورة");
  if (file.size > 15 * 1024 * 1024) throw new Error("حجم الصورة كبير جداً (الحد 15MB)");
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => {
      throw new Error("تعذر قراءة الصورة، جرّب صيغة JPG أو PNG");
    });
    const f = Math.min(1, 700 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * f));
    const h = Math.max(1, Math.round(img.naturalHeight * f));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const d = data.data;

    let clear = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 20) clear++;
    if (clear < w * h * 0.05) {
      // أخفت قنوات اللون: الورق عالٍ فيها كلها، والحبر الملوّن منخفض في إحداها ولو كان فاتحاً
      const hist = new Uint32Array(256);
      for (let i = 0; i < d.length; i += 4) hist[Math.min(d[i], d[i + 1], d[i + 2])]++;
      let paper = 255;
      for (let left = w * h * 0.25; paper > 0 && (left -= hist[paper]) > 0; ) paper--;
      const hi = paper - 18;
      const lo = hi - 70;
      for (let i = 0; i < d.length; i += 4) {
        const m = Math.min(d[i], d[i + 1], d[i + 2]);
        d[i + 3] = m >= hi ? 0 : m <= lo ? 255 : Math.round(((hi - m) / (hi - lo)) * 255);
      }
      ctx.putImageData(data, 0, 0);
    }

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] <= 40) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    if (maxX < 0) throw new Error("لم يتم العثور على ختم واضح في الصورة");
    const out = document.createElement("canvas");
    out.width = maxX - minX + 1;
    out.height = maxY - minY + 1;
    out.getContext("2d")!.drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(src);
  }
}
