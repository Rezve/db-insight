import { parseScript } from "./parser";

export interface ScriptSegment {
  text: string;
  /** 1-based line the statement starts on. */
  startLine: number;
}

/**
 * Splits editor text into runnable statements, in the same shape the SQL
 * splitter returns. Text that does not parse comes back whole, so running it
 * reports the syntax error instead of silently running half of it.
 */
export function splitShellStatements(text: string): ScriptSegment[] {
  try {
    const { statements } = parseScript(text);
    return statements.map((s) => ({ text: text.slice(s.start, s.end), startLine: s.startLine }));
  } catch {
    const trimmed = text.trim();
    return trimmed ? [{ text: trimmed, startLine: 1 }] : [];
  }
}
