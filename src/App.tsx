import { lazy, Suspense, useEffect, useRef } from "react";
import { Keyboard } from "@capacitor/keyboard";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { queryClient } from "@/lib/query-client";
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { ChunkErrorBoundary } from "@/components/ChunkErrorBoundary";
import ForcePasswordChange from "@/components/ForcePasswordChange";
import AppSidebar from "@/components/AppSidebar";
import KeyboardDismissButton from "@/components/KeyboardDismissButton";
import DesktopTopBar from "@/components/DesktopTopBar";
import MobileTabBar from "@/components/MobileTabBar";
import MobileCreateFab from "@/components/MobileCreateFab";
import WriterRoute from "@/components/WriterRoute";
import { useNewLeadToast } from "@/hooks/useNewLeadToast";
import { usePushTokenRegistration } from "@/hooks/usePushTokenRegistration";
import { useWeekRoutePrewarm } from "@/hooks/useWeekRoutePrewarm";
import OfflineBanner from "@/components/OfflineBanner";
import TrialBanner from "@/components/TrialBanner";
import PlanGate from "@/components/PlanGate";
import { AppUpdatePrompt } from "@/components/AppUpdatePrompt";
import { usePlatformAdmin } from "@/hooks/usePlatformAdmin";
import { isNative } from "@/lib/native";
import NativeRoot from "@/components/NativeRoot";
import TopBannerSlot from "@/components/TopBannerSlot";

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
import EmailConfirmed from "./pages/EmailConfirmed";
import { CONFIRMATION_LINK_TYPES } from "@/lib/confirmation-links";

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
const PlatformConsole = lazy(() => import("./pages/PlatformConsole"));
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
const CollectPayment = lazy(() => import("./pages/CollectPayment"));
const Requests = lazy(() => import("./pages/Requests"));
const RequestCreate = lazy(() => import("./pages/RequestCreate"));
const RequestDetail = lazy(() => import("./pages/RequestDetail"));
const Expenses = lazy(() => import("./pages/Expenses"));
const LeadDetail = lazy(() => import("./pages/LeadDetail"));
const PayoutDetail = lazy(() => import("./pages/PayoutDetail"));
const PaymentDetail = lazy(() => import("./pages/PaymentDetail"));
const Notifications = lazy(() => import("./pages/Notifications"));
const ClientPortal = lazy(() => import("./pages/portal/ClientPortal"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
// Where a homeowner lands after a monthly-billing invite's Checkout. Public:
// the person is the pool company's customer and has no account here.
const EnrollmentComplete = lazy(() => import("./pages/EnrollmentComplete"));

// Prefetch core offline-field routes during browser idle time (after first paint settles)
// Uses requestIdleCallback so it never competes with user interactions or initial render.
if (typeof window !== "undefined") {
  const schedule = (cb: () => void) => {
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback;
    if (ric) ric(cb, { timeout: 4000 });
    else setTimeout(cb, 3000);
  };
  window.addEventListener("load", () => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || conn?.effectiveType === "2g" || conn?.effectiveType === "slow-2g") {
      return;
    }
    schedule(() => {
      const warm = (p: Promise<unknown>) => p.catch(() => {});
      // Core offline-field screens only; desktop pages warm on hover intent in AppSidebar
      // instead of firing 15+ chunks and DB queries simultaneously on every boot.
      warm(import("./pages/HomeDashboard"));
      warm(import("./pages/RouteDashboard"));
      warm(import("./pages/TechRouteDetail"));
      warm(import("./pages/MyRoutes"));
      warm(import("./pages/VisitDetail"));
      warm(import("./pages/LocationDetail"));
      warm(import("./pages/RouteMap"));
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

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  return <>{children}</>;
}

function AuthRoute() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user) return <Navigate to={isNative() ? "/my-routes" : "/home"} replace />;
  return <Auth />;
}



function AdminOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  // /home, like every other guard. This sent a signed-in technician or
  // dispatcher to "/" -- the public marketing landing page -- which reads as
  // being logged out; e2e/reports.spec.ts pins the destination.
  if (!isAdmin) return <Navigate to="/home" replace />;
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
    queryKey: ["auth-privilege-verified", user?.id],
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

/**
 * Platform console — gated on the `platform_admins` ALLOW-LIST, never on a
 * company role.
 *
 * An owner of any tenant is still an owner; that is not the same as being the
 * operator of OnePolerApp. So this wrapper does not consult isAdmin/isManager
 * at all: it asks the edge function, which reads a table no browser can see.
 *
 * The route refuses on its own rather than relying on the nav item being
 * hidden. This codebase already learned that once this week — a technician was
 * "bounced" from /invoices by a router redirect while the API stayed wide open.
 * Here the redirect is the third of three refusals, behind the edge function's
 * allow-list check and the database function's own check; it exists so a
 * pasted URL lands somewhere sensible, not to be the control.
 */
function PlatformAdminRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const { isPlatformAdmin, isPending } = usePlatformAdmin();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (isPending) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Verifying access…</p></div>;
  if (!isPlatformAdmin) return <Navigate to="/home" replace />;
  return <>{children}</>;
}

// Photos: admins/managers anywhere; other roles on desktop/web only
// (blocked inside the native mobile app), and scoped to their own uploads.
function PhotosRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isAdmin, isManager } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isAdmin && !isManager && isNative()) return <Navigate to="/my-routes" replace />;
  return <>{children}</>;
}

