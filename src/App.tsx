import { Component, lazy, Suspense, useEffect } from "react";
import { Keyboard } from "@capacitor/keyboard";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { queryClient } from "@/lib/query-client";
import { BrowserRouter, Routes, Route, Navigate, useLocation, useParams } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { reportError, isChunkLoadError } from "@/lib/error-reporting";
import ForcePasswordChange from "@/components/ForcePasswordChange";
import AppSidebar from "@/components/AppSidebar";
import KeyboardDismissButton from "@/components/KeyboardDismissButton";
import DesktopTopBar from "@/components/DesktopTopBar";
import MobileTabBar from "@/components/MobileTabBar";
import MobileCreateFab from "@/components/MobileCreateFab";
import { useNewLeadToast } from "@/hooks/useNewLeadToast";
import { usePushTokenRegistration } from "@/hooks/usePushTokenRegistration";
import { useWeekRoutePrewarm } from "@/hooks/useWeekRoutePrewarm";
import OfflineBanner from "@/components/OfflineBanner";
import { AppUpdatePrompt } from "@/components/AppUpdatePrompt";
import { prefetchRoute } from "@/lib/route-prefetch";

// Public marketing pages (lazy — keep the authed bundle lean).
const Landing = lazy(() => import("@/marketing/Landing"));
const Pricing = lazy(() => import("@/marketing/Pricing"));
const SignupStart = lazy(() => import("@/marketing/SignupStart"));

/** Unknown root-level path → the historical CRM path (strip any /app prefix).
 *  Marketing links previously pointed at /app/auth, which matched this splat
 *  route with rest="app/auth" and looped forever on a blank page. */
function AppForwarder() {
  const { "*": rest } = useParams();
  const { search, hash } = useLocation();
  const target = `/${rest ?? ""}${search}${hash}`.replace(/^\/\/+/, "/");
  return <Navigate to={target} replace />;
}

// Eager-load only what's needed for first paint (auth + landing redirect)
import Auth from "./pages/Auth";
import AcceptInvite from "./pages/AcceptInvite";

// Lazy-load everything else (smaller initial bundle = faster TTI)
const HomeDashboard = lazy(() => import("./pages/HomeDashboard"));
const SearchPage = lazy(() => import("./pages/Search"));
const VisitDetail = lazy(() => import("./pages/VisitDetail"));
const LocationDetail = lazy(() => import("./pages/LocationDetail"));
const TechRouteDetail = lazy(() => import("./pages/TechRouteDetail"));
const MyRoutes = lazy(() => import("./pages/MyRoutes"));
const RouteMap = lazy(() => import("./pages/RouteMap"));
const JobDetail = lazy(() => import("./pages/JobDetail"));
const Leads = lazy(() => import("./pages/Leads"));

