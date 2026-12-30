/** Speech over a head: characters a line, lines, and how long it shows. */
const WIDTH = 40;
const LINES = 6;
const MS = 2500;
const MS_PER_CHARACTER = 50;

/** Breaks a line of speech at spaces (a longer word anywhere); what does not fit in `LINES` ends in "...". */
export function wrapSpeech(text: string): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    let rest = [...word];
    const room = WIDTH - [...line].length - 1;
    if (line !== '' && rest.length <= room) {
      line += ` ${word}`;
      continue;
    }
    if (line !== '') lines.push(line);
    while (rest.length > WIDTH) {
      lines.push(rest.slice(0, WIDTH).join(''));
      rest = rest.slice(WIDTH);
    }
    line = rest.join('');
  }
  if (line !== '') lines.push(line);
  if (lines.length <= LINES) return lines.join('\n');
  const last = [...(lines[LINES - 1] ?? '')].slice(0, WIDTH - 3).join('');
  return [...lines.slice(0, LINES - 1), `${last}...`].join('\n');
}

/** How long a line of speech shows: longer for more to read. */
export function speechMs(text: string): number {
  const shown = Math.min([...text].length, WIDTH * LINES);
  return MS + Math.max(0, shown - WIDTH) * MS_PER_CHARACTER;
}
