import { afterEach, describe, expect, it, vi } from 'vitest';
import { PilotEngine } from '../src/engine/stateMachine';
import { resetMemoryStoreForTests } from '../src/storage/gmBridge';
import { PilotStore } from '../src/storage/store';
import { PilotWidget } from '../src/ui/App';
import { PILOT_STYLES } from '../src/ui/styles';

interface FakeStyle {
  [key: string]: string | ((name: string, value: string) => void) | (() => void) | undefined;
  setProperty: (name: string, value: string) => void;
  removeProperty: (name: string) => void;
}

interface FakeElement {
  tagName: string;
  id: string;
  className: string;
  hidden: boolean;
  textContent: string;
  dataset: Record<string, string>;
  style: FakeStyle;
  attributes: Record<string, string>;
  children: FakeElement[];
  parentNode: FakeElement | null;
  isConnected: boolean;
  listeners: Record<string, Array<(ev: unknown) => void>>;
  appendChild: (child: FakeElement) => FakeElement;
  append: (...nodes: FakeElement[]) => void;
  replaceChildren: (...nodes: FakeElement[]) => void;
  remove: () => void;
  getAttribute: (k: string) => string | null;
  setAttribute: (k: string, v: string) => void;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  hasPointerCapture: (pointerId: number) => boolean;
  setPointerCapture: (pointerId: number) => void;
  releasePointerCapture: (pointerId: number) => void;
  dispatchEvent: (ev: unknown) => void;
  contains: (node: FakeElement | null) => boolean;
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
}

function createFakeStyle(): FakeStyle {
  const style: FakeStyle = {
    setProperty(name: string, value: string) {
      style[name] = value;
    },
    removeProperty(name: string) {
      delete style[name];
    },
  };
  return style;
}

