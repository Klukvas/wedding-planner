import { Codec, InvalidList, MAX_JOURNAL_BYTES, MAX_LIST_BYTES } from './format.js';

export class OversizedJournal extends InvalidList {}

export function number(value: string | undefined) {
  if (!value || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InvalidList();
  return Number(value);
}

/** A decimal byte count, LF, then exactly those bytes. Never buffer the rest of the pipe. */
export async function input(source: AsyncIterable<Buffer>) {
  const chunks = source[Symbol.asyncIterator]();
  let chunk: Buffer = Buffer.alloc(0);
  let scratch = Buffer.alloc(0);
  async function more() {
    while (!chunk.length) {
      const next = await chunks.next();
      if (next.done) return false;
      chunk = next.value;
    }
    return true;
  }
  async function frame(limit = MAX_LIST_BYTES, journal?: string) {
    let header = '';
    for (;;) {
      if (!(await more())) throw new InvalidList();
      const byte = chunk[0]!;
      chunk = chunk.subarray(1);
      if (byte === 10) break;
      if (header.length >= 16) throw new InvalidList();
      header += String.fromCharCode(byte);
    }
    const size = number(header);
    if (size > limit) {
      if (journal) throw new OversizedJournal(journal + ' is too large for this release');
      throw new InvalidList();
    }
    // The codec consumes each frame synchronously. Reuse its allocation across the window.
    if (scratch.length < size) scratch = Buffer.allocUnsafe(size > limit / 2 ? limit : size);
    const data = scratch.subarray(0, size);
    for (let at = 0; at < size;) {
      if (!(await more())) throw new InvalidList();
      const n = chunk.copy(data, at);
      chunk = chunk.subarray(n);
      at += n;
    }
    return data;
  }
  const codec = new Codec(await frame(1024 ** 2));
  async function end() {
    if (await more()) throw new InvalidList();
  }
  async function* lists(count: number, warn?: () => void) {
    try {
      for (let i = 0; i < count; i++) {
        const data = await frame();
        try {
          yield codec.decode(data);
        } catch (error) {
          if (!warn || !(error instanceof InvalidList)) throw error;
          warn();
        }
      }
      await end();
    } catch (error) {
      // Lost framing in optional history: no further candidate is safe to use.
      if (!warn || !(error instanceof InvalidList)) throw error;
      warn();
      while (await more()) chunk = Buffer.alloc(0);
    }
  }
  async function* survivors(names: string[], invalid?: (index: number) => void) {
    for (const [index, name] of names.entries()) {
      try {
        const key = await frame(1024 ** 2);
        if (!!key.length !== name.endsWith('.enc')) throw new InvalidList();
        const list = new Codec(key).decode(await frame());
        const suffix = list.kind === 'manifest' ? 'list' : 'unfinished';
        if (name !== list.stamp + '.' + suffix + (key.length ? '.enc' : ''))
          throw new InvalidList();
        yield list;
      } catch (error) {
        invalid?.(index);
        throw error;
      }
    }
    await end();
  }
  async function sql() {
    const tail: Buffer[] = [];
    while (await more()) {
      tail.push(chunk);
      chunk = Buffer.alloc(0);
    }
    return Buffer.concat(tail).toString('utf8');
  }
  return {
    codec,
    frame,
    journal: (name: string) => frame(MAX_JOURNAL_BYTES, name),
    list: async () => codec.decode(await frame()),
    lists,
    survivors,
    end,
    sql,
  };
}
