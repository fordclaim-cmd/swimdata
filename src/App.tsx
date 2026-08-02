import { Component, lazy, Suspense, useEffect } from "react";
import { Keyboard } from "@capacitor/keyboard";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/query-client";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import ForcePasswordChange from "@/components/ForcePasswordChange";
import AppSidebar from "@/components/AppSidebar";
import KeyboardDismissButton from "@/components/KeyboardDismissButton";
import DesktopTopBar from "@/components/DesktopTopBar";
import MobileTabBar from "@/components/MobileTabBar";
import MobileCreateFab from "@/components/MobileCreateFab";
import { useNewLeadToast } from "@/hooks/useNewLeadToast";
import { usePushTokenRegistration } from "@/hooks/usePushTokenRegistration";
import OfflineBanner from "@/components/OfflineBanner";
import { prefetchRoute } from "@/lib/route-prefetch";

// Eager-load only what's needed for first paint (auth + landing redirect)
import Index from "./pages/Index";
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
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy"));
const TermsOfService = lazy(() => import("./pages/TermsOfService"));
const PublicVisitReport = lazy(() => import("./pages/PublicVisitReport"));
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
const Training = lazy(() => import("./pages/training/Training"));
const TrainingCourseDetail = lazy(() => import("./pages/training/TrainingCourseDetail"));
const TrainingLesson = lazy(() => import("./pages/training/TrainingLesson"));
const TrainingAdmin = lazy(() => import("./pages/training/TrainingAdmin"));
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
    <div className="min-h-[50vh] p-4 md:p-6 space-y-3 max-w-[1400px] mx-auto">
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

class ChunkErrorBoundary extends Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="min-h-[50vh] p-6 flex flex-col items-center justify-center text-center gap-3">
        <p className="text-sm font-semibold text-foreground">This screen is not available offline yet.</p>
        <p className="max-w-xs text-xs text-muted-foreground">Reconnect once so the app can finish downloading it, then it will open in airplane mode.</p>
        <button onClick={() => window.location.reload()} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">
          Try Again
        </button>
      </div>
    );
  }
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
  if (user) return <Navigate to="/" replace />;
  return <Auth />;
}

function AdminOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><p className="text-muted-foreground">Loading...</p></div>;
  if (!user) return <Navigate to="/auth" replace />;
  if (!isAdmin) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function AppLayout({ children }: { children: React.ReactNode }) {
  useNewLeadToast();
  usePushTokenRegistration();
  const location = useLocation();

  useEffect(() => {
    Keyboard.setAccessoryBarVisible({ isVisible: false }).catch(() => {});
  }, []);

  // Android hardware back button: navigate back through history, or exit
  // the app when there is nowhere left to go. Without this Android closes
  // the app on every back press.
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return;
    let handle: { remove: () => void } | undefined;
    CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack && window.history.length > 1) {
        window.history.back();
      } else {
        CapacitorApp.exitApp();
      }
    }).then((h) => { handle = h; });
    return () => { handle?.remove(); };
  }, []);

  return (
    <div className="flex w-full h-[100dvh] overflow-hidden">
      <AppSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <DesktopTopBar />
        <OfflineBanner />
        <main className="flex-1 overflow-y-auto overflow-x-hidden md:pt-0 pb-14 md:pb-0 -webkit-overflow-scrolling-touch">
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
        <Route path="/" element={<ProtectedRoute><AppLayout><Index /></AppLayout></ProtectedRoute>} />
        <Route path="/home" element={<ProtectedRoute><AppLayout><HomeDashboard /></AppLayout></ProtectedRoute>} />

        <Route path="/pools" element={<ProtectedRoute><AppLayout><Pools /></AppLayout></ProtectedRoute>} />
        <Route path="/customers" element={<ProtectedRoute><AppLayout><Customers /></AppLayout></ProtectedRoute>} />
        <Route path="/customer/:id" element={<ProtectedRoute><AppLayout><CustomerDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/schedule" element={<ProtectedRoute><AppLayout><Schedule /></AppLayout></ProtectedRoute>} />
        <Route path="/profile" element={<ProtectedRoute><AppLayout><Profile /></AppLayout></ProtectedRoute>} />
        <Route path="/my-routes" element={<ProtectedRoute><AppLayout><MyRoutes /></AppLayout></ProtectedRoute>} />
        <Route path="/map" element={<ProtectedRoute><AppLayout><RouteMap /></AppLayout></ProtectedRoute>} />
        <Route path="/visit/:id" element={<ProtectedRoute><AppLayout><VisitDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/import" element={<ProtectedRoute><AppLayout><ImportData /></AppLayout></ProtectedRoute>} />
        <Route path="/add" element={<ProtectedRoute><AppLayout><AddCustomer /></AppLayout></ProtectedRoute>} />
        <Route path="/location/:id" element={<ProtectedRoute><AppLayout><LocationDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/routes" element={<ProtectedRoute><AppLayout><RoutesLayout /></AppLayout></ProtectedRoute>}>
          <Route index element={<Navigate to="/routes/dashboard" replace />} />
          <Route path="builder" element={<Suspense fallback={<PageLoader />}><RouteBuilder /></Suspense>} />
          <Route path="assignments" element={<Suspense fallback={<PageLoader />}><RouteAssignments /></Suspense>} />
          <Route path="dashboard" element={<Suspense fallback={<PageLoader />}><RouteDashboard /></Suspense>} />
        </Route>
        <Route path="/route/:techId/:date" element={<ProtectedRoute><AppLayout><TechRouteDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/search" element={<ProtectedRoute><AppLayout><SearchPage /></AppLayout></ProtectedRoute>} />
        <Route path="/jobs" element={<ProtectedRoute><AppLayout><Jobs /></AppLayout></ProtectedRoute>} />
        <Route path="/jobs/:id" element={<ProtectedRoute><AppLayout><JobDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/jobs/new" element={<ProtectedRoute><AppLayout><JobCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/tasks" element={<ProtectedRoute><AppLayout><Tasks /></AppLayout></ProtectedRoute>} />
        <Route path="/tasks/new" element={<ProtectedRoute><AppLayout><TaskCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/settings" element={<ProtectedRoute><AppLayout><Settings /></AppLayout></ProtectedRoute>} />
        <Route path="/notifications" element={<ProtectedRoute><AppLayout><Notifications /></AppLayout></ProtectedRoute>} />
        <Route path="/reports" element={<ProtectedRoute><AppLayout><Reports /></AppLayout></ProtectedRoute>} />
        <Route path="/reports/comms" element={<ProtectedRoute><AppLayout><CommsReports /></AppLayout></ProtectedRoute>} />
        <Route path="/reports/call-intelligence" element={<ProtectedRoute><AppLayout><CallIntelligenceReports /></AppLayout></ProtectedRoute>} />
        <Route path="/reports/customer-reports" element={<ProtectedRoute><AppLayout><CustomerReports /></AppLayout></ProtectedRoute>} />
        <Route path="/photos" element={<ProtectedRoute><AppLayout><Photos /></AppLayout></ProtectedRoute>} />
        <Route path="/invoices" element={<ProtectedRoute><AppLayout><Invoices /></AppLayout></ProtectedRoute>} />
        <Route path="/invoices/new" element={<ProtectedRoute><AppLayout><InvoiceCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/invoices/:id" element={<ProtectedRoute><AppLayout><InvoiceDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/payments" element={<ProtectedRoute><AppLayout><Payments /></AppLayout></ProtectedRoute>} />
        <Route path="/payments/payout/:id" element={<ProtectedRoute><AppLayout><PayoutDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/payments/transaction/:id" element={<ProtectedRoute><AppLayout><PaymentDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/expenses" element={<ProtectedRoute><AppLayout><Expenses /></AppLayout></ProtectedRoute>} />
        <Route path="/leads" element={<ProtectedRoute><AppLayout><Leads /></AppLayout></ProtectedRoute>} />
        <Route path="/lead/:id" element={<ProtectedRoute><AppLayout><LeadDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes" element={<ProtectedRoute><AppLayout><Quotes /></AppLayout></ProtectedRoute>} />
        <Route path="/requests" element={<ProtectedRoute><AppLayout><Requests /></AppLayout></ProtectedRoute>} />
        <Route path="/requests/new" element={<ProtectedRoute><AppLayout><RequestCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/requests/:id" element={<ProtectedRoute><AppLayout><RequestDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes/new" element={<ProtectedRoute><AppLayout><QuoteCreate /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes/:id" element={<ProtectedRoute><AppLayout><QuoteDetail /></AppLayout></ProtectedRoute>} />
        <Route path="/quotes/:id/collect-deposit" element={<ProtectedRoute><AppLayout><CollectDeposit /></AppLayout></ProtectedRoute>} />
        <Route path="/training" element={<AdminOnlyRoute><AppLayout><Training /></AppLayout></AdminOnlyRoute>} />
        <Route path="/training/admin" element={<AdminOnlyRoute><AppLayout><TrainingAdmin /></AppLayout></AdminOnlyRoute>} />
        <Route path="/training/course/:id" element={<AdminOnlyRoute><AppLayout><TrainingCourseDetail /></AppLayout></AdminOnlyRoute>} />
        <Route path="/training/lesson/:id" element={<AdminOnlyRoute><AppLayout><TrainingLesson /></AppLayout></AdminOnlyRoute>} />

        <Route path="/privacy" element={<Suspense fallback={<PageLoader />}><PrivacyPolicy /></Suspense>} />
        <Route path="/terms" element={<Suspense fallback={<PageLoader />}><TermsOfService /></Suspense>} />
        <Route path="/reset-password" element={<Suspense fallback={<PageLoader />}><ResetPassword /></Suspense>} />
        <Route path="/r/visit/:token" element={<Suspense fallback={<PageLoader />}><PublicVisitReport /></Suspense>} />
        <Route path="/portal/:token" element={<Suspense fallback={<PageLoader />}><ClientPortal /></Suspense>} />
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
        <AuthProvider>
          <ForcePasswordChange>
            <AppRoutes />
          </ForcePasswordChange>
        </AuthProvider>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