function createFakeElement(tagName: string, ownerDoc: FakeDocument): FakeElement {
  const el: FakeElement = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    hidden: false,
    textContent: '',
    dataset: {},
    style: createFakeStyle(),
    attributes: {},
    children: [],
    parentNode: null,
    isConnected: false,
    listeners: {},
    appendChild(child: FakeElement) {
      child.parentNode = el;
      child.isConnected = el.isConnected;
      el.children.push(child);
      return child;
    },
    append(...nodes: FakeElement[]) {
      for (const n of nodes) {
        el.appendChild(n);
      }
    },
    replaceChildren(...nodes: FakeElement[]) {
      for (const c of el.children) {
        c.parentNode = null;
        c.isConnected = false;
      }
      el.children = [];
      for (const n of nodes) {
        el.appendChild(n);
      }
    },
    remove() {
      if (el.parentNode) {
        el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
        el.parentNode = null;
      }
      el.isConnected = false;
    },
    getAttribute(k: string) {
      return el.attributes[k] ?? null;
    },
    setAttribute(k: string, v: string) {
      el.attributes[k] = v;
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      el.listeners[type] = el.listeners[type] ?? [];
      el.listeners[type].push(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = el.listeners[type];
      if (list) {
        el.listeners[type] = list.filter((item) => item !== fn);
      }
    },
    hasPointerCapture() {
      return false;
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    dispatchEvent(ev: unknown) {
      const e = (ev ?? {}) as Record<string, unknown>;
      if (!e.target) {
        e.target = el;
      }
      for (const fn of [...(el.listeners[String(e.type ?? '')] ?? [])]) {
        fn(e);
      }
    },
    contains(node: FakeElement | null): boolean {
      if (!node) {
        return false;
      }
      if (node === el) {
        return true;
      }
      return el.children.some((c) => c.contains(node));
    },
    getBoundingClientRect: () => ({ left: 1100, top: 700, width: 140, height: 34 }),
  };
  void ownerDoc;
  return el;
}

interface FakeDocument {
  body: FakeElement;
  documentElement: FakeElement;
  readyState: string;
  activeElement: FakeElement | null;
  createElement: (tag: string) => FakeElement;
  createElementNS: (_ns: string, tag: string) => FakeElement;
  getElementById: (id: string) => FakeElement | null;
  querySelector: () => null;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
}

function collectByClass(root: FakeElement, cls: string, out: FakeElement[] = []): FakeElement[] {
  if (root.className.split(' ').includes(cls)) {
    out.push(root);
  }
  for (const ch of root.children) {
    collectByClass(ch, cls, out);
  }
  return out;
}

describe('PilotWidget Shadow DOM integration', () => {
  const globalObj = globalThis as Record<string, unknown>;
  const origDoc = globalObj.document;
  const origWin = globalObj.window;
  const origEl = globalObj.Element;
  const origIframe = globalObj.HTMLIFrameElement;
  const origMutationObserver = globalObj.MutationObserver;

  afterEach(() => {
    resetMemoryStoreForTests();
    globalObj.document = origDoc;
    globalObj.window = origWin;
    globalObj.Element = origEl;
    globalObj.HTMLIFrameElement = origIframe;
    globalObj.MutationObserver = origMutationObserver;
  });

  it('mounts shadow host, opens panel on pill click, switches tabs, and dismisses on Esc', () => {
    const docListeners: Record<string, Array<(ev: unknown) => void>> = {};
    const winListeners: Record<string, Array<(ev: unknown) => void>> = {};
    const doc: FakeDocument = {
      body: undefined as unknown as FakeElement,
      documentElement: undefined as unknown as FakeElement,
      readyState: 'complete',
      activeElement: null,
      createElement(tag: string) {
        return createFakeElement(tag, doc);
      },
      createElementNS(_ns: string, tag: string) {
        return createFakeElement(tag, doc);
      },
      getElementById(id: string) {
        const match = doc.body.children.find((c) => c.id === id);
        return match ?? null;
      },
      querySelector: () => null,
      addEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners[type] = docListeners[type] ?? [];
        docListeners[type].push(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners[type] = (docListeners[type] ?? []).filter((f) => f !== fn);
      },
    };
    doc.body = createFakeElement('body', doc);
    doc.body.isConnected = true;
    doc.documentElement = createFakeElement('html', doc);

    class FakeElementClass {}
    class FakeIframeClass extends FakeElementClass {}

    const win = {
      innerWidth: 1280,
      innerHeight: 800,
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      addEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners[type] = winListeners[type] ?? [];
        winListeners[type].push(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners[type] = (winListeners[type] ?? []).filter((f) => f !== fn);
      },
    };

    class FakeMutationObserver {
      observe(): void {}
      disconnect(): void {}
      takeRecords(): unknown[] {
        return [];
      }
    }

    globalObj.Element = FakeElementClass;
    globalObj.HTMLIFrameElement = FakeIframeClass;
    globalObj.MutationObserver = FakeMutationObserver;
    globalObj.document = doc;
    globalObj.window = win;

    const store = new PilotStore();
    store.updateUi({ minimized: true });
    const engine = new PilotEngine(store, {
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
      resetPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
    });
    const widget = new PilotWidget(store, engine);
    widget.mount();

    const host = doc.getElementById('tsp-shadow-host') as FakeElement & {
      shadowRoot: FakeElement;
      classList: { toggle: (c: string, force?: boolean) => void };
    };
    expect(host).not.toBeNull();

    const pills = collectByClass(host.shadowRoot, 'tsp-pill');
    expect(pills.length).toBe(1);
    pills[0]?.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 1120,
      clientY: 710,
      pointerId: 1,
    });
    pills[0]?.dispatchEvent({ type: 'pointerup', pointerId: 1 });
    expect(store.getState().ui.minimized).toBe(false);

    const tabs = collectByClass(host.shadowRoot, 'tsp-tab');
    const macrosTab = tabs.find((t) => t.textContent === 'Macros');
    macrosTab?.dispatchEvent({ type: 'click' });
    expect(store.getState().ui.activeTab).toBe('macros');

    for (const fn of [...(winListeners.keydown ?? [])]) {
      fn({
        key: 'Escape',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: null,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
    }
    expect(store.getState().ui.minimized).toBe(true);

    widget.dispose();
    engine.stop();
  });

  it('opens clickable quick menu and dismisses it on outside click', () => {
    const docListeners: Record<string, Array<(ev: unknown) => void>> = {};
    const winListeners: Record<string, Array<(ev: unknown) => void>> = {};
    const doc: FakeDocument = {
      body: undefined as unknown as FakeElement,
      documentElement: undefined as unknown as FakeElement,
      readyState: 'complete',
      activeElement: null,
      createElement(tag: string) {
        return createFakeElement(tag, doc);
      },
      createElementNS(_ns: string, tag: string) {
        return createFakeElement(tag, doc);
      },
      getElementById(id: string) {
        const match = doc.body.children.find((c) => c.id === id);
        return match ?? null;
      },
      querySelector: () => null,
      addEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners[type] = docListeners[type] ?? [];
        docListeners[type].push(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners[type] = (docListeners[type] ?? []).filter((f) => f !== fn);
      },
    };
    doc.body = createFakeElement('body', doc);
    doc.body.isConnected = true;
    doc.documentElement = createFakeElement('html', doc);

    class FakeElementClass {}
    class FakeIframeClass extends FakeElementClass {}

    const win = {
      innerWidth: 1280,
      innerHeight: 800,
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      addEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners[type] = winListeners[type] ?? [];
        winListeners[type].push(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners[type] = (winListeners[type] ?? []).filter((f) => f !== fn);
      },
    };

    class FakeMutationObserver {
      observe(): void {}
      disconnect(): void {}
      takeRecords(): unknown[] {
        return [];
      }
    }

    globalObj.Element = FakeElementClass;
    globalObj.HTMLIFrameElement = FakeIframeClass;
    globalObj.MutationObserver = FakeMutationObserver;
    globalObj.document = doc;
    globalObj.window = win;

    // Styles must re-enable pointer-events on the floating quick menu inside Shadow DOM
    const menuCssBlock = PILOT_STYLES.slice(PILOT_STYLES.indexOf('.tsp-quick-menu {'));
    expect(menuCssBlock.slice(0, menuCssBlock.indexOf('}'))).toContain('pointer-events: auto;');

    const store = new PilotStore();
    store.updateUi({ minimized: true });
    const engine = new PilotEngine(store, {
      hasPresenceToken: () => true,
      pushPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
      resetPresence: vi.fn(async () => ({ ok: true, httpStatus: 200, error: null })),
    });
    const widget = new PilotWidget(store, engine);
    widget.mount();

    const host = doc.getElementById('tsp-shadow-host') as FakeElement & {
      shadowRoot: FakeElement;
    };
    const pill = collectByClass(host.shadowRoot, 'tsp-pill')[0];
    const quickMenu = collectByClass(host.shadowRoot, 'tsp-quick-menu')[0];
    expect(pill).toBeDefined();
    expect(quickMenu).toBeDefined();

    // Right-click opens menu
    pill?.dispatchEvent({
      type: 'contextmenu',
      clientX: 1120,
      clientY: 710,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    expect(quickMenu?.hidden).toBe(false);

    // Clicking a menu item does not get swallowed by outside-dismiss and activates Fixed Available
    const items = collectByClass(quickMenu as FakeElement, 'tsp-menu-item');
    const fixedAvailBtn = items.find((btn) =>
      btn.children.some((c) => c.children.some((g) => g.textContent === 'Fixed Available')),
    );
    expect(fixedAvailBtn).toBeDefined();
    for (const fn of [...(winListeners.pointerdown ?? [])]) {
      fn({
        isTrusted: true,
        target: fixedAvailBtn,
        composedPath: () => [fixedAvailBtn, quickMenu, host],
      });
    }
    expect(quickMenu?.hidden).toBe(false);
    fixedAvailBtn?.dispatchEvent({ type: 'click' });
    expect(quickMenu?.hidden).toBe(true);
    expect(store.getState().mode).toBe('fixed');
    expect(store.getState().fixedStatus).toBe('Available');

    // Re-open menu while panel stays minimized, then click outside in Teams -> hides menu
    pill?.dispatchEvent({
      type: 'contextmenu',
      clientX: 1120,
      clientY: 710,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    expect(quickMenu?.hidden).toBe(false);
    const outsideNode = createFakeElement('div', doc);
    for (const fn of [...(winListeners.pointerdown ?? [])]) {
      fn({
        isTrusted: true,
        target: outsideNode,
        composedPath: () => [outsideNode, doc.body],
      });
    }
    expect(quickMenu?.hidden).toBe(true);

    widget.dispose();
    engine.stop();
  });
});
