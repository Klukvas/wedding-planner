import { Codec, InvalidList, type List } from './format.js';

export function number(value: string | undefined) {
  if (!value || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InvalidList();
  return Number(value);
}

/** Each frame is a decimal byte count, LF, then exactly those bytes. No shell variable holds binary. */
export function input(data: Buffer, count: number, withSql = false) {
  let offset = 0;
  function frame() {
    const end = data.indexOf(10, offset);
    if (end < 0) throw new InvalidList();
    const length = number(data.toString('latin1', offset, end));
    offset = end + 1 + length;
    if (offset > data.length) throw new InvalidList();
    return data.subarray(end + 1, offset);
  }
  const codec = new Codec(frame());
  const lists: List[] = [];
  for (let i = 0; i < count; i++) lists.push(codec.decode(frame()));
  if (!withSql && offset !== data.length) throw new InvalidList();
  return { codec, lists, sql: data.toString('utf8', offset) };
}
