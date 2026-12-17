export type StorageChangeHandler<T = unknown> = (newValue: T | undefined, remote: boolean) => void;

const memoryStore = new Map<string, unknown>();
const memoryListeners = new Map<number, { key: string; callback: StorageChangeHandler<unknown> }>();
let nextMemoryListenerId = 1;

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== 'object') {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function gmGet<T>(key: string, fallback: T): T {
  if (typeof GM_getValue === 'function') {
    const raw = GM_getValue<T | string>(key, fallback);
    if (typeof raw === 'string' && typeof fallback === 'object' && fallback !== null) {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return cloneValue(fallback);
      }
    }
    return cloneValue(raw as T);
  }

  if (!memoryStore.has(key)) {
    return cloneValue(fallback);
  }
  return cloneValue(memoryStore.get(key) as T);
}

export function gmSet<T>(key: string, value: T): void {
  const snapshot = cloneValue(value);
  if (typeof GM_setValue === 'function') {
    GM_setValue(key, snapshot);
    return;
  }

  memoryStore.set(key, snapshot);
  for (const entry of memoryListeners.values()) {
    if (entry.key === key) {
      entry.callback(cloneValue(snapshot), false);
    }
  }
}

export function gmDelete(key: string): void {
  if (typeof GM_deleteValue === 'function') {
    GM_deleteValue(key);
    return;
  }
  memoryStore.delete(key);
}

export function gmSubscribe<T>(key: string, handler: StorageChangeHandler<T>): () => void {
  if (typeof GM_addValueChangeListener === 'function') {
    const listenerId = GM_addValueChangeListener<T>(key, (_name, _oldVal, newVal, remote) => {
      handler(newVal, remote);
    });
    return () => {
      if (typeof GM_removeValueChangeListener === 'function') {
        GM_removeValueChangeListener(listenerId);
      }
    };
  }

  const id = nextMemoryListenerId++;
  memoryListeners.set(id, {
    key,
    callback: handler as StorageChangeHandler<unknown>,
  });
  return () => {
    memoryListeners.delete(id);
  };
}

export function gmRegisterMenu(caption: string, onClick: () => void): void {
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand(caption, onClick);
  }
}

export function gmCopyText(text: string): boolean {
  if (typeof GM_setClipboard === 'function') {
    GM_setClipboard(text, 'text');
    return true;
  }
  return false;
}

export function resetMemoryStoreForTests(): void {
  memoryStore.clear();
  memoryListeners.clear();
}
