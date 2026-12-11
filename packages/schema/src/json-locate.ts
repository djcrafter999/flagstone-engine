/**
 * Finds the 1-based line where the value at a JSON pointer starts, by
 * scanning the text. Used to put line numbers on problems. Returns
 * undefined for invalid JSON or a pointer that does not exist.
 */
export function lineOfPointer(text: string, pointer: string): number | undefined {
  const target =
    pointer === '' || pointer === '/'
      ? []
      : pointer
          .slice(1)
          .split('/')
          .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let i = 0;
  let line = 1;
  const ws = (): void => {
    while (i < text.length) {
      const c = text[i];
      if (c === '\n') line++;
      else if (c !== ' ' && c !== '\t' && c !== '\r') break;
      i++;
    }
  };
  const str = (): string => {
    let out = '';
    i++; // opening quote
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
      } else out += text[i++];
    }
    i++;
    return out;
  };
  // Skips one value; when `depth` is the target depth and path matches, returns its line.
  const value = (depth: number): number | undefined => {
    ws();
    const start = line;
    if (depth === target.length) return start;
    const c = text[i];
    if (c === '{') {
      i++;
      for (;;) {
        ws();
        if (text[i] === '}') {
          i++;
          return undefined;
        }
        if (text[i] !== '"') return undefined;
        const key = str();
        ws();
        i++; // colon
        if (key === target[depth]) return value(depth + 1);
        skip();
        ws();
        if (text[i] === ',') i++;
      }
    }
    if (c === '[') {
      i++;
      for (let index = 0; ; index++) {
        ws();
        if (text[i] === ']') {
          i++;
          return undefined;
        }
        if (String(index) === target[depth]) return value(depth + 1);
        skip();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] !== ']') return undefined;
      }
    }
    return undefined;
  };
  const skip = (): void => {
    ws();
    const c = text[i];
    if (c === '"') {
      str();
      return;
    }
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      i++;
      for (;;) {
        ws();
        if (i >= text.length) return;
        if (text[i] === close) {
          i++;
          return;
        }
        if (c === '{') {
          str();
          ws();
          i++;
        }
        skip();
        ws();
        if (text[i] === ',') i++;
      }
    }
    while (i < text.length && !/[\s,}\]]/.test(text[i] ?? '')) i++;
  };
  return value(0);
}

/** The 1-based line of a character offset. */
export function lineOfOffset(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}
