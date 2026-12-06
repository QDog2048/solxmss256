/**
 * d5 home page island (loaded after the text): the fixed background particle field, which changes shape at
 * each section (data-field / data-field-m attributes), the pinned "How it works" section, the counters,
 * smooth scrolling, the navigation active state (scroll-spy) and the hero signing loop (two
 * beams, a leaf that burns).
 * Reduced motion or no WebGL: a still image rendered from the same scene, swapped without animation.
 *
 * Layering rule: the particles never pass under text meant to be read. The hero and the final call to action
 * place the tree next to the text; the stats and "Works with" band has a solid background; between two sections
 * the particles fade out (dim 0.22); text sections only get the dimmed dust (contrast measured
 * at the worst spot).
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { burnLeaf, setField, target, type FieldTarget } from "../field/store.ts";

const Field = lazy(() => import("../field/Field.tsx"));
gsap.registerPlugin(ScrollTrigger);

/** below 1024 px, the hero switches to one column: the tree goes below the text (data-field-m shapes) */
const MQ = "(max-width: 1023px)";
type Cfg = Partial<FieldTarget> & { still?: string };
const read = (el: Element, mobile: boolean): Cfg => {
  const raw = (mobile && el.getAttribute("data-field-m")) || el.getAttribute("data-field") || "{}";
  try {
    return JSON.parse(raw) as Cfg;
  } catch {
    return {};
  }
};
function webgl(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/** Current section in the navigation: the last one whose top has passed the first third of the screen. */
function scrollSpy() {
  const links = [...document.querySelectorAll<HTMLAnchorElement>("[data-spy]")];
  const ids = links.map((a) => a.dataset.spy!);
  const els = ids.map((id) => document.getElementById(id)).filter(Boolean) as HTMLElement[];
  let current = "";
  const update = () => {
    const line = window.innerHeight * 0.35;
    let id = "";
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.top <= line && r.bottom > line) id = el.id;
    }
    if (id === current) return;
    current = id;
    for (const a of links) {
      if (a.dataset.spy === id) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    }
  };
  return update;
}

