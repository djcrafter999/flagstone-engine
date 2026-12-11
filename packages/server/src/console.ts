import { createInterface } from 'node:readline';
import type { Actor, CommandResult } from './admin.ts';

/**
 * The server console: each line read from `input` runs as an admin command
 * with the actor `console` (role admin). Returns a function that detaches.
 */
export function attachConsole(
  server: { runCommand(line: string, actor: Actor): CommandResult },
  input: NodeJS.ReadableStream,
  write: (text: string) => void,
): () => void {
  const rl = createInterface({ input, terminal: false });
  rl.on('line', (line) => {
    if (line.trim() === '') return;
    const result = server.runCommand(line, { accountId: null, name: 'console', role: 'admin' });
    write(`${result.output}\n`);
  });
  return () => rl.close();
}
