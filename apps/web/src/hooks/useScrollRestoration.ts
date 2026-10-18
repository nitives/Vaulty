import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/** Restore again after a virtualized list has mounted and measured its rows. */
export function useScrollRestoration(
  scrollRef: RefObject<HTMLDivElement | null>,
  setScrollTop: (top: number) => void,
) {
  const pendingFrame = useRef<number | null>(null);

  const cancelPending = useCallback(() => {
    if (pendingFrame.current !== null) {
      cancelAnimationFrame(pendingFrame.current);
      pendingFrame.current = null;
    }
  }, []);

  useLayoutEffect(() => cancelPending, [cancelPending]);

  return useCallback(
    (getTop: (el: HTMLDivElement) => number) => {
      cancelPending();
      const apply = () => {
        const el = scrollRef.current;
        if (el) setScrollTop(getTop(el));
      };

      apply();
      const frame = requestAnimationFrame(() => {
        pendingFrame.current = null;
        apply();
      });
      pendingFrame.current = frame;

      return () => {
        cancelAnimationFrame(frame);
        if (pendingFrame.current === frame) pendingFrame.current = null;
      };
    },
    [cancelPending, scrollRef, setScrollTop],
  );
}
