import { contractFilesZip } from "@/lib/contract-files-backup";
import { errorJson } from "@/lib/server-data";
import { requireAdmin } from "@/lib/supabase/server";

/** تنزيل نسخة من كل ملفات العقود (ZIP) لحفظها خارج المنصة */
export async function GET() {
  if (!(await requireAdmin("backups.manage"))) return errorJson("انتهت الجلسة أو ليس لديك صلاحية لهذا الإجراء", 403);
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(await contractFilesZip(), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="contract-files-${stamp}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return errorJson((e as Error).message, 500);
  }
}
