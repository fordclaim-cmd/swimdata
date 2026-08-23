import { useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const CANONICAL = "https://www.onepolerapp.com";

const NAV = [
  { label: "Pricing", to: "/pricing" },
  { label: "Sign in", to: "/auth" },
];

/**
 * Public marketing chrome — the OnePolerApp face of the site.
 * Modeled on getskimmer.com (clean vertical SaaS) + gohighlevel.com
 * (persistent trial CTA). Deliberately dependency-light so it paints fast.
 */
export function MarketingLayout({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="marketing-page min-h-screen bg-white text-slate-900 flex flex-col">
      <Helmet>
        <link rel="canonical" href={CANONICAL} />
      </Helmet>
      <header className="sticky top-0 z-40 border-b bg-white/90 backdrop-blur">
        <div className="mx-auto max-w-6xl px-4 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2">
                      <img
                        src="/4-wordmark-lockup.png"
                        alt="OnePolerApp"
                        className="h-7 w-auto object-contain"
                        loading="eager"
                      />
                    </Link>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            <Link to="/pricing" className="text-slate-600 hover:text-slate-900">Pricing</Link>
            <Link to="/auth" className="text-slate-600 hover:text-slate-900">Sign in</Link>
            <Button asChild>
              <Link to="/signup">Start free trial</Link>
            </Button>
          </nav>
          <button
            className="md:hidden p-2"
            aria-label="Toggle menu"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
        {open && (
          <div className="md:hidden border-t px-4 py-3 flex flex-col gap-3 text-sm font-medium bg-white">
            <Link to="/pricing" onClick={() => setOpen(false)}>Pricing</Link>
            <Link to="/auth" onClick={() => setOpen(false)}>Sign in</Link>
            <Button asChild>
              <Link to="/signup" onClick={() => setOpen(false)}>Start free trial</Link>
            </Button>
          </div>
        )}
      </header>

      <main className="flex-1">{children}</main>

      <footer className="border-t bg-slate-50">
        <div className="mx-auto max-w-6xl px-4 py-10 grid gap-8 md:grid-cols-4 text-sm">
          <div>
                      <div className="flex items-center gap-2">
                        <img
                          src="/4-wordmark-lockup.png"
                          alt="OnePolerApp"
                          className="h-6 w-auto object-contain"
                        />
                      </div>
                      <p className="mt-3 text-slate-500">
                        The operating system for pool service companies.
                      </p>
                    </div>
          <div>
            <p className="font-semibold mb-2">Product</p>
            <ul className="space-y-1 text-slate-500">
              <li><Link to="/pricing" className="hover:text-slate-900">Pricing</Link></li>
              <li><Link to="/signup" className="hover:text-slate-900">Start free trial</Link></li>
              <li><Link to="/auth" className="hover:text-slate-900">Sign in</Link></li>
            </ul>
          </div>
          <div>
            <p className="font-semibold mb-2">Company</p>
            <ul className="space-y-1 text-slate-500">
              <li><a href="mailto:support@onepolerapp.com" className="hover:text-slate-900">support@onepolerapp.com</a></li>
            </ul>
          </div>
          <div>
            <p className="font-semibold mb-2">Legal</p>
            <ul className="space-y-1 text-slate-500">
              <li><Link to="/terms" className="hover:text-slate-900">Terms of Service</Link></li>
              <li><Link to="/privacy" className="hover:text-slate-900">Privacy Policy</Link></li>
            </ul>
          </div>
        </div>
        <div className="border-t py-4 text-center text-xs text-slate-400">
          © {new Date().getFullYear()} OnePolerApp. All rights reserved.
        </div>
      </footer>
    </div>
  );
}
