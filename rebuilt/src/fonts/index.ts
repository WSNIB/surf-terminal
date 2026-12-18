// Fonts ship with the app (SIL OFL 1.1, see OFL.txt): no request leaves
// 127.0.0.1 for a font. Put both `.variable` class names on <html>; the
// stylesheets read them as --font-sans and --font-mono.
import localFont from 'next/font/local';

export const fontSans = localFont({
  src: './Geist-Variable.woff2',
  variable: '--font-sans',
  weight: '100 900',
  display: 'swap',
  fallback: ['PingFang SC', 'Noto Sans SC', 'system-ui', 'sans-serif'],
});

export const fontMono = localFont({
  src: './JetBrainsMono-Variable.woff2',
  variable: '--font-mono',
  weight: '100 800',
  display: 'swap',
  fallback: ['ui-monospace', 'Menlo', 'monospace'],
});

export const fontVariables = `${fontSans.variable} ${fontMono.variable}`;
