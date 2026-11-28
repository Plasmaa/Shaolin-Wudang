let lastId = 0;

/**
 * Generate a strictly increasing positive safe integer ID:
 * Date.now() * 1000 + random(0..999), bumped to lastId + 1 if not greater.
 */
export function newId(): number {
  const candidate = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const next = candidate > lastId ? candidate : lastId + 1;
  lastId = next;
  return next;
}
