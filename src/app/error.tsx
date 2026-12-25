"use client";
import { useEffect } from "react";

/** خطأ داخل صفحة: يبقى باقي التطبيق يعمل، ويُرسل الخطأ إلى Sentry */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    void import("@sentry/nextjs").then((S) => S.captureException(error)).catch(() => {});
  }, [error]);
  return (
    <div className="grid min-h-[50vh] place-items-center p-6 text-center">
      <div>
        <h2 className="text-lg font-bold">تعذر عرض هذه الصفحة</h2>
        <p className="mt-1 text-sm text-gray-500">تم تسجيل المشكلة تلقائياً. حاول مرة أخرى.</p>
        <button className="btn-outline mt-3" onClick={reset}>
          إعادة المحاولة
        </button>
      </div>
    </div>
  );
}