export default function LandingField() {
  const [mode, setMode] = useState<"live" | "still" | null>(null);
  const [mobile, setMobile] = useState(false);
  const [still, setStill] = useState("tree");
  const [ready, setReady] = useState(false);
  const [wide, setWide] = useState(false);
  const finishIntro = useRef<() => void>(() => {});

  useEffect(() => {
    const mq = matchMedia(MQ);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setMobile(mq.matches);
    setMode(reduce || !webgl() ? "still" : "live");
    const fit = () => setWide(innerWidth / innerHeight > (mq.matches ? 390 / 844 : 1440 / 900));
    fit();
    addEventListener("resize", fit);
    const change = () => setMobile(mq.matches);
    mq.addEventListener("change", change);
    return () => {
      mq.removeEventListener("change", change);
      removeEventListener("resize", fit);
    };
  }, []);

  useEffect(() => {
    if (!mode) return;
    const live = mode === "live";
    const mm = mobile;
    document.body.dataset.motion = mode;
    const ctx = gsap.context(() => {});
    let lenis: Lenis | null = null;
    const tick = (t: number) => lenis?.raf(t * 1000);
    // reload in the middle of the page: no intro (words → seed → tree), the section's shape directly
    let introDone = !live || window.scrollY > 40;
    let desired: Cfg = {};
    let ambient = false;
    let loop: ReturnType<typeof setTimeout> | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const spy = scrollSpy();

    const apply = (c: Cfg) => {
      desired = c;
      if (c.still) setStill(c.still);
      const { still: _s, ...f } = c;
      if (!introDone) setField({ dim: 1, ...f, shape: 2, scale: (f.scale ?? 1) * 0.62 });
      else setField({ dim: 1, ...f });
    };
    // signing loop: both beams reach the root, the current leaf burns
    const cycle = () => {
      if (!ambient) return;
      setField({ sign: 1 });
      timers.push(setTimeout(() => burnLeaf(), 1500));
      timers.push(
        setTimeout(() => {
          setField({ sign: 0, leaf: target.leaf >= 247 ? 0 : target.leaf + 1 });
        }, 2700),
      );
      loop = setTimeout(cycle, 5600);
    };
    const setAmbient = (on: boolean) => {
      if (on === ambient || !live) return;
      ambient = on;
      clearTimeout(loop);
      if (on) loop = setTimeout(cycle, 1600);
      else setField({ sign: 0 });
    };

    ctx.add(() => {
      if (live) {
        lenis = new Lenis({ anchors: { offset: -80 }, lerp: 0.12 });
        lenis.on("scroll", ScrollTrigger.update);
        gsap.ticker.add(tick);
        gsap.ticker.lagSmoothing(0);
      }
      const sections = gsap.utils.toArray<HTMLElement>("[data-field]");
      // the first shape: the hero's
      if (sections[0]) apply(read(sections[0], mm));
      // ---- How it works: pinned, one step per quarter of scroll
      const how = document.querySelector<HTMLElement>("[data-steps]");
      const steps = gsap.utils.toArray<HTMLElement>("[data-step]");
      const dots = gsap.utils.toArray<HTMLElement>("[data-step-dot]");
      const setStep = (i: number) => {
        steps.forEach((s, k) => s.toggleAttribute("data-active", k === i));
        dots.forEach((s, k) => s.toggleAttribute("data-active", k <= i));
        const st = steps[i];
        if (st) apply(read(st, mm));
        if (i === 3) {
          setField({ sign: 1 });
          timers.push(setTimeout(() => burnLeaf(), 1400));
        } else setField({ sign: 0 });
      };
      let pinned = false;
      if (how && live) {
        let cur = -1;
        ScrollTrigger.create({
          trigger: how,
          start: "top top",
          end: () => `+=${window.innerHeight * 2.6}`,
          pin: how.querySelector("[data-pin]") ?? how,
          onToggle: (self) => {
            pinned = self.isActive;
            if (self.isActive) setAmbient(false);
          },
          onUpdate: (self) => {
            // ScrollTrigger also calls onUpdate on refresh: ignore when outside the section
            if (!self.isActive) return;
            const i = Math.min(3, Math.floor(self.progress * 4));
            if (i !== cur) {
              cur = i;
              setStep(i);
            }
          },
          onEnter: () => {
            cur = 0;
            setStep(0);
          },
          onEnterBack: () => {
            cur = 3;
            setStep(3);
          },
        });
      } else if (how) {
        steps.forEach((s) => s.setAttribute("data-active", ""));
        dots.forEach((s) => s.setAttribute("data-active", ""));
        ScrollTrigger.create({ trigger: how, start: "top 55%", end: "bottom 55%", onToggle: (s) => s.isActive && apply(read(how, mm)) });
        // (still image: the words to the right of the four steps on desktop, dust only on mobile where the text fills the screen)
      }

      // section triggers, created AFTER the pinning so they account for its space
      const activeSections = new Set<HTMLElement>();
      for (const el of sections) {
        if (el.hasAttribute("data-steps")) continue;
        ScrollTrigger.create({
          trigger: el,
          start: "top 72%",
          end: "bottom 72%",
          onToggle: (self) => {
            // between two sections, the particles fade out so they never pass under a heading
            if (!self.isActive) {
              activeSections.delete(el);
              queueMicrotask(() => activeSections.size === 0 && !pinned && setField({ dim: 0.22 }));
              return;
            }
            activeSections.add(el);
            apply(read(el, mm));
            setAmbient(el.hasAttribute("data-ambient"));
          },
        });
      }

      // ---- header: veil once the top is left; current section
      ScrollTrigger.create({ start: 24, end: "max", toggleClass: { targets: "[data-nav]", className: "is-scrolled" } });
      ScrollTrigger.create({ start: 0, end: "max", onUpdate: spy, onRefresh: spy });

      if (!live) return;
      // ---- counters (real figures): 0.6 s, once; never if they have already been shown for a while
      // (the served HTML carries the real value: restarting from 0 in front of the reader would be a flicker)
      for (const el of gsap.utils.toArray<HTMLElement>("[data-count]")) {
        const end = Number(el.dataset.count);
        const seen = el.getBoundingClientRect().top < window.innerHeight && performance.now() > 900;
        if (seen) continue;
        const o = { v: 0 };
        gsap.to(o, {
          v: end,
          duration: 0.6,
          ease: "expo.out",
          scrollTrigger: { trigger: el, start: "top 92%", once: true },
          onUpdate: () => (el.textContent = Math.round(o.v).toLocaleString("en-US")),
        });
      }
      // ---- benefits: the rule draws itself
      gsap.from("[data-rule]", { scaleX: 0, transformOrigin: "left center", duration: 1.1, ease: "expo.out", scrollTrigger: { trigger: "[data-rule]", start: "top 85%", once: true } });
      // ---- scenarios: the image reveals itself from bottom to top
      ScrollTrigger.batch("[data-reveal]", {
        start: "top 88%",
        once: true,
        onEnter: (els) => gsap.fromTo(els, { clipPath: "inset(100% 0 0 0)" }, { clipPath: "inset(0% 0 0 0)", duration: 0.9, ease: "expo.out", stagger: 0.08 }),
      });
      // ---- final call to action: the sentence comes into focus (blur only, full opacity: contrast always measurable)
      gsap.from("[data-focus]", { filter: "blur(6px)", duration: 0.6, ease: "power2.out", scrollTrigger: { trigger: "[data-focus]", start: "top 85%", once: true } });
    });
    // end of the hero intro (words → seed → tree), started once the scene has rendered its first frames
    finishIntro.current = () => {
      if (introDone) return;
      introDone = true;
      apply(desired);
    };
    // fonts change section heights: recompute positions once they have loaded
    void document.fonts?.ready.then(() => ScrollTrigger.refresh());
    spy();
    return () => {
      clearTimeout(loop);
      timers.forEach(clearTimeout);
      ctx.revert();
      ScrollTrigger.getAll().forEach((t) => t.kill());
      gsap.ticker.remove(tick);
      lenis?.destroy();
    };
  }, [mode, mobile]);

  if (!mode) return null;
  const suffix = mobile ? "m" : "d";
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10">
      {mode === "still" ? (
        // same framing as the scene: wider than the image → full height, sides in the background black (identical);
        // narrower → the image covers and is cropped on the sides
        <img src={`/d5/field-${still}-${suffix}.webp`} alt="" className={`size-full ${wide ? "object-contain" : "object-cover"}`} decoding="async" />
      ) : (
        <div className="absolute inset-0 transition-opacity duration-1000 ease-out" style={{ opacity: ready ? 1 : 0 }}>
          <Suspense fallback={null}>
            <Field
              key={suffix}
              count={mobile ? 4200 : 9000}
              mobile={mobile}
              intro={1}
              onReady={() => {
                setReady(true);
                setTimeout(() => finishIntro.current(), 1500);
              }}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
