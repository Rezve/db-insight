import { isIdentifier, type Statement, type Value } from "./ast";

const LINE_WIDTH = 80;
const INDENT = "  ";

function printKey(key: string): string {
  return isIdentifier(key) ? key : JSON.stringify(key);
}

function inline(value: Value): string {
  switch (value.t) {
    case "null":
      return "null";
    case "bool":
      return String(value.v);
    case "num":
      return value.raw;
    case "str":
      return JSON.stringify(value.v);
    case "regex":
      return `/${value.pattern}/${value.flags}`;
    case "call":
      return `${value.name}(${value.args.map(inline).join(", ")})`;
    case "arr":
      return value.items.length === 0 ? "[]" : `[${value.items.map(inline).join(", ")}]`;
    case "obj":
      return value.entries.length === 0
        ? "{}"
        : `{ ${value.entries.map(([k, v]) => `${printKey(k)}: ${inline(v)}`).join(", ")} }`;
  }
}

/**
 * Prints `value` on one line when it fits in what remains of the current line,
 * otherwise breaks objects and arrays one entry per line.
 */
function pretty(value: Value, indent: string, used: number): string {
  const flat = inline(value);
  if (used + flat.length <= LINE_WIDTH) return flat;

  if (value.t === "obj" && value.entries.length > 0) {
    const inner = indent + INDENT;
    const lines = value.entries.map(([k, v]) => {
      const key = `${printKey(k)}: `;
      return inner + key + pretty(v, inner, inner.length + key.length);
    });
    return `{\n${lines.join(",\n")}\n${indent}}`;
  }

  if (value.t === "arr" && value.items.length > 0) {
    const inner = indent + INDENT;
    const lines = value.items.map((v) => inner + pretty(v, inner, inner.length));
    return `[\n${lines.join(",\n")}\n${indent}]`;
  }

  return flat;
}

/** `db.orders`, or `db.getCollection("my-coll")` when the name is not a plain path. */
export function collectionRef(name: string): string {
  return name.split(".").every(isIdentifier) ? `db.${name}` : `db.getCollection(${JSON.stringify(name)})`;
}

function printArgs(args: Value[], used: number): string {
  const flat = args.map(inline).join(", ");
  if (used + flat.length + 1 <= LINE_WIDTH) return `(${flat})`;
  // Long arguments keep the call on its opening line and break inside each value.
  // Later arguments start after a closing bracket, so they have a nearly full line.
  return `(${args.map((a, i) => pretty(a, "", i === 0 ? used + 1 : INDENT.length)).join(", ")})`;
}

export function printStatement(statement: Statement): string {
  let out = statement.collection === null ? "db" : collectionRef(statement.collection);
  if (statement.explain) {
    out += statement.explain === "queryPlanner" ? ".explain()" : `.explain(${JSON.stringify(statement.explain)})`;
  }
  out += `.${statement.method}`;
  out += printArgs(statement.args, out.length);
  for (const modifier of statement.modifiers) {
    const lastLine = out.slice(out.lastIndexOf("\n") + 1);
    out += `.${modifier.name}`;
    out += printArgs(modifier.args, lastLine.length + modifier.name.length + 1);
  }
  return out;
}

export function printScript(statements: Statement[]): string {
  return statements.map(printStatement).join("\n\n");
}

/** Prints a single value on one line, for round-tripping literals. */
export function printValue(value: Value): string {
  return inline(value);
}
