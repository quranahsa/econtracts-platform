-- 010: الكليشة العامة خلف كل عقود المحرر
-- على CranL يُطبَّق تلقائياً من src/lib/db/schema.sql — هذا الملف لمن يستخدم Supabase فقط
alter table public.app_settings add column if not exists letterhead_enabled boolean not null default true; -- الكليشة العامة خلف كل عقود المحرر
alter table public.app_settings add column if not exists letterhead_path text;                 -- كليشة مرفوعة (bucket templates)، وإلا المضمّنة public/letterhead-1.jpg
alter table public.app_settings add column if not exists letterhead_margins jsonb;             -- مساحة رأس الكليشة وتذييلها (مم)، null: مساحة المضمّنة

notify pgrst, 'reload schema';
