import type { IRange, languages } from "monaco-editor";
import { CONSTRUCTORS, ShellSyntaxError, isIdentifier } from "./ast";
import {
  COLLECTION_METHODS,
  CURSOR_MODIFIERS,
  DATABASE_METHODS,
  GROUP_OPERATORS,
  QUERY_OPERATORS,
  READ_ONLY_STAGES,
  UPDATE_OPERATORS,
} from "./methods";
import { parseScript } from "./parser";

/**
 * Monaco support for the mongosh subset: colouring, bracket handling and
 * autocomplete. A custom language rather than Monaco's JavaScript mode, which
 * would bring a type-checking worker that flags things this grammar accepts
 * and suggests things it rejects.
 */

type Monaco = typeof import("monaco-editor");

export const MONGO_LANGUAGE_ID = "mongosh";

/** What autocomplete needs to know about the connected database. */
export interface ShellSchema {
  collections: { name: string; fields: { name: string; dataType: string }[] }[];
}

// The provider is registered once per Monaco instance but must see the schema
// of whichever editor is mounted now, so it reads through this getter.
let getSchema: () => ShellSchema | null = () => null;

export function setShellSchemaSource(source: () => ShellSchema | null): void {
  getSchema = source;
}

const WRITE_STAGES = ["$out", "$merge"];

