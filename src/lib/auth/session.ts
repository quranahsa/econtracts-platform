import { SignJWT, jwtVerify } from "jose";

/** جلسة المشرف: JWT موقّع في كوكي httpOnly (يعمل في proxy.ts والخادم) */
export const SESSION_COOKIE = "ec_session";
export const SESSION_TTL = 60 * 60 * 24 * 7; // أسبوع

export interface SessionUser {
  id: string;
  email: string;
}

async function key(): Promise<Uint8Array> {
  const s = process.env.SESSION_SECRET || "ec:" + (process.env.DATABASE_URL ?? "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return new Uint8Array(digest);
}

export async function createSessionToken(u: SessionUser): Promise<string> {
  return new SignJWT({ email: u.email, kind: "admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(u.id)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + SESSION_TTL)
    .sign(await key());
}

export async function readSessionToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, await key(), { algorithms: ["HS256"] });
    if (payload.kind !== "admin" || !payload.sub) return null;
    return { id: payload.sub, email: String(payload.email ?? "") };
  } catch {
    return null;
  }
}

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_TTL,
};
