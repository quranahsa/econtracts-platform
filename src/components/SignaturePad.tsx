"use client";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import SignatureCanvas from "react-signature-canvas";
import { Check, Eraser, Maximize2, Minimize2, PenLine } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SignaturePadHandle {
  isEmpty: () => boolean;
  clear: () => void;
  /** PNG شفاف مقصوص حول التوقيع */
  toTrimmedDataUrl: () => string | null;
}

interface Props {
  disabled?: boolean;
  onChange?: (hasSignature: boolean) => void;
  /** يُظهر زر "حفظ التوقيع" في وضع ملء الشاشة */
  onSave?: () => void;
  height?: number;
}

/**
 * مربع توقيع باللمس/الماوس:
 * - touch-action:none على اللوحة + منع الحدث الافتراضي لمنع تمرير الصفحة أثناء الرسم.
 * - قفل تمرير الصفحة بالكامل أثناء ملامسة الإصبع للمربع (html.signing-lock).
 *   القفل للمس فقط: مع الماوس يُخفي شريط التمرير فيهتز عرض الصفحة مع كل خط.
 * - دعم الشاشات عالية الدقة (devicePixelRatio) والحفاظ على التوقيع عند تغيير حجم الشاشة.
 * - وضع "ملء الشاشة" لتوقيع أريح على الجوال.
 */
const SignaturePad = forwardRef<SignaturePadHandle, Props>(function SignaturePad(
  { disabled, onChange, onSave, height = 220 },
  ref,
) {
  const sigRef = useRef<SignatureCanvas | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [empty, setEmpty] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);

  const lock = useCallback(() => document.documentElement.classList.add("signing-lock"), []);
  const unlock = useCallback(() => {
    if (!fullscreen) document.documentElement.classList.remove("signing-lock");
  }, [fullscreen]);

  // ضبط أبعاد اللوحة حسب حجم الحاوية ودقة الشاشة مع إعادة رسم التوقيع
  const resize = useCallback(() => {
    const sig = sigRef.current;
    const wrap = wrapRef.current;
    if (!sig || !wrap) return;
    const canvas = sig.getCanvas();
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return;
    if (canvas.width === Math.round(w * ratio) && canvas.height === Math.round(h * ratio)) return;
    const oldW = canvas.width / ratio;
    const oldH = canvas.height / ratio;
    // عند التصغير (الخروج من ملء الشاشة مثلاً) يُصغّر التوقيع بنفس النسبة حتى لا يُقص
    const k = Math.min(1, w / oldW, h / oldH);
    const data = sig.toData().map((stroke) => stroke.map((p) => Object.assign(Object.create(Object.getPrototypeOf(p)), p, { x: p.x * k, y: p.y * k })));
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext("2d");
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
    sig.clear();
    if (data.length) sig.fromData(data);
  }, []);

  useEffect(() => {
    resize();
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => resize());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [resize, fullscreen]);

  // منع التمرير (iOS Safari يتجاهل أحياناً touch-action)
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const prevent = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    const start = (e: TouchEvent) => {
      lock();
      prevent(e);
    };
    wrap.addEventListener("touchstart", start, { passive: false });
    wrap.addEventListener("touchmove", prevent, { passive: false });
    const end = () => unlock();
    wrap.addEventListener("touchend", end);
    wrap.addEventListener("touchcancel", end);
    return () => {
      wrap.removeEventListener("touchstart", start);
      wrap.removeEventListener("touchmove", prevent);
      wrap.removeEventListener("touchend", end);
      wrap.removeEventListener("touchcancel", end);
    };
  }, [lock, unlock]);

  useEffect(() => {
    if (fullscreen) document.documentElement.classList.add("signing-lock");
    else document.documentElement.classList.remove("signing-lock");
    return () => document.documentElement.classList.remove("signing-lock");
  }, [fullscreen]);

  useEffect(() => {
    const sig = sigRef.current;
    if (!sig) return;
    if (disabled) sig.off();
    else sig.on();
  }, [disabled]);

  const clear = useCallback(() => {
    sigRef.current?.clear();
    setEmpty(true);
    onChange?.(false);
  }, [onChange]);

  useImperativeHandle(
    ref,
    () => ({
      isEmpty: () => sigRef.current?.isEmpty() ?? true,
      clear,
      toTrimmedDataUrl: () => {
        const sig = sigRef.current;
        if (!sig || sig.isEmpty()) return null;
        try {
          return sig.getTrimmedCanvas().toDataURL("image/png");
        } catch {
          return sig.toDataURL("image/png");
        }
      },
    }),
    [clear],
  );

  return (
    <div
      className={cn(
        fullscreen && "fixed inset-0 z-50 flex flex-col bg-gray-900/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
      )}
    >
      {fullscreen && (
        <div className="mb-2 flex items-center justify-between text-white">
          <span className="text-sm font-semibold">وقّع داخل المربع الأبيض</span>
          <button type="button" className="btn bg-white/15 text-white" onClick={() => setFullscreen(false)}>
            <Minimize2 className="size-4" />
            تصغير
          </button>
        </div>
      )}
      <div
        ref={wrapRef}
        className={cn(
          "signature-surface relative w-full overflow-hidden rounded-2xl border-2 border-dashed bg-white",
          disabled ? "border-gray-200" : "border-brand-300",
          fullscreen && "flex-1",
        )}
        style={fullscreen ? undefined : { height }}
      >
        <SignatureCanvas
          ref={(r) => {
            sigRef.current = r;
          }}
          penColor="#0b2a5b"
          minWidth={1.1}
          maxWidth={3.2}
          velocityFilterWeight={0.7}
          throttle={8}
          clearOnResize={false}
          canvasProps={{ className: "block h-full w-full", "aria-label": "مربع التوقيع" }}
          onEnd={() => {
            const isEmpty = sigRef.current?.isEmpty() ?? true;
            setEmpty(isEmpty);
            onChange?.(!isEmpty);
          }}
        />
        {empty && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-gray-400">
            <PenLine className="size-6" />
            <span className="text-sm">{disabled ? "أكّد الموافقة على البنود أولاً" : "وقّع هنا بإصبعك"}</span>
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-6 bottom-8 border-b border-gray-200" />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <button type="button" className="btn-outline" onClick={clear} disabled={empty}>
          <Eraser className="size-4" />
          مسح التوقيع
        </button>
        {!fullscreen && (
          <button
            type="button"
            className="btn-ghost text-brand-700"
            onClick={() => setFullscreen(true)}
            disabled={disabled}
          >
            <Maximize2 className="size-4" />
            توقيع بملء الشاشة
          </button>
        )}
        {fullscreen && onSave && (
          <button type="button" className="btn-primary" onClick={onSave} disabled={empty}>
            <Check className="size-4" />
            حفظ التوقيع
          </button>
        )}
      </div>
    </div>
  );
});

export default SignaturePad;
