declare function GM_getValue<T = unknown>(key: string, defaultValue?: T): T;
declare function GM_setValue<T = unknown>(key: string, value: T): void;
declare function GM_deleteValue(key: string): void;
declare function GM_addValueChangeListener<T = unknown>(
  key: string,
  callback: (
    key: string,
    oldValue: T | undefined,
    newValue: T | undefined,
    remote: boolean,
  ) => void,
): string | number;
declare function GM_removeValueChangeListener(listenerId: string | number): void;
declare function GM_registerMenuCommand(
  caption: string,
  onClick: () => void,
  options?: {
    accessKey?: string;
    autoClose?: boolean;
    id?: string;
    title?: string;
  },
): string | number;
declare function GM_setClipboard(data: string, type?: string): void;
declare const unsafeWindow: Window & typeof globalThis;
