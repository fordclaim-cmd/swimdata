import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import noUncheckedSupabaseError from "./eslint-rules/no-unchecked-supabase-error.js";
import noUnfencedSoftDeletedRead from "./eslint-rules/no-unfenced-soft-deleted-read.js";

export default tseslint.config(
  // `.claude` holds agent scratch space and git WORKTREES — full second copies
  // of this repo checked out at .claude/worktrees/<name>. Without this, eslint
  // walks into them and lints every source file twice: measured 2026-08-26 as
  // 190 errors / 1447 warnings becoming 1720 / 1554 the moment a worktree
  // existed. That silently poisons scripts/lint-baseline.json and makes the
  // ratchet in `npm run lint:ci` report a regression nobody caused. CI checkouts
  // never have the directory, so the numbers only diverged locally — which is
  // the worst way for a guard to be wrong.
  // ESLint's flat config does NOT read .gitignore, so both of these must be
  // named explicitly or the lint numbers depend on what happens to be lying
  // around on one developer's disk.
  //
  //   .claude/**  agent scratch space, and git WORKTREES — full second copies of
  //               this repo at .claude/worktrees/<name>. eslint walks into them
  //               and lints every source file twice: measured 2026-08-26 as
  //               190 errors / 1447 warnings becoming 1720 / 1554 the moment a
  //               worktree existed.
  //   tmp/**      gitignored throwaway probe scripts (15 .ts files today, none
  //               tracked). They come and go, taking ~39 lint errors with them.
  //
  // Neither exists in a CI checkout, so before this the ratchet in
  // `npm run lint:ci` measured a different codebase locally than on the runner —
  // reporting regressions nobody caused, which is exactly how a guard gets
  // ignored and then removed.
  { ignores: ["dist", ".claude/**", "tmp/**", "ios/**", "android/**"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
    },
  },

  {
    // Playwright's fixture API passes a callback argument named `use`, which
    // eslint-plugin-react-hooks flags as React's `use()` hook called outside a
    // component. E2E specs and fixtures contain no React components.
    files: ["e2e/**/*.{ts,tsx}"],
    rules: { "react-hooks/rules-of-hooks": "off" },
  },
  {
    // Legacy CRM app code still carries pre-typing-era any casts; surface them
    // as warnings so the lint gate measures new code while debt is paid down.
    files: ["src/**/*.{ts,tsx}"],
    rules: { "@typescript-eslint/no-explicit-any": "warn" },
  },
  {
    // Ambient declarations for remote modules that have no local .d.ts to
    // borrow -- the server-side Stripe package, deno.land/std, imagescript. A
    // shim for an untyped module IS `any`; that is the whole statement it makes,
    // and it says so in its own header rather than pretending otherwise. Left as
    // an error, this one file contributed 37 of the repo's lint errors and got
    // pinned into scripts/lint-baseline.json -- a guard adding to the backlog it
    // exists to hold down.
    //
    // Narrow on purpose: `scripts/typecheck/**/*.d.ts` only. Nothing that ships
    // to a user is in scope here.
    files: ["scripts/typecheck/**/*.d.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // Marketing site + auth flows are held to strict typing.
    files: ["src/marketing/**/*.{ts,tsx}", "src/pages/Auth.tsx", "src/pages/ResetPassword.tsx"],
    rules: { "@typescript-eslint/no-explicit-any": "error" },
  },
  {
    // GUARD 2. tsc cannot see a bad PostgREST select string, so a dead query
    // typechecks clean and only 400s at runtime. If nobody bound `error` there,
    // the failure arrives as an empty array and reads as "no rows" — which is
    // how invoice links got deleted and archive cascades got skipped in silence.
    //
    // ── 2026-08-26: THIS RULE DID NOT RUN WHERE THE MONEY IS ─────────────────
    //
    // The scope was `src/**` only. supabase/functions/** — stripe-webhook,
    // manage-invoices, client-portal, collect-deposit, every path in this
    // product that moves money — was OUTSIDE it, so on those files the rule did
    // not merely fail to match a syntactic form: IT NEVER EXECUTED. Measured
    // with a fixture at supabase/functions/_probe_h1h2.ts carrying three
    // unchecked destructures: FLAGGED LINES = NONE.
    //
    // Adding the directory here is safe and adds no unrelated noise, because
    // supabase/functions was ALREADY inside the base `**/*.{ts,tsx}` block —
    // measured before this change as 70 files, 106 messages (99
    // no-explicit-any, 7 react-refresh), all of them already in
    // scripts/lint-baseline.json. This block contributes exactly one rule and
    // no parser or plugin changes, so nothing new can fire from it. The Deno
    // remote URL imports (`npm:@supabase/supabase-js@2`,
    // `https://esm.sh/...`) are just import specifiers to the parser — nothing
    // here is type-aware, so there is nothing to resolve.
    //
    // .tsx is included on purpose: the transactional email templates under
    // supabase/functions/_shared are server-rendered @react-email components
    // and can read from Supabase like anything else.
    // ── 2026-08-26 (IV): THE RULE IS NOW TYPE-AWARE ──────────────────────────
    //
    // Four blind spots in a row came from ONE premise: identify the CLIENT by
    // walking identifiers. The fourth was not even a new spelling, it was the
    // keyword `let`. The rule now asks TypeScript what the awaited value IS —
    // PostgrestResponse / auth / storage / functions all resolve to a
    // `{ data, error }` union declared inside @supabase — which no spelling of
    // the receiver can dodge. That needs a type service, and a type service
    // needs every linted file to be inside a tsconfig.
    //
    // TWO PROJECTS, ONE PER DIRECTORY, and they cannot be merged:
    //   src/**                   -> tsconfig.app.json      (DOM libs, JSX, @/* paths)
    //   supabase/functions/**    -> tsconfig.functions.json (Deno; its shims at
    //                               scripts/typecheck/deno-shims.d.ts are what
    //                               make `npm:@supabase/supabase-js@2` resolve to
    //                               the real .d.ts, so the money paths get REAL
    //                               PostgrestResponse types and not `any`)
    // Folding the functions into the app project would mean loosening the app
    // project — see the header of tsconfig.functions.json.
    //
    // NOT DONE, on purpose: e2e/** and scripts/** get NO project here, because
    // this rule is not scoped to them and type-aware parsing of files a rule
    // never runs on is pure cost. They keep being linted by the base
    // `**/*.{ts,tsx}` block with no type information, exactly as before. If the
    // rule is ever widened to those directories, they need a tsconfig first or
    // typescript-eslint will fail on them loudly (which is the good failure).
    //
    // MEASURED cost of turning this on. `npm run lint:ci` (which is `eslint .`
    // over the whole repo plus the ratchet), same machine, three warm runs each,
    // the ONLY difference being these two parserOptions blocks:
    //   without type service: 7667 / 7086 / 7135 ms
    //   with    type service: 12891 / 12631 / 12043 ms
    // ~1.75x, +5.4s absolute. That is a price worth paying for a guard that
    // cannot be turned off by a keyword, and it is nowhere near the threshold
    // where a CI job stops being run. If it ever is, the trade to propose is
    // scoping the type-aware block to the money paths
    // (supabase/functions/** + src/pages/Invoice*, src/pages/Collect*) and
    // leaving src/ on the syntactic path -- NOT dropping the rule.
    // GUARD 5, added 2026-08-28 and sharing these two blocks because it needs
    // exactly the same thing GUARD 2 does: to run on BOTH directories, with a
    // TYPE SERVICE. `swimdata/no-unfenced-soft-deleted-read` reports a query
    // against a soft-deleted relation (jobs, visit_photos, location_photos --
    // DERIVED from the generated types, not listed anywhere) that does not
    // constrain `deleted_at`. A trashed job that is still served reaches a
    // technician's route, the dispatcher board, the payroll clock and the
    // offline cache; an unfenced UPDATE rewrites a row the operator believes is
    // gone. Three rounds of hand-patching this missed files each time.
    //
    // It is BASELINED, not floored, unlike GUARD 2. There were 61 pre-existing
    // violations across 31 files when it was switched on, and a rule that turns
    // CI red on a backlog nobody can clear in one sitting is a rule that gets
    // deleted. scripts/lint-baseline.json therefore carries a per-file ceiling
    // for it: no file can gain a violation, every file may lose them, and the
    // ceiling only ever comes down. When it reaches zero the rule belongs in
    // ZERO_TOLERANCE in scripts/lint-ratchet.mjs alongside GUARD 2 -- the note
    // there says so.
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { project: ["./tsconfig.app.json"], tsconfigRootDir: import.meta.dirname },
    },
    plugins: {
      swimdata: {
        rules: {
          "no-unchecked-supabase-error": noUncheckedSupabaseError,
          "no-unfenced-soft-deleted-read": noUnfencedSoftDeletedRead,
        },
      },
    },
    rules: {
      "swimdata/no-unchecked-supabase-error": "error",
      "swimdata/no-unfenced-soft-deleted-read": "error",
    },
  },
  {
    files: ["supabase/functions/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { project: ["./tsconfig.functions.json"], tsconfigRootDir: import.meta.dirname },
    },
    plugins: {
      swimdata: {
        rules: {
          "no-unchecked-supabase-error": noUncheckedSupabaseError,
          "no-unfenced-soft-deleted-read": noUnfencedSoftDeletedRead,
        },
      },
    },
    rules: {
      "swimdata/no-unchecked-supabase-error": "error",
      "swimdata/no-unfenced-soft-deleted-read": "error",
    },
  },
)
