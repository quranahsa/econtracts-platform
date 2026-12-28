/**
 * قالب الأنيميشن الموحّد — animejs v5
 *
 * لا تستورد هذا الملف في Server Component؛ استخدمه من ملف "use client" فقط،
 * والأسهل عبر <AnimeScope>. كل دالة تستقبل ctx أولاً: منه تعرف الجذر والاتجاه
 * وتفضيل تقليل الحركة، وفيه تسجّل تنظيفها.
 */
import {
  animate,
  createDraggable,
  createDrawable,
  onScroll,
  spring,
  stagger,
  type Draggable,
  type JSAnimation,
} from "animejs";

/* ───────────── السياق المشترك ───────────── */

export interface AnimeContext {
  /** العنصر الجذر؛ كل المحدِّدات تُبحث داخله فقط */
  root: HTMLElement;
  isRTL: boolean;
  /** المستخدم طلب تقليل الحركة من إعدادات جهازه */
  reducedMotion: boolean;
  /** سجّل هنا أي تنظيف لا يتولاه animejs (مستمعات، مؤقتات...) */
  onCleanup: (fn: () => void) => void;
}

export type AnimeSetup = (ctx: AnimeContext) => void;

/** محدِّد CSS داخل الجذر، أو عنصر، أو مجموعة عناصر */
export type AnimeTargets = string | Element | ArrayLike<Element>;

export function isRTL(el: Element): boolean {
  return getComputedStyle(el).direction === "rtl";
}

/** يتجاهل العناصر التابعة لـ AnimeScope متداخل كي لا تتحرك مرتين */
function resolve<T extends Element = HTMLElement>(
  ctx: AnimeContext,
  targets: AnimeTargets,
): T[] {
  if (typeof targets === "string") {
    return Array.from(ctx.root.querySelectorAll<T>(targets)).filter((el) => {
      const owner = el.parentElement?.closest("[data-anime-scope]");
      return !owner || owner === ctx.root || !ctx.root.contains(owner);
    });
  }
  return (targets instanceof Element ? [targets] : Array.from(targets)) as T[];
}

/* ───────────── 1) حركات متتالية ───────────── */

export type Motion =
  | "fade-up"
  | "fade-down"
  /** يدخل من جهة بداية السطر: اليمين في العربية، اليسار في الإنجليزية */
  | "from-start"
  /** يدخل من جهة نهاية السطر */
  | "from-end"
  | "scale"
  | "rotate";

export const DEFAULT_MOTIONS: readonly Motion[] = [
  "fade-up",
  "from-start",
  "scale",
  "from-end",
];

export interface StaggerOptions {
  /** تتوزع على العناصر بالتناوب؛ مرّر حركة واحدة لتوحيدها */
  motions?: readonly Motion[];
  /** الفاصل بين عنصر والذي يليه (مللي ثانية) */
  gap?: number;
  duration?: number;
  /** مسافة الدخول بالبكسل */
  distance?: number;
  from?: "first" | "last" | "center";
  /** true: تبدأ عند ظهور أول عنصر على الشاشة. false: تبدأ فوراً */
  onView?: boolean;
}

function motionOffset(motion: Motion, distance: number, rtl: boolean) {
  const start = rtl ? distance : -distance;
  const base = { x: 0, y: 0, scale: 1, rotate: 0 };
  switch (motion) {
    case "fade-up":
      return { ...base, y: distance };
    case "fade-down":
      return { ...base, y: -distance };
    case "from-start":
      return { ...base, x: start };
    case "from-end":
      return { ...base, x: -start };
    case "scale":
      return { ...base, scale: 0.85 };
    case "rotate":
      return { ...base, y: distance / 2, rotate: rtl ? 6 : -6 };
  }
}

