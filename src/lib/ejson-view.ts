/**
 * Turns canonical Extended JSON, as `/api/query` sends MongoDB documents, into
 * something that can be drawn line by line. Pure and browser-safe: it does not
 * import the `mongodb` package.
 */

export type EjsonDocument = Record<string, unknown>;

export type ValueKind =
  | "object"
  | "array"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "date"
  | "objectId"
  | "other";

export interface ScalarView {
  kind: Exclude<ValueKind, "object" | "array">;
  /** BSON type as people know it, e.g. `Int32`. */
  type: string;
  /** Shell syntax, e.g. `ObjectId("…")`. Strings are quoted and escaped. */
  text: string;
}

export interface ContainerView {
  kind: "object" | "array";
  type: string;
  entries: [key: string, value: unknown][];
}

export type ValueView = ScalarView | ContainerView;

export const isContainer = (view: ValueView): view is ContainerView =>
  view.kind === "object" || view.kind === "array";

const quote = (text: string) => JSON.stringify(text);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function dateText(ms: number): string {
  const date = new Date(ms);
  // BSON dates cover a wider range than JavaScript's.
  return Number.isNaN(date.getTime()) ? `Date(${ms})` : `ISODate("${date.toISOString()}")`;
}

function binaryView(base64: string, subTypeHex: string): ScalarView {
  const subType = parseInt(subTypeHex, 16);
  if (subType === 4) {
    const hex = Array.from(atob(base64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    if (hex.length === 32) {
      const uuid = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
      return { kind: "other", type: "UUID", text: `UUID("${uuid}")` };
    }
  }
  return { kind: "other", type: "Binary", text: `BinData(${subType}, "${base64}")` };
}

function regexView(pattern: string, options: string): ScalarView {
  // A pattern that cannot sit between slashes as it is uses the constructor.
  const literal = pattern !== "" && !/[/\r\n]/.test(pattern);
  return {
    kind: "other",
    type: "Regex",
    text: literal ? `/${pattern}/${options}` : `RegExp(${quote(pattern)}, ${quote(options)})`,
  };
}

/**
 * Recognises the wrapper objects Extended JSON uses for BSON types. The shape
 * must match exactly, so ordinary documents with `$` fields stay documents.
 */
function unwrap(value: Record<string, unknown>): ScalarView | null {
  const keys = Object.keys(value);
  if (keys.length === 2 && typeof value.$code === "string" && isRecord(value.$scope)) {
    return { kind: "other", type: "Code", text: `Code(${quote(value.$code)})` };
  }
  if (keys.length !== 1 || !keys[0].startsWith("$")) return null;
  const inner = value[keys[0]];

  if (typeof inner === "string") {
    switch (keys[0]) {
      case "$oid":
        return { kind: "objectId", type: "ObjectId", text: `ObjectId("${inner}")` };
      case "$numberInt":
        return { kind: "number", type: "Int32", text: inner };
      case "$numberDouble":
        return { kind: "number", type: "Double", text: inner };
      case "$numberLong":
        return { kind: "number", type: "Int64", text: `NumberLong("${inner}")` };
      case "$numberDecimal":
        return { kind: "number", type: "Decimal128", text: `NumberDecimal("${inner}")` };
      case "$symbol":
        return { kind: "string", type: "Symbol", text: quote(inner) };
      case "$code":
        return { kind: "other", type: "Code", text: `Code(${quote(inner)})` };
    }
    return null;
  }

  if (inner === 1 && keys[0] === "$minKey") return { kind: "other", type: "MinKey", text: "MinKey()" };
  if (inner === 1 && keys[0] === "$maxKey") return { kind: "other", type: "MaxKey", text: "MaxKey()" };
  if (!isRecord(inner)) return null;

  switch (keys[0]) {
    case "$date":
      if (typeof inner.$numberLong !== "string") return null;
      return { kind: "date", type: "Date", text: dateText(Number(inner.$numberLong)) };
    case "$binary":
      if (typeof inner.base64 !== "string" || typeof inner.subType !== "string") return null;
      return binaryView(inner.base64, inner.subType);
    case "$regularExpression":
      if (typeof inner.pattern !== "string" || typeof inner.options !== "string") return null;
      return regexView(inner.pattern, inner.options);
    case "$timestamp":
      if (typeof inner.t !== "number" || typeof inner.i !== "number") return null;
      return { kind: "other", type: "Timestamp", text: `Timestamp({ t: ${inner.t}, i: ${inner.i} })` };
  }
  return null;
}

export function describe(value: unknown): ValueView {
  if (value === null || value === undefined) return { kind: "null", type: "Null", text: "null" };
  if (typeof value === "string") return { kind: "string", type: "String", text: quote(value) };
  if (typeof value === "boolean") return { kind: "boolean", type: "Boolean", text: String(value) };
  if (Array.isArray(value)) {
    return { kind: "array", type: "Array", entries: value.map((item, i) => [String(i), item]) };
  }
  if (isRecord(value)) {
    return unwrap(value) ?? { kind: "object", type: "Object", entries: Object.entries(value) };
  }
  return { kind: "number", type: "Number", text: String(value) };
}

/** `{ 3 fields }` / `[ 1 item ]`, shown in place of folded contents. */
export function summarize(view: ContainerView): string {
  const n = view.entries.length;
  if (view.kind === "array") return n === 0 ? "[]" : `[ ${n} item${n === 1 ? "" : "s"} ]`;
  return n === 0 ? "{}" : `{ ${n} field${n === 1 ? "" : "s"} }`;
}

/** Shell-syntax text of a value, indented; the query editor can parse it back. */
export function toShellText(value: unknown, indent = 0): string {
  const view = describe(value);
  if (!isContainer(view)) return view.text;
  const [open, close] = view.kind === "array" ? ["[", "]"] : ["{", "}"];
  if (view.entries.length === 0) return open + close;
  const pad = "  ".repeat(indent + 1);
  const lines = view.entries.map(
    ([key, child]) =>
      pad + (view.kind === "array" ? "" : `${quote(key)}: `) + toShellText(child, indent + 1)
  );
  return `${open}\n${lines.join(",\n")}\n${"  ".repeat(indent)}${close}`;
}

export interface ViewLine {
  /** Position in the result: document index, then child indexes. */
  id: string;
  docIndex: number;
  depth: number;
  /** Field name or array index; null for the document itself. */
  key: string | null;
  inArray: boolean;
  /** Undefined for a document that was too large to send. */
  view?: ValueView;
  value: unknown;
  /** Set when the line can be folded. */
  open?: boolean;
  /** The closing bracket of an open container (JSON view only). */
  closing?: boolean;
  /** Another sibling follows, so JSON needs a comma. */
  comma: boolean;
}

/** The lines currently visible, skipping everything inside a folded container. */
export function flatten(
  documents: (EjsonDocument | null)[],
  isOpen: (id: string, depth: number) => boolean,
  withClosing: boolean
): ViewLine[] {
  const lines: ViewLine[] = [];

  function visit(
    value: unknown,
    id: string,
    docIndex: number,
    depth: number,
    key: string | null,
    inArray: boolean,
    comma: boolean
  ) {
    const view = describe(value);
    const line: ViewLine = { id, docIndex, depth, key, inArray, view, value, comma };
    lines.push(line);
    if (!isContainer(view) || view.entries.length === 0) return;

    line.open = isOpen(id, depth);
    if (!line.open) return;
    const last = view.entries.length - 1;
    view.entries.forEach(([childKey, child], i) =>
      visit(child, `${id}/${i}`, docIndex, depth + 1, childKey, view.kind === "array", i < last)
    );
    if (withClosing) {
      lines.push({ id: `${id}/end`, docIndex, depth, key: null, inArray, view, value, closing: true, comma });
    }
  }

  documents.forEach((doc, i) => {
    if (doc === null) {
      lines.push({ id: String(i), docIndex: i, depth: 0, key: null, inArray: false, value: null, comma: false });
    } else {
      visit(doc, String(i), i, 0, null, false, false);
    }
  });
  return lines;
}
