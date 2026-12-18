/* 服务端随机门面：与前端 js/rng.js 同一算法（xorshift32）。
   战斗结算不读 Date.now，避免同一毫秒多次结算出同值。 */
const Rng = {
  _s: 0x2f6e2b1,
  _n: 0,
  seed(s) {
    let v = Number(s) >>> 0;
    if (!v) v = 0x9e3779b9;
    Rng._s = v >>> 0;
    Rng._n = 0;
    return Rng;
  },
  next() {
    let x = Rng._s >>> 0;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    Rng._s = x >>> 0;
    return x / 4294967296;
  },
  int(a, b) {
    a = Math.round(a); b = Math.round(b);
    if (b <= a) return a;
    return a + Math.floor(Rng.next() * (b - a + 1));
  },
  pick(arr) { return arr.length ? arr[Math.floor(Rng.next() * arr.length)] : undefined; },
  chance(pct) { return Rng.next() * 100 < pct; },
  _hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  },
  newStream(tag) {
    Rng._n = (Rng._n + 1) >>> 0;
    Rng.seed(Rng._hash(String(tag || 'battle') + '|' + Rng._n + '|' + Rng._s));
    return Rng;
  }
};
module.exports = Rng;