// Lazy-load everything else
const Pools = lazy(() => import("./pages/Pools"));
const Customers = lazy(() => import("./pages/Customers"));
const Schedule = lazy(() => import("./pages/Schedule"));
const ImportData = lazy(() => import("./pages/ImportData"));
const AddCustomer = lazy(() => import("./pages/AddCustomer"));
const RoutesLayout = lazy(() => import("./pages/Routes"));
const RouteBuilder = lazy(() => import("./pages/RouteBuilder"));
const RouteAssignments = lazy(() => import("./pages/RouteAssignments"));
const RouteDashboard = lazy(() => import("./pages/RouteDashboard"));
const Profile = lazy(() => import("./pages/Profile"));
const Jobs = lazy(() => import("./pages/Jobs"));
const JobCreate = lazy(() => import("./pages/JobCreate"));
const Tasks = lazy(() => import("./pages/Tasks"));
const TaskCreate = lazy(() => import("./pages/TaskCreate"));
const Settings = lazy(() => import("./pages/Settings"));
const CustomerDetail = lazy(() => import("./pages/CustomerDetail"));
const Reports = lazy(() => import("./pages/Reports"));
const CustomerReports = lazy(() => import("./pages/CustomerReports"));
const CommsReports = lazy(() => import("./pages/CommsReports"));
const CallIntelligenceReports = lazy(() => import("./pages/CallIntelligenceReports"));
const Photos = lazy(() => import("./pages/Photos"));
const PendingPhotos = lazy(() => import("./pages/PendingPhotos"));
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy"));
const TermsOfService = lazy(() => import("./pages/TermsOfService"));
const PublicVisitReport = lazy(() => import("./pages/PublicVisitReport"));
const ShortLinkRedirect = lazy(() => import("./pages/ShortLinkRedirect"));
const NotFound = lazy(() => import("./pages/NotFound"));
const Invoices = lazy(() => import("./pages/Invoices"));
const Payments = lazy(() => import("./pages/Payments"));
const InvoiceCreate = lazy(() => import("./pages/InvoiceCreate"));
const InvoiceDetail = lazy(() => import("./pages/InvoiceDetail"));
const Quotes = lazy(() => import("./pages/Quotes"));
const QuoteCreate = lazy(() => import("./pages/QuoteCreate"));
const QuoteDetail = lazy(() => import("./pages/QuoteDetail"));
const CollectDeposit = lazy(() => import("./pages/CollectDeposit"));
const Requests = lazy(() => import("./pages/Requests"));
const RequestCreate = lazy(() => import("./pages/RequestCreate"));
const RequestDetail = lazy(() => import("./pages/RequestDetail"));
const Expenses = lazy(() => import("./pages/Expenses"));
const LeadDetail = lazy(() => import("./pages/LeadDetail"));
const PayoutDetail = lazy(() => import("./pages/PayoutDetail"));
const PaymentDetail = lazy(() => import("./pages/PaymentDetail"));
const Notifications = lazy(() => import("./pages/Notifications"));
const AdminPartners = lazy(() => import("./pages/AdminPartners"));
const AdminPartnerLeads = lazy(() => import("./pages/AdminPartnerLeads"));
const PartnerPortal = lazy(() => import("./pages/PartnerPortal"));
const PartnerDashboard = lazy(() => import("./pages/partner/PartnerDashboard"));
const PartnerJobs = lazy(() => import("./pages/partner/PartnerJobs"));
const PartnerInvoices = lazy(() => import("./pages/partner/PartnerInvoices"));
const PartnerEarnings = lazy(() => import("./pages/partner/PartnerEarnings"));
const PartnerSubmitLead = lazy(() => import("./pages/partner/PartnerSubmitLead"));
const Training = lazy(() => import("./pages/training/Training"));
const TrainingCourseDetail = lazy(() => import("./pages/training/TrainingCourseDetail"));
const TrainingLesson = lazy(() => import("./pages/training/TrainingLesson"));
const TrainingAdmin = lazy(() => import("./pages/training/TrainingAdmin"));
const HR = lazy(() => import("./pages/hr/HR"));
const HREmployeeForm = lazy(() => import("./pages/hr/EmployeeForm"));
const HREmployeeDetail = lazy(() => import("./pages/hr/EmployeeDetail"));
const HRTemplates = lazy(() => import("./pages/hr/HRTemplates"));
const ClientPortal = lazy(() => import("./pages/portal/ClientPortal"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));

// Prefetch commonly visited routes during browser idle time (after first paint settles)
// Uses requestIdleCallback so it never competes with user interactions or initial render.
if (typeof window !== "undefined") {
  const schedule = (cb: () => void) => {
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback;
    if (ric) ric(cb, { timeout: 4000 });
    else setTimeout(cb, 3000);
  };
  window.addEventListener("load", () => {
    schedule(() => {
      const warm = (p: Promise<unknown>) => p.catch(() => {});
      // Tier 1: most-used tabs immediately after idle
      warm(import("./pages/HomeDashboard"));
      warm(import("./pages/MyRoutes"));
      warm(import("./pages/RouteMap"));
      warm(import("./pages/Leads"));
      warm(import("./pages/Customers"));
      // Tier 2: defer further so we don't saturate the network
      schedule(() => {
        warm(import("./pages/Schedule"));
        warm(import("./pages/Jobs"));
        warm(import("./pages/Invoices"));
        warm(import("./pages/VisitDetail"));
        warm(import("./pages/LocationDetail"));
        warm(import("./pages/JobDetail"));
        prefetchRoute("/visit/");
        prefetchRoute("/jobs/");
        prefetchRoute("/location/");
      });
    });
  }, { once: true });
}


function PageLoader() {
  return (
    <div className="min-h-[50vh] p-4 md:p-6 space-y-3 w-full">
      <div className="h-8 w-40 rounded-md bg-muted/70 animate-pulse" />
      <div className="grid gap-3 md:grid-cols-2">
        <div className="h-24 rounded-xl bg-muted/60 animate-pulse" />
        <div className="h-24 rounded-xl bg-muted/60 animate-pulse" />
      </div>
      <div className="space-y-2">
        <div className="h-16 rounded-xl bg-muted/50 animate-pulse" />
        <div className="h-16 rounded-xl bg-muted/50 animate-pulse" />
        <div className="h-16 rounded-xl bg-muted/40 animate-pulse" />
      </div>
    </div>
  );
}

