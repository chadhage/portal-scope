import { createHash } from "node:crypto";
import { join, normalize, sep } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API, DiagnosticCategory } from "typescript/unstable/sync";
import { logicalColumn } from "../audit/index.ts";
import type { CallSite, ColumnUseKind, Method, Table } from "../core/types.ts";

interface Span { start: number; end: number }
interface Region extends Span { text: string; problem?: string }
type Scalar = string | number | boolean | null;
type Callback = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;
interface Binding { node: ts.Node; value?: ts.Node; constant: boolean; mutated: boolean }
interface Scope { parent?: Scope; functionScope: boolean; bindings: Map<string, Binding> }
interface ResponseRef {
  table: Table;
  path: string[];
  kind: "record" | "collection" | "scalar" | "transport" | "promise";
  envelope: boolean;
  promiseKind?: "record" | "transport";
}
interface ApiKind { kind: "fetch" | "ajax" | "sdk"; operation?: string }

const literalName = /^[a-z_][a-z\d_]*$/i;
const liquid = /\{\{|\{%/;
const iterations = new Set(["forEach", "map", "filter", "find", "some", "every"]);
const scalarMembers = new Set([
  "length", "toString", "toUpperCase", "toLowerCase", "trim", "substring", "substr", "slice",
  "includes", "startsWith", "endsWith", "replace", "replaceAll", "split", "charAt", "charCodeAt",
  "localeCompare", "toFixed", "toPrecision", "valueOf",
]);

function unwrap(node: ts.Node): ts.Node {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
         ts.isTypeAssertion(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) ||
         ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}

function memberPath(node: ts.Node): string[] | undefined {
  node = unwrap(node);
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const parent = memberPath(node.expression);
    return parent ? [...parent, node.name.text] : undefined;
  }
  if (ts.isElementAccessExpression(node) && node.argumentExpression &&
      ts.isStringLiteralLikeNode(node.argumentExpression)) {
    const parent = memberPath(node.expression);
    return parent ? [...parent, node.argumentExpression.text] : undefined;
  }
  return undefined;
}

function apiKind(node: ts.CallExpression): ApiKind | undefined {
  const path = memberPath(node.expression)?.join(".");
  if (["fetch", "window.fetch", "globalThis.fetch"].includes(path ?? "")) return { kind: "fetch" };
  if (["$.ajax", "jQuery.ajax", "window.jQuery.ajax", "webapi.safeAjax", "window.webapi.safeAjax"]
    .includes(path ?? "")) return { kind: "ajax" };
  const sdk = memberPath(node.expression);
  if (sdk?.length === 3 && sdk[0] === "$pages" && sdk[1] === "webAPI") {
    return { kind: "sdk", operation: sdk[2]! };
  }
  return undefined;
}

function splitOutside(text: string, delimiter: string): string[] | undefined {
  let depth = 0;
  let quoted = false;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === "'") {
      if (quoted && text[i + 1] === "'") { i++; continue; }
      quoted = !quoted;
    } else if (!quoted) {
      if (char === "(") depth++;
      if (char === ")" && --depth < 0) return undefined;
      if (char === delimiter && depth === 0) {
        parts.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  return depth === 0 && !quoted ? [...parts, text.slice(start).trim()] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseScripts(scriptRegions: Region[], file: string,
  visit: (region: Region, sourceFile: ts.SourceFile, syntaxError: boolean) => void): void {
  if (!scriptRegions.length) return;
  const root = join(process.cwd(), ".power-pages-scanner-memory");
  const config = join(root, "tsconfig.json");
  const names = scriptRegions.map((_, index) => `source${index}${/\.(?:jsx|tsx)$/i.test(file) ? ".tsx" : ".ts"}`);
  const key = (name: string): string => normalize(name).toLowerCase();
  const files = new Map<string, string>();
  files.set(key(config), JSON.stringify({
    compilerOptions: { noLib: true, noResolve: true, types: [], target: "es2023", module: "esnext", jsx: "preserve" },
    files: names,
  }));
  for (const [index, region] of scriptRegions.entries()) files.set(key(join(root, names[index]!)), region.text);
  // Deny real-filesystem fallback: parsing must not load the cockpit project or imported source.
  const api = new API({
    cwd: process.cwd(),
    fs: {
      readFile: name => files.get(key(name)) ?? null,
      fileExists: name => files.has(key(name)),
      directoryExists: name => [...files.keys()].some(file => file.startsWith(`${key(name)}${sep}`)),
      getAccessibleEntries: () => ({ files: [], directories: [] }),
      realpath: name => name,
    },
  });
  try {
    const snapshot = api.updateSnapshot({ openProjects: [config] });
    try {
      const project = snapshot.getProject(config);
      if (!project) throw new Error("TypeScript parser did not load the isolated source project.");
      for (const [index, region] of scriptRegions.entries()) {
        const name = join(root, names[index]!);
        const sourceFile = project.program.getSourceFile(name);
        if (!sourceFile) throw new Error("TypeScript parser did not return the isolated source AST.");
        const syntax = project.program.getSyntacticDiagnostics(name)
          .some(diagnostic => diagnostic.category === DiagnosticCategory.Error);
        visit(region, sourceFile, syntax);
      }
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}

class Analysis {
  readonly call: CallSite;
  readonly tables: Table[];
  readonly expansions: { table: Table; path: string }[] = [];
  readonly projections = new Set<string>();
  root: Table | undefined;
  responseTable: Table | undefined;
  recordKey = false;
  inferredRead = false;

  constructor(call: CallSite, tables: Table[]) {
    this.call = call;
    this.tables = tables;
  }

  reason(message: string): void {
    if (!this.call.reasons.includes(message)) this.call.reasons.push(message);
  }

  table(name: string, entitySetOnly = false): Table | undefined {
    const matches = this.tables.filter(table => table.entitySetName === name ||
      (!entitySetOnly && table.logicalName === name));
    if (matches.length !== 1) {
      this.reason(matches.length ? `Ambiguous table metadata: ${name}.` : `Missing table metadata: ${name}.`);
      return undefined;
    }
    this.map(matches[0]!);
    return matches[0];
  }

  map(table: Table): void {
    if (!Object.hasOwn(this.call.columns, table.logicalName)) {
      Object.defineProperty(this.call.columns, table.logicalName, {
        value: [], enumerable: true, configurable: true, writable: true,
      });
    }
  }

  column(table: Table, property: string, kind: ColumnUseKind, readEvidence = true): void {
    this.map(table);
    const column = logicalColumn(table, property);
    const columns = this.call.columns[table.logicalName]!;
    if (!columns.includes(column)) columns.push(column);
    if (!this.call.uses.some(use => use.kind === kind && use.table === table.logicalName && use.column === column)) {
      this.call.uses.push({ kind, table: table.logicalName, column });
    }
    if (!table.attributes.includes(column)) this.reason(`Missing attribute metadata: ${table.logicalName}.${column}.`);
    if (kind !== "payload" && readEvidence) this.inferredRead = true;
  }

  navigation(table: Table, name: string, kind: ColumnUseKind): Table | undefined {
    const navigation = Object.hasOwn(table.navigation, name) ? table.navigation[name] : undefined;
    if (!navigation) {
      this.reason(`Missing navigation metadata: ${table.logicalName}.${name}.`);
      return undefined;
    }
    if (navigation.attribute) this.column(table, navigation.attribute, kind);
    return this.table(navigation.table);
  }

  path(table: Table, path: string, kind: ColumnUseKind): void {
    const parts = path.split("/");
    if (!parts.length || parts.some(part => !literalName.test(part))) {
      this.reason(`Unsupported ${kind} column path.`);
      return;
    }
    let current: Table | undefined = table;
    for (const part of parts.slice(0, -1)) {
      if (!current) return;
      current = this.navigation(current, part, kind);
    }
    const last = parts.at(-1)!;
    if (!current) return;
    if (Object.hasOwn(current.navigation, last)) {
      this.navigation(current, last, kind);
      this.reason(`Navigation ${current.logicalName}.${last} needs explicit target columns.`);
    } else {
      this.column(current, last, kind);
    }
  }

  key(table: Table, value: string): void {
    const scalarKey = /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|\d+|'(?:[^']|'')*'|guid'[a-f\d-]+')$/i;
    if (scalarKey.test(value.trim())) {
      this.column(table, table.primaryId, "filter", false);
      return;
    }
    const keys = splitOutside(value, ",");
    if (!keys?.length) { this.reason("Unsupported record key syntax."); return; }
    for (const key of keys) {
      const match = /^([a-z_][a-z\d_]*)\s*=\s*(.+)$/i.exec(key);
      if (!match || !scalarKey.test(match[2]!.trim())) this.reason("Unsupported record key syntax.");
      else this.column(table, match[1]!, "filter", false);
    }
  }

  url(value: string): void {
    this.call.url = value;
    if (liquid.test(value)) this.reason("Unparsed Liquid in request URL.");
    let url: URL;
    let path: string;
    try {
      url = new URL(value, "https://local.invalid");
      path = decodeURIComponent(url.pathname);
    } catch {
      this.reason("Invalid or unresolved request URL.");
      return;
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash) {
      this.reason("Unsupported request URL scheme, credentials, or fragment.");
    }
    if (!path.startsWith("/_api/")) {
      this.reason("Request URL is not a supported /_api/ resource.");
      return;
    }
    const segments = splitOutside(path.slice("/_api/".length).replace(/\/$/, ""), "/");
    if (!segments?.length) { this.reason("Unsupported OData resource path."); return; }
    let current: Table | undefined;
    for (const [index, segment] of segments.entries()) {
      const match = /^([a-z_][a-z\d_]*)(?:\(([\s\S]+)\))?$/i.exec(segment);
      if (!match) { this.reason("Unsupported OData resource path."); return; }
      const name = match[1]!;
      if (index === 0) {
        this.call.entitySet = name;
        current = this.table(name, true);
        this.root = current;
      } else if (current) {
        current = this.navigation(current, name, "expand");
      }
      if (!current) return;
      if (match[2] !== undefined) {
        this.recordKey = true;
        this.key(current, match[2]);
      }
    }
    this.responseTable = current;
    if (current) this.query(current, [...url.searchParams], [], 0);
  }

  query(table: Table, options: [string, string][], path: string[], depth: number): void {
    if (depth > 20) { this.reason("OData expansion nesting exceeds the supported limit."); return; }
    const seen = new Set<string>();
    for (const [name, value] of options) {
      if (seen.has(name)) this.reason(`Duplicate OData query option: ${name}.`);
      seen.add(name);
      if (liquid.test(value)) { this.reason("Unparsed Liquid in OData query."); continue; }
      if (name === "$select") {
        const columns = splitOutside(value, ",");
        if (!columns?.length || columns.some(column => !column)) this.reason("Malformed or empty $select.");
        else {
          this.projections.add(path.join("."));
          for (const column of columns) this.path(table, column, depth ? "expand" : "select");
        }
      } else if (name === "$filter") {
        this.expression(table, value, "filter");
      } else if (name === "$orderby") {
        const orders = splitOutside(value, ",");
        if (!orders?.length || orders.some(order => !order)) this.reason("Malformed or empty $orderby.");
        else for (const order of orders) {
          this.expression(table, order.replace(/\s+(?:asc|desc)$/i, ""), "orderby");
        }
      } else if (name === "$expand") {
        const expands = splitOutside(value, ",");
        if (!expands?.length || expands.some(expand => !expand)) this.reason("Malformed or empty $expand.");
        else for (const expand of expands) this.expand(table, expand, path, depth + 1);
      } else if (name === "$top" || name === "$skip") {
        if (!/^\d+$/.test(value)) this.reason(`Unsupported ${name} value.`);
      } else if (name === "$count") {
        if (!["true", "false"].includes(value)) this.reason("Unsupported $count value.");
      } else if (name === "$skiptoken") {
        if (!value) this.reason("Empty $skiptoken.");
      } else {
        this.reason(`Unsupported OData query option: ${name || "(empty)"}.`);
      }
    }
  }

  expand(table: Table, text: string, parentPath: string[], depth: number): void {
    const open = text.indexOf("(");
    const name = (open < 0 ? text : text.slice(0, open)).trim();
    const parts = name.split("/");
    if (parts.some(part => !literalName.test(part)) ||
        (open >= 0 && (!text.endsWith(")") || !splitOutside(text, ",")))) {
      this.reason("Unsupported $expand syntax.");
      return;
    }
    let target: Table | undefined = table;
    const path = [...parentPath];
    for (const part of parts) {
      if (!target) return;
      target = this.navigation(target, part, "expand");
      path.push(part);
    }
    if (!target) return;
    this.expansions.push({ table: target, path: path.join(".") });
    if (open < 0) return;
    const fields = splitOutside(text.slice(open + 1, -1), ";");
    if (!fields?.length || fields.some(field => !field)) {
      this.reason("Malformed or empty $expand options.");
      return;
    }
    const options: [string, string][] = [];
    for (const field of fields) {
      const equal = field.indexOf("=");
      if (equal <= 0) this.reason("Unsupported $expand option syntax.");
      else options.push([field.slice(0, equal).trim(), field.slice(equal + 1).trim()]);
    }
    this.query(target, options, path, depth);
  }

  expression(table: Table, text: string, kind: "filter" | "orderby"): void {
    interface Token { text: string; kind: "name" | "literal" | "symbol" }
    const tokens: Token[] = [];
    let remaining = text.trim();
    let valid = remaining.length > 0;
    while (remaining && valid) {
      if (/^\s/.test(remaining)) { remaining = remaining.trimStart(); continue; }
      if (remaining[0] === "'") {
        const match = /^'(?:[^']|'')*'/.exec(remaining);
        if (!match) { valid = false; break; }
        tokens.push({ text: match[0], kind: "literal" });
        remaining = remaining.slice(match[0].length);
        continue;
      }
      const literal = /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}(?![\w-])|\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?(?![\w-])|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?[mfdl]?(?!\w))/i.exec(remaining);
      if (literal) {
        tokens.push({ text: literal[0], kind: "literal" });
        remaining = remaining.slice(literal[0].length);
        continue;
      }
      const name = /^[a-z_][a-z\d_.]*/i.exec(remaining);
      if (name) {
        tokens.push({ text: name[0], kind: "name" });
        remaining = remaining.slice(name[0].length);
        continue;
      }
      if ("(),/".includes(remaining[0]!)) {
        tokens.push({ text: remaining[0]!, kind: "symbol" });
        remaining = remaining.slice(1);
      } else valid = false;
    }
    const precedence = new Map([
      ["or", 1], ["and", 2], ["eq", 3], ["ne", 3], ["gt", 3], ["ge", 3], ["lt", 3], ["le", 3],
      ["in", 3], ["add", 4], ["sub", 4], ["mul", 5], ["div", 5], ["mod", 5],
    ]);
    const functions: Record<string, [number, number]> = {
      contains: [2, 2], startswith: [2, 2], endswith: [2, 2], tolower: [1, 1], toupper: [1, 1],
      trim: [1, 1], length: [1, 1], indexof: [2, 2], substring: [2, 3], concat: [2, 2],
      year: [1, 1], month: [1, 1], day: [1, 1], hour: [1, 1], minute: [1, 1], second: [1, 1],
      date: [1, 1], time: [1, 1], round: [1, 1], floor: [1, 1], ceiling: [1, 1], now: [0, 0],
    };
    let position = 0;
    const take = (value: string): boolean => {
      if (tokens[position]?.text !== value) return false;
      position++;
      return true;
    };
    const primary = (): boolean => {
      if (take("not")) return primary();
      if (take("(")) return parse(1) && take(")");
      const token = tokens[position++];
      if (!token) return false;
      if (token.kind === "literal" || ["true", "false", "null"].includes(token.text)) return true;
      if (token.kind !== "name") return false;
      if (take("(")) {
        const arity = Object.hasOwn(functions, token.text) ? functions[token.text] : undefined;
        if (!arity) return false;
        let argumentsCount = 0;
        if (!take(")")) {
          do { if (!parse(1)) return false; argumentsCount++; } while (take(","));
          if (!take(")")) return false;
        }
        return argumentsCount >= arity[0] && argumentsCount <= arity[1];
      }
      const parts = [token.text];
      while (take("/")) {
        const part = tokens[position++];
        if (!part || part.kind !== "name") return false;
        parts.push(part.text);
      }
      this.path(table, parts.join("/"), kind);
      return true;
    };
    const parse = (minimum: number): boolean => {
      if (!primary()) return false;
      while (position < tokens.length) {
        const operator = tokens[position]!.text;
        const priority = precedence.get(operator);
        if (priority === undefined || priority < minimum) break;
        position++;
        if (operator === "in") {
          if (!take("(") || !parse(1)) return false;
          while (take(",")) if (!parse(1)) return false;
          if (!take(")")) return false;
        } else if (!parse(priority + 1)) return false;
      }
      return true;
    };
    if (!valid || !parse(1) || position !== tokens.length) {
      this.reason(`Unsupported or malformed $${kind} expression.`);
    }
  }

  finish(): CallSite {
    if (this.call.method === "GET" && !this.inferredRead) {
      this.reason("GET has no statically inferable query or response columns.");
    }
    for (const expansion of this.expansions) {
      const inferred = this.projections.has(expansion.path) || this.call.responsePaths.some(path =>
        path.replace(/^(?:value|entities)\[\]\./, "").startsWith(`${expansion.path}.`));
      if (!inferred) this.reason(`Expanded navigation ${expansion.path} has no inferable target columns.`);
    }
    if (!this.call.method) this.reason("Request method is unresolved.");
    if (!this.root) this.reason("Request table is unresolved.");
    this.call.status = this.call.reasons.length ? "UNRESOLVED" : "RESOLVED";
    return this.call;
  }
}

