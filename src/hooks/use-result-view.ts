"use client";

import { useSyncExternalStore } from "react";

export type ResultViewMode = "json" | "tree" | "table";

const STORAGE_KEY = "mongo-result-view";
const DEFAULT_MODE: ResultViewMode = "json";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function read(): ResultViewMode {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "json" || stored === "tree" || stored === "table" ? stored : DEFAULT_MODE;
}

function setMode(mode: ResultViewMode) {
  localStorage.setItem(STORAGE_KEY, mode);
  listeners.forEach((listener) => listener());
}

/** How document results are shown; the choice is remembered in the browser. */
export function useResultView() {
  const mode = useSyncExternalStore(subscribe, read, () => DEFAULT_MODE);
  return { mode, setMode };
}
