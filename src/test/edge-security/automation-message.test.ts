import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  fillAutomationEmailHtml,
  fillAutomationText,
} from "../../../supabase/functions/_shared/automation-message";

const vars = {
  "{{customer_name}}": "Customer",
  "{{payment_link}}": "https://pay.example.com/i/1?a=1&b=2",
  "{{review_link}}": "",
  "{{company_name}}": "Blue Pools",
};

describe("automation messages", () => {
  it("escapes a customer name from the lead form in the email body", () => {
    const html = fillAutomationEmailHtml("Hi {{customer_name}},", {
      ...vars,
      "{{customer_name}}": '<a href="https://evil.example">Pay here</a>',
    });
    expect(html).not.toContain("<a href=\"https://evil.example\"");
    expect(html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;Pay here&lt;/a&gt;");
  });

  it("escapes markup typed into the template itself", () => {
    expect(fillAutomationEmailHtml("<img src=x onerror=alert(1)>", vars)).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("makes the payment link a link, escaped, and only for http(s)", () => {
    const html = fillAutomationEmailHtml("Pay: {{payment_link}}", vars);
    expect(html).toContain('<a href="https://pay.example.com/i/1?a=1&amp;b=2">');
    const js = fillAutomationEmailHtml("Pay: {{payment_link}}", { ...vars, "{{payment_link}}": "javascript:alert(1)" });
    expect(js).not.toContain("<a ");
  });

  it("does not expand a variable that appears inside a substituted value", () => {
    const text = fillAutomationText("Hi {{customer_name}}", { ...vars, "{{customer_name}}": "{{payment_link}}" });
    expect(text).toBe("Hi {{payment_link}}");
  });

  it("leaves SMS and subject text unescaped", () => {
    expect(fillAutomationText("{{company_name}} & {{customer_name}}", { ...vars, "{{customer_name}}": "O'Brien" }))
      .toBe("Blue Pools & O'Brien");
  });

  it("escapes every HTML special character", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("process-automations builds its email body through the escaping helper", () => {
    const src = readFileSync("supabase/functions/process-automations/index.ts", "utf8");
    expect(src).toContain("html: fillAutomationEmailHtml(template, vars)");
    expect(src).not.toMatch(/html: `[^`]*\$\{body\}/);
  });
});
