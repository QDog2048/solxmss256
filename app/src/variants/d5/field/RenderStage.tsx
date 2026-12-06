/**
 * Render bench (scripts/d5-render.mjs): shows a frozen shape of the field, full frame,
 * to produce the fallback images (reduced motion, no WebGL) and the Open Graph image.
 * Parameters: ?shape=0..3&leaf=&sign=&x=&y=&scale=&tilt=&dim=&burned=1&mobile=1
 */
import { useEffect, useState } from "react";
import Field from "./Field.tsx";
import { setField } from "./store.ts";
import type { ShapeId } from "./shapes.ts";

export default function RenderStage() {
  const [ok, setOk] = useState(false);
  const q = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
  const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
  const mobile = q.get("mobile") === "1";
  useEffect(() => {
    setField({
      shape: num("shape", 3) as ShapeId,
      leaf: num("leaf", 0),
      sign: num("sign", 0),
      x: num("x", 0),
      y: num("y", 0),
      scale: num("scale", 1),
      tilt: num("tilt", 0.95),
      dim: num("dim", 1),
      spin: 0,
    });
    setOk(true);
  }, []);
  if (!ok) return null;
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <Field
        count={mobile ? 4200 : 9000}
        mobile={mobile}
        still
        onReady={() => setTimeout(() => ((window as unknown as { __d5ready: boolean }).__d5ready = true), 300)}
      />
    </div>
  );
}
