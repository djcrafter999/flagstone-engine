/** A problem in author content: stable code, location, explanation and suggested fix. */
export interface Problem {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  /** Project-relative file path, when the problem is in a file. */
  readonly file?: string;
  /** JSON pointer inside the file (or `/` for the whole file). */
  readonly path: string;
  /** 1-based line in the file, when known. */
  readonly line?: number;
  readonly message: string;
  readonly fix: string;
}

/** Renders a problem for a terminal: `TW1003 error at content/maps/town/map.json:4 /tilesets/0: ...`. */
export function formatProblem(p: Problem): string {
  const file = p.file === undefined ? '' : `${p.file}${p.line === undefined ? '' : `:${p.line}`} `;
  return `${p.code} ${p.severity} at ${file}${p.path}: ${p.message}\n  Fix: ${p.fix}`;
}

/** Edit distance, for "did you mean" suggestions. */
export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j] ?? 0;
      row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length] ?? 0;
}

/** The closest option to `name`, if it is close enough to be a likely typo. */
export function closest(name: string, options: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const option of options) {
    const score = editDistance(name, option);
    if (score < bestScore) {
      best = option;
      bestScore = score;
    }
  }
  return best !== undefined && bestScore <= Math.max(2, Math.floor(name.length / 3)) ? best : undefined;
}

/** A fix for an unknown reference: the nearest ID, or the list of valid ones. */
export function unknownRefFix(kind: string, id: string, known: Iterable<string>): string {
  const list = [...known];
  const near = closest(id, list);
  if (near !== undefined) return `Did you mean '${near}'?`;
  return list.length === 0
    ? `There are no ${kind} yet: create one first (\`flagstone content new ${kind} <name>\`).`
    : `Use one of: ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}.`;
}
