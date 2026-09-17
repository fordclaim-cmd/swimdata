/**
 * Which rate-limit budgets each client-portal action is counted against.
 *
 * Pure, and free of Deno and npm: imports, so src/test/edge-security/
 * portal-rate-limits.test.ts can assert the rules an action gets rather than
 * the text that builds them. How a rule is counted lives in ./rate-limit.ts.
 */
import type { RateLimitRule } from "./rate-limit.ts";

/**
 * Actions that mint a Stripe object. Each one is a live API call against the
 * tenant's connected account and leaves a PaymentIntent, SetupIntent or
 * confirmation behind, so these get their own much tighter budget than a read.
 */
const STRIPE_MINTING_ACTIONS = new Set([
  "create_payment_intent",
  "create_deposit_payment_intent",
  "create_setup_intent",
  // Retrieves the SetupIntent and its PaymentMethod from the connected account.
  "record_saved_method",
]);

/**
 * Actions that write down a payment the browser has already confirmed with
 * Stripe (IP-07 review). They mint nothing. They record money that has already
 * moved and, for an invoice, cancel the invoice's other open payment forms, so a
 * refusal here is what lets a second tab debit the balance again.
 *
 * They used to share the Stripe budget above, and the page asks for a new
 * payment intent on every invoice open, method switch, Save toggle and cancelled
 * form, from every tab of one emailed link, all on one token. A homeowner could
 * spend that budget before paying and get a 429 from the confirmation after
 * their bank payment went to processing. They now have a budget of their own
 * that nothing done before paying can spend.
 */
const PAYMENT_CONFIRMING_ACTIONS = new Set(["confirm_payment", "confirm_deposit_payment"]);

/**
 * Actions that write a new record into the tenant's CRM from an unauthenticated
 * request -- a work order, or a lead. Both land in front of office staff and
 * both can trip the automation engine into sending mail, so an abuser with one
 * valid token could otherwise fill a pool company's inbox from a browser.
 */
const RECORD_CREATING_ACTIONS = new Set(["create_request", "refer_friend"]);

/**
 * ── RATE LIMITS, AND WHERE THE NUMBERS COME FROM ──
 *
 * Opening the portal issues roughly six to ten POSTs in a couple of seconds
 * (bootstrap, list_invoices, list_quotes, list_appointments, list_requests,
 * wallet), and a homeowner clicking into two or three invoices adds a handful
 * more. Call a heavy legitimate minute 30 requests.
 *
 *   token, 60/min   -- twice that heaviest minute, so no real session can
 *                      reach it, while a script driving one valid token is
 *                      capped at a rate a human cannot produce.
 *   IP,    120/min  -- four heavy sessions at once, which covers a household,
 *                      an HOA office, or a carrier NAT. This is ALSO the only
 *                      rule that binds a token guesser: every guess is a new
 *                      token, so the token rule never fires against one. The
 *                      audit's 25-guesses-25-answers run now stops at 120.
 *
 * Stripe-minting actions, 10 per 10 min per token and 30 per 10 min per IP.
 * Paying an invoice mints one intent; a homeowner fixing a declined card might
 * genuinely make three or four attempts in a sitting. Ten leaves room for that
 * and for the idempotent replays client-portal documents, and still stops an
 * unauthenticated caller from opening intents in a loop.
 *
 * Payment confirmations, 20 per 10 min per token and 60 per 10 min per IP. The
 * page confirms once for each payment Stripe.js reports as moving money, and
 * asks once more if that answer is lost, so a homeowner paying several invoices
 * in a sitting stays well inside twenty. Each call still retrieves one intent,
 * and for an invoice lists and cancels its other forms, against the tenant's
 * connected account, so a script replaying one intent id is bounded too.
 *
 * Record-creating actions, 5/hour per token and 20/hour per IP. Submitting a
 * service request or referring a neighbour is a considered act; nobody does it
 * six times an hour, and the cost of being wrong is a delayed second referral,
 * not a lost payment.
 */
export function portalRateLimitRules(action: string | undefined, token: string, ip: string | null): RateLimitRule[] {
  // Burst AND sustained. The two minute-windows below stop a flood; on their
  // own they do not stop a patient caller, because 120/minute is 2/second and
  // a scanner pacing itself under that never trips anything. The expensive
  // actions already carry longer windows further down -- these give the BASE
  // path, which every request pays including token validation, the same shape.
  //
  // 1,200/hour per IP is twenty portal requests a minute averaged over an hour:
  // far above a homeowner reading an invoice and paying it, and above an office
  // NAT with several customers doing so at once, while bounding what a single
  // address can spend of a service-role function's time in a day.
  const rules: RateLimitRule[] = [
    { scope: "client-portal:ip", identity: ip, limit: 120, windowSeconds: 60 },
    { scope: "client-portal:ip:hour", identity: ip, limit: 1200, windowSeconds: 3600 },
    { scope: "client-portal:token", identity: token, limit: 60, windowSeconds: 60 },
    { scope: "client-portal:token:hour", identity: token, limit: 400, windowSeconds: 3600 },
  ];
  if (action && STRIPE_MINTING_ACTIONS.has(action)) {
    rules.push(
      { scope: "client-portal:stripe:ip", identity: ip, limit: 30, windowSeconds: 600 },
      { scope: "client-portal:stripe:token", identity: token, limit: 10, windowSeconds: 600 },
    );
  }
  if (action && PAYMENT_CONFIRMING_ACTIONS.has(action)) {
    rules.push(
      { scope: "client-portal:confirm:ip", identity: ip, limit: 60, windowSeconds: 600 },
      { scope: "client-portal:confirm:token", identity: token, limit: 20, windowSeconds: 600 },
    );
  }
  if (action && RECORD_CREATING_ACTIONS.has(action)) {
    rules.push(
      { scope: "client-portal:create:ip", identity: ip, limit: 20, windowSeconds: 3600 },
      { scope: "client-portal:create:token", identity: token, limit: 5, windowSeconds: 3600 },
    );
  }
  return rules;
}
