/**
 * The vault's 256-leaf tree, as dots, read on-chain (nextLeaf). During a protected action,
 * the two beams reach the root; when the "execute" tx is sent, the current leaf burns.
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { burnLeaf, setField } from "../field/store.ts";
import type { ShapeId } from "../field/shapes.ts";
import { cn } from "cn";

const Field = lazy(() => import("../field/Field.tsx"));

export function TreeView({
  leaf,
  signing,
  burn,
  shape = 3,
  className,
  compact,
  place,
}: {
  leaf: number;
  signing: boolean;
  burn: number;
  shape?: ShapeId;
  className?: string;
  compact?: boolean;
  place?: {
    x?: number;
    y?: number;
    scale?: number;
    tilt?: number;
    dim?: number;
  };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const [ready, setReady] = useState(false);
  const [env, setEnv] = useState<{
    reduce: boolean;
    mobile: boolean;
    gl: boolean;
  } | null>(null);
  useEffect(() => {
    let gl = false;
    try {
      gl = !!document.createElement("canvas").getContext("webgl2");
    } catch {
      gl = false;
    }
    setEnv({
      reduce: matchMedia("(prefers-reduced-motion: reduce)").matches,
      mobile: matchMedia("(max-width: 1023px)").matches,
      gl,
    });
  }, []);
  useEffect(() => {
    setField({
      shape,
      leaf,
      x: place?.x ?? 0,
      y: place?.y ?? (compact ? -0.1 : 0),
      scale: place?.scale ?? (compact ? 1.08 : 1.12),
      tilt: place?.tilt ?? 0.38,
      spin: 0.012,
      dim: place?.dim ?? 1,
      sign: signing ? 1 : 0,
    });
  }, [
    shape,
    leaf,
    signing,
    compact,
    place?.x,
    place?.y,
    place?.scale,
    place?.tilt,
    place?.dim,
  ]);
  const lastBurn = useRef(burn);
  useEffect(() => {
    if (burn !== lastBurn.current) {
      lastBurn.current = burn;
      burnLeaf();
    }
  }, [burn]);
  // no rendering while the panel is off screen
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) =>
      setVisible(!!e?.isIntersecting),
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={cn("relative overflow-hidden bg-[#060709]", className)}
      aria-hidden="true"
    >
      {env && env.gl ? (
        <div
          className="absolute inset-0 transition-opacity duration-700"
          style={{ opacity: ready ? 1 : 0 }}
        >
          <Suspense fallback={null}>
            <Field
              count={env.mobile ? 3800 : 7000}
              mobile={env.mobile}
              intro={2}
              still={env.reduce}
              paused={!visible}
              leafScale={env.mobile ? 1.9 : 1}
              onReady={() => setReady(true)}
            />
          </Suspense>
        </div>
      ) : env ? (
        <img
          src="/d5/field-seed-d.webp"
          alt=""
          className="size-full object-cover"
        />
      ) : null}
    </div>
  );
}
