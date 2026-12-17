import type { Document } from "mongodb";
import { parseValueText } from "@/lib/mongo-shell/parser";
import { splitTableRef } from "@/lib/table-ref";
import type { GridEditRequest, GridEditResult } from "../../types";
import { materialize } from "./materialize";
import { bsonTypeOf } from "./normalize";
import type { MongoLib, MongoPoolState } from "./state";

/**
 * In-place edits from the data grid.
 *
 * The grid only has text, and MongoDB will store whatever type it is given, so
 * a typed "42" must not silently turn a number field into a string. Each edit
 * therefore reads the document first and converts the text to the type the
 * field already holds, refusing text that does not fit.
 */

function reject(field: string, text: string, expected: string): never {
  throw new Error(`"${field}" holds ${expected}; "${text}" is not valid for it`);
}

function coerce(lib: MongoLib, field: string, text: string | null, existing: unknown): unknown {
  if (text === null) return null;

  switch (bsonTypeOf(existing)) {
    case "string":
      return text;

    case "int": {
      const n = Number(text);
      if (text.trim() === "" || !Number.isFinite(n)) reject(field, text, "a number");
      // A fraction typed into an integer field becomes a double, as in mongosh.
      return Number.isInteger(n) && Math.abs(n) <= 2147483647 ? new lib.Int32(n) : new lib.Double(n);
    }

    case "double": {
      const n = Number(text);
      if (text.trim() === "" || Number.isNaN(n)) reject(field, text, "a number");
      return new lib.Double(n);
    }

    case "long":
      if (!/^[+-]?\d+$/.test(text.trim())) reject(field, text, "a whole number");
      return lib.Long.fromString(text.trim());

    case "decimal":
      try {
        return lib.Decimal128.fromString(text.trim());
      } catch {
        return reject(field, text, "a decimal number");
      }

    case "bool": {
      const lower = text.trim().toLowerCase();
      if (lower === "true" || lower === "1") return true;
      if (lower === "false" || lower === "0") return false;
      return reject(field, text, "true or false");
    }

    case "date": {
      const date = new Date(text.trim());
      if (Number.isNaN(date.getTime())) reject(field, text, "a date");
      return date;
    }

    case "objectId":
      if (!/^[0-9a-fA-F]{24}$/.test(text.trim())) reject(field, text, "an ObjectId");
      return new lib.ObjectId(text.trim());

    case "uuid":
      try {
        return new lib.UUID(text.trim());
      } catch {
        return reject(field, text, "a UUID");
      }

    case "array":
    case "object": {
      const wantArray = Array.isArray(existing);
      let parsed: unknown;
      try {
        parsed = lib.BSON.EJSON.parse(text);
      } catch {
        return reject(field, text, wantArray ? "an array (JSON)" : "a document (JSON)");
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) !== wantArray) {
        reject(field, text, wantArray ? "an array (JSON)" : "a document (JSON)");
      }
      return parsed;
    }

    case "null":
      // Nothing to match: read the text as a literal (42, true, ObjectId("…"),
      // { a: 1 }) and fall back to a plain string.
      try {
        return materialize(lib, parseValueText(text));
      } catch {
        return text;
      }
  }

  throw new Error(`"${field}" holds a ${bsonTypeOf(existing)} value, which cannot be edited in place`);
}

/** Applies each edit with `$set` on the document's `_id`. */
export async function applyGridEdits(s: MongoPoolState, request: GridEditRequest): Promise<GridEditResult> {
  const [database, name] = splitTableRef(request.table);
  if (database !== s.database || !name) throw new Error("Invalid collection");
  const collection = s.db.collection(name);
  const lib = s.lib;

  let matched = 0;
  const saved: GridEditResult["saved"] = [];
  for (const update of request.updates) {
    const fields = Object.keys(update.set);
    if (fields.length === 0) {
      saved.push({});
      continue;
    }

    for (const field of fields) {
      if (field === "_id") throw new Error("_id cannot be changed");
      // `$set` would read a dot as a path and a leading `$` as an operator.
      if (field.includes(".") || field.startsWith("$")) {
        throw new Error(`Field "${field}" cannot be edited in place`);
      }
    }

    let id: unknown;
    try {
      id = lib.BSON.EJSON.parse(update.key, { relaxed: false });
    } catch {
      throw new Error("Invalid row key");
    }

    const filter = { _id: id } as Document;
    // Raw BSON types, so an int field is told apart from a double.
    const current = await collection.findOne(filter, {
      projection: Object.fromEntries(fields.map((f) => [f, 1])),
      promoteValues: false,
    });
    if (!current) throw new Error("The document no longer exists");

    const changes: Document = {};
    for (const field of fields) {
      changes[field] = coerce(lib, field, update.set[field], current[field]);
    }

    const res = await collection.updateOne(filter, { $set: changes });
    matched += res.matchedCount;
    saved.push(lib.BSON.EJSON.serialize(changes, { relaxed: false }));
  }
  return { matched, saved };
}
