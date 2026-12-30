"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Archive,
  Briefcase,
  ClipboardEdit,
  ExternalLink,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Settings,
  ShieldAlert,
  UserCog,
  Users,
} from "lucide-react";
import type { DbClient as SupabaseClient } from "@/lib/db/client-types";
import { getBrowserSupabase } from "@/lib/supabase/client";
import type { AppSettings } from "@/lib/types";
import { cn } from "@/lib/utils";
import { hasPermission, type Access, type Permission } from "@/lib/auth/permissions";
import { logoUrl } from "@/lib/template-public";
import { Toaster } from "./toast";
import { ConfirmHost } from "./confirm";
import MyPasswordModal from "./MyPasswordModal";

interface AdminCtx {
  supabase: SupabaseClient;
  settings: AppSettings;
  reloadSettings: () => Promise<void>;
  email: string;
  access: Access;
  /** هل يملك المستخدم الحالي هذه الصلاحية؟ (الخادم يتحقق أيضاً في كل طلب) */
  can: (need: Permission | readonly Permission[]) => boolean;
}
const Ctx = createContext<AdminCtx | null>(null);

export function useAdmin(): AdminCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAdmin outside AdminShell");
  return v;
}

/** need: الصلاحية اللازمة لفتح الصفحة، و"super" لمدير كامل الصلاحيات فقط */
const NAV: Array<{ href: string; label: string; icon: typeof Users; need: Permission | readonly Permission[] | "super" }> = [
  { href: "/admin", label: "المتابعة", icon: LayoutDashboard, need: "tracking.view" },
  { href: "/admin/employees", label: "الموظفون", icon: Users, need: "employees.view" },
  { href: "/admin/roles", label: "الوظائف والعقود", icon: Briefcase, need: "roles.view" },
  { href: "/admin/archive", label: "الأرشيف", icon: Archive, need: "archive.view" },
  { href: "/admin/requests", label: "الطلبات", icon: ClipboardEdit, need: "requests.view" },
  { href: "/admin/license", label: "الرخصة المهنية", icon: GraduationCap, need: "license.view" },
  { href: "/admin/users", label: "المستخدمون", icon: UserCog, need: "super" },
  { href: "/admin/settings", label: "الإعدادات", icon: Settings, need: ["settings.manage", "backups.manage"] },
];

