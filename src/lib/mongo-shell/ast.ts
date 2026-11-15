/**
 * Syntax tree for the subset of mongosh syntax the app accepts.
 *
 * Nothing in this folder imports the `mongodb` package or evaluates
 * JavaScript: the text is parsed into data, and only an allowlisted set of
 * methods and BSON constructors exists. That keeps the parser usable in the
 * browser (editor diagnostics, formatting) and makes the read-only guard a
 * check over a tree rather than over text.
 */

export type Value =
  | { t: "null" }
  | { t: "bool"; v: boolean }
  /** `raw` keeps the source spelling (`1.0`, `0x10`) for the formatter. */
  | { t: "num"; v: number; raw: string }
  | { t: "str"; v: string }
  | { t: "regex"; pattern: string; flags: string }
  | { t: "arr"; items: Value[] }
  /** Entries, not a map: duplicate and `__proto__` keys stay plain data. */
  | { t: "obj"; entries: [key: string, value: Value][] }
  /** A BSON constructor such as `ObjectId("…")` or `ISODate("…")`. */
  | { t: "call"; name: string; args: Value[] };

export interface Call {
  name: string;
  args: Value[];
}

export interface Statement {
  /** Null for database-level calls such as `db.stats()`. */
  collection: string | null;
  method: string;
  args: Value[];
  /** Chained calls after the method: `.sort(…).limit(…)`. */
  modifiers: Call[];
  /** Verbosity, when written as `db.c.explain("executionStats").find(…)`. */
  explain?: string;
  /** Offsets into the source text. */
  start: number;
  end: number;
  /** 1-based line of `start`. */
  startLine: number;
}

export class ShellSyntaxError extends Error {
  offset: number;
  line: number;
  column: number;
  /** Same field name the SQL drivers use, so `/api/query` reports it uniformly. */
  lineNumber: number;

  constructor(message: string, text: string, offset: number) {
    const { line, column } = positionOf(text, offset);
    super(`${message} (line ${line}, column ${column})`);
    this.name = "ShellSyntaxError";
    this.offset = offset;
    this.line = line;
    this.column = column;
    this.lineNumber = line;
  }
}

export function positionOf(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lastBreak = -1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastBreak = i;
    }
  }
  return { line, column: end - lastBreak };
}

/** BSON constructors accepted as values. Anything else that looks like a call is rejected. */
export const CONSTRUCTORS = [
  "ObjectId",
  "ISODate",
  "Date",
  "NumberInt",
  "NumberLong",
  "NumberDecimal",
  "Double",
  "UUID",
  "BinData",
  "Timestamp",
  "MinKey",
  "MaxKey",
  "RegExp",
] as const;

const CONSTRUCTOR_SET: ReadonlySet<string> = new Set(CONSTRUCTORS);
export const isConstructor = (name: string) => CONSTRUCTOR_SET.has(name);

/** True when `name` can be written bare, as an object key or `db.<name>` segment. */
export const isIdentifier = (name: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
