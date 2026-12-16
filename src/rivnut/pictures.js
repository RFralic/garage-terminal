// Pictures of the riv nut body styles (Riv Nut Chart), so you can tell which one you have.
// Each is a side view (flat head on top, body below) and an end view looking up the body,
// drawn in currentColor so they follow light and dark mode. Decorative: the button names the style.

const HEX = (cx, cy, r) => Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 3) * i;
  return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
}).join(' ');

// shared: the head (flange) seen from the side, and the threaded hole in the end view
const head = '<rect x="8" y="10" width="56" height="8" rx="2" class="rn-solid"/>';
const bore = '<circle cx="100" cy="42" r="6" class="rn-hole"/>';
const thread = '<path d="M30 24h12M30 30h12M30 36h12M30 42h12" class="rn-thin"/>'; // threads hinted inside

/** body: the part under the head; end: the end-view shape. */
const BODY = {
  knurled: {
    side: '<path d="M22 18h28v38c0 4-3 6-6 6H28c-3 0-6-2-6-6z" class="rn-fill"/>'
      + '<path d="M25 19v24M29 19v24M33 19v24M37 19v24M41 19v24M45 19v24M48 19v24" class="rn-rib"/>',
    end: '<circle cx="100" cy="42" r="20" class="rn-fill"/>'
      + Array.from({ length: 20 }, (_, i) => { const a = (Math.PI * 2 * i) / 20; return `<path d="M${(100 + 17 * Math.cos(a)).toFixed(1)} ${(42 + 17 * Math.sin(a)).toFixed(1)}L${(100 + 22 * Math.cos(a)).toFixed(1)} ${(42 + 22 * Math.sin(a)).toFixed(1)}" class="rn-rib"/>`; }).join(''),
  },
  smooth: {
    side: '<path d="M22 18h28v38c0 4-3 6-6 6H28c-3 0-6-2-6-6z" class="rn-fill"/>',
    end: '<circle cx="100" cy="42" r="20" class="rn-fill"/>',
  },
  halfhex: {
    side: '<path d="M19 18h34v22H19z" class="rn-fill"/><path d="M28 18v22M44 18v22" class="rn-face"/>'
      + '<path d="M22 40h28v16c0 4-3 6-6 6H28c-3 0-6-2-6-6z" class="rn-fill"/>',
    end: `<polygon points="${HEX(100, 42, 22)}" class="rn-fill"/><circle cx="100" cy="42" r="17" class="rn-thin"/>`,
  },
  hex: {
    side: '<path d="M19 18h34v40c0 3-2 4-5 4H24c-3 0-5-1-5-4z" class="rn-fill"/><path d="M28 18v44M44 18v44" class="rn-face"/>',
    end: `<polygon points="${HEX(100, 42, 22)}" class="rn-fill"/>`,
  },
};

/** The picture for a style key: knurled, smooth, halfhex, hex. */
export function styleSvg(key) {
  const b = BODY[key] || BODY.knurled;
  return `<svg class="rn-pic" viewBox="0 0 128 72" aria-hidden="true" focusable="false">
    <g>${b.side}${head}${thread}</g>
    <path d="M70 42h6" class="rn-thin"/>
    <g>${b.end}${bore}</g>
  </svg>`;
}

/** How to tell each one apart, in plain words. */
export const HOW_TO_TELL = {
  knurled: 'Round body with straight ribs running down it under the head. The ribs bite into the hole so it won\'t spin. This is the one in most kits.',
  smooth: 'Round body, smooth all the way down with no ribs.',
  halfhex: 'Six flat sides just under the head, then round below. Goes in a round hole.',
  hex: 'Six flat sides all the way down the body. Needs a hex-shaped hole.',
};
