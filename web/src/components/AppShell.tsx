"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

interface NavItem {
  href: string;
  label: string;
}

const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Overview" },
  { href: "/book", label: "Customer /book" },
  { href: "/owner", label: "Owner /owner" },
  { href: "/simulator", label: "IoT /simulator" },
];

interface AppShellProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
  maxWidthClass?: string;
}

export function AppShell({
  title,
  subtitle,
  children,
  maxWidthClass = "max-w-6xl",
}: AppShellProps) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#09090f]/92 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/" className="group flex items-center gap-2.5 font-semibold text-slate-100">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/30 bg-gradient-to-br from-indigo-500/30 via-cyan-500/25 to-violet-500/30 text-xs font-bold tracking-tight text-cyan-200 shadow-[0_0_20px_-4px_rgba(34,211,238,0.45)] transition group-hover:border-cyan-300/50">
              SF
            </span>
            <span className="tracking-tight text-white">SpinFlow</span>
            <span className="hidden rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-medium text-slate-400 sm:inline">
              NoSQL Live
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`rounded-lg px-3 py-1.5 text-xs sm:text-sm font-medium transition-all ${
                    active
                      ? "border border-cyan-400/35 bg-cyan-500/15 text-cyan-200 shadow-[0_0_18px_-6px_rgba(34,211,238,0.55)]"
                      : "border border-transparent text-slate-400 hover:border-white/10 hover:bg-white/[0.05] hover:text-slate-100"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className={`mx-auto w-full flex-1 px-4 py-7 ${maxWidthClass}`}>
        <div className="mb-7">
          <h1 className="bg-gradient-to-r from-white via-slate-100 to-slate-400 bg-clip-text text-2xl font-bold tracking-tight text-transparent sm:text-3xl">
            {title}
          </h1>
          {subtitle ? <p className="mt-1.5 text-sm text-slate-400">{subtitle}</p> : null}
        </div>
        {children}
      </main>
    </div>
  );
}
