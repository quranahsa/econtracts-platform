/* eslint-disable @typescript-eslint/no-explicit-any */
import type { QueryBuilder } from "./query";

export interface SimpleError {
  message: string;
  code?: string;
}

type R<T> = Promise<{ data: T | null; error: SimpleError | null }>;

export interface StorageApi {
  createSignedUrl(path: string, expiresIn: number, opts?: { download?: string | boolean }): R<{ signedUrl: string }>;
  createSignedUploadUrl(path: string, opts?: { upsert?: boolean }): R<{ signedUrl: string; token: string; path: string }>;
  uploadToSignedUrl(
    path: string,
    token: string,
    body: Blob | ArrayBuffer | Uint8Array,
    opts?: { contentType?: string; upsert?: boolean },
  ): R<{ path: string }>;
  upload(path: string, body: Blob | ArrayBuffer | Uint8Array, opts?: { contentType?: string; upsert?: boolean }): R<{ path: string }>;
  download(path: string): R<Blob>;
  remove(paths: string[]): R<Array<{ name: string }>>;
}

export interface Channel {
  on(event: string, filter: unknown, cb: (payload?: unknown) => void): Channel;
  subscribe(cb?: (status: string) => void): Channel;
}

/** واجهة قاعدة البيانات (متوافقة مع الجزء المستخدم من supabase-js) */
export interface DbClient {
  from(table: string): QueryBuilder<any[]>;
  storage: { from(bucket: string): StorageApi };
  auth: {
    getUser(): Promise<{ data: { user: { id: string; email: string } | null }; error: SimpleError | null }>;
    signInWithPassword(c: { email: string; password: string }): Promise<{ data: unknown; error: SimpleError | null }>;
    signOut(): Promise<{ error: SimpleError | null }>;
  };
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: any; error: SimpleError | null }>;
  channel(name: string): Channel;
  removeChannel(ch: Channel): Promise<unknown>;
}
