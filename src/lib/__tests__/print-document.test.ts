/**
 * XC-28. In the iOS app window.print() does nothing and a _blank window.open
 * goes to Safari, so the quote, job, invoice and work order print entries did
 * nothing and said nothing. printHtmlDocument shares the document as a file in
 * the app; printCurrentPage refuses there so the caller can say so.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ native: false, saveBlob: vi.fn() }));
vi.mock("@/lib/native", () => ({ isNative: () => h.native }));
vi.mock("@/lib/save-file", () => ({ saveBlob: h.saveBlob }));

import { printCurrentPage, printHtmlDocument } from "@/lib/print-document";

beforeEach(() => {
  h.native = false;
  h.saveBlob.mockReset();
  vi.restoreAllMocks();
});

describe("printHtmlDocument (XC-28)", () => {
  it("in the app, shares the document as an HTML file and never opens a window", async () => {
    h.native = true;
    h.saveBlob.mockResolvedValue(true);
    const open = vi.spyOn(window, "open");
    expect(await printHtmlDocument("<html>q</html>", "Quote-042.html")).toBe("shared");
    expect(open).not.toHaveBeenCalled();
    const [blob, name] = h.saveBlob.mock.calls[0];
    expect((blob as Blob).type).toBe("text/html");
    expect(name).toBe("Quote-042.html");
  });

  it("in the app, a failed share is 'unavailable'", async () => {
    h.native = true;
    h.saveBlob.mockRejectedValue(new Error("no filesystem"));
    expect(await printHtmlDocument("<html></html>", "q.html")).toBe("unavailable");
  });

  it("on the web, a blocked popup is 'blocked'", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    expect(await printHtmlDocument("<html></html>", "q.html")).toBe("blocked");
  });

  it("on the web, writes the document into the window and prints it", async () => {
    const doc = { write: vi.fn(), close: vi.fn() };
    const fake = { document: doc, print: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(fake as unknown as Window);
    expect(await printHtmlDocument("<html>q</html>", "q.html")).toBe("printed");
    expect(doc.write).toHaveBeenCalledWith("<html>q</html>");
    expect(doc.close).toHaveBeenCalled();
    expect(fake.print).toHaveBeenCalledTimes(1);
    expect(h.saveBlob).not.toHaveBeenCalled();
  });
});

describe("printCurrentPage (XC-28)", () => {
  it("in the app, does not call window.print and says it is unavailable", () => {
    h.native = true;
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    expect(printCurrentPage()).toBe("unavailable");
    expect(print).not.toHaveBeenCalled();
  });

  it("on the web, prints once", () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    expect(printCurrentPage()).toBe("printed");
    expect(print).toHaveBeenCalledTimes(1);
  });
});
