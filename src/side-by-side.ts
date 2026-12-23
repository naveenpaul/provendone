/** Never more than this many at a time. */
export const FOUR = [1, 2, 3, 4];

/** Works through a list, with one item at a time in each slot. Results keep the order of the list. */
export async function sideBySide<T, S, R>(items: T[], slots: S[], work: (item: T, slot: S) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  const waiting = items.entries(); // Shared, so each item is taken once.
  await Promise.all(slots.map(async (slot) => {
    for (const [index, item] of waiting) results[index] = await work(item, slot);
  }));
  return results;
}
