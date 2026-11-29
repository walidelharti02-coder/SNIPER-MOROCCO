import type { Metadata, Viewport } from "next";
import { Cairo } from "next/font/google";
import "./globals.css";

const cairo = Cairo({ subsets: ["arabic", "latin"], weight: ["500", "700", "900"], display: "swap", variable: "--font-cairo" });

export const metadata: Metadata = {
  title: "Atlas Hawk: Sniper 2026 — صقر الأطلس: القناص",
  description: "Mobile-first 3D tactical sniper game: 5 Moroccan story missions, real ballistics, thermal & night vision, slow-motion Bullet Cam.",
  applicationName: "Atlas Hawk",
  manifest: "/manifest.json",
  appleWebApp: { capable: true, title: "Atlas Hawk", statusBarStyle: "black-translucent" },
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0a0606",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ar" dir="rtl" className={cairo.variable}>
      <body className={`${cairo.className} antialiased`}>{children}</body>
    </html>
  );
}
