/**
 * Tailwind colour-token guard.
 *
 * Every colour utility used in `web/src` (`text-*`, `bg-*`, `border-*`,
 * `from-*`, …) must map to a `--color-*` token declared in `src/index.css`.
 * Tailwind v4 only emits a class when the matching custom property exists, so a
 * token that was never declared silently renders the inherited text colour
 * instead of the intended one — an `ink-200` class was referenced 58 times
 * while no `--color-ink-200` existed.
 *
 * `src/lib/__tests__/color-tokens.test.ts` runs this over the real sources and
 * fails the build on any undeclared token.
 */

/** Shades every default palette colour defines (their 50–950 ramp). */
const SHADES: readonly string[] = [
  "50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950",
];

/** Colour utilities whose value comes from the `--color-*` namespace. */
const COLOR_PREFIXES = [
  "text",
  "bg",
  "border",
  "from",
  "via",
  "to",
  "ring",
  "fill",
  "stroke",
  "divide",
  "placeholder",
  "caret",
  "accent",
  "outline",
] as const;

const COLOR_PREFIX_PATTERN = COLOR_PREFIXES.join("|");

/**
 * Tailwind's built-in palette, mapped to the shades it actually defines. A
 * class using one of these namespaces only resolves when its shade is listed
 * here, so an undefined shade fails like any other unknown token.
 */
export const TAILWIND_DEFAULT_PALETTE: Readonly<Record<string, readonly string[]>> = {
  amber: SHADES, black: [], blue: SHADES, cyan: SHADES, current: [], emerald: SHADES,
  fuchsia: SHADES, gray: SHADES, green: SHADES, indigo: SHADES, inherit: [], lime: SHADES,
  neutral: SHADES, orange: SHADES, pink: SHADES, purple: SHADES, red: SHADES, rose: SHADES,
  sky: SHADES, slate: SHADES, stone: SHADES, teal: SHADES, transparent: [], violet: SHADES,
  white: [], yellow: SHADES, zinc: SHADES,
};

/** Tokens of the colour prefixes that are not colours at all. */
const NON_COLOR_TOKENS: ReadonlySet<string> = new Set([
  // text: sizes, alignment, wrapping, overflow
  "xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl",
  "micro", "caption", "body", "title", "label", "headline", "display",
  "left", "right", "center", "justify", "start", "end",
  "wrap", "nowrap", "balance", "pretty", "ellipsis", "clamp", "none",
  // border / divide / ring: widths, sides and styles
  "0", "1", "2", "4", "8", "solid", "dashed", "dotted", "double", "hidden",
  "x", "y", "t", "b", "l", "r", "s", "e", "inset",
  // background: box, attachment and repeat
  "fixed", "local", "scroll", "auto", "cover", "contain",
  "clip", "clip-border", "clip-padding", "clip-content", "clip-text",
  "repeat", "no-repeat", "repeat-x", "repeat-y", "repeat-round", "repeat-space",
  // gradients
  "gradient-to-t", "gradient-to-tr", "gradient-to-r", "gradient-to-br",
  "gradient-to-b", "gradient-to-bl", "gradient-to-l", "gradient-to-tl",
  "gradient-none",
]);

/** `focus:border-sky-400/60`, `bg-panel-raised`, `to-transparent` … */
const CLASS_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_$.-])((?:${COLOR_PREFIX_PATTERN})-[a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:/[0-9]+)?`,
  "g",
);

export interface UndeclaredColorToken {
  file: string;
  className: string;
  token: string;
}

/** Names of every `--color-*` token declared anywhere in the stylesheet. */
export function declaredColorTokens(css: string): ReadonlySet<string> {
  const declared = new Set<string>();
  const pattern = /--color-([a-zA-Z0-9-]+)\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) declared.add(match[1]);
  return declared;
}

/** `--color-*` declarations that carry a hex value, for contrast checks. */
export function declaredColorHexes(css: string): Map<string, string> {
  const values = new Map<string, string>();
  const pattern = /--color-([a-zA-Z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) values.set(match[1], match[2]);
  return values;
}

/** Tailwind colour classes in `source` whose token is not declared. */
export function findUndeclaredColorTokens(
  file: string,
  source: string,
  declared: ReadonlySet<string>,
): UndeclaredColorToken[] {
  const found: UndeclaredColorToken[] = [];
  const seen = new Set<string>();
  CLASS_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CLASS_PATTERN.exec(source)) !== null) {
    const className = match[1];
    // A side segment (`border-t-sky-400`) is not the colour token.
    const token = className.slice(className.indexOf("-") + 1).replace(/^[tblrxyse]-/, "");
    const namespace = token.split("-")[0];
    // Not a colour at all (size, alignment, gradient utility, …).
    if (NON_COLOR_TOKENS.has(token)) continue;
    // Tailwind's own palette resolves only for the shades it declares.
    const palette = TAILWIND_DEFAULT_PALETTE[namespace];
    if (palette && (palette.includes(token.slice(namespace.length + 1)) || token === namespace)) continue;
    if (declared.has(token)) continue;
    const key = `${file}:${className}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ file, className, token });
  }
  return found;
}

export function rgbChannels(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((char) => char + char)
          .join("")
      : value.slice(0, 6);
  return [0, 2, 4].map((index) => parseInt(full.slice(index, index + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number) => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.x contrast ratio between two hex colours (1–21). */
export function contrastRatio(a: string, b: string): number {
  const first = relativeLuminance(rgbChannels(a));
  const second = relativeLuminance(rgbChannels(b));
  const [light, dark] = first >= second ? [first, second] : [second, first];
  return (light + 0.05) / (dark + 0.05);
}