/** Binary min-heap of integer ids keyed by a float priority. */
export class MinHeap {
  private ids: number[] = [];
  private keys: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  push(id: number, key: number): void {
    const ids = this.ids;
    const keys = this.keys;
    let i = ids.length;
    ids.push(id);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      ids[i] = ids[p]!;
      keys[i] = keys[p]!;
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }

  /** Removes and returns the id with the smallest key. Undefined when empty. */
  pop(): number | undefined {
    const ids = this.ids;
    const keys = this.keys;
    if (ids.length === 0) return undefined;
    const top = ids[0];
    const lastId = ids.pop()!;
    const lastKey = keys.pop()!;
    const n = ids.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && keys[r]! < keys[l]! ? r : l;
        if (keys[c]! >= lastKey) break;
        ids[i] = ids[c]!;
        keys[i] = keys[c]!;
        i = c;
      }
      ids[i] = lastId;
      keys[i] = lastKey;
    }
    return top;
  }
}

/** Binary min-heap of integer ids with float keys in preallocated typed arrays: faster for millions of items. */
export class TypedMinHeap {
  private ids: Int32Array;
  private keys: Float64Array;
  private n = 0;

  constructor(capacity: number) {
    this.ids = new Int32Array(Math.max(1, capacity));
    this.keys = new Float64Array(Math.max(1, capacity));
  }

  get size(): number {
    return this.n;
  }

  push(id: number, key: number): void {
    if (this.n === this.ids.length) {
      const ids = new Int32Array(this.n * 2);
      const keys = new Float64Array(this.n * 2);
      ids.set(this.ids);
      keys.set(this.keys);
      this.ids = ids;
      this.keys = keys;
    }
    const ids = this.ids;
    const keys = this.keys;
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      ids[i] = ids[p]!;
      keys[i] = keys[p]!;
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }

  /** Removes and returns the id with the smallest key; -1 when empty. */
  pop(): number {
    if (this.n === 0) return -1;
    const ids = this.ids;
    const keys = this.keys;
    const top = ids[0]!;
    const n = --this.n;
    if (n > 0) {
      const lastId = ids[n]!;
      const lastKey = keys[n]!;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && keys[r]! < keys[l]! ? r : l;
        if (keys[c]! >= lastKey) break;
        ids[i] = ids[c]!;
        keys[i] = keys[c]!;
        i = c;
      }
      ids[i] = lastId;
      keys[i] = lastKey;
    }
    return top;
  }
}

/**
 * A queue for shortest-way searches where no step costs less than `step`: ids
 * lie in buckets that wide, taken bucket by bucket, in any order within one.
 * That order is good enough for Dijkstra, and much faster than a heap.
 */
export class BucketQueue {
  private static readonly SIZE = 2048;
  private readonly buckets: Int32Array[] = Array.from({ length: BucketQueue.SIZE }, () => new Int32Array(64));
  private readonly filled = new Int32Array(BucketQueue.SIZE);
  private inverse = 1;
  private at = 0;
  private n = 0;

  /** Empty it, for a search with this shortest step. */
  reset(step: number): void {
    if (this.n > 0) this.filled.fill(0);
    this.inverse = 1 / step;
    this.at = 0;
    this.n = 0;
  }

  push(id: number, key: number): void {
    let b = Math.floor(key * this.inverse);
    if (b < this.at) b = this.at;
    // Further ahead than there are buckets: they come out too early, and are put back (`early`).
    else if (b - this.at >= BucketQueue.SIZE) b = this.at + BucketQueue.SIZE - 1;
    b %= BucketQueue.SIZE;
    const k = this.filled[b]!;
    let bucket = this.buckets[b]!;
    if (k === bucket.length) {
      const wider = new Int32Array(2 * k);
      wider.set(bucket);
      this.buckets[b] = bucket = wider;
    }
    bucket[k] = id;
    this.filled[b] = k + 1;
    this.n++;
  }

  /** Removes and returns an id from the lowest bucket; -1 when empty. */
  pop(): number {
    if (this.n === 0) return -1;
    let b = this.at % BucketQueue.SIZE;
    while (this.filled[b] === 0) {
      this.at++;
      b = this.at % BucketQueue.SIZE;
    }
    this.n--;
    return this.buckets[b]![--this.filled[b]!]!;
  }

  /** Whether an id with this key came out before its turn, and must be pushed again. */
  early(key: number): boolean {
    return Math.floor(key * this.inverse) > this.at;
  }
}
