import "server-only";
import { crc32 } from "node:zlib";
import { query } from "@/lib/db/sql";
import { getObject, locateObjects } from "@/lib/storage/server";
import { BUCKET_SIGNED, CONTRACT_FILE_COLUMNS } from "@/lib/types";

/** نسخة من ملفات العقود (PDF والصور والتواقيع): حالتها، وملف ZIP يُنزَّل ويُحفظ خارج المنصة */

interface FileRef {
  path: string; // المسار في التخزين (للاستعادة)
  name: string; // الاسم داخل ZIP
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "_";

async function contractFileRefs(): Promise<FileRef[]> {
  const rows = await query<Record<string, string | number | null>>(
    `select id, contract_year, folder_name, file_name, ${CONTRACT_FILE_COLUMNS.join(", ")}
       from contracts where status = 'signed' order by contract_year, folder_name, file_name, id`,
  );
  const out = new Map<string, FileRef>();
  for (const r of rows) {
    for (const col of CONTRACT_FILE_COLUMNS) {
      const path = r[col] as string | null;
      if (!path || out.has(path)) continue;
      const ext = path.match(/\.[a-z0-9]{1,5}$/i)?.[0] ?? "";
      const dir = `${r.contract_year}/${safe(String(r.folder_name))}/${safe(String(r.file_name))} (${String(r.id).slice(0, 8)})`;
      out.set(path, { path, name: `${dir}/${col.replace(/_path$/, "")}${ext}` });
    }
  }
  return [...out.values()];
}

export async function contractFileStatus() {
  const [refs, at] = await Promise.all([contractFileRefs(), locateObjects(BUCKET_SIGNED)]);
  return {
    total: refs.length,
    database: refs.filter((f) => at.database.has(f.path)).length,
    bucket: at.bucket ? refs.filter((f) => at.bucket!.has(f.path)).length : null,
    missing: refs.filter((f) => !at.database.has(f.path) && !at.bucket?.has(f.path)).length,
  };
}

const MAX_ZIP = 0xffffffff; // حد صيغة ZIP العادية: 4GB و65535 ملفاً

/** ZIP بلا ضغط (الملفات مضغوطة أصلاً) يُرسل ملفاً بعد ملف، فلا تُحمَّل كل العقود في الذاكرة */
async function* zip(entries: AsyncIterable<{ name: string; body: Uint8Array }>): AsyncGenerator<Uint8Array> {
  const central: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const time = (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1);
  const date = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();
  for await (const { name, body } of entries) {
    const n = Buffer.from(name, "utf8");
    if (offset + body.byteLength + n.length + 30 > MAX_ZIP || central.length >= 65535) throw new Error("حجم ملفات العقود أكبر من حد ZIP");
    // الحقول المشتركة بين الترويستين: الإصدار، UTF-8، بلا ضغط، الوقت، CRC، الحجم، طول الاسم
    const f = Buffer.alloc(26);
    f.writeUInt16LE(20, 0);
    f.writeUInt16LE(0x0800, 2);
    f.writeUInt16LE(time, 6);
    f.writeUInt16LE(date, 8);
    f.writeUInt32LE(crc32(body), 10);
    f.writeUInt32LE(body.byteLength, 14);
    f.writeUInt32LE(body.byteLength, 18);
    f.writeUInt16LE(n.length, 22);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    f.copy(c, 6);
    c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, n]));
    const head = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), f, n]);
    yield head;
    yield body;
    offset += head.length + body.byteLength;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  yield dir;
  yield end;
}

/** كل ملفات العقود + index.csv يربط كل ملف بمساره الأصلي، ويذكر أي ملف لم يوجد */
export async function contractFilesZip(): Promise<ReadableStream<Uint8Array>> {
  const refs = await contractFileRefs();
  async function* entries() {
    const csv = ["file,storage_path,status"];
    const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
    for (const f of refs) {
      const o = await getObject(BUCKET_SIGNED, f.path);
      csv.push([cell(f.name), cell(f.path), o ? "ok" : "missing"].join(","));
      if (o) yield { name: f.name, body: o.body };
    }
    yield { name: "index.csv", body: new Uint8Array(Buffer.from("\ufeff" + csv.join("\r\n"), "utf8")) };
  }
  const it = zip(entries());
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const r = await it.next();
        if (r.done) ctrl.close();
        else ctrl.enqueue(r.value);
      } catch (e) {
        ctrl.error(e); // ينقطع التنزيل بدل تسليم نسخة ناقصة تبدو سليمة
      }
    },
    async cancel() {
      await it.return(undefined);
    },
  });
}
