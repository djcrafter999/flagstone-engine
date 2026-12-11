import process from 'node:process';

/**
 * Drops Node's "SQLite is an experimental feature" warning, which every
 * command would otherwise print. Imported first by the binary, before
 * anything loads `node:sqlite`. Other warnings pass through.
 */
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (/SQLite is an experimental feature/.test(text)) return;
  (emit as (w: string | Error, ...r: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;