class ChunkErrorBoundary extends Component<
  { children: React.ReactNode; variant?: "route" | "root" },
  { failed: boolean; isChunk: boolean; message: string }
> {
  state = { failed: false, isChunk: false, message: "" };

  static getDerivedStateFromError(error: unknown) {
    return {
      failed: true,
      isChunk: isChunkLoadError(error),
      message: (error as Error)?.message ?? "Unknown error",
    };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    // Chunk-load failures are usually connectivity/stale-deploy, not defects.
    reportError(error, {
      boundary: this.props.variant === "root" ? "root" : "route",
      chunkLoad: isChunkLoadError(error),
      componentStack: info?.componentStack ?? undefined,
    });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // The root boundary catches crashes in the shell itself (auth provider,
    // sidebar, tab bar) and on public routes that render outside AppLayout —
    // there is no nav left to tap, so it owns the whole viewport.
    const wrapperClass =
      this.props.variant === "root"
        ? "min-h-[100dvh] p-6 flex flex-col items-center justify-center text-center gap-3"
        : "min-h-[50vh] p-6 flex flex-col items-center justify-center text-center gap-3";
    if (this.state.isChunk) {
      return (
        <div className={wrapperClass}>
          <p className="text-sm font-semibold text-foreground">This screen is not available offline yet.</p>
          <p className="max-w-xs text-xs text-muted-foreground">Reconnect once so the app can finish downloading it, then it will open in airplane mode.</p>
          <button onClick={() => window.location.reload()} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">
            Try Again
          </button>
        </div>
      );
    }
    return (
      <div className={wrapperClass}>
        <p className="text-sm font-semibold text-foreground">Something went wrong on this screen.</p>
        <p className="max-w-xs text-xs text-muted-foreground">
          This is a bug in the app, not your connection. It has been logged — reloading may get you moving again.
        </p>
        <p className="max-w-xs break-words text-[11px] text-muted-foreground/80">{this.state.message}</p>
        <div className="flex items-center gap-2">
          <button onClick={() => window.location.reload()} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">
            Reload
          </button>
          {this.props.variant === "root" && (
            <button
              onClick={() => window.location.assign("/")}
              className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground"
            >
              Go home
            </button>
          )}
        </div>
      </div>
    );
  }
}

function ProtectedRoute({ children, allowPartner = false }: { children: React.ReactNode; allowPartner?: boolean }) {
  const { user, loading, isPartner } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (isPartner && !allowPartner) return <Navigate to="/partner" replace />;
  return <>{children}</>;
}

function AuthRoute() {
  const { user, loading, isPartner } = useAuth();
  if (loading) return null;
  if (user) return <Navigate to={isPartner ? "/partner" : "/home"} replace />;
  return <Auth />;
}

function PartnerOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isPartner } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isPartner) return <Navigate to="/home" replace />;
  return <>{children}</>;
}

function InternalOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isPartner } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (isPartner) return <Navigate to="/partner" replace />;
  return <>{children}</>;
}

// HR module: Admin and HR roles only (isHR is true for admin as well).
function AdminOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isAdmin) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function HROnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isHR, isAdmin } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isHR && !isAdmin) return <Navigate to="/home" replace />;
  return <>{children}</>;
}

// Admin + Manager only (e.g. Pipeline, Photos)
function AdminManagerRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isAdmin, isManager } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isAdmin && !isManager) return <Navigate to="/home" replace />;
  return <>{children}</>;
}

/**
 * Privileged wrappers treat the locally-cached role as UNVERIFIED: nav chrome
 * may render optimistically, but a privileged PAGE must not mount until the
 * server confirms the role this session. Otherwise a spoofed
 * localStorage["fbp_role_<uid>"]="admin" opens admin screens (and their query
 * traffic/error surfaces) for the first round-trip.
 *
 * Returns "pending" until the server answers; then "admin"/"manager"/"none".
 */
