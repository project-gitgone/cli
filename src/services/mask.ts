import { StringDecoder } from 'node:string_decoder';
import { Transform } from 'node:stream';

export const MASK = '••••••';
const MIN_LENGTH = 6;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function maskableValues(secrets: Record<string, string>) {
  const values = new Set<string>();
  for (const raw of Object.values(secrets)) {
    for (const value of [raw, raw.trim()]) {
      if (value.length >= MIN_LENGTH && !/^(true|false)$/i.test(value)) values.add(value);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function createMasker(values: string[]) {
  if (values.length === 0) return null;
  const pattern = new RegExp(values.map(escape).join('|'), 'g');
  const hold = values[0].length - 1;
  let carry = '';
  const decoder = new StringDecoder('utf8');

  const mask = (text: string) => text.replace(pattern, MASK);

  const partialTail = (text: string) => {
    for (let size = Math.min(hold, text.length); size > 0; size--) {
      const tail = text.slice(-size);
      if (values.some((value) => value.startsWith(tail))) return size;
    }
    return 0;
  };

  const split = (text: string) => {
    let cut = text.length - partialTail(text);
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (match.index < cut && end > cut) cut = end;
    }
    return [text.slice(0, cut), text.slice(cut)] as const;
  };

  return new Transform({
    transform(chunk, _encoding, done) {
      const [ready, rest] = split(carry + decoder.write(chunk));
      carry = rest;
      done(null, ready ? mask(ready) : undefined);
    },
    flush(done) {
      const rest = carry + decoder.end();
      carry = '';
      done(null, rest ? mask(rest) : undefined);
    },
  });
}
