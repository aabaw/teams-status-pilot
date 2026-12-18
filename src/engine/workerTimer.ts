export type TickCallback = () => void;

interface IdleDetectorLike extends EventTarget {
  readonly userState?: 'active' | 'idle';
  readonly screenState?: 'locked' | 'unlocked';
  onchange?: ((this: IdleDetectorLike, ev: Event) => unknown) | null;
}

interface LockManagerLike {
  request?: (
    name: string,
    options: { mode?: 'exclusive' | 'shared' },
    callback: () => Promise<void>,
  ) => Promise<void>;
}

function getPageWindow(): (Window & typeof globalThis) | null {
  if (typeof unsafeWindow !== 'undefined') {
    return unsafeWindow;
  }
  if (typeof window !== 'undefined') {
    return window;
  }
  return null;
}

export class WorkerTimer {
  private timerId: ReturnType<typeof setInterval> | null = null;
  private detachWakeListeners: (() => void) | null = null;
  private running = false;
  private lastTickAt = 0;

  start(intervalMs: number, onTick: TickCallback): void {
    this.stop();
    const safeInterval = Math.max(250, Math.round(intervalMs));
    this.running = true;
    this.lastTickAt = Date.now();

    const invokeTick = (): void => {
      if (!this.running) {
        return;
      }
      this.lastTickAt = Date.now();
      onTick();
    };

    this.timerId = setInterval(invokeTick, safeInterval);

    const win = getPageWindow();
    if (typeof win?.addEventListener === 'function') {
      const onWake = (): void => {
        if (!this.running) {
          return;
        }
        if (Date.now() - this.lastTickAt >= safeInterval) {
          invokeTick();
        }
      };
      const wakeEvents = ['focus', 'pageshow', 'online'] as const;
      for (const evt of wakeEvents) {
        win.addEventListener(evt, onWake, { passive: true });
      }
      this.detachWakeListeners = () => {
        for (const evt of wakeEvents) {
          win.removeEventListener(evt, onWake);
        }
      };
    }
  }

  stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.detachWakeListeners) {
      this.detachWakeListeners();
      this.detachWakeListeners = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }
}

let activityPulseStep = 0;

