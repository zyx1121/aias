"use client";

import { useSyncExternalStore } from "react";
import { createNoticeDismissals, noticeStorageKey } from "./notice-dismissals";

const store = createNoticeDismissals(() => window.localStorage);
const empty: ReadonlySet<string> = new Set();
const serverSnapshot = () => empty;
function subscribe(listener: () => void) {
  const unsubscribe = store.subscribe(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === noticeStorageKey || event.key === null) store.refresh();
  };
  window.addEventListener("storage", onStorage);
  return () => { unsubscribe(); window.removeEventListener("storage", onStorage); };
}

export function useDismissedNotices() {
  const dismissed = useSyncExternalStore(subscribe, store.getSnapshot, serverSnapshot);
  return { dismissed, dismiss: store.dismiss };
}
