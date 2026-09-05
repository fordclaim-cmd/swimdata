import { lazy, Suspense, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import {
  LogOut, Users, SlidersHorizontal, Bell, DatabaseBackup, UserCircle, Plug,
  Building2, Palette, Briefcase, Package, CreditCard, Receipt, Bot,
  ChevronRight, History, Eye, Mail, Smartphone, Wallet,
} from "lucide-react";
import { Separator } from "@/components/ui/separator";
import AdminCustomFields from "@/components/admin/AdminCustomFields";
import AdminImportExport from "@/components/admin/AdminImportExport";
import AdminDuplicateCustomers from "@/components/admin/AdminDuplicateCustomers";
import PhotoCompressionBackfill from "@/components/admin/PhotoCompressionBackfill";
import LocationCoordsBackfill from "@/components/admin/LocationCoordsBackfill";
import AdminAuditLog from "@/components/admin/AdminAuditLog";
import AdminEmailLog from "@/components/admin/AdminEmailLog";
import AppVersionManager from "@/components/admin/AppVersionManager";
import UploadHealthWidget from "@/components/UploadHealthWidget";
import MobileHeader from "@/components/MobileHeader";
import { useIsMobile } from "@/hooks/use-mobile";

const BrandingTab = lazy(() => import("@/pages/settings/BrandingTab"));
const ExpenseTrackingTab = lazy(() => import("@/pages/settings/ExpenseTrackingTab"));
const CompanyTab = lazy(() => import("@/pages/settings/CompanyTab"));
const ProfileTab = lazy(() => import("@/pages/settings/ProfileTab"));
const NotificationsTab = lazy(() => import("@/pages/settings/NotificationsTab"));
const IntegrationsTab = lazy(() => import("@/pages/settings/IntegrationsTab"));
const BusinessProfilesTab = lazy(() => import("@/pages/settings/BusinessProfilesTab"));
const ProductsServicesTab = lazy(() => import("@/pages/settings/ProductsServicesTab"));
const OnlinePaymentsTab = lazy(() => import("@/pages/settings/OnlinePaymentsTab"));
const ClientHubPreviewTab = lazy(() => import("@/pages/settings/ClientHubPreviewTab"));
const ManageTeamTab = lazy(() => import("@/pages/settings/ManageTeamTab"));
const BillingTab = lazy(() => import("@/pages/settings/BillingTab"));
const PaymentsTab = lazy(() => import("@/pages/settings/PaymentsTab"));

/**
 * Warm a tab's chunk before it is needed.
 *
 * All 13 panels are code-split, and nothing prefetched them — so the first click
 * on any tab paid a full chunk download before rendering anything. Hovering (or
 * touching) a nav item is a reliable signal that the click is coming, and the
 * module registry dedupes, so by the time lazy() runs the chunk is already
 * resolved and the panel appears immediately.
 *
 * Deliberately not a preload of all 13 at mount: that would trade one slow tab
 * for a slower Settings page and pull down panels most people never open.
 */
const TAB_IMPORTS: Partial<Record<SettingsSection, () => Promise<unknown>>> = {
  branding: () => import("@/pages/settings/BrandingTab"),
  "expense-tracking": () => import("@/pages/settings/ExpenseTrackingTab"),
  "company-settings": () => import("@/pages/settings/CompanyTab"),
  profile: () => import("@/pages/settings/ProfileTab"),
  notifications: () => import("@/pages/settings/NotificationsTab"),
  integrations: () => import("@/pages/settings/IntegrationsTab"),
  "business-profiles": () => import("@/pages/settings/BusinessProfilesTab"),
  "products-services": () => import("@/pages/settings/ProductsServicesTab"),
  "online-payments": () => import("@/pages/settings/OnlinePaymentsTab"),
  "client-hub": () => import("@/pages/settings/ClientHubPreviewTab"),
  users: () => import("@/pages/settings/ManageTeamTab"),
  billing: () => import("@/pages/settings/BillingTab"),
  payments: () => import("@/pages/settings/PaymentsTab"),
};

const warmed = new Set<string>();
function prefetchTab(id: SettingsSection) {
  if (warmed.has(id)) return;
  warmed.add(id);
  // Failure is not worth surfacing: the click path imports it again and will
  // report a genuine problem there.
  TAB_IMPORTS[id]?.().catch(() => warmed.delete(id));
}

type SettingsSection = string;

const businessManagementItems = [
  { id: "company-settings", label: "Company Settings", icon: Building2 },
  { id: "branding", label: "Branding", icon: Palette },
  { id: "business-profiles", label: "Business Profiles", icon: Briefcase },
  { id: "products-services", label: "Products & Services", icon: Package },
  { id: "custom-fields", label: "Custom Fields", icon: SlidersHorizontal },
  { id: "online-payments", label: "Online Payments", icon: CreditCard },
  { id: "expense-tracking", label: "Expense Tracking", icon: Receipt },
  { id: "client-hub", label: "Client Hub Preview", icon: Eye },
];

const TabFallback = () => (
  <div className="flex justify-center py-12">
    <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
  </div>
);

export default function Settings() {
  const { isAdmin, isManager, signOut } = useAuth();
  const showAdminSection = isAdmin || isManager;
  const isMobile = useIsMobile();
  const [activeSection, setActiveSection] = useState<SettingsSection | null>(null);
  // Stripe Checkout and the billing portal both return to /settings?tab=billing.
  // Without honouring that param the customer lands back on Company Settings
  // after paying, with no sign anything happened. A click still wins over the
  // URL, so this only decides the *initial* section.
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionFromUrl = searchParams.get("tab");

  // Business Management settings are for owners/managers only.
  // Billing is admin-only: managers get the rest of Business Management but a
  // subscription is the owner's to change, and both billing edge functions
  // require the `owner` company_role anyway.
  const businessItems = showAdminSection
    ? [...businessManagementItems, ...(isAdmin
        ? [
            { id: "payments", label: "Payments", icon: CreditCard },
            { id: "billing", label: "Billing", icon: Wallet },
          ]
        : [])]
    : [];

  const accountItems = [
    { id: "profile", label: "Profile", icon: UserCircle },
    ...(isAdmin || isManager ? [{ id: "users", label: "Manage Team", icon: Users }] : []),
    ...(showAdminSection ? [{ id: "notifications", label: "Notifications", icon: Bell }] : []),
    ...(isAdmin ? [{ id: "data", label: "Import / Export", icon: DatabaseBackup }] : []),
    ...(isAdmin ? [{ id: "duplicates", label: "Duplicate Cleanup", icon: Users }] : []),
    ...(isAdmin ? [{ id: "integrations", label: "Integrations", icon: Plug }] : []),
    ...(isAdmin ? [{ id: "app-versions", label: "App Versions", icon: Smartphone }] : []),
    ...(isAdmin ? [{ id: "audit-log", label: "Audit Log", icon: History }] : []),
    ...(isAdmin ? [{ id: "email-log", label: "Email Log", icon: Mail }] : []),
  ];

  const allItems = [...businessItems, ...accountItems];

  // Only honour ?tab= when it names a section this user is actually allowed to
  // see, so a stale or hand-edited link falls back to the default rather than
  // rendering a blank pane.
  const urlSection = allItems.some((i) => i.id === sectionFromUrl)
    ? (sectionFromUrl as SettingsSection)
    : null;

  // Mobile is a drill-down: the menu is the landing screen and a section opens
  // on tap. A ?tab= deep link has to count as that tap. It did not, because this
  // branch tested the raw `activeSection` state (null on first render) while
  // only the desktop pane read the resolved value -- so Stripe Checkout and the
  // billing portal, which both redirect to /settings?tab=billing, dropped a
  // customer who had just paid on their phone back onto the settings menu with
  // no sign the payment had gone through.
  const mobileSection = activeSection ?? urlSection;

  const effectiveSection: SettingsSection =
    activeSection ?? urlSection ?? (showAdminSection ? "company-settings" : "profile");

  const currentItem = allItems.find((i) => i.id === mobileSection);

  // Back has to clear the URL too, or ?tab= immediately reopens the section.
  const closeSection = () => {
    setActiveSection(null);
    if (searchParams.has("tab")) {
      const next = new URLSearchParams(searchParams);
      next.delete("tab");
      setSearchParams(next, { replace: true });
    }
  };

  const renderContent = () => {
    // Hard guard: never render business settings for non-admin/manager roles.
    if (!showAdminSection && !accountItems.some((i) => i.id === effectiveSection)) {
      return <ProfileTab />;
    }
    switch (effectiveSection) {
      case "company-settings": return <CompanyTab />;
      case "branding": return <BrandingTab onNavigateToBusinessProfiles={() => setActiveSection("business-profiles")} />;
      case "business-profiles": return <BusinessProfilesTab />;
      case "products-services": return <ProductsServicesTab />;
      case "custom-fields": return <AdminCustomFields />;
      case "online-payments": return <OnlinePaymentsTab />;
      case "expense-tracking": return <ExpenseTrackingTab />;
      case "client-hub": return <ClientHubPreviewTab />;
      case "payments": return isAdmin ? <PaymentsTab /> : <ProfileTab />;
      case "billing": return isAdmin ? <BillingTab /> : <ProfileTab />;
      case "profile": return <ProfileTab />;
      case "users": return <ManageTeamTab />;
      case "notifications": return <NotificationsTab />;
      case "data": return (
        <div className="space-y-6">
          <h2 className="text-xl font-bold text-foreground">Import / Export</h2>
          <AdminImportExport />
          <UploadHealthWidget />
          <PhotoCompressionBackfill />
          <LocationCoordsBackfill />
        </div>
      );
      case "duplicates": return (
        <div className="space-y-6">
          <h2 className="text-xl font-bold text-foreground">Duplicate Cleanup</h2>
          <p className="text-sm text-muted-foreground">Customers that share a phone number or email. Click <strong>Merge into…</strong> on the record you want to discard — all its pools, invoices, jobs, quotes, calls and messages will move to the keeper.</p>
          <AdminDuplicateCustomers />
        </div>
      );
      case "integrations": return <IntegrationsTab />;
      case "app-versions": return <AppVersionManager />;
      case "audit-log": return <AdminAuditLog />;
      case "email-log": return <AdminEmailLog />;
      default: return <CompanyTab />;
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={isMobile && currentItem ? currentItem.label : "Settings"}
        showBack={isMobile && !!mobileSection}
        onBack={closeSection}
        rightActions={
          <button onClick={signOut} className="text-primary-foreground/90 text-sm font-semibold flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-white/10 transition-colors">
            <LogOut className="h-4 w-4" />
            <span className="hidden sm:inline">Logout</span>
          </button>
        }
      />

      <div className="w-full flex gap-4 p-4 pb-24">
        <aside className="w-64 shrink-0 hidden md:block">
          <div className="rounded-2xl glass-panel overflow-hidden sticky top-4">
            <div className="bg-card border-b border-border px-4 py-3">
              <div className="font-display text-sm font-bold text-heading">Settings</div>
              <div className="text-[11px] text-muted-foreground">Configure your workspace</div>
            </div>
            <div className="p-3 space-y-4">
              {businessItems.length > 0 && <div>
                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mb-2 px-1">Business Management</p>
                <nav className="space-y-0.5">
                  {businessItems.map((item) => (
                    <button
                      key={item.id}
                      onMouseEnter={() => prefetchTab(item.id)}
                      onFocus={() => prefetchTab(item.id)}
                      onTouchStart={() => prefetchTab(item.id)}
                      onClick={() => setActiveSection(item.id)}
                      className={`w-full text-left px-2 py-1.5 rounded text-sm transition-colors ${effectiveSection === item.id ? "bg-primary/10 text-primary font-medium" : "text-muted-foreground hover:text-foreground hover:bg-muted/50"}`}
                    >
                      {item.label}
                    </button>
                  ))}
                </nav>
              </div>}

              <div>
                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mb-2 px-1">Account</p>
                <nav className="space-y-0.5">
                  {accountItems.map((item) => (
                    <button
                      key={item.id}
                      onMouseEnter={() => prefetchTab(item.id)}
                      onFocus={() => prefetchTab(item.id)}
                      onTouchStart={() => prefetchTab(item.id)}
                      onClick={() => setActiveSection(item.id)}
                      className={`w-full text-left px-2 py-1.5 rounded text-sm transition-colors ${effectiveSection === item.id ? "bg-primary/10 text-primary font-medium" : "text-muted-foreground hover:text-foreground hover:bg-muted/50"}`}
                    >
                      {item.label}
                    </button>
                  ))}
                </nav>
              </div>

              <Separator />

              <button
                onClick={signOut}
                className="w-full flex items-center gap-2 px-2 py-2 rounded text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors"
              >
                <LogOut className="h-4 w-4" />
                Log out
              </button>
            </div>
          </div>
        </aside>

        <div className="md:hidden w-full">
          {!mobileSection ? (
            <div className="p-4 space-y-6">
              {businessItems.length > 0 && <div>
                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mb-2 px-1">Business Management</p>
                <nav className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
                  {businessItems.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        onMouseEnter={() => prefetchTab(item.id)}
                      onFocus={() => prefetchTab(item.id)}
                      onTouchStart={() => prefetchTab(item.id)}
                      onClick={() => setActiveSection(item.id)}
                        className="w-full flex items-center gap-3 px-4 py-3 text-left text-sm font-medium text-foreground active:bg-muted/60 transition-colors"
                      >
                        <Icon className="h-5 w-5 text-muted-foreground shrink-0" strokeWidth={2.5} />
                        <span className="flex-1 truncate">{item.label}</span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" strokeWidth={2.5} />
                      </button>
                    );
                  })}
                </nav>
              </div>}
              <div>
                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mb-2 px-1">Account</p>
                <nav className="rounded-xl border border-border bg-card overflow-hidden divide-y divide-border">
                  {accountItems.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        onMouseEnter={() => prefetchTab(item.id)}
                      onFocus={() => prefetchTab(item.id)}
                      onTouchStart={() => prefetchTab(item.id)}
                      onClick={() => setActiveSection(item.id)}
                        className="w-full flex items-center gap-3 px-4 py-3 text-left text-sm font-medium text-foreground active:bg-muted/60 transition-colors"
                      >
                        <Icon className="h-5 w-5 text-muted-foreground shrink-0" strokeWidth={2.5} />
                        <span className="flex-1 truncate">{item.label}</span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" strokeWidth={2.5} />
                      </button>
                    );
                  })}
                </nav>
              </div>
              <button
                onClick={signOut}
                className="w-full flex items-center justify-center gap-2 px-3 py-3 rounded-xl border border-destructive/30 text-sm font-semibold text-destructive bg-destructive/5 active:bg-destructive/10 transition-colors"
              >
                <LogOut className="h-4 w-4" strokeWidth={2.5} />
                Log out
              </button>
            </div>
          ) : (
            // Gated on isMobile as well as the CSS container. Both this block
            // and the desktop <main> below are always in the DOM -- only their
            // visibility differs -- so rendering the tab in both mounted every
            // settings panel twice and fired its queries twice, on every screen
            // size. Billing asked v_company_usage twice, Payments hit the
            // Connect status endpoint twice, and so on.
            <div className="p-4">
              {isMobile && <Suspense fallback={<TabFallback />}>{renderContent()}</Suspense>}
            </div>
          )}
        </div>

        <main className={`flex-1 hidden md:block ${effectiveSection === "users" || effectiveSection === "data" || effectiveSection === "audit-log" ? "w-full" : "max-w-3xl"}`}>
          <div className="rounded-2xl glass-panel overflow-hidden">
            <div className="bg-card border-b border-border px-4 py-3">
              <div className="font-display text-sm font-bold text-heading">
                {currentItem?.label ?? "Company Settings"}
              </div>
            </div>
            <div className="p-6">
              {!isMobile && <Suspense fallback={<TabFallback />}>{renderContent()}</Suspense>}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
