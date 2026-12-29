"use client";
import { useRef, useState } from "react";
import { Check, CheckCircle2, ImageUp, Loader2, PenLine, RefreshCw, Trash2 } from "lucide-react";
import SignaturePad, { type SignaturePadHandle } from "./SignaturePad";
import { cn } from "@/lib/utils";

interface Props {
  disabled?: boolean;
  /** التوقيع المحفوظ، أو null إن لم يُحفظ بعد */
  value: string | null;
  /** يُستدعى عند الضغط على "حفظ التوقيع" (PNG شفاف مقصوص)، أو بـ null عند طلب إعادة التوقيع */
  onChange: (dataUrl: string | null) => void;
  savedText?: string;
}

/**
 * لا يصل التوقيع إلى العقد أثناء الرسم، بل عند الضغط على "حفظ التوقيع" فقط.
 * إدخال التوقيع بطريقتين:
 * 1) الرسم بالإصبع/الماوس داخل المربع.
 * 2) رفع صورة توقيع (أو التقاطها بالكاميرا) — تُزال الخلفية البيضاء ويُقص التوقيع تلقائياً.
 */
export default function SignatureInput({ disabled, value, onChange, savedText = "تم حفظ التوقيع وإضافته إلى العقد" }: Props) {
  const [mode, setMode] = useState<"draw" | "upload">("draw");
  const padRef = useRef<SignaturePadHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchMode = (m: "draw" | "upload") => {
    if (m === mode) return;
    setMode(m);
    setError(null);
    setDrawn(false);
  };

  const save = () => {
    const url = mode === "draw" ? (padRef.current?.toTrimmedDataUrl() ?? null) : uploaded;
    if (url) onChange(url);
  };

  const redo = () => {
    setDrawn(false);
    setUploaded(null);
    onChange(null);
  };

  const onFile = async (file: File) => {
    setProcessing(true);
    setError(null);
    try {
      const url = await processSignatureImage(file);
      setUploaded(url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProcessing(false);
    }
  };

  if (value) {
    return (
      <div>
        <div className="flex h-[220px] items-center justify-center overflow-hidden rounded-2xl border-2 border-brand-300 bg-white p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt="التوقيع المحفوظ" className="max-h-full max-w-full object-contain" />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-brand-700">
            <CheckCircle2 className="size-4 shrink-0" /> {savedText}
          </p>
          <button type="button" className="btn-outline" onClick={redo} disabled={disabled}>
            <RefreshCw className="size-4" /> إعادة التوقيع
          </button>
        </div>
      </div>
    );
  }

  const ready = mode === "draw" ? drawn : Boolean(uploaded) && !processing;

  return (
    <div>
      <div className="mb-3 grid grid-cols-2 rounded-xl bg-gray-100 p-1 text-sm">
        {(
          [
            ["draw", PenLine, "رسم التوقيع"],
            ["upload", ImageUp, "رفع صورة التوقيع"],
          ] as const
        ).map(([m, Icon, label]) => (
          <button
            key={m}
            type="button"
            disabled={disabled}
            onClick={() => switchMode(m)}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition",
              mode === m ? "bg-white text-brand-700 shadow-sm" : "text-gray-500",
            )}
          >
            <Icon className="size-4" /> {label}
          </button>
        ))}
      </div>

      {mode === "draw" ? (
        <SignaturePad
          ref={padRef}
          disabled={disabled}
          onChange={setDrawn}
          onSave={save}
        />
      ) : (
        <div>
          <div
            className={cn(
              "flex h-[220px] items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed bg-white p-4",
              disabled ? "border-gray-200" : "border-brand-300",
            )}
          >
            {processing ? (
              <Loader2 className="size-6 animate-spin text-gray-400" />
            ) : uploaded ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={uploaded} alt="التوقيع" className="max-h-full max-w-full object-contain" />
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => fileRef.current?.click()}
                className="flex flex-col items-center gap-2 text-gray-500 disabled:opacity-50"
              >
                <ImageUp className="size-8 text-brand-500" />
                <span className="text-sm font-semibold">{disabled ? "أكّد الموافقة على البنود أولاً" : "اختر صورة التوقيع أو التقطها بالكاميرا"}</span>
                <span className="text-xs">يُفضّل توقيع بقلم داكن على ورقة بيضاء</span>
              </button>
            )}
          </div>
          {error && <p className="mt-2 text-xs font-medium text-red-600">{error}</p>}
          {uploaded && (
            <div className="mt-2 flex gap-2">
              <button type="button" className="btn-outline" onClick={() => fileRef.current?.click()} disabled={disabled}>
                <RefreshCw className="size-4" /> تغيير الصورة
              </button>
              <button
                type="button"
                className="btn-ghost text-red-600"
                onClick={() => setUploaded(null)}
              >
                <Trash2 className="size-4" /> حذف
              </button>
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onFile(f);
              e.target.value = "";
            }}
          />
        </div>
      )}

      <button type="button" className="btn-primary mt-3 w-full py-3" onClick={save} disabled={disabled || !ready}>
        <Check className="size-5" /> حفظ التوقيع
      </button>
    </div>
  );
}

/** إزالة الخلفية الفاتحة من صورة التوقيع وقصّها حول الحبر */
async function processSignatureImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("يرجى اختيار ملف صورة");
  if (file.size > 15 * 1024 * 1024) throw new Error("حجم الصورة كبير جداً (الحد 15MB)");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {
      throw new Error("تعذر قراءة الصورة، جرّب صيغة JPG أو PNG");
    });
    const f = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * f);
    const h = Math.round(img.naturalHeight * f);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    // صورة بخلفية شفافة: الشفاف يُقرأ أبيض لا أسود
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const d = data.data;

    // عتبة الخلفية: متوسط سطوع الصورة (الورق) مع هامش
    let sum = 0;
    for (let i = 0; i < d.length; i += 16) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const bgLum = sum / (d.length / 16);
    const hi = Math.min(245, bgLum - 12); // أفتح من هذا = خلفية
    const lo = hi - 60; // أغمق من هذا = حبر كامل

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const a0 = d[i + 3];
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        let a = lum >= hi ? 0 : lum <= lo ? 255 : Math.round(((hi - lum) / (hi - lo)) * 255);
        a = Math.min(a, a0);
        d[i + 3] = a;
        if (a > 40) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) throw new Error("لم يتم العثور على توقيع واضح في الصورة");
    ctx.putImageData(data, 0, 0);
    const pad = 6;
    const cx = Math.max(0, minX - pad);
    const cy = Math.max(0, minY - pad);
    const cw = Math.min(w - cx, maxX - minX + pad * 2);
    const ch = Math.min(h - cy, maxY - minY + pad * 2);
    const out = document.createElement("canvas");
    out.width = cw;
    out.height = ch;
    out.getContext("2d")!.drawImage(c, cx, cy, cw, ch, 0, 0, cw, ch);
    return out.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
