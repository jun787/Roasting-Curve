const Thermal = (() => {
  const defaults = { ea: 100000, ref: 100, start: 100, cuts: [150,170,180,190,195] };

  function validate({ ea, ref, start, cuts }) {
    if (!Number.isFinite(ea) || ea <= 0) return 'Ea 必須為正數';
    if (cuts.length !== 5 || ![ref,start,...cuts].every(x => Number.isFinite(x) && x > -273.15))
      return '請填入高於絕對零度的有效溫度';
    if (cuts.some((v,i) => v <= (i ? cuts[i-1] : start))) return '從 Ts 起，切割點須嚴格遞增';
  }

  function analyze({ points, total }, params = defaults) {
    const error = validate(params);
    if (error) return { error };
    const { ea, ref, start, cuts } = params;
    const warnings = [];
    const charge = points.findIndex(p => /^(charge|load|入豆)$/i.test(p.event));
    const rows = points.slice(Math.max(0, charge));
    const origin = rows[0]?.t;
    const explicit = rows.findIndex(p => /^(unload|drop(?: beans?)?|下豆)$/i.test(p.event));
    const end = explicit >= 0 ? explicit : rows.findIndex(p => p.t - origin === total);
    if (end < 1 || (explicit < 0 && (origin !== 0 && charge < 0 || !(total > 0))))
      return { error: '無法確認下豆時間，請檢查事件、時間戳及 Roasting total time' };
    const data = rows.slice(0,end+1).map(p => ({ ...p, t: p.t-origin }));
    const intervals = [];
    for (const [i,p] of data.entries()) {
      if (!Number.isFinite(p.t) || (i && p.t <= data[i-1].t))
        return { error: '時間戳缺失、重複或逆序，入豆起第 ' + (i+1) + ' 筆' };
      if (!Number.isFinite(p.bt) || p.bt <= -273.15) return { error: p.t + ' 秒的 BT 缺失或無效' };
      if (i) intervals.push(p.t-data[i-1].t);
    }
    intervals.sort((a,b) => a-b);
    const median = intervals[Math.floor((intervals.length-1)/2)];
    if (intervals.some(dt => dt > median*1.5 || dt < median*0.5))
      return { error: '採樣間隔異常，超出中位數 ' + median + ' 秒的 ±50%' };
    const drop = data[end];
    if (explicit >= 0 && Number.isFinite(total) && total !== drop.t) warnings.push('總時間不符，採用下豆事件');
    let tp = 0;
    while (tp < end && data[tp+1].bt <= data[tp].bt) tp++;
    if (!tp || tp === end || data[tp].bt >= data[0].bt) return { error: '無法確認初始回溫點' };
    const first = data.findIndex((p,i) => i > tp && p.bt >= start);
    if (first < 0 || first >= end) return { error: '下豆前未達 Ts，無有效區間' };

    const bucket = low => ({ low, seconds: 0, q: 0 });
    const bins = [start,...cuts].map(bucket);
    const detail = new Map();
    const records = [];
    let seconds = 0, skipped = 0, ctri = 0;
    for (let i=first; i<end; i++) {
      const { t,bt } = data[i];
      const dt = data[i+1].t-t;
      if (bt < start) {
        skipped += dt;
        records.push({ t,bt,dt,excluded:true });
        continue;
      }
      const k = Math.exp(ea/8.314462618 * (1/(ref+273.15)-1/(bt+273.15)));
      const q = k*dt;
      ctri += q;
      if (!(q > 0) || !Number.isFinite(ctri)) return { error: '參數超出可計算範圍' };
      const index = cuts.filter(v => bt >= v).length;
      const low = start + 5*Math.floor((bt-start)/5);
      if (!detail.has(low)) detail.set(low,bucket(low));
      for (const b of [bins[index],detail.get(low)]) {
        b.seconds += dt;
        b.q += q;
      }
      seconds += dt;
      records.push({ t,bt,dt,k,q,index });
    }
    if (skipped) warnings.push('低於 Ts，已排除 ' + skipped + ' 秒');
    const fine = [...detail.values()].sort((a,b) => a.low-b.low);
    for (const b of [...bins,...fine]) {
      b.share = b.q/ctri*100;
      b.rate = b.seconds ? b.q/b.seconds : null;
    }
    const mid = bins[1].q+bins[2].q+bins[3].q;
    const high = bins[4].q+bins[5].q;
    const yellow = data.findLast(p => /\bYELLOW\b|轉黃/i.test(p.event));
    const crack = data.findLast(p => /\b1st\s+CRACK\b|一爆/i.test(p.event));
    if (!yellow || !crack) warnings.push([!yellow && '缺少轉黃', !crack && '缺少一爆'].filter(Boolean).join('、'));
    const invalid = yellow?.t <= data[tp].t || crack?.t <= data[tp].t || yellow?.t >= crack?.t || yellow?.t >= drop.t;
    if (invalid) warnings.push('事件順序異常');
    const dev = crack && !invalid ? drop.t-crack.t : null;
    const cumulative = [];
    let sum = 0;
    const sorted = records.filter(p => !p.excluded).sort((a,b) => a.bt-b.bt);
    for (const p of sorted) {
      sum += p.q;
      if (cumulative.at(-1)?.bt === p.bt) cumulative.at(-1).sum = sum;
      else cumulative.push({ bt:p.bt,sum });
    }
    return { cumulative,records,bins,fine,seconds,ctri,mid,high,htr:high/ctri*100,rbi:mid ? high/mid : null,
      warnings,tp:data[tp],yellow,crack,drop,dev,dtr:dev == null ? null : dev/drop.t*100,
      source:explicit >= 0 ? '事件' : 'Roasting total time' };
  }
  return { defaults,validate,analyze };
})();
if (typeof module !== 'undefined') module.exports = Thermal;
