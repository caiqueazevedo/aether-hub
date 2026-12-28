const MASK = 0xffffffff;

export function hash32(text, seed = 0x811c9dc5) {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x2c1b3c6d) >>> 0;
  hash ^= hash >>> 12;
  return hash >>> 0;
}

export function shingles(tokens, size = 5) {
  const set = new Set();
  if (tokens.length < size) {
    if (tokens.length) set.add(tokens.join(' '));
    return set;
  }
  for (let index = 0; index + size <= tokens.length; index += 1) set.add(tokens.slice(index, index + size).join(' '));
  return set;
}

export function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared += 1;
  return shared / (a.size + b.size - shared);
}

const SEEDS = Array.from({ length: 128 }, (_, index) => hash32(`seed-${index}`));

export function minhash(set, permutations = 128) {
  const signature = new Uint32Array(permutations).fill(MASK);
  for (const item of set) {
    const base = hash32(item);
    for (let index = 0; index < permutations; index += 1) {
      const value = (Math.imul(base ^ SEEDS[index], 0x9e3779b1) ^ (base >>> 7)) >>> 0;
      if (value < signature[index]) signature[index] = value;
    }
  }
  return signature;
}

export function minhashSimilarity(a, b) {
  let equal = 0;
  for (let index = 0; index < a.length; index += 1) if (a[index] === b[index]) equal += 1;
  return equal / a.length;
}

export function simhash(set) {
  const counts = new Array(64).fill(0);
  for (const item of set) {
    const parts = [hash32(item), hash32(item, 0x9747b28c)];
    for (let bit = 0; bit < 64; bit += 1) counts[bit] += (parts[bit >> 5] >>> (bit & 31)) & 1 ? 1 : -1;
  }
  const words = [0, 0];
  for (let bit = 0; bit < 64; bit += 1) if (counts[bit] > 0) words[bit >> 5] |= 1 << (bit & 31);
  return [words[0] >>> 0, words[1] >>> 0];
}

export function hamming(a, b) {
  let distance = 0;
  for (let index = 0; index < 2; index += 1) {
    let value = (a[index] ^ b[index]) >>> 0;
    while (value) {
      distance += value & 1;
      value >>>= 1;
    }
  }
  return distance;
}

export function clusterBy(items, keyOf, similar) {
  const clusters = [];
  for (const item of items) {
    const key = keyOf(item);
    const cluster = clusters.find((group) => similar(group.key, key));
    if (cluster) cluster.items.push(item);
    else clusters.push({ key, items: [item] });
  }
  return clusters;
}