class ScriptScanner {
  readonly region: Region;
  readonly sourceFile: ts.SourceFile;
  readonly scopes = new Map<ts.Node, Scope>();
  readonly covered: Span[];

  constructor(region: Region, sourceFile: ts.SourceFile, covered: Span[]) {
    this.region = region;
    this.covered = covered;
    this.sourceFile = sourceFile;
    const scope: Scope = { functionScope: true, bindings: new Map() };
    this.collect(this.sourceFile, scope);
    this.walk(this.sourceFile, node => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) this.mutate(node.left);
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
          [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) {
        this.mutate(node.operand);
      }
      if (ts.isDeleteExpression(node)) this.mutate(node.expression);
      if (ts.isCallExpression(node)) {
        if (memberPath(node.expression)?.join(".") === "Object.assign" && node.arguments[0]) this.mutate(node.arguments[0]);
        if (!apiKind(node) && memberPath(node.expression)?.join(".") !== "JSON.stringify") {
          const objects: ts.Node[] = [...node.arguments];
          if (ts.isPropertyAccessExpression(node.expression)) objects.push(node.expression.expression);
          for (const object of objects) {
            const identifier = this.rootIdentifier(object);
            const binding = identifier ? this.binding(identifier) : undefined;
            if (binding && this.mutableObject(binding)) this.mutate(object);
          }
        }
      }
    });
  }

  walk(node: ts.Node, visit: (node: ts.Node) => void): void {
    visit(node);
    node.forEachChild(child => { this.walk(child, visit); });
  }

  collect(node: ts.Node, outer: Scope): void {
    if (ts.isFunctionDeclaration(node) && node.name) {
      outer.bindings.set(node.name.text, { node, value: node, constant: true, mutated: false });
    }
    const isFunction = ts.isFunctionLikeDeclaration(node);
    let scope = outer;
    if (isFunction || ts.isBlock(node) || ts.isForStatement(node) || ts.isForOfStatement(node) ||
        ts.isForInStatement(node) || ts.isCatchClause(node) || ts.isCaseBlock(node)) {
      scope = { parent: outer, functionScope: isFunction, bindings: new Map() };
    }
    this.scopes.set(node, scope);
    const bind = (name: ts.BindingName, binding: Binding, target: Scope): void => {
      if (ts.isIdentifier(name)) target.bindings.set(name.text, binding);
      else for (const element of name.elements) {
        if (ts.isBindingElement(element) && element.name) {
          bind(element.name, { node: element, constant: false, mutated: false }, target);
        }
      }
    };
    if (ts.isParameterDeclaration(node)) bind(node.name, { node, constant: false, mutated: false }, scope);
    if (ts.isVariableDeclaration(node)) {
      const list = ts.isVariableDeclarationList(node.parent) ? node.parent : undefined;
      const constant = !!list && (list.flags & ts.NodeFlags.Const) !== 0;
      let target = scope;
      if (list && !(list.flags & ts.NodeFlags.BlockScoped)) {
        while (!target.functionScope && target.parent) target = target.parent;
      }
      bind(node.name, {
        node, ...(node.initializer ? { value: node.initializer } : {}), constant, mutated: false,
      }, target);
    }
    node.forEachChild(child => { this.collect(child, scope); });
  }

  binding(node: ts.Identifier): Binding | undefined {
    let scope = this.scopes.get(node);
    while (scope) {
      if (scope.bindings.has(node.text)) return scope.bindings.get(node.text);
      scope = scope.parent;
    }
    return undefined;
  }

  rootIdentifier(node: ts.Node): ts.Identifier | undefined {
    node = unwrap(node);
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = unwrap(node.expression);
    return ts.isIdentifier(node) ? node : undefined;
  }

  mutableObject(binding: Binding, seen = new Set<Binding>()): boolean {
    if (!binding.value || seen.has(binding)) return false;
    seen.add(binding);
    const value = unwrap(binding.value);
    if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) return true;
    if (ts.isIdentifier(value)) {
      const parent = this.binding(value);
      return !!parent && this.mutableObject(parent, seen);
    }
    return false;
  }

  mutate(node: ts.Node, seen = new Set<Binding>()): void {
    const identifier = this.rootIdentifier(node);
    const binding = identifier ? this.binding(identifier) : undefined;
    if (binding && !seen.has(binding)) {
      seen.add(binding);
      binding.mutated = true;
      if (binding.value && ts.isIdentifier(unwrap(binding.value))) this.mutate(binding.value, seen);
    }
  }

  cover(node: ts.Node): void {
    this.covered.push({ start: this.region.start + node.getStart(this.sourceFile), end: this.region.start + node.end });
  }

  resolve(node: ts.Node, seen = new Set<ts.Node>()): ts.Node | undefined {
    node = unwrap(node);
    if (seen.has(node)) return undefined;
    seen.add(node);
    if (ts.isIdentifier(node)) {
      const binding = this.binding(node);
      if (binding?.value) this.cover(binding.value);
      if (!binding?.constant || binding.mutated || !binding.value ||
          (!ts.isFunctionDeclaration(binding.value) && binding.node.getStart(this.sourceFile) >= node.getStart(this.sourceFile))) {
        return undefined;
      }
      return this.resolve(binding.value, seen);
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const fields = this.fields(node.expression, undefined, seen);
      const name = ts.isPropertyAccessExpression(node) ? node.name.text :
        node.argumentExpression ? this.scalar(node.argumentExpression, seen) : undefined;
      const value = typeof name === "string" ? fields?.get(name) : undefined;
      return value ? this.resolve(value, seen) : undefined;
    }
    return node;
  }

  scalar(node: ts.Node, seen = new Set<ts.Node>()): Scalar | undefined {
    const resolved = this.resolve(node, new Set(seen));
    if (!resolved) return undefined;
    if (ts.isStringLiteralLikeNode(resolved)) return resolved.text;
    if (ts.isNumericLiteral(resolved)) return Number(resolved.text);
    if (resolved.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (resolved.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (resolved.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isPrefixUnaryExpression(resolved) && ts.isNumericLiteral(resolved.operand)) {
      if (resolved.operator === ts.SyntaxKind.MinusToken) return -Number(resolved.operand.text);
      if (resolved.operator === ts.SyntaxKind.PlusToken) return Number(resolved.operand.text);
    }
    if (ts.isTemplateExpression(resolved)) {
      let value = resolved.head.text;
      for (const span of resolved.templateSpans) {
        const part = this.scalar(span.expression, new Set([...seen, resolved]));
        if (part === undefined) return undefined;
        value += String(part) + span.literal.text;
      }
      return value;
    }
    if (ts.isBinaryExpression(resolved) && resolved.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = this.scalar(resolved.left, new Set([...seen, resolved]));
      const right = this.scalar(resolved.right, new Set([...seen, resolved]));
      if (left === undefined || right === undefined) return undefined;
      if (typeof left === "string" || typeof right === "string") return String(left) + String(right);
      if (typeof left === "number" && typeof right === "number") return left + right;
    }
    return undefined;
  }

  propertyName(node: ts.PropertyName, seen = new Set<ts.Node>()): string | undefined {
    if (ts.isIdentifier(node) || ts.isStringLiteralLikeNode(node) || ts.isNumericLiteral(node)) return node.text;
    if (ts.isComputedPropertyName(node)) {
      const name = this.scalar(node.expression, seen);
      return typeof name === "string" || typeof name === "number" ? String(name) : undefined;
    }
    return undefined;
  }

  hasApiRouteEvidence(node: ts.Node): boolean {
    const seen = new Set<ts.Node>();
    const fragments: string[] = [];
    const visit = (current: ts.Node): void => {
      current = unwrap(current);
      if (seen.has(current)) return;
      seen.add(current);
      if (ts.isStringLiteralLikeNode(current) || ts.isTemplateLiteralLikeNode(current)) {
        fragments.push(current.text);
      } else {
        if (ts.isIdentifier(current)) {
          const value = this.binding(current)?.value;
          if (value) visit(value);
        }
        current.forEachChild(visit);
      }
    };
    visit(node);
    // Conservative provenance is not static resolution of the intervening dynamic expressions.
    return /\/_api(?:\/|\b)/i.test(fragments.join(""));
  }

  fields(node: ts.Node, analysis?: Analysis, seen = new Set<ts.Node>()): Map<string, ts.Node> | undefined {
    const resolved = this.resolve(node, new Set(seen));
    if (!resolved || !ts.isObjectLiteralExpression(resolved)) {
      analysis?.reason("Request object shape is not statically resolvable.");
      return undefined;
    }
    if (seen.has(resolved)) { analysis?.reason("Cyclic request object shape."); return undefined; }
    const next = new Set([...seen, resolved]);
    const result = new Map<string, ts.Node>();
    let complete = true;
    for (const property of resolved.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = this.fields(property.expression, analysis, next);
        if (!spread) { complete = false; analysis?.reason("Unresolved request object spread."); continue; }
        for (const [name, value] of spread) result.set(name, value);
      } else if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property) ||
                 ts.isMethodDeclaration(property)) {
        const name = this.propertyName(property.name, next);
        if (name === undefined) {
          complete = false;
          analysis?.reason("Computed request or payload key is unresolved.");
          continue;
        }
        result.set(name, ts.isPropertyAssignment(property) ? property.initializer :
          ts.isShorthandPropertyAssignment(property) ? property.name : property);
      } else {
        complete = false;
        analysis?.reason("Unsupported request object accessor.");
      }
    }
    return complete || analysis ? result : undefined;
  }

  callback(node: ts.Node | undefined, analysis: Analysis): Callback | undefined {
    if (!node) return undefined;
    const resolved = this.resolve(node);
    if (resolved && (ts.isArrowFunction(resolved) || ts.isFunctionExpression(resolved) ||
        ts.isFunctionDeclaration(resolved) || ts.isMethodDeclaration(resolved)) && resolved.body) return resolved;
    analysis.reason("Success callback is not statically resolvable.");
    return undefined;
  }

  payload(node: ts.Node, table: Table, analysis: Analysis, depth = 0): void {
    if (depth > 20) { analysis.reason("Payload nesting exceeds the supported limit."); return; }
    const resolved = this.resolve(node);
    if (resolved && ts.isCallExpression(resolved) && memberPath(resolved.expression)?.join(".") === "JSON.stringify") {
      if (resolved.arguments.length !== 1 || !resolved.arguments[0]) {
        analysis.reason("JSON.stringify replacers or unresolved arguments can change payload keys.");
      } else this.payload(resolved.arguments[0], table, analysis, depth + 1);
      return;
    }
    const text = this.scalar(node);
    if (typeof text === "string") {
      let object: unknown;
      try { object = JSON.parse(text); } catch { analysis.reason("Payload is not a valid static JSON object."); return; }
      this.jsonPayload(object, table, analysis, depth);
      return;
    }
    const fields = this.fields(node, analysis);
    if (!fields) return;
    for (const [key, value] of fields) {
      if (key.endsWith("@odata.bind")) {
        this.bind(table, key.slice(0, -"@odata.bind".length), value, analysis);
      } else if (Object.hasOwn(table.navigation, key)) {
        const target = analysis.navigation(table, key, "payload");
        if (target) {
          const data = this.resolve(value);
          if (data && ts.isArrayLiteralExpression(data)) {
            for (const element of data.elements) this.payload(element, target, analysis, depth + 1);
          } else this.payload(value, target, analysis, depth + 1);
        }
      } else if (key.startsWith("@")) {
        analysis.reason(`Unsupported payload annotation: ${key}.`);
      } else analysis.column(table, key, "payload");
    }
  }

  jsonPayload(value: unknown, table: Table, analysis: Analysis, depth: number): void {
    if (depth > 20 || !isRecord(value)) { analysis.reason("Payload is not a statically known record."); return; }
    for (const [key, data] of Object.entries(value)) {
      if (key.endsWith("@odata.bind")) {
        this.bindingValue(table, key.slice(0, -"@odata.bind".length), data, analysis);
      } else if (Object.hasOwn(table.navigation, key)) {
        const target = analysis.navigation(table, key, "payload");
        if (target) {
          for (const item of Array.isArray(data) ? data : [data]) this.jsonPayload(item, target, analysis, depth + 1);
        }
      } else if (key.startsWith("@")) analysis.reason(`Unsupported payload annotation: ${key}.`);
      else analysis.column(table, key, "payload");
    }
  }

  bind(table: Table, name: string, node: ts.Node, analysis: Analysis): void {
    const resolved = this.resolve(node);
    const values = resolved && ts.isArrayLiteralExpression(resolved) ?
      resolved.elements.map(element => this.scalar(element)) : this.scalar(node);
    this.bindingValue(table, name, values, analysis);
  }

  bindingValue(table: Table, name: string, value: unknown, analysis: Analysis): void {
    const target = analysis.navigation(table, name, "payload");
    if (!target) return;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item !== "string" || liquid.test(item)) {
        analysis.reason(`Unresolved @odata.bind target: ${table.logicalName}.${name}.`);
        continue;
      }
      const match = /^\/(?:_api\/)?([a-z_][a-z\d_]*)\(([^]+)\)$/i.exec(item);
      if (!match || match[1] !== target.entitySetName) {
        analysis.reason(`@odata.bind target does not match navigation metadata: ${table.logicalName}.${name}.`);
      }
    }
  }

  method(node: ts.Node | undefined, fallback: Method, analysis: Analysis): void {
    if (!node) { analysis.call.method = fallback; return; }
    const value = this.scalar(node);
    const method = typeof value === "string" ? value.toUpperCase() : "";
    if (method === "GET" || method === "POST" || method === "PATCH" || method === "DELETE") analysis.call.method = method;
    else analysis.reason("Unsupported or dynamic request method.");
  }

  request(node: ts.CallExpression, kind: ApiKind, analysis: Analysis): boolean {
    this.cover(node);
    if (kind.kind === "sdk" ||
        ["webapi.safeAjax", "window.webapi.safeAjax"].includes(memberPath(node.expression)?.join(".") ?? "")) {
      analysis.call.apiEvidence = "explicit";
    }
    if (liquid.test(node.getText(this.sourceFile))) analysis.reason("Unparsed Liquid in API call.");
    let urlNode: ts.Node | undefined;
    let options: Map<string, ts.Node> | undefined;
    let payload: ts.Node | undefined;
    let url: string | undefined;
    if (kind.kind === "sdk") {
      const operation = kind.operation;
      const methods: Record<string, Method> = {
        retrieveRecord: "GET", retrieveMultipleRecords: "GET", createRecord: "POST", create: "POST",
        updateRecord: "PATCH", update: "PATCH", deleteRecord: "DELETE", delete: "DELETE",
      };
      const method = operation && Object.hasOwn(methods, operation) ? methods[operation] : undefined;
      if (!method) { analysis.reason("Unsupported $pages.webAPI operation."); return true; }
      analysis.call.method = method;
      const logicalName = node.arguments[0] ? this.scalar(node.arguments[0]) : undefined;
      const table = typeof logicalName === "string" ? analysis.table(logicalName) : undefined;
      if (!table) { analysis.reason("SDK table logical name is dynamic or missing metadata."); return true; }
      const single = operation === "retrieveRecord" || method === "PATCH" || method === "DELETE";
      const key = single && node.arguments[1] ? this.scalar(node.arguments[1]) : undefined;
      if (single && (typeof key !== "string" && typeof key !== "number")) analysis.reason("SDK record ID is dynamic or missing.");
      const queryNode = operation === "retrieveRecord" ? node.arguments[2] :
        operation === "retrieveMultipleRecords" ? node.arguments[1] : undefined;
      const query = queryNode ? this.scalar(queryNode) : "";
      if (typeof query !== "string") analysis.reason("SDK query options are not statically resolvable.");
      else if (query && !query.startsWith("?")) analysis.reason("SDK query options must be an OData query string.");
      url = `/_api/${table.entitySetName}${single && key !== undefined ? `(${String(key)})` : ""}${typeof query === "string" ? query : ""}`;
      payload = method === "POST" ? node.arguments[1] : method === "PATCH" ? node.arguments[2] : undefined;
      const maximum = operation === "retrieveRecord" || method === "PATCH" ? 3 : 2;
      if (node.arguments.length > maximum || node.arguments.some(ts.isSpreadElement)) analysis.reason("Unsupported SDK argument shape.");
    } else {
      const first = node.arguments[0];
      if (kind.kind === "fetch") {
        urlNode = first;
        if (node.arguments[1]) options = this.fields(node.arguments[1], analysis);
        if (node.arguments.length > 2) analysis.reason("Unsupported fetch argument shape.");
      } else if (first && typeof this.scalar(first) === "string") {
        urlNode = first;
        if (node.arguments[1]) options = this.fields(node.arguments[1], analysis);
        if (node.arguments.length > 2) analysis.reason("Unsupported ajax argument shape.");
      } else if (first) {
        options = this.fields(first, analysis);
        urlNode = options?.get("url");
        if (node.arguments.length !== 1) analysis.reason("Unsupported ajax argument shape.");
      }
      const evidenceNode = urlNode ?? first;
      if (evidenceNode && this.hasApiRouteEvidence(evidenceNode)) analysis.call.apiEvidence = "explicit";
      const value = urlNode ? this.scalar(urlNode) : undefined;
      if (typeof value === "string") {
        url = value;
        try {
          const path = new URL(value, "https://local.invalid").pathname;
          if (/^\/_api(?:\/|$)/i.test(path)) analysis.call.apiEvidence = "explicit";
          if (!/^\/_api(?:\/|$)/i.test(path) && !liquid.test(value)) return false;
        } catch { analysis.reason("Invalid static request URL."); }
      } else analysis.reason("Request URL is dynamic or missing.");
      const method = options?.get("method") ?? options?.get("type");
      this.method(method, "GET", analysis);
      if (options?.has("method") && options.has("type") &&
          this.scalar(options.get("method")!) !== this.scalar(options.get("type")!)) {
        analysis.reason("Conflicting method and type request options.");
      }
      if (kind.kind === "ajax" && options) {
        for (const modifier of ["beforeSend", "dataFilter", "converters", "xhr", "jsonp", "jsonpCallback"]) {
          if (options.has(modifier)) analysis.reason(`Unsupported ajax request/response modifier: ${modifier}.`);
        }
        const dataType = options.get("dataType");
        if (dataType && this.scalar(dataType) !== "json") analysis.reason("Ajax response dataType is not statically JSON.");
      }
      payload = options?.get(kind.kind === "fetch" ? "body" : "data");
      if (analysis.call.method === "GET" && payload) {
        if (kind.kind === "fetch") analysis.reason("GET fetch body is unsupported.");
        else if (url) {
          const data = this.scalar(payload);
          const query = new URLSearchParams();
          if (typeof data === "string") {
            for (const [key, value] of new URLSearchParams(data)) query.append(key, value);
          } else {
            const fields = this.fields(payload, analysis);
            if (fields) for (const [key, node] of fields) {
              const value = this.scalar(node);
              if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
                analysis.reason("Ajax GET query data is not statically resolvable.");
              } else query.append(key, String(value));
            }
          }
          if (query.size) url += `${url.includes("?") ? "&" : "?"}${query}`;
        }
        payload = undefined;
      }
    }
    if (url !== undefined) analysis.url(url);
    if ((analysis.call.method === "PATCH" || analysis.call.method === "DELETE") && !analysis.recordKey) {
      analysis.reason("Record update/delete request has no statically known record key.");
    }
    if (analysis.call.method === "POST" || analysis.call.method === "PATCH") {
      if (!payload) analysis.reason("Write request payload is missing or unresolved.");
      else if (analysis.responseTable) this.payload(payload, analysis.responseTable, analysis);
    }
    if (analysis.responseTable) {
      const response: ResponseRef = {
        table: analysis.responseTable, path: [], kind: "record", envelope: true,
      };
      if (options?.has("success")) {
        const callback = this.callback(options.get("success"), analysis);
        if (callback) this.responses(callback, response, analysis);
      }
      this.follow(node, kind.kind === "fetch" ? { ...response, kind: "transport" } : response, analysis);
    }
    return true;
  }

  property(ref: ResponseRef, name: string, analysis: Analysis): ResponseRef | undefined {
    if (ref.kind === "transport") {
      if (["ok", "status", "statusText", "headers", "url", "redirected", "type", "bodyUsed", "json"].includes(name)) {
        return { ...ref, kind: "scalar", envelope: false };
      }
      analysis.reason("Unsupported fetch Response access.");
      return undefined;
    }
    if (ref.kind === "promise") { analysis.reason("Unsupported access to an unresolved response promise."); return undefined; }
    if (ref.kind === "scalar") {
      if (!scalarMembers.has(name)) analysis.reason("Unsupported nested access on a response scalar.");
      return ref;
    }
    if (ref.envelope && ["value", "entities"].includes(name)) {
      return { ...ref, kind: "collection", envelope: false, path: [...ref.path, `${name}[]`] };
    }
    if (ref.kind === "collection") {
      if (name === "length") return { ...ref, kind: "scalar" };
      analysis.reason("Response collection requires a supported row callback or numeric index.");
      return undefined;
    }
    const navigation = Object.hasOwn(ref.table.navigation, name) ? ref.table.navigation[name] : undefined;
    const path = [...ref.path, name];
    if (navigation) {
      const target = analysis.navigation(ref.table, name, "response");
      return target ? { table: target, path, kind: navigation.attribute ? "record" : "collection", envelope: false } : undefined;
    }
    analysis.column(ref.table, name, "response");
    const responsePath = path.join(".");
    if (!analysis.call.responsePaths.includes(responsePath)) analysis.call.responsePaths.push(responsePath);
    return { ...ref, path, kind: "scalar", envelope: false };
  }

  ref(node: ts.Node, env: Map<string, ResponseRef>, analysis: Analysis): ResponseRef | undefined {
    if (ts.isAwaitExpression(node)) {
      const ref = this.ref(node.expression, env, analysis);
      return ref?.kind === "promise" ? { ...ref, kind: ref.promiseKind ?? "record" } : ref;
    }
    node = unwrap(node);
    if (ts.isIdentifier(node)) return env.get(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      const parent = this.ref(node.expression, env, analysis);
      return parent ? this.property(parent, node.name.text, analysis) : undefined;
    }
    if (ts.isElementAccessExpression(node)) {
      const parent = this.ref(node.expression, env, analysis);
      if (!parent) return undefined;
      if (parent.kind === "collection" && node.argumentExpression && ts.isNumericLiteral(node.argumentExpression)) {
        return { ...parent, kind: "record", envelope: false };
      }
      analysis.reason("Computed response property access is unresolved.");
      return undefined;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const parent = this.ref(node.expression.expression, env, analysis);
      if (parent?.kind === "transport" && node.expression.name.text === "json" && node.arguments.length === 0) {
        return { ...parent, kind: "promise", promiseKind: "record", envelope: true };
      }
    }
    return undefined;
  }

  bindResponse(name: ts.BindingName, ref: ResponseRef, env: Map<string, ResponseRef>, analysis: Analysis): void {
    if (ts.isIdentifier(name)) { env.set(name.text, ref); return; }
    for (const element of name.elements) {
      if (!ts.isBindingElement(element) || !element.name) continue;
      if (element.dotDotDotToken || element.initializer) {
        analysis.reason("Response rest/default destructuring is unsupported.");
        continue;
      }
      if (ts.isArrayBindingPattern(name)) {
        if (ref.kind !== "collection") analysis.reason("Unresolved response array destructuring.");
        else this.bindResponse(element.name, { ...ref, kind: "record", envelope: false }, env, analysis);
      } else {
        const property = element.propertyName ? this.propertyName(element.propertyName) :
          ts.isIdentifier(element.name) ? element.name.text : undefined;
        if (property === undefined || (element.propertyName && ts.isComputedPropertyName(element.propertyName))) {
          analysis.reason("Computed response destructuring is unresolved.");
        } else {
          const child = this.property(ref, property, analysis);
          if (child) this.bindResponse(element.name, child, env, analysis);
        }
      }
    }
  }

  responses(callback: Callback, ref: ResponseRef, analysis: Analysis, inherited = new Map<string, ResponseRef>()): void {
    const env = new Map(inherited);
    for (const parameter of callback.parameters) this.clearNames(parameter.name, env);
    const parameter = callback.parameters[0];
    if (parameter) this.bindResponse(parameter.name, ref, env, analysis);
    if (callback.body) this.responseTree(callback.body, env, analysis);
  }

  clearNames(name: ts.BindingName, env: Map<string, ResponseRef>): void {
    if (ts.isIdentifier(name)) env.delete(name.text);
    else for (const element of name.elements) {
      if (ts.isBindingElement(element) && element.name) this.clearNames(element.name, env);
    }
  }

  responseTree(node: ts.Node, env: Map<string, ResponseRef>, analysis: Analysis): void {
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      const local = new Map(env);
      for (const statement of node.statements) this.responseTree(statement, local, analysis);
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      const value = node.initializer ? this.ref(node.initializer, env, analysis) : undefined;
      this.clearNames(node.name, env);
      if (value) this.bindResponse(node.name, value, env, analysis);
      else if (node.initializer) this.responseTree(node.initializer, env, analysis);
      return;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      const local = new Map(env);
      for (const parameter of node.parameters) this.clearNames(parameter.name, local);
      if (node.body) this.responseTree(node.body, local, analysis);
      return;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      const parent = this.ref(node.expression.expression, env, analysis);
      if (parent && iterations.has(name)) {
        if (parent.kind !== "collection") analysis.reason("Response iteration is not over a known record collection.");
        const callback = this.callback(node.arguments[0], analysis);
        if (callback) this.responses(callback, { ...parent, kind: "record", envelope: false }, analysis, env);
        for (const argument of node.arguments.slice(1)) this.responseTree(argument, env, analysis);
        return;
      }
      if (parent?.kind === "promise" && name === "then") {
        const callback = this.callback(node.arguments[0], analysis);
        if (callback) this.responses(callback, { ...parent, kind: parent.promiseKind ?? "record" }, analysis, env);
        return;
      }
      if (parent?.kind === "transport" && name === "json" && node.arguments.length === 0) return;
      if (parent?.kind === "collection" || parent?.kind === "record" || parent?.kind === "promise") {
        analysis.reason("Unsupported response method or response object escape.");
        for (const argument of node.arguments) this.responseTree(argument, env, analysis);
        return;
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const value = this.ref(node, env, analysis);
      if (value) {
        if (value.kind === "record" || value.kind === "collection") analysis.reason("Response object use has no explicit property projection.");
        return;
      }
    }
    if (ts.isIdentifier(node)) {
      const value = env.get(node.text);
      if (value && ["record", "collection", "promise"].includes(value.kind)) analysis.reason("Response object escapes static property analysis.");
      return;
    }
    node.forEachChild(child => { this.responseTree(child, env, analysis); });
  }

  follow(node: ts.CallExpression, initial: ResponseRef, analysis: Analysis): void {
    let current: ts.Node = node;
    let ref = initial;
    while (ts.isPropertyAccessExpression(current.parent) && current.parent.expression === current &&
           current.parent.name.text === "then" && ts.isCallExpression(current.parent.parent)) {
      const then = current.parent.parent;
      const callback = this.callback(then.arguments[0], analysis);
      if (callback) {
        this.responses(callback, ref, analysis);
        const parameter = callback.parameters[0]?.name;
        const expressions: ts.Node[] = [];
        if (callback.body && ts.isBlock(callback.body)) {
          for (const statement of callback.body.statements) {
            if (ts.isReturnStatement(statement) && statement.expression) expressions.push(statement.expression);
          }
        } else if (callback.body) expressions.push(callback.body);
        const returnsJson = expressions.length > 0 && expressions.every(expression => {
          const value = unwrap(expression);
          return ts.isCallExpression(value) && value.arguments.length === 0 &&
            ts.isPropertyAccessExpression(value.expression) && value.expression.name.text === "json" &&
            ts.isIdentifier(value.expression.expression) && parameter && ts.isIdentifier(parameter) &&
            value.expression.expression.text === parameter.text;
        });
        if (ref.kind === "transport") {
          if (!returnsJson) analysis.reason("Fetch response chain does not statically return JSON.");
          ref = { ...ref, kind: "record", envelope: true };
        } else if (ts.isPropertyAccessExpression(then.parent) && then.parent.name.text === "then") {
          analysis.reason("Response callback projection into another promise callback is unsupported.");
        }
      }
      current = then;
    }
    const awaited = ts.isAwaitExpression(current.parent);
    if (awaited) current = current.parent;
    if (ts.isVariableDeclaration(current.parent) && current.parent.initializer === current) {
      const declaration = current.parent;
      const response: ResponseRef = awaited ? ref : { ...ref, kind: "promise", promiseKind: ref.kind === "transport" ? "transport" : "record" };
      const env = new Map<string, ResponseRef>();
      this.bindResponse(declaration.name, response, env, analysis);
      let container: ts.Node = declaration;
      while (!ts.isBlock(container) && !ts.isSourceFile(container) && container.parent) container = container.parent;
      if (ts.isBlock(container) || ts.isSourceFile(container)) {
        for (const statement of container.statements) {
          if (statement.getStart(this.sourceFile) > declaration.getStart(this.sourceFile)) this.responseTree(statement, env, analysis);
        }
      }
    } else if (ts.isReturnStatement(current.parent)) {
      analysis.reason("API response is returned outside supported callback analysis.");
    }
  }
}

