-- ختم الجمعية: يُحفظ مع بيانات الموقّع ويُطبع بجانب توقيعها عند اعتماد العقد
alter table association_signatory add column if not exists stamp_path text;
alter table contracts add column if not exists assoc_stamp_path text;
