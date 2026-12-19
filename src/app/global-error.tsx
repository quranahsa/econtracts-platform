"use client";
import { useEffect } from "react";

/** صفحة خطأ عامة: تظهر للمستخدم برسالة واضحة بدل صفحة بيضاء، ويُرسل الخطأ إلى Sentry */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    void import("@sentry/nextjs").then((S) => S.captureException(error)).catch(() => {});
  }, [error]);
  return (
    <html lang="ar" dir="rtl">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", placeItems: "center", minHeight: "100vh", margin: 0 }}>
        <div style={{ textAlign: "center", padding: 24 }}>
          <h1 style={{ fontSize: 20 }}>حدث خطأ غير متوقع</h1>
          <p style={{ color: "#6b7280" }}>نعتذر، تم تسجيل المشكلة تلقائياً. حاول مرة أخرى بعد قليل.</p>
          <button onClick={reset} style={{ marginTop: 12, padding: "8px 20px", borderRadius: 10, border: "1px solid #d1d5db" }}>
            إعادة المحاولة
          </button>
        </div>
      </body>
    </html>
  );
}
