/**
 * أخطاء المتصفح → Sentry. رابط DSN يُقرأ من الخادم وقت التشغيل (لا يحتاج إعادة بناء)،
 * ومكتبة Sentry لا تُحمَّل أصلاً إن لم يُضبط SENTRY_DSN، فلا تزيد حجم صفحة التوقيع.
 */
try {
  void fetch("/api/client-config", { cache: "force-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then(async (cfg: { sentry_dsn?: string | null; environment?: string } | null) => {
      if (!cfg?.sentry_dsn) return;
      const Sentry = await import("@sentry/nextjs");
      Sentry.init({ dsn: cfg.sentry_dsn, environment: cfg.environment, tracesSampleRate: 0 });
    })
    .catch(() => {});
} catch {
  /* لا شيء */
}
