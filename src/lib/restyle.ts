import "server-only";
import { query } from "@/lib/db/sql";
import { sha256 } from "./server-data";
import { templateLetterhead } from "./template-public";
import { LAYOUT, type AppSettings, type ContractTemplate, type Letterhead, type Representative, type RestyledLook, type TemplateSnapshot } from "./types";
import type { Gender } from "./utils";

/**
 * تحديث شكل العقود الموقّعة إلى الشكل الحالي (الكليشة والهوامش والخط والخاتمة).
 * النص يبقى نصّ ما وقّعه الموظف، ومعه قيم متغيراته وتوقيعه وتاريخه.
 */

export interface RestyleRow {
  id: string;
  employee_id: string;
  template_id: string | null;
  full_name: string;
  national_id: string;
  phone: string;
  email: string | null;
  national_address: string | null;
  role_name: string;
  contract_year: number;
  signed_at: string;
  approval_status: string;
  pdf_path: string;
  image_path: string;
  signature_path: string | null;
  signed_pdf_path: string | null;
  assoc_name: string | null;
  assoc_title: string | null;
  assoc_signature_path: string | null;
  assoc_stamp_path: string | null;
  assoc_signed_at: string | null;
  /** اللقطة دون النصوص (تُقرأ النصوص مرة لكل نص مختلف) */
  snap: TemplateSnapshot | null;
  body_md5: string | null;
}

export interface RestyleTarget {
  row: RestyleRow;
  look: RestyledLook;
  /** نص القالب الحالي يختلف عمّا وقّعه الموظف: يتحدث الشكل ويبقى النص الموقّع */
  textChanged: boolean;
}

const COLUMNS = `c.id, c.employee_id, c.template_id, c.full_name, c.national_id, c.phone, c.email, c.national_address, c.role_name,
  c.contract_year, c.signed_at, c.approval_status, c.pdf_path, c.image_path, c.signature_path, c.signed_pdf_path,
  c.assoc_name, c.assoc_title, c.assoc_signature_path, c.assoc_stamp_path, c.assoc_signed_at,
  (c.template_snapshot - 'body_html') #- '{restyled,body_html}' as snap,
  md5(c.template_snapshot->>'body_html') as body_md5`;

const ENTITIES: Record<string, string> = { "&nbsp;": "", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

/**
 * ما يُقرأ من النص دون تنسيقه: الكلمات، وبنية القوائم (منها أرقام البنود)، والجداول والصور والنص المشطوب.
 * نصّان بنفس المفتاح لا يختلفان إلا في الشكل.
 */
export function textKey(html: string): string {
  return (html ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(\/?)([a-z][a-z0-9]*)([^>]*)>/gi, (_, close: string, tag: string, attrs: string) => {
      const t = tag.toLowerCase();
      const hidden = /display\s*:\s*none|visibility\s*:\s*hidden|line-through/i.test(attrs) ? "\u0001hidden" : "";
      if (["ol", "ul", "li", "td", "th", "tr", "s", "del", "strike", "sup", "sub"].includes(t)) {
        const start = t === "ol" ? (/\bstart\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] ?? "") : "";
        return `\u0001${close}${t}${start}\u0002${hidden}`;
      }
      if (t === "img") return `\u0001img${/\bsrc\s*=\s*["']([^"']*)/i.exec(attrs)?.[1] ?? ""}\u0002`;
      return hidden;
    })
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e])
    .replace(/[\s\u00a0\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, "");
}

const lhKey = (l: Letterhead | null | undefined) => (l ? [l.url, l.margins.top, l.margins.right, l.margins.bottom, l.margins.left] : null);

function lookKey(l: Omit<RestyledLook, "key" | "at" | "by">, logo: unknown): string {
  const f = l.format;
  return sha256(
    JSON.stringify([
      l.layout,
      lhKey(l.letterhead),
      [f.margins.top, f.margins.right, f.margins.bottom, f.margins.left],
      f.font_size,
      [f.signature_box.x, f.signature_box.y, f.signature_box.w, f.signature_box.h],
      f.show_employee_block,
      f.signature_placement,
      f.signature_size,
      f.background_path,
      l.representative ? [l.representative.name, l.representative.title] : null,
      l.body_html,
      logo,
    ]),
  );
}

