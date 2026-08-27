// Repairs a KNOWN, MEASURED gap in the generated oracle (`./types.ts`).
//
// THE GAP
// -------
// Supabase's type generator decides whether a view gets `Insert`/`Update` types
// from `information_schema.tables.is_insertable_into` / `views.is_updatable`.
// Those two columns describe only PostgreSQL's *auto*-updatable views. A view
// made writable by an `INSTEAD OF` trigger reports NO there, and reports YES in
// `is_trigger_insertable_into` / `is_trigger_updatable` -- which the generator
// never reads. Such a view is emitted with `Row` and `Relationships` only.
//
// The consequence is not a mild inconvenience. With no `Insert` member, the
// `.insert()` overload collapses its payload type to `never[]`, so EVERY column
// is rejected:
//
//     supabase.from("locations").insert({ customer_id: id })
//     // TS2353: 'customer_id' does not exist in type 'never[]'
//
// Measured on nehptsmfefgekpbjflqg on 2026-08-26:
//
//     select t.is_insertable_into, v.is_trigger_insertable_into
//       from information_schema.views v
//       join information_schema.tables t using (...)
//      where v.table_name = 'locations';
//     -- is_insertable_into = NO, is_trigger_insertable_into = YES
//
// And the write itself was proven to work end to end, against the live database,
// with a tenant JWT set the way PostgREST sets it:
//
//     insert into locations (customer_id, name, address, city, state, zip)
//     values (...);
//     -- new_id=c2e338c5-...  locations_rows_visible=1
//     -- properties 1483 -> 1484   company_id stamped from the JWT
//
// So the runtime is correct and the ORACLE is wrong. That is why the fix lives
// here and not at the call sites: writing `as any` at each `.insert()` would
// have silenced a true statement about the database and thrown away column
// checking at the same time. `as never` would be worse -- that exact cast is
// what hid the equipment-scan defect from the type system for months.
//
// WHY NOT EDIT types.ts
// ---------------------
// `npm run schema:oracle:check` regenerates types from the live project and
// asserts the committed file still matches it byte for byte. Hand-patching
// types.ts would make that check fail forever, and a permanently red freshness
// check is how a stale oracle goes unnoticed. types.ts stays exactly as the
// generator emits it; the delta lives here, in the open, with its proof.
//
// KEEPING THIS HONEST
// -------------------
// An augmentation like this rots silently: the day the generator learns about
// trigger-updatable views, or the day someone drops the trigger, this file would
// go on quietly asserting a write is safe. Two things stop that, and neither
// needs credentials, so both run on every PR:
//
//   * `satisfies` on TRIGGER_WRITABLE_VIEWS below -- a name that stops being a
//     view in types.ts fails `npm run typecheck`.
//   * __tests__/writable-views.test.ts -- asserts each listed view STILL has no
//     generated Insert. If Supabase starts emitting one, that test fails and
//     this whole file should be deleted rather than left to shadow the real type.
//
// What they do NOT check is the database's own `is_trigger_insertable_into`;
// reading that needs a credential and so cannot gate a PR. Dropping the INSTEAD
// OF trigger without touching this file would therefore compile clean and fail
// at runtime -- see the deferred note about extending schema:oracle:check.

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "./client";
import type { Database } from "./types";

type PublicSchema = Database["public"];
type Views = PublicSchema["Views"];

/**
 * Views that are writable ONLY through an `INSTEAD OF` trigger, and therefore
 * arrive from the generator with no `Insert`/`Update` member.
 *
 * Membership is asserted against the live database by
 * `npm run schema:oracle:check` -- do not edit this list by hand without a
 * migration that actually adds or drops the trigger.
 */
export const TRIGGER_WRITABLE_VIEWS = ["locations"] as const satisfies readonly (keyof Views)[];

export type TriggerWritableView = (typeof TRIGGER_WRITABLE_VIEWS)[number];

/**
 * The write payload a compat view accepts.
 *
 * Every column of the view's `Row` is writable and every column is optional:
 * `locations_compat_insert` fans the whole row out across `properties`,
 * `bodies_of_water`, `route_assignments` and `service_agreements`, and
 * `COALESCE`s each column it forwards. `company_id` is stamped by the
 * `set_company_id()` trigger on `properties` from the request's JWT.
 *
 * Deriving this from `Row` rather than hand-listing columns is deliberate: the
 * next `supabase gen types` run updates the write shape automatically, so this
 * file cannot drift into claiming a column that no longer exists.
 */
export type TriggerWritableViewInsert<V extends TriggerWritableView> = {
  [K in keyof Views[V]["Row"]]?: Views[V]["Row"][K];
};

type AsWritableRelation<V extends TriggerWritableView> = {
  Row: Views[V]["Row"];
  Insert: TriggerWritableViewInsert<V>;
  Update: TriggerWritableViewInsert<V>;
  Relationships: Views[V]["Relationships"];
};

type DatabaseWithWritableViews = Omit<Database, "public"> & {
  public: Omit<PublicSchema, "Tables"> & {
    Tables: PublicSchema["Tables"] & {
      [V in TriggerWritableView]: AsWritableRelation<V>;
    };
  };
};

/**
 * The SAME client instance as `supabase`, seen through a schema type that knows
 * the compat views are writable. Use it for `.insert()` / `.update()` on a view
 * in {@link TRIGGER_WRITABLE_VIEWS}; use the plain `supabase` export for
 * everything else.
 *
 * This is one cast, in one place, and it is load-bearing: `DatabaseWithWritableViews`
 * is structurally different from `Database`, so TypeScript cannot relate the two
 * client types on its own. It does NOT weaken checking -- reads and writes are
 * still validated column by column against the view's real generated `Row`, which
 * is strictly more checking than the `never[]` it replaces. It is also the same
 * object at runtime, so there is no second GoTrue instance and no second session.
 */
export const supabaseWritableViews =
  supabase as unknown as SupabaseClient<DatabaseWithWritableViews>;
