import { PRESENCE_META, type PresenceStatus } from '../types';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgRoot(size: number, viewBox = '0 0 16 16'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function addSvgEl(parent: SVGElement, tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    el.setAttribute(key, val);
  }
  parent.appendChild(el);
  return el;
}

export function createPresenceBadgeSvg(status: PresenceStatus | null, size = 14): SVGSVGElement {
  const svg = createSvgRoot(size);

  if (status === null) {
    addSvgEl(svg, 'circle', {
      cx: '8',
      cy: '8',
      r: '6.25',
      stroke: '#8a8886',
      'stroke-width': '1.6',
      'stroke-dasharray': '2.2 2.2',
    });
    return svg;
  }

  const color = PRESENCE_META[status].color;

  if (status === 'Offline') {
    addSvgEl(svg, 'circle', {
      cx: '8',
      cy: '8',
      r: '6.25',
      stroke: color,
      'stroke-width': '1.7',
    });
    addSvgEl(svg, 'path', {
      d: 'M5.6 5.6L10.4 10.4M10.4 5.6L5.6 10.4',
      stroke: color,
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
    });
    return svg;
  }

  addSvgEl(svg, 'circle', {
    cx: '8',
    cy: '8',
    r: '7',
    fill: color,
  });

  if (status === 'Available') {
    addSvgEl(svg, 'path', {
      d: 'M4.8 8.2L7.0 10.4L11.3 5.8',
      stroke: '#ffffff',
      'stroke-width': '1.7',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
  } else if (status === 'DoNotDisturb') {
    addSvgEl(svg, 'path', {
      d: 'M4.8 8H11.2',
      stroke: '#ffffff',
      'stroke-width': '1.8',
      'stroke-linecap': 'round',
    });
  } else if (status === 'BeRightBack' || status === 'Away') {
    addSvgEl(svg, 'path', {
      d: 'M8 4.6V8.2L10.5 9.7',
      stroke: '#1f1f1f',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
  }

  return svg;
}

export type UiIconName = 'close' | 'play' | 'trash' | 'sync' | 'eyeOff' | 'copy';

export function createUiIconSvg(name: UiIconName, size = 14): SVGSVGElement {
  const svg = createSvgRoot(size);

  if (name === 'close') {
    addSvgEl(svg, 'path', {
      d: 'M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
    });
  } else if (name === 'play') {
    addSvgEl(svg, 'path', {
      d: 'M5.2 3.8L12.2 8L5.2 12.2V3.8Z',
      fill: 'currentColor',
    });
  } else if (name === 'trash') {
    addSvgEl(svg, 'path', {
      d: 'M3.5 4.8H12.5M6.2 4.8V3.5H9.8V4.8M5 4.8L5.5 12.5H10.5L11 4.8',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
  } else if (name === 'sync') {
    addSvgEl(svg, 'path', {
      d: 'M12.5 8A4.5 4.5 0 1 1 11.1 4.7M12.5 3.3V5.5H10.3',
      stroke: 'currentColor',
      'stroke-width': '1.45',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
  } else if (name === 'eyeOff') {
    addSvgEl(svg, 'path', {
      d: 'M2.5 8C4 5.2 6 4 8 4C10 4 12 5.2 13.5 8C12 10.8 10 12 8 12C6 12 4 10.8 2.5 8ZM3 3L13 13',
      stroke: 'currentColor',
      'stroke-width': '1.4',
      'stroke-linecap': 'round',
    });
  } else if (name === 'copy') {
    addSvgEl(svg, 'rect', {
      x: '5.2',
      y: '5.2',
      width: '7.3',
      height: '7.3',
      rx: '1.3',
      stroke: 'currentColor',
      'stroke-width': '1.35',
    });
    addSvgEl(svg, 'path', {
      d: 'M3.5 10.5V4.2C3.5 3.8 3.8 3.5 4.2 3.5H10.5',
      stroke: 'currentColor',
      'stroke-width': '1.35',
      'stroke-linecap': 'round',
    });
  }

  return svg;
}
