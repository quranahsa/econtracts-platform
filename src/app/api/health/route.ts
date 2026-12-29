import { connection } from "next/server";
import { poolStats, query } from "@/lib/db/sql";
import { queueStats } from "@/lib/jobs";
import { pingStorage, storageDenied, storageDriver } from "@/lib/storage/server";
import { whatsappCircuit } from "@/lib/whatsapp";
import { cacheStats } from "@/lib/cache";

/**
 * صفحة Health check لمراقبة الخادم: /api/health
 *  - 200 = كل شيء يعمل، 503 = قاعدة البيانات لا تستجيب (يُستخدم مع UptimeRobot أو Better Stack أو فحص CranL)
 *  - "degraded" = المنصة تعمل لكن خدمة ثانوية متعطلة (التخزين/واتساب/طابور المهام متأخر)
 *  - /api/health?live=1 فحص خفيف بدون قاعدة البيانات (هل الخادم حي؟)
 */
const started = Date.now();

async function timed<T>(fn: () => Promise<T>, ms: number): Promise<{ ok: boolean; ms: number; value?: T; error?: string }> {
  const t = Date.now();
  try {
    const value = await Promise.race([fn(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
    return { ok: true, ms: Date.now() - t, value };
  } catch (e) {
    return { ok: false, ms: Date.now() - t, error: (e as Error).message.slice(0, 200) };
  }
}

export async function GET(req: Request) {
  await connection();
  const headers = { "Cache-Control": "no-store" };
  if (new URL(req.url).searchParams.has("live")) {
    return Response.json({ status: "ok", uptime_s: Math.round((Date.now() - started) / 1000) }, { headers });
  }
  const [db, storage, jobs] = await Promise.all([
    timed(() => query("select 1"), 3_000),
    timed(() => pingStorage(), 5_000),
    timed(() => queueStats(), 3_000),
  ]);
  const mem = process.memoryUsage();
  const wa = whatsappCircuit();
  const jobsBacklog = jobs.value && jobs.value.oldest_queued_s > 600;
  const status = !db.ok ? "down" : !storage.ok || storageDenied() || wa.open || jobsBacklog ? "degraded" : "ok";
  return Response.json(
    {
      status,
      time: new Date().toISOString(),
      uptime_s: Math.round((Date.now() - started) / 1000),
      checks: {
        database: { ok: db.ok, latency_ms: db.ms, error: db.error, pool: poolStats() },
        storage: { ok: storage.ok && !storageDenied(), access_denied: storageDenied(), driver: storageDriver(), latency_ms: storage.ms, error: storage.error },
        jobs: jobs.ok ? { ok: !jobsBacklog, ...jobs.value } : { ok: false, error: jobs.error },
        whatsapp: { ok: !wa.open, circuit_open: wa.open },
      },
      memory_mb: { rss: Math.round(mem.rss / 1048576), heap_used: Math.round(mem.heapUsed / 1048576) },
      cache: cacheStats(),
      version: process.env.SOURCE_COMMIT?.slice(0, 7) ?? null,
    },
    { status: db.ok ? 200 : 503, headers },
  );
}
