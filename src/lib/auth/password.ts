import "server-only";
import bcrypt from "bcryptjs";

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 11);
}

/** يدعم تجزئات bcrypt (ومنها المنقولة من Supabase) */
export async function verifyPassword(pw: string, hash: string): Promise<boolean> {
  if (!hash || !hash.startsWith("$2")) return false;
  return bcrypt.compare(pw, hash);
}