/** Finds the collection and method of the call the cursor sits inside. */
function enclosingCall(textBefore: string): { collection: string; method: string } | null {
  const pattern =
    /\bdb(?:\.getCollection\(\s*(["'])(.*?)\1\s*\)|\[\s*(["'])(.*?)\3\s*\]|\.([A-Za-z_$][\w$.]*?))\.([A-Za-z_$][\w$]*)\s*\(/g;
  let match: RegExpExecArray | null;
  let last: { collection: string; method: string } | null = null;
  while ((match = pattern.exec(textBefore)) !== null) {
    last = { collection: match[2] ?? match[4] ?? match[5], method: match[6] };
  }
  return last;
}

export function registerMongoLanguage(monaco: Monaco): void {
  if (monaco.languages.getLanguages().some((l) => l.id === MONGO_LANGUAGE_ID)) return;

  monaco.languages.register({ id: MONGO_LANGUAGE_ID });

  monaco.languages.setLanguageConfiguration(MONGO_LANGUAGE_ID, {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"', notIn: ["string"] },
      { open: "'", close: "'", notIn: ["string"] },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
    // `$` belongs to the word, so operators such as `$match` complete as a unit.
    wordPattern: /[A-Za-z_$][\w$]*/,
  });

  monaco.languages.setMonarchTokensProvider(MONGO_LANGUAGE_ID, {
    constructors: [...CONSTRUCTORS],
    literals: ["true", "false", "null", "Infinity", "NaN"],
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/"/, "string", "@dstring"],
        [/'/, "string", "@sstring"],
        [/\$[A-Za-z_][\w]*/, "keyword"],
        [/\bdb\b/, "variable.predefined"],
        [/\bnew\b/, "keyword"],
        // A name directly before "(" is a method or constructor call.
        [
          /[A-Za-z_][\w]*(?=\s*\()/,
          { cases: { "@constructors": "type", "@default": "predefined" } },
        ],
        [/[A-Za-z_][\w]*/, { cases: { "@literals": "keyword", "@default": "identifier" } }],
        [/0[xX][0-9a-fA-F]+/, "number"],
        [/-?\d*\.?\d+([eE][+-]?\d+)?/, "number"],
        [/[{}()[\]]/, "@brackets"],
        [/[,:;.]/, "delimiter"],
      ],
      comment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],
      dstring: [
        [/[^\\"]+/, "string"],
        [/\\./, "string.escape"],
        [/"/, "string", "@pop"],
      ],
      sstring: [
        [/[^\\']+/, "string"],
        [/\\./, "string.escape"],
        [/'/, "string", "@pop"],
      ],
    },
  } as languages.IMonarchLanguage);

  monaco.languages.registerCompletionItemProvider(MONGO_LANGUAGE_ID, {
    triggerCharacters: [".", "$", "{", ",", '"', "'"],
    provideCompletionItems(model, position) {
      const textBefore = model.getValueInRange({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });

      // Nothing useful to offer inside a line comment.
      const line = textBefore.slice(textBefore.lastIndexOf("\n") + 1);
      if (/^\s*\/\//.test(line)) return { suggestions: [] };

      const word = model.getWordUntilPosition(position);
      const range: IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const Kind = monaco.languages.CompletionItemKind;
      const asSnippet = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
      const suggestions: languages.CompletionItem[] = [];
      const schema = getSchema();

      const pushMethods = (methods: Record<string, { signature: string; doc: string }>, sort: string) => {
        for (const [name, info] of Object.entries(methods)) {
          suggestions.push({
            label: name,
            kind: Kind.Method,
            insertText: `${name}($0)`,
            insertTextRules: asSnippet,
            detail: info.signature,
            documentation: info.doc,
            sortText: `${sort}${name}`,
            range,
          });
        }
      };

      // 1. After a closing parenthesis: cursor modifiers such as .sort() / .limit().
      if (/\)\s*\.[\w$]*$/.test(textBefore) && !/\bgetCollection\([^)]*\)\s*\.[\w$]*$/.test(textBefore)) {
        for (const [name, signature] of Object.entries(CURSOR_MODIFIERS)) {
          suggestions.push({
            label: name,
            kind: Kind.Method,
            insertText: `${name}($0)`,
            insertTextRules: asSnippet,
            detail: signature,
            sortText: `10${name}`,
            range,
          });
        }
        return { suggestions };
      }

      // 2. After db.getCollection("x"). or db["x"]. : collection methods.
      if (/\bdb(?:\.getCollection\(\s*(["']).*?\1\s*\)|\[\s*(["']).*?\2\s*\])\s*\.[\w$]*$/.test(textBefore)) {
        pushMethods(COLLECTION_METHODS, "10");
        return { suggestions };
      }

      // 3. After "db." : collections, then methods once a collection is named.
      const path = /\bdb\.([\w$.]*)$/.exec(textBefore);
      if (path) {
        const typed = path[1];
        const lastDot = typed.lastIndexOf(".");
        const head = lastDot >= 0 ? typed.slice(0, lastDot) : "";

        if (head) {
          pushMethods(COLLECTION_METHODS, "10");
          // Collections whose own name continues the dotted path, e.g. audit.events.
          for (const c of schema?.collections ?? []) {
            if (c.name.startsWith(`${head}.`)) {
              const rest = c.name.slice(head.length + 1);
              if (rest.split(".").every(isIdentifier)) {
                suggestions.push({
                  label: rest,
                  kind: Kind.Class,
                  insertText: rest,
                  detail: `Collection ${c.name}`,
                  sortText: `00${rest}`,
                  range,
                });
              }
            }
          }
          return { suggestions };
        }

        for (const c of schema?.collections ?? []) {
          const plain = c.name.split(".").every(isIdentifier);
          suggestions.push({
            label: c.name,
            kind: Kind.Class,
            // Names that are not identifiers cannot follow "db." directly.
            insertText: plain ? c.name : `getCollection(${JSON.stringify(c.name)})`,
            detail: `Collection · ${c.fields.length} fields (sampled)`,
            sortText: `00${c.name}`,
            range,
          });
        }
        pushMethods(DATABASE_METHODS, "20");
        suggestions.push({
          label: "getCollection",
          kind: Kind.Method,
          insertText: 'getCollection("$0")',
          insertTextRules: asSnippet,
          detail: 'getCollection("name")',
          documentation: "A collection whose name is not a plain identifier.",
          sortText: "20getCollection",
          range,
        });
        return { suggestions };
      }

      // 4. Start of a statement.
      if (/(^|[;\n])\s*[\w$]*$/.test(textBefore) && !enclosingOpen(textBefore)) {
        suggestions.push({
          label: "db",
          kind: Kind.Variable,
          insertText: "db.",
          detail: "The connected database",
          sortText: "00db",
          range,
          command: { id: "editor.action.triggerSuggest", title: "Suggest" },
        });
        return { suggestions };
      }

      // 5. Inside the arguments of a call: fields, operators, stages, constructors.
      const call = enclosingCall(textBefore);
      const charBeforeWord = textBefore.slice(0, textBefore.length - word.word.length).slice(-1);
      const inQuotes = charBeforeWord === '"' || charBeforeWord === "'";
      const afterDollar = word.word.startsWith("$");

      if (call && !afterDollar) {
        const collection = schema?.collections.find((c) => c.name === call.collection);
        for (const field of collection?.fields ?? []) {
          suggestions.push({
            label: field.name,
            kind: Kind.Field,
            // A dotted path must be quoted to be a valid key.
            insertText: inQuotes || isIdentifier(field.name) ? field.name : JSON.stringify(field.name),
            detail: `${field.dataType} · ${call.collection} (sampled)`,
            sortText: `00${field.name}`,
            range,
          });
        }
      }

      if (!inQuotes) {
        const operators = new Set<string>(QUERY_OPERATORS);
        if (call?.method.startsWith("update")) UPDATE_OPERATORS.forEach((o) => operators.add(o));
        if (call?.method === "aggregate") {
          READ_ONLY_STAGES.forEach((s) => operators.add(s));
          WRITE_STAGES.forEach((s) => operators.add(s));
          GROUP_OPERATORS.forEach((o) => operators.add(o));
        }
        for (const op of operators) {
          suggestions.push({
            label: op,
            kind: Kind.Operator,
            insertText: op,
            sortText: `${afterDollar ? "00" : "40"}${op}`,
            range,
          });
        }

        if (!afterDollar) {
          const snippets: Record<string, string> = {
            ObjectId: 'ObjectId("$0")',
            ISODate: 'ISODate("$0")',
            NumberLong: 'NumberLong("$0")',
            NumberDecimal: 'NumberDecimal("$0")',
            NumberInt: "NumberInt($0)",
            UUID: 'UUID("$0")',
          };
          for (const [name, insertText] of Object.entries(snippets)) {
            suggestions.push({
              label: name,
              kind: Kind.Constructor,
              insertText,
              insertTextRules: asSnippet,
              detail: insertText.replace("$0", "…"),
              sortText: `30${name}`,
              range,
            });
          }
          for (const literal of ["true", "false", "null"]) {
            suggestions.push({ label: literal, kind: Kind.Keyword, insertText: literal, sortText: `35${literal}`, range });
          }
        }
      }

      return { suggestions };
    },
  });
}

/** True when the cursor is inside an unclosed bracket, i.e. not at statement level. */
function enclosingOpen(textBefore: string): boolean {
  let depth = 0;
  for (const ch of textBefore) {
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") depth--;
  }
  return depth > 0;
}

export interface ShellDiagnostic {
  message: string;
  /** Offsets into the text. */
  start: number;
  end: number;
}

/** The first syntax error in `text`, if any, for editor markers. */
export function shellDiagnostics(text: string): ShellDiagnostic[] {
  if (!text.trim()) return [];
  try {
    parseScript(text);
    return [];
  } catch (err) {
    if (!(err instanceof ShellSyntaxError)) return [];
    const start = Math.min(err.offset, Math.max(0, text.length - 1));
    // Mark to the end of the token-ish run so the squiggle is visible.
    let end = start + 1;
    while (end < text.length && /[\w$]/.test(text[end])) end++;
    return [{ message: err.message, start, end }];
  }
}
