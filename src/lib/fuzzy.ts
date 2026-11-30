/**
 * Small dependency-free fuzzy matcher for the global search palette.
 *
 * Every query character must appear in the target, in order, case-insensitive.
 * Among all such alignments the best-scoring one is chosen (dynamic programming,
 * O(query × target)), rewarding matches at word starts (`_`, `.`, camelCase
 * humps, digits) and consecutive runs, so `ordid` prefers `Order_Id` /
 * `OrderId` over scattered letters in a long name.
 */

export interface FuzzyMatch {
  score: number;
  /** Indices into the target string of the matched characters. */
  positions: number[];
}

const SEPARATORS = new Set(["_", "-", ".", " ", "@", "$", "/", ":", "#"]);

const BONUS_FIRST = 10;
const BONUS_SEPARATOR = 8;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = 6;
const PENALTY_GAP = 2;
const PENALTY_LEADING = 0.15;
const PENALTY_LENGTH = 0.05;
const BONUS_PREFIX = 15;
const BONUS_EXACT = 100;

function boundaryBonus(target: string, j: number): number {
  if (j === 0) return BONUS_FIRST;
  const prev = target[j - 1];
  const cur = target[j];
  if (SEPARATORS.has(prev)) return BONUS_SEPARATOR;
  const prevLower = prev >= "a" && prev <= "z";
  const curUpper = cur >= "A" && cur <= "Z";
  if (prevLower && curUpper) return BONUS_CAMEL;
  const prevDigit = prev >= "0" && prev <= "9";
  const curDigit = cur >= "0" && cur <= "9";
  if (prevDigit !== curDigit) return BONUS_CAMEL / 2;
  return 0;
}

/** Lower-cased query with whitespace removed; empty means "match nothing". */
export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, "").toLowerCase();
}

/**
 * Scores `target` against an already-normalized query (see `normalizeQuery`).
 * Returns null when the query is not a subsequence of the target.
 */
export function fuzzyMatch(q: string, target: string): FuzzyMatch | null {
  const m = q.length;
  const n = target.length;
  if (m === 0 || m > n) return null;
  const t = target.toLowerCase();

  // Cheap rejection before the DP.
  for (let i = 0, j = 0; i < m; i++, j++) {
    j = t.indexOf(q[i], j);
    if (j === -1) return null;
  }

  // score[i][j]: best score with q[i] matched at t[j]; from[i][j]: where q[i-1] sat.
  const NEG = -Infinity;
  const score: Float64Array[] = [];
  const from: Int32Array[] = [];
  for (let i = 0; i < m; i++) {
    const row = new Float64Array(n).fill(NEG);
    const back = new Int32Array(n).fill(-1);
    const prev = i > 0 ? score[i - 1] : null;
    // Best score of q[i-1] at any k < j - 1 (a gap before j), and where.
    let bestGap = NEG;
    let bestGapAt = -1;
    for (let j = i; j < n; j++) {
      if (prev && j >= 2 && prev[j - 2] > bestGap) {
        bestGap = prev[j - 2];
        bestGapAt = j - 2;
      }
      if (t[j] !== q[i]) continue;
      const bonus = boundaryBonus(target, j) + 1;
      if (!prev) {
        row[j] = bonus - j * PENALTY_LEADING;
        continue;
      }
      const viaAdjacent = prev[j - 1] === NEG ? NEG : prev[j - 1] + BONUS_CONSECUTIVE;
      const viaGap = bestGap === NEG ? NEG : bestGap - PENALTY_GAP;
      if (viaAdjacent === NEG && viaGap === NEG) continue;
      if (viaAdjacent >= viaGap) {
        row[j] = viaAdjacent + bonus;
        back[j] = j - 1;
      } else {
        row[j] = viaGap + bonus;
        back[j] = bestGapAt;
      }
    }
    score.push(row);
    from.push(back);
  }

  const last = score[m - 1];
  let end = -1;
  for (let j = 0; j < n; j++) if (end === -1 || last[j] > last[end]) end = j;
  if (end === -1 || last[end] === NEG) return null;

  const positions = new Array<number>(m);
  for (let i = m - 1, j = end; i >= 0; i--) {
    positions[i] = j;
    j = from[i][j];
  }

  let total = last[end] - (n - m) * PENALTY_LENGTH;
  if (t === q) total += BONUS_EXACT;
  else if (t.startsWith(q)) total += BONUS_PREFIX;
  return { score: total, positions };
}
