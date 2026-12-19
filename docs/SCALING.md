# التشغيل تحت الضغط: الإعدادات والمراقبة والنسخ الاحتياطي

## متغيرات البيئة الجديدة (كلها اختيارية)

| المتغير | الافتراضي | الغرض |
|---|---|---|
| `SENTRY_DSN` | — | رابط مشروع Sentry لاستقبال أخطاء الخادم والمتصفح. بدونه لا يُرسل شيء. |
| `SENTRY_ENVIRONMENT` | `production` | اسم البيئة في Sentry |
| `DATABASE_POOL_MAX` | `20` | أقصى اتصالات قاعدة بيانات لكل نسخة من التطبيق (اجعل المجموع أقل من حد قاعدة البيانات) |
| `DATABASE_STATEMENT_TIMEOUT_MS` | `15000` | إلغاء أي استعلام أبطأ من هذا |
| `DATABASE_CONNECT_TIMEOUT_MS` | `10000` | أقصى انتظار لاتصال متاح |
| `S3_DIRECT_UPLOADS` | `false` | `true`: ملفات العقد تُرفع من الجوال إلى الـ Bucket مباشرة (يتطلب CORS، انظر أدناه) |
| `S3_DIRECT_DOWNLOADS` | `false` | `true`: التنزيل يتم من الـ Bucket/CDN مباشرة بدل المرور بالخادم |
| `S3_PUBLIC_URL` | — | رابط الـ CDN للـ Bucket (مثل `https://storage-econtracts.cranl.net`) لاستخدامه في روابط التنزيل المباشر |
| `JOBS_WORKER` | `true` | `false` لإيقاف عامل المهام في نسخة معينة |
| `JOBS_CONCURRENCY` | `4` | عدد المهام المتوازية (رسائل واتساب) |
| `WHATSAPP_BULK_SPACING_S` | `1` | الفاصل بين رسائل التذكير الجماعي |
| `BACKUPS_ENABLED` | `true` | النسخ الاحتياطي اليومي |
| `BACKUP_HOUR` | `3` | ساعة النسخ بتوقيت الرياض |
| `BACKUP_RETENTION_DAYS` | `14` | مدة الاحتفاظ بالنسخ |
| `LOG_RETENTION_DAYS` | `180` | مدة الاحتفاظ بسجل رسائل واتساب |
| `CACHE_MAX_MB` | `64` | حجم ذاكرة الصور المؤقتة في الخادم |

## CORS للـ Bucket (لتفعيل الرفع والتنزيل المباشر)
اسمح من نطاق المنصة بـ `PUT` و `GET` و `HEAD` وبكل الترويسات (`*`). ثم فعّل `S3_DIRECT_UPLOADS=true` و `S3_DIRECT_DOWNLOADS=true`.
إن فشل الرفع المباشر لأي سبب، يعود التطبيق تلقائياً للرفع عبر الخادم.

## Health check
- `GET /api/health` يعيد 200 مع حالة قاعدة البيانات والتخزين وطابور المهام وبوابة واتساب، و503 إن توقفت قاعدة البيانات.
- `GET /api/health?live=1` فحص خفيف (هل الخادم حي؟)، يستخدمه HEALTHCHECK في Dockerfile.
- أضف الرابط الأول في UptimeRobot أو Better Stack (مجاناً) لتصلك رسالة عند التوقف.

## النسخ الاحتياطي واستعادته
- نسخة كاملة (pg_dump) كل يوم الساعة 3 فجراً بتوقيت الرياض، تُحفظ في الـ Bucket تحت `backups/db/`، ويُحذف ما هو أقدم من 14 يوماً.
- من **الإعدادات ← النسخ الاحتياطية** تنزّل أي نسخة أو تشغّل نسخة الآن.

### تجربة الاستعادة (على قاعدة اختبار، لا على قاعدة الإنتاج)
1. أنشئ قاعدة PostgreSQL فارغة للاختبار (من CranL أو على جهازك: `createdb econtracts_restore_test`).
2. نزّل آخر ملف `.dump` من صفحة الإعدادات.
3. شغّل:
   ```bash
   pg_restore --no-owner --no-privileges -d "postgres://USER:PASS@HOST:5432/econtracts_restore_test" econtracts-XXXX.dump
   ```
4. تحقق من الأعداد:
   ```bash
   psql "postgres://...restore_test" -c "select (select count(*) from employees) employees, (select count(*) from contracts) contracts"
   ```
   وقارنها بالأعداد في ملف `.json.gz` المرافق للنسخة.
5. لتجربة التطبيق على النسخة المستعادة: شغّل نسخة من التطبيق بـ `DATABASE_URL` يشير لقاعدة الاختبار.

ملاحظة: ملفات العقود (PDF والصور) في الـ Bucket وليست داخل النسخة؛ فعّل النسخ أو الإصدارات (Versioning) للـ Bucket من لوحة CranL إن توفر.

## اختبار الحمل
```bash
k6 run -e BASE_URL=https://نسخة-اختبار loadtest/k6-1000-users.js
```
التفاصيل والمتغيرات في رأس الملف. لا تشغّله على الموقع الحقيقي وقت الدوام، ولا ترفع `SIGN_RATIO` إلا على نسخة اختبار.
