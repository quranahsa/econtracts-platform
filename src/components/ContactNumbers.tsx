import { Phone } from "lucide-react";
import { cn, contactTelHref } from "@/lib/utils";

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
        {items.map(({ label, number }) => (
          <a
            key={label}
            href={contactTelHref(number)}
            className={cn(
              "flex items-center gap-3 rounded-2xl p-4 ring-1 transition",
              dark ? "bg-white/10 ring-white/20 hover:bg-white/15" : "bg-white shadow-sm ring-gray-200 hover:ring-brand-600",
            )}
          >
            <Phone className={cn("size-5 shrink-0", dark ? "text-gold-300" : "text-brand-600")} />
            <span className="min-w-0">
              <span className={cn("block text-xs", dark ? "text-white/70" : "text-gray-500")}>{label}</span>
              <bdi dir="ltr" className={cn("block font-bold tracking-wider", dark ? "text-white" : "text-gray-900")}>
                {number}
              </bdi>
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}
