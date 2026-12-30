#!/usr/bin/env node
// Keeps private information out of a repository: the lines, file names,
// commit messages, authors and pull request text that a change adds.
// It says where a match is and never prints the match. No dependencies.
//
//   node .github/privacy-check.mjs                 the commits on this branch that main doesn't have
//   node .github/privacy-check.mjs --base <ref>    the same, against another ref
//   node .github/privacy-check.mjs --text <file>   a text before you post it ("-" reads stdin)
//   node .github/privacy-check.mjs --tree          every file as it is now
//   node .github/privacy-check.mjs --history       every commit up to HEAD
//   node .github/privacy-check.mjs --install-hook  run before each push from this clone
//   node .github/privacy-check.mjs --fingerprint <file>[:<line>]   for an exception
//
// In GitHub Actions, on a pull request, it takes the commits, title,
// description and branch name from the event. On a push to main it reads every
// file, as --tree does, once "checkMain" is true in the settings. That log only
// counts the matches.
//
// Private words come from $PRIVATE_WORDS, or from ~/.flagstone-private-words:
// one entry a line, "#" starts a comment, "allow-email: <address>" allows an
// address in commits and text. .github/privacy-check.json holds the public settings.
//
// Exit codes: 0 clean, 1 something matched, 2 the check could not run.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG = '.github/privacy-check.json';
const OWN_FILES = [CONFIG, '.github/privacy-check.mjs', '.github/workflows/privacy.yml'];
const MAX_SHOWN = 100;
// The one private repository that a game's plugin setting may name, as the
// SHA-256 of "owner/name", and only in this file.
const SETTINGS_FILE = '.claude/settings.json';
const SETTINGS_REPO = '82ad4ae945cb33c029a7123a4bd0f0eb841cb8a2c45a942106dfb1c051fbd348';

