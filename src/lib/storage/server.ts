import "server-only";
import { createHash } from "node:crypto";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { SignJWT, jwtVerify } from "jose";
import { query } from "@/lib/db/sql";

/**
 * تخزين الملفات (العقود الموقعة، الكليشة، الشعار)
 *  - إن ضُبطت متغيرات S3_* تُحفظ الملفات في Bucket على CranL (أو أي خدمة متوافقة مع S3)
 *  - وإلا تُحفظ داخل قاعدة البيانات في جدول storage_objects
 * الوصول للملفات يتم دائماً عبر روابط موقعة مؤقتة من المنصة نفسها (/api/storage/object)
 */

export const BUCKETS = new Set(["templates", "signed-contracts"]);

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
          })
        : null;
  }
  return g.__ecS3;
}

export function storageDriver(): "s3" | "database" {
  return s3() ? "s3" : "database";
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

export async function putObject(bucket: string, path: string, body: Uint8Array, contentType?: string | null) {
  if (!validPath(bucket, path)) throw new Error("مسار ملف غير صالح");
  const client = s3();
  if (client) {
    await client.send(
      new PutObjectCommand({
        Bucket: process.env.S3_BUCKET,
        Key: await key(bucket, path),
        Body: body,
        ContentType: contentType || "application/octet-stream",
      }),
    );
    return;
  }
  await query(
    `insert into storage_objects (bucket, path, content_type, data, size) values ($1, $2, $3, $4, $5)
     on conflict (bucket, path) do update set content_type = excluded.content_type, data = excluded.data,
       size = excluded.size, updated_at = now()`,
    [bucket, path, contentType || null, Buffer.from(body), body.byteLength],
  );
}

export async function getObject(bucket: string, path: string): Promise<{ body: Uint8Array; contentType: string } | null> {
  if (!validPath(bucket, path)) return null;
  const client = s3();
  if (client) {
    try {
      const r = await client.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: await key(bucket, path) }));
      if (!r.Body) return null;
      return { body: await r.Body.transformToByteArray(), contentType: r.ContentType || "application/octet-stream" };
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return null;
      throw e;
    }
  }
  const rows = await query<{ data: Buffer; content_type: string | null }>(
    `select data, content_type from storage_objects where bucket = $1 and path = $2`,
    [bucket, path],
  );
  if (!rows[0]) return null;
  return { body: new Uint8Array(rows[0].data), contentType: rows[0].content_type || "application/octet-stream" };
}

export async function deleteObjects(bucket: string, paths: string[]) {
  const list = paths.filter((p) => validPath(bucket, p));
  if (!list.length) return;
  const client = s3();
  if (client) {
    const keys = await Promise.all(list.map((p) => key(bucket, p)));
    for (let i = 0; i < keys.length; i += 1000) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: process.env.S3_BUCKET,
          Delete: { Objects: keys.slice(i, i + 1000).map((k) => ({ Key: k })), Quiet: true },
        }),
      );
    }
    return;
  }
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
    const r = await query<{ public_base_url: string | null }>(`select public_base_url from app_settings where id = 1`);
    if (r[0]?.public_base_url) return r[0].public_base_url.replace(/\/+$/, "");
  } catch {
    /* تجاهل */
  }
  return (process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/+$/, "");
}

export async function signedGetUrl(bucket: string, path: string, ttl: number, download?: string | boolean) {
  const dl = typeof download === "string" ? download : download ? (path.split("/").pop() ?? "file") : undefined;
  const t = await signObjectToken({ b: bucket, p: path, op: "get", dl }, ttl);
  return `${await siteOrigin()}/api/storage/object?t=${encodeURIComponent(t)}`;
}

export async function signedPutToken(bucket: string, path: string, ttl = 2 * 60 * 60) {
  return signObjectToken({ b: bucket, p: path, op: "put" }, ttl);
}
