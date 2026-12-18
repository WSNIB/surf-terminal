import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/styles/tokens.css'), 'utf8');

function hexToken(name: string): string | null {
  return new RegExp(`--${name}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(css)?.[1] ?? null;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

test('text on the accent colour meets WCAG AA (4.5:1)', (t) => {
  const accent = hexToken('accent');
  const onAccent = hexToken('on-accent');
  if (!accent || !onAccent) {
    t.skip('--accent / --on-accent are not plain #rrggbb values; check their contrast by hand');
    return;
  }
  const [hi, lo] = [luminance(accent), luminance(onAccent)].sort((a, b) => b - a) as [number, number];
  const ratio = (hi + 0.05) / (lo + 0.05);
  assert.ok(ratio >= 4.5, `--on-accent on --accent is ${ratio.toFixed(2)}:1, below 4.5:1`);
});

test('both themes are defined and the light theme overrides every base colour', () => {
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${selector} block missing`);
    return css.slice(start, css.indexOf('}', start));
  };
  const light = block("[data-theme='light']");
  for (const token of ['--bg', '--panel', '--raised', '--line', '--line-strong', '--fg', '--fg-2', '--fg-3', '--up', '--down', '--skeleton']) {
    assert.match(light, new RegExp(`${token}:`), `light theme does not set ${token}`);
  }
});

// oklch(L C h) → sRGB relative luminance (OKLab matrices from the CSS Color 4 spec).
function oklchLuminance(text: string): number {
  const [L, C, h] = text.trim().split(/\s+/).map(Number) as [number, number, number];
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v)));
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}

function themeToken(theme: 'dark' | 'light', name: string): string {
  const darkStart = css.indexOf(':root,');
  const lightStart = css.indexOf("[data-theme='light'] {");
  const block = (start: number) => css.slice(start, css.indexOf('}', start));
  const find = (text: string) => new RegExp(`--${name}:\\s*oklch\\(([^)/]+)\\)`).exec(text)?.[1];
  const value = (theme === 'light' ? find(block(lightStart)) : undefined) ?? find(block(darkStart));
  assert.ok(value, `--${name} is not a plain oklch() value in the ${theme} theme`);
  return value;
}

const contrast = (theme: 'dark' | 'light', fg: string, bg: string) => {
  const [hi, lo] = [oklchLuminance(themeToken(theme, fg)), oklchLuminance(themeToken(theme, bg))].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

test('text colours reach 4.5:1 and status dots 3:1 on every surface, in both themes', () => {
  for (const theme of ['dark', 'light'] as const) {
    for (const bg of ['bg', 'panel', 'raised']) {
      for (const fg of ['fg', 'fg-2', 'fg-3', 'up', 'down']) {
        const ratio = contrast(theme, fg, bg);
        assert.ok(ratio >= 4.5, `${theme}: --${fg} on --${bg} is ${ratio.toFixed(2)}:1`);
      }
      const warn = contrast(theme, 'warn', bg);
      assert.ok(warn >= 3, `${theme}: --warn on --${bg} is ${warn.toFixed(2)}:1`);
    }
  }
});
