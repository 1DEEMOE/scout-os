import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import { BRAND } from "@/brand";
import { Frame } from "./frame";
import { NAV_BOOT, THEME_BOOT } from "./boot";
import { nonceFromCsp } from "@/server/csp";
import "./globals.css";

// Inter (SIL OFL 1.1, licence beside the file). Self-hosted variable font: no third-party request,
// and `adjustFontFallback` sizes the system fallback to match so the swap does not move the layout.
const inter = localFont({
  src: "../fonts/Inter-latin-wght.woff2",
  variable: "--font-inter",
  display: "swap",
  weight: "100 900",
  adjustFontFallback: "Arial",
  fallback: ["ui-sans-serif", "system-ui", "Segoe UI", "sans-serif"],
});

export const metadata: Metadata = {
  metadataBase: process.env.BETTER_AUTH_URL ? new URL(process.env.BETTER_AUTH_URL) : undefined,
  title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
  description: BRAND.promise,
  applicationName: BRAND.name,
  robots: { index: false, follow: false },
  icons: {
    icon: [
      { url: "/brand/favicon.ico", sizes: "any" },
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
    ],
    apple: "/brand/apple-touch-icon.png",
  },
  appleWebApp: { capable: true, title: BRAND.wordmark, statusBarStyle: "black-translucent" },
  openGraph: {
    title: BRAND.name,
    description: BRAND.tagline,
    siteName: BRAND.name,
    images: [{ url: "/brand/og-image.png", width: 1200, height: 630, alt: BRAND.wordmark }],
  },
  twitter: { card: "summary_large_image", title: BRAND.name, description: BRAND.tagline, images: ["/brand/og-image.png"] },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: BRAND.colors.emerald },
    { media: "(prefers-color-scheme: dark)", color: BRAND.colors.emerald },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The nonce comes from the CSP header middleware stamped on this request;
  // without it this inline script would be blocked by the very policy it is
  // exempted from. Reading headers() makes every page dynamic, which this app
  // already is (every route is session-dependent).
  const nonce = nonceFromCsp((await headers()).get("content-security-policy"));
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_BOOT + NAV_BOOT }} />
      </head>
      <body className="min-h-screen font-sans antialiased">
        <Frame>{children}</Frame>
      </body>
    </html>
  );
}
