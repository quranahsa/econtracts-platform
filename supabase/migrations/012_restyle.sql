-- ملف العقد كما كان قبل تحديث شكله (الكليشة والتنسيق)
alter table contracts add column if not exists signed_pdf_path text;
alter table contracts add column if not exists signed_image_path text;
