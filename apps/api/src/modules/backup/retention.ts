import { InvalidList, stamp } from './format.js';

/**
 * Only the host can see the pairs and the lists. One line per stamp, in the host's order:
 * set (pair with manifest), pair, or other (including unfinished work). Return one keep bit
 * per line so a shell need never interpret filenames supplied by a worker.
 */
export function retention(inventory: string, now: Date) {
  const cutoff =
    new Date(+now - 30 * 86_400_000).toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';
  let newestPair = '';
  let newestSet = '';
  if (!inventory) return '';
  if (!inventory.endsWith('\n')) throw new InvalidList();
  const rows = inventory
    .slice(0, -1)
    .split('\n')
    .map((line) => {
      const match = /^(set|pair|other) (.+)$/.exec(line);
      if (!match) throw new InvalidList();
      const id = stamp.parse(match[2]);
      const kind = match[1];
      if (kind !== 'other' && id > newestPair) newestPair = id;
      if (kind === 'set' && id > newestSet) newestSet = id;
      return { kind, id };
    });
  return rows
    .map(({ kind, id }) =>
      id >= cutoff || (kind !== 'other' && (id === newestPair || id === newestSet)) ? '1' : '0',
    )
    .join('');
}