function AppLayout({ children }: { children?: React.ReactNode }) {
  useNewLeadToast();
  usePushTokenRegistration();
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  useWeekRoutePrewarm();

  // Reset the main scroll container on route navigation (since body is overflow: hidden
  // inside .app-shell and ChunkErrorBoundary stays mounted across healthy transitions).
  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [location.pathname]);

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
    // PlanGate wraps the whole shell: an expired or cancelled account sees the
    // paywall instead of the app, rather than a working-looking UI whose every
    // query is denied. It renders children untouched while the company row is
    // loading or unreadable, so a network blip never locks anyone out.
    <PlanGate>
    <div className="app-shell flex w-full h-[100dvh] overflow-hidden">
      <AppSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <DesktopTopBar />
        <TopBannerSlot>
          <TrialBanner />
        </TopBannerSlot>
        <OfflineBanner />
        <main
          ref={mainRef}
          className="app-main flex-1 overflow-y-auto overflow-x-hidden md:pt-0"
          style={{ WebkitOverflowScrolling: "touch" }}
        >
          <ChunkErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<PageLoader />}>
              {children ?? <Outlet />}
            </Suspense>
          </ChunkErrorBoundary>
        </main>
      </div>
      <MobileTabBar />
      <MobileCreateFab />
      <KeyboardDismissButton />
      <AppUpdatePrompt />
    </div>
    </PlanGate>
  );
}

const ROUTE_TITLES: Array<[string, string]> = [
  ["/home", "Home"],
  ["/my-routes", "My Routes"],
  ["/routes/dashboard", "Route Dashboard"],
  ["/routes/builder", "Route Builder"],
  ["/routes/assignments", "Route Assignments"],
  ["/routes", "Routes"],
  ["/route/", "Route"],
  ["/reports/comms", "Comms Report"],
  ["/reports/call-intelligence", "Call Intelligence"],
  ["/reports/customer-reports", "Visit Reports"],
  ["/reports", "Reports"],
  ["/customers", "Clients"],
  ["/customer/", "Client"],
  ["/pools", "Pools"],
  ["/location/", "Pool"],
  ["/leads", "Leads"],
  ["/lead/", "Lead"],
  ["/requests", "Work Orders"],
  ["/quotes", "Quotes"],
  ["/jobs", "Jobs"],
  ["/tasks", "Tasks"],
  ["/invoices", "Invoices"],
  ["/payments", "Payments"],
  ["/photos", "Photos"],
  ["/schedule", "Schedule"],
  ["/expenses", "Expenses"],
  ["/notifications", "Notifications"],
  ["/settings", "Settings"],
  ["/platform", "Platform Console"],
  ["/profile", "Profile"],
  ["/import", "Import Data"],
  ["/add", "Add Client"],
  ["/visit/", "Visit"],
  ["/map", "Route Map"],
  ["/search", "Search"],
];

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
    const match = ROUTE_TITLES.find(([prefix]) =>
      prefix.endsWith("/") ? pathname.startsWith(prefix) : pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
    if (match) {
      document.title = `${match[1]} — OnePolerApp`;
    }
  }, [pathname]);
  return null;
}

