import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * EVERY EDGE FUNCTION THAT TALKS TO OPENPHONE, HELD TO ONE CREDENTIAL RULE.
 *
 * The OpenPhone (Quo) API key decides whose workspace a request reaches, so it
 * is the tenant boundary for texts, call records and transcripts. Four
 * functions read the platform's one QUO_API_KEY for every company, and two of
 * them sent from `body.from || the first number` (IP-03). The rule now lives in
 * supabase/functions/_shared/openphone.ts and openphone-credential.test.ts runs
 * it. No e2e test can reach this: every spec intercepts the send functions, and
 * the behaviour lives only in deployed code. So this file is what notices the
 * leak coming back.
 *
 * It reads each function's syntax tree with the TypeScript compiler, so
 * comments never count and quote style makes no difference. For each file it
 * checks that:
 *
 *   1. it imports the helpers by name from _shared/openphone.ts;
 *   2. no secret name (QUO_API_KEY, QUO_SHARED_ACCOUNT_COMPANY_ID,
 *      OPENPHONE_NUMBER) appears as a whole string or an identifier. Only the
 *      helper module reads those, so no call site can hand in another owner id
 *      or key;
 *   3. Deno.env is used only as Deno.env.get("<some other literal>"), or passed
 *      whole to the helpers;
 *   4. every resolveOpenPhoneKey call passes exactly its company, the config
 *      from a tenant_integrations read filtered to that same company, and
 *      Deno.env;
 *   5. whether it POSTs to /v1/messages matches the pinned table;
 *   6. a sender picks its number with pickSenderNumber and reads body.from
 *      nowhere else;
 *   7. that tenant_integrations read runs on a service-role client: the
 *      .supabase of `await requireTenant(...)`, or createClient with
 *      SUPABASE_SERVICE_ROLE_KEY and no caller Authorization header. The
 *      held migration in openphone-key-storage.test.ts leaves config readable
 *      by the service role only, so a read made as the signed-in user would
 *      work until that migration is applied and fail after it.
 *
 * The selected set of files must equal the pinned table, so a new or renamed
 * OpenPhone caller fails until someone adds it here on purpose. The self-checks
 * at the bottom run each rule against small inline sources to prove it bites.
 *
 * This is a guard against accidental regressions, not against someone set on
 * getting around it. A new secret constant inside _shared/openphone.ts itself is
 * covered only by the unit tests.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const FUNCTIONS_DIR = "supabase/functions";
const SHARED_MODULE = "supabase/functions/_shared/openphone.ts";

const SECRET_NAMES = ["QUO_API_KEY", "QUO_SHARED_ACCOUNT_COMPANY_ID", "OPENPHONE_NUMBER"];
const API_HOSTS = ["api.openphone.com", "api.quo.com"];
const HELPERS = ["resolveOpenPhoneKey", "pickSenderNumber", "sharedAccountDefaultSender"];
const SHARED_SPECIFIER_SUFFIX = "/_shared/openphone.ts";
const SERVICE_ROLE_SECRET = "SUPABASE_SERVICE_ROLE_KEY";

interface Expectation {
  /** The expression every resolveOpenPhoneKey call passes as companyId, whitespace removed. */
  companyId: string;
  /** When set, the root of companyId must be a variable initialised by `await requireTenant(...)`. */
  companyIdFromRequireTenant?: boolean;
  /** Whether the file POSTs to /v1/messages. */
  sender: boolean;
  /** Why this sender may pass a caller's `from` through without pickSenderNumber. */
  senderExemption?: string;
}

const PINNED: Record<string, Expectation> = {
  "supabase/functions/openphone-backfill/index.ts": { companyId: "companyId", sender: false },
  "supabase/functions/process-automations/index.ts": { companyId: "tenantId", sender: true },
  "supabase/functions/quo-comms/index.ts": {
    companyId: "caller.companyId",
    companyIdFromRequireTenant: true,
    sender: true,
    senderExemption:
      "The Comms tab picks `from` among the numbers this same function listed with the caller's own key, " +
      "and OpenPhone accepts only numbers on the workspace that key belongs to.",
  },
  "supabase/functions/send-autopay-link/index.ts": {
    companyId: "caller.companyId",
    companyIdFromRequireTenant: true,
    sender: true,
  },
  "supabase/functions/send-document-sms/index.ts": {
    companyId: "caller.companyId",
    companyIdFromRequireTenant: true,
    sender: true,
  },
};

