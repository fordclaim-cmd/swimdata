/**
 * A FLAG AN EDGE FUNCTION SENDS WITH ITS ERROR MUST REACH THE PAGE.
 *
 * supabase-js answers every non-2xx with `{ data: null, error }`, so a body
 * like refund_charge's `{ error, refund, requires_reconciliation: true }` is
 * never in `data`. PaymentDetail read the flag from `data` and told the office
 * "Refund failed" for money that had already gone back (IP-08). The body is
 * only on `error.context`, and the global wrapper in main.tsx reads it first,
 * so these tests run the body through that wrapper before asking for it.
 */
import { describe, expect, it } from "vitest";
import { edgeFunctionErrorBody, installReadableEdgeFunctionErrors } from "@/lib/edge-errors";

const RECONCILE_BODY = {
  error:
    "Stripe refunded $500.00 (refund re_1), but it could not be written to the books. The money HAS left the account -- reconcile this invoice against Stripe by hand.",
  refund: { id: "re_1", amount: 50_000, status: "succeeded" },
  requires_reconciliation: true,
};

function fakeClient(response: Response | null) {
  return {
    functions: {
      invoke: async () => ({
        data: null,
        error: Object.assign(
          new Error("Edge Function returned a non-2xx status code"),
          response ? { context: response } : {},
        ),
      }),
    },
  };
}

describe("edgeFunctionErrorBody", () => {
  it("returns the JSON body of a non-2xx answer after the global wrapper has read it", async () => {
    const client = fakeClient(
      new Response(JSON.stringify(RECONCILE_BODY), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
    installReadableEdgeFunctionErrors(client);

    const result = await client.functions.invoke();
    expect(result.data).toBeNull();
    expect(result.error.message).toBe(RECONCILE_BODY.error);
    expect(await edgeFunctionErrorBody(result.error)).toMatchObject({
      requires_reconciliation: true,
      refund: { amount: 50_000 },
    });
  });

  it("returns null for a body that is not a JSON object", async () => {
    const client = fakeClient(new Response("upstream timed out", { status: 502, headers: { "Content-Type": "text/plain" } }));
    installReadableEdgeFunctionErrors(client);
    const result = await client.functions.invoke();
    expect(await edgeFunctionErrorBody(result.error)).toBeNull();

    const arrayBody = new Response(JSON.stringify(["not", "an", "object"]), { status: 500 });
    expect(await edgeFunctionErrorBody({ context: arrayBody })).toBeNull();
  });

  it("returns null for an error with no response attached", async () => {
    const result = await fakeClient(null).functions.invoke();
    expect(await edgeFunctionErrorBody(result.error)).toBeNull();
    expect(await edgeFunctionErrorBody(null)).toBeNull();
    expect(await edgeFunctionErrorBody(new Error("Failed to fetch"))).toBeNull();
  });
});
