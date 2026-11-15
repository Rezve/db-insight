import type { IndexInfo } from "@/types/analysis";
import { collectionRef } from "@/lib/mongo-shell/print";
import { parseScript } from "@/lib/mongo-shell/parser";
import type { DdlBuilders } from "../../types";

/**
 * MongoDB has no table or column DDL: the only schema object a user manages is
 * an index. Builders for everything else throw, and the capability flags
 * (`columnDdl`, `foreignKeys`, `ddlPreview`, `indexMaintenance`) keep the UI
 * from ever calling them.
 *
 * Browser-safe: bundled for the client through `ddl-registry.ts`.
 */

function unsupported(what: string): never {
  throw new Error(`MongoDB does not support ${what}`);
}

const INDEX_STATEMENTS = new Set(["createIndex", "dropIndex"]);

export const mongoDdl: DdlBuilders = {
  formatDataType: (col) => col.dataType,

  isCollatableType: () => false,

  createTable: () => unsupported("CREATE TABLE scripts"),

  /** `createIndex` calls that would recreate the collection's secondary indexes. */
  indexes(_schema, collection, indexes: IndexInfo[]) {
    return indexes
      .filter((idx) => !idx.isPrimaryKey)
      .map((idx) => {
        const keys = [...idx.columns]
          .sort((a, b) => a.keyOrdinal - b.keyOrdinal)
          .map((c) => `${JSON.stringify(c.name)}: 1`)
          .join(", ");
        const options = [`name: ${JSON.stringify(idx.indexName)}`];
        if (idx.isUnique) options.push("unique: true");
        return `${collectionRef(collection)}.createIndex({ ${keys} }, { ${options.join(", ")} })`;
      })
      .join("\n");
  },

  missingIndex: () => unsupported("index suggestions"),
  alterColumn: () => unsupported("altering a field's type"),
  setDefault: () => unsupported("column defaults"),
  columnComment: () => unsupported("column comments"),

  dropIndex(_schema, collection, indexName) {
    return `${collectionRef(collection)}.dropIndex(${JSON.stringify(indexName)})`;
  },

  alterIndex: () => unsupported("disabling or rebuilding an index in place"),
  dropConstraint: () => unsupported("constraints"),
  renameColumn: () => unsupported("renaming a field through DDL"),

  allowedStatementPrefixes: [],

  /** The schema-change endpoint may only create or drop indexes. */
  isAllowedStatement(text) {
    try {
      const { statements } = parseScript(text);
      return (
        statements.length > 0 &&
        statements.every(
          (s) => s.collection !== null && INDEX_STATEMENTS.has(s.method) && s.modifiers.length === 0
        )
      );
    } catch {
      return false;
    }
  },
};