interface Violation {
  rule: number;
  message: string;
}

// ── parsing ──────────────────────────────────────────────────────────────────

function parse(fileName: string, text: string): ts.SourceFile {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
}

/**
 * A one-file program, so the checker can say which declaration an identifier
 * refers to. Imports are not resolved and no lib is loaded; only local
 * bindings are looked up, which is all the rules need.
 */
function analyse(fileName: string, text: string): { sourceFile: ts.SourceFile; checker: ts.TypeChecker } {
  const virtualName = `/virtual/${fileName.replace(/\\/g, "/")}`;
  const sourceFile = parse(virtualName, text);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === virtualName ? sourceFile : undefined),
    writeFile: () => {},
    getDefaultLibFileName: () => "/virtual/lib.d.ts",
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => "/virtual",
    getNewLine: () => "\n",
    fileExists: (name) => name === virtualName,
    readFile: (name) => (name === virtualName ? text : undefined),
  };
  const program = ts.createProgram({
    rootNames: [virtualName],
    options: { noLib: true, noResolve: true, noEmit: true, types: [], allowImportingTsExtensions: true },
    host,
  });
  return { sourceFile: program.getSourceFile(virtualName) ?? sourceFile, checker: program.getTypeChecker() };
}

function eachNode(root: ts.Node, visit: (node: ts.Node) => void): void {
  const walk = (node: ts.Node) => {
    visit(node);
    ts.forEachChild(node, walk);
  };
  walk(root);
}

/** The text of a string literal or of one literal piece of a template. */
function literalText(node: ts.Node): string | undefined {
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    return node.text;
  }
  return undefined;
}

function isLiteral(node: ts.Node | undefined, value: string): boolean {
  return !!node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === value;
}

function propertyName(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (ts.isShorthandPropertyAssignment(prop)) return prop.name.text;
  if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
    return prop.name.text;
  }
  return undefined;
}

function calleeName(call: ts.CallExpression): string | undefined {
  return ts.isIdentifier(call.expression) ? call.expression.text : undefined;
}

function isDenoEnv(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Deno" &&
    node.name.text === "env"
  );
}

function compact(node: ts.Node, sourceFile: ts.SourceFile): string {
  return node.getText(sourceFile).replace(/\s+/g, "");
}

function rootIdentifier(node: ts.Expression): ts.Identifier | undefined {
  let current: ts.Expression = node;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current : undefined;
}

function lineOf(node: ts.Node, sourceFile: ts.SourceFile): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isNonNullExpression(current) || ts.isParenthesizedExpression(current) || ts.isAsExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** `client` in `await client.from(...).select(...)...`; undefined when the value is not such a chain. */
function queryReceiver(node: ts.Expression): ts.Expression | undefined {
  let current = unwrap(node);
  if (ts.isAwaitExpression(current)) current = unwrap(current.expression);
  let chained = false;
  while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
    current = unwrap(current.expression.expression);
    chained = true;
  }
  return chained ? current : undefined;
}

function isRequireTenantResult(symbol: ts.Symbol | undefined): boolean {
  const decl = symbol?.declarations?.[0];
  const init = decl && ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
  const awaited = init && ts.isAwaitExpression(init) ? init.expression : undefined;
  return !!awaited && ts.isCallExpression(awaited) && calleeName(awaited) === "requireTenant";
}

/** Every value a local variable is given: its initialiser and each `name = value` in the file. */
function valuesOf(symbol: ts.Symbol, sourceFile: ts.SourceFile, checker: ts.TypeChecker): ts.Expression[] {
  const values: ts.Expression[] = [];
  for (const decl of symbol.declarations ?? []) {
    if (ts.isVariableDeclaration(decl) && decl.initializer) values.push(decl.initializer);
  }
  eachNode(sourceFile, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      checker.getSymbolAtLocation(node.left) === symbol
    ) {
      values.push(node.right);
    }
  });
  return values;
}

/**
 * Whether every value a variable can hold passes `test`. A variable with no
 * value in this file (a parameter, say) fails, and so does a cycle, so an
 * unknown client never counts as the service role.
 */
