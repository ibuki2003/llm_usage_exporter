/** `usage` may be stale when `error` is also set. */
export interface Snapshot {
  usage: unknown | null;
  error: string | null;
  /** Unix seconds when `usage` was fetched. */
  fetched_at: number | null;
}

/** A usage source. Collection failures are reported in results, not thrown. */
export interface Collector {
  snapshot(): Promise<Snapshot>;
  metrics(): Promise<string>;
  ready(): Promise<boolean>;
}
