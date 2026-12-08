import dotenv from 'dotenv';
export type EnvIssue = { line: number; message: string };

const NAME = /^[\w.-]+$/;
const QUOTES = new Set(['"', "'", '`']);
const ASSIGNMENT = /^\s*(?:export\s+)?([^=]*?)\s*=(.*)$/;

const splitLines = (content: string) => content.replace(/\r\n/g, '\n').split('\n');

export const sameEnv = (a: string, b: string) =>
  a.replace(/\r\n/g, '\n').replace(/\s+$/, '') === b.replace(/\r\n/g, '\n').replace(/\s+$/, '');

export const variableName = (line: string) => {
  const match = line.match(ASSIGNMENT);
  return match && NAME.test(match[1]) ? match[1] : null;
};

function closingQuote(text: string, quote: string, from: number) {
  for (let index = from; index < text.length; index++) {
    if (text[index] === '\\' && quote === '"') {
      index++;
      continue;
    }
    if (text[index] === quote) return index;
  }
  return -1;
}

export function validateEnv(content: string): EnvIssue[] {
  const lines = splitLines(content);
  const issues: EnvIssue[] = [];
  const seen = new Map<string, number>();

  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const trimmed = lines[index].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = lines[index].match(ASSIGNMENT);
    if (!match) {
      issues.push({ line: lineNumber, message: 'expected NAME=value' });
      continue;
    }
    const [, name, rawValue] = match;
    if (!NAME.test(name)) {
      issues.push({ line: lineNumber, message: name ? `invalid variable name "${name}"` : 'missing variable name' });
      continue;
    }
    const previous = seen.get(name);
    if (previous !== undefined) issues.push({ line: lineNumber, message: `"${name}" is already defined on line ${previous}` });
    else seen.set(name, lineNumber);

    const value = rawValue.trimStart();
    const quote = value[0];
    if (!QUOTES.has(quote)) continue;

    let text = value;
    let end = closingQuote(text, quote, 1);
    let last = index;
    while (end === -1 && last + 1 < lines.length) {
      last++;
      text += `\n${lines[last]}`;
      end = closingQuote(text, quote, 1);
    }
    if (end === -1) {
      issues.push({ line: lineNumber, message: `the value of "${name}" has no closing ${quote}` });
      break;
    }
    const after = text.slice(end + 1).trim();
    if (after && !after.startsWith('#')) {
      issues.push({ line: last + 1, message: `unexpected text after the closing ${quote} of "${name}"` });
    }
    index = last;
  }
  return issues;
}

export type Conflict = { names: string[]; base: string[]; ours: string[]; theirs: string[] };
export type Resolution = 'ours' | 'theirs';

function lcsMatches(a: string[], b: string[]) {
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const matches = new Array<number>(a.length).fill(-1);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      matches[i] = j;
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
    else j++;
  }
  return matches;
}

const sameLines = (a: string[], b: string[]) => a.length === b.length && a.every((line, index) => line === b[index]);

const names = (lines: string[]) => lines.map(variableName).filter((name): name is string => name !== null);

const isNote = (line: string) => !line.trim() || line.trim().startsWith('#');

const byVariable = (lines: string[]) => {
  const found = new Set<string>();
  for (const line of lines) {
    if (isNote(line)) continue;
    const name = variableName(line);
    if (name === null || found.has(name)) return false;
    found.add(name);
  }
  return true;
};

const byName = (lines: string[]) =>
  new Map(lines.flatMap((line) => {
    const name = isNote(line) ? null : variableName(line);
    return name === null ? [] : [[name, line] as const];
  }));

async function mergeHunk(
  baseChunk: string[],
  ourChunk: string[],
  theirChunk: string[],
  resolve: (conflict: Conflict) => Promise<Resolution>,
) {
  const base = byName(baseChunk);
  const ours = byName(ourChunk);
  const theirs = byName(theirChunk);
  let conflicts = 0;

  const pick = async (name: string) => {
    const [b, o, t] = [base.get(name), ours.get(name), theirs.get(name)];
    if (t === b || o === t) return o;
    if (o === b) return t;
    conflicts++;
    const choice = await resolve({
      names: [name],
      base: b === undefined ? [] : [b],
      ours: o === undefined ? [] : [o],
      theirs: t === undefined ? [] : [t],
    });
    return choice === 'ours' ? o : t;
  };

  const keepNote = (line: string) =>
    baseChunk.includes(line) ? ourChunk.includes(line) && theirChunk.includes(line) : true;

  const lines: string[] = [];
  for (const line of ourChunk) {
    if (isNote(line)) {
      if (keepNote(line)) lines.push(line);
      continue;
    }
    const chosen = await pick(variableName(line)!);
    if (chosen !== undefined) lines.push(chosen);
  }
  for (const [name] of base) {
    if (ours.has(name)) continue;
    const chosen = await pick(name);
    if (chosen !== undefined) lines.push(chosen);
  }
  for (const line of theirChunk) {
    if (isNote(line)) {
      if (!ourChunk.includes(line) && !baseChunk.includes(line)) lines.push(line);
      continue;
    }
    const name = variableName(line)!;
    if (!ours.has(name) && !base.has(name)) lines.push(line);
  }
  return { lines, conflicts };
}

