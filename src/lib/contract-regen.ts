"use client";
/**
 * إعادة توليد ملف العقد الموقّع بعد تصحيح بيانات الموظف:
 * يُستخدم نفس القالب (بشرط عدم تغيّره منذ التوقيع) ونفس صورة التوقيع وتاريخ التوقيع الأصلي.
 */
import { appendApprovalPage, pagesToImage, pagesToPdf, releasePages, renderContractPages, type AssociationInfo } from "./contract-engine";
import type { AssociationSignatory, Letterhead, PublicTemplate } from "./types";
import { buildContractVars, displayPhone, formatGregorian } from "./utils";

export interface RegenInput {
  template: PublicTemplate;
  signatureDataUrl: string;
  signedAt: string;
  year: number;
  roleName: string;
  orgName: string;
  countryCode: string;
  data: { full_name: string; national_id: string; phone: string; email: string | null; national_address?: string | null };
  association?: AssociationInfo | null;
}

export async function regenerateContractFiles(i: RegenInput): Promise<{ pdf: Blob; image: Blob }> {
  const date = new Date(i.signedAt);
  const vars = buildContractVars({
    name: i.data.full_name,
    nationalId: i.data.national_id,
    phone: i.data.phone,
    email: i.data.email ?? "",
    nationalAddress: i.data.national_address ?? "",
    role: i.roleName,
    year: i.year,
    orgName: i.orgName,
    countryCode: i.countryCode,
    date,
  });
  const pages = await renderContractPages({
    template: i.template,
    vars,
    employee: {
      name: i.data.full_name,
      nationalId: i.data.national_id,
      phone: displayPhone(i.data.phone, i.countryCode),
      email: i.data.email ?? "",
      nationalAddress: i.data.national_address ?? "",
      role: i.roleName,
      date: formatGregorian(date),
    },
    signatureDataUrl: i.signatureDataUrl,
    association: i.association,
    scale: 2.4,
  });
  const pdf = await pagesToPdf(pages, `عقد ${i.data.full_name}`);
  const image = await pagesToImage(pages);
  releasePages(pages);
  return { pdf, image };
}

export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
}

export interface RegenPayloadClient {
  template: PublicTemplate;
  signature_data_url: string;
  signed_at: string;
  year: number;
  role_name: string;
  national_id: string;
  national_address?: string | null;
  /** عقد سبق أن وقّعته الجمعية: يُعاد توقيعها كما هو */
  association?: (AssociationSignatory & { signed_at: string }) | null;
  uploads: Record<"pdf" | "image", { path: string; token: string }>;
  bucket: string;
}

/** يولّد ملف العقد المحدّث ويرفعه فوق الملف السابق (روابط رفع موقعة من الخادم) */
export async function regenerateAndUpload(
  regen: RegenPayloadClient,
  data: { full_name: string; phone: string; email: string | null },
  orgName: string,
  countryCode: string,
): Promise<void> {
  const { pdf, image } = await regenerateContractFiles({
    template: regen.template,
    signatureDataUrl: regen.signature_data_url,
    signedAt: regen.signed_at,
    year: regen.year,
    roleName: regen.role_name,
    orgName,
    countryCode,
    data: { ...data, national_id: regen.national_id, national_address: regen.national_address },
    association: regen.association
      ? {
          orgName,
          name: regen.association.name,
          title: regen.association.title,
          date: formatGregorian(new Date(regen.association.signed_at)),
          signatureDataUrl: regen.association.signature_data_url,
          stampDataUrl: regen.association.stamp_data_url,
        }
      : null,
  });
  await uploadContractFiles(regen.bucket, regen.uploads, { pdf, image });
}

/** رفع ملفي العقد (PDF وصورة) بروابط رفع موقعة من الخادم */
export async function uploadContractFiles(
  bucket: string,
  uploads: RegenPayloadClient["uploads"],
  { pdf, image }: { pdf: Blob; image: Blob },
): Promise<void> {
  const { getBrowserSupabase } = await import("./supabase/client");
  const store = getBrowserSupabase().storage.from(bucket);
  for (const [k, blob, type] of [
    ["pdf", pdf, "application/pdf"],
    ["image", image, "image/jpeg"],
  ] as const) {
    const u = uploads[k];
    const { error } = await store.uploadToSignedUrl(u.path, u.token, blob, { contentType: type, upsert: true });
    if (error) throw new Error("تعذر رفع ملف العقد المحدّث");
  }
}

/** ما يعيده الخادم لإصدار العقد بتوقيع الجمعية */
export interface AssociationPrepare {
  key: string;
  version: string;
  bucket: string;
  uploads: Record<"pdf" | "image", { path: string; token: string }>;
  /** null: تغيّر القالب بعد توقيع الموظف، فتُضاف صفحة اعتماد إلى الملف الأصلي */
  template: PublicTemplate | null;
  signature_data_url: string | null;
  original: { pdf: string; image: string } | null;
  logo_url: string;
  /** كليشة العقد الموقّع، لصفحة الاعتماد */
  letterhead: Letterhead | null;
  contract: {
    full_name: string;
    national_id: string;
    phone: string;
    email: string | null;
    national_address: string | null;
    role_name: string;
    year: number;
    signed_at: string;
  };
}

export async function buildAssociationFiles(
  p: AssociationPrepare,
  signatory: AssociationSignatory,
  signedAt: Date,
  orgName: string,
  countryCode: string,
): Promise<{ pdf: Blob; image: Blob }> {
  const c = p.contract;
  const association: AssociationInfo = {
    orgName,
    name: signatory.name,
    title: signatory.title,
    date: formatGregorian(signedAt),
    signatureDataUrl: signatory.signature_data_url,
    stampDataUrl: signatory.stamp_data_url,
  };
  if (p.template && p.signature_data_url) {
    return regenerateContractFiles({
      template: p.template,
      signatureDataUrl: p.signature_data_url,
      signedAt: c.signed_at,
      year: c.year,
      roleName: c.role_name,
      orgName,
      countryCode,
      data: c,
      association,
    });
  }
  if (!p.original) throw new Error("تعذر قراءة ملف العقد");
  const get = async (url: string) => {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error("تعذر تحميل ملف العقد الأصلي");
    return r.blob();
  };
  const [pdf, image] = await Promise.all([get(p.original.pdf), get(p.original.image)]);
  return appendApprovalPage(
    { pdf, image },
    association,
    { name: c.full_name, nationalId: c.national_id, role: c.role_name, year: c.year, signedDate: formatGregorian(new Date(c.signed_at)) },
    p.logo_url,
    p.letterhead,
  );
}
