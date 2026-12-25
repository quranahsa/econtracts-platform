import { NextResponse } from "next/server";
import { connection } from "next/server";

/** إعدادات عامة يحتاجها المتصفح وقت التشغيل (رابط Sentry العام فقط) */
export async function GET() {
  await connection();
  return NextResponse.json(
    { sentry_dsn: process.env.SENTRY_DSN || null, environment: process.env.SENTRY_ENVIRONMENT ?? "production" },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