type Settings = AppSettings & { representative: Representative | null };

/** العقود الموقّعة التي يختلف شكلها عن الشكل الحالي، وعدد ما لا يمكن تحديثه (عقود من ملف PDF أو حُذف قالبها) */
export async function restyleTargets(
  settings: Settings,
  opts: { scope?: Gender | null; id?: string } = {},
): Promise<{ targets: RestyleTarget[]; total: number; unsupported: number }> {
  const params: unknown[] = [];
  let where = "c.status = 'signed' and c.pdf_path is not null and c.image_path is not null and c.signed_at is not null";
  if (opts.id) where += ` and c.id = $${params.push(opts.id)}`;
  if (opts.scope) where += ` and exists (select 1 from employees e where e.id = c.employee_id and e.gender = $${params.push(opts.scope)})`;
  const [rows, bodies, templates] = await Promise.all([
    query<RestyleRow>(`select ${COLUMNS} from contracts c where ${where} order by c.contract_year desc, c.folder_name, c.file_name`, params),
    query<{ k: string; body: string }>(
      `select md5(c.template_snapshot->>'body_html') as k, min(c.template_snapshot->>'body_html') as body
         from contracts c where ${where} and c.template_snapshot->>'body_html' is not null group by 1`,
      params,
    ),
    query<ContractTemplate>(`select * from contract_templates`),
  ]);
  const bodyOf = new Map(bodies.map((b) => [b.k, b.body]));
  const templateOf = new Map(templates.map((t) => [t.id, t]));
  const same = new Map<string, boolean>();
  const targets: RestyleTarget[] = [];
  let unsupported = 0;
  for (const row of rows) {
    const t = row.template_id ? templateOf.get(row.template_id) : undefined;
    const signedBody = row.body_md5 ? bodyOf.get(row.body_md5) : undefined;
    if (!t || t.mode !== "editor" || row.snap?.mode !== "editor" || !signedBody || !row.signature_path) {
      unsupported++;
      continue;
    }
    const cmp = `${t.id}:${row.body_md5}`;
    if (!same.has(cmp)) same.set(cmp, textKey(signedBody) === textKey(t.body_html));
    const sameText = same.get(cmp)!;
    const letterhead = templateLetterhead(t, settings);
    const base = {
      layout: LAYOUT,
      letterhead,
      // نفس الكلمات: يؤخذ تنسيقها الجديد (عناوين وعريض)، وإلا فالنص الموقّع كما هو
      body_html: sameText ? t.body_html : signedBody,
      representative: row.snap.representative ?? settings.representative,
      format: {
        margins: t.margins,
        font_size: t.font_size,
        signature_box: t.signature_box,
        show_employee_block: t.show_employee_block,
        signature_placement: t.signature_placement ?? "table",
        signature_size: t.signature_size ?? 90,
        background_path: t.background_path ?? null,
      },
    } satisfies Omit<RestyledLook, "key" | "at" | "by">;
    const key = lookKey(base, letterhead || t.background_path ? null : [settings.logo_on_contract !== false, settings.logo_path]);
    const current = row.snap.restyled
      ? row.snap.restyled.key === key
      : Date.parse(row.snap.updated_at ?? "") === new Date(t.updated_at).getTime() &&
        (row.snap.layout ?? 1) === LAYOUT &&
        JSON.stringify(lhKey(row.snap.letterhead)) === JSON.stringify(lhKey(letterhead));
    if (!current) targets.push({ row, look: { ...base, key, at: "", by: null }, textChanged: !sameText });
  }
  return { targets, total: rows.length, unsupported };
}

/** بصمة العقد وشكله: إن تغيّر أي منهما أثناء التحديث فالملف المُصدَر قديم */
export const restyleVersion = ({ row: r, look }: RestyleTarget) =>
  sha256(
    JSON.stringify([
      r.full_name, r.national_id, r.phone, r.email, r.national_address, new Date(r.signed_at).getTime(), r.approval_status,
      r.pdf_path, r.assoc_signed_at ? new Date(r.assoc_signed_at).getTime() : null, look.key,
    ]),
  );
