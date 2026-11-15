import type { Db, MongoClient } from "mongodb";
import type { PoolHandle } from "../../types";

export type MongoFlavor = "mongodb" | "documentdb";

/** The `mongodb` package, loaded on first use like the other drivers' clients. */
export type MongoLib = typeof import("mongodb");

let libPromise: Promise<MongoLib> | null = null;

export function loadMongo(): Promise<MongoLib> {
  return (libPromise ??= import("mongodb"));
}

export interface MongoPoolState {
  lib: MongoLib;
  client: MongoClient;
  db: Db;
  database: string;
  flavor: MongoFlavor;
  closed: boolean;
  /** Short-lived results of metadata calls that several panels ask for at once. */
  cache: Map<string, { at: number; value: Promise<unknown> }>;
}

export function state(handle: PoolHandle): MongoPoolState {
  return handle.raw as MongoPoolState;
}

/**
 * Memoises `load` for `ttlMs`. The promise itself is cached, so concurrent
 * callers share one round trip; a rejected promise is dropped so the next
 * caller retries.
 */
export function cached<T>(
  s: MongoPoolState,
  key: string,
  ttlMs: number,
  load: () => Promise<T>
): Promise<T> {
  const hit = s.cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;

  const value = load();
  s.cache.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (s.cache.get(key)?.value === value) s.cache.delete(key);
  });

  // Keep the map from growing without bound on long-lived sessions.
  if (s.cache.size > 500) {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [k, v] of s.cache) if (v.at < cutoff) s.cache.delete(k);
  }
  return value;
}

/** Default server-side time limit for metadata operations. */
export const META_TIMEOUT_MS = 30_000;