export function staggerIn(
  ctx: AnimeContext,
  targets: AnimeTargets,
  options: StaggerOptions = {},
): JSAnimation | null {
  const {
    motions = DEFAULT_MOTIONS,
    gap = 90,
    duration = 700,
    distance = 32,
    from = "first",
    onView = true,
  } = options;

  const els = resolve(ctx, targets);
  // مع تقليل الحركة يبقى المحتوى ظاهراً كما هو في HTML
  const first = els[0];
  if (!first || !motions.length || ctx.reducedMotion) return null;

  const offsets = els.map((_, i) =>
    motionOffset(motions[i % motions.length] ?? "fade-up", distance, ctx.isRTL),
  );
  const pick = (key: keyof (typeof offsets)[number]) =>
    (_?: unknown, i = 0) => offsets[i]?.[key] ?? (key === "scale" ? 1 : 0);

  return animate(els, {
    opacity: { from: 0 },
    x: { from: pick("x") },
    y: { from: pick("y") },
    scale: { from: pick("scale") },
    rotate: { from: pick("rotate") },
    duration,
    delay: stagger(gap, { from }),
    ease: "outExpo",
    autoplay: onView ? onScroll({ target: first }) : true,
  });
}

/* ───────────── 2) رسم SVG والإظهار مع التمرير ───────────── */

const DRAWABLE = "path, line, polyline, polygon, circle, ellipse, rect";
const DRAW_ATTRS = ["pathLength", "stroke-dasharray", "stroke-dashoffset"];

export interface DrawOptions {
  /**
   * auto: يتبع التمرير، إلا إن كان الرسم ظاهراً في أول شاشة فيُرسم تلقائياً.
   * scrub: يتبع التمرير دائماً. play: يُرسم مرة واحدة عند الظهور.
   */
  mode?: "auto" | "scrub" | "play";
  duration?: number;
  gap?: number;
  /**
   * auto: في RTL يبدأ الرسم من الطرف الآخر، لأن المسارات تُرسم عادةً من اليسار.
   * اجعلها false لمسار مرسوم أصلاً من اليمين، أو لشعار أو خط عربي.
   */
  reverse?: "auto" | boolean;
}

/** targets: عنصر svg (تُرسم كل خطوطه) أو الخطوط نفسها. يلزمها stroke */
export function drawOnScroll(
  ctx: AnimeContext,
  targets: AnimeTargets,
  options: DrawOptions = {},
): JSAnimation[] {
  const { mode = "auto", duration = 1400, gap = 120, reverse = "auto" } = options;
  if (ctx.reducedMotion) return [];

  // نجمع الخطوط حسب الـ svg ليكون لكل رسم مراقب تمرير خاص به
  const groups = new Map<Element, SVGGeometryElement[]>();
  for (const el of resolve<SVGElement>(ctx, targets)) {
    const svg = el instanceof SVGSVGElement ? el : el.ownerSVGElement;
    if (!svg) continue;
    const shapes =
      el instanceof SVGSVGElement
        ? Array.from(el.querySelectorAll<SVGGeometryElement>(DRAWABLE)).filter(
            (shape) => !shape.closest("defs, clipPath, mask"),
          )
        : [el as SVGGeometryElement];
    groups.set(svg, [...(groups.get(svg) ?? []), ...shapes]);
  }

  const fromEnd = reverse === "auto" ? ctx.isRTL : reverse;
  const hidden = fromEnd ? "1 1" : "0 0";
  const animations: JSAnimation[] = [];

  for (const [svg, shapes] of groups) {
    if (!shapes.length) continue;

    const original = shapes.map((s) => DRAW_ATTRS.map((a) => s.getAttribute(a)));
    ctx.onCleanup(() =>
      shapes.forEach((shape, i) =>
        DRAW_ATTRS.forEach((attr, j) => {
          const value = original[i]?.[j] ?? null;
          if (value === null) shape.removeAttribute(attr);
          else shape.setAttribute(attr, value);
        }),
      ),
    );

    const scrub = mode === "scrub" || (mode === "auto" && !inFirstScreen(svg));
    animations.push(
      animate(createDrawable(shapes), {
        draw: [hidden, "0 1"],
        duration,
        delay: stagger(gap),
        ease: scrub ? "linear" : "inOutQuad",
        autoplay: scrub
          ? onScroll({
              target: svg as SVGElement,
              enter: "end start",
              leave: () => scrubEnd(svg),
              sync: true,
            })
          : onScroll({ target: svg as SVGElement }),
      }),
    );
  }
  return animations;
}

function inFirstScreen(el: Element): boolean {
  return el.getBoundingClientRect().top + window.scrollY < window.innerHeight * 0.9;
}