function useServerVerifiedPrivilege(): "pending" | "admin" | "manager" | "none" {
  const { user, isAdmin, isManager } = useAuth();
  const roleQuery = useQuery({
    queryKey: ["auth-role", user?.id],
    enabled: !!user?.id,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user!.id);
      if (error) throw error;
      const roles = ((data || []) as Array<{ role: string }>).map((r) => r.role);
      if (roles.includes("admin")) return "admin" as const;
      if (roles.includes("manager")) return "manager" as const;
      return "none" as const;
    },
  });
  if (!user) return "none";
  // Offline / query failure: fall back to the context role rather than locking
  // staff out of their tools — every data read stays under RLS regardless.
  if (roleQuery.isError) {
    if (isAdmin) return "admin";
    if (isManager) return "manager";
    return "none";
  }
  if (roleQuery.isLoading || !roleQuery.isSuccess) return "pending";
  return roleQuery.data ?? "none";
}

function VerifiedAdminRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const privilege = useServerVerifiedPrivilege();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (privilege === "pending") return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Verifying access…</p></div>;
  if (privilege !== "admin") return <Navigate to="/home" replace />;
  return <>{children}</>;
}

function VerifiedAdminManagerRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const privilege = useServerVerifiedPrivilege();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (privilege === "pending") return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Verifying access…</p></div>;
  if (privilege !== "admin" && privilege !== "manager") return <Navigate to="/home" replace />;
  return <>{children}</>;
}

