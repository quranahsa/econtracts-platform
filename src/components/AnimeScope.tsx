"use client";

import { createScope } from "animejs";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isRTL, presets, type AnimeSetup } from "@/lib/animations";

export interface AnimeScopeProps {
  children: ReactNode;
  /**
   * دالة الأنيميشن. تُمرَّر من Client Component فقط.
   * بدونها تعمل السمات الجاهزة data-anime، وهذا ما يصلح داخل Server Component.
   */
  setup?: AnimeSetup;
  /** الافتراضي: يرث اتجاه الصفحة */
  dir?: "rtl" | "ltr";
  /** غيّر قيمته لإعادة التشغيل، مثلاً عند تغيّر عدد العناصر أو اللغة */
  runKey?: string | number;
  className?: string;
}

/**
 * يشغّل الأنيميشن بعد التركيب، ويعيد كل شيء إلى أصله عند الإزالة.
 * useLayoutEffect هو useEffect نفسه لكن قبل الرسم، فلا يومض المحتوى عند التنقل.
 */
export function AnimeScope({
  children,
  setup,
  dir,
  runKey,
  className,
}: AnimeScopeProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const setupRef = useRef<AnimeSetup | undefined>(setup);

  // نحفظ آخر نسخة من setup كي لا يعيد كل render تشغيل الحركة
  useLayoutEffect(() => {
    setupRef.current = setup;
  }, [setup]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const scope = createScope({
      root,
      mediaQueries: { reduced: "(prefers-reduced-motion: reduce)" },
    });

    // يُعاد تنفيذها تلقائياً إن غيّر المستخدم تفضيل تقليل الحركة
    scope.add((self) => {
      const cleanups: Array<() => void> = [];
      (setupRef.current ?? presets)({
        root,
        isRTL: isRTL(root),
        reducedMotion: Boolean(self?.matches.reduced),
        onCleanup: (fn) => cleanups.push(fn),
      });
      return () => cleanups.forEach((fn) => fn());
    });

    return () => scope.revert();
  }, [dir, runKey]);

  return (
    <div ref={rootRef} dir={dir} className={className} data-anime-scope="">
      {children}
    </div>
  );
}
