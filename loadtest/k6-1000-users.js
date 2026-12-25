/**
 * اختبار حمل: 1000 مستخدم وهمي في الوقت نفسه على صفحة التوقيع (+ مشرفون يتابعون اللوحة)
 *
 * التشغيل (بعد تثبيت k6 من https://k6.io):
 *   k6 run -e BASE_URL=https://staging.example.com loadtest/k6-1000-users.js
 *
 * متغيرات اختيارية:
 *   VUS=1000            عدد المستخدمين المتزامنين
 *   RAMP=2m HOLD=3m     مدة الصعود ومدة الثبات على الذروة
 *   ID_START=1000000001 ID_COUNT=5000   نطاق أرقام هوية موظفين موجودين (للبحث)
 *   SIGN_RATIO=0        نسبة من يكمل التوقيع فعلاً (ينشئ عقوداً حقيقية!) — لا ترفعها إلا على نسخة اختبار
 *   ADMIN_EMAIL / ADMIN_PASSWORD  لتشغيل 5 مشرفين يتابعون لوحة المتابعة أثناء الاختبار
 *
 * ⚠️ لا تشغّله على الموقع الحقيقي وقت الدوام: 1000 مستخدم حقيقي = ضغط حقيقي على قاعدة البيانات وبوابة واتساب.
 */
import http from "k6/http";
import { check, group, sleep } from "k6";
import { Trend, Rate } from "k6/metrics";

const BASE = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const VUS = Number(__ENV.VUS || 1000);
const ID_START = Number(__ENV.ID_START || 1000000001);
const ID_COUNT = Number(__ENV.ID_COUNT || 5000);
const SIGN_RATIO = Number(__ENV.SIGN_RATIO || 0);

const lookupTime = new Trend("t_lookup", true);
const templateTime = new Trend("t_template", true);
const prepareTime = new Trend("t_prepare", true);
const uploadTime = new Trend("t_upload", true);
const completeTime = new Trend("t_complete", true);
const signOk = new Rate("sign_success");

export const options = {
  scenarios: {
    employees: {
      executor: "ramping-vus",
      exec: "employee",
      startVUs: 0,
      stages: [
        { duration: __ENV.RAMP || "2m", target: VUS },
        { duration: __ENV.HOLD || "3m", target: VUS },
        { duration: "20s", target: 0 },
      ],
      gracefulRampDown: "30s",
    },
    ...(__ENV.ADMIN_EMAIL
      ? { admins: { executor: "constant-vus", exec: "admin", vus: 5, duration: __ENV.ADMIN_DURATION || "5m" } }
      : {}),
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
    t_lookup: ["p(95)<1000"],
  },
};

const JSON_H = { headers: { "Content-Type": "application/json" } };
// أحجام قريبة من العقد الحقيقي (PDF من html2canvas + صورة JPG)؛ غيّرها بـ PDF_KB و JPG_KB
const fakePdf = "%PDF-1.4\n" + "x".repeat(Number(__ENV.PDF_KB || 1200) * 1024);
const fakeJpg = "y".repeat(Number(__ENV.JPG_KB || 600) * 1024);
const fakePng = "z".repeat(15 * 1024);

export function employee() {
  const nid = String(ID_START + Math.floor(Math.random() * ID_COUNT));
  group("open sign page", () => {
    const r = http.get(`${BASE}/sign`, { tags: { name: "GET /sign" } });
    check(r, { "sign page 200": (x) => x.status === 200 });
    const c = http.get(`${BASE}/api/sign/config`, { tags: { name: "config" } });
    check(c, { "config 200": (x) => x.status === 200 });
  });
  sleep(1 + Math.random() * 2); // يكتب رقم الهوية

  const l = http.post(`${BASE}/api/sign/lookup`, JSON.stringify({ national_id: nid }), { ...JSON_H, tags: { name: "lookup" } });
  lookupTime.add(l.timings.duration);
  if (!check(l, { "lookup 200": (x) => x.status === 200 })) return;
  const body = l.json();
  if (!body.found || body.already_signed || !body.employee.role_id) return sleep(2);

  const t = http.post(`${BASE}/api/sign/template`, JSON.stringify({ role_id: body.employee.role_id }), { ...JSON_H, tags: { name: "template" } });
  templateTime.add(t.timings.duration);
  if (!check(t, { "template 200": (x) => x.status === 200 })) return;
  sleep(3 + Math.random() * 5); // يقرأ العقد ويوقّع

  if (Math.random() >= SIGN_RATIO) return;
  const p = http.post(
    `${BASE}/api/sign/prepare`,
    JSON.stringify({
      national_id: nid,
      full_name: body.employee.full_name,
      phone: "05" + nid.slice(-8),
      email: `e${nid}@example.com`,
      national_address: "RRRD" + nid.slice(-4),
      role_id: body.employee.role_id,
      template_version: t.json().template.updated_at,
    }),
    { ...JSON_H, tags: { name: "prepare" }, responseCallback: http.expectedStatuses(200, 409) },
  );
  prepareTime.add(p.timings.duration);
  if (p.status === 409) return; // وقّع مسبقاً (أو تغيّر القالب)
  if (!check(p, { "prepare 200": (x) => x.status === 200 })) return signOk.add(false);
  const prep = p.json();
  for (const [k, data, type] of [["pdf", fakePdf, "application/pdf"], ["image", fakeJpg, "image/jpeg"], ["signature", fakePng, "image/png"]]) {
    const u = http.put(`${BASE}/api/storage/object?t=${encodeURIComponent(prep.uploads[k].token)}`, data, {
      headers: { "Content-Type": type },
      tags: { name: "upload" },
    });
    uploadTime.add(u.timings.duration);
    if (!check(u, { "upload 200": (x) => x.status === 200 })) return signOk.add(false);
  }
  const c = http.post(`${BASE}/api/sign/complete`, JSON.stringify({ contract_id: prep.contract_id, secret: prep.secret }), {
    ...JSON_H,
    tags: { name: "complete" },
  });
  completeTime.add(c.timings.duration);
  signOk.add(check(c, { "complete 200": (x) => x.status === 200 }));
}

let adminCookie = "";
export function admin() {
  // كوكي الجلسة Secure، فنمرّره يدوياً (يعمل على http المحلي أيضاً)
  if (!adminCookie) {
    const lr = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email: __ENV.ADMIN_EMAIL, password: __ENV.ADMIN_PASSWORD }), JSON_H);
    const c = lr.cookies.ec_session && lr.cookies.ec_session[0];
    if (!c) return sleep(5);
    adminCookie = `ec_session=${c.value}`;
  }
  const params = (name) => ({ headers: { Cookie: adminCookie }, tags: { name } });
  const r = http.get(`${BASE}/api/admin/tracking?page=${1 + Math.floor(Math.random() * 20)}&status=all&role=all&q=`, params("admin tracking"));
  check(r, { "tracking 200": (x) => x.status === 200 });
  for (let i = 0; i < 3; i++) {
    http.get(`${BASE}/api/admin/changes?t=contracts,employees`, params("admin changes"));
    sleep(5);
  }
}
