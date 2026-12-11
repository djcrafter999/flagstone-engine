import { parseArgs } from 'node:util';

/** A command-line mistake: reported as TWC005 with a fix. */
export class UsageError extends Error {
  readonly fix: string;
  constructor(message: string, fix: string) {
    super(message);
    this.fix = fix;
  }
}

export type OptionSpec = Readonly<Record<string, { readonly type: 'string' | 'boolean'; readonly multiple?: boolean }>>;

export interface ParsedArgs {
  readonly values: Readonly<Record<string, string | boolean | undefined>>;
  /** Values of repeatable options (`multiple: true`), in order. */
  readonly lists: Readonly<Record<string, readonly string[]>>;
  readonly positionals: readonly string[];
}

/** Parses arguments strictly; throws UsageError for unknown options. */
export function parse(args: readonly string[], options: OptionSpec, usage: string): ParsedArgs {
  try {
    const parsed = parseArgs({
      args: [...args],
      options: { ...options, json: { type: 'boolean' } },
      allowPositionals: true,
      strict: true,
    });
    const values: Record<string, string | boolean | undefined> = {};
    const lists: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(parsed.values)) {
      if (Array.isArray(value)) lists[key] = value.filter((v): v is string => typeof v === 'string');
      else values[key] = value;
    }
    return { values, positionals: parsed.positionals, lists };
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error), usage);
  }
}

/** A whole number from an argument, or a UsageError naming it. */
export function int(name: string, value: string | boolean | undefined, usage: string): number;
export function int(name: string, value: string | boolean | undefined, usage: string, fallback: number): number;
export function int(name: string, value: string | boolean | undefined, usage: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !/^-?\d+$/.test(value))
    throw new UsageError(
      `${name} must be a whole number${value === undefined ? '' : `, not '${String(value)}'`}.`,
      usage,
    );
  return Number(value);
}

/** Comma-separated whole numbers, e.g. `3,4` or `0,0,10,8`. */
export function ints(name: string, value: string, count: number, usage: string): number[] {
  const parts = value.split(',');
  if (parts.length !== count || parts.some((p) => !/^-?\d+$/.test(p.trim())))
    throw new UsageError(`${name} must be ${count} comma-separated whole numbers, not '${value}'.`, usage);
  return parts.map((p) => Number(p.trim()));
}

/** A string option, or undefined. */
export function str(value: string | boolean | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** The positional at `i`, or a UsageError naming what is missing. */
export function positional(p: ParsedArgs, i: number, name: string, usage: string): string {
  const v = p.positionals[i];
  if (v === undefined) throw new UsageError(`Missing <${name}>.`, usage);
  return v;
}
