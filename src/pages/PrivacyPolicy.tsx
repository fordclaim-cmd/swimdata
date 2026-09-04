import { Helmet } from "react-helmet-async";
import {
  PRODUCT_NAME,
  PLATFORM_OPERATOR_NAME,
  DEFAULT_COMPANY_EMAIL,
  DEFAULT_COMPANY_DOMAIN,
} from "@/lib/company";

/**
 * THE PRE-AUTH PRIVACY NOTICE.
 *
 * This page described a DIFFERENT PRODUCT than the one that shipped. It was
 * written when the app was one pool company's internal tool, and it still said
 * so: "used by our employees and authorized partners", "entered by our team",
 * and -- the statement that mattered most -- "The app is invite-only; we do not
 * allow public self sign-up", while src/marketing/SignupStart.tsx has run
 * supabase.auth.signUp() for anyone with an email address since the B1
 * provisioning trigger landed. A privacy notice that misdescribes who uses the
 * service and how they get in is not a stale page; it is a false statement to
 * the people it is written for, and to the app stores that read it.
 *
 * What the product actually is decides the shape of this notice. OnePolerApp is
 * multi-tenant software: independent pool companies sign up, and each brings
 * its own homeowner customers, staff, photos and money. So there are two roles,
 * and the notice has to keep them apart, because the answer to "who do I ask to
 * delete my data" is different for each:
 *
 *   - For a pool company's own account and staff data, the operator is the
 *     controller. Ask us.
 *   - For a homeowner's address, photos, notes and invoices, the POOL COMPANY
 *     is the controller and we are its processor. Ask them. We act on their
 *     instruction, which is also why we cannot delete a homeowner's record on
 *     the homeowner's say-so -- it is not our record to delete.
 *
 * Every fact below was checked against the code, not against what the product
 * intends to do. The sub-processors are the ones the edge functions actually
 * call; the AI paragraph exists because analyze-visit-photos, scan-equipment
 * and summarize-customer-report send photos and customer notes to a model.
 *
 * NOT LEGAL ADVICE. This is an accurate description of the system written by
 * the people who built it. Have counsel review it before launch, and re-read it
 * whenever a new sub-processor is added -- an unlisted one is the usual way a
 * notice like this goes stale.
 */

const EFFECTIVE_DATE = "September 4, 2026";
const OPERATOR = PLATFORM_OPERATOR_NAME;
const CONTACT_EMAIL = DEFAULT_COMPANY_EMAIL;

/** Named because each one receives data, and a list nobody maintains is worse than none. */
const SUBPROCESSORS: ReadonlyArray<{ name: string; role: string }> = [
  { name: "Supabase", role: "hosts the database, file storage and server functions" },
  { name: "Vercel", role: "serves the web application" },
  { name: "Stripe", role: "processes card and bank payments, and our own subscription billing" },
  { name: "Resend", role: "delivers transactional email such as quotes, invoices and visit reports" },
  { name: "OpenPhone", role: "delivers and records text messages and calls, where a pool company connects it" },
  { name: "Google Maps Platform", role: "geocodes addresses and builds driving routes" },
  { name: "An AI model provider", role: "reads photos and notes only for the assistive features described in section 7" },
];

