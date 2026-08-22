import { Helmet } from "react-helmet-async";
import { DEFAULT_COMPANY_NAME, DEFAULT_COMPANY_EMAIL, DEFAULT_COMPANY_DOMAIN } from "@/lib/company";

const EFFECTIVE_DATE = "June 5, 2026";
const COMPANY = DEFAULT_COMPANY_NAME;
const CONTACT_EMAIL = DEFAULT_COMPANY_EMAIL;

export default function PrivacyPolicy() {
  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>Privacy Policy | {COMPANY}</title>
        <meta
          name="description"
          content={`Privacy Policy for the ${COMPANY} field service app — how we collect, use, and protect technician and customer data.`}
        />
        <link rel="canonical" href={`https://${DEFAULT_COMPANY_DOMAIN}/privacy`} />
      </Helmet>

      <main className="mx-auto max-w-3xl px-6 py-12">
        <header className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight">Privacy Policy</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Effective {EFFECTIVE_DATE}
          </p>
        </header>

        <article className="prose prose-slate max-w-none space-y-6 text-foreground">
          <section>
            <p>
              {COMPANY} ("we," "us," or "our") operates a field service
              management application used by our employees and authorized
              partners to schedule pool maintenance, track work, capture
              photos, and communicate with customers. This Privacy Policy
              explains what information we collect through the app, how we
              use it, and the choices you have.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">1. Information We Collect</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                <strong>Account information:</strong> name, email, phone, and
                role assigned by an administrator. The app is invite-only;
                we do not allow public self sign-up.
              </li>
              <li>
                <strong>Customer and job data:</strong> property addresses,
                contacts, service notes, invoices, and equipment details
                entered by our team.
              </li>
              <li>
                <strong>Photos and media:</strong> photos technicians take
                during visits, including embedded EXIF metadata such as the
                date taken and the GPS coordinates captured by the device.
              </li>
              <li>
                <strong>Location data:</strong> with your permission, we
                collect device GPS location to verify check-ins at the
                correct property and to geotag visit photos. Location is
                only collected while you are using the app.
              </li>
              <li>
                <strong>Device and log data:</strong> device type, operating
                system, app version, IP address, and basic diagnostic logs
                to keep the service reliable.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold">2. How We Use Information</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>Schedule, dispatch, and complete pool service visits.</li>
              <li>Verify on-site check-ins and document work performed.</li>
              <li>Generate invoices, accept payments, and send receipts.</li>
              <li>Communicate with customers about appointments and service.</li>
              <li>Maintain security, prevent abuse, and comply with the law.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold">3. Location Permission</h2>
            <p>
              The app requests "While Using the App" location permission so
              technicians can check in at customer properties and so photos
              are geotagged. You can deny or revoke this permission at any
              time in your device settings, but some features (check-in
              verification, geotagged photos) will not work without it.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">4. Camera and Photos</h2>
            <p>
              The app uses the camera to capture job-site photos. Photos are
              stored in our secured cloud storage and are only accessible to
              authorized staff and, where applicable, the related customer
              via a private link.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">5. How We Share Information</h2>
            <p>
              We do not sell personal information. We share data only with:
            </p>
            <ul className="list-disc pl-6 space-y-2">
              <li>
                <strong>Service providers</strong> that host our backend,
                process payments (Stripe), send SMS/email, and provide
                mapping and AI features, under contracts that require them
                to protect the data.
              </li>
              <li>
                <strong>Customers</strong> of {COMPANY}, who receive
                service-related documents, photos, and communications about
                their own property.
              </li>
              <li>
                <strong>Authorities</strong> when required by law or to
                protect rights, safety, or property.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold">6. Data Retention</h2>
            <p>
              We retain account, job, and photo records for as long as
              needed to operate the business and to meet tax, accounting,
              and legal requirements. You may request deletion of your
              personal information by emailing us at the address below.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">7. Security</h2>
            <p>
              We use industry-standard safeguards including encryption in
              transit, role-based access control, row-level security on our
              database, and private storage with short-lived signed URLs.
              No system is perfectly secure, but we work to protect your
              information.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">8. Children</h2>
            <p>
              The app is intended for our employees and business customers
              and is not directed to children under 13. We do not knowingly
              collect information from children.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">9. Your Choices</h2>
            <p>
              You can request access to, correction of, or deletion of your
              personal information, and you can revoke camera or location
              permissions in your device settings at any time.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">10. Changes</h2>
            <p>
              We may update this Privacy Policy from time to time. Material
              changes will be communicated in-app or by email.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold">11. Contact Us</h2>
            <p>
              Questions about this policy? Email{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-primary underline"
              >
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}