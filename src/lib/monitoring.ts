import * as Sentry from "@sentry/nextjs";

/**
 * إرسال خطأ إلى Sentry (إن كان مضبوطاً بـ SENTRY_DSN) مع طباعته في سجل الخادم.
 * يُستخدم للأخطاء التي نلتقطها بأنفسنا ولا تصل لـ Sentry تلقائياً (مهام الخلفية، فشل بوابة واتساب...).
 */
export function reportError(err: unknown, context?: Record<string, unknown>) {
  console.error("[error]", err instanceof Error ? err.message : err, context ?? "");
  try {
    Sentry.captureException(err, context ? { extra: context } : undefined);
  } catch {
    /* Sentry غير مفعّل */
  }
}