export function pulsePageActivity(targetWin?: (Window & typeof globalThis) | null): boolean {
  const win = targetWin ?? getPageWindow();
  const doc = win?.document;
  if (!win || !doc) {
    return false;
  }

  const target = doc.documentElement ?? doc.body ?? doc;
  activityPulseStep = (activityPulseStep + 1) % 8;
  const clientX = 16 + activityPulseStep;
  const clientY = 18 + (activityPulseStep % 4);
  const movementX = activityPulseStep % 2 === 0 ? 1 : -1;
  const movementY = activityPulseStep % 3 === 0 ? 1 : 0;

  let dispatched = false;

  const PointerEvt = (win as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent;
  if (typeof PointerEvt === 'function') {
    try {
      const ptrEvent = new PointerEvt('pointermove', {
        bubbles: true,
        cancelable: false,
        clientX,
        clientY,
        screenX: clientX,
        screenY: clientY,
        movementX,
        movementY,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      });
      target.dispatchEvent(ptrEvent);
      dispatched = true;
    } catch {
      // Fall through to MouseEvent dispatch
    }
  }

  const MouseEvt = (win as unknown as { MouseEvent?: typeof MouseEvent }).MouseEvent ?? MouseEvent;
  if (typeof MouseEvt === 'function') {
    try {
      const mouseEvent = new MouseEvt('mousemove', {
        bubbles: true,
        cancelable: false,
        clientX,
        clientY,
        screenX: clientX,
        screenY: clientY,
        movementX,
        movementY,
      });
      target.dispatchEvent(mouseEvent);
      dispatched = true;
    } catch {
      // Ignore synthetic event errors in restricted environments
    }
  }

  return dispatched;
}

export function installIdleDetectorKeepAlive(
  shouldKeepActive: () => boolean,
  hostObj: Record<string, unknown> | null = getPageWindow() as unknown as Record<
    string,
    unknown
  > | null,
): void {
  const IdleDetectorCtor = hostObj?.IdleDetector as { prototype?: IdleDetectorLike } | undefined;
  const proto = IdleDetectorCtor?.prototype;
  if (!proto) {
    return;
  }

  try {
    const origUserState = Object.getOwnPropertyDescriptor(proto, 'userState');
    const origScreenState = Object.getOwnPropertyDescriptor(proto, 'screenState');
    const origOnChange = Object.getOwnPropertyDescriptor(proto, 'onchange');

    Object.defineProperty(proto, 'userState', {
      configurable: true,
      get(this: IdleDetectorLike) {
        if (shouldKeepActive()) {
          return 'active';
        }
        return (origUserState?.get?.call(this) as 'active' | 'idle' | undefined) ?? 'active';
      },
    });

    Object.defineProperty(proto, 'screenState', {
      configurable: true,
      get(this: IdleDetectorLike) {
        if (shouldKeepActive()) {
          return 'unlocked';
        }
        return (
          (origScreenState?.get?.call(this) as 'locked' | 'unlocked' | undefined) ?? 'unlocked'
        );
      },
    });

    if (origOnChange?.set) {
      Object.defineProperty(proto, 'onchange', {
        configurable: true,
        get(this: IdleDetectorLike) {
          return origOnChange.get ? origOnChange.get.call(this) : null;
        },
        set(this: IdleDetectorLike, handler: unknown) {
          if (typeof handler !== 'function') {
            origOnChange.set?.call(this, handler);
            return;
          }
          const wrapped = function (this: IdleDetectorLike, ev: Event): unknown {
            if (shouldKeepActive()) {
              return undefined;
            }
            return (handler as (this: IdleDetectorLike, ev: Event) => unknown).call(this, ev);
          };
          origOnChange.set?.call(this, wrapped);
        },
      });
    }

    if (typeof proto.addEventListener === 'function') {
      const origAdd = proto.addEventListener;
      const listenerMap = new WeakMap<EventListenerOrEventListenerObject, EventListener>();

      proto.addEventListener = function (
        this: IdleDetectorLike,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ): void {
        if (type !== 'change' || !listener) {
          origAdd.call(this, type, listener, options);
          return;
        }
        let wrapped = listenerMap.get(listener);
        if (!wrapped) {
          wrapped = function (this: IdleDetectorLike, ev: Event): void {
            if (shouldKeepActive()) {
              return;
            }
            if (typeof listener === 'function') {
              listener.call(this, ev);
            } else {
              listener.handleEvent(ev);
            }
          };
          listenerMap.set(listener, wrapped);
        }
        origAdd.call(this, type, wrapped, options);
      };
    }
  } catch {
    // Ignore environments where IdleDetector prototype is frozen
  }
}

let activeLockRelease: (() => void) | null = null;
let lockRequestPending = false;

export function syncWebLockKeepAlive(shouldHoldLock: boolean): void {
  if (!shouldHoldLock) {
    if (activeLockRelease) {
      const release = activeLockRelease;
      activeLockRelease = null;
      release();
    }
    return;
  }

  if (activeLockRelease !== null || lockRequestPending) {
    return;
  }

  const win = getPageWindow();
  const locks = (win?.navigator as unknown as { locks?: LockManagerLike } | undefined)?.locks;
  if (typeof locks?.request !== 'function') {
    return;
  }

  lockRequestPending = true;
  void locks
    .request('tsp-presence-keepalive', { mode: 'shared' }, () => {
      return new Promise<void>((resolve) => {
        lockRequestPending = false;
        activeLockRelease = resolve;
      });
    })
    .catch(() => {
      lockRequestPending = false;
      activeLockRelease = null;
    });
}

let visibilityHookInstalled = false;
let rawHiddenGetter: (() => boolean) | null = null;
let rawHiddenDoc: Document | null = null;

export function isActuallyDocumentHidden(): boolean {
  if (rawHiddenGetter && rawHiddenDoc) {
    try {
      return Boolean(rawHiddenGetter.call(rawHiddenDoc));
    } catch {
      return false;
    }
  }
  if (typeof document !== 'undefined') {
    return Boolean(document.hidden);
  }
  return false;
}

export function installVisibilityKeepAlive(shouldKeepVisible: () => boolean): void {
  if (visibilityHookInstalled) {
    return;
  }
  visibilityHookInstalled = true;

  const pageWin = getPageWindow();
  installIdleDetectorKeepAlive(
    shouldKeepVisible,
    pageWin as unknown as Record<string, unknown> | null,
  );

  if (typeof document === 'undefined') {
    return;
  }

  const docs = new Set<Document>([document]);
  if (pageWin?.document) {
    docs.add(pageWin.document);
  }

  for (const targetDoc of docs) {
    try {
      const proto = Object.getPrototypeOf(targetDoc) as Document;
      const origHidden =
        Object.getOwnPropertyDescriptor(proto, 'hidden') ??
        Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
      const origState =
        Object.getOwnPropertyDescriptor(proto, 'visibilityState') ??
        Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
      const origHasFocus =
        typeof targetDoc.hasFocus === 'function' ? targetDoc.hasFocus.bind(targetDoc) : null;

      if (!rawHiddenGetter && origHidden?.get) {
        rawHiddenGetter = origHidden.get as () => boolean;
        rawHiddenDoc = targetDoc;
      }

      Object.defineProperty(targetDoc, 'hidden', {
        configurable: true,
        get: () => {
          if (shouldKeepVisible()) {
            return false;
          }
          return Boolean(origHidden?.get?.call(targetDoc));
        },
      });

      Object.defineProperty(targetDoc, 'visibilityState', {
        configurable: true,
        get: () => {
          if (shouldKeepVisible()) {
            return 'visible';
          }
          return String(origState?.get?.call(targetDoc) ?? 'visible');
        },
      });

      if (origHasFocus) {
        Object.defineProperty(targetDoc, 'hasFocus', {
          configurable: true,
          value: () => {
            if (shouldKeepVisible()) {
              return true;
            }
            return origHasFocus();
          },
        });
      }

      targetDoc.addEventListener(
        'visibilitychange',
        (event) => {
          if (shouldKeepVisible()) {
            event.stopImmediatePropagation();
          }
        },
        true,
      );
    } catch {
      // Ignore environments where document visibility descriptors are non-configurable
    }
  }
}
