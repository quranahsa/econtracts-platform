import "server-only";
import { createHash } from "node:crypto";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { SignJWT, jwtVerify } from "jose";
import { query } from "@/lib/db/sql";
import { cached } from "@/lib/cache";
import { publicOrigin } from "@/lib/origin";

/**
 * تخزين الملفات (العقود الموقعة، الكليشة، الشعار)
 *  - إن ضُبطت متغيرات S3_* تُحفظ الملفات في Bucket على CranL (أو أي خدمة متوافقة مع S3)
 *  - وإلا تُحفظ داخل قاعدة البيانات في جدول storage_objects
 * الوصول للملفات يتم دائماً عبر روابط موقعة مؤقتة من المنصة نفسها (/api/storage/object)
 */

export const BUCKETS = new Set(["templates", "signed-contracts", "backups", "license-files"]);

const g = globalThis as unknown as { __ecS3?: S3Client | null };

function s3(): S3Client | null {
  if (g.__ecS3 === undefined) {
    const endpoint = process.env.S3_ENDPOINT;
    const accessKeyId = process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
    g.__ecS3 =
      endpoint && accessKeyId && secretAccessKey && process.env.S3_BUCKET
        ? new S3Client({
            endpoint,
            region: process.env.S3_REGION || "auto",
            credentials: { accessKeyId, secretAccessKey },
            forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
            // Timeout + Retry: لا ينتظر أي طلب للتخزين أكثر من 20 ثانية، ويُعاد تلقائياً حتى 3 مرات عند الفشل المؤقت
            maxAttempts: 3,
            retryMode: "adaptive",
            requestHandler: { connectionTimeout: 5_000, requestTimeout: 20_000 },
          })
        : null;
  }
  return g.__ecS3;
}

export function storageDriver(): "s3" | "database" {
  return s3() ? "s3" : "database";
}

/** فحص الوصول إلى التخزين (لصفحة Health check) */
export async function pingStorage(): Promise<void> {
  const client = s3();
  if (!client) {
    await query("select 1 from storage_objects limit 1");
    return;
  }
  try {
    await client.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET }), { abortSignal: AbortSignal.timeout(5_000) });
  } catch (e) {
    const code = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (code === 403) throw new Error("Access Denied (403): تحقق من صلاحية مفتاح الـ Bucket واسمه");
    if (code === 404) throw new Error("Bucket غير موجود (404): تحقق من S3_BUCKET");
    throw e;
  }
}

/**
 * رابط مباشر مؤقت للملف من الـ Bucket/CDN (S3 presigned URL) بدل تمريره عبر خادم المنصة.
 * يُفعَّل بـ S3_DIRECT_DOWNLOADS=true (يتطلب أن يسمح الـ Bucket بالوصول من المتصفح/CORS).
 */
export async function directGetUrl(bucket: string, path: string, ttl: number, download?: string): Promise<string | null> {
  const client = s3();
  if (!client || process.env.S3_DIRECT_DOWNLOADS !== "true" || !validPath(bucket, path)) return null;
  const url = await getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: process.env.S3_BUCKET,
      Key: await key(bucket, path),
      ResponseContentDisposition: download
        ? `attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(download)}`
        : undefined,
    }),
    { expiresIn: Math.min(Math.max(60, Math.floor(ttl)), 7 * 86400) },
  );
  const cdn = process.env.S3_PUBLIC_URL?.replace(/\/+$/, "");
  if (!cdn) return url;
  // نفس التوقيع عبر نطاق الـ CDN (إن كان يمرّر الطلب للـ Bucket كما هو)
  const u = new URL(url);
  return cdn + u.pathname + u.search;
}

/**
 * رابط رفع مباشر إلى الـ Bucket (S3 presigned PUT): ملف العقد يذهب من جوال الموظف إلى التخزين مباشرة
 * دون المرور بذاكرة الخادم. يُفعَّل بـ S3_DIRECT_UPLOADS=true (يتطلب CORS على الـ Bucket يسمح بـ PUT من نطاق المنصة).
 */
