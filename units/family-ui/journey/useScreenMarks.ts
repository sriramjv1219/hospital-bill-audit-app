"use client";
// The two timing marks of every family screen (BR11.4; performance design section 1): `hbc:frame`
// once the screen's first frame has been drawn, and `hbc:data-shown` once its data is drawn. Each
// is set once per mount and never carries data in its name or detail.
import { useEffect, useRef } from "react";

/** The frame mark's name. */
export const FRAME_MARK = "hbc:frame";
/** The data mark's name. */
export const DATA_MARK = "hbc:data-shown";

function mark(name: string): void {
  if (typeof performance === "undefined" || typeof performance.mark !== "function") return;
  performance.mark(name);
}

/**
 * Sets `hbc:frame` after the first frame and `hbc:data-shown` once `dataShown` is true, each at
 * most once per mount. The data mark waits for the frame mark, so the two are always in order.
 */
export function useScreenMarks(dataShown: boolean): void {
  const framed = useRef(false);
  const shown = useRef(false);
  const wanted = useRef(false);

  useEffect(() => {
    wanted.current = dataShown;
    if (dataShown && framed.current && !shown.current) {
      shown.current = true;
      mark(DATA_MARK);
    }
  }, [dataShown]);

  useEffect(() => {
    const draw = () => {
      if (framed.current) return;
      framed.current = true;
      mark(FRAME_MARK);
      if (wanted.current && !shown.current) {
        shown.current = true;
        mark(DATA_MARK);
      }
    };
    if (typeof requestAnimationFrame !== "function") {
      draw();
      return;
    }
    const raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
}
