import { isDeepStrictEqual } from 'node:util';
import { mergeJournal, parseJournal } from '../privacy/journal.js';
import { Codec, InvalidList, digest, stamp, verifyJournal } from './format.js';
import type { input } from './input.js';

/** Without a list, the selected journal must already contain everything a merge would restore. */
export async function checkCumulative(
  reader: Awaited<ReturnType<typeof input>>,
  history: string[],
) {
  const selected = mergeJournal([], parseJournal((await reader.frame()).toString('utf8')));
  function includes(data: Buffer) {
    // Overlay the known entries so a changed target cannot hide behind the same request id.
    // Pending entries still inherit any later execution or cancellation from selected.
    const merged = mergeJournal(selected, parseJournal(data.toString('utf8')));
    if (!isDeepStrictEqual(merged, selected)) throw new InvalidList();
  }
  includes(await reader.frame()); // The dump's own journal, even for a legacy pair.
  for (const id of history) {
    // A directory may contain both plain and encrypted backups. Consume one list at a time.
    const codec = new Codec(await reader.frame(1024 ** 2));
    const list = codec.decode(await reader.frame());
    const journal = await reader.frame();
    verifyJournal(list, stamp.parse(id), digest(journal));
    includes(journal);
  }
  await reader.end();
}