export async function directPutUrl(bucket: string, path: string, ttl = 2 * 60 * 60): Promise<string | null> {
  const client = s3();
  if (!client || process.env.S3_DIRECT_UPLOADS !== "true" || !validPath(bucket, path)) return null;
  return getSignedUrl(client, new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: await key(bucket, path) }), {
    expiresIn: ttl,
  });
}

/** قائمة الملفات تحت مجلد (للنسخ الاحتياطية) */
export async function listObjects(bucket: string, dir: string): Promise<Array<{ path: string; size: number; modified: string }>> {
  // الملفات المحفوظة داخل قاعدة البيانات (التخزين الافتراضي، أو عند رفض الـ Bucket)
  const rows = await query<{ path: string; size: number; updated_at: string }>(
    `select path, size, updated_at from storage_objects where bucket = $1 and path like $2 order by path`,
    [bucket, dir.replace(/[%_\\]/g, "\\$&") + "%"],
  );
  const out = new Map(rows.map((r) => [r.path, { path: r.path, size: r.size, modified: r.updated_at }]));
  const client = s3();
  if (client) {
    try {
      const prefix = await key(bucket, dir);
      const strip = (await key(bucket, "")).length;
      let token: string | undefined;
      do {
        const r = await client.send(new ListObjectsV2Command({ Bucket: process.env.S3_BUCKET, Prefix: prefix, ContinuationToken: token }));
        for (const o of r.Contents ?? []) {
          if (o.Key) {
            const path = o.Key.slice(strip);
            out.set(path, { path, size: o.Size ?? 0, modified: o.LastModified?.toISOString() ?? "" });
          }
        }
        token = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (token);
    } catch (e) {
      if (!isDenied(e)) throw e;
      logDenied("list", e);
    }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** أين تُحفظ ملفات هذا القسم فعلاً؟ bucket = null إن رفض الـ Bucket عرض محتواه */
export async function locateObjects(bucket: string): Promise<{ database: Set<string>; bucket: Set<string> | null }> {
  const rows = await query<{ path: string }>(`select path from storage_objects where bucket = $1`, [bucket]);
  const database = new Set(rows.map((r) => r.path));
  const client = s3();
  if (!client) return { database, bucket: new Set() };
  const found = new Set<string>();
  try {
    const prefix = await key(bucket, "");
    let token: string | undefined;
    do {
      const r = await client.send(new ListObjectsV2Command({ Bucket: process.env.S3_BUCKET, Prefix: prefix, ContinuationToken: token }));
      for (const o of r.Contents ?? []) if (o.Key) found.add(o.Key.slice(prefix.length));
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
  } catch (e) {
    if (!isDenied(e)) throw e;
    return { database, bucket: null };
  }
  return { database, bucket: found };
}

/**
 * ينسخ إلى الـ Bucket الملفات المحفوظة داخل قاعدة البيانات فقط (حُفظت فيها وقت رفض الـ Bucket للكتابة).
 * تبقى نسخة قاعدة البيانات كما هي، ولا يُكتب فوق ملف موجود في الـ Bucket. تعيد null إن كان الـ Bucket غير متاح.
 */
export async function mirrorToBucket(bucket: string): Promise<number | null> {
  const client = s3();
  if (!client) return null;
  const at = await locateObjects(bucket);
  if (!at.bucket) return null;
  let n = 0;
  for (const path of at.database) {
    if (at.bucket.has(path)) continue;
    const o = await dbGet(bucket, path);
    if (!o) continue; // حُذف أثناء النسخ
    try {
      await client.send(
        new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: await key(bucket, path), Body: o.body, ContentType: o.contentType }),
      );
      n++;
    } catch (e) {
      if (!isDenied(e)) throw e;
      logDenied("put", e);
      return null;
    }
  }
  return n;
}

/**
 * ملفات الـ Bucket قد تكون مقروءة عبر رابط CDN العام، لذلك تُحفظ تحت بادئة سرية عشوائية
 * (تُنشأ مرة واحدة في قاعدة البيانات) فلا يمكن تخمين مسار أي ملف. الوصول يتم فقط بروابط المنصة الموقعة.
 */
let prefixP: Promise<string> | null = null;
function storagePrefix(): Promise<string> {
  if (!prefixP) {
    prefixP = query<{ value: string }>(`select value from app_kv where key = 'storage_prefix'`)
      .then((r) => {
        if (!r[0]?.value) throw new Error("storage prefix missing");
        return r[0].value;
      })
      .catch((e) => {
        prefixP = null;
        throw e;
      });
  }
  return prefixP;
}

async function key(bucket: string, path: string) {
  return `${await storagePrefix()}/${bucket}/${path}`;
}

export function validPath(bucket: string, path: string): boolean {
  return BUCKETS.has(bucket) && !!path && path.length < 500 && !path.includes("..") && !path.startsWith("/");
}

/** رفض صلاحيات من الـ Bucket (مفتاح للقراءة فقط، أو مفتاح لا يخص هذا الـ Bucket) */
function isDenied(e: unknown): boolean {
  const err = e as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return err?.name === "AccessDenied" || err?.Code === "AccessDenied" || err?.$metadata?.httpStatusCode === 403;
}

let deniedLogged = false;
/** هل رفض الـ Bucket عملية منذ تشغيل الخادم؟ (يظهر في /api/health) */
export function storageDenied(): boolean {
  return deniedLogged;
}
function logDenied(op: string, e: unknown) {
  if (deniedLogged) return;
  deniedLogged = true;
  console.error(
    `[storage] S3 رفض العملية (${op}): ${(e as Error).message}. تُحفظ الملفات مؤقتاً داخل قاعدة البيانات حتى يُصلح مفتاح الـ Bucket.`,
  );
}

async function dbPut(bucket: string, path: string, body: Uint8Array, contentType?: string | null) {
  await query(
    `insert into storage_objects (bucket, path, content_type, data, size) values ($1, $2, $3, $4, $5)
     on conflict (bucket, path) do update set content_type = excluded.content_type, data = excluded.data,
       size = excluded.size, updated_at = now()`,
    [bucket, path, contentType || null, Buffer.from(body), body.byteLength],
  );
}

async function dbGet(bucket: string, path: string) {
  const rows = await query<{ data: Buffer; content_type: string | null }>(
    `select data, content_type from storage_objects where bucket = $1 and path = $2`,
    [bucket, path],
  );
  if (!rows[0]) return null;
  return { body: new Uint8Array(rows[0].data), contentType: rows[0].content_type || "application/octet-stream" };
}

/**
 * يحفظ الملف في الـ Bucket. إن رفض الـ Bucket الكتابة (Access Denied) يُحفظ داخل قاعدة البيانات
 * حتى لا يتوقف التوقيع، وتُقرأ الملفات لاحقاً من المكانين تلقائياً.
 */
export async function putObject(bucket: string, path: string, body: Uint8Array, contentType?: string | null) {
  if (!validPath(bucket, path)) throw new Error("مسار ملف غير صالح");
  const client = s3();
  if (client) {
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: process.env.S3_BUCKET,
          Key: await key(bucket, path),
          Body: body,
          ContentType: contentType || "application/octet-stream",
        }),
      );
      return;
    } catch (e) {
      if (!isDenied(e)) throw e;
      logDenied("put", e);
    }
  }
  await dbPut(bucket, path, body, contentType);
}

