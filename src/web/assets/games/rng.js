// Deterministic, seedable PRNG shared by the browser games. State is carried
// explicitly so a snapshot can be restored exactly.
export function createRng(seed = 1) {
  let state = seed >>> 0 || 1;
  return {
    next() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 0x100000000;
    },
    int(max) {
      return Math.floor(this.next() * max);
    },
    save() {
      return state;
    },
    restore(value) {
      state = value >>> 0 || 1;
    },
  };
}
