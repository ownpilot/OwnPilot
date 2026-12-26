/** Collections that forget their oldest entry instead of growing without end. */

export function boundedSetAdd<T>(set: Set<T>, value: T, maxSize: number): void {
  if (maxSize <= 0) return;
  if (set.has(value)) return;
  if (set.size >= maxSize) set.delete(set.values().next().value!);
  set.add(value);
}

export function boundedMapSet<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (maxSize <= 0) return;
  if (!map.has(key) && map.size >= maxSize) map.delete(map.keys().next().value!);
  map.set(key, value);
}