function everyValue(
  node: ts.Identifier,
  checker: ts.TypeChecker,
  seen: ReadonlySet<ts.Symbol>,
  test: (value: ts.Expression, seen: ReadonlySet<ts.Symbol>) => boolean,
): boolean {
  const symbol = checker.getSymbolAtLocation(node);
  if (!symbol || seen.has(symbol)) return false;
  const values = valuesOf(symbol, node.getSourceFile(), checker);
  const path = new Set(seen).add(symbol);
  return values.length > 0 && values.every((value) => test(value, path));
}

function isServiceRoleKey(node: ts.Expression, checker: ts.TypeChecker, seen: ReadonlySet<ts.Symbol>): boolean {
  const value = unwrap(node);
  if (ts.isIdentifier(value)) {
    return everyValue(value, checker, seen, (v, path) => isServiceRoleKey(v, checker, path));
  }
  return (
    ts.isCallExpression(value) &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === "get" &&
    isDenoEnv(value.expression.expression) &&
    value.arguments.length === 1 &&
    isLiteral(value.arguments[0], SERVICE_ROLE_SECRET)
  );
}

function isServiceRoleClient(node: ts.Expression, checker: ts.TypeChecker, seen: ReadonlySet<ts.Symbol> = new Set()): boolean {
  const value = unwrap(node);
  if (ts.isIdentifier(value)) {
    return everyValue(value, checker, seen, (v, path) => isServiceRoleClient(v, checker, path));
  }
  // requireTenant builds its client from SUPABASE_SERVICE_ROLE_KEY (_shared/tenant.ts).
  if (ts.isPropertyAccessExpression(value)) {
    return (
      value.name.text === "supabase" &&
      ts.isIdentifier(value.expression) &&
      isRequireTenantResult(checker.getSymbolAtLocation(value.expression))
    );
  }
  if (!ts.isCallExpression(value) || calleeName(value) !== "createClient") return false;
  if (value.arguments.length < 2 || value.arguments.length > 3) return false;
  // Options that set an Authorization header make PostgREST run as that
  // header's user, whatever key the client was built with. Options that
  // cannot be read here are treated the same way.
  const options = value.arguments[2];
  if (options) {
    if (!ts.isObjectLiteralExpression(options)) return false;
    let forwardsCaller = false;
    eachNode(options, (child) => {
      const text = ts.isIdentifier(child) ? child.text : literalText(child);
      if (text !== undefined && /authorization/i.test(text)) forwardsCaller = true;
    });
    if (forwardsCaller) return false;
  }
  return isServiceRoleKey(value.arguments[1], checker, seen);
}

// ── selection ────────────────────────────────────────────────────────────────

function mentionsOpenPhone(sourceFile: ts.SourceFile): boolean {
  let hit = false;
  eachNode(sourceFile, (node) => {
    if (hit) return;
    const text = literalText(node);
    if (text !== undefined && [...API_HOSTS, ...SECRET_NAMES].some((needle) => text.includes(needle))) {
      hit = true;
    } else if (
      ts.isIdentifier(node) &&
      (SECRET_NAMES.some((name) => node.text.includes(name)) || HELPERS.includes(node.text))
    ) {
      hit = true;
    } else if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.endsWith(SHARED_SPECIFIER_SUFFIX)
    ) {
      hit = true;
    }
  });
  return hit;
}

function functionSources(): string[] {
  const found: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(child);
      } else if (/\.tsx?$/.test(entry.name)) {
        found.push(child);
      }
    }
  };
  walk(FUNCTIONS_DIR);
  return found.sort();
}

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");

// ── the rules ────────────────────────────────────────────────────────────────

