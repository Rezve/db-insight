"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

const FLASH_MS = 2500;

/**
 * Reads a `?<param>=` value (set by the global search) and, once `ready`,
 * scrolls the element marked `data-focus-key="<value>"` into view. Returns the
 * value while it should be highlighted, then null.
 */
export function useFocusParam(param: string, ready: boolean): string | null {
  const target = useSearchParams().get(param);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !target) return;
    const el = document.querySelector(`[data-focus-key="${CSS.escape(target)}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(target);
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [ready, target]);

  return flash;
}

/** Row classes for the highlighted target. */
export const FOCUS_FLASH_CLASS = "bg-primary/15 ring-1 ring-inset ring-primary/40 transition-colors";
