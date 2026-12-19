import "server-only";
import { query } from "@/lib/db/sql";
import { reportError } from "@/lib/monitoring";

/**
 * طابور مهام بسيط داخل PostgreSQL (بدون خدمة إضافية):
 *  - enqueue يضيف مهمة ويعود فوراً، فلا ينتظر المستخدم بوابة واتساب أو التقارير الثقيلة.
 *  - العامل (worker) يعمل داخل الخادم نفسه ويسحب المهام بـ FOR UPDATE SKIP LOCKED،
 *    فيمكن تشغيل أكثر من نسخة من الخادم دون تنفيذ المهمة مرتين.
 *  - عند الفشل تُعاد المحاولة تلقائياً مع تأخير متزايد (30ث، 2د، 8د، 32د...) حتى max_attempts.
 */

export type JobKind = "whatsapp_contract" | "whatsapp_reminder" | "cleanup" | "backup";

export interface Job {
  id: number;
  kind: JobKind;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

type Handler = (job: Job) => Promise<void>;

/** الأولوية: لا تتأخر النسخة الاحتياطية أو نسخة عقد موظف خلف آلاف رسائل التذكير الجماعي */
const PRIORITY: Record<JobKind, number> = { backup: 20, cleanup: 15, whatsapp_contract: 10, whatsapp_reminder: 0 };

const handlers = new Map<JobKind, Handler>();

export function registerJob(kind: JobKind, fn: Handler) {
  handlers.set(kind, fn);
}

export async function enqueue(
  kind: JobKind,
  payload: Record<string, unknown>,
  opts: { delaySeconds?: number; dedupeKey?: string; maxAttempts?: number } = {},
): Promise<void> {
  await query(
    `insert into jobs (kind, payload, run_at, dedupe_key, max_attempts, priority)
     values ($1, $2, now() + make_interval(secs => $3), $4, $5, $6)
     on conflict (dedupe_key) do nothing`,
    [kind, JSON.stringify(payload), opts.delaySeconds ?? 0, opts.dedupeKey ?? null, opts.maxAttempts ?? 5, PRIORITY[kind]],
  );
}

/** إضافة عدة مهام دفعة واحدة (للتذكير الجماعي) */
export async function enqueueMany(kind: JobKind, payloads: Record<string, unknown>[], spacingSeconds = 0): Promise<number> {
  if (!payloads.length) return 0;
  const r = await query<{ n: number }>(
    `with ins as (
       insert into jobs (kind, payload, run_at, priority)
       select $1, p.value, now() + make_interval(secs => (p.ordinality - 1) * $3::float8), $4
         from jsonb_array_elements($2::jsonb) with ordinality as p
       returning 1
     ) select count(*) as n from ins`,
    [kind, JSON.stringify(payloads), spacingSeconds, PRIORITY[kind]],
  );
  return r[0]?.n ?? 0;
}

async function claim(limit: number): Promise<Job[]> {
  return query<Job>(
    `update jobs set status = 'running', attempts = attempts + 1, locked_at = now()
      where id in (
        select id from jobs
         where status = 'queued' and run_at <= now()
         order by priority desc, run_at
         limit $1
         for update skip locked)
      returning id, kind, payload, attempts, max_attempts`,
    [limit],
  );
}

async function finish(job: Job, err?: unknown) {
  if (!err) {
    await query(`update jobs set status = 'done', finished_at = now(), last_error = null where id = $1`, [job.id]);
    return;
  }
  const msg = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
  if (job.attempts >= job.max_attempts) {
    await query(`update jobs set status = 'failed', finished_at = now(), last_error = $2 where id = $1`, [job.id, msg]);
    reportError(err, { job: job.kind, jobId: job.id, attempts: job.attempts });
    return;
  }
  const backoff = Math.min(30 * 4 ** (job.attempts - 1), 6 * 3600);
  await query(
    `update jobs set status = 'queued', run_at = now() + make_interval(secs => $2), last_error = $3, locked_at = null where id = $1`,
    [job.id, backoff, msg],
  );
}

let running = false;

/** تنفيذ دفعة واحدة من المهام (يُستدعى دورياً من العامل) */
export async function runJobsOnce(batch = Number(process.env.JOBS_CONCURRENCY ?? 4)): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    // مهام علقت (توقف الخادم أثناء تنفيذها) تُعاد للطابور بعد 10 دقائق
    await query(
      `update jobs set status = 'queued', locked_at = null
        where status = 'running' and locked_at < now() - interval '10 minutes'`,
    );
    const jobs = await claim(batch);
    // المهام المسحوبة تُنفّذ بالتوازي (JOBS_CONCURRENCY) حتى لا تتأخر الرسائل وقت الذروة
    await Promise.all(
      jobs.map(async (job) => {
        const h = handlers.get(job.kind);
        try {
          if (!h) throw new Error(`no handler for job kind ${job.kind}`);
          await h(job);
          await finish(job);
        } catch (e) {
          await finish(job, e).catch(() => {});
        }
      }),
    );
    return jobs.length;
  } finally {
    running = false;
  }
}

export async function queueStats(): Promise<{ queued: number; running: number; failed_24h: number; oldest_queued_s: number }> {
  const r = await query<{ queued: number; running: number; failed_24h: number; oldest: number | null }>(
    `select
       count(*) filter (where status = 'queued' and run_at <= now()) as queued,
       count(*) filter (where status = 'running') as running,
       count(*) filter (where status = 'failed' and finished_at > now() - interval '24 hours') as failed_24h,
       extract(epoch from now() - min(run_at) filter (where status = 'queued' and run_at <= now()))::int as oldest
     from jobs`,
  );
  const x = r[0];
  return { queued: x?.queued ?? 0, running: x?.running ?? 0, failed_24h: x?.failed_24h ?? 0, oldest_queued_s: x?.oldest ?? 0 };
}
