import { ShellSyntaxError } from "./ast";

export type TokenType = "punct" | "ident" | "string" | "number" | "regex" | "eof";

export interface Token {
  type: TokenType;
  /** Punctuation char, identifier, decoded string, number source text, or regex pattern. */
  value: string;
  /** Regex flags. */
  flags?: string;
  start: number;
  end: number;
}

export interface LexResult {
  tokens: Token[];
  /** The formatter rebuilds text from the tree and would drop comments. */
  hadComments: boolean;
}

/** Longest script accepted; a guard against pathological input, not a real limit. */
export const MAX_SCRIPT_LENGTH = 200_000;

const PUNCT = new Set([".", "(", ")", "{", "}", "[", "]", ",", ":", ";", "-", "+"]);

const isDigit = (c: string) => c >= "0" && c <= "9";
const isIdentStart = (c: string) => /[A-Za-z_$]/.test(c);
const isIdentPart = (c: string) => /[A-Za-z0-9_$]/.test(c);
const isHex = (c: string) => /[0-9a-fA-F]/.test(c);

const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
};

export function tokenize(text: string): LexResult {
  if (text.length > MAX_SCRIPT_LENGTH) {
    throw new ShellSyntaxError("Query is too long", text, 0);
  }

  const tokens: Token[] = [];
  let hadComments = false;
  let i = 0;
  const n = text.length;
  const fail = (message: string, at: number): never => {
    throw new ShellSyntaxError(message, text, at);
  };

  while (i < n) {
    const c = text[i];

    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v" || c === "\uFEFF") {
      i++;
      continue;
    }

    if (c === "/" && text[i + 1] === "/") {
      hadComments = true;
      while (i < n && text[i] !== "\n") i++;
      continue;
    }

    if (c === "/" && text[i + 1] === "*") {
      hadComments = true;
      const close = text.indexOf("*/", i + 2);
      if (close < 0) fail("Unterminated comment", i);
      i = close + 2;
      continue;
    }

    // There is no division operator in this grammar, so any other `/` opens a regex.
    if (c === "/") {
      const start = i;
      i++;
      let pattern = "";
      let inClass = false;
      for (;;) {
        if (i >= n || text[i] === "\n") fail("Unterminated regular expression", start);
        const ch = text[i];
        if (ch === "\\") {
          if (i + 1 >= n) fail("Unterminated regular expression", start);
          pattern += ch + text[i + 1];
          i += 2;
          continue;
        }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) break;
        pattern += ch;
        i++;
      }
      i++; // closing slash
      let flags = "";
      while (i < n && /[a-z]/i.test(text[i])) flags += text[i++];
      tokens.push({ type: "regex", value: pattern, flags, start, end: i });
      continue;
    }

    if (c === '"' || c === "'") {
      const start = i;
      const quote = c;
      i++;
      let value = "";
      for (;;) {
        if (i >= n) fail("Unterminated string", start);
        const ch = text[i];
        if (ch === quote) {
          i++;
          break;
        }
        if (ch === "\n") fail("Unterminated string", start);
        if (ch !== "\\") {
          value += ch;
          i++;
          continue;
        }
        const esc = text[i + 1];
        if (esc === undefined) fail("Unterminated string", start);
        if (esc === "\n") {
          i += 2; // line continuation
        } else if (esc === "\r" && text[i + 2] === "\n") {
          i += 3;
        } else if (esc === "x") {
          const hex = text.slice(i + 2, i + 4);
          if (hex.length !== 2 || !isHex(hex[0]) || !isHex(hex[1])) fail("Invalid \\x escape", i);
          value += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else if (esc === "u") {
          if (text[i + 2] === "{") {
            const close = text.indexOf("}", i + 3);
            const hex = close < 0 ? "" : text.slice(i + 3, close);
            const code = /^[0-9a-fA-F]{1,6}$/.test(hex) ? parseInt(hex, 16) : NaN;
            if (!(code <= 0x10ffff)) fail("Invalid \\u escape", i);
            value += String.fromCodePoint(code);
            i = close + 1;
          } else {
            const hex = text.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("Invalid \\u escape", i);
            value += String.fromCharCode(parseInt(hex, 16));
            i += 6;
          }
        } else {
          value += SIMPLE_ESCAPES[esc] ?? esc;
          i += 2;
        }
      }
      tokens.push({ type: "string", value, start, end: i });
      continue;
    }

    if (c === "`") fail("Template literals are not supported; use a quoted string", i);

    if (isDigit(c) || (c === "." && isDigit(text[i + 1] ?? ""))) {
      const start = i;
      if (c === "0" && (text[i + 1] === "x" || text[i + 1] === "X")) {
        i += 2;
        if (!isHex(text[i] ?? "")) fail("Invalid number", start);
        while (i < n && isHex(text[i])) i++;
      } else {
        while (i < n && isDigit(text[i])) i++;
        if (text[i] === ".") {
          i++;
          while (i < n && isDigit(text[i])) i++;
        }
        if (text[i] === "e" || text[i] === "E") {
          i++;
          if (text[i] === "+" || text[i] === "-") i++;
          if (!isDigit(text[i] ?? "")) fail("Invalid number", start);
          while (i < n && isDigit(text[i])) i++;
        }
      }
      if (i < n && isIdentPart(text[i])) fail("Invalid number", start);
      tokens.push({ type: "number", value: text.slice(start, i), start, end: i });
      continue;
    }

    if (isIdentStart(c)) {
      const start = i;
      while (i < n && isIdentPart(text[i])) i++;
      tokens.push({ type: "ident", value: text.slice(start, i), start, end: i });
      continue;
    }

    if (PUNCT.has(c)) {
      tokens.push({ type: "punct", value: c, start: i, end: i + 1 });
      i++;
      continue;
    }

    fail(
      `Unexpected character "${c}". Only literal values are allowed; operators and expressions are not`,
      i
    );
  }

  tokens.push({ type: "eof", value: "", start: n, end: n });
  return { tokens, hadComments };
}
