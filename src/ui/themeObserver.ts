export type FluentThemeKind = 'light' | 'dark' | 'high-contrast';

interface ThemePalette {
  bg1: string;
  bg2: string;
  bg3: string;
  bgHover: string;
  fg1: string;
  fg2: string;
  fg3: string;
  stroke1: string;
  stroke2: string;
  brand: string;
  brandHover: string;
  brandFg: string;
  shadow: string;
}

const LIGHT_PALETTE: ThemePalette = {
  bg1: '#ffffff',
  bg2: '#fafafa',
  bg3: '#f5f5f5',
  bgHover: '#f0f0f0',
  fg1: '#242424',
  fg2: '#616161',
  fg3: '#707070',
  stroke1: '#d1d1d1',
  stroke2: '#e0e0e0',
  brand: '#5b5fc7',
  brandHover: '#4f52b2',
  brandFg: '#ffffff',
  shadow: '0 8px 24px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.08)',
};

const DARK_PALETTE: ThemePalette = {
  bg1: '#292929',
  bg2: '#1f1f1f',
  bg3: '#141414',
  bgHover: '#333333',
  fg1: '#ffffff',
  fg2: '#d6d6d6',
  fg3: '#adadad',
  stroke1: '#424242',
  stroke2: '#333333',
  brand: '#7f85f5',
  brandHover: '#9299f7',
  brandFg: '#141414',
  shadow: '0 10px 28px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.32)',
};

const HIGH_CONTRAST_PALETTE: ThemePalette = {
  bg1: '#000000',
  bg2: '#0a0a0a',
  bg3: '#000000',
  bgHover: '#1a1a1a',
  fg1: '#ffffff',
  fg2: '#ffff00',
  fg3: '#ffffff',
  stroke1: '#ffffff',
  stroke2: '#ffffff',
  brand: '#1aebff',
  brandHover: '#7cf4ff',
  brandFg: '#000000',
  shadow: '0 0 0 1px #ffffff',
};

export function parseRgbLuminance(cssColor: string): number | null {
  const trimmed = cssColor.trim();
  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
  if (rgbMatch) {
    if (rgbMatch[4] !== undefined && Number(rgbMatch[4]) === 0) {
      return null;
    }
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1] ?? '';
    const full = raw.length === 3 ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}` : raw;
    const r = Number.parseInt(full.slice(0, 2), 16);
    const g = Number.parseInt(full.slice(2, 4), 16);
    const b = Number.parseInt(full.slice(4, 6), 16);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  return null;
}

export function inferFluentThemeKind(params: {
  classNames: string;
  backgroundSample: string;
  prefersDark: boolean;
  forcedColors: boolean;
}): FluentThemeKind {
  if (params.forcedColors || /high[-_]?contrast|contrast/i.test(params.classNames)) {
    return 'high-contrast';
  }
  if (/dark/i.test(params.classNames)) {
    return 'dark';
  }
  if (/light|default/i.test(params.classNames) && !/dark/i.test(params.classNames)) {
    const lum = parseRgbLuminance(params.backgroundSample);
    if (lum !== null && lum < 0.35) {
      return 'dark';
    }
    return 'light';
  }

  const lum = parseRgbLuminance(params.backgroundSample);
  if (lum !== null) {
    return lum < 0.42 ? 'dark' : 'light';
  }

  return params.prefersDark ? 'dark' : 'light';
}

function readToken(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  if (!style) {
    return fallback;
  }
  const value = style.getPropertyValue(name).trim();
  return value.length > 0 ? value : fallback;
}

export function attachTeamsThemeSync(hostElement: HTMLElement): () => void {
  const applyTheme = (): void => {
    const provider =
      document.querySelector<HTMLElement>('.fui-FluentProvider') ??
      document.body ??
      document.documentElement;

    const computed = provider ? window.getComputedStyle(provider) : null;
    const bodyStyle = document.body ? window.getComputedStyle(document.body) : computed;

    const classBlob = [
      document.documentElement?.className ?? '',
      document.body?.className ?? '',
      provider?.className ?? '',
      document.body?.getAttribute('data-theme') ?? '',
    ].join(' ');

    const bgSample =
      readToken(computed, '--colorNeutralBackground1', '') || bodyStyle?.backgroundColor || '';

    const prefersDark =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    const forcedColors =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(forced-colors: active)').matches;

    const kind = inferFluentThemeKind({
      classNames: classBlob,
      backgroundSample: bgSample,
      prefersDark,
      forcedColors,
    });

    const fallback =
      kind === 'high-contrast'
        ? HIGH_CONTRAST_PALETTE
        : kind === 'dark'
          ? DARK_PALETTE
          : LIGHT_PALETTE;

    hostElement.dataset.theme = kind;
    hostElement.style.setProperty(
      '--tsp-bg-1',
      readToken(computed, '--colorNeutralBackground1', fallback.bg1),
    );
    hostElement.style.setProperty(
      '--tsp-bg-2',
      readToken(computed, '--colorNeutralBackground2', fallback.bg2),
    );
    hostElement.style.setProperty(
      '--tsp-bg-3',
      readToken(computed, '--colorNeutralBackground3', fallback.bg3),
    );
    hostElement.style.setProperty(
      '--tsp-bg-hover',
      readToken(computed, '--colorNeutralBackground1Hover', fallback.bgHover),
    );
    hostElement.style.setProperty(
      '--tsp-fg-1',
      readToken(computed, '--colorNeutralForeground1', fallback.fg1),
    );
    hostElement.style.setProperty(
      '--tsp-fg-2',
      readToken(computed, '--colorNeutralForeground2', fallback.fg2),
    );
    hostElement.style.setProperty(
      '--tsp-fg-3',
      readToken(computed, '--colorNeutralForeground3', fallback.fg3),
    );
    hostElement.style.setProperty(
      '--tsp-stroke-1',
      readToken(computed, '--colorNeutralStroke1', fallback.stroke1),
    );
    hostElement.style.setProperty(
      '--tsp-stroke-2',
      readToken(computed, '--colorNeutralStroke2', fallback.stroke2),
    );
    hostElement.style.setProperty(
      '--tsp-brand',
      readToken(computed, '--colorBrandBackground', fallback.brand),
    );
    hostElement.style.setProperty(
      '--tsp-brand-hover',
      readToken(computed, '--colorBrandBackgroundHover', fallback.brandHover),
    );
    hostElement.style.setProperty(
      '--tsp-brand-fg',
      readToken(computed, '--colorNeutralForegroundOnBrand', fallback.brandFg),
    );
    hostElement.style.setProperty(
      '--tsp-shadow',
      readToken(computed, '--shadow16', fallback.shadow),
    );
  };

  applyTheme();

  const observer = new MutationObserver(() => {
    applyTheme();
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
  }
  if (document.body) {
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
  }

  const mediaQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
  const onMediaChange = (): void => {
    applyTheme();
  };
  mediaQuery?.addEventListener('change', onMediaChange);

  const pollId = window.setInterval(applyTheme, 10_000);

  return () => {
    observer.disconnect();
    mediaQuery?.removeEventListener('change', onMediaChange);
    window.clearInterval(pollId);
  };
}
