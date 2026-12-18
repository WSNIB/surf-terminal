import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ThemeScript } from '@/components/shell/theme-script';
import { fontVariables } from '@/fonts';
import '@/styles/tokens.css';
import '@/styles/ui.css';
import './globals.css';

export const metadata: Metadata = {
  title: 'Surf 清算终端',
  description: '全网一级链上与二级交易所清算点、强平带分析终端（Surf Dev Kit）。',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // ThemeScript sets data-theme before React loads, hence suppressHydrationWarning.
    <html lang="zh-CN" className={fontVariables} suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body>{children}</body>
    </html>
  );
}
