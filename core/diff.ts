import type { DiffLine, FileDiff } from "./types.ts";

export function computeLineDiff(filePath: string, before: string | null, after: string): FileDiff {
  const isNewFile = before === null;
  const oldLines = before === null ? [] : before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);

  const m = oldLines.length;
  const n = newLines.length;

  // Guard LCS DP size for very large files; fall back to clean replace block if huge
  if (m * n > 200_000) {
    const lines: DiffLine[] = [
      ...oldLines.slice(0, 60).map((text, idx) => ({
        kind: "del" as const,
        oldLine: idx + 1,
        newLine: null,
        text,
      })),
      ...newLines.slice(0, 60).map((text, idx) => ({
        kind: "add" as const,
        oldLine: null,
        newLine: idx + 1,
        text,
      })),
    ];
    return {
      path: filePath,
      additions: n,
      deletions: m,
      lines,
      isNewFile,
    };
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const raw: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let additions = 0;
  let deletions = 0;

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      raw.push({ kind: "context", oldLine: i + 1, newLine: j + 1, text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ kind: "del", oldLine: i + 1, newLine: null, text: oldLines[i] });
      deletions++;
      i++;
    } else {
      raw.push({ kind: "add", oldLine: null, newLine: j + 1, text: newLines[j] });
      additions++;
      j++;
    }
  }
  while (i < m) {
    raw.push({ kind: "del", oldLine: i + 1, newLine: null, text: oldLines[i] });
    deletions++;
    i++;
  }
  while (j < n) {
    raw.push({ kind: "add", oldLine: null, newLine: j + 1, text: newLines[j] });
    additions++;
    j++;
  }

  // Keep up to 2 context lines around changed lines to stay crisp in UI
  const keep = new Set<number>();
  for (let idx = 0; idx < raw.length; idx++) {
    if (raw[idx].kind !== "context") {
      for (let c = Math.max(0, idx - 2); c <= Math.min(raw.length - 1, idx + 2); c++) {
        keep.add(c);
      }
    }
  }

  const lines = raw.length <= 40 ? raw : raw.filter((_, idx) => keep.has(idx));

  return {
    path: filePath,
    additions,
    deletions,
    lines,
    isNewFile,
  };
}
