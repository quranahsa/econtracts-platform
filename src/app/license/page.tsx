import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Loader2 } from "lucide-react";
import LicenseForm from "@/components/license/LicenseForm";
import { loadSettings, logoUrl } from "@/lib/server-data";

export const metadata: Metadata = { title: "التقديم على الرخصة المهنية" };

async function Form() {
  await connection();
  const s = await loadSettings();
  return (
    <LicenseForm
      orgName={s.org_name}
      logo={logoUrl(s)}
      materialsUrl={/^https:\/\//i.test(s.license_materials_url ?? "") ? s.license_materials_url! : null}
      strictId={s.strict_id_validation}
      countryCode={s.default_country_code}
      men={s.contact_men}
      women={s.contact_women}
    />
  );
}

export default function LicensePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center gap-2 text-gray-500">
          <Loader2 className="size-5 animate-spin" /> جارٍ التحميل…
        </div>
      }
    >
      <Form />
    </Suspense>
  );
}
