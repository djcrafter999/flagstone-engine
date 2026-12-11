import { connectBot } from '@flagstone-engine/bots';

/**
 * `node tools/release/src/bot-check.ts <url> [name]`: a bot registers (or
 * logs in again as <name>), joins and takes a step on the server at <url>
 * (https:// plays over wss://).
 * Retries for a minute while the server or its certificate comes up.
 */
const url = process.argv[2];
const name = process.argv[3] ?? `checker${Date.now() % 100_000}`;
if (url === undefined) {
  process.stderr.write('Usage: node tools/release/src/bot-check.ts <url>\n');
  process.exit(2);
}
const until = Date.now() + 60_000;
for (;;) {
  try {
    const health = (await (await fetch(new URL('/health', url))).json()) as { mode?: string };
    const bot = await connectBot(url, { name });
    const self = bot.self();
    const moved = await bot.step('east');
    bot.close();
    process.stdout.write(
      `${JSON.stringify({ ok: true, name, mode: health.mode, at: [self.x, self.y], step: moved })}\n`,
    );
    break;
  } catch (e) {
    if (Date.now() > until) throw e;
    process.stdout.write(`waiting: ${e instanceof Error ? e.message : String(e)}\n`);
    await new Promise((done) => setTimeout(done, 3000));
  }
}
process.exit(0);
