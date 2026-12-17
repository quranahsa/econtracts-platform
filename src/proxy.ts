import { NextResponse, type NextRequest } from "next/server";
import { readSessionToken, SESSION_COOKIE } from "@/lib/auth/session";

/**
 * يحمي صفحات لوحة التحكم: يتطلب جلسة مشرف صالحة.
 * (التحقق النهائي من صلاحية المشرف يتم أيضاً في واجهات API)
 */
export async function proxy(request: NextRequest) {
  const user = await readSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  const path = request.nextUrl.pathname;
  const isLogin = path.startsWith("/admin/login");

  if (!user && !isLogin) {
    const to = request.nextUrl.clone();
    to.pathname = "/admin/login";
    to.search = "";
    return NextResponse.redirect(to);
  }
  if (user && isLogin) {
    const to = request.nextUrl.clone();
    to.pathname = "/admin";
    to.search = "";
    return NextResponse.redirect(to);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
