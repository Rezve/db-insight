import type { Statement, Value } from "./ast";
import {
  COLLECTION_METHODS,
  CURSOR_MODIFIERS,
  DATABASE_METHODS,
  FORBIDDEN_OPERATORS,
  READ_ONLY_STAGES,
} from "./methods";
import { parseScript } from "./parser";

/**
 * Read-only check for queries from untrusted callers (the MCP server).
 *
 * MongoDB has no read-only transaction mode to fall back on, so this is the
 * only write protection. It fails closed: one statement, a read method from an
 * allowlist, aggregation stages from an allowlist, and no operator that runs
 * server-side JavaScript anywhere in the arguments.
 */
export class ShellReadOnlyError extends Error {}

const MAX_LENGTH = 20_000;

function reject(message: string): never {
  throw new ShellReadOnlyError(message);
}

/** Rejects operators that write or execute JavaScript, wherever they appear. */
function scanOperators(value: Value): void {
  if (value.t === "arr") {
    value.items.forEach(scanOperators);
  } else if (value.t === "obj") {
    for (const [key, child] of value.entries) {
      if (FORBIDDEN_OPERATORS.has(key)) reject(`${key} is not allowed in read-only queries.`);
      scanOperators(child);
    }
  } else if (value.t === "call") {
    value.args.forEach(scanOperators);
  }
}

function checkPipeline(pipeline: Value | undefined, where: string): void {
  if (!pipeline || pipeline.t !== "arr") reject(`${where} must be an array of stages.`);
  for (const stage of (pipeline as { t: "arr"; items: Value[] }).items) {
    if (stage.t !== "obj" || stage.entries.length !== 1) {
      reject("Each aggregation stage must be an object with exactly one stage operator.");
    }
    const [name, body] = (stage as { t: "obj"; entries: [string, Value][] }).entries[0];
    if (!READ_ONLY_STAGES.has(name)) {
      reject(`Aggregation stage ${name} is not allowed in read-only queries.`);
    }

    // Stages that embed further pipelines get the same treatment.
    if (body.t === "obj") {
      if (name === "$lookup" || name === "$unionWith") {
        const nested = body.entries.find(([k]) => k === "pipeline");
        if (nested) checkPipeline(nested[1], `${name}.pipeline`);
      } else if (name === "$facet") {
        for (const [facet, sub] of body.entries) checkPipeline(sub, `$facet.${facet}`);
      }
    }
  }
}

export function assertStatementReadOnly(statement: Statement): void {
  const { collection, method } = statement;
  const info = collection === null ? DATABASE_METHODS[method] : COLLECTION_METHODS[method];

  if (!info) reject(`Unknown method ${method}().`);
  if (info.kind !== "read") reject(`${method}() is not allowed: only read-only queries can be run.`);

  for (const modifier of statement.modifiers) {
    if (!(modifier.name in CURSOR_MODIFIERS)) reject(`Unknown method ${modifier.name}().`);
    modifier.args.forEach(scanOperators);
  }

  statement.args.forEach(scanOperators);
  if (method === "aggregate") checkPipeline(statement.args[0], "aggregate()");
}

/** Throws `ShellReadOnlyError` unless `text` is a single read-only statement. */
export function assertReadOnlyShell(text: string): void {
  if (typeof text !== "string" || !text.trim()) reject("Empty query.");
  if (text.length > MAX_LENGTH) reject("Query is too long (max 20,000 characters).");

  let statements: Statement[];
  try {
    statements = parseScript(text).statements;
  } catch (err) {
    return reject(err instanceof Error ? err.message : "Could not parse the query.");
  }

  if (statements.length === 0) reject("Empty query.");
  if (statements.length > 1) reject("Only a single statement is allowed.");
  assertStatementReadOnly(statements[0]);
}
