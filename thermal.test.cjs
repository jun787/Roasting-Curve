const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, defaults } = require('./thermal.js');
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-9);
function roast(values,dt=1) {
  const points = [180,90,90,...values,205].map((bt,i)=>({t:i*dt,bt}));
  return {points,total:points.at(-1).t};
}
test('左端點、平台末筆、沒有額外一秒',()=>{
  for (const n of [10,20]) {
    const r = analyze(roast(Array(n).fill(100)));
    assert.equal(r.ctri,n);
    assert.equal(r.tp.t,2);
    assert.equal(r.rbi,null);
    assert.equal(r.dev,null);
  }
});
test('切點、每五度末段、加總與參數獨立性',()=>{
  const data = roast([100,150,170,180,190,195,202],0.5);
  const r = analyze(data);
  assert.deepEqual(r.bins.map(b=>b.seconds),[.5,.5,.5,.5,.5,1]);
  assert.equal(r.fine.at(-1).low,200);
  near(r.bins.reduce((s,b)=>s+b.q,0),r.ctri);
  near(r.bins.reduce((s,b)=>s+b.share,0),100);
  const ref = analyze(data,{...defaults,ref:120});
  near(r.htr,ref.htr);
  near(r.rbi,ref.rbi);
  assert.equal(analyze(data,{...defaults,cuts:[120,140,160,170,180]}).ctri,r.ctri);
});
test('事件優先、排除回落與下豆後缺值',()=>{
  const data = roast([100,99,100,150,NaN]);
  data.points[6].event='UNLOAD';
  const r = analyze(data);
  assert.equal(r.ctri,2);
  assert.ok(r.warnings.some(x=>x.includes('排除')));
});
test('拒絕缺值、邊界不明與異常採樣',()=>{
  for (const change of [
    d=>d.total=undefined,d=>d.total=5.5,d=>d.points[3].bt=NaN,
    d=>d.points[3].t=2,d=>d.points[3].t=NaN,d=>d.points[3].t=3.8
  ]) {
    const d=roast([100,150,170]);
    change(d);
    const r=analyze(d);
    assert.ok(r.error);
    assert.equal(r.ctri,undefined);
  }
});