export async function getObject(bucket: string, path: string): Promise<{ body: Uint8Array; contentType: string } | null> {
  if (!validPath(bucket, path)) return null;
  const client = s3();
  if (client) {
    try {
      const r = await client.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: await key(bucket, path) }));
      if (r.Body) return { body: await r.Body.transformToByteArray(), contentType: r.ContentType || "application/octet-stream" };
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name !== "NoSuchKey" && name !== "NotFound" && !isDenied(e)) throw e;
      if (isDenied(e)) logDenied("get", e);
    }
  }
  return dbGet(bucket, path);
}

/** هل الملف موجود؟ (بدون تنزيله) */
export async function objectExists(bucket: string, path: string): Promise<boolean> {
  if (!validPath(bucket, path)) return false;
  const client = s3();
  if (client) {
    try {
      await client.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET, Key: await key(bucket, path) }));
      return true;
    } catch (e) {
      const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
      const missing = err.name === "NotFound" || err.name === "NoSuchKey" || err.$metadata?.httpStatusCode === 404;
      if (!missing && !isDenied(e)) throw e;
    }
  }
  const r = await query(`select 1 from storage_objects where bucket = $1 and path = $2`, [bucket, path]);
  return r.length > 0;
}

export async function deleteObjects(bucket: string, paths: string[]) {
  const list = paths.filter((p) => validPath(bucket, p));
  if (!list.length) return;
  const client = s3();
  if (client) {
    try {
      const keys = await Promise.all(list.map((p) => key(bucket, p)));
      for (let i = 0; i < keys.length; i += 1000) {
        await client.send(
          new DeleteObjectsCommand({
            Bucket: process.env.S3_BUCKET,
            Delete: { Objects: keys.slice(i, i + 1000).map((k) => ({ Key: k })), Quiet: true },
          }),
        );
      }
    } catch (e) {
      if (!isDenied(e)) throw e;
      logDenied("delete", e);
    }
  }
  // قد تكون بعض الملفات محفوظة داخل قاعدة البيانات (عند تعذّر الكتابة في الـ Bucket سابقاً)
  await query(`delete from storage_objects where bucket = $1 and path = any($2)`, [bucket, list]);
}

