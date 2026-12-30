import { enqueue } from "@/lib/jobs";
import { query } from "@/lib/db/sql";
import { requireAdmin } from "@/lib/supabase/server";
import { errorJson, json } from "@/lib/server-data";
import { contractFileStatus } from "@/lib/contract-files-backup";
import { listObjects, signObjectToken } from "@/lib/storage/server";

/** النسخ الاحتياطية اليومية لقاعدة البيانات: عرض القائمة وروابط التنزيل، وتشغيل نسخة الآن */
export async function GET() {
  if (!(await requireAdmin("backups.manage"))) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const files = (await listObjects("backups", "db/")).filter((f) => f.path.endsWith(".dump") || f.path.endsWith(".backup.json.gz")).reverse();
    const backups = await Promise.all(
      files.slice(0, 30).map(async (f) => ({
        name: f.path.split("/").pop(),
        size: f.size,
        created_at: f.modified,
        url: `/api/storage/object?t=${encodeURIComponent(await signObjectToken({ b: "backups", p: f.path, op: "get", dl: f.path.split("/").pop() }, 600))}`,
      })),
    );
    const last = await query<{ status: string; last_error: string | null; finished_at: string | null; created_at: string }>(
      `select status, last_error, finished_at, created_at from jobs where kind = 'backup' order by id desc limit 1`,
    );
    const contract_files = await contractFileStatus().catch(() => null);
    return json({ backups, last_job: last[0] ?? null, contract_files });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}

export async function POST() {
  if (!(await requireAdmin("backups.manage"))) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    await enqueue("backup", {}, { dedupeKey: `backup:manual:${new Date().toISOString().slice(0, 16)}`, maxAttempts: 1 });
    return json({ ok: true });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}