/**
 * Confirmation emails sent before /email-confirmed existed point at the site
 * root, /auth or /profile with ?token_hash=…&type=signup|email|email_change.
 * Nothing on those pages reads the token, so the link confirmed nothing. Send
 * any such link to the page that does, keeping the query intact.
 */
function confirmationLinkTarget(pathname: string, search: string): string | null {
  if (pathname === "/email-confirmed" || !search) return null;
  const params = new URLSearchParams(search);
  const type = params.get("type");
  if (!params.get("token_hash") || !type || !CONFIRMATION_LINK_TYPES.has(type)) return null;
  return `/email-confirmed${search}`;
}

function AppRoutes() {
  const { pathname, search } = useLocation();
  // Rendered INSTEAD of the routes, not beside them. As a sibling, a signed-in
  // visitor's AuthRoute redirect to /home committed in the same pass, ran its
  // navigate after this one, and won: the token was dropped unverified.
  const confirmationTarget = confirmationLinkTarget(pathname, search);
  if (confirmationTarget) return <Navigate to={confirmationTarget} replace />;

  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route path="/auth" element={<AuthRoute />} />
        <Route path="/email-confirmed" element={<EmailConfirmed />} />
        <Route path="/accept-invite" element={<AcceptInvite />} />
        {/* Persistent authenticated CRM shell — stays mounted across every route transition */}
        <Route element={<ProtectedRoute><AppLayout /></ProtectedRoute>}>
          <Route path="/home" element={<HomeDashboard />} />
          <Route path="/pools" element={<Pools />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/customer/:id" element={<CustomerDetail />} />
          <Route path="/schedule" element={<Schedule />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/my-routes" element={<MyRoutes />} />
          <Route path="/map" element={<RouteMap />} />
          <Route path="/visit/:id" element={<VisitDetail />} />
          <Route path="/import" element={<VerifiedAdminRoute><ImportData /></VerifiedAdminRoute>} />
          <Route path="/add" element={<AddCustomer />} />
          <Route path="/location/:id" element={<LocationDetail />} />
          <Route path="/routes" element={<RoutesLayout />}>
            <Route index element={<Navigate to="/routes/dashboard" replace />} />
            <Route path="builder" element={<AdminManagerRoute><Suspense fallback={<PageLoader />}><RouteBuilder /></Suspense></AdminManagerRoute>} />
            <Route path="assignments" element={<AdminManagerRoute><Suspense fallback={<PageLoader />}><RouteAssignments /></Suspense></AdminManagerRoute>} />
            <Route path="dashboard" element={<Suspense fallback={<PageLoader />}><RouteDashboard /></Suspense>} />
          </Route>
          <Route path="/route/:techId/:date" element={<TechRouteDetail />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/jobs" element={<Jobs />} />
          <Route path="/jobs/:id" element={<JobDetail />} />
          {/* A read-only seat can create nothing, so it is sent back to the list
              instead of being handed a form that can only fail on Save. */}
          <Route path="/jobs/new" element={<WriterRoute readOnlyTo="/jobs"><JobCreate /></WriterRoute>} />
          <Route path="/tasks" element={<Tasks />} />
          <Route path="/tasks/new" element={<AdminManagerRoute><TaskCreate /></AdminManagerRoute>} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/platform" element={<PlatformAdminRoute><PlatformConsole /></PlatformAdminRoute>} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/reports" element={<AdminOnlyRoute><Reports /></AdminOnlyRoute>} />
          <Route path="/reports/comms" element={<AdminOnlyRoute><CommsReports /></AdminOnlyRoute>} />
          <Route path="/reports/call-intelligence" element={<AdminOnlyRoute><CallIntelligenceReports /></AdminOnlyRoute>} />
          <Route path="/reports/customer-reports" element={<AdminOnlyRoute><CustomerReports /></AdminOnlyRoute>} />
          <Route path="/photos" element={<PhotosRoute><Photos /></PhotosRoute>} />
          <Route path="/photos/pending" element={<PendingPhotos />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/invoices/new" element={<InvoiceCreate />} />
          <Route path="/invoices/:id" element={<InvoiceDetail />} />
          <Route path="/invoices/:id/collect-payment" element={<CollectPayment />} />
          <Route path="/payments" element={<Payments />} />
          <Route path="/payments/payout/:id" element={<PayoutDetail />} />
          <Route path="/payments/transaction/:id" element={<PaymentDetail />} />
          <Route path="/expenses" element={<Expenses />} />
          <Route path="/leads" element={<AdminManagerRoute><Leads /></AdminManagerRoute>} />
          <Route path="/lead/:id" element={<LeadDetail />} />
          <Route path="/quotes" element={<Quotes />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/requests/new" element={<WriterRoute readOnlyTo="/requests"><RequestCreate /></WriterRoute>} />
          <Route path="/requests/:id" element={<RequestDetail />} />
          <Route path="/quotes/new" element={<QuoteCreate />} />
          <Route path="/quotes/:id" element={<QuoteDetail />} />
          <Route path="/quotes/:id/collect-deposit" element={<CollectDeposit />} />
        </Route>

        <Route path="/privacy" element={<Suspense fallback={<PageLoader />}><PrivacyPolicy /></Suspense>} />
        <Route path="/terms" element={<Suspense fallback={<PageLoader />}><TermsOfService /></Suspense>} />
        <Route path="/enrollment-complete" element={<Suspense fallback={<PageLoader />}><EnrollmentComplete /></Suspense>} />
        <Route path="/reset-password" element={<Suspense fallback={<PageLoader />}><ResetPassword /></Suspense>} />
        <Route path="/r/visit/:token" element={<Suspense fallback={<PageLoader />}><PublicVisitReport /></Suspense>} />
        <Route path="/go/:token" element={<Suspense fallback={<PageLoader />}><ShortLinkRedirect /></Suspense>} />
        <Route path="/portal/:token" element={<Suspense fallback={<PageLoader />}><ClientPortal /></Suspense>} />
        {/* Public marketing site (OnePolerApp face). Each marketing page owns
            its MarketingLayout chrome; CRM routes stay at their historical
            paths so shipped native builds & bookmarks work. */}
        {isNative() ? (
          // Inside the app shell there is no marketing site and no signup:
          // the iOS build is login-only (App Store 3.1.1 / 5.1.1(v)).
          <>
            <Route path="/" element={<NativeRoot />} />
            {/* No marketing or signup inside the app shell; anything that still
                links there lands on the app root instead of a blank screen. */}
            <Route path="/pricing" element={<Navigate to="/" replace />} />
            <Route path="/signup" element={<Navigate to="/" replace />} />
          </>
        ) : (
          <>
            <Route path="/" element={<Suspense fallback={<PageLoader />}><Landing /></Suspense>} />
            <Route path="/pricing" element={<Suspense fallback={<PageLoader />}><Pricing /></Suspense>} />
            <Route path="/signup" element={<Suspense fallback={<PageLoader />}><SignupStart /></Suspense>} />
          </>
        )}
        {/* Common sign-in URLs people type or bookmark. */}
        <Route path="/login" element={<Navigate to="/auth" replace />} />
        <Route path="/signin" element={<Navigate to="/auth" replace />} />
        {/* Legacy /app/... links (bookmarks, native deep links, emails) forward
            to the same page at the root. */}
        <Route path="/app/*" element={<AppForwarder />} />
        {/* Anything else is a real 404. A root-level "/*" forwarder used to
            redirect each path to itself and leave a blank page. */}
        <Route path="*" element={<Suspense fallback={<PageLoader />}><NotFound /></Suspense>} />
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