function checkSource(fileName: string, text: string, expectation: Expectation): Violation[] {
  const { sourceFile, checker } = analyse(fileName, text);
  const violations: Violation[] = [];
  const push = (rule: number, node: ts.Node | undefined, message: string) =>
    violations.push({ rule, message: node ? `line ${lineOf(node, sourceFile)}: ${message}` : message });

  const calls = (name: string): ts.CallExpression[] => {
    const found: ts.CallExpression[] = [];
    eachNode(sourceFile, (node) => {
      if (ts.isCallExpression(node) && calleeName(node) === name) found.push(node);
    });
    return found;
  };

  // Rule 1: the helpers come from the shared module, by name, and are only called.
  const imports = sourceFile.statements
    .filter(ts.isImportDeclaration)
    .filter((decl) => ts.isStringLiteral(decl.moduleSpecifier) && decl.moduleSpecifier.text.endsWith(SHARED_SPECIFIER_SUFFIX));
  if (imports.length === 0) push(1, undefined, "does not import ../_shared/openphone.ts");
  for (const decl of imports) {
    const clause = decl.importClause;
    const bindings = clause?.namedBindings;
    if (clause?.name || (bindings && ts.isNamespaceImport(bindings))) {
      push(1, decl, "imports _shared/openphone.ts whole; import the helpers by name so every call can be checked");
    }
    if (bindings && ts.isNamedImports(bindings)) {
      for (const spec of bindings.elements) {
        if (spec.propertyName) push(1, spec, `renames ${spec.propertyName.text} on import`);
      }
    }
  }
  eachNode(sourceFile, (node) => {
    if (!ts.isIdentifier(node) || !HELPERS.includes(node.text)) return;
    const parent = node.parent;
    if (ts.isImportSpecifier(parent)) return;
    if (ts.isCallExpression(parent) && parent.expression === node) return;
    push(1, node, `${node.text} is used other than by calling it`);
  });

  // Rule 2: no secret name in code. An error message that merely contains one is fine.
  eachNode(sourceFile, (node) => {
    const literal = literalText(node);
    if (literal !== undefined && SECRET_NAMES.includes(literal)) {
      push(2, node, `names the secret ${literal}; only _shared/openphone.ts reads it`);
    } else if (ts.isIdentifier(node) && SECRET_NAMES.includes(node.text)) {
      push(2, node, `declares or uses an identifier named ${node.text}`);
    }
  });

  // Rule 3: Deno.env is read one literal name at a time, or handed whole to the helpers.
  eachNode(sourceFile, (node) => {
    if (!ts.isIdentifier(node) || node.text !== "Deno") return;
    const access = node.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== node) {
      push(3, node, "uses Deno other than as Deno.<member>");
      return;
    }
    if (access.name.text !== "env") return;
    const parent = access.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === access && parent.name.text === "get") {
      const call = parent.parent;
      const arg = ts.isCallExpression(call) && call.expression === parent && call.arguments.length === 1
        ? call.arguments[0]
        : undefined;
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && !SECRET_NAMES.includes(arg.text)) {
        return;
      }
      push(3, access, "reads Deno.env.get with something other than one literal, non-OpenPhone name");
      return;
    }
    if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === access &&
      propertyName(parent) === "env" &&
      ts.isObjectLiteralExpression(parent.parent) &&
      ts.isCallExpression(parent.parent.parent) &&
      calleeName(parent.parent.parent) === "resolveOpenPhoneKey" &&
      parent.parent.parent.arguments[0] === parent.parent
    ) {
      return;
    }
    if (
      ts.isCallExpression(parent) &&
      calleeName(parent) === "sharedAccountDefaultSender" &&
      parent.arguments[1] === access
    ) {
      return;
    }
    push(3, access, "uses Deno.env other than .get(\"<literal>\") or as the helpers' env argument");
  });

  // Rule 4: the credential is the caller's own company, read from that company's row.
  const resolveCalls = calls("resolveOpenPhoneKey");
  if (resolveCalls.length === 0) push(4, undefined, "never calls resolveOpenPhoneKey");
  for (const call of resolveCalls) {
    const arg = call.arguments.length === 1 ? call.arguments[0] : undefined;
    if (!arg || !ts.isObjectLiteralExpression(arg)) {
      push(4, call, "resolveOpenPhoneKey must take exactly one object literal");
      continue;
    }
    const props = new Map<string, ts.PropertyAssignment | ts.ShorthandPropertyAssignment>();
    let malformed = false;
    for (const prop of arg.properties) {
      const name = propertyName(prop);
      if (!name || props.has(name) || !(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))) {
        push(4, prop, "resolveOpenPhoneKey's argument has a spread, a computed, a method or a repeated property");
        malformed = true;
        continue;
      }
      props.set(name, prop);
    }
    const names = [...props.keys()].sort().join(", ");
    if (names !== "companyId, env, integrationConfig") {
      push(4, arg, `resolveOpenPhoneKey is passed { ${names} }; it takes exactly companyId, integrationConfig and env`);
      continue;
    }
    if (malformed) continue;

    const env = props.get("env")!;
    if (!ts.isPropertyAssignment(env) || !isDenoEnv(env.initializer)) {
      push(4, env, "env must be Deno.env itself");
    }

    const company = props.get("companyId")!;
    const companyExpr = ts.isPropertyAssignment(company) ? company.initializer : company.name;
    const companyText = compact(companyExpr, sourceFile);
    const companyRoot = rootIdentifier(companyExpr);
    const companySymbol = ts.isShorthandPropertyAssignment(company)
      ? checker.getShorthandAssignmentValueSymbol(company)
      : companyRoot && checker.getSymbolAtLocation(companyRoot);
    if (companyText !== expectation.companyId) {
      push(4, company, `companyId is \`${companyText}\`; this function must pass \`${expectation.companyId}\``);
    }
    if (!companySymbol) {
      push(4, company, "companyId does not resolve to a declaration in this file");
    } else if (expectation.companyIdFromRequireTenant && !isRequireTenantResult(companySymbol)) {
      push(4, company, "the company must come from `await requireTenant(...)`, not from the request");
    }

    const config = props.get("integrationConfig")!;
    const configExpr = ts.isPropertyAssignment(config) ? config.initializer : undefined;
    if (
      !configExpr ||
      !ts.isPropertyAccessExpression(configExpr) ||
      configExpr.name.text !== "config" ||
      !ts.isIdentifier(configExpr.expression)
    ) {
      push(4, config, "integrationConfig must be `<row>?.config` of the tenant_integrations read");
      continue;
    }
    const rowDecls = checker.getSymbolAtLocation(configExpr.expression)?.declarations ?? [];
    const binding = rowDecls.length === 1 ? rowDecls[0] : undefined;
    const declaration = binding && ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)
      ? binding.parent.parent
      : undefined;
    if (
      !binding ||
      !ts.isBindingElement(binding) ||
      !binding.propertyName ||
      !ts.isIdentifier(binding.propertyName) ||
      binding.propertyName.text !== "data" ||
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer
    ) {
      push(4, config, `${configExpr.expression.text} must be bound by \`data: ${configExpr.expression.text}\` from a query`);
      continue;
    }
    const chain: Array<{ method: string; args: readonly ts.Expression[] }> = [];
    eachNode(declaration.initializer, (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        chain.push({ method: node.expression.name.text, args: node.arguments });
      }
    });
    const has = (method: string, test: (args: readonly ts.Expression[]) => boolean) =>
      chain.some((link) => link.method === method && test(link.args));
    const sameCompany = (expr: ts.Expression) => {
      if (compact(expr, sourceFile) !== companyText) return false;
      const root = rootIdentifier(expr);
      return !!root && !!companySymbol && checker.getSymbolAtLocation(root) === companySymbol;
    };
    const required: Array<[string, boolean]> = [
      ['.from("tenant_integrations")', has("from", (a) => a.length === 1 && isLiteral(a[0], "tenant_integrations"))],
      ['.select("config")', has("select", (a) => a.length === 1 && isLiteral(a[0], "config"))],
      [`.eq("company_id", ${companyText})`, has("eq", (a) => a.length === 2 && isLiteral(a[0], "company_id") && sameCompany(a[1]))],
      ['.eq("provider", "openphone")', has("eq", (a) => a.length === 2 && isLiteral(a[0], "provider") && isLiteral(a[1], "openphone"))],
      ['.eq("active", true)', has("eq", (a) => a.length === 2 && isLiteral(a[0], "active") && a[1].kind === ts.SyntaxKind.TrueKeyword)],
    ];
    for (const [shape, present] of required) {
      if (!present) push(4, declaration, `the read behind integrationConfig is missing ${shape}`);
    }

    // Rule 7: the key is read by the service role, the only role that can
    // still read config once the held migration is applied.
    const client = queryReceiver(declaration.initializer);
    if (!client || !isServiceRoleClient(client, checker)) {
      push(7, declaration, `the tenant_integrations read runs on \`${client ? compact(client, sourceFile) : "?"}\`, ` +
        "which is not a service-role client; once the held key migration is applied only the service role can read config");
    }
  }

  // Rule 5: does this file send texts?
  let messagesPath = false;
  let postMethod = false;
  eachNode(sourceFile, (node) => {
    if (literalText(node)?.includes("/v1/messages")) messagesPath = true;
    if (
      ts.isPropertyAssignment(node) &&
      propertyName(node) === "method" &&
      (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer)) &&
      node.initializer.text.toUpperCase() === "POST"
    ) {
      postMethod = true;
    }
  });
  const sends = messagesPath && postMethod;
  if (sends !== expectation.sender) {
    push(5, undefined, sends
      ? "POSTs to /v1/messages but is pinned as not sending texts"
      : "is pinned as sending texts but no longer POSTs to /v1/messages");
  }

  // Rule 6: a sender's number is one on the tenant's own account.
  if ((sends || expectation.sender) && !expectation.senderExemption) {
    const pickCalls = calls("pickSenderNumber");
    if (pickCalls.length === 0) push(6, undefined, "sends texts without choosing the number through pickSenderNumber");
    eachNode(sourceFile, (node) => {
      if (ts.isPropertyAssignment(node) && propertyName(node) === "from") {
        const init = node.initializer;
        const ok = ts.isPropertyAccessExpression(init) &&
          init.name.text === "from" &&
          ts.isIdentifier(init.expression) &&
          init.expression.text !== "body";
        if (!ok) push(6, node, `\`from: ${compact(init, sourceFile)}\` must be \`<picked>.from\``);
      } else if (ts.isShorthandPropertyAssignment(node) && node.name.text === "from") {
        push(6, node, "shorthand `from` must be `from: <picked>.from`");
      } else if (ts.isBindingElement(node)) {
        const bound = node.propertyName ?? node.name;
        if ((ts.isIdentifier(bound) || ts.isStringLiteral(bound)) && bound.text === "from") {
          push(6, node, "destructures `from`; take it from pickSenderNumber instead");
        }
      } else if (
        (ts.isPropertyAccessExpression(node) && node.name.text === "from" &&
          ts.isIdentifier(node.expression) && node.expression.text === "body") ||
        (ts.isElementAccessExpression(node) && isLiteral(node.argumentExpression, "from") &&
          ts.isIdentifier(node.expression) && node.expression.text === "body")
      ) {
        const parent = node.parent;
        const asRequested = ts.isCallExpression(parent) &&
          calleeName(parent) === "pickSenderNumber" &&
          parent.arguments[1] === node;
        if (!asRequested) push(6, node, "reads body.from other than as pickSenderNumber's requested number");
      }
    });
  }

  return violations;
}

