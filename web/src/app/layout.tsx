import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "SpinFlow — Smart Laundromat Booking & NoSQL Analytics",
  description:
    "Smart laundromat queue booking, Graceful Turnover holding slots, Virtual IoT simulator, and MongoDB NoSQL analytics.",
  manifest: "/manifest.json",
};

export const viewport: Viewport = {
  themeColor: "#09090f",
  width: "device-width",
  initialScale: 1,
};

interface RootLayoutProps {
  children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="th" className="dark">
      <body className="sf-aurora-bg min-h-screen text-slate-100 antialiased selection:bg-cyan-500/30 selection:text-cyan-100">
        {children}
      </body>
    </html>
  );
}