function regions(source: string, file: string): { regions: Region[]; comments: Span[]; html: boolean } {
  const comments: Span[] = [];
  const scripts: Region[] = [];
  let scriptCount = 0;
  const expression = /<!--[\s\S]*?(?:-->|$)|<script\b[^>]*>([\s\S]*?)(?:<\/script\s*>|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(source))) {
    if (match[0].startsWith("<!--")) {
      comments.push({ start: match.index, end: match.index + match[0].length });
      continue;
    }
    scriptCount++;
    const opening = match[0].indexOf(">") + 1;
    const start = match.index + opening;
    const text = match[1]!;
    const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(match[0].slice(0, opening))?.[1];
    if (!type || /^(?:module|text\/(?:javascript|ecmascript|typescript)|application\/(?:javascript|ecmascript))$/i.test(type)) {
      scripts.push({
        start, end: start + text.length, text: source.slice(start, start + text.length),
        ...(!/<\/script\s*>$/i.test(match[0]) ? { problem: "Unclosed HTML script block." } : {}),
      });
    }
  }
  let masked = source;
  for (const comment of comments) {
    masked = masked.slice(0, comment.start) + masked.slice(comment.start, comment.end).replace(/[^\r\n]/g, " ") +
      masked.slice(comment.end);
  }
  const html = (!/\.(?:[cm]?[jt]sx?)$/i.test(file) && scriptCount > 0) ||
    /^\s*<(?:!doctype|html|head|body|script|a|div|span|form|button|input|link|meta)\b/i.test(masked) ||
    (/\.(?:html|liquid)$/i.test(file) && /^\s*<[a-z][\w:-]*(?=[\s/>])/i.test(masked));
  return { regions: html ? scripts : [{ start: 0, end: source.length, text: source }], comments: html ? comments : [], html };
}