const describeViolations = (fileName: string, violations: Violation[]): string[] =>
  violations.map((v) => `${fileName}: rule ${v.rule}: ${v.message}`);

// ── the repository ───────────────────────────────────────────────────────────

describe("edge functions that talk to OpenPhone", () => {
  it("are exactly the pinned list", () => {
    const selected = functionSources()
      .filter((rel) => rel !== SHARED_MODULE)
      .filter((rel) => mentionsOpenPhone(parse(rel, read(rel))));

    // A new or renamed caller lands here. Add it to PINNED with the company
    // expression it passes, after making it follow the rules below.
    expect(selected).toEqual(Object.keys(PINNED).sort());
  });

  it("the shared module is where the secret names live", () => {
    const shared = read(SHARED_MODULE);
    for (const name of SECRET_NAMES) expect(shared).toContain(`"${name}"`);
  });

  describe.each(Object.entries(PINNED))("%s", (rel, expectation) => {
    it("uses its own company's OpenPhone key and a number on that account", () => {
      expect(describeViolations(rel, checkSource(rel, read(rel), expectation))).toEqual([]);
    });
  });
});

// ── the rules bite ───────────────────────────────────────────────────────────

const GOOD = `
import { requireTenant } from "../_shared/tenant.ts";
import { pickSenderNumber, resolveOpenPhoneKey } from "../_shared/openphone.ts";

Deno.serve(async (req) => {
  const caller = await requireTenant(req, { roles: ["admin"] });
  const body = await req.json();
  const { data: integration, error: integrationErr } = await caller.supabase
    .from("tenant_integrations")
    .select("config")
    .eq("company_id", caller.companyId)
    .eq("provider", "openphone")
    .eq("active", true)
    .limit(1)
    .maybeSingle();
  if (integrationErr) throw integrationErr;
  const credential = resolveOpenPhoneKey({ companyId: caller.companyId, integrationConfig: integration?.config, env: Deno.env });
  if (!credential.ok) return new Response("QUO_API_KEY not configured", { status: 400 });
  const site = Deno.env.get("SUPABASE_URL");
  const phoneRes = await fetch("https://api.openphone.com/v1/phone-numbers", { headers: { Authorization: credential.apiKey } });
  const phoneData = await phoneRes.json();
  const sender = pickSenderNumber(phoneData?.data, body.from);
  if (!sender.ok) return new Response("no", { status: 400 });
  // This used to read QUO_API_KEY and send from body.from.
  await fetch("https://api.openphone.com/v1/messages", {
    method: "POST",
    headers: { Authorization: credential.apiKey },
    body: JSON.stringify({ from: sender.from, to: [site], content: "hi" }),
  });
  return new Response("ok");
});
`;

