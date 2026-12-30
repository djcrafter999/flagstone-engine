import type { MapId } from '@flagstone-engine/schema';
import { PERMANENT_BAN, ROLES, type Role } from './storage/storage.ts';

/** Who runs a command. `accountId` is null for the server console and the local admin endpoint. */
export interface Actor {
  readonly accountId: number | null;
  readonly name: string;
  readonly role: Role;
}

/** What an admin command printed, and whether it worked. */
export interface CommandResult {
  readonly ok: boolean;
  readonly output: string;
}

/** What a command can reach. Implemented by `GameServer`. */
export interface AdminHost {
  /** Kicks the player whose character or account has this name; false if nobody matched. */
  kickPlayer(name: string, reason: string): boolean;
  /** The role of the account behind an online character or account name. */
  onlineRole(name: string): Role | undefined;
  accountByName(name: string): { id: number; username: string; role: Role } | undefined;
  ban(accountId: number, until: number, reason: string): void;
  unban(accountId: number): void;
  setRole(accountId: number, role: Role): void;
  /** Moves a playing character; a string explains why it could not. */
  teleport(name: string, to: { map?: MapId; x: number; y: number; floor?: number }): true | string;
  save(): number;
  /** Forgets an instance's saved tiles and entities and resets the running one; a string explains why it could not. */
  resetInstance(mapId: string, instance: string): true | string;
  shutdown(reason: string): void;
  now(): number;
}

/** A command for the server console, `flagstone admin` and chat. */
export interface AdminCommand {
  readonly name: string;
  /** The lowest role allowed to run it. */
  readonly role: Role;
  /** Arguments, e.g. `<player> [reason...]`. */
  readonly usage: string;
  readonly description: string;
  /** Short names for a `player` command: `plan` lets players type `/plan` for `loop:plan`. */
  readonly aliases?: readonly string[];
  run(args: readonly string[], actor: Actor, host: AdminHost): CommandResult;
}

const rank = (role: Role): number => ROLES.indexOf(role);

const helpLine = (c: AdminCommand): string => {
  const short = (c.aliases ?? []).map((a) => `/${a}`).join(', ');
  return `${c.name} ${c.usage} - ${c.description}${short === '' ? '' : ` (${short})`}`;
};

/** Commands by name. Modules add theirs with `register`. */
export class AdminCommands {
  private readonly commands = new Map<string, AdminCommand>();
  private readonly byAlias = new Map<string, AdminCommand>();

  constructor(commands: readonly AdminCommand[] = CORE_COMMANDS) {
    for (const c of commands) this.register(c);
  }

  register(command: AdminCommand): void {
    if (!/^[a-z][a-z0-9_:-]*$/.test(command.name)) throw new Error(`Bad command name '${command.name}'.`);
    if (this.commands.has(command.name)) throw new Error(`Command ${command.name} is already registered.`);
    const holder = this.byAlias.get(command.name);
    if (holder !== undefined)
      throw new Error(`Command ${command.name} is already an alias of '${holder.name}'. Rename one of them.`);
    const aliases = new Set(command.aliases);
    for (const alias of aliases) this.checkAlias(command, alias);
    this.commands.set(command.name, command);
    for (const alias of aliases) this.byAlias.set(alias, command);
  }

  private checkAlias(command: AdminCommand, alias: string): void {
    const what = `Command '${command.name}' has the alias '${alias}'`;
    if (command.role !== 'player')
      throw new Error(`${what}, but needs the ${command.role} role. Only player commands take aliases: remove it.`);
    if (!/^[a-z][a-z0-9_-]*$/.test(alias))
      throw new Error(`${what}. Use lowercase letters, digits, _ and -, starting with a letter.`);
    const taken =
      alias === 'help' || alias === command.name || this.commands.has(alias) ? alias : this.byAlias.get(alias)?.name;
    if (taken !== undefined) throw new Error(`${what}, which the command '${taken}' already uses. Choose another.`);
  }

  /** A command by its name or an alias. */
  get(name: string): AdminCommand | undefined {
    return this.commands.get(name) ?? this.byAlias.get(name);
  }

