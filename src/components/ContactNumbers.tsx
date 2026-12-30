import { Phone } from "lucide-react";
import { WhatsAppIcon } from "@/components/WhatsAppIcon";
import { cn, contactTelHref, contactWhatsAppHref } from "@/lib/utils";

/** رقما التواصل (الرجال / النساء) — لا يظهر الرقم غير المُدخل، ولا القسم كله إن كانا فارغين */
export default function ContactNumbers({
  men,
  women,
  dark,
  className,
}: {
  men?: string | null;
  women?: string | null;
  /** للخلفية الداكنة في الصفحة الرئيسية */
  dark?: boolean;
  className?: string;
}) {
  const items = [
    { label: "تواصل الرجال", number: men?.trim() },
    { label: "تواصل النساء", number: women?.trim() },
  ].filter((x): x is { label: string; number: string } => Boolean(x.number));
  if (!items.length) return null;

  return (
    <section aria-label="أرقام التواصل" className={className}>
      <p className={cn("mb-2 text-sm font-semibold", dark ? "text-white/80" : "text-gray-700")}>للاستفسار والمساعدة</p>
      <div className={cn("grid gap-3", items.length > 1 && "sm:grid-cols-2")}>
        {items.map(({ label, number }) => {
          const whatsapp = contactWhatsAppHref(number);
          return (
            <div
              key={label}
              className={cn("rounded-2xl p-4 ring-1", dark ? "bg-white/10 ring-white/20" : "bg-white shadow-sm ring-gray-200")}
            >
              <p className={cn("text-xs", dark ? "text-white/70" : "text-gray-500")}>{label}</p>
              <bdi dir="ltr" className={cn("mt-0.5 block text-right font-bold tracking-wider", dark ? "text-white" : "text-gray-900")}>
                {number}
              </bdi>
              <div className={cn("mt-3 grid gap-2", whatsapp && "grid-cols-2")}>
                <a href={contactTelHref(number)} aria-label={`اتصال — ${label}`} className={cn(dark ? "btn-gold" : "btn-primary", "px-3 py-2.5")}>
                  <Phone className="size-4 shrink-0" /> اتصال
                </a>
                {whatsapp && (
                  <a
                    href={whatsapp}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`واتساب — ${label}`}
                    className="btn-whatsapp px-3 py-2.5"
                  >
                    <WhatsAppIcon className="size-4 shrink-0" /> واتساب
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
