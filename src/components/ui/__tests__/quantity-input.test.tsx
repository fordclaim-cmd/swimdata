/**
 * QT-30. The quote forms parsed quantity with parseInt, so 1.5 was saved as 1.
 * QuantityInput keeps what was typed and only ever hands the form a quantity
 * above 0; an empty or zero field snaps back to 1 when it is left.
 */
import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QuantityInput } from "@/components/ui/quantity-input";

function Harness({ onChange }: { onChange: (q: number) => void }) {
  const [q, setQ] = useState(1);
  return (
    <>
      <QuantityInput
        aria-label="Quantity"
        value={q}
        onChange={(n) => {
          setQ(n);
          onChange(n);
        }}
      />
      <button type="button">elsewhere</button>
    </>
  );
}

describe("QuantityInput (QT-30)", () => {
  it("typing 1.5 hands the form 1.5", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText("Quantity");
    await user.clear(input);
    await user.type(input, "1.5");
    expect(onChange).toHaveBeenLastCalledWith(1.5);
    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    expect((input as HTMLInputElement).value).toBe("1.5");
  });

  it("a 0 is not handed on, and leaving the field puts back 1", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText("Quantity");
    await user.clear(input);
    await user.type(input, "0");
    expect(onChange).not.toHaveBeenCalledWith(0);
    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    expect((input as HTMLInputElement).value).toBe("1");
    expect(onChange).toHaveBeenLastCalledWith(1);
  });

  it("an emptied field snaps back to 1 when it is left", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText("Quantity");
    await user.clear(input);
    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    expect((input as HTMLInputElement).value).toBe("1");
    expect(onChange).toHaveBeenLastCalledWith(1);
  });
});