export function scanText(file: string, source: string, tables: Table[]): CallSite[] {
  const incomplete = (reason: string): CallSite[] => [{
    id: `${file}:1:limit`, file, line: 1, sourceHash: createHash("sha256").update(source).digest("hex"),
    status: "UNRESOLVED", columns: {}, uses: [], responsePaths: [], reasons: [reason],
  }];
  if (Buffer.byteLength(source, "utf8") > 256 * 1024) {
    return incomplete("Source exceeds the 256 KiB safe per-file analysis limit; split it or review it outside PortalScope.");
  }
  try {
    return scanTextBounded(file, source, tables);
  } catch (error) {
    if (error instanceof RangeError && /call stack/i.test(error.message)) {
      return incomplete("Source nesting exceeds the scanner's safe analysis limit; simplify it or review it outside PortalScope.");
    }
    throw error;
  }
}

function scanTextBounded(file: string, source: string, tables: Table[]): CallSite[] {
  const sourceHash = createHash("sha256").update(source).digest("hex");
  const calls: { offset: number; call: CallSite }[] = [];
  const covered: Span[] = [];
  const extracted = regions(source, file);
  const ignored = [...extracted.comments];
  const lineStarts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\r") {
      if (source[index + 1] === "\n") index++;
      lineStarts.push(index + 1);
    } else if (source[index] === "\n") lineStarts.push(index + 1);
  }
  const makeCall = (offset: number): CallSite => {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lineStarts[middle]! <= offset) low = middle; else high = middle;
    }
    const line = low + 1;
    return {
      id: `${file}:${line}:${offset}`, file, line, sourceHash, status: "UNRESOLVED",
      columns: {}, uses: [], responsePaths: [], reasons: [], apiEvidence: "ambiguous",
    };
  };
  const gap = (offset: number, reason: string): void => {
    const call = makeCall(offset);
    delete call.apiEvidence;
    call.reasons.push(reason);
    calls.push({ offset, call });
  };
  if (/\.(?:jsx|tsx|vue|svelte|astro|mdx)$/i.test(file)) {
    gap(0, "Framework source semantics are not analyzed; review component, template and generated behavior.");
  }
  if (/(?:^|[\\/])[^\\/]*(?:\.min|\.bundle)\.[cm]?js$/i.test(file) ||
      /^\s*(?:\/[/*]|<!--)\s*(?:@generated\b|auto[- ]generated\b|generated file\b)/i.test(source)) {
    gap(0, "Generated or bundled source is not proof of original project coverage; review source/build linkage.");
  }
  parseScripts(extracted.regions, file, (region, sourceFile, syntax) => {
    const scanner = new ScriptScanner(region, sourceFile, covered);
    if (syntax || region.problem) {
      const call = makeCall(region.start);
      delete call.apiEvidence;
      call.reasons.push(region.problem ?? "Script syntax is not completely parseable.");
      calls.push({ offset: region.start, call });
    }
    scanner.walk(scanner.sourceFile, node => {
      if ((ts.isImportDeclaration(node) && node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) ||
          (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly)) {
        gap(region.start + node.getStart(scanner.sourceFile),
          "Module dependency is not linked to analyzed behavior; review imported or re-exported code.");
      }
      if (ts.isNewExpression(node) && memberPath(node.expression)?.join(".") === "XMLHttpRequest") {
        const offset = region.start + node.getStart(scanner.sourceFile);
        const call = makeCall(offset);
        call.reasons.push("XMLHttpRequest is not analyzed; review the request and response.");
        calls.push({ offset, call });
        return;
      }
      if (!ts.isCallExpression(node)) return;
      const kind = apiKind(node);
      const offset = region.start + node.getStart(scanner.sourceFile);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || memberPath(node.expression)?.join(".") === "require") {
        gap(offset, "Runtime module dependency is not linked to analyzed behavior; review loaded code.");
      }
      if (!kind) {
        const path = memberPath(node.expression)?.join(".") ?? "";
        const text = node.expression.getText(sourceFile);
        const sdk = /^\$pages\s*(?:\.\s*webAPI|\[\s*["']webAPI["']\s*\])/.test(text);
        const transport = /^(?:axios(?:\.(?:get|post|put|patch|delete|request))?|\$\.(?:get|post|getJSON)|jQuery\.(?:get|post|getJSON))$/.test(path);
        if (!sdk && !transport) return;
        const first = node.arguments[0];
        const call = makeCall(offset);
        call.apiEvidence = sdk || (first && scanner.hasApiRouteEvidence(first)) ? "explicit" : "ambiguous";
        call.reasons.push(sdk ? "Unsupported dynamic SDK operation." : "Unsupported HTTP transport requires review.");
        covered.push({ start: offset, end: region.start + node.end });
        calls.push({ offset, call });
        return;
      }
      const analysis = new Analysis(makeCall(offset), tables);
      if (syntax) analysis.reason("Script syntax is not completely parseable.");
      if (region.problem) analysis.reason(region.problem);
      if (scanner.request(node, kind, analysis)) calls.push({ offset, call: analysis.finish() });
    });
    const commentText = region.text.split("");
    scanner.walk(scanner.sourceFile, node => {
      if (!ts.isStringLiteralLikeNode(node) && !ts.isTemplateLiteralLikeNode(node) &&
          !ts.isRegularExpressionLiteral(node)) return;
      for (let index = node.getStart(scanner.sourceFile); index < node.end; index++) {
        if (commentText[index] !== "\r" && commentText[index] !== "\n") commentText[index] = " ";
      }
    });
    const tokens = ts.createScanner(false, ts.LanguageVariant.Standard, commentText.join(""));
    let token: ts.SyntaxKind;
    while ((token = tokens.scan()) !== ts.SyntaxKind.EndOfFile) {
      if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia ||
          token === ts.SyntaxKind.NonTextFileMarkerTrivia) {
        ignored.push({ start: region.start + tokens.getTokenStart(), end: region.start + tokens.getTokenEnd() });
      }
    }
  });
  if (extracted.html) {
    const tags = /<[a-z][\w:-]*\b(?:"[^"]*"|'[^']*'|[^'">])*?>/gi;
    let tag: RegExpExecArray | null;
    while ((tag = tags.exec(source))) {
      if (ignored.some(span => tag!.index >= span.start && tag!.index < span.end) ||
          extracted.regions.some(region => tag!.index >= region.start && tag!.index < region.end)) continue;
      if (/\son[a-z][\w-]*\s*=/i.test(tag[0])) gap(tag.index, "Inline HTML event handlers are not analyzed; inspect and include their behavior.");
    }
    const externalScripts = /<script\b[^>]*\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>/gi;
    let script: RegExpExecArray | null;
    while ((script = externalScripts.exec(source))) {
      const offset = script.index;
      if (ignored.some(span => offset >= span.start && offset < span.end)) continue;
      const call = makeCall(offset);
      delete call.apiEvidence;
      call.reasons.push("External script dependency is not linked to scanned source; review its coverage.");
      calls.push({ offset, call });
    }
  }
  const markers = /\/_api\/|\$pages\s*\.\s*webAPI\s*\.\s*[a-z_][a-z\d_]*/gi;
  let marker: RegExpExecArray | null;
  while ((marker = markers.exec(source))) {
    const offset = marker.index;
    if ([...ignored, ...covered].some(span => offset >= span.start && offset < span.end)) continue;
    const call = makeCall(offset);
    call.apiEvidence = "explicit";
    call.reasons.push(marker[0].startsWith("$pages") ? "Raw SDK reference outside a supported API call." :
      extracted.html ? "Raw /_api/ marker outside a supported script API call." :
        "Raw /_api/ marker outside a supported API call.");
    calls.push({ offset, call });
  }
  return calls.sort((left, right) => left.offset - right.offset).map(entry => entry.call);
}