const toLines = (content: string) => {
  const normalized = content.replace(/\r\n/g, '\n');
  return normalized === '' ? [] : normalized.replace(/\n$/, '').split('\n');
};

export async function mergeEnv(
  base: string,
  ours: string,
  theirs: string,
  resolve: (conflict: Conflict) => Promise<Resolution>,
) {
  const baseLines = toLines(base);
  const ourLines = toLines(ours);
  const theirLines = toLines(theirs);
  const toOurs = lcsMatches(baseLines, ourLines);
  const toTheirs = lcsMatches(baseLines, theirLines);

  const merged: string[] = [];
  let conflicts = 0;
  let previous = { base: -1, ours: -1, theirs: -1 };

  const settle = async (next: { base: number; ours: number; theirs: number }) => {
    const baseChunk = baseLines.slice(previous.base + 1, next.base);
    const ourChunk = ourLines.slice(previous.ours + 1, next.ours);
    const theirChunk = theirLines.slice(previous.theirs + 1, next.theirs);
    if (sameLines(ourChunk, baseChunk) || sameLines(ourChunk, theirChunk)) merged.push(...theirChunk);
    else if (sameLines(theirChunk, baseChunk)) merged.push(...ourChunk);
    else if (byVariable(baseChunk) && byVariable(ourChunk) && byVariable(theirChunk)) {
      const hunk = await mergeHunk(baseChunk, ourChunk, theirChunk, resolve);
      conflicts += hunk.conflicts;
      merged.push(...hunk.lines);
    } else {
      conflicts++;
      const choice = await resolve({
        names: [...new Set([...names(ourChunk), ...names(theirChunk)])],
        base: baseChunk,
        ours: ourChunk,
        theirs: theirChunk,
      });
      merged.push(...(choice === 'ours' ? ourChunk : theirChunk));
    }
    previous = next;
  };

  for (let index = 0; index < baseLines.length; index++) {
    if (toOurs[index] === -1 || toTheirs[index] === -1) continue;
    if (toOurs[index] <= previous.ours || toTheirs[index] <= previous.theirs) continue;
    await settle({ base: index, ours: toOurs[index], theirs: toTheirs[index] });
    merged.push(baseLines[index]);
  }
  await settle({ base: baseLines.length, ours: ourLines.length, theirs: theirLines.length });

  const content = merged.length ? `${merged.join('\n')}\n` : '';
  return { content, conflicts };
}

const SAFE_VALUE = /^[\w@%+=:,./-]*$/;

export const formatValue = (value: string) => {
  if (SAFE_VALUE.test(value)) return value;
  const candidates = [`'${value}'`, `"${value.replace(/\n/g, '\\n')}"`, `\`${value}\``];
  const found = candidates.find(
    (candidate) =>
      validateEnv(`VALUE=${candidate}`).length === 0 && dotenv.parse(`VALUE=${candidate}`).VALUE === value,
  );
  if (found === undefined) throw new Error('This value cannot be written to a .env file: it mixes every kind of quote.');
  return found;
};

function variableSpan(lines: string[], name: string) {
  for (let index = 0; index < lines.length; index++) {
    if (variableName(lines[index]) !== name) continue;
    const value = lines[index].match(ASSIGNMENT)![2].trimStart();
    const quote = value[0];
    if (!QUOTES.has(quote)) return { start: index, end: index };
    let text = value;
    let last = index;
    while (closingQuote(text, quote, 1) === -1 && last + 1 < lines.length) {
      last++;
      text += `\n${lines[last]}`;
    }
    return { start: index, end: last };
  }
  return null;
}

export function setVariables(content: string, values: Record<string, string>) {
  const lines = splitLines(content);
  for (const [name, value] of Object.entries(values)) {
    const span = variableSpan(lines, name);
    const line = `${name}=${formatValue(value)}`;
    if (span) lines.splice(span.start, span.end - span.start + 1, line);
    else {
      let at = lines.length;
      while (at > 0 && !lines[at - 1].trim()) at--;
      lines.splice(at, 0, line);
    }
  }
  return lines.join('\n');
}
