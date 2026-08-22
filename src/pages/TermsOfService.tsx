import { Helmet } from "react-helmet-async";
import { DEFAULT_COMPANY_NAME, DEFAULT_COMPANY_EMAIL, DEFAULT_COMPANY_DOMAIN } from "@/lib/company";

export default function TermsOfService() {
  const COMPANY = DEFAULT_COMPANY_NAME;
  const CONTACT = DEFAULT_COMPANY_EMAIL;
  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <Helmet>
        <title>{`Terms of Service — ${COMPANY}`}</title>
        <meta name="description" content={`Terms governing use of the ${COMPANY} pool service management application.`} />
        <link rel="canonical" href={`https://${DEFAULT_COMPANY_DOMAIN}/terms`} />
        <meta property="og:title" content={`Terms of Service — ${COMPANY}`} />
        <meta property="og:description" content={`Terms governing use of the ${COMPANY} application.`} />
        <meta property="og:url" content={`https://${DEFAULT_COMPANY_DOMAIN}/terms`} />
      </Helmet>
      <h1 className="text-2xl font-bold text-foreground">Terms of Service</h1>
      <p className="text-sm text-muted-foreground">Last updated: March 22, 2026</p>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">1. Acceptance of Terms</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          By downloading, installing, or using the {COMPANY} application, you agree to be bound by these Terms of Service. If you do not agree, do not use the app.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">2. Use of the Service</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          This application is a pool service management tool intended for use by authorized technicians, managers, and staff of {COMPANY}. You agree to use the app only for its intended purpose and in compliance with all applicable laws.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">3. Account Responsibility</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          You are responsible for maintaining the confidentiality of your account credentials and for all activities that occur under your account.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">4. Intellectual Property</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          All content, features, and functionality of this application are owned by {COMPANY} and are protected by copyright, trademark, and other intellectual property laws.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">5. Limitation of Liability</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {COMPANY} shall not be liable for any indirect, incidental, special, or consequential damages arising from your use of the application.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">6. Termination</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          We reserve the right to suspend or terminate your access to the app at any time, with or without cause.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">7. Contact</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          For questions regarding these terms, contact us at {CONTACT}.
        </p>
      </section>
    </div>
  );
}
