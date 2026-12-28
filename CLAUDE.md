@AGENTS.md

<!-- BEGIN:animejs-standard -->
## الأنيميشن: Anime.js

- محرك الأنيميشن التفاعلي في هذا المشروع هو `animejs` (الإصدار 5). لا تُضف مكتبة أنيميشن أخرى. تأثيرات hover والانتقالات البسيطة تبقى CSS/Tailwind.
- الدوال في `src/lib/animations.ts` والمكوّن في `src/components/AnimeScope.tsx`. استخدمهما بدل كتابة أنيميشن من الصفر.
- لا تستورد `animejs` ولا `animations.ts` في Server Component؛ في ملفات `"use client"` فقط.
- شغّل الحركة عبر `<AnimeScope>` لأنه يتولى التنظيف (`revert`). سجّل مستمعاتك ومؤقتاتك في `ctx.onCleanup`.
- لا تمرّر `setup` من Server Component؛ استخدم هناك السمات `data-anime`.
- RTL: استخدم `from-start` و`from-end` و`inline` بدل قيم `x` ثابتة. لا تحرّك النص العربي حرفاً حرفاً.
- لا تطبّق حركة دخول على أكبر عنصر في أول شاشة. ومع الحركات الأفقية أضف `overflow-x-clip` للقسم الحاوي.
- السحب يحتاج بديلاً بلا سحب متى كان وظيفة أساسية.

| النمط | الدالة | السمة الجاهزة |
|---|---|---|
| عناصر متتالية بحركات مختلفة | `staggerIn` | `data-anime="stagger"` على الحاوية |
| رسم SVG والإظهار مع التمرير | `drawOnScroll`، `revealOnScroll` | `data-anime="draw"`، `data-anime="reveal"` |
| السحب والإفلات | `makeDraggable` | `data-anime="drag"` |

قبل إنهاء أي عمل: شغّل `npm run build` وتأكد من الحركة في المتصفح.
<!-- END:animejs-standard -->