  /** The commands an actor may run, by name. */
  available(role: Role): AdminCommand[] {
    return [...this.commands.values()]
      .filter((c) => rank(role) >= rank(c.role))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** Parses `line` (`/kick bob spamming` or `kick bob spamming`) and runs it if the actor's role allows. */
  run(line: string, actor: Actor, host: AdminHost): CommandResult & { command: string; args: string[] } {
    const [first = '', ...args] = line.trim().replace(/^\//, '').split(/\s+/);
    const typed = first.toLowerCase();
    const def = this.get(typed);
    // An alias is answered and logged under the command's own name.
    const command = def?.name ?? typed;
    if (command === '' || command === 'help') {
      const list = this.available(actor.role).map(helpLine);
      return { command: 'help', args, ok: true, output: list.length > 0 ? list.join('\n') : 'No commands.' };
    }
    if (def === undefined) return { command, args, ok: false, output: `Unknown command '${command}'. Try help.` };
    if (rank(actor.role) < rank(def.role)) {
      return { command, args, ok: false, output: `${command} needs the ${def.role} role.` };
    }
    try {
      return { command, args, ...def.run(args, actor, host) };
    } catch (e) {
      return { command, args, ok: false, output: `${command} failed: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
}

const usage = (c: { name: string; usage: string }): CommandResult => ({
  ok: false,
  output: `Usage: ${c.name} ${c.usage}`,
});

const UNITS: Readonly<Record<string, number>> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `30m`, `12h`, `7d` in ms; `perm` is no end; null if unreadable. */
export function parseDuration(text: string): number | null {
  if (text === 'perm' || text === 'permanent') return Number.POSITIVE_INFINITY;
  const m = /^(\d+)([mhd])$/.exec(text);
  return m ? Number(m[1]) * (UNITS[m[2] ?? ''] ?? 0) : null;
}

const int = (s: string | undefined): number | null => (s !== undefined && /^-?\d+$/.test(s) ? Number(s) : null);

/** kick, ban, unban, teleport, setrole, save, shutdown (05-modules.md: admin). */
export const CORE_COMMANDS: readonly AdminCommand[] = [
  {
    name: 'kick',
    role: 'moderator',
    usage: '<player> [reason...]',
    description: 'Disconnect a player.',
    run(args, actor, host) {
      const [name, ...reason] = args;
      if (name === undefined) return usage(this);
      const role = host.onlineRole(name);
      if (role !== undefined && rank(role) >= rank(actor.role) && actor.accountId !== null)
        return { ok: false, output: `You cannot kick ${role === 'admin' ? 'an' : 'a'} ${role}.` };
      return host.kickPlayer(name, reason.join(' ') || 'kicked')
        ? { ok: true, output: `Kicked ${name}.` }
        : { ok: false, output: `Nobody called ${name} is online.` };
    },
  },
  {
    name: 'ban',
    role: 'moderator',
    usage: '<account> [30m|12h|7d|perm] [reason...]',
    description: 'Ban an account and disconnect it.',
    run(args, actor, host) {
      const [name, maybeDuration, ...rest] = args;
      if (name === undefined) return usage(this);
      const account = host.accountByName(name);
      if (account === undefined) return { ok: false, output: `No account called ${name}.` };
      if (rank(account.role) >= rank(actor.role) && actor.accountId !== null)
        return { ok: false, output: `You cannot ban ${account.role === 'admin' ? 'an' : 'a'} ${account.role}.` };
      const duration = maybeDuration === undefined ? null : parseDuration(maybeDuration);
      const reason = (duration === null ? [maybeDuration, ...rest] : rest).filter((x) => x !== undefined).join(' ');
      const ms = duration ?? Number.POSITIVE_INFINITY;
      const until = ms === Number.POSITIVE_INFINITY ? PERMANENT_BAN : host.now() + ms;
      host.ban(account.id, until, reason);
      host.kickPlayer(account.username, 'banned');
      const span = until === PERMANENT_BAN ? 'permanently' : `until ${new Date(until).toISOString()}`;
      return { ok: true, output: `Banned ${account.username} ${span}${reason ? `: ${reason}` : ''}.` };
    },
  },
  {
    name: 'unban',
    role: 'moderator',
    usage: '<account>',
    description: 'Lift a ban.',
    run(args, _actor, host) {
      const [name] = args;
      if (name === undefined) return usage(this);
      const account = host.accountByName(name);
      if (account === undefined) return { ok: false, output: `No account called ${name}.` };
      host.unban(account.id);
      return { ok: true, output: `Unbanned ${account.username}.` };
    },
  },
  {
    name: 'teleport',
    role: 'moderator',
    usage: '<player> <x> <y> [floor] [map]',
    description: 'Move a playing character to a tile (on its map unless one is given).',
    run(args, _actor, host) {
      const [name, xs, ys, fs, map] = args;
      const x = int(xs);
      const y = int(ys);
      const floor = fs === undefined ? undefined : int(fs);
      if (name === undefined || x === null || y === null || floor === null) return usage(this);
      const result = host.teleport(name, {
        x,
        y,
        ...(floor === undefined ? {} : { floor }),
        ...(map === undefined ? {} : { map: map as MapId }),
      });
      return result === true
        ? { ok: true, output: `Teleporting ${name} to (${x}, ${y}).` }
        : { ok: false, output: result };
    },
  },
  {
    name: 'setrole',
    role: 'admin',
    usage: '<account> <player|moderator|admin>',
    description: "Change an account's role.",
    run(args, _actor, host) {
      const [name, role] = args;
      if (name === undefined || role === undefined) return usage(this);
      if (!(ROLES as readonly string[]).includes(role)) return { ok: false, output: `Roles are ${ROLES.join(', ')}.` };
      const account = host.accountByName(name);
      if (account === undefined) return { ok: false, output: `No account called ${name}.` };
      host.setRole(account.id, role as Role);
      return { ok: true, output: `${account.username} is now ${role}.` };
    },
  },
  {
    name: 'instance',
    role: 'admin',
    usage: 'reset <map> [instance]',
    description:
      "Forget an instance's saved tiles and entities (persistence) and reset the running instance to its map.",
    run(args, _actor, host) {
      const [sub, map, instance = 'shared'] = args;
      if (sub !== 'reset' || map === undefined) return usage(this);
      const done = host.resetInstance(map, instance);
      return done === true ? { ok: true, output: `Reset ${map}#${instance}.` } : { ok: false, output: done };
    },
  },
  {
    name: 'save',
    role: 'admin',
    usage: '',
    description: 'Save every character and changed map now.',
    run(_args, _actor, host) {
      return { ok: true, output: `Saved ${host.save()} record(s).` };
    },
  },
  {
    name: 'shutdown',
    role: 'admin',
    usage: '[reason...]',
    description: 'Save everything and stop the server.',
    run(args, _actor, host) {
      host.shutdown(args.join(' ') || 'shutdown');
      return { ok: true, output: 'Shutting down.' };
    },
  },
];
