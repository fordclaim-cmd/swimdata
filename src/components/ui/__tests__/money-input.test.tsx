/**
 * A MONEY FIELD THAT CAPS WHAT IT ACCEPTS SHOWS THE CAP (IP-44).
 *
 * Collect Payment capped a typed amount at the invoice's balance in its own
 * onChangeCents. Typing $150 against a $90 balance stored 9000, which is the
 * value the field already held, so nothing re-rendered it, and on blur the
 * field formatted its own text to "150.00". The total and the Save Payment
 * button said $90.00 while the field said $150.00. The cap now lives in the
 * field itself (maxCents), which reports it and shows it once focus leaves.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MoneyInput } from "@/components/ui/money-input";

const seen = { cents: 0 };

function Harness({ initial, maxCents }: { initial: number; maxCents?: number }) {
  const [value, setValue] = useState(initial);
  seen.cents = value;
  return (
    <>
      <MoneyInput aria-label="amount" valueCents={value} onChangeCents={setValue} maxCents={maxCents} />
      <button type="button" onClick={() => setValue(2500)}>set 25</button>
    </>
  );
}

const field = () => screen.getByRole("textbox", { name: "amount" }) as HTMLInputElement;

describe("MoneyInput maxCents", () => {
  it("shows and reports the cap when more is typed", async () => {
    const user = userEvent.setup();
    render(<Harness initial={9000} maxCents={9000} />);
    await user.clear(field());
    await user.type(field(), "150");
    await user.tab();
    expect(field().value).toBe("90.00");
    expect(seen.cents).toBe(9000);
  });

  it("is uncapped without maxCents", async () => {
    const user = userEvent.setup();
    render(<Harness initial={9000} />);
    await user.clear(field());
    await user.type(field(), "150");
    await user.tab();
    expect(field().value).toBe("150.00");
    expect(seen.cents).toBe(15000);
  });

  it("does not put maxCents on the DOM input", () => {
    render(<Harness initial={9000} maxCents={9000} />);
    expect(field().hasAttribute("maxcents")).toBe(false);
    expect(field().hasAttribute("maxCents")).toBe(false);
  });

  it("still follows a value the parent changes while the field is not focused", async () => {
    const user = userEvent.setup();
    render(<Harness initial={9000} maxCents={9000} />);
    await user.click(screen.getByRole("button", { name: "set 25" }));
    expect(field().value).toBe("25");
    expect(seen.cents).toBe(2500);
  });
});

describe("Collect Payment wiring (IP-44)", () => {
  it("hands both amount fields the invoice balance as their cap", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(path.resolve(here, "..", "..", "..", "pages", "CollectPayment.tsx"), "utf8");
    expect(src.split("maxCents={inv.balance}").length - 1).toBe(2);
    expect(src).not.toContain("Math.min(cents, inv.balance)");
  });
});