const SENDER: Expectation = { companyId: "caller.companyId", companyIdFromRequireTenant: true, sender: true };

function mutate(search: string, replacement: string): string {
  if (!GOOD.includes(search)) throw new Error(`self-check anchor not found: ${search}`);
  return GOOD.replace(search, replacement);
}

const rulesBroken = (source: string, expectation: Expectation = SENDER): number[] =>
  [...new Set(checkSource("self-check/index.ts", source, expectation).map((v) => v.rule))].sort();

describe("the guard itself", () => {
  it("passes a sender written the right way, comments about QUO_API_KEY included", () => {
    expect(describeViolations("GOOD", checkSource("self-check/index.ts", GOOD, SENDER))).toEqual([]);
    expect(mentionsOpenPhone(parse("self-check/index.ts", GOOD))).toBe(true);
  });

  it("does not select a file that mentions OpenPhone only in a comment", () => {
    const source = `// Signed with OPENPHONE_WEBHOOK_SECRET, not QUO_API_KEY (api.openphone.com).\nDeno.serve(() => new Response("ok"));\n`;
    expect(mentionsOpenPhone(parse("self-check/webhook.ts", source))).toBe(false);
  });

  it("rejects an extra owner-id property on resolveOpenPhoneKey", () => {
    expect(rulesBroken(mutate("env: Deno.env })", "env: Deno.env, sharedAccountCompanyId: caller.companyId })"))).toContain(4);
  });

  it("rejects an env that is not Deno.env", () => {
    expect(rulesBroken(mutate("env: Deno.env })", "env: { get: () => caller.companyId } })"))).toContain(4);
  });

  it("rejects a company taken from the request body", () => {
    expect(
      rulesBroken(mutate("resolveOpenPhoneKey({ companyId: caller.companyId", "resolveOpenPhoneKey({ companyId: body.company_id")),
    ).toContain(4);
  });

  it("rejects a caller that was not resolved by requireTenant", () => {
    expect(
      rulesBroken(mutate(
        'const caller = await requireTenant(req, { roles: ["admin"] });',
        "const caller = { companyId: req.headers.get(\"x-company\"), supabase: null };",
      )),
    ).toContain(4);
  });

  it("rejects a tenant_integrations read filtered on a different company", () => {
    expect(rulesBroken(mutate('.eq("company_id", caller.companyId)', '.eq("company_id", body.company_id)'))).toContain(4);
  });

  it("rejects a read missing the provider or active filter", () => {
    expect(rulesBroken(mutate('.eq("provider", "openphone")', ""))).toContain(4);
    expect(rulesBroken(mutate('.eq("active", true)', ".eq(\"active\", false)"))).toContain(4);
  });

  it("rejects a config that does not come from the tenant_integrations read", () => {
    expect(
      rulesBroken(mutate(
        "integrationConfig: integration?.config",
        "integrationConfig: forged?.config",
      ).replace("const site", "const forged = { config: { api_key: body.key } };\n  const site")),
    ).toContain(4);
  });

  it.each([
    ["double quotes", 'Deno.env.get("QUO_API_KEY")'],
    ["single quotes", "Deno.env.get('QUO_API_KEY')"],
    ["backticks", "Deno.env.get(`QUO_API_KEY`)"],
  ])("rejects reading the platform key directly, in %s", (_label, envRead) => {
    const broken = rulesBroken(mutate('const site = Deno.env.get("SUPABASE_URL");', `const site = ${envRead};`));
    expect(broken).toContain(2);
    expect(broken).toContain(3);
  });

  it("rejects Deno.env.get with a computed name, and Deno.env aliased", () => {
    expect(rulesBroken(mutate('Deno.env.get("SUPABASE_URL")', '(() => { const name = "SUPABASE_URL"; return Deno.env.get(name); })()'))).toEqual([3]);
    expect(rulesBroken(mutate('const site = Deno.env.get("SUPABASE_URL");', "const e = Deno.env;\n  const site = e.get(\"SUPABASE_URL\");"))).toEqual([3]);
  });

  it("rejects a helper imported under another name or not imported at all", () => {
    expect(rulesBroken(mutate("import { pickSenderNumber, resolveOpenPhoneKey }", "import { pickSenderNumber, resolveOpenPhoneKey as r }"))).toContain(1);
    expect(rulesBroken(mutate('import { pickSenderNumber, resolveOpenPhoneKey } from "../_shared/openphone.ts";', ""))).toContain(1);
  });

  it("rejects `from: body.from ?? first`", () => {
    expect(rulesBroken(mutate("from: sender.from", "from: body.from ?? phoneData.data[0].id"))).toContain(6);
  });

  it("rejects `const { from } = body`", () => {
    expect(
      rulesBroken(mutate("from: sender.from", "from").replace("const site", "const { from } = body;\n  const site")),
    ).toContain(6);
  });

  it("rejects a sender that never calls pickSenderNumber", () => {
    expect(
      rulesBroken(mutate("pickSenderNumber(phoneData?.data, body.from)", "{ ok: true, from: phoneData.data[0].id }")),
    ).toContain(6);
  });

  it("rejects a file pinned as not sending that POSTs to /v1/messages", () => {
    expect(rulesBroken(GOOD, { ...SENDER, sender: false })).toContain(5);
  });

  it("does not hold an exempt sender to the number rule, but still to the key rule", () => {
    const exempt: Expectation = { ...SENDER, senderExemption: "self-check" };
    const passThrough = mutate("from: sender.from", "from: body.from");
    expect(rulesBroken(passThrough, exempt)).toEqual([]);
    expect(rulesBroken(mutate("env: Deno.env })", "env: Deno.env, extra: 1 })"), exempt)).toContain(4);
  });

  const readKeyWith = (clientSetup: string): string =>
    mutate(
      "  const { data: integration, error: integrationErr } = await caller.supabase",
      `  ${clientSetup}\n  const { data: integration, error: integrationErr } = await client`,
    );

  it.each([
    ["requireTenant's client, through a variable", "const client = caller.supabase;"],
    [
      "createClient with the service-role key from a variable",
      'const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;\n  const client = createClient(Deno.env.get("SUPABASE_URL")!, key, { auth: { persistSession: false } });',
    ],
    [
      "a service-role client chosen in two branches",
      'let client;\n  if (body.cron) { client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!); } else { client = caller.supabase; }',
    ],
  ])("accepts the key read on %s", (_label, clientSetup) => {
    expect(describeViolations("self-check", checkSource("self-check/index.ts", readKeyWith(clientSetup), SENDER))).toEqual([]);
  });

  it.each([
    [
      "the caller's own JWT",
      'const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization")! } } });',
    ],
    [
      "the service-role key with the caller's Authorization header forwarded",
      'const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { global: { headers: { Authorization: bearer } } });',
    ],
    [
      "a user client in one of two branches",
      'let client;\n  if (body.cron) { client = caller.supabase; } else { client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!); }',
    ],
    ["a client this file cannot trace", "const client = makeClient(req);"],
  ])("rejects the key read on %s", (_label, clientSetup) => {
    expect(rulesBroken(readKeyWith(clientSetup))).toEqual([7]);
  });
});
