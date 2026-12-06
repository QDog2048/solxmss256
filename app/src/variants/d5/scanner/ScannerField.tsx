/**
 * Scanner particle field, wide desktop only (≥ 1280 px; below that the first screen switches to one column and the tree would cross the form): `client:media` island, the scene (Three.js) loads
 * separately, after the text and the form. Over the still image `field-tree-d.webp` already served by the page (same
 * framing), the canvas fades in; reduced motion or no WebGL: the image stays and nothing runs.
 * Paused as soon as the first screen is left (IntersectionObserver) or the tab is hidden (Field).
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { setField } from "../field/store.ts";
import { FIELD_IDLE } from "./fieldState.ts";

const Field = lazy(() => import("../field/Field.tsx"));

function webgl(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

export default function ScannerField() {
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(true);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !webgl()) return;
    // the shape may have been changed by a scan started before the scene loaded: do not overwrite it
    if (document.documentElement.dataset.scan === undefined) setField(FIELD_IDLE);
    setLive(true);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!live || !el) return;
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), { rootMargin: "0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [live]);

  if (!live) return null;
  return (
    <div ref={box} className="absolute inset-0 transition-opacity duration-1000 ease-out" style={{ opacity: ready ? 1 : 0 }}>
      <Suspense fallback={null}>
        <Field count={9000} mobile={false} intro={3} paused={!visible} onReady={() => setReady(true)} />
      </Suspense>
    </div>
  );
}
