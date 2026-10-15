/**
 * Fills an automation step's template for email and for SMS.
 *
 * The email body is HTML, and every value substituted into it can come from
 * outside the business: a customer's name arrives from the public lead-intake
 * form. Substituting it raw let anyone who filled in that form put markup and
 * links into mail sent under the business's name. So the template text and
 * every value are escaped, and only the two link variables become links, and
 * only when they are http(s).
 *
 * No imports, like invoice-payable.ts, so src/test/edge-security can test it
 * directly.
 */

export function escapeHtml(value: string): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (c) => entities[c]);
}

const LINK_VARIABLES = new Set(["{{payment_link}}", "{{review_link}}"]);

function linkHtml(url: string): string {
  if (!/^https?:\/\//i.test(url)) return escapeHtml(url);
  const safe = escapeHtml(url);
  return `<a href="${safe}">${safe}</a>`;
}

function fill(template: string, vars: Record<string, string>, render: (key: string, value: string) => string, text: (s: string) => string): string {
  const keys = Object.keys(vars);
  if (keys.length === 0) return text(template);
  const pattern = new RegExp(keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  let out = "";
  let last = 0;
  for (const m of template.matchAll(pattern)) {
    out += text(template.slice(last, m.index));
    out += render(m[0], vars[m[0]]);
    last = (m.index ?? 0) + m[0].length;
  }
  return out + text(template.slice(last));
}

/** Plain text, for the subject line and SMS. Values are inserted as they are. */
export function fillAutomationText(template: string, vars: Record<string, string>): string {
  return fill(template, vars, (_k, v) => v, (s) => s);
}

/** The email body: escaped text and values inside the wrapper div. */
export function fillAutomationEmailHtml(template: string, vars: Record<string, string>): string {
  const body = fill(
    template,
    vars,
    (k, v) => (LINK_VARIABLES.has(k) ? linkHtml(v) : escapeHtml(v)),
    escapeHtml,
  );
  return `<div style="font-family:sans-serif;white-space:pre-line;">${body}</div>`;
}
