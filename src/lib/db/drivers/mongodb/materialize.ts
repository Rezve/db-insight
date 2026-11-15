import type { Document } from "mongodb";
import type { Value } from "@/lib/mongo-shell/ast";
import type { MongoLib } from "./state";

/**
 * Turns parsed shell values into the BSON values the driver sends. This is the
 * only place constructor names such as `ObjectId` acquire meaning; there is no
 * evaluation, only a fixed mapping.
 */

function fail(message: string): never {
  throw new Error(message);
}

function stringArg(name: string, args: Value[], index = 0): string | undefined {
  const arg = args[index];
  if (arg === undefined) return undefined;
  if (arg.t === "str") return arg.v;
  if (arg.t === "num") return arg.raw;
  return fail(`${name}() expects a string or number argument`);
}

function numberArg(name: string, args: Value[], index: number): number {
  const arg = args[index];
  if (!arg || arg.t !== "num" || !Number.isFinite(arg.v)) fail(`${name}() expects a number argument`);
  return (arg as { v: number }).v;
}

function construct(lib: MongoLib, name: string, args: Value[]): unknown {
  switch (name) {
    case "ObjectId": {
      const hex = stringArg(name, args);
      if (hex === undefined) return new lib.ObjectId();
      if (!/^[0-9a-fA-F]{24}$/.test(hex)) fail(`ObjectId("${hex}") is not a 24-character hex string`);
      return new lib.ObjectId(hex);
    }

    case "ISODate":
    case "Date": {
      const first = args[0];
      if (first === undefined) return new Date();
      const date = first.t === "num" ? new Date(first.v) : new Date(stringArg(name, args) ?? "");
      if (Number.isNaN(date.getTime())) fail(`${name}() could not parse the date`);
      return date;
    }

    case "NumberInt": {
      const text = stringArg(name, args) ?? "0";
      const n = Number(text);
      if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) {
        fail(`NumberInt(${text}) is not a 32-bit integer`);
      }
      return new lib.Int32(n);
    }

    case "NumberLong": {
      const text = stringArg(name, args) ?? "0";
      if (!/^[+-]?\d+$/.test(text)) fail(`NumberLong(${text}) is not an integer`);
      return lib.Long.fromString(text);
    }

    case "NumberDecimal": {
      const text = stringArg(name, args) ?? "0";
      try {
        return lib.Decimal128.fromString(text);
      } catch {
        return fail(`NumberDecimal("${text}") is not a valid decimal`);
      }
    }

    case "Double": {
      const n = Number(stringArg(name, args) ?? "0");
      if (Number.isNaN(n)) fail("Double() expects a number");
      return new lib.Double(n);
    }

    case "UUID": {
      const text = stringArg(name, args);
      if (text === undefined) return new lib.UUID();
      try {
        return new lib.UUID(text);
      } catch {
        return fail(`UUID("${text}") is not a valid UUID`);
      }
    }

    case "BinData": {
      const subType = numberArg(name, args, 0);
      const base64 = stringArg(name, args, 1) ?? "";
      return new lib.Binary(Buffer.from(base64, "base64"), subType);
    }

    case "Timestamp": {
      const first = args[0];
      if (first?.t === "obj") {
        const fields = Object.fromEntries(first.entries.map(([k, v]) => [k, v.t === "num" ? v.v : NaN]));
        if (!Number.isFinite(fields.t) || !Number.isFinite(fields.i)) fail("Timestamp({ t, i }) expects numbers");
        return new lib.Timestamp({ t: fields.t, i: fields.i });
      }
      return new lib.Timestamp({ t: numberArg(name, args, 0), i: numberArg(name, args, 1) });
    }

    case "MinKey":
      return new lib.MinKey();
    case "MaxKey":
      return new lib.MaxKey();

    case "RegExp": {
      const pattern = stringArg(name, args) ?? "";
      const flags = stringArg(name, args, 1) ?? "";
      return new lib.BSONRegExp(pattern, sortFlags(flags));
    }
  }
  return fail(`Unknown constructor ${name}()`);
}

/** BSON requires regex options in alphabetical order. */
function sortFlags(flags: string): string {
  // `g` is a JavaScript-only flag with no meaning to the server.
  return [...new Set(flags.replace(/g/g, ""))].sort().join("");
}

export function materialize(lib: MongoLib, value: Value): unknown {
  switch (value.t) {
    case "null":
      return null;
    case "bool":
    case "num":
    case "str":
      return value.v;
    case "regex":
      // Sent as a BSON regex rather than a JS RegExp so that server-only
      // options (`x`, `s`) are accepted and nothing is compiled locally.
      return new lib.BSONRegExp(value.pattern, sortFlags(value.flags));
    case "arr":
      return value.items.map((item) => materialize(lib, item));
    case "obj": {
      const out: Document = {};
      for (const [key, child] of value.entries) {
        // defineProperty, so a key named `__proto__` becomes an ordinary field
        // instead of replacing the object's prototype.
        Object.defineProperty(out, key, {
          value: materialize(lib, child),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    case "call":
      return construct(lib, value.name, value.args);
  }
}

/** Materialises an argument that must be a document (a filter, an update, …). */
export function materializeDocument(lib: MongoLib, value: Value | undefined, what: string): Document {
  if (value === undefined) return {};
  if (value.t !== "obj") fail(`${what} must be an object`);
  return materialize(lib, value) as Document;
}
