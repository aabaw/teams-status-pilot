export type TickCallback = () => void;

export interface TrustedScriptUrlPolicyLike {
  createScriptURL?: (input: string) => unknown;
}

export interface TrustedTypesFactoryLike {
  createPolicy: (
    policyName: string,
    rules: {
      createScriptURL?: (input: string) => string;
    },
  ) => TrustedScriptUrlPolicyLike;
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

const TEAMS_WORKER_POLICY_NAMES: readonly string[] = [
  '@msteams/services-utilities-worker-loader#calling-worker',
  '@msteams/core-cdl-worker-common#create-cdl-worker',
  '@msteams/core-services-telemetry-worker#TelemetryWorker',
  '@1js/midgard-trusted-types',
];

let cachedWorkerPolicy: TrustedScriptUrlPolicyLike | null | undefined;

function getWorkerScriptUrlPolicy(): TrustedScriptUrlPolicyLike | null {
  if (cachedWorkerPolicy !== undefined) {
    return cachedWorkerPolicy;
  }

  const pageRealm =
    typeof unsafeWindow !== 'undefined'
      ? (unsafeWindow as unknown as { trustedTypes?: TrustedTypesFactoryLike })
      : null;
  const tt =
    pageRealm?.trustedTypes ??
    (globalThis as { trustedTypes?: TrustedTypesFactoryLike }).trustedTypes;
  if (typeof tt?.createPolicy !== 'function') {
    cachedWorkerPolicy = null;
    return null;
  }

  // Only attempt policy names explicitly allowed by Teams' CSP allowlist;
  // do not call createPolicy with arbitrary/unlisted names because CSP reports violations.
  for (const policyName of TEAMS_WORKER_POLICY_NAMES) {
    try {
      const policy = tt.createPolicy(policyName, {
        createScriptURL: (input: string) => input,
      });
      if (typeof policy?.createScriptURL === 'function') {
        cachedWorkerPolicy = policy;
        return cachedWorkerPolicy;
      }
    } catch {
      // Try next allowlisted policy name if already registered or rejected
    }
  }

  cachedWorkerPolicy = null;
  return null;
}

export function resetWorkerScriptUrlPolicyForTests(): void {
  cachedWorkerPolicy = undefined;
}

export function resolveWorkerScriptUrl(rawBlobUrl: string): string | unknown {
  const policy = getWorkerScriptUrlPolicy();
  if (typeof policy?.createScriptURL === 'function') {
    return policy.createScriptURL(rawBlobUrl);
  }
  return null;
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
        const scriptUrl = resolveWorkerScriptUrl(this.blobUrl);
        if (scriptUrl === null || scriptUrl === undefined) {
          this.cleanupWorker();
        } else {
          this.worker = new Worker(scriptUrl as string);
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
        }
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

  const docs = new Set<Document>([document]);
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow.document) {
    docs.add(unsafeWindow.document);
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

      Object.defineProperty(targetDoc, 'hidden', {
        configurable: true,
        get: () => {
          if (shouldKeepVisible()) {
            return false;
          }
          return origHidden?.get ? Boolean(origHidden.get.call(targetDoc)) : false;
        },
      });

      Object.defineProperty(targetDoc, 'visibilityState', {
        configurable: true,
        get: () => {
          if (shouldKeepVisible()) {
            return 'visible';
          }
          return origState?.get ? String(origState.get.call(targetDoc)) : 'visible';
        },
      });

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