/** يكتمل الرسم في منتصف الشاشة، أو عند نهاية الصفحة إن لم يصل المنتصف */
function scrubEnd(el: Element): string {
  const { top, height } = el.getBoundingClientRect();
  const needed = top + window.scrollY + height / 2 - window.innerHeight / 2;
  const max = document.documentElement.scrollHeight - window.innerHeight;
  return needed > max ? "max center" : "center center";
}

/** يُظهر كل عنصر على حدة حين يصل إليه التمرير */
export function revealOnScroll(
  ctx: AnimeContext,
  targets: AnimeTargets,
  options: Omit<StaggerOptions, "onView" | "gap" | "from"> = {},
): JSAnimation[] {
  const { motions = ["fade-up"], ...rest } = options;
  if (!motions.length) return [];
  return resolve(ctx, targets).flatMap(
    (el, i) =>
      staggerIn(ctx, el, { ...rest, motions: [motions[i % motions.length] ?? "fade-up"] }) ?? [],
  );
}

/* ───────────── 3) السحب والإفلات ───────────── */

export interface DragPosition {
  element: HTMLElement;
  /** المسافة من موضع البداية باتجاه القراءة: موجبة يساراً في RTL ويميناً في LTR */
  inline: number;
  /** المسافة الرأسية؛ موجبة للأسفل */
  block: number;
}

export interface DragOptions {
  /** حدود الحركة: محدِّد داخل الجذر أو عنصر. الافتراضي: الجذر نفسه */
  bounds?: string | HTMLElement;
  axis?: "both" | "inline" | "block";
  /** نقاط التقاط أفقية باتجاه القراءة، مثل [0, 120, 240] */
  snapInline?: number[];
  snapBlock?: number[];
  /** مقبض السحب داخل العنصر؛ الافتراضي: العنصر كله */
  handle?: string;
  stiffness?: number;
  damping?: number;
  /** بعد الإفلات واستقرار العنصر؛ هنا احفظ الموضع أو الترتيب */
  onDrop?: (position: DragPosition) => void;
}

export function makeDraggable(
  ctx: AnimeContext,
  targets: AnimeTargets,
  options: DragOptions = {},
): Draggable[] {
  const {
    bounds,
    axis = "both",
    snapInline,
    snapBlock,
    handle,
    stiffness = 140,
    damping = 14,
    onDrop,
  } = options;

  const container =
    (typeof bounds === "string" ? resolve(ctx, bounds)[0] : bounds) ?? ctx.root;
  const sign = ctx.isRTL ? -1 : 1;
  const snapX = snapInline?.map((v) => v * sign).sort((a, b) => a - b);

  return resolve(ctx, targets).map((element) =>
    createDraggable(element, {
      container,
      trigger: (handle && element.querySelector<HTMLElement>(handle)) || element,
      x: axis === "block" ? false : snapX ? { snap: snapX } : true,
      y: axis === "inline" ? false : snapBlock ? { snap: snapBlock } : true,
      // السحب نفسه يبقى متاحاً مع تقليل الحركة، لكن بلا اندفاع ولا ارتداد
      velocityMultiplier: ctx.reducedMotion ? 0 : 1,
      releaseEase: ctx.reducedMotion ? "outQuad" : spring({ stiffness, damping }),
      // destX هي نقطة الاستقرار النهائية؛ x قد تسبقها بكسر بكسل
      onSettle: (self: Draggable) =>
        onDrop?.({ element, inline: self.destX * sign || 0, block: self.destY || 0 }),
    }),
  );
}

/* ───────────── الوضع الجاهز بسمات HTML ───────────── */

/**
 * يعمل تلقائياً في <AnimeScope> بلا setup، فيصلح داخل Server Components:
 *   data-anime="stagger"  أبناء العنصر يدخلون بالتتابع
 *   data-anime="draw"     على svg
 *   data-anime="reveal"   يظهر العنصر مع التمرير
 *   data-anime="drag"     عنصر قابل للسحب داخل حدود النطاق
 */
export const presets: AnimeSetup = (ctx) => {
  resolve(ctx, '[data-anime="stagger"]').forEach((parent) =>
    staggerIn(ctx, parent.children),
  );
  drawOnScroll(ctx, '[data-anime="draw"]');
  revealOnScroll(ctx, '[data-anime="reveal"]');
  makeDraggable(ctx, '[data-anime="drag"]');
};
