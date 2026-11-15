import {
  CONSTRUCTORS,
  ShellSyntaxError,
  isConstructor,
  positionOf,
  type Call,
  type Statement,
  type Value,
} from "./ast";
import { tokenize, type Token } from "./lexer";

const MAX_DEPTH = 100;

export interface ParsedScript {
  statements: Statement[];
  hadComments: boolean;
}

class Parser {
  private pos = 0;

  constructor(
    private readonly text: string,
    private readonly tokens: Token[]
  ) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== "eof") this.pos++;
    return token;
  }

  private isPunct(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "punct" && token.value === value;
  }

  private fail(message: string, token: Token = this.peek()): never {
    throw new ShellSyntaxError(message, this.text, token.start);
  }

  private describe(token: Token): string {
    if (token.type === "eof") return "end of input";
    if (token.type === "string") return "a string";
    return `"${this.text.slice(token.start, token.end)}"`;
  }

  private expectPunct(value: string): Token {
    if (!this.isPunct(value)) {
      this.fail(`Expected "${value}" but found ${this.describe(this.peek())}`);
    }
    return this.next();
  }

  private expectIdent(what: string): Token {
    const token = this.peek();
    if (token.type !== "ident") this.fail(`Expected ${what} but found ${this.describe(token)}`);
    return this.next();
  }

  atEnd(): boolean {
    return this.peek().type === "eof";
  }

  parseScript(): Statement[] {
    const statements: Statement[] = [];
    while (this.isPunct(";")) this.next();
    while (!this.atEnd()) {
      statements.push(this.parseStatement());
      while (this.isPunct(";")) this.next();
    }
    return statements;
  }

  private parseStatement(): Statement {
    const first = this.peek();
    if (first.type !== "ident" || first.value !== "db") {
      this.fail(
        `Expected a statement starting with "db." but found ${this.describe(first)}. ` +
          `Example: db.orders.find({ status: "paid" })`
      );
    }
    this.next();

    const names: string[] = [];
    let bracketName: string | null = null;

    for (;;) {
      if (this.isPunct(".")) {
        this.next();
        names.push(this.expectIdent("a collection or method name").value);
      } else if (this.isPunct("[")) {
        if (names.length > 0 || bracketName !== null) this.fail('Unexpected "["');
        this.next();
        const name = this.peek();
        if (name.type !== "string") this.fail("Expected a quoted collection name");
        this.next();
        this.expectPunct("]");
        bracketName = name.value;
      } else if (this.isPunct("(")) {
        break;
      } else {
        this.fail(`Expected "." or "(" but found ${this.describe(this.peek())}`);
      }
    }

    let collection: string | null;
    let method: string;
    let args: Value[];

    if (bracketName !== null) {
      if (names.length !== 1) this.fail('Expected a method call after db["…"], e.g. db["my-coll"].find()');
      collection = bracketName;
      method = names[0];
      args = this.parseArgs();
    } else if (names.length === 0) {
      return this.fail('Expected a collection or method name after "db"');
    } else if (names.length === 1 && names[0] === "getCollection") {
      const open = this.peek();
      const nameArgs = this.parseArgs();
      if (nameArgs.length !== 1 || nameArgs[0].t !== "str") {
        this.fail('db.getCollection() takes one quoted collection name', open);
      }
      collection = (nameArgs[0] as { t: "str"; v: string }).v;
      this.expectPunct(".");
      method = this.expectIdent("a method name").value;
      args = this.parseArgs();
    } else if (names.length === 1) {
      collection = null;
      method = names[0];
      args = this.parseArgs();
    } else {
      // As in mongosh, `db.a.b.find()` addresses the collection "a.b".
      collection = names.slice(0, -1).join(".");
      method = names[names.length - 1];
      args = this.parseArgs();
    }

    if (!collection && collection !== null) this.fail("Collection name is empty", first);

    let explain: string | undefined;
    if (collection !== null && method === "explain" && this.isPunct(".")) {
      const verbosity = args[0];
      if (args.length > 1 || (verbosity && verbosity.t !== "str")) {
        this.fail('explain() takes an optional verbosity such as "executionStats"', first);
      }
      explain = verbosity && verbosity.t === "str" ? verbosity.v : "queryPlanner";
      this.next();
      method = this.expectIdent("a method name").value;
      args = this.parseArgs();
    }

    const modifiers: Call[] = [];
    while (this.isPunct(".")) {
      this.next();
      const name = this.expectIdent("a method name").value;
      modifiers.push({ name, args: this.parseArgs() });
    }

    const last = this.tokens[this.pos - 1];
    const following = this.peek();
    const startsNewStatement = following.type === "ident" && following.value === "db";
    if (following.type !== "eof" && !this.isPunct(";") && !startsNewStatement) {
      this.fail(`Unexpected ${this.describe(following)} after the statement`);
    }

    return {
      collection,
      method,
      args,
      modifiers,
      ...(explain ? { explain } : {}),
      start: first.start,
      end: last.end,
      startLine: positionOf(this.text, first.start).line,
    };
  }

  /** Parses `( value, value, … )`. */
  private parseArgs(): Value[] {
    this.expectPunct("(");
    const args: Value[] = [];
    if (this.isPunct(")")) {
      this.next();
      return args;
    }
    for (;;) {
      args.push(this.parseValue(0));
      if (this.isPunct(",")) {
        this.next();
        if (this.isPunct(")")) break; // trailing comma
        continue;
      }
      break;
    }
    this.expectPunct(")");
    return args;
  }

  parseValue(depth: number): Value {
    if (depth > MAX_DEPTH) this.fail("Value is nested too deeply");
    const token = this.peek();

    if (token.type === "string") {
      this.next();
      return { t: "str", v: token.value };
    }

    if (token.type === "number") {
      this.next();
      return { t: "num", v: Number(token.value), raw: token.value };
    }

    if (token.type === "regex") {
      this.next();
      return { t: "regex", pattern: token.value, flags: token.flags ?? "" };
    }

    if (token.type === "punct") {
      if (token.value === "{") return this.parseObject(depth);
      if (token.value === "[") return this.parseArray(depth);

      if (token.value === "-" || token.value === "+") {
        this.next();
        const operand = this.peek();
        const sign = token.value === "-" ? -1 : 1;
        const prefix = token.value === "-" ? "-" : "";
        if (operand.type === "number") {
          this.next();
          return { t: "num", v: sign * Number(operand.value), raw: prefix + operand.value };
        }
        if (operand.type === "ident" && operand.value === "Infinity") {
          this.next();
          return { t: "num", v: sign * Infinity, raw: `${prefix}Infinity` };
        }
        this.fail(`Expected a number after "${token.value}"`, operand);
      }

      this.fail(`Expected a value but found ${this.describe(token)}`);
    }

    if (token.type === "ident") {
      switch (token.value) {
        case "true":
        case "false":
          this.next();
          return { t: "bool", v: token.value === "true" };
        case "null":
          this.next();
          return { t: "null" };
        case "Infinity":
          this.next();
          return { t: "num", v: Infinity, raw: "Infinity" };
        case "NaN":
          this.next();
          return { t: "num", v: NaN, raw: "NaN" };
        case "undefined":
          this.fail('"undefined" is not supported; use null');
          break;
        case "function":
          this.fail("Functions are not supported: no JavaScript is evaluated");
          break;
      }

      // `new ObjectId(…)` and `ObjectId(…)` mean the same thing here.
      let nameToken = token;
      if (token.value === "new" && this.peek(1).type === "ident") {
        this.next();
        nameToken = this.peek();
      }

      if (this.isPunct("(", 1)) {
        if (!isConstructor(nameToken.value)) {
          this.fail(
            `Unknown function ${nameToken.value}(). Only literal values and these constructors are allowed: ` +
              CONSTRUCTORS.join(", "),
            nameToken
          );
        }
        this.next();
        return { t: "call", name: nameToken.value, args: this.parseArgs() };
      }

      this.fail(
        `Unexpected identifier "${nameToken.value}". Variables and expressions are not supported; ` +
          `quote it if it is a string`,
        nameToken
      );
    }

    return this.fail(`Expected a value but found ${this.describe(token)}`);
  }

  private parseObject(depth: number): Value {
    this.expectPunct("{");
    const entries: [string, Value][] = [];
    while (!this.isPunct("}")) {
      const keyToken = this.peek();
      let key: string;
      if (keyToken.type === "ident" || keyToken.type === "string") {
        key = keyToken.value;
      } else if (keyToken.type === "number") {
        key = keyToken.value;
      } else if (keyToken.type === "punct" && keyToken.value === "[") {
        return this.fail("Computed keys are not supported");
      } else {
        return this.fail(`Expected a field name but found ${this.describe(keyToken)}`);
      }
      this.next();
      if (!this.isPunct(":")) {
        this.fail(`Expected ":" after field name "${key}"`);
      }
      this.next();
      entries.push([key, this.parseValue(depth + 1)]);
      if (this.isPunct(",")) {
        this.next();
        continue;
      }
      if (!this.isPunct("}")) {
        this.fail(`Expected "," or "}" but found ${this.describe(this.peek())}`);
      }
    }
    this.next();
    return { t: "obj", entries };
  }

  private parseArray(depth: number): Value {
    this.expectPunct("[");
    const items: Value[] = [];
    while (!this.isPunct("]")) {
      items.push(this.parseValue(depth + 1));
      if (this.isPunct(",")) {
        this.next();
        continue;
      }
      if (!this.isPunct("]")) {
        this.fail(`Expected "," or "]" but found ${this.describe(this.peek())}`);
      }
    }
    this.next();
    return { t: "arr", items };
  }

  expectEnd(): void {
    if (!this.atEnd()) this.fail(`Unexpected ${this.describe(this.peek())}`);
  }
}

/** Parses one or more `db.…` statements. Throws `ShellSyntaxError`. */
export function parseScript(text: string): ParsedScript {
  const { tokens, hadComments } = tokenize(text);
  const parser = new Parser(text, tokens);
  const statements = parser.parseScript();
  return { statements, hadComments };
}

/** Parses a single literal value, e.g. `ObjectId("…")` or `{ a: 1 }`. */
export function parseValueText(text: string): Value {
  const { tokens } = tokenize(text);
  const parser = new Parser(text, tokens);
  const value = parser.parseValue(0);
  parser.expectEnd();
  return value;
}
