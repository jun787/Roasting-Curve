function analysisPanel(batches) {
  const $ = id => document.getElementById(id);
  const colors = ['#93c5fd','#60a5fa','#a78bfa','#e8a9eb','#fbbf24','#fb923c'];
  const fmt = (x,n=2) => Number.isFinite(x) ? x.toLocaleString('en-US',{maximumFractionDigits:n}) : 'N/A';
  const pct = x => x == null ? 'N/A' : fmt(x)+'%';
  const mode = $('mode'), choice = $('choice'), results = $('results');
  const selected = [null,null];
  let params = Thermal.defaults;
  const fields = ['Ea · kJ/mol','Tref · °C','Ts · °C',...[1,2,3,4,5].map(i=>'Q'+i+' 上限 · °C')];
  $('params').innerHTML = fields.map(f=>'<label>'+f+'<input type="number" step="any" inputmode="decimal"></label>').join('');
  const inputs = [...$('params').querySelectorAll('input')];
  function calculate(b) {
    b.result = Thermal.analyze(b.raw,params);
  }
  function update() {
    const [ea,ref,start,...cuts] = inputs.map(i=>i.valueAsNumber);
    const next = {ea:ea*1000,ref,start,cuts};
    const error = Thermal.validate(next);
    $('error').textContent = error ? error+'，保留上次有效設定。' : '';
    if (error) return;
    params = next;
    batches.forEach(calculate);
    refresh();
  }
  $('params').oninput = update;
  $('reset').onclick = () => {
    const {ea,ref,start,cuts} = Thermal.defaults;
    [ea/1000,ref,start,...cuts].forEach((v,i)=>inputs[i].value=v);
    update();
  };
  mode.onchange = refresh;
  choice.onchange = () => {
    selected[mode.selectedIndex] = Number(choice.value);
    refresh();
  };

  function refresh() {
    const compare = mode.selectedIndex;
    const valid = batches.filter(b=>!b.result.error);
    const list = compare ? valid : batches;
    for (const [i,items] of [batches,valid].entries()) {
      if (!items.some(b=>b.id === selected[i])) selected[i] = items[0]?.id;
    }
    $('pick').textContent = compare ? '比較基準' : '選擇批次';
    choice.replaceChildren(...list.map(b=>new Option('#'+b.id+' '+b.name,b.id)));
    choice.disabled = !list.length;
    choice.value = selected[compare];
    const focus = list.find(b=>b.id === selected[compare]);
    const [a,,,h] = params.cuts;
    $('definition').textContent = 'HTR 為 ≥ '+h+'°C 的反應量占比。RBI 為該反應量除以 '+a+'–'+h+'°C 的反應量。區間含下限、不含上限。';
    const open = results.querySelector('details')?.open;
    results.innerHTML = !batches.length ? '請先匯入烘焙紀錄' :
      compare ? comparison(valid,focus) : focus.result.error || individual(focus.result);
    if (open && results.querySelector('details')) results.querySelector('details').open = true;
  }

  function table(headers,rows) {
    return '<div class="scroll"><table><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+
      '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  }
  function label(i) {
    const low = i ? params.cuts[i-1] : params.start;
    return '<b style="color:'+colors[i]+'">Q'+(i+1)+'</b> '+low+(i===5?' 以上':'–'+params.cuts[i]);
  }
  function stats(bins,fine=false) {
    return table(['區間 °C','秒','反應量','占比','平均速率'],bins.map((b,i)=>[
      fine ? b.low+'–'+(b.low+5) : label(i),fmt(b.seconds),fmt(b.q),pct(b.share),fmt(b.rate)
    ]));
  }
  function bar(i,width) {
    return '<span style="background:'+colors[i]+';width:'+width+'%"></span>';
  }
  function stack(r) {
    return '<div class="stack">'+r.bins.map((b,i)=>bar(i,b.share)).join('')+'</div>';
  }
  function curve(r) {
    const rows = r.cumulative;
    const max = rows.at(-1).bt;
    let path = 'M8 112';
    for (const p of rows) {
      const x = max === params.start ? 312 : 8+304*(p.bt-params.start)/(max-params.start);
      path += ' H'+x+' V'+(112-104*p.sum/r.ctri);
    }
    return '<h4>累積反應量 · 按豆溫排序</h4>'+fmt(r.ctri)+' 秒'+
      '<svg viewBox="0 0 320 120" role="img" aria-label="累積等效秒數"><path stroke="#475569" fill="none" d="M8 8H312 M8 60H312 M8 112H312"/><path stroke="#fbbf24" stroke-width="2" fill="none" d="'+path+'"/></svg>'+
      '<div class="chart-header"><span>0 秒 · '+params.start+'°C</span><span>'+max+'°C</span></div>';
  }
  function individual(r) {
    const peak = Math.max(...r.bins.map(b=>b.q));
    const event = p => p ? formatTimeLabel(p.t)+' · '+p.bt+'°C' : 'N/A';
    return '<p>'+r.warnings.join('｜')+'</p><div class="metrics">'+
      [['CTRI · 秒',fmt(r.ctri)],['HTR',pct(r.htr)],['RBI',fmt(r.rbi,4)]].map(([k,v])=>'<div>'+k+'<strong>'+v+'</strong></div>').join('')+
      '</div><p>有效 '+fmt(r.seconds)+' 秒 · Q2–Q4 '+fmt(r.mid)+' · Q5–Q6 '+fmt(r.high)+'</p>'+
      stats(r.bins)+'<h4>反應量 · 等效秒數</h4>'+r.bins.map((b,i)=>
        '<div class="bar">Q'+(i+1)+'<div class="stack">'+bar(i,100*b.q/peak)+'</div>'+fmt(b.q)+'</div>').join('')+
      '<h4>反應量占比 · Q1 至 Q6</h4>'+stack(r)+curve(r)+
      '<details><summary>詳細數據</summary>'+table(['事件','時間與豆溫'],[
        ['回溫點',event(r.tp)],['轉黃',event(r.yellow)],['一爆',event(r.crack)],['下豆',event(r.drop)],
        ['下豆依據',r.source],['總時間',fmt(r.drop.t)+' 秒'],['發展時間',r.dev == null?'N/A':formatTimeLabel(r.dev)],['DTR',pct(r.dtr)]
      ])+'<h4>每 5°C · 有停留的區間</h4>'+stats(r.fine,true)+'</details>';
  }

  function difference(v,base,unit) {
    const relative = unit === '%';
    const n = unit ? 2 : 4;
    const value = unit === '百分點' ? pct(v) : fmt(v,n);
    const d = v == null || base == null || relative && !base ? null : relative ? (v-base)/base*100 : v-base;
    return value+'<small>'+(d == null ? 'N/A' : (d>0?'+':'')+fmt(d,n)+unit)+'</small>';
  }
  function comparison(valid,focus) {
    const notes = batches.map(b=>{
      const msg = b.result.error || b.result.warnings.join('、');
      return msg ? '<p>#'+b.id+' '+msg+'</p>' : '';
    }).join('');
    if (!focus) return notes;
    const ref = focus.result;
    const id = b => '#'+b.id+(b===focus?' 基準':'');
    return notes+'<p>各欄下方為相對基準的差異</p>'+table(['批次','CTRI','HTR','RBI','有效秒數'],valid.map(b=>{
      const r = b.result;
      return [id(b),difference(r.ctri,ref.ctri,'%'),difference(r.htr,ref.htr,'百分點'),
        difference(r.rbi,ref.rbi,''),difference(r.seconds,ref.seconds,'秒')];
    }))+'<h4>反應量占比 · Q1 至 Q6</h4>'+valid.map(b=>id(b)+stack(b.result)).join('')+
      ref.bins.map((base,i)=>'<h4>'+label(i)+' °C</h4>'+table(['批次','反應量','停留秒數','占比'],valid.map(b=>{
        const v = b.result.bins[i];
        return [id(b),difference(v.q,base.q,'%'),difference(v.seconds,base.seconds,'秒'),difference(v.share,base.share,'百分點')];
      }))).join('');
  }
  $('reset').click();
  return { calculate,refresh };
}