class CannotRun extends Error {}
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const KEYS = [
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /\bglpat-[A-Za-z0-9_-]{18,}/,
  /(?<![A-Za-z0-9-])sk-[A-Za-z0-9_-]{20,}|sk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{16,}/, // Anthropic, OpenAI
  /[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/, // Stripe
  /(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/,
  /AIza[A-Za-z0-9_-]{35}/,
  /xox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\bhooks\.slack\.com\/services\/T\w+\/B\w+\/\w+/,
  /\bdiscord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/,
  /npm_[A-Za-z0-9]{36}/,
  /dop_v1_[a-f0-9]{40,}/,
  /\bFlyV1 fm\d_/,
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY/,
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`<>${}]+:[^\s/@"'`<>${}]+@/i, // a name and password in a URL
];
// password = "...": a quoted or bare value of 12 or more characters with both
// letters and digits. References such as ${{ secrets.X }} or process.env.X don't match.
const ASSIGNED = /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*(["']?)([A-Za-z0-9+/_=!@#%^&*-]{12,})\1(?=[\s,;"']|$)/gi;
// A short one counts only in quotes, right after a name that can mean nothing else.
const SHORT = /(["']?)(?<![\w-])\w*(?:password|passwd|api[_-]?key|access[_-]?(?:key|token)|auth[_-]?token|client[_-]?secret)\1\s*[:=]\s*(["'])(?![$<{%])[^"'\s]{6,}\2/i;
const hasKey = (text) =>
  KEYS.some((key) => key.test(text)) ||
  SHORT.test(text) ||
  [...text.matchAll(ASSIGNED)].some(([, , value]) => /\d/.test(value) && /[a-z]/i.test(value));

// Any claude.ai page but these general ones, and the ids of sessions, chats and projects.
const CLAUDE_LINK = /\bclaude\.ai\/([^\s)>\]"'`]*)/gi;
const CLAUDE_PUBLIC = /^(?:$|(?:code|download|login|install|connect-github|customize(?:\/[\w/-]*)?)[/]?[.,;:]?$)/i;
const CLAUDE_ID = /\b(?:session|cse|cmsg|chan)_0[A-Za-z0-9]{15,}/;
const CLAUDE_OTHER = /\.claude\.site\b|\bclaude-session\s*:/i; // a published page, a commit's credit line
const hasClaudeLink = (text) =>
  CLAUDE_OTHER.test(text) ||
  CLAUDE_ID.test(text) || [...text.matchAll(CLAUDE_LINK)].some(([, path]) => !CLAUDE_PUBLIC.test(path));

// /home/<name>, /Users/<name> and C:\Users\<name>, but not a web page such as site/home/news.
const HOME = /(?<![\w.-])(?:\/var)?\/home\/\w|\/Users\/(?!(?:Shared|Public)\b)\w/;
const HOME_WINDOWS = /\b[a-z]:[\\/]+Users[\\/]+(?!(?:Public|Default|All Users)\b)\w/i;

/** The email addresses in a text. Looks around each "@", so a long line stays fast. */
export function emailsIn(text, binary = false) {
  const found = [];
  for (const match of text.matchAll(/@((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?![\p{L}\p{N}_-])/gu)) {
    const [local] = /[\p{L}\p{N}._%+-]*$/u.exec(text.slice(Math.max(0, match.index - 64), match.index));
    const domain = match[1].toLowerCase();
    if (!local || /^\d+\.\d/.test(domain) || /^\d+x\.\w+$/.test(domain)) continue; // zod@4.1.0-beta.rc, art@2x.png
    // In a picture's bytes, only what is very unlikely to be there by chance.
    if (binary && !(/^[\w.%+-]{3,}$/.test(local) && /^[a-z0-9.-]{3,}\.(?:com|org|net|edu|gov|io|dev|co|me|app|ai)$/.test(domain))) continue;
    found.push(`${local.toLowerCase()}@${domain}`);
  }
  return found;
}
// No-reply addresses, the login in GitHub's SSH links, and the domains that are reserved for examples.
const EMAIL_PUBLIC = /^(?:.+@users\.noreply\.github\.com|noreply@github\.com|noreply@anthropic\.com|git@github\.com)$|[@.]example\.(?:com|net|org)$|\.(?:example|test|invalid|localhost)$/;

// The line that says who asked for a change: with the name in bold, in a link, after an @ or after a colon.
const REQUESTER = /(?<![a-z])requested by:?\s*(?:\*\*|__|@\w|\[)|^\W*requested[- ]by:\s*\S/i;
// An issue or pull request <n> of a private repository, said in plain words.
const PRIVATE_ISSUE = /\b(?:issue|pull request|PR)s?\s+#?\d+\b[^\n]{0,60}\bprivate\s+(?:[\w-]+\s+){0,2}repo(?:sitory|sitories|s)?\b|\bprivate\s+(?:[\w-]+\s+){0,2}repo(?:sitory)?(?:'s)?\b[^\n]{0,40}(?:\s#\d+|\b(?:issue|pull request|PR)s?\s+#?\d+)\b/i;
// An engine issue <n>: the number may be the engine team's private one, and a reader can't
// tell. A link, or flagstone-engine#<n>, says that it is the public one.
const ENGINE_ISSUE = /(?<![\w/-])engine(?:[ -]team)?(?:['’]s)?[ -]*(?:(?:issues?|pull requests?|PRs?)\s+(?:numbers?\s+)?#?|#)\d/i;
const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|mp4|webm|mov|pdf)$/i;
// Marks that nobody sees: soft hyphens, zero-width characters.
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g;
// Files that are private whatever is in them.
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.(?!(?:example|sample|template)$)[^/]*)?|[^/]+\.(?:pem|key|p12|pfx|jks|keystore|db|sqlite3?)(?:-(?:wal|shm|journal))?|id_(?:rsa|dsa|ecdsa|ed25519)|\.?[\w-]*private-words)$/i;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The private words and allowed author addresses in the text of the secret. */
export function parseWords(text) {
  const words = [];
  const emails = [];
  for (const raw of (text ?? '').split(/\r?\n|;/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const allow = /^allow-email:\s*(\S+@\S+)$/i.exec(line);
    if (allow) {
      emails.push(allow[1].toLowerCase());
      continue;
    }
    const number = words.length + 1;
    const letters = line.replace(/[^\p{L}\p{N}]/gu, '').length;
    if (letters < 3 || /^allow-email/i.test(line))
      throw new CannotRun(`entry ${number} of the private words can't be used: it is under 3 letters, or an unfinished allow-email line`);
    // "two words" also finds two-words, two_words and TwoWords. A short word
    // must stand alone; from 5 letters on it is also found inside another.
    const body = line.split(/[\s_-]+/).filter(Boolean).map(escape).join('[\\s_-]*');
    const pattern = letters < 5 ? `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])` : body;
    words.push({ number, letters, plain: line.toLowerCase(), pattern: new RegExp(pattern, 'iu') });
  }
  return { words, emails };
}

export function readConfig(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new CannotRun(`${CONFIG} is not valid JSON`);
  }
  const { publicRepos = [], exceptions = [], requireWords = false, checkMain = false } = config;
  if (!Array.isArray(publicRepos) || !Array.isArray(exceptions) || typeof requireWords !== 'boolean' || typeof checkMain !== 'boolean')
    throw new CannotRun(`${CONFIG}: publicRepos and exceptions are lists, requireWords and checkMain are true or false`);
  for (const [i, e] of exceptions.entries()) {
    if (!['key', 'claude-link', 'home-path', 'email', 'requester', 'secret-file', 'private-repo', 'private-word'].includes(e.rule) || !e.file || /[*?]/.test(e.file) ||
        !/^[0-9a-f]{64}$/.test(e.sha256 ?? '') || !(e.why?.trim().length >= 10))
      throw new CannotRun(`${CONFIG}: exception ${i + 1} needs a rule, one exact file, the line's sha256 and a why`);
  }
  return { publicRepos: publicRepos.map((name) => name.toLowerCase()), exceptions, requireWords, checkMain };
}

/** Scans texts for one repository ("owner/name") and collects what it finds. */
export class Scanner {
  constructor({ repo, config, words, emails, plugin }) {
    this.repo = repo.toLowerCase();
    const [owner, name] = this.repo.split('/');
    this.config = config;
    this.emails = emails;
    this.words = words.filter((word) => word.plain !== name); // a repository may say its own name
    this.plugin = plugin && plugin !== name ? parseWords(plugin).words[0].pattern : undefined;
    this.repoLink = new RegExp(`(?<![\\w-])${escape(owner)}(?:\\.github\\.io)?/([\\w.-]+)`, 'gi');
    this.isEngine = /engine/.test(name); // its own numbers
    this.findings = [];
    this.pictures = new Set();
    this.excepted = 0;
  }

  /** The rules that a text breaks. */
  rules(raw, binary = false) {
    const found = [];
    const text = binary ? raw : raw.normalize('NFKC').replace(INVISIBLE, '');
    if (hasKey(text)) found.push(['key', 'a key, token or password']);
    if (hasClaudeLink(text)) found.push(['claude-link', 'a private claude.ai link or id']);
    if (HOME.test(text) || HOME_WINDOWS.test(text)) found.push(['home-path', 'a home folder that names its user']);
    if (emailsIn(text, binary).some((email) => !EMAIL_PUBLIC.test(email) && !this.emails.includes(email)))
      found.push(['email', 'an email address']);
    for (const [, name] of text.matchAll(this.repoLink)) {
      const full = `${this.repo.split('/')[0]}/${name.toLowerCase().replace(/\.+$/, '').replace(/\.git$/, '')}`;
      if (full === this.repo || this.config.publicRepos.includes(full)) continue;
      found.push(['private-repo', `a repository that ${CONFIG} doesn't list as public`]);
      break;
    }
    if (PRIVATE_ISSUE.test(text)) found.push(['private-repo', "a private repository's issue"]);
    else if (!this.isEngine && ENGINE_ISSUE.test(text)) found.push(['private-repo', "an engine issue's number without a link to the public issue"]);
    // Short words turn up by chance in a picture's bytes.
    const word = this.words.find((w) => (!binary || w.letters >= 5) && w.pattern.test(text));
    if (word) found.push(['private-word', `private word, entry ${word.number}`]);
    else if (this.plugin?.test(text)) found.push(['private-repo', "the private plugin's name"]);
    if (REQUESTER.test(text)) found.push(['requester', 'a "Requested by" line']);
    return found;
  }

  /** `where` names the place; its file, if any, is hidden when its own name matches. */
  add(rule, what, where) {
    const file = where.file && this.rules(where.file).length > 0 ? undefined : where.file;
    this.findings.push({ rule, what, ...where, file, hidden: where.file !== undefined && file === undefined });
  }

  line(text, where) {
    const seen = where.file === SETTINGS_FILE ? withoutPluginSetting(text) : text;
    const found = this.rules(seen);
    // Two words of one entry can stand on two lines, also in a comment.
    const { last } = this;
    this.last = { ...where, seen };
    if (last && last.file === where.file && last.commit === where.commit && last.part === where.part && last.line + 1 === where.line) {
      const both = `${last.seen.slice(-200).trimEnd()} ${seen.slice(0, 200).replace(/^[\s*#/>|-]+/, '')}`.normalize('NFKC').replace(INVISIBLE, '');
      const alone = (word) => word.pattern.test(last.seen) || word.pattern.test(seen);
      const word = this.words.find((w) => w.pattern.test(both) && !alone(w));
      if (word) found.push(['private-word', `private word, entry ${word.number}, that starts on the line before`]);
    }
    for (const [rule, what] of found) {
      if (this.isExcepted(rule, where.file, text.trim())) this.excepted++;
      else this.add(rule, what, where);
    }
  }

  isExcepted(rule, file, data) {
    return file !== undefined && this.config.exceptions.some((e) => e.rule === rule && e.file === file && e.sha256 === sha256(data));
  }

  text(text, where) {
    text.split(/\r?\n/).forEach((line, i) => this.line(line, { ...where, line: i + 1 }));
  }

  /** `read` gives the file's bytes, which an exception for a private kind of file needs. */
  path(file, where, read) {
    for (const [rule, what] of this.rules(file)) this.add(rule, `${what}, in a file's name`, { ...where, file });
    if (!SECRET_FILE.test(file)) return;
    if (this.isExcepted('secret-file', file, read() ?? '')) this.excepted++;
    else this.add('secret-file', 'a private kind of file, such as .env, a key or a database', { ...where, file });
  }

  /** A whole file: line by line, or its raw bytes when it isn't text. */
  blob(data, where) {
    if (!data.includes(0)) return this.text(data.toString('utf8'), where);
    const text = data.toString('latin1');
    const found = this.rules(text, true);
    // Some programs write two bytes a letter.
    const wide = text.replaceAll('\0', '');
    const word = this.words.find((w) => w.letters >= 5 && w.pattern.test(wide));
    if (word && !found.some(([rule]) => rule === 'private-word')) found.push(['private-word', `private word, entry ${word.number}`]);
    for (const [rule, what] of found) {
      if (this.isExcepted(rule, where.file, data)) this.excepted++;
      else this.add(rule, `${what}, inside a binary file`, where);
    }
  }

  person(role, name, email, where) {
    const address = email.toLowerCase();
    if (!/^[^@\s]+@users\.noreply\.github\.com$/.test(address) && address !== 'noreply@github.com' && !this.emails.includes(address))
      this.add('address', `the ${role} address is not GitHub's no-reply address or an allowed one`, where);
    for (const [rule, what] of this.rules(name)) this.add(rule, `${what}, in the ${role} name`, where);
  }

  message(text, where) {
    this.text(text, { ...where, part: 'message' });
    for (const [, email] of text.matchAll(/^co-authored-by:.*<([^<>]*)>\s*$/gim))
      if (email.toLowerCase() !== 'noreply@anthropic.com') this.person('co-author', '', email, where);
  }
}

/** Takes the allowed plugin setting out of a line of the settings file. */
function withoutPluginSetting(line) {
  return line.replace(/"([\w.-]+\/)?([\w.-]+)(?:@\2)?"/g, (all, owner, name) => {
    if (owner) return sha256((owner + name).toLowerCase()) === SETTINGS_REPO ? '""' : all;
    return sha256(name.toLowerCase()) === SETTINGS_NAME ? '""' : all;
  });
}
const SETTINGS_NAME = 'ebbd423ff6bd8189f0150e6ffa18146a8511ded6be41a3148276504017b5ff56';

/** The plugin's name, from the game's own setting, so that this script need not say it. */
function pluginName() {
  try {
    const { extraKnownMarketplaces = {} } = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'));
    return Object.keys(extraKnownMarketplaces).map((name) => name.toLowerCase()).find((name) => sha256(name) === SETTINGS_NAME);
  } catch {
    return undefined; // no settings file
  }
}

function git(args, { buffer = false, allowFail = false } = {}) {
  const run = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { maxBuffer: 2 ** 30 });
  if (run.error || run.status !== 0) {
    if (allowFail) return undefined;
    throw new CannotRun(`git ${args[0]} failed`); // its message could hold private text
  }
  return buffer ? run.stdout : run.stdout.toString('utf8');
}

const SHOW = ['show', '--format=', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--diff-merges=remerge'];

/** The files a commit adds or changes (not those it deletes), and which of them git can't show as text. */
function changedFiles(sha) {
  const fields = git([...SHOW, '--diff-filter=d', '--numstat', '-z', sha]).split('\0');
  const files = [];
  for (let i = 0; i < fields.length; i++) {
    const match = /^\n*(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
    if (!match) continue;
    const file = match[3] === '' ? fields[(i += 2)] : match[3]; // a rename: old, new
    files.push({ file, binary: match[1] === '-' });
  }
  return files;
}

/** The lines a patch adds, with their file and line number. */
export function* addedLines(patch) {
  let file;
  let line = 0;
  let left = 0; // lines still to come in this hunk
  let gone = 0;
  for (const text of patch.split('\n')) {
    if (left > 0 || gone > 0) {
      if (text.startsWith('+')) {
        yield { file, line: line++, text: text.slice(1) };
        left--;
        continue;
      }
      if (text.startsWith('-')) {
        gone--;
        continue;
      }
      if (text.startsWith(' ')) {
        line++;
        left--;
        gone--;
        continue;
      }
      if (text.startsWith('\\')) continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      gone = Number(hunk[1] ?? 1);
      line = Number(hunk[2]);
      left = Number(hunk[3] ?? 1);
    } else if (text.startsWith('+++ ')) file = unquote(text.slice(4).replace(/\t$/, ''));
  }
}
function unquote(path) {
  const plain = path.startsWith('"')
    ? path.slice(1, -1).replace(/\\(["\\tnr])/g, (_, c) => ({ t: '\t', n: '\n', r: '\r' })[c] ?? c)
    : path;
  return plain.replace(/^b\//, '');
}

/**
 * True for a merge or squash that GitHub made for the owner's account. GitHub
 * writes the account's profile name on those, and the owner keeps it there,
 * so that one name is not checked. Everything else in the commit is.
 */
export function isGitHubMerge(owner, { parents, ae, cn, ce, subject }) {
  const [, login] = /^(?:\d+\+)?([\w-]+)@users\.noreply\.github\.com$/i.exec(ae) ?? [];
  return cn === 'GitHub' && ce === 'noreply@github.com' && login?.toLowerCase() === owner.toLowerCase() &&
    (parents > 1 || / \(#\d+\)$/.test(subject));
}

function scanCommit(scanner, sha) {
  const commit = sha.slice(0, 10);
  const [parents, an, ae, cn, ce, body] = git(['show', '-s', '--format=%P%x00%an%x00%ae%x00%cn%x00%ce%x00%B', sha]).split('\0');
  const merge = isGitHubMerge(scanner.repo.split('/')[0], { parents: parents.split(' ').length, ae, cn, ce, subject: body.split('\n')[0] });
  scanner.person('author', merge ? '' : an, ae, { commit });
  scanner.person('committer', cn, ce, { commit });
  // "Merge pull request #7 from <owner>/<branch>" names a branch, not a repository.
  scanner.message(merge ? body.replace(/^(Merge pull request #\d+ from )[\w-]+\//, '$1') : body, { commit });
  for (const { file, binary } of changedFiles(sha)) {
    const read = () => git(['cat-file', 'blob', `${sha}:${file}`], { buffer: true, allowFail: true });
    scanner.path(file, { commit }, read);
    if (PICTURE.test(file)) scanner.pictures.add(scanner.rules(file).length ? 'a file whose name is hidden' : clean(file));
    if (!binary) continue;
    const data = read();
    if (data) scanner.blob(data, { commit, file });
  }
  for (const { file, line, text } of addedLines(git([...SHOW, '-p', '-U0', sha]))) scanner.line(text, { commit, file, line });
}

function scanTree(scanner) {
  for (const file of git(['ls-files', '-z']).split('\0').filter(Boolean)) {
    const read = () => git(['cat-file', 'blob', `:${file}`], { buffer: true, allowFail: true });
    scanner.path(file, {}, read);
    const data = read();
    if (data) scanner.blob(data, { file });
  }
}

const clean = (text) => text.replace(/[\x00-\x1f\x7f]/g, '?');
function place({ commit, file, line, part, hidden }) {
  const spot = hidden ? 'a file whose name is hidden because it matches too' : file ? clean(file) : part;
  return [commit && `commit ${commit}`, spot && (line ? `${spot}, line ${line}` : spot)].filter(Boolean).join(', ');
}

function report(scanner, inActions) {
  const data = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = (text) => data(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
  for (const finding of scanner.findings.slice(0, MAX_SHOWN)) {
    const text = `${place(finding)}: ${finding.what} [${finding.rule}]`;
    const at = finding.file ? ` file=${property(finding.file)}${finding.line ? `,line=${finding.line}` : ''}` : '';
    console.log(inActions ? `::error${at}::${data(text)}` : text);
  }
  const { length } = scanner.findings;
  if (length > MAX_SHOWN) console.log(`... and ${length - MAX_SHOWN} more.`);
  if (scanner.excepted) console.log(`${scanner.excepted} match(es) allowed by an exception in ${CONFIG}.`);
  if (length) {
    const kinds = Object.entries(Object.groupBy(scanner.findings, ({ rule }) => rule)).map(([rule, all]) => `${rule} ${all.length}`);
    console.log(`\nPrivacy check: ${length} match(es) (${kinds.join(', ')}). The text itself is not shown.`);
    console.log('A later commit does not remove a match: rewrite the commit it is in. If a key was pushed, replace the key first.');
  }
}

function ownRepo() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const url = git(['remote', 'get-url', 'origin'], { allowFail: true })?.trim() ?? '';
  const match = /[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!match) throw new CannotRun('no "origin" remote, so the repository has no owner and name');
  return match[1];
}

function loadWords() {
  if (process.env.PRIVATE_WORDS?.trim()) return process.env.PRIVATE_WORDS;
  const file = join(homedir(), '.flagstone-private-words');
  return !process.env.GITHUB_ACTIONS && existsSync(file) ? readFileSync(file, 'utf8') : '';
}

const commits = (...range) => git(['rev-list', '--reverse', ...range, '--']).split('\n').filter(Boolean);
const exists = (ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true }) !== undefined;

function installHook() {
  const hook = resolve(git(['rev-parse', '--git-path', 'hooks/pre-push']).trim());
  const text = '#!/bin/sh\n# flagstone privacy check\nexec node "$(git rev-parse --show-toplevel)/.github/privacy-check.mjs" --pre-push\n';
  if (existsSync(hook) && readFileSync(hook, 'utf8') !== text)
    throw new CannotRun('this clone already has another pre-push hook. Add the command to it: node .github/privacy-check.mjs --pre-push');
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, text);
  chmodSync(hook, 0o755);
  console.log('The privacy check now runs before each push from this clone.');
}

function main(args) {
  let [mode = '', value] = args;
  const known = { '': 0, '--base': 1, '--text': 1, '--tree': 0, '--history': 0, '--install-hook': 0, '--pre-push': -1, '--fingerprint': 1 };
  if (!(mode in known) || (known[mode] >= 0 && args.length !== known[mode] + (mode ? 1 : 0)))
    throw new CannotRun(`usage: privacy-check.mjs [${Object.keys(known).filter(Boolean).join(' | ')}]`);
  const input = mode === '--text' ? readFileSync(value === '-' ? 0 : value, 'utf8') : undefined;
  const top = git(['rev-parse', '--show-toplevel'], { allowFail: true })?.trim();
  if (!top) throw new CannotRun('not in a git repository');
  if (mode === '--fingerprint') {
    const [, file, line] = /^(.*?)(?::(\d+))?$/.exec(value);
    const data = readFileSync(file);
    const text = line && data.toString('utf8').split(/\r?\n/)[line - 1];
    if (line && text === undefined) throw new CannotRun('the file has no such line');
    return console.log(sha256(line ? text.trim() : data));
  }
  process.chdir(top);
  if (mode === '--install-hook') return installHook();

  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const event = inActions && !mode && process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
  const pull = event.pull_request;
  const config = readConfig(existsSync(CONFIG) ? readFileSync(CONFIG, 'utf8') : '{}');
  const onMain = inActions && !mode && process.env.GITHUB_EVENT_NAME === 'push';
  if (onMain) {
    if (!config.checkMain) return console.log(`The files on main are not checked: "checkMain" is not true in ${CONFIG}.`);
    mode = '--tree';
  }
  if (inActions && !mode && !pull) throw new CannotRun('this GitHub event is not a pull request or a push');
  const list = parseWords(loadWords());
  const scanner = new Scanner({ repo: ownRepo(), config, ...list, plugin: pluginName() });
  if (scanner.words.length === 0) {
    const outside = pull && pull.head.repo?.full_name !== pull.base.repo.full_name;
    const text = 'No private words were given, so names and other private words were NOT checked. Everything else was.';
    if (config.requireWords && !outside) {
      throw new CannotRun('the private list is missing on this machine, and ' + CONFIG + ' requires it. ' + (inActions
        ? 'Set it as the secret PRIVATE_WORDS of this repository (Settings, Secrets and variables, Actions), and pass it to this step as env. Dependabot has secrets of its own.'
        : "In a cloud session, set the environment variable PRIVATE_WORDS in the cloud environment's settings and start a new session. On your own machine, set it too, or put the list in ~/.flagstone-private-words. On GitHub, the check reads the repository's own secret."));
    }
    console.log(inActions ? `::warning::${text}` : `Warning: ${text}`);
  } else console.log(`Private list: read ${list.words.length} word(s) and ${list.emails.length} allowed address(es).`);

  if (mode === '--text') scanner.text(input, { part: 'the text' });
  else if (mode === '--tree') scanTree(scanner);
  else {
    if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true')
      throw new CannotRun('this clone is shallow. Run git fetch --unshallow, or set fetch-depth: 0 in the workflow');
    let shas;
    if (mode === '--history') shas = commits('HEAD');
    else if (mode === '--pre-push') {
      // git gives "<local ref> <local sha> <remote ref> <remote sha>" for each ref.
      const refs = readFileSync(0, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' '));
      const pushed = refs.filter(([, sha]) => !/^0+$/.test(sha));
      for (const [, , ref] of pushed) scanner.text(ref, { part: 'the branch or tag name' });
      shas = pushed.length ? commits(...pushed.map(([, sha]) => sha), '--not', '--remotes') : [];
    } else if (pull) {
      shas = commits(pull.head.sha, `^${pull.base.sha}`);
      scanner.text(pull.title, { part: 'the title' });
      scanner.text(pull.body ?? '', { part: 'the description' });
      scanner.text(pull.head.ref, { part: 'the branch name' });
    } else {
      const base = mode === '--base' ? value : ['origin/HEAD', 'origin/main'].find(exists);
      if (!base || !exists(base)) throw new CannotRun('no base to compare with. Fetch main, or give --base <ref>');
      shas = commits('HEAD', `^${base}`);
      scanner.text(git(['rev-parse', '--abbrev-ref', 'HEAD']).trim(), { part: 'the branch name' });
      if (git(['status', '--porcelain'])) console.log('Note: uncommitted changes are not checked.');
    }
    for (const sha of shas) scanCommit(scanner, sha);
    const own = new Set(shas.flatMap((sha) => changedFiles(sha)).map(({ file }) => file).filter((file) => OWN_FILES.includes(file)));
    if (own.size && mode !== '--history') {
      const text = `This changes the check itself (${[...own].join(', ')}). Anything that loosens it needs the owner's yes.`;
      console.log(inActions ? `::notice::${text}` : `Note: ${text}`);
    }
    console.log(`Checked ${shas.length} commit(s).`);
    if (scanner.pictures.size && mode !== '--history') {
      const text = `${scanner.pictures.size} changed picture(s), video(s) or PDF(s). No check can read what they show, so look at each one:`;
      console.log(inActions ? `::notice::${text} see this step's log.\n${text}` : text);
      for (const file of scanner.pictures) console.log(`  ${file}`);
    }
  }
  if (onMain && scanner.findings.length)
    console.log(`::error::${scanner.findings.length} match(es) in the files on main. Run "node .github/privacy-check.mjs --tree" to see where.`);
  else report(scanner, inActions);
  if (scanner.findings.length) process.exitCode = 1;
  else console.log('Privacy check: nothing found.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    // Other errors can quote a file, so only their kind is printed.
    const text = `Privacy check could not run: ${error instanceof CannotRun ? error.message : `${error.name} ${error.code ?? ''}`.trim()}`;
    console.log(process.env.GITHUB_ACTIONS === 'true' ? `::error::${text}` : text);
    process.exitCode = 2;
  }
}