// ---------------------------------------------------------------------------
// روابط موقعة
// ---------------------------------------------------------------------------
export function secretKey(): Uint8Array {
  const s = process.env.SESSION_SECRET || "ec:" + (process.env.DATABASE_URL ?? "");
  return createHash("sha256").update(s).digest();
}

export interface ObjectToken {
  b: string; // bucket
  p: string; // path
  op: "get" | "put";
  dl?: string; // اسم ملف التنزيل
}

export async function signObjectToken(t: ObjectToken, ttlSeconds: number): Promise<string> {
  return new SignJWT({ ...t })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + Math.max(30, Math.floor(ttlSeconds)))
    .sign(secretKey());
}

export async function verifyObjectToken(token: string): Promise<ObjectToken | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), { algorithms: ["HS256"] });
    const t = payload as unknown as ObjectToken;
    if (!validPath(t.b, t.p) || (t.op !== "get" && t.op !== "put")) return null;
    return t;
  } catch {
    return null;
  }
}

/** رابط المنصة للروابط المرسلة خارجها (واتساب): من الإعدادات ثم متغير SITE_URL */
async function siteOrigin(): Promise<string> {
  try {
    const url = await cached("settings:public_base_url", { ttl: 60_000, tables: ["app_settings"] }, async () => {
      const r = await query<{ public_base_url: string | null }>(`select public_base_url from app_settings where id = 1`);
      return r[0]?.public_base_url ?? null;
    });
    if (!url && process.env.NODE_ENV !== "production") return ""; // التطوير: رابط نسبي
    return publicOrigin(url);
  } catch {
    return publicOrigin(null);
  }
}

export async function signedGetUrl(bucket: string, path: string, ttl: number, download?: string | boolean) {
  const dl = typeof download === "string" ? download : download ? (path.split("/").pop() ?? "file") : undefined;
  const t = await signObjectToken({ b: bucket, p: path, op: "get", dl }, ttl);
  return `${await siteOrigin()}/api/storage/object?t=${encodeURIComponent(t)}`;
}

export async function signedPutToken(bucket: string, path: string, ttl = 2 * 60 * 60) {
  return signObjectToken({ b: bucket, p: path, op: "put" }, ttl);
}
