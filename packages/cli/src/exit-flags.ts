import { setFlagsFromString } from 'node:v8';

/**
 * Turns off V8's Maglev compiler and concurrent Sparkplug before any other
 * code runs (decision 0069, issue #71). On Node 24 and later, a background
 * Maglev or Sparkplug job can wait for a garbage collection that the main
 * thread, already inside `process.exit()`, never runs: the process prints
 * its result and then hangs forever (nodejs/node#64274). `flagstone build`
 * runs Vite in-process and hit this on CI. Imported first by the binary.
 * Sparkplug and TurboFan still compile hot code, so commands run at about
 * the same speed.
 */
export const V8_EXIT_FLAGS = ['--no-maglev', '--no-concurrent-sparkplug'] as const;

for (const flag of V8_EXIT_FLAGS) setFlagsFromString(flag);
