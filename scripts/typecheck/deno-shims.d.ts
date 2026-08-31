// GUARD 5 -- the ambient declarations that let `tsc` see supabase/functions/**.
//
// WHY THIS FILE EXISTS. Before 2026-08-26, `npm run typecheck` covered ZERO of
// the edge functions. `tsc -b` builds tsconfig.app.json (include: ["src"]) and
// tsconfig.node.json (include: ["vite.config.ts"]); neither names
// supabase/functions. That was PROVEN by inserting
//
//     const DELIBERATE_TYPE_ERROR: number = "not a number";
//
// into supabase/functions/send-visit-report/index.ts -- `npm run typecheck`
// exited 0 with no diagnostic. The identical line in src/lib/route-changes.ts
// exited 2. So every money path (stripe-webhook, manage-invoices, client-portal,
// collect-deposit) had no type coverage at all, and `npm run schema:audit` was
// the only guard that reached them.
//
// Deno is not installed on this machine and is not a dependency of this repo, so
// `deno check` is not an option here. Instead tsconfig.functions.json compiles
// the functions with plain `tsc` and this file supplies the two things Deno
// would otherwise provide: the `Deno` global, and the remote URL / `npm:`
// specifiers that TypeScript's module resolver cannot fetch.
//
// WHAT THIS BUYS AND WHAT IT DOES NOT.
//   IT DOES catch every error inside a function's own code: wrong argument
//   counts, bad arithmetic on a string, a misspelled local, an object literal
//   that does not match a declared type, an unreachable branch's return type.
//   IT DOES type the Supabase client for real -- the `https://esm.sh/...` and
//   `npm:...` supabase-js specifiers below re-export the genuine .d.ts from
//   node_modules, so `.from().select()` chains are checked the same way they are
//   in src/.
//   IT DOES NOT type Stripe or the deno.land std modules; those have no local
//   package to borrow from, so they are declared loosely and their call sites
//   are effectively `any`. Do not read "typecheck passed" as "the Stripe call is
//   correct".
//   IT DOES NOT know a PostgREST select string names a real column. Nothing tsc
//   does ever will. That is `npm run schema:audit`, and it is the only guard
//   that can see inside a select string.
//
// ADDING A NEW REMOTE IMPORT. There is deliberately NO wildcard
// `declare module "https://*"` here. A wildcard would make every future remote
// import silently `any`, which is the exact shape of failure this repo keeps
// paying for: a guard that reports success without having checked. If you add a
// new remote specifier, typecheck fails with TS2307 naming it, and you add four
// lines below. That friction is the feature.

// ── the Deno global ──────────────────────────────────────────────────────────
// Only the surface this repo actually uses, measured 2026-08-26:
//   143x Deno.env.get   35x Deno.serve   22x Deno.test   1x Deno.env.toObject
// Kept deliberately narrow. A full lib.deno.d.ts would type things nobody calls
// and would drift from whatever the deployed runtime really is.
declare namespace Deno {
  interface Env {
    get(key: string): string | undefined;
    set(key: string, value: string): void;
    has(key: string): boolean;
    delete(key: string): void;
    toObject(): Record<string, string>;
  }
  const env: Env;

  interface ServeHandlerInfo {
    remoteAddr: { hostname: string; port: number; transport: string };
  }
  type ServeHandler = (
    request: Request,
    info?: ServeHandlerInfo,
  ) => Response | Promise<Response>;
  interface ServeOptions {
    port?: number;
    hostname?: string;
    signal?: AbortSignal;
    onListen?: (params: { hostname: string; port: number }) => void;
    onError?: (error: unknown) => Response | Promise<Response>;
  }
  interface HttpServer {
    finished: Promise<void>;
    shutdown(): Promise<void>;
  }
  function serve(handler: ServeHandler): HttpServer;
  function serve(options: ServeOptions, handler: ServeHandler): HttpServer;

  interface TestDefinition {
    name: string;
    fn: (t?: unknown) => void | Promise<void>;
    ignore?: boolean;
    only?: boolean;
    sanitizeResources?: boolean;
    sanitizeOps?: boolean;
    sanitizeExit?: boolean;
    permissions?: unknown;
  }
  function test(def: TestDefinition): void;
  function test(name: string, fn: (t?: unknown) => void | Promise<void>): void;

  function exit(code?: number): never;
}

// ── supabase-js, typed for real ──────────────────────────────────────────────
// Each of these re-exports the genuine node_modules/@supabase/supabase-js types,
// so a bad `.from()`/`.rpc()` signature in an edge function is a compile error
// exactly as it is in src/. The versions in the specifiers are pinned by the
// call sites; they do NOT have to match the node_modules version for the shape
// to be right, and pretending otherwise would just make this file churn.
//
// THE BARE `@2` SPECIFIERS ARE GONE, AND THEIR ABSENCE IS A GUARD. 23 imports
// across supabase/functions/ said `@supabase/supabase-js@2` with no version. An
// unpinned specifier is not pinned by anything else either: deno.lock carries a
// redirect for it, but production resolved 2.112.4 while that redirect names
// 2.107.0, so the lockfile demonstrably does not reach the deployed functions.
// 2.112.x builds the functions client with `omitApiKeyAsBearer: true` and will
// not use a new-format (`sb_secret_`) key as the Bearer — which silently
// removed the Authorization header from every function-to-function hop and
// disabled all outbound transactional email for months. See
// supabase/functions/_shared/invoke-function.ts.
//
// Every one of those is now `@2.112.4`. Re-introducing a bare `@2` import fails
// here with TS2307 naming the file, because there is deliberately no
// declaration for it any more. Do not add one back; add the pinned version.
declare module "https://esm.sh/@supabase/supabase-js@2.112.4" {
  export * from "@supabase/supabase-js";
}
declare module "https://esm.sh/@supabase/supabase-js@2.98.0" {
  export * from "@supabase/supabase-js";
}
declare module "https://esm.sh/@supabase/supabase-js@2.45.0" {
  export * from "@supabase/supabase-js";
}
declare module "npm:@supabase/supabase-js@2.112.4" {
  export * from "@supabase/supabase-js";
}
declare module "npm:@supabase/supabase-js@2.57.2" {
  export * from "@supabase/supabase-js";
}
// `/cors` is a REAL subpath export of supabase-js (checked against
// node_modules/@supabase/supabase-js/package.json at 2.112.4 -- it exports
// "./cors"). It looked like a typo and is not one; do not "fix" it.
declare module "https://esm.sh/@supabase/supabase-js@2.98.0/cors" {
  export * from "@supabase/supabase-js/cors";
}
declare module "npm:@supabase/supabase-js@2.112.4/cors" {
  export * from "@supabase/supabase-js/cors";
}