function pageAllowed(access: Access, pathname: string): boolean {
  if (access.is_super) return true;
  if (pathname.startsWith("/admin/roles/template")) return hasPermission(access, "roles.edit");
  if (pathname.startsWith("/admin/report")) return hasPermission(access, "report.view");
  const item = NAV.find((n) => (n.href === "/admin" ? pathname === "/admin" : pathname.startsWith(n.href)));
  // صفحة غير معرّفة في القائمة: لمدير كامل الصلاحيات فقط
  return !!item && item.need !== "super" && hasPermission(access, item.need);
}

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<"loading" | "denied" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [ctx, setCtx] = useState<AdminCtx | null>(null);
  const [schemaIssues, setSchemaIssues] = useState<string[]>([]);
  const [pendingEdits, setPendingEdits] = useState(0);
  const [pwOpen, setPwOpen] = useState(false);

  // عدد طلبات التعديل المعلّقة (شارة في القائمة)
  useEffect(() => {
    if (state !== "ready" || !ctx?.can("requests.view")) return;
    const sb = ctx.supabase;
    const count = async () => {
      const [edits, contracts] = await Promise.all([
        sb.from("edit_requests").select("id", { count: "exact", head: true }).eq("status", "pending"),
        sb.from("contracts").select("id", { count: "exact", head: true }).eq("approval_status", "pending").eq("status", "signed"),
      ]);
      setPendingEdits((edits.error ? 0 : edits.count ?? 0) + (contracts.error ? 0 : contracts.count ?? 0));
    };
    void count();
    const ch = sb
      .channel("edit-requests-badge")
      .on("postgres_changes", { event: "*", schema: "public", table: "edit_requests" }, () => void count())
      .on("postgres_changes", { event: "*", schema: "public", table: "contracts" }, () => void count())
      .subscribe();
    return () => {
      void sb.removeChannel(ch);
    };
  }, [state, ctx?.supabase, pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    try {
      const supabase = getBrowserSupabase();
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) {
        router.replace("/admin/login");
        return;
      }
      const me = await fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
      if (!me.ok) throw new Error(`HTTP ${me.status}`);
      const access = ((await me.json()) as { access: Access | null }).access;
      const base = { supabase, email: u.user.email ?? "" };
      if (!access) {
        setCtx({
          ...base,
          settings: null as unknown as AppSettings,
          reloadSettings: async () => {},
          access: { is_super: false, permissions: [], gender_scope: null },
          can: () => false,
        });
        setState("denied");
        return;
      }
      const fetchSettings = async () => {
        const { data, error } = await supabase.from("app_settings").select("*").eq("id", 1).single();
        if (error) throw error;
        return data as AppSettings;
      };
      const settings = await fetchSettings();
      const reloadSettings = async () => {
        const s = await fetchSettings();
        setCtx((c) => (c ? { ...c, settings: s } : c));
      };
      setCtx({ ...base, settings, reloadSettings, access, can: (need) => hasPermission(access, need) });
      setState("ready");
      // فحص أن تحديثات قاعدة البيانات (migrations) مطبّقة، لعرض رسالة واضحة بدلاً من أخطاء متفرقة
      if (access.is_super) void (async () => {
        const checks: Array<[string, PromiseLike<{ error: { message: string } | null }>]> = [
          ["002_email_signature.sql", supabase.from("contracts").select("email").limit(1)],
          ["003_logo.sql", supabase.from("app_settings").select("logo_path").limit(1)],
          ["005_edit_requests.sql", supabase.from("edit_requests").select("id").limit(1)],
          ["006_address_approval.sql", supabase.from("contracts").select("approval_status,national_address").limit(1)],
        ];
        const missing: string[] = [];
        for (const [file, q] of checks) {
          const { error } = await q;
          if (error && /does not exist|schema cache/i.test(error.message)) missing.push(file);
        }
        setSchemaIssues(missing);
      })();
    } catch (e) {
      setError((e as Error).message);
      setState("error");
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const logout = async () => {
    await getBrowserSupabase().auth.signOut();
    router.replace("/admin/login");
    router.refresh();
  };

  if (state === "loading") {
    return (
      <div className="flex min-h-dvh items-center justify-center gap-2 text-gray-500">
        <Loader2 className="size-5 animate-spin" /> جارٍ التحميل…
      </div>
    );
  }
  if (state === "error" || state === "denied") {
    return (
      <div className="flex min-h-dvh items-center justify-center p-4">
        <div className="card max-w-md p-6 text-center">
          <ShieldAlert className="mx-auto size-10 text-red-500" />
          <h1 className="mt-3 text-lg font-bold">{state === "denied" ? "ليس لديك صلاحية الوصول" : "تعذر تحميل لوحة التحكم"}</h1>
          <p className="mt-2 text-sm text-gray-500">
            {state === "denied"
              ? `الحساب ${ctx?.email ?? ""} موقوف أو محذوف. يمكن لمدير المنصة تفعيله من صفحة المستخدمين.`
              : error}
          </p>
          <button className="btn-outline mt-5" onClick={logout}>
            <LogOut className="size-4" /> تسجيل الخروج
          </button>
        </div>
      </div>
    );
  }

  const isActive = (href: string) => (href === "/admin" ? pathname === "/admin" : pathname.startsWith(href));

  const access = ctx!.access;
  const nav = NAV.filter((n) => access.is_super || (n.need !== "super" && hasPermission(access, n.need)));
  const allowed = pageAllowed(access, pathname);

  return (
    <Ctx.Provider value={ctx}>
      <div className="min-h-dvh lg:flex">
        {/* الشريط الجانبي (سطح المكتب) */}
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col bg-brand-900 text-white lg:flex print:hidden">
          <div className="flex items-center gap-3 border-b border-white/10 px-5 py-5">
            <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={logoUrl(ctx!.settings)} alt="الشعار" className="max-h-full max-w-full object-contain" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-bold">{ctx!.settings.org_name}</p>
              <p className="text-xs text-white/60">الموارد البشرية · {ctx!.settings.contract_year}
                {access.gender_scope && (access.gender_scope === "male" ? " · الرجال فقط" : " · النساء فقط")}</p>
            </div>
          </div>
          <nav className="flex-1 space-y-1 p-3">
            {nav.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                className={cn(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition",
                  isActive(href) ? "bg-white/15 text-white" : "text-white/70 hover:bg-white/5 hover:text-white",
                )}
              >
                <Icon className="size-5" />
                <span className="flex-1">{label}</span>
                {href === "/admin/requests" && pendingEdits > 0 && (
                  <span className="rounded-full bg-gold-500 px-2 py-0.5 text-[11px] font-bold text-white">{pendingEdits}</span>
                )}
              </Link>
            ))}
            <a
              href="/sign"
              target="_blank"
              className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-gold-300 hover:bg-white/5"
            >
              <ExternalLink className="size-5" /> صفحة التوقيع
            </a>
          </nav>
          <div className="border-t border-white/10 p-3">
            <p className="truncate px-3 pb-2 text-xs text-white/50" dir="ltr">
              {ctx!.email}
            </p>
            <button
              onClick={() => setPwOpen(true)}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-white/70 hover:bg-white/5"
            >
              <KeyRound className="size-5" /> تغيير كلمة المرور
            </button>
            <button onClick={logout} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-white/70 hover:bg-white/5">
              <LogOut className="size-5" /> تسجيل الخروج
            </button>
          </div>
        </aside>

        {/* الشريط العلوي (الجوال) */}
        <header className="sticky top-0 z-30 flex items-center justify-between bg-brand-900 px-4 py-3 text-white lg:hidden print:hidden">
          <div className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoUrl(ctx!.settings)} alt="الشعار" className="size-8 rounded-md bg-white object-contain p-0.5" />
            <span className="font-bold">{ctx!.settings.org_name}</span>
          </div>
          <div className="flex">
            <button onClick={() => setPwOpen(true)} className="rounded-lg p-2 text-white/70 hover:bg-white/10" aria-label="تغيير كلمة المرور">
              <KeyRound className="size-5" />
            </button>
            <button onClick={logout} className="rounded-lg p-2 text-white/70 hover:bg-white/10" aria-label="تسجيل الخروج">
              <LogOut className="size-5" />
            </button>
          </div>
        </header>

        <main className="min-w-0 flex-1 px-3 py-4 pb-24 sm:px-6 lg:py-8 lg:pb-8">
          {schemaIssues.length > 0 && (
            <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-bold">قاعدة البيانات تحتاج تحديثاً</p>
              <p className="mt-1 leading-6">
                بعض الأقسام لن تعمل حتى تشغّل الملفات التالية بالترتيب في Supabase ← SQL Editor:{" "}
                <b dir="ltr">{schemaIssues.join(" ، ")}</b> (من مجلد supabase/migrations في المستودع).
              </p>
            </div>
          )}
          {allowed ? children : <NoAccess first={nav[0]} />}
        </main>
        {pwOpen && <MyPasswordModal onClose={() => setPwOpen(false)} />}
        <Toaster />
        <ConfirmHost />

        {/* شريط التنقل السفلي (الجوال) */}
        <nav
          className="fixed inset-x-0 bottom-0 z-30 grid border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden"
          style={{ gridTemplateColumns: `repeat(${Math.max(1, nav.length)}, minmax(0, 1fr))` }}
        >
          {nav.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex flex-col items-center gap-0.5 py-2 text-[10px] font-medium",
                isActive(href) ? "text-brand-700" : "text-gray-500",
              )}
            >
              <span className="relative">
                <Icon className="size-5" />
                {href === "/admin/requests" && pendingEdits > 0 && (
                  <span className="absolute -right-2 -top-1.5 rounded-full bg-gold-500 px-1 text-[9px] font-bold leading-4 text-white">{pendingEdits}</span>
                )}
              </span>
              {href === "/admin/requests" ? "الطلبات" : href === "/admin/roles" ? "الوظائف" : href === "/admin/license" ? "الرخصة" : label}
            </Link>
          ))}
        </nav>
      </div>
    </Ctx.Provider>
  );
}

/** صفحة لا يملك المستخدم صلاحيتها: يُنقل إلى أول صفحة متاحة له إن دخل من الرئيسية */
function NoAccess({ first }: { first?: { href: string; label: string } }) {
  const router = useRouter();
  const pathname = usePathname();
  const redirect = pathname === "/admin" && first;
  useEffect(() => {
    if (redirect) router.replace(redirect.href);
  }, [redirect, router]);
  if (redirect) return null;
  return (
    <div className="card mx-auto mt-10 max-w-md p-6 text-center">
      <ShieldAlert className="mx-auto size-10 text-amber-500" />
      <h1 className="mt-3 text-lg font-bold">ليس لديك صلاحية لهذه الصفحة</h1>
      <p className="mt-2 text-sm text-gray-500">يمكن لمدير المنصة منحك الصلاحية من صفحة المستخدمين.</p>
      {first && (
        <Link href={first.href} className="btn-outline mt-5">
          الانتقال إلى {first.label}
        </Link>
      )}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-gray-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