// Photos: admins/managers anywhere; other roles on desktop/web only
// (blocked inside the native mobile app), and scoped to their own uploads.
function PhotosRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isAdmin, isManager } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isAdmin && !isManager && Capacitor.isNativePlatform()) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function AppLayout({ children }: { children: React.ReactNode }) {
  useNewLeadToast();
  usePushTokenRegistration();
  const location = useLocation();
  useWeekRoutePrewarm();

  useEffect(() => {
    Keyboard.setAccessoryBarVisible({ isVisible: false }).catch(() => {});
  }, []);

  // Android hardware back button: close the topmost open overlay first
  // (dialog, sheet, popover, dropdown), then navigate back through history,
  // and only exit the app when there is nothing left to dismiss.
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return;
    let handle: { remove: () => void } | undefined;

    const dismissTopOverlay = () => {
      const overlays = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"], [data-state="open"][role="menu"], [data-state="open"][role="listbox"], [data-radix-popper-content-wrapper] [data-state="open"]',
        ),
      );
      if (overlays.length === 0) return false;
      // Radix overlays all close on Escape; target the last one mounted,
      // which is the topmost in the stack.
      const target = overlays[overlays.length - 1];
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      (target ?? document.activeElement ?? document.body).dispatchEvent(event);
      document.dispatchEvent(event);
      return true;
    };

    CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      if (dismissTopOverlay()) return;
      if (canGoBack && window.history.length > 1) {
        window.history.back();
      } else {
        CapacitorApp.exitApp();
      }
    }).then((h) => { handle = h; });
    return () => { handle?.remove(); };
  }, []);

  return (
    <div className="app-shell flex w-full h-[100dvh] overflow-hidden">
      <AppSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <DesktopTopBar />
        <OfflineBanner />
        <main
          className="flex-1 overflow-y-auto overflow-x-hidden md:pt-0 pb-14 md:pb-0"
          style={{ WebkitOverflowScrolling: "touch" }}
        >
          <ChunkErrorBoundary key={location.pathname}>
            <Suspense fallback={<PageLoader />}>
              {children}
            </Suspense>
          </ChunkErrorBoundary>
        </main>
      </div>
      <MobileTabBar />
      <MobileCreateFab />
      <KeyboardDismissButton />
      <AppUpdatePrompt />
    </div>
  );
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function AppRoutes() {
  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route path="/auth" element={<AuthRoute />} />
        <Route path="/accept-invite" element={<AcceptInvite />} />
        {/* Public marketing site (OnePolerApp face). CRM routes stay at their
            historical paths below so shipped native builds & bookmarks work;
            the /app prefix migration comes with Phase B. */}
        <Route path="/home" element={<ProtectedRoute><AppLayout><HomeDashboard /></AppLayout></ProtectedRoute>} />

        <Route path="/pools" element={<ProtectedRoute><AppLayout><Pools /></AppLayout></ProtectedRoute>} />
        <Route path="/customers" element={<ProtectedRoute><AppLayout><Customers /></AppLayout></ProtectedRoute>} />
        <Route path="/customer/:id" element={<ProtectedRoute><AppLayout><CustomerDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/schedule" element={<ProtectedRoute><AppLayout><Schedule /></AppLayout></ProtectedRoute>} />
        <Route path="/profile" element={<ProtectedRoute allowPartner><AppLayout><Profile /></AppLayout></ProtectedRoute>} />
        <Route path="/my-routes" element={<ProtectedRoute><AppLayout><MyRoutes /></AppLayout></ProtectedRoute>} />
        <Route path="/map" element={<ProtectedRoute><AppLayout><RouteMap /></AppLayout></ProtectedRoute>} />
        <Route path="/visit/:id" element={<ProtectedRoute><AppLayout><VisitDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/import" element={<VerifiedAdminRoute><AppLayout><ImportData /></AppLayout></VerifiedAdminRoute>} />
        <Route path="/add" element={<ProtectedRoute><AppLayout><AddCustomer /></AppLayout></ProtectedRoute>} />
        <Route path="/location/:id" element={<ProtectedRoute><AppLayout><LocationDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/routes" element={<ProtectedRoute><AppLayout><RoutesLayout /></AppLayout></ProtectedRoute>}>
          <Route index element={<Navigate to="/routes/dashboard" replace />} />
          <Route path="builder" element={<AdminManagerRoute><Suspense fallback={<PageLoader />}><RouteBuilder /></Suspense></AdminManagerRoute>} />
          <Route path="assignments" element={<AdminManagerRoute><Suspense fallback={<PageLoader />}><RouteAssignments /></Suspense></AdminManagerRoute>} />
          <Route path="dashboard" element={<Suspense fallback={<PageLoader />}><RouteDashboard /></Suspense>} />
        </Route>
        <Route path="/route/:techId/:date" element={<ProtectedRoute><AppLayout><TechRouteDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/search" element={<ProtectedRoute><AppLayout><SearchPage /></AppLayout></ProtectedRoute>} />
        <Route path="/jobs" element={<ProtectedRoute><AppLayout><Jobs /></AppLayout></ProtectedRoute>} />
        <Route path="/jobs/:id" element={<ProtectedRoute><AppLayout><JobDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/jobs/new" element={<ProtectedRoute><AppLayout><JobCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/tasks" element={<ProtectedRoute><AppLayout><Tasks /></AppLayout></ProtectedRoute>} />
        <Route path="/tasks/new" element={<AdminManagerRoute><AppLayout><TaskCreate /></AppLayout></AdminManagerRoute>} />
        <Route path="/settings" element={<ProtectedRoute><AppLayout><Settings /></AppLayout></ProtectedRoute>} />
        <Route path="/notifications" element={<ProtectedRoute><AppLayout><Notifications /></AppLayout></ProtectedRoute>} />
        <Route path="/reports" element={<AdminOnlyRoute><AppLayout><Reports /></AppLayout></AdminOnlyRoute>} />
        <Route path="/reports/comms" element={<AdminOnlyRoute><AppLayout><CommsReports /></AppLayout></AdminOnlyRoute>} />
        <Route path="/reports/call-intelligence" element={<AdminOnlyRoute><AppLayout><CallIntelligenceReports /></AppLayout></AdminOnlyRoute>} />
        <Route path="/reports/customer-reports" element={<AdminOnlyRoute><AppLayout><CustomerReports /></AppLayout></AdminOnlyRoute>} />
        <Route path="/photos" element={<PhotosRoute><AppLayout><Photos /></AppLayout></PhotosRoute>} />
        <Route path="/photos/pending" element={<ProtectedRoute><AppLayout><PendingPhotos /></AppLayout></ProtectedRoute>} />
        <Route path="/invoices" element={<ProtectedRoute><AppLayout><Invoices /></AppLayout></ProtectedRoute>} />
        <Route path="/invoices/new" element={<ProtectedRoute><AppLayout><InvoiceCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/invoices/:id" element={<ProtectedRoute><AppLayout><InvoiceDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/payments" element={<ProtectedRoute><AppLayout><Payments /></AppLayout></ProtectedRoute>} />
        <Route path="/payments/payout/:id" element={<ProtectedRoute><AppLayout><PayoutDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/payments/transaction/:id" element={<ProtectedRoute><AppLayout><PaymentDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/expenses" element={<ProtectedRoute><AppLayout><Expenses /></AppLayout></ProtectedRoute>} />
        <Route path="/leads" element={<AdminManagerRoute><AppLayout><Leads /></AppLayout></AdminManagerRoute>} />
        <Route path="/lead/:id" element={<ProtectedRoute><AppLayout><LeadDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes" element={<ProtectedRoute><AppLayout><Quotes /></AppLayout></ProtectedRoute>} />
        <Route path="/requests" element={<ProtectedRoute><AppLayout><Requests /></AppLayout></ProtectedRoute>} />
        <Route path="/requests/new" element={<ProtectedRoute><AppLayout><RequestCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/requests/:id" element={<ProtectedRoute><AppLayout><RequestDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes/new" element={<ProtectedRoute><AppLayout><QuoteCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes/:id" element={<ProtectedRoute><AppLayout><QuoteDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes/:id/collect-deposit" element={<ProtectedRoute><AppLayout><CollectDeposit /></AppLayout></ProtectedRoute>} />
        <Route path="/admin/partners" element={<ProtectedRoute><AppLayout><AdminPartners /></AppLayout></ProtectedRoute>} />
        <Route path="/admin/partner-leads" element={<ProtectedRoute><AppLayout><AdminPartnerLeads /></AppLayout></ProtectedRoute>} />

        <Route path="/training" element={<AdminOnlyRoute><AppLayout><Training /></AppLayout></AdminOnlyRoute>} />
        <Route path="/training/admin" element={<AdminOnlyRoute><AppLayout><TrainingAdmin /></AppLayout></AdminOnlyRoute>} />
        <Route path="/training/course/:id" element={<AdminOnlyRoute><AppLayout><TrainingCourseDetail /></AppLayout></AdminOnlyRoute>} />
        <Route path="/training/lesson/:id" element={<AdminOnlyRoute><AppLayout><TrainingLesson /></AppLayout></AdminOnlyRoute>} />

        {/* HR */}
        <Route path="/hr" element={<HROnlyRoute><AppLayout><HR /></AppLayout></HROnlyRoute>} />
        <Route path="/hr/templates" element={<HROnlyRoute><AppLayout><HRTemplates /></AppLayout></HROnlyRoute>} />
        <Route path="/hr/employees/new" element={<HROnlyRoute><AppLayout><HREmployeeForm /></AppLayout></HROnlyRoute>} />
        <Route path="/hr/employees/:id" element={<HROnlyRoute><AppLayout><HREmployeeDetail /></AppLayout></HROnlyRoute>} />
        <Route path="/hr/employees/:id/edit" element={<HROnlyRoute><AppLayout><HREmployeeForm /></AppLayout></HROnlyRoute>} />

        {/* Partner Portal */}
        <Route path="/partner" element={<PartnerOnlyRoute><Suspense fallback={<PageLoader />}><PartnerPortal /></Suspense></PartnerOnlyRoute>}>
          <Route index element={<Suspense fallback={<PageLoader />}><PartnerDashboard /></Suspense>} />
          <Route path="jobs" element={<Suspense fallback={<PageLoader />}><PartnerJobs /></Suspense>} />
          <Route path="invoices" element={<Suspense fallback={<PageLoader />}><PartnerInvoices /></Suspense>} />
          <Route path="earnings" element={<Suspense fallback={<PageLoader />}><PartnerEarnings /></Suspense>} />
          <Route path="submit-lead" element={<Suspense fallback={<PageLoader />}><PartnerSubmitLead /></Suspense>} />
        </Route>

        <Route path="/privacy" element={<Suspense fallback={<PageLoader />}><PrivacyPolicy /></Suspense>} />
        <Route path="/terms" element={<Suspense fallback={<PageLoader />}><TermsOfService /></Suspense>} />
        <Route path="/reset-password" element={<Suspense fallback={<PageLoader />}><ResetPassword /></Suspense>} />
        <Route path="/r/visit/:token" element={<Suspense fallback={<PageLoader />}><PublicVisitReport /></Suspense>} />
        <Route path="/go/:token" element={<Suspense fallback={<PageLoader />}><ShortLinkRedirect /></Suspense>} />
        <Route path="/portal/:token" element={<Suspense fallback={<PageLoader />}><ClientPortal /></Suspense>} />
        {/* Public marketing site (OnePolerApp face). Each marketing page owns
            its MarketingLayout chrome; CRM routes stay at their historical
            paths so shipped native builds & bookmarks work. */}
        <Route path="/" element={<Suspense fallback={<PageLoader />}><Landing /></Suspense>} />
        <Route path="/pricing" element={<Suspense fallback={<PageLoader />}><Pricing /></Suspense>} />
        <Route path="/signup" element={<SignupStart />} />
        {/* Unknown root-level paths: forward into the CRM so legacy links
            (bookmarks, native deep links, emails) keep working. */}
        <Route path="/*" element={<AppForwarder />} />
      </Routes>
    </>
  );
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <ChunkErrorBoundary variant="root">
          <AuthProvider>
            <ForcePasswordChange>
              <AppRoutes />
            </ForcePasswordChange>
          </AuthProvider>
        </ChunkErrorBoundary>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