export default function PrivacyPolicy() {
  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>Privacy Policy | {PRODUCT_NAME}</title>
        <meta
          name="description"
          content={`Privacy Policy for ${PRODUCT_NAME} — what the software collects from pool companies and their customers, who it is shared with, and who to ask about your data.`}
        />
        <link rel="canonical" href={`https://${DEFAULT_COMPANY_DOMAIN}/privacy`} />
      </Helmet>

      <main className="mx-auto max-w-3xl px-6 py-12">
        <header className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight">Privacy Policy</h1>
          <p className="mt-2 text-sm text-muted-foreground">Effective {EFFECTIVE_DATE}</p>
        </header>

        <article className="prose prose-slate max-w-none space-y-6 text-foreground">
          <section>
            <p>
              {PRODUCT_NAME} is field service software for pool companies,
              operated by {OPERATOR} ("we," "us," or "our"). Pool companies sign
              up for an account, and their staff use it to schedule visits,
              record work, take photos, send quotes and invoices, and get paid.
            </p>
            <p>
              This notice explains what the software collects, who it is shared
              with, and who to ask about your information. Which of those
              answers applies to you depends on who you are, so section 1 sorts
              that out first.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">1. Two roles, and why it matters to you</h2>
            <p>
              <strong>If you are a pool company using {PRODUCT_NAME}</strong> —
              an owner, office staff or a technician — we hold your account and
              your company's records, and we answer to you for them directly.
            </p>
            <p>
              <strong>If you are a homeowner or property owner served by a pool
              company</strong> that uses this software, that company decides
              what to record about you and how long to keep it. We hold and
              process that information on their instruction. We do not decide
              what goes in your file, and we do not use it to market anything to
              you.
            </p>
            <p>
              The practical consequence: to see, correct or delete a homeowner
              record, ask the pool company that services your property. They can
              do it themselves in the software. If you write to us instead, we
              will pass the request to them, because it is not our record to
              change.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">2. Information we collect</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                <strong>Pool company accounts.</strong> When someone signs up we
                collect a name, email address, company name and password, and we
                create a workspace for that company. Anyone can sign up; there is
                a free tier and paid plans. Staff added afterwards get an account
                with a role the company assigns.
              </li>
              <li>
                <strong>Business records entered by the pool company.</strong>
                Customer names, service addresses, phone numbers and email
                addresses, pool and equipment details, gate codes and access
                notes, service notes, quotes, jobs, invoices and payment history.
                We receive this because a pool company entered or imported it.
              </li>
              <li>
                <strong>Photos and video.</strong> Images technicians capture
                during visits, including the date and the GPS coordinates the
                device records with them.
              </li>
              <li>
                <strong>Location.</strong> With permission, a technician's device
                location, used to confirm they are at the right property when
                they check in and to tag visit photos. Collected only while the
                app is in use. We do not track technicians between jobs and we
                do not collect location in the background.
              </li>
              <li>
                <strong>Messages.</strong> Email and text messages sent through
                the software to customers, and, where a pool company connects a
                phone number, the record of calls and texts to and from it.
              </li>
              <li>
                <strong>Payment information.</strong> Handled by Stripe. Card
                numbers and bank details go to Stripe directly and never reach
                our servers. We keep the amount, the date, the last four digits,
                and Stripe's reference for the payment.
              </li>
              <li>
                <strong>Technical data.</strong> Device type, operating system,
                app version, IP address, and error logs, used to keep the service
                working and to investigate faults.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold">3. How the information is used</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>Run the software: schedule and dispatch visits, record the work, build routes.</li>
              <li>Confirm on-site check-ins and document what was done.</li>
              <li>Produce quotes and invoices, take payments, and send receipts.</li>
              <li>Send service-related email and text messages on a pool company's behalf.</li>
              <li>Keep the service secure, prevent abuse, and meet legal obligations.</li>
              <li>Bill pool companies for their subscription, and count pools for plan limits.</li>
            </ul>
            <p>
              We do not sell personal information, and we do not use one pool
              company's business records to advertise to anyone.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">4. Keeping companies separate</h2>
            <p>
              Each pool company's records are fenced to that company in the
              database itself, not only in the screens. Every table carries the
              company it belongs to, and the database refuses a read or a write
              that crosses that line, whichever part of the software asks.
              Within a company, what a person can see and change depends on the
              role their owner gave them.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">5. Who we share it with</h2>
            <p>
              We share information with the following service providers, each
              under a contract requiring them to protect it and use it only to
              provide their service to us:
            </p>
            <ul className="list-disc pl-6 space-y-2">
              {SUBPROCESSORS.map((p) => (
                <li key={p.name}>
                  <strong>{p.name}</strong> — {p.role}.
                </li>
              ))}
            </ul>
            <p>
              We also share service-related documents, photos and messages with
              the customers of a pool company, about their own property, when
              that company sends them. And we disclose information where the law
              requires it, or to protect someone's rights or safety.
            </p>
            <p>
              If we are ever acquired or merged, account and business records
              would transfer with the business, and we would say so here before
              it took effect.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">6. Camera, photos and location on mobile</h2>
            <p>
              The app asks for camera access to take job-site photos, and for
              "While Using the App" location access to verify check-ins and tag
              those photos. You can refuse or withdraw either at any time in your
              device settings. Refusing location means check-in verification and
              geotagging stop working; the rest of the app continues to work.
              Photos are kept in private storage and are reachable only through
              short-lived links issued to people who are allowed to see them.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">7. Assistive AI features</h2>
            <p>
              Some optional features send data to an AI model provider: reading
              equipment labels from a photo, summarising a customer's service
              history, and describing what a visit photo shows. Only the photo or
              the notes needed for that feature are sent, only when the feature
              is used. The provider processes it to return the result and is not
              permitted to train models on it.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">8. Customer portal links</h2>
            <p>
              When a pool company sends a quote, an invoice or a visit report,
              the message contains a private link. Anyone holding that link can
              see that customer's documents without signing in, so treat it like
              a password and do not forward it. Links expire, and a pool company
              can revoke one at any time.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">9. Email and text messages</h2>
            <p>
              Messages sent through the software are service messages about
              appointments, work and billing, not marketing. Every emailed report
              carries an unsubscribe link, and unsubscribing stops that kind of
              message for that address. It does not cancel service, and a pool
              company can still reach you the way it always could.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">10. How long it is kept</h2>
            <p>
              A pool company's records are kept for as long as its account is
              open, and afterwards only as long as tax, accounting and legal
              rules require. Deleted photos and jobs go to a trash area first and
              can be restored by the company until it empties them. When an
              account closes, we delete or anonymise its records on the schedule
              in our agreement with that company.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">11. Security</h2>
            <p>
              Data is encrypted in transit. Access is controlled by role, the
              database enforces the separation described in section 4, files are
              stored privately and served through short-lived links, and payment
              details never touch our servers. No system is perfectly secure, and
              we do not claim otherwise; if a breach affects your information we
              will notify you and the relevant authority as the law requires.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">12. Your rights</h2>
            <p>
              Depending on where you live, you may have the right to access,
              correct, delete, or receive a copy of your personal information, to
              object to some processing, and not to be discriminated against for
              exercising any of it. We do not sell personal information or share
              it for cross-context behavioural advertising.
            </p>
            <p>
              Where to send the request depends on section 1: homeowners ask the
              pool company that services their property; pool company staff ask
              us at the address below. We answer within the time the applicable
              law allows.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">13. Where data is held</h2>
            <p>
              The service and its providers operate in the United States. If you
              use it from elsewhere, your information is transferred to and
              stored in the United States.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">14. Children</h2>
            <p>
              {PRODUCT_NAME} is business software and is not directed to children
              under 13. We do not knowingly collect their information. If you
              believe a child's information reached us, write to us and we will
              remove it.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">15. Changes</h2>
            <p>
              We may update this notice. If a change materially affects how
              information is handled, we will tell account holders in the app or
              by email before it takes effect, and update the date at the top.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">16. Contact</h2>
            <p>
              Questions about this notice, or a request about your information:{" "}
              <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary underline">
                {CONTACT_EMAIL}
              </a>
              . {PRODUCT_NAME} is operated by {OPERATOR}.
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}