// ── zod, typed for real ──────────────────────────────────────────────────────
declare module "npm:zod@3" {
  export * from "zod";
}

// ── deno.land std ────────────────────────────────────────────────────────────
// `serve` from std/http is the pre-Deno.serve entry point. Same signature.
declare module "https://deno.land/std@0.168.0/http/server.ts" {
  export function serve(
    handler: (request: Request) => Response | Promise<Response>,
    options?: { port?: number; hostname?: string; signal?: AbortSignal },
  ): Promise<void>;
}
declare module "https://deno.land/std@0.190.0/http/server.ts" {
  export function serve(
    handler: (request: Request) => Response | Promise<Response>,
    options?: { port?: number; hostname?: string; signal?: AbortSignal },
  ): Promise<void>;
}
declare module "https://deno.land/std@0.224.0/assert/mod.ts" {
  export function assert(expr: unknown, msg?: string): asserts expr;
  export function assertEquals<T>(actual: T, expected: T, msg?: string): void;
  export function assertNotEquals<T>(actual: T, expected: T, msg?: string): void;
  export function assertExists<T>(actual: T, msg?: string): void;
  export function assertStrictEquals<T>(actual: T, expected: T, msg?: string): void;
  export function assertThrows(fn: () => unknown, msg?: string): unknown;
  export function assertRejects(fn: () => Promise<unknown>, msg?: string): Promise<unknown>;
  export function assertArrayIncludes<T>(actual: ArrayLike<T>, expected: ArrayLike<T>, msg?: string): void;
  export function assertMatch(actual: string, expected: RegExp, msg?: string): void;
  export function assertObjectMatch(actual: Record<PropertyKey, unknown>, expected: Record<PropertyKey, unknown>, msg?: string): void;
  export function fail(msg?: string): never;
}

// ── React and react-email, typed for real where possible ─────────────────────
// The transactional email templates are .tsx rendered server-side with
// @react-email. React itself is a real dependency of this repo, so borrow it.
declare module "npm:react@18.3.1" {
  import * as React from "react";
  export = React;
}
declare module "npm:@react-email/components@0.0.22" {
  export const Body: any;
  export const Button: any;
  export const Column: any;
  export const Container: any;
  export const Head: any;
  export const Heading: any;
  export const Hr: any;
  export const Html: any;
  export const Img: any;
  export const Link: any;
  export const Preview: any;
  export const Row: any;
  export const Section: any;
  export const Tailwind: any;
  export const Text: any;
  export function render(component: any, options?: any): string;
  export function renderAsync(component: any, options?: any): Promise<string>;
}

// ── Stripe ───────────────────────────────────────────────────────────────────
// The SERVER-side `stripe` package is NOT a dependency of this repo -- only
// @stripe/stripe-js and @stripe/react-stripe-js, which are the browser halves --
// so there is no local .d.ts to borrow and the real API surface cannot be
// checked here. What IS declared is exactly the set of `Stripe.*` type names the
// edge functions reference, enumerated from the source on 2026-08-26. They are
// `any`, so the SHAPE of a Stripe object is not validated; what this buys is
// that the surrounding code compiles, which is how the four uses of an
// UNDEFINED bare `stripe` identifier in stripe-webhook/index.ts became visible.
//
// Referencing a `Stripe.Something` that is not listed here fails with TS2694
// naming it. Add it. Deliberately not a catch-all: see the header.
//
// TO MAKE THESE REAL: add `stripe` as a devDependency and replace this block
// with `export * from "stripe"` / `export = Stripe`. That is a one-line
// package.json change plus a lockfile update, and it would put genuine type
// checking on every money path. Left for the owner -- see "deferred".
declare namespace Stripe {
  type Account = any;
  type Charge = any;
  type Customer = any;
  type Dispute = any;
  type Event = any;
  type Invoice = any;
  type PaymentIntent = any;
  type Refund = any;
  type Subscription = any;
  namespace Checkout {
    type Session = any;
  }
  namespace RefundCreateParams {
    type Reason = any;
  }
  type RefundCreateParams = any;
}
declare class Stripe {
  constructor(apiKey: string, config?: any);
  [key: string]: any;
}
declare module "https://esm.sh/stripe@18.5.0" {
  export default Stripe;
}
declare module "https://esm.sh/stripe@18.5.0?target=deno" {
  export default Stripe;
}

// ── modules with no local types available ────────────────────────────────────
declare module "https://deno.land/x/imagescript@1.2.17/mod.ts" {
  export const Image: any;
  export const GIF: any;
  export const Frame: any;
  export const decode: any;
}
