export const noticeStorageKey = "aias.dismissed-notices.v1";
const retention = 24 * 60 * 60 * 1000;
type StorageAccess = Pick<Storage, "getItem" | "setItem">;

function parse(raw: string | null): Map<string, number> {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (Array.isArray(value)) return new Map(value.filter((entry): entry is [string, number] =>
      Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && typeof entry[1] === "number" && Number.isFinite(entry[1])));
  } catch { /* Ignore unavailable or invalid saved preferences. */ }
  return new Map();
}

export function createNoticeDismissals(storage: () => StorageAccess, now = Date.now) {
  let raw: string | null = null;
  let unsaved: string | undefined;
  let snapshot: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const getSnapshot = () => {
    let saved = unsaved ?? raw;
    if (unsaved === undefined) {
      try { saved = storage().getItem(noticeStorageKey); } catch { /* Keep the current page usable without storage. */ }
    }
    if (saved !== raw) {
      raw = saved;
      snapshot = new Set(parse(raw).keys());
    }
    return snapshot;
  };
  const refresh = () => { for (const listener of listeners) listener(); };
  return {
    getSnapshot,
    refresh,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dismiss(id: string) {
      getSnapshot();
      const time = now();
      const entries = new Map([...parse(raw)].filter(([, expires]) => expires > time));
      entries.set(id, time + retention);
      const saved = JSON.stringify([...entries]);
      try { storage().setItem(noticeStorageKey, saved); unsaved = undefined; }
      catch { unsaved = saved; }
      raw = saved;
      snapshot = new Set(entries.keys());
      refresh();
    },
  };
}
