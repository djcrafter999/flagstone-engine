import { existsSync, type FSWatcher, watch } from 'node:fs';
import { join } from 'node:path';
import { formatProblem } from '@flagstone-engine/schema';
import { type GameServer, type RunningHost, reloadGame } from '@flagstone-engine/server';

/** What one hot reload reports (`flagstone dev`, decision 0034). */
export interface ReloadReport {
  readonly files: readonly string[];
  readonly applied: readonly string[];
  readonly restart: readonly string[];
  /** Restart-class changes the world was rebuilt for (`flagstone dev`). */
  readonly restarted: readonly string[];
  readonly errors: readonly string[];
}

export interface WatchOptions {
  /** The running server now (it changes when the world is rebuilt). */
  readonly server: () => GameServer;
  readonly host: RunningHost;
  readonly report: (r: ReloadReport) => void;
  readonly quietMs?: number;
  /**
   * Called after every batch of changed files was reloaded (live editors
   * hear about outside changes). Answers the files something other than
   * the server's own live edits changed; a batch of only its own writes
   * that changed nothing is not reported.
   */
  readonly afterReload?: (files: string[]) => readonly string[];
  /**
   * Rebuilds the world for changes that need a restart (placed entities,
   * map size, new maps). Resolves with an error text if it could not.
   */
  readonly rebuild?: () => Promise<string | null>;
}

/** Restart-class changes that a world rebuild covers (not the config: modules may need a new client build). */
const rebuildable = (reason: string): boolean => reason.startsWith('map ');

/** Applied changes that running pages pick up without a reload (tiles arrive as messages, scripts run on the server). */
const live = (applied: string): boolean => / tile\(s\) of /.test(applied) || applied === 'scripts';

/**
 * Watches the game's config, `content/` and `scripts/`. After a quiet
 * moment it re-validates the game and swaps safe changes into the running
 * server (`reloadGame`), then tells open pages to reload. Returns a stop
 * function.
 */
export function watchGame(dir: string, options: WatchOptions): () => void {
  const { host, report, afterReload, rebuild } = options;
  const quietMs = options.quietMs ?? 200;
  const changed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  const run = async (): Promise<void> => {
    const files = [...changed].sort();
    changed.clear();
    const result = await reloadGame(options.server(), dir, files);
    const external = afterReload?.(files) ?? files;
    if (external.length === 0 && result.problems.length === 0 && result.applied.length + result.restart.length === 0)
      return;
    if (result.problems.length > 0) {
      report({ files, applied: [], restart: [], restarted: [], errors: result.problems.map(formatProblem) });
      return;
    }
    const images = files.filter((f) => f.endsWith('.png'));
    const applied = [...result.applied, ...(images.length > 0 ? [`images (${images.join(', ')})`] : [])];
    const covered = rebuild === undefined ? [] : result.restart.filter(rebuildable);
    const restart = result.restart.filter((r) => !covered.includes(r));
    if (covered.length > 0 && rebuild !== undefined) {
      const failed = await rebuild();
      if (failed !== null) {
        report({ files, applied, restart: result.restart, restarted: [], errors: [failed] });
        return;
      }
    } else if (applied.some((a) => !live(a))) host.contentChanged?.();
    report({ files, applied, restart, restarted: covered, errors: [] });
  };
  const onChange = (base: string) => (_event: string, file: string | Buffer | null) => {
    const name = (file === null ? base : join(base, String(file))).replaceAll('\\', '/');
    if (name.includes('/.') || name.endsWith('~')) return;
    changed.add(name);
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      running = running.then(run, run);
    }, quietMs);
  };
  const watchers: FSWatcher[] = [];
  for (const sub of ['content', 'scripts'])
    if (existsSync(join(dir, sub))) watchers.push(watch(join(dir, sub), { recursive: true }, onChange(sub)));
  watchers.push(
    watch(dir, (event, file) => {
      if (String(file) === 'flagstone.config.ts') onChange('')(event, file);
    }),
  );
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}

/** One report as terminal lines. */
export function reloadText(r: ReloadReport): string {
  const lines = [`Changed: ${r.files.join(', ') || '(files)'}`];
  if (r.errors.length > 0) lines.push('Not applied, the game has errors:', ...r.errors);
  if (r.applied.length > 0) lines.push(`Reloaded: ${r.applied.join(', ')}.`);
  if (r.restarted.length > 0) lines.push(`World rebuilt for: ${r.restarted.join(', ')}. Open pages reload.`);
  if (r.restart.length > 0) lines.push(`Restart required for: ${r.restart.join(', ')}.`);
  if (r.errors.length === 0 && r.applied.length === 0 && r.restart.length === 0 && r.restarted.length === 0)
    lines.push('Nothing to reload.');
  return `${lines.join('\n')}\n`;
}
