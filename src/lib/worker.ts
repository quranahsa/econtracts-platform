import "server-only";
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";
import { query } from "@/lib/db/sql";
import { enqueue, registerJob, runJobsOnce } from "@/lib/jobs";
import { deliverSignedContract, remindEmployee } from "@/lib/notify";
import { loadSettings } from "@/lib/server-data";
import { getServiceSupabase } from "@/lib/supabase/server";
import { deleteObjects, listObjects, mirrorToBucket, putObject } from "@/lib/storage/server";
import { BUCKET_SIGNED } from "@/lib/types";
import { reportError } from "@/lib/monitoring";

/**
 * عامل المهام في الخلفية + الجدولة اليومية (النسخ الاحتياطي والتنظيف).
 * يبدأ تلقائياً مع تشغيل الخادم (src/instrumentation.ts). لإيقافه في نسخة معينة: JOBS_WORKER=false
 */

const days = (name: string, def: number) => Math.max(1, Number(process.env[name] ?? def));

// ---------------------------------------------------------------------------
// المهام
// ---------------------------------------------------------------------------
registerJob("whatsapp_contract", async (job) => {
  const settings = await loadSettings();
  await deliverSignedContract(getServiceSupabase(), settings, String(job.payload.contract_id), {
    finalAttempt: job.attempts >= job.max_attempts,
  });
});

registerJob("whatsapp_reminder", async (job) => {
  const settings = await loadSettings();
  if (!settings.whatsapp_enabled || !settings.whatsapp_endpoint) return;
  await remindEmployee(getServiceSupabase(), settings, String(job.payload.employee_id), String(job.payload.base_url));
});

/** حذف السجلات والبيانات المؤقتة القديمة تلقائياً */
registerJob("cleanup", async () => {
  // 1) محاولات توقيع لم تكتمل منذ يومين + ملفاتها
  const stale = await query<{ pdf_path: string | null; image_path: string | null; signature_path: string | null }>(
    `delete from contracts where status = 'pending_upload' and created_at < now() - interval '2 days'
     returning pdf_path, image_path, signature_path`,
  );
  const files = stale.flatMap((c) => [c.pdf_path, c.image_path, c.signature_path]).filter(Boolean) as string[];
  if (files.length) await deleteObjects(BUCKET_SIGNED, files).catch((e) => reportError(e, { step: "cleanup-files" }));
  // 2) سجل رسائل واتساب الأقدم من 180 يوماً (قابل للتغيير بـ LOG_RETENTION_DAYS)
  await query(`delete from whatsapp_logs where created_at < now() - make_interval(days => $1)`, [days("LOG_RETENTION_DAYS", 180)]);
  // 3) المهام المنتهية الأقدم من 30 يوماً
  await query(`delete from jobs where status in ('done', 'failed') and finished_at < now() - interval '30 days'`);
  // 4) روابط تعديل البيانات المنتهية
  await query(`update employees set edit_token = null, edit_token_expires_at = null
                where edit_token is not null and edit_token_expires_at < now()`);
  // 5) النسخ الاحتياطية الأقدم من 14 يوماً (BACKUP_RETENTION_DAYS)
  const keepAfter = Date.now() - days("BACKUP_RETENTION_DAYS", 14) * 86400_000;
  const old = (await listObjects("backups", "db/")).filter((b) => b.modified && Date.parse(b.modified) < keepAfter);
  if (old.length) await deleteObjects("backups", old.map((b) => b.path));
  console.log(`[cleanup] contracts=${stale.length} files=${files.length} backups=${old.length}`);
});

