export type TickCallback = () => void;

export interface TrustedTypesPolicyLike {
  createScriptURL?: (input: string) => unknown;
}

export interface TrustedTypesFactoryLike {
  createPolicy: (
    policyName: string,
    rules: {
      createScriptURL?: (input: string) => string;
    },
  ) => TrustedTypesPolicyLike;
}

const WORKER_SCRIPT = [
  'let timerId = null;',
  'self.onmessage = (event) => {',
  '  const data = event.data || {};',
  '  if (data.command === "start") {',
  '    if (timerId !== null) clearInterval(timerId);',
  '    timerId = setInterval(() => self.postMessage("tick"), data.intervalMs);',
  '  } else if (data.command === "stop") {',
  '    if (timerId !== null) {',
  '      clearInterval(timerId);',
  '      timerId = null;',
  '    }',
  '  }',
  '};',
].join('\n');

let cachedWorkerPolicy: TrustedTypesPolicyLike | null | undefined;

function getWorkerScriptUrlPolicy(): TrustedTypesPolicyLike | null {
  if (cachedWorkerPolicy !== undefined) {
    return cachedWorkerPolicy;
  }

  const tt = (globalThis as { trustedTypes?: TrustedTypesFactoryLike }).trustedTypes;
  if (!tt || typeof tt.createPolicy !== 'function') {
    cachedWorkerPolicy = null;
    return null;
  }

  try {
    cachedWorkerPolicy = tt.createPolicy('teams-status-pilot-worker', {
      createScriptURL: (input: string) => input,
    });
  } catch {
    cachedWorkerPolicy = null;
  }

  return cachedWorkerPolicy;
}

export function resolveWorkerScriptUrl(rawBlobUrl: string): string | unknown {
  const policy = getWorkerScriptUrlPolicy();
  if (policy && typeof policy.createScriptURL === 'function') {
    return policy.createScriptURL(rawBlobUrl);
  }
  return rawBlobUrl;
}

export class WorkerTimer {
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private fallbackTimerId: ReturnType<typeof setInterval> | null = null;
  private running = false;

  start(intervalMs: number, onTick: TickCallback): void {
    this.stop();
    const safeInterval = Math.max(250, Math.round(intervalMs));
    this.running = true;

    const canUseBlobWorker =
      typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined';
    if (canUseBlobWorker) {
      try {
        const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
        this.blobUrl = URL.createObjectURL(blob);
        const scriptUrl = resolveWorkerScriptUrl(this.blobUrl) as string;
        this.worker = new Worker(scriptUrl);
        this.worker.onmessage = () => {
          if (this.running) {
            onTick();
          }
        };
        this.worker.onerror = () => {
          this.cleanupWorker();
          if (this.running && this.fallbackTimerId === null) {
            this.fallbackTimerId = setInterval(onTick, safeInterval);
          }
        };
        this.worker.postMessage({ command: 'start', intervalMs: safeInterval });
        return;
      } catch {
        this.cleanupWorker();
      }
    }

    this.fallbackTimerId = setInterval(onTick, safeInterval);
  }

  stop(): void {
    this.running = false;
    if (this.worker) {
      try {
        this.worker.postMessage({ command: 'stop' });
      } catch {
        // Ignore worker postMessage errors during teardown
      }
    }
    this.cleanupWorker();

    if (this.fallbackTimerId !== null) {
      clearInterval(this.fallbackTimerId);
      this.fallbackTimerId = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private cleanupWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.blobUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
  }
}

let visibilityHookInstalled = false;

export function installVisibilityKeepAlive(shouldKeepVisible: () => boolean): void {
  if (visibilityHookInstalled || typeof document === 'undefined') {
    return;
  }
  visibilityHookInstalled = true;

  try {
    const proto = Document.prototype;
    const origHidden = Object.getOwnPropertyDescriptor(proto, 'hidden');
    const origState = Object.getOwnPropertyDescriptor(proto, 'visibilityState');

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => {
        if (shouldKeepVisible()) {
          return false;
        }
        return origHidden?.get ? Boolean(origHidden.get.call(document)) : false;
      },
    });

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => {
        if (shouldKeepVisible()) {
          return 'visible';
        }
        return origState?.get ? String(origState.get.call(document)) : 'visible';
      },
    });

    document.addEventListener(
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
