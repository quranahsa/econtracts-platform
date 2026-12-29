-- 007: رقما التواصل (الرجال / النساء) في صفحة التوقيع والصفحة الرئيسية
-- على CranL يُطبَّق تلقائياً من src/lib/db/schema.sql — هذا الملف لمن يستخدم Supabase فقط
alter table public.app_settings add column if not exists contact_men text;
alter table public.app_settings add column if not exists contact_women text;

notify pgrst, 'reload schema';
