import * as Sentry from "@sentry/nextjs";

/**
 * يعمل مرة واحدة عند تشغيل الخادم:
 *  - تفعيل Sentry لالتقاط أخطاء الخادم (إن ضُبط SENTRY_DSN)
 *  - تشغيل عامل المهام في الخلفية (واتساب، التذكير الجماعي، النسخ الاحتياطي اليومي، التنظيف)
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.SENTRY_DSN) {
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.SENTRY_ENVIRONMENT ?? "production",
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0),
    });
  }
  const { startWorker } = await import("./lib/worker");
  startWorker();
}

// أخطاء الصفحات وواجهات API التي لم تُلتقط تصل إلى Sentry تلقائياً
export const onRequestError = Sentry.captureRequestError;
