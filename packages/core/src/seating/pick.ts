export interface TableSeat {
  index: number;
  x: number;
  y: number;
}

const between = (a: TableSeat, b: TableSeat) => Math.hypot(a.x - b.x, a.y - b.y);

/** Takes the free seat nearest to those already chosen, ties to the lower index. */
function grow(free: readonly TableSeat[], seeds: readonly TableSeat[], count: number) {
  const rest = [...free];
  const distance = rest.map((s) => Math.min(...seeds.map((seed) => between(s, seed))));
  const chosen: TableSeat[] = [];
  let spread = 0;
  while (chosen.length < count) {
    let next = 0;
    for (let i = 1; i < rest.length; i += 1) {
      if (distance[i]! < distance[next]! - 0.5) next = i;
    }
    const [seat] = rest.splice(next, 1);
    spread += distance.splice(next, 1)[0]!;
    chosen.push(seat!);
    rest.forEach((s, i) => {
      distance[i] = Math.min(distance[i]!, between(s, seat!));
    });
  }
  return { indexes: chosen.map((s) => s.index).sort((a, b) => a - b), spread };
}

/**
 * `count` free seats that sit close together, or close to `near` (family already at the table).
 * Null when the table has too few free seats.
 */
export function pickSeats(
  seats: readonly TableSeat[],
  occupied: ReadonlySet<number>,
  count: number,
  near: readonly TableSeat[] = [],
): number[] | null {
  const free = seats.filter((s) => !occupied.has(s.index)).sort((a, b) => a.index - b.index);
  if (free.length < count) return null;
  if (count <= 0) return [];
  if (count === free.length) return free.map((s) => s.index);
  if (near.length > 0) return grow(free, near, count).indexes;
  let best: ReturnType<typeof grow> | null = null;
  for (const start of free) {
    const rest = free.filter((s) => s !== start);
    const group = grow(rest, [start], count - 1);
    if (!best || group.spread < best.spread - 0.5) {
      best = {
        indexes: [...group.indexes, start.index].sort((a, b) => a - b),
        spread: group.spread,
      };
    }
  }
  return best!.indexes;
}
