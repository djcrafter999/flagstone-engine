import { formatProblem, type Problem } from '@flagstone-engine/schema';

/** Where a command writes. Tests pass buffers; the binary passes process streams. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Terminal input for the dev server console; absent when not interactive. */
  readonly input?: NodeJS.ReadableStream;
  /** Ends the process; `flagstone dev` calls it after the `shutdown` command. */
  exit?(code: number): void;
}

/** A failure meant for the author: code, message and fix. */
export interface CliFailure {
  readonly code: string;
  readonly message: string;
  readonly fix: string;
}

export function reportFailure(io: Io, json: boolean, failure: CliFailure): number {
  if (json) io.out(`${JSON.stringify({ ok: false, error: failure })}\n`);
  else io.err(`${failure.code} ${failure.message}\n  Fix: ${failure.fix}\n`);
  return 1;
}

/** Writes a successful result: JSON when asked, otherwise the text. */
export function reportOk(io: Io, json: boolean, result: Record<string, unknown>, text: string): number {
  if (json) io.out(`${JSON.stringify({ ok: true, ...result })}\n`);
  else if (text !== '') io.out(text.endsWith('\n') ? text : `${text}\n`);
  return 0;
}

/**
 * Writes content problems: `{ok, problems, errors, warnings}` as JSON, or
 * one formatted problem per entry. Returns 1 if any is an error.
 */
export function reportProblems(
  io: Io,
  json: boolean,
  problems: readonly Problem[],
  extra: Record<string, unknown> = {},
): number {
  const errors = problems.filter((p) => p.severity === 'error').length;
  const warnings = problems.length - errors;
  if (json) io.out(`${JSON.stringify({ ok: errors === 0, ...extra, errors, warnings, problems })}\n`);
  else {
    const text = problems.map(formatProblem).join('\n');
    const summary = `${errors} error(s), ${warnings} warning(s).`;
    (errors > 0 ? io.err : io.out)(`${text === '' ? '' : `${text}\n`}${summary}\n`);
  }
  return errors > 0 ? 1 : 0;
}
