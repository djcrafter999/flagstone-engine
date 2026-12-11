/** Lightweight source scanning: good enough for import specifiers and banned identifiers. */

/** One import specifier found in a source file. */
export interface FoundImport {
  readonly specifier: string;
  /** 1-based line number. */
  readonly line: number;
}

/** Source text with comments (and optionally string contents) blanked out, positions preserved. */
export interface Blanked {
  readonly withoutComments: string;
  readonly withoutCommentsAndStrings: string;
}

const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

/**
 * Blanks comments, and separately comments plus string/template contents, keeping
 * every newline so that indices still map to the original line numbers.
 */
export function blankSource(source: string): Blanked {
  let noComments = '';
  let noStrings = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      const piece = blank(source.slice(i, stop));
      noComments += piece;
      noStrings += piece;
      i = stop;
    } else if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      const piece = blank(source.slice(i, stop));
      noComments += piece;
      noStrings += piece;
      i = stop;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch) {
        if (source[j] === '\\') j += 1;
        if (ch !== '`' && source[j] === '\n') break;
        j += 1;
      }
      const stop = Math.min(j + 1, source.length);
      const piece = source.slice(i, stop);
      noComments += piece;
      noStrings += ch + blank(piece.slice(1, -1)) + (piece.length > 1 ? ch : '');
      i = stop;
    } else {
      noComments += ch;
      noStrings += ch;
      i += 1;
    }
  }
  return { withoutComments: noComments, withoutCommentsAndStrings: noStrings };
}

/** 1-based line number of a character index. */
export function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

const IMPORT_PATTERNS: readonly RegExp[] = [
  // import x from 'y'; import { a } from 'y'; import type T from 'y'; export * from 'y'; import 'y'
  /\b(?:import|export)\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?(['"])([^'"\n]+)\1/g,
  // import('y')
  /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
  // require('y')
  /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
];

/** Finds every static, dynamic and `require` import in a source file. */
export function findImports(source: string): FoundImport[] {
  const { withoutComments } = blankSource(source);
  const found: FoundImport[] = [];
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of withoutComments.matchAll(pattern)) {
      const specifier = match[2];
      if (specifier === undefined) continue;
      found.push({ specifier, line: lineAt(withoutComments, match.index) });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** The package an import specifier names: `@scope/name/sub` -> `@scope/name`. */
export function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) return parts.slice(0, 2).join('/');
  return parts[0] ?? specifier;
}
