import { Suspense } from "react";
import { connection } from "next/server";
import Link from "next/link";
import { FileSignature, GraduationCap, LayoutDashboard, ShieldCheck, Smartphone, Archive } from "lucide-react";
import ContactNumbers from "@/components/ContactNumbers";
import { loadSettings } from "@/lib/server-data";

/** رقما التواصل من الإعدادات — تعذّر قراءتهما لا يوقف الصفحة الرئيسية */
async function HomeContacts() {
  await connection();
  const s = await loadSettings().catch(() => null);
  return <ContactNumbers dark men={s?.contact_men} women={s?.contact_women} className="mt-8" />;
}

export default function Home() {
  return (
    <div className="min-h-dvh bg-gradient-to-bl from-brand-700 via-brand-800 to-brand-900 text-white">
      <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-5 py-10">
        <div className="flex items-center gap-3">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/20">
            <FileSignature className="size-7 text-gold-300" />
          </div>
          <div>
            <p className="text-sm text-white/70">إدارة الموارد البشرية</p>
            <h1 className="text-xl font-bold">منصة توقيع العقود الإلكترونية</h1>
          </div>
        </div>

        <div className="my-auto py-12">
          <h2 className="text-3xl font-bold leading-snug sm:text-4xl">
            وقّع عقدك إلكترونياً
            <span className="block text-gold-300">بخطوات بسيطة ومن جوالك</span>
          </h2>
          <p className="mt-4 max-w-xl text-white/75">
            أدخل بياناتك، اطّلع على عقدك الخاص بوظيفتك، ثم وقّع بإصبعك مباشرة. تصلك نسخة العقد الموقّع فوراً.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Link href="/sign" className="btn-gold px-6 py-3.5 text-base">
              <FileSignature className="size-5" /> ابدأ توقيع العقد
            </Link>
            <Link href="/license" className="btn bg-white px-6 py-3.5 text-base text-brand-800 hover:bg-brand-50">
              <GraduationCap className="size-5" /> التقديم على الرخصة المهنية
            </Link>
            <Link href="/admin" className="btn bg-white/10 px-6 py-3.5 text-base text-white ring-1 ring-white/20 hover:bg-white/15">
              <LayoutDashboard className="size-5" /> لوحة تحكم الموارد البشرية
            </Link>
          </div>
          <Suspense fallback={null}>
            <HomeContacts />
          </Suspense>
        </div>

        <div className="grid gap-3 text-sm sm:grid-cols-3">
          {[
            [Smartphone, "توقيع باللمس", "مصمم للجوال أولاً"],
            [ShieldCheck, "آمن وموثق", "تحقق من الهوية والجوال"],
            [Archive, "أرشفة تلقائية", "تصنيف حسب الوظيفة"],
          ].map(([Icon, t, d]) => {
            const I = Icon as typeof Smartphone;
            return (
              <div key={t as string} className="rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                <I className="size-5 text-gold-300" />
                <p className="mt-2 font-semibold">{t as string}</p>
                <p className="text-white/60">{d as string}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
