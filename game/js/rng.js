/* 随机门面 Rng：战斗结算 / 掉落 / 词条生成的唯一随机源。
   实现为固定种子 xorshift32：同一场战斗可复现，且结算路径完全不读 Date.now，
   避免「同一帧内多次结算取到同一毫秒」造成的伪随机偏差。
   表现层（粒子 / 抖动）仍可用 Math.random，不影响数值。 */
const Rng = {
  _s: 0x2f6e2b1,
  _n: 0,
  seed(s){
    let v=(Number(s)>>>0);
    if(!v) v=0x9e3779b9;
    Rng._s=v>>>0; Rng._n=0;
    return Rng;
  },
  next(){
    let x=Rng._s>>>0;
    x^=x<<13; x>>>=0;
    x^=x>>>17;
    x^=x<<5;  x>>>=0;
    Rng._s=x>>>0;
    return x/4294967296;
  },
  int(a,b){
    a=Math.round(a); b=Math.round(b);
    if(b<=a) return a;
    return a+Math.floor(Rng.next()*(b-a+1));
  },
  float(a,b){ return a+(b-a)*Rng.next(); },
  pick(arr){ return arr.length?arr[Math.floor(Rng.next()*arr.length)]:undefined; },
  /* pct 以百分数计，与旧 Math.random()*100<p 语义一致 */
  chance(pct){ return Rng.next()*100<pct; },
  _hash(s){
    let h=2166136261;
    for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,16777619); }
    return h>>>0;
  },
  /* 开一场新的结算子流：只用内部自增序号，不读时钟 */
  newStream(tag){
    Rng._n=(Rng._n+1)>>>0;
    Rng.seed(Rng._hash(String(tag||'battle')+'|'+Rng._n+'|'+Rng._s));
    return Rng;
  }
};