/** نسخة احتياطية كاملة لقاعدة البيانات (pg_dump) تُحفظ في الـ Bucket تحت backups/db/ */
/** نسخة pg_dump (إن كانت الأداة مثبتة في الخادم، كما في بناء Dockerfile) */
function pgDump(url: string): Promise<Buffer | null> {
  return new Promise<Buffer | null>((resolve, reject) => {
    const args = ["--format=custom", "--no-owner", "--no-privileges", "--compress=6"];
    // ملفات العقود لا تدخل في نسخة الجداول (تُحفظ في التخزين)
    args.push("--exclude-table-data=storage_objects");
    const p = spawn(/*turbopackIgnore: true*/ process.env.PG_DUMP_PATH || "pg_dump", [...args, `--dbname=${url}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    // الأداة غير مثبتة: نرجع null لاستخدام النسخة البديلة
    p.on("error", (e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? resolve(null) : reject(e)));
    p.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else if (code !== null) reject(new Error(`pg_dump exit ${code}: ${err.slice(0, 500)}`));
    });
  });
}

/**
 * نسخة بديلة بدون pg_dump: كل جداول المنصة بصيغة JSON مضغوطة (gzip).
 * الاستعادة: لكل جدول  insert into t select * from jsonb_populate_recordset(null::t, '<rows>')
 */
async function jsonDump(): Promise<Buffer> {
  const tables = await query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE' and table_name not in ('storage_objects', 'jobs')
      order by table_name`,
  );
  const data: Record<string, unknown[]> = {};
  for (const { table_name } of tables) {
    const r = await query<{ rows: unknown[] | null }>(`select json_agg(t) as rows from "${table_name.replace(/"/g, '""')}" t`);
    data[table_name] = r[0]?.rows ?? [];
  }
  return gzipSync(JSON.stringify({ format: "econtracts-json-v1", created_at: new Date().toISOString(), tables: data }));
}

/** نسخة احتياطية كاملة لجداول قاعدة البيانات تُحفظ في التخزين تحت backups/db/ */
registerJob("backup", async () => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL missing");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dump = await pgDump(url);
  const file = dump ? `db/econtracts-${stamp}.dump` : `db/econtracts-${stamp}.backup.json.gz`;
  const body = dump ?? (await jsonDump());
  await putObject("backups", file, new Uint8Array(body), dump ? "application/octet-stream" : "application/gzip");
  const counts = await query<{ t: string; n: number }>(
    `select 'employees' as t, count(*) as n from employees union all
     select 'contracts', count(*) from contracts union all
     select 'job_roles', count(*) from job_roles`,
  );
  await putObject(
    "backups",
    `db/econtracts-${stamp}.json.gz`,
    new Uint8Array(gzipSync(JSON.stringify({ created_at: new Date().toISOString(), file, bytes: body.byteLength, counts }))),
    "application/gzip",
  );
  console.log(`[backup] ${file} ${body.byteLength} bytes`);
  // ملفات العقود التي حُفظت داخل قاعدة البيانات تُنسخ إلى الـ Bucket متى صار متاحاً. فشلها لا يُفشل نسخة الجداول
  const copied = await mirrorToBucket(BUCKET_SIGNED).catch((e) => {
    reportError(e, { step: "backup-files" });
    return null;
  });
  console.log(`[backup] contract files copied to bucket: ${copied ?? "unavailable"}`);
});

// ---------------------------------------------------------------------------
// الجدولة: مرة يومياً بعد الساعة 3 فجراً بتوقيت الرياض (dedupe_key يمنع التكرار بين النسخ)
// ---------------------------------------------------------------------------
let bootChecked = false;

async function schedule() {
  // بعد كل تشغيل للخادم: إن لم تنجح أي نسخة خلال 24 ساعة (مثلاً فشلت نسخة اليوم قبل إصلاح)، تُؤخذ نسخة الآن
  if (!bootChecked && process.env.BACKUPS_ENABLED !== "false") {
    bootChecked = true;
    const ok = await query(
      `select 1 from jobs where kind = 'backup' and status = 'done' and finished_at > now() - interval '24 hours' limit 1`,
    );
    if (!ok.length) {
      await enqueue("backup", {}, { dedupeKey: `backup:boot:${new Date().toISOString().slice(0, 13)}`, maxAttempts: 2 });
    }
  }
  const riyadh = new Date(Date.now() + 3 * 3600_000);
  if (riyadh.getUTCHours() < Number(process.env.BACKUP_HOUR ?? 3)) return;
  const day = riyadh.toISOString().slice(0, 10);
  if (process.env.BACKUPS_ENABLED !== "false") await enqueue("backup", {}, { dedupeKey: `backup:${day}`, maxAttempts: 3 });
  await enqueue("cleanup", {}, { dedupeKey: `cleanup:${day}`, maxAttempts: 3 });
}

const g = globalThis as unknown as { __ecWorker?: boolean };

export function startWorker() {
  if (g.__ecWorker || process.env.JOBS_WORKER === "false" || !process.env.DATABASE_URL) return;
  g.__ecWorker = true;
  let lastSchedule = 0;
  const tick = async () => {
    try {
      if (Date.now() - lastSchedule > 60_000) {
        lastSchedule = Date.now();
        await schedule();
      }
      // يستمر بلا توقف طالما في الطابور مهام، وإلا ينتظر ثانيتين
      const n = await runJobsOnce();
      setTimeout(tick, n ? 50 : 2_000);
    } catch (e) {
      // قاعدة البيانات غير متاحة مثلاً: لا يتعطل الخادم، ويحاول بعد 15 ثانية
      console.error("[worker]", (e as Error).message);
      setTimeout(tick, 15_000);
    }
  };
  setTimeout(tick, 5_000);
  console.log("[worker] background jobs started");
}
