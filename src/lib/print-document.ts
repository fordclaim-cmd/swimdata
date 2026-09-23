import { isNative } from "@/lib/native";
import { saveBlob } from "@/lib/save-file";

/**
 * Printing from a page, in a browser and in the iOS app.
 *
 * The app is a WKWebView, which ignores window.print(), and the shell sends a
 * window.open(..., "_blank") to the system browser (open-external.ts), so the
 * page never gets a window back. Every print entry did one of the two and, in
 * the app, did nothing and said nothing (XC-28). There is no native print
 * plugin yet, so in the app a document we build ourselves is handed to the
 * share sheet as a file, and a page print says it isn't available.
 */

/** Shown where the app cannot print, so the entry is never a silent no-op. */
export const PRINT_UNAVAILABLE_TOAST = {
  title: "Printing isn't available in the app yet",
  description: "Open this page in a web browser to print it or save a PDF.",
};

/**
 * Print a whole HTML document. In the app it is shared as a file (the share
 * sheet is the feedback); on the web it opens in a window and prints there.
 * "blocked" means a popup blocker gave no window, which the caller should say.
 */
export async function printHtmlDocument(
  html: string,
  filename: string,
): Promise<"printed" | "shared" | "blocked" | "unavailable"> {
  if (isNative()) {
    try {
      const saved = await saveBlob(new Blob([html], { type: "text/html" }), filename);
      return saved ? "shared" : "unavailable";
    } catch {
      return "unavailable";
    }
  }
  const printWindow = window.open("", "_blank");
  if (!printWindow) return "blocked";
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.print();
  return "printed";
}

/** Print the current page, unless this is the app, where window.print() does nothing. */
export function printCurrentPage(): "printed" | "unavailable" {
  if (isNative()) return "unavailable";
  window.print();
  return "printed";
}
