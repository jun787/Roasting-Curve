const fileInput = document.getElementById('file-input');
const statusEl = document.getElementById('status');
const windowInput = document.getElementById('ror-window');
let windowTimer;
const storageKey = 'roast.rorWindowSeconds';

ensureEnvironment();
setupVisualViewportScale();

function validWindow(seconds) {
  return Number.isInteger(seconds) && seconds >= Number(windowInput.min) && seconds <= Number(windowInput.max);
}

let windowSeconds = windowInput.valueAsNumber;
try {
  const saved = Number(localStorage.getItem(storageKey));
  if (validWindow(saved)) windowSeconds = saved;
} catch {
  // 瀏覽器停用儲存時仍可在本頁調整。
}
windowInput.value = windowSeconds;

function applyWindow() {
  clearTimeout(windowTimer);
  const seconds = windowInput.valueAsNumber;
  if (!validWindow(seconds)) {
    windowInput.value = windowSeconds;
    return;
  }
  if (seconds === windowSeconds) return;
  windowSeconds = seconds;
  try {
    localStorage.setItem(storageKey, String(seconds));
  } catch {
    // 儲存失敗不影響本次繪圖。
  }
  batches.forEach(updateRoR);
  redraw();
}

windowInput.addEventListener('input', () => {
  clearTimeout(windowTimer);
  if (validWindow(windowInput.valueAsNumber)) {
    windowTimer = setTimeout(applyWindow, 200);
  }
});
windowInput.addEventListener('blur', applyWindow);


const batches = [];
const shared = document.querySelector('#shared');
const panel = analysisPanel(batches);
let sequence = 0;
let generation = 0;
let queue = Promise.resolve();

shared.onchange = () => redraw();
document.querySelector('#clear').onclick = () => {
  generation++;
  batches.splice(0).forEach(b => b.dispose());
  panel.refresh();
  updateStatus('等待上傳檔案…');
};

fileInput.onchange = () => {
  const files = [...fileInput.files];
  fileInput.value = '';
  const token = generation;
  queue = queue.then(async () => {
    const errors = [];
    for (const file of files) {
      if (token !== generation) return;
      updateStatus('讀取中… ' + file.name);
      try {
        const text = await readTextFromFile(file);
        if (token !== generation) return;
        const parsed = parseCsv(text);
        const chart = prepareSeries(parsed);
        if (!chart.samples.some(s => s.validBt)) throw new Error('沒有有效的 BT 資料');
        if (!Number.isFinite(chart.totalTime)) throw new Error('時間超出可用範圍');
        const batch = { ...chart, id: ++sequence, name: file.name, title: sanitizeTitle(file.name),
          raw: rawSeries(parsed,chart.factor) };
        updateRoR(batch);
        panel.calculate(batch);
        mount(batch);
        batches.push(batch);
        if (!shared.checked) batch.draw(batch.scale);
      } catch (e) {
        errors.push(file.name + '｜' + e.message);
      }
    }
    if (token !== generation) return;
    if (shared.checked) redraw();
    panel.refresh();
    updateStatus(['共 ' + batches.length + ' 批', ...errors].join('\n'));
  });
};

function rawSeries({ rows,mapping,total },factor) {
  function timestamp(v) {
    if (!/^(?:(?:\d+:)?[0-5]?\d:[0-5]?\d|\d+)(?:\.\d+)?$/.test(v)) return NaN;
    return parseTime(v);
  }
  return {
    total: timestamp(total),
    points: rows.map(row => ({
      t: timestamp(row[mapping.time])*factor,
      bt: /^-?\d+(?:\.\d+)?\s*°?C?$/i.test(row[mapping.bt]) ? parseNumber(row[mapping.bt]) : NaN,
      event: row[mapping.event] || ''
    }))
  };
}

function updateRoR(b) {
  b.ror = computeRoR(b.samples,b.tpIndex,windowSeconds);
  const peak = b.samples.reduce((n,p) => Math.max(n,p.bt,p.et),0);
  const rightMax = Math.max(getAxisLimits(b.ror).rightMax,Math.min(60,Math.ceil(peak/10)));
  b.scale = { rightMax, tempMax:rightMax*10, totalTime:b.totalTime };
}

function redraw() {
  if (!batches.length) return;
  const rightMax = Math.max(...batches.map(b => b.scale.rightMax));
  const common = { rightMax,tempMax:rightMax*10,totalTime:Math.max(...batches.map(b => b.totalTime)) };
  batches.forEach(b => b.draw(shared.checked ? common : b.scale));
}

function updateStatus(message) {
  statusEl.textContent = message;
}

function ensureEnvironment() {
  if (!statusEl) {
    throw new Error('找不到 #status 元素。');
  }

  const missing = [];
  if (!fileInput) missing.push('找不到 #file-input');
  if (!windowInput) missing.push('找不到 #ror-window');
  if (!window.Papa) missing.push('缺少 Papa Parse');
  if (!window.JSZip) missing.push('缺少 JSZip');
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) missing.push('無法取得畫布 2D context');

  if (missing.length) {
    const message = missing.join('；');
    updateStatus(message);
    throw new Error(message);
  }
}

async function readTextFromFile(file) {
  const ext = file.name.toLowerCase();
  if (ext.endsWith('.csv')) {
    return file.text();
  }
  if (!ext.endsWith('.zip')) {
    throw new Error('僅支援 CSV 或 ZIP 檔案。');
  }

  const buffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);
  const csvEntries = Object.values(zip.files).filter((entry) => !entry.dir && entry.name.toLowerCase().endsWith('.csv'));
  if (!csvEntries.length) {
    throw new Error('壓縮檔內沒有找到 CSV 檔。');
  }
  const entry = csvEntries[0];
  return entry.async('text');
}

function sanitizeTitle(filename) {
  if (!filename) return 'roast-curve';
  let name = filename.replace(/\.(zip|csv)$/i, '');
  name = name.replace(/[_\-\s]*csv$/i, '');
  name = name.replace(/[_\-]+$/g, '').trim();
  return name || 'roast-curve';
}

function dataUrlToBlob(dataUrl) {
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const binary = atob(parts[1]);
  const len = binary.length;
  const array = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    array[i] = binary.charCodeAt(i);
  }
  return new Blob([array], { type: mime });
}

function parseCsv(csvText) {
  const parsed = Papa.parse(csvText, { skipEmptyLines: true });
  if (parsed.errors?.length) {
    throw new Error(parsed.errors[0].message || 'CSV 解析失敗');
  }
  const rows = parsed.data.filter((row) => row.some((cell) => String(cell).trim() !== ''));
  if (!rows.length) {
    throw new Error('CSV 中沒有資料。');
  }

  const trimmedRows = rows.map((row) => row.map((cell) => String(cell).trim()));
  const limit = Math.min(trimmedRows.length, 100);
  let best = null, fallback;

  for (let i = 0; i < limit; i++) {
    const candidateHeaders = trimmedRows[i];
    const mapping = buildMapping(candidateHeaders);
    if (mapping.time === undefined || mapping.bt === undefined) continue;

    const body = trimmedRows.slice(i + 1);
    const meta = trimmedRows.slice(0,i).findIndex(r => r.some(c => normalizeKey(c) === 'roastingtotaltime'));
    const col = meta < 0 ? -1 : trimmedRows[meta].findIndex(c => normalizeKey(c) === 'roastingtotaltime');
    const candidate = { rows: body, mapping, total: trimmedRows[meta+1]?.[col] };
    fallback ??= candidate;
    const stats = evaluateTimeColumn(body, mapping.time, 80);
    const qualifies =
      stats.finiteCount >= 30 && stats.uniqueCount >= 30 && stats.range >= 60 && stats.positiveDtRatio > 0.7;
    if (!qualifies) continue;

    const score = stats.uniqueCount + stats.range + stats.positiveDtRatio * 100;
    if (!best || score > best.score) {
      best = { ...candidate, score };
    }
  }

  if (best || fallback) return best || fallback;
  return { rows: trimmedRows.slice(1), mapping: buildMapping(trimmedRows[0]) };
}

function evaluateTimeColumn(rows, timeIndex, maxSamples) {
  const sampleRows = rows.slice(0, maxSamples);
  const times = sampleRows.map((row) => parseTime(row[timeIndex]));
  const finiteTimes = times.filter(Number.isFinite);
  const finiteCount = finiteTimes.length;
  const uniqueTimes = new Set(finiteTimes);
  const uniqueCount = uniqueTimes.size;
  const range = finiteCount ? Math.max(...finiteTimes) - Math.min(...finiteTimes) : 0;

  let last = null;
  let positive = 0;
  let total = 0;
  for (const t of times) {
    if (!Number.isFinite(t)) continue;
    if (Number.isFinite(last)) {
      const dt = t - last;
      if (dt !== 0) {
        total++;
        if (dt > 0) positive++;
      }
    }
    last = t;
  }
  const positiveDtRatio = total ? positive / total : 0;

  return { finiteCount, uniqueCount, range, positiveDtRatio };
}

function normalizeKey(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9一-龯]+/gi, '')
    .replace('temperature', 'temp');
}

function buildMapping(headers) {
  const normalized = headers.map(normalizeKey);
  const timeCandidates = ['time', 'timesec', 'sec', 'seconds', '時間', '時刻'];
  const btBlacklist = ['loadbean', 'outbean'];

  const find = (matches) => {
    const index = normalized.findIndex(matches);
    return index < 0 ? undefined : index;
  };
  const column = (keywords, blacklist = []) => find((key) =>
    keywords.some((word) => key.includes(word)) && !blacklist.some((bad) => key.includes(bad))
  );

  return {
    time: find((key) => timeCandidates.includes(key)),
    bt: column(['beantemp', 'bt', '豆溫'], btBlacklist),
    et: column(['exhaust', 'et', '環境', '排氣']),
    power: column(['power', '火力', 'heater']),
    fan: column(['fan', '風門', 'air']),
    event: column(['event', '模式', 'roastmode', '事件']),
  };
}

function parseTime(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const text = String(value).trim();
  if (!text) return NaN;
  const colonParts = text.split(':');
  if (colonParts.length > 1) {
    const numbers = colonParts.map((p) => parseFloat(p.replace(/[^0-9.]/g, '')) || 0);
    while (numbers.length < 3) numbers.unshift(0);
    const [h, m, s] = numbers.slice(-3);
    return h * 3600 + m * 60 + s;
  }
  const numeric = parseFloat(text.replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(numeric) ? numeric : NaN;
}

function parseNumber(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const numeric = parseFloat(String(value).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(numeric) ? numeric : NaN;
}

function forwardFill(values, initial = 0) {
  let last = initial;
  return values.map((val) => {
    if (Number.isFinite(val)) {
      last = val;
      return val;
    }
    return last;
  });
}

function percentile(values, ratio) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.floor((sorted.length - 1) * ratio);
  return sorted[index];
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeControlLevels(values, maxLevel) {
  const finiteValues = values.filter(Number.isFinite);
  const maxVal = finiteValues.length ? Math.max(...finiteValues) : NaN;
  const p95 = finiteValues.length ? percentile(finiteValues, 0.95) : NaN;
  const looksPercent =
    (Number.isFinite(maxVal) && maxVal > 20 && maxVal <= 100) || (Number.isFinite(p95) && p95 > 20 && p95 <= 100);

  return values.map((val) => {
    const base = Number.isFinite(val) ? val : 0;
    if (looksPercent) {
      const pct = clamp(base, 0, 100);
      const level = maxLevel === 10 ? Math.round(pct / 10) : Math.round((pct / 100) * maxLevel);
      return clamp(level, 0, maxLevel);
    }
    return clamp(Math.round(base), 0, maxLevel);
  });
}

function prepareSeries({ rows, mapping }) {
  if (mapping.time === undefined || mapping.bt === undefined) {
    throw new Error('CSV 必須至少包含時間與豆溫欄位。');
  }

  let invalidTime = false;
  const records = rows
    .map((row) => ({
      rawTime: row[mapping.time],
      bt: parseNumber(row[mapping.bt]),
      et: mapping.et !== undefined ? parseNumber(row[mapping.et]) : NaN,
      power: mapping.power !== undefined ? parseNumber(row[mapping.power]) : NaN,
      fan: mapping.fan !== undefined ? parseNumber(row[mapping.fan]) : NaN,
      event: mapping.event !== undefined ? String(row[mapping.event] ?? '').trim() : '',
    }))
    .filter((row) => {
      if (String(row.rawTime ?? '').trim()) return true;
      if (isPhaseEvent(row.event)) invalidTime = true;
      return false;
    });

  const timeSec = records.map((r) => parseTime(r.rawTime));
  const finiteTimes = timeSec.filter(Number.isFinite);
  if (!finiteTimes.length) {
    throw new Error('沒有有效時間資料點。');
  }

  const positiveDt = [];
  let lastFinite = null;
  for (const t of timeSec) {
    if (!Number.isFinite(t)) continue;
    if (Number.isFinite(lastFinite)) {
      const dt = t - lastFinite;
      if (dt < 0) invalidTime = true;
      if (dt > 0) positiveDt.push(dt);
    }
    lastFinite = t;
  }
  const medianDt = positiveDt.length ? percentile(positiveDt, 0.5) : NaN;
  const maxTime = Math.max(...finiteTimes);
  const looksMinute = Number.isFinite(medianDt) && Number.isFinite(maxTime) && medianDt < 0.2 && maxTime < 60;
  const adjustedTimeSec = looksMinute ? timeSec.map((t) => (Number.isFinite(t) ? t * 60 : t)) : timeSec;
  const bt = forwardFill(records.map((r) => r.bt), 0);
  const et = forwardFill(records.map((r) => r.et), 0);
  const powerLevels = normalizeControlLevels(forwardFill(records.map((r) => r.power), 0), 10);
  const fanLevels = normalizeControlLevels(forwardFill(records.map((r) => r.fan), 0), 15);

  const chargeIndex = records.findIndex((r) => /charge/i.test(r.event));
  const chargeTime = adjustedTimeSec[chargeIndex];
  const baseTime = Number.isFinite(chargeTime) ? chargeTime : adjustedTimeSec.find(Number.isFinite);
  const times = adjustedTimeSec.map((t, i) => {
    if (isPhaseEvent(records[i].event) && (!Number.isFinite(t) || t <= baseTime)) invalidTime = true;
    return Math.max(0, t - baseTime);
  });

  const samples = times.map((t, idx) => ({
    t,
    bt: bt[idx],
    validBt: adjustedTimeSec[idx] >= baseTime && Number.isFinite(records[idx].bt),
    et: et[idx],
    power: powerLevels[idx],
    fan: fanLevels[idx],
    event: records[idx].event,
  }));

  const sorted = samples.filter((s) => Number.isFinite(s.t)).sort((a, b) => a.t - b.t);
  if (!sorted.length) {
    throw new Error('CSV 中沒有可用的資料點。');
  }

  const { events, tpIndex } = extractEvents(sorted);
  const phases = buildPhases(sorted, events, invalidTime);
  return { factor: looksMinute ? 60 : 1, samples: sorted, events, tpIndex, phases, totalTime: sorted.at(-1).t };
}

function getAxisLimits(ror) {
  const positiveRoR = ror.filter((v) => v > 0 && v < 200);
  const maxPositiveRoR = clamp(positiveRoR.length ? Math.max(...positiveRoR) : 25, 1, 80);
  const rightMax = clamp(Math.floor(maxPositiveRoR) + 5, 10, 60);
  const tempMax = rightMax * 10;

  return { rightMax, tempMax };
}

function computeRoR(samples, tpIndex, seconds) {
  const btForRor = samples.map((s) => s.bt);
  const firstEventLabel = `${samples[0]?.event ?? ''}`.trim().toUpperCase();
  const firstDt = (samples[1]?.t ?? NaN) - (samples[0]?.t ?? NaN);
  // LOAD 入豆時常見記錄延遲，若第 0 秒比第 1 秒低，視為殘留值；僅修正 RoR 計算序列，不影響原始 BT 顯示。
  const isLoadLike = /LOAD|CHARGE|入豆/.test(firstEventLabel);
  if (
    samples.length >= 2
    && isLoadLike
    && Number.isFinite(firstDt)
    && firstDt <= 2
    && Number.isFinite(btForRor[0])
    && Number.isFinite(btForRor[1])
    && btForRor[1] > btForRor[0]
  ) {
    btForRor[0] = btForRor[1];
  }

  const ror = new Array(samples.length).fill(null);
  let start = 0;
  let sumT = 0;
  let sumBt = 0;
  let sumTT = 0;
  let sumTBt = 0;

  for (let i = 0; i < samples.length; i++) {
    const { t } = samples[i];
    const bt = btForRor[i];
    sumT += t;
    sumBt += bt;
    sumTT += t * t;
    sumTBt += t * bt;

    while (start <= i && samples[start].t < t - seconds) {
      const oldT = samples[start].t;
      const oldBt = btForRor[start];
      sumT -= oldT;
      sumBt -= oldBt;
      sumTT -= oldT * oldT;
      sumTBt -= oldT * oldBt;
      start++;
    }

    const n = i - start + 1;
    if (n < 2) continue;

    const meanT = sumT / n;
    const meanBt = sumBt / n;
    const numerator = sumTBt - n * meanT * meanBt;
    const denominator = sumTT - n * meanT * meanT;
    if (denominator === 0) continue;

    const slopePerSec = numerator / denominator;
    const slopePerMin = slopePerSec * 60;
    if (i > tpIndex && slopePerMin >= 0) ror[i] = slopePerMin;
  }
  return ror;
}

const yellowPattern = /\bYELLOW\b/i;
const crackPattern = /\b1st\s+CRACK\b/i;

function isPhaseEvent(event) {
  return yellowPattern.test(event) || crackPattern.test(event);
}

function extractEvents(samples) {
  let tpIndex = -1;
  let lowest = -1;
  let yellow = -1;
  let crack = -1;
  samples.forEach(({ t, bt, validBt, event }, i) => {
    if (validBt) {
      if (/\bT\.POINT\b/i.test(event)) tpIndex = i;
      if (t <= 180 && (lowest < 0 || bt < samples[lowest].bt)) lowest = i;
    }
    if (yellowPattern.test(event)) yellow = i;
    if (crackPattern.test(event)) crack = i;
  });
  if (tpIndex < 0) tpIndex = lowest;
  const events = [];
  function add(idx, label) {
    if (idx < 0) return;
    const { t, bt } = samples[idx];
    events.push({ idx, t, bt, label });
  }
  add(tpIndex, 'TP');
  add(yellow, 'YELLOW');
  add(crack, '1st CRACK');
  events.sort((a, b) => a.t - b.t);
  return { events, tpIndex };
}

function buildPhases(samples, events, invalidTime) {
  const { t: total, bt } = samples.at(-1);
  const timeOf = (label) => events.find((e) => e.label === label)?.t;
  const tp = timeOf('TP') ?? 0;
  const yellow = timeOf('YELLOW');
  const crack = timeOf('1st CRACK');
  const invalid = invalidTime || total <= 0 || tp >= total ||
    [yellow, crack].some((t) => t != null && (t <= tp || t >= total)) ||
    (yellow != null && crack != null && yellow >= crack);
  const warnings = [];
  if (invalid) warnings.push('資料異常，請檢查事件順序與時間');
  if (yellow == null) warnings.push('缺失轉黃標記');
  if (crack == null) warnings.push('缺失一爆標記');

  function phase(label, duration) {
    if (invalid || !Number.isFinite(duration)) return label + ' --';
    return label + ' ' + Math.round(duration / total * 100) + '% ' + formatTimeLabel(duration);
  }
  const display = [phase('A', yellow), phase('B', crack - yellow), phase('C', total - crack), ...warnings].join('｜');
  const dropText = 'drop ' + formatTimeLabel(total) + ' / BT ' + Math.round(bt) + '°C';
  return { display, dropText };
}

function formatTimeLabel(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function niceTimeStep(totalTime) {
  const candidates = [15, 30, 45, 60, 90, 120, 150, 180, 210, 240, 300, 360, 420, 480, 540, 600, 720, 900];
  const target = totalTime / 8;
  const match = candidates.find((c) => c >= target);
  return match || Math.ceil(target);
}

function strokeFillText(ctx, text, x, y, fillColor) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fillColor;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function renderChart(chartCanvas,{ samples,events,phases,title,ror },{ rightMax,tempMax,totalTime },dpr) {
  const cssWidth = 1600;
  const cssHeight = 900;
  const titleBandHeight = 36;
  chartCanvas.width = cssWidth * dpr;
  chartCanvas.height = cssHeight * dpr;
  const ctx = chartCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if ('textRendering' in ctx) {
    ctx.textRendering = 'geometricPrecision';
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  const margin = { top: titleBandHeight + 44, right: 90, bottom: 150, left: 90 };
  const plotWidth = cssWidth - margin.left - margin.right;
  const plotHeight = cssHeight - margin.top - margin.bottom;

  const totalDuration = Math.max(totalTime, 1);

  const geometry = { margin, plotWidth, plotHeight, totalDuration, tempMax };
  const { mapX, mapTempY, mapRorY } = getPlotMaps(geometry);

  drawGrid(ctx, margin, cssWidth, cssHeight, tempMax, totalDuration, mapTempY, mapX);
  drawAxes(ctx, margin, cssWidth, cssHeight, tempMax, rightMax, totalDuration, mapTempY, mapRorY, mapX);

  const times = samples.map((s) => s.t);
  const btData = samples.map((s) => s.bt);
  const etData = samples.map((s) => s.et);
  const powerData = samples.map((s) => s.power * 5);
  const fanData = samples.map((s) => s.fan * 5);

  drawLine(ctx, times, btData, mapX, mapTempY, '#f97316', 2);
  drawLine(ctx, times, etData, mapX, mapTempY, '#94a3b8', 2);
  drawLine(ctx, times, ror, mapX, mapRorY, '#3b82f6', 2);
  drawStepped(ctx, times, powerData, mapX, mapTempY, '#ef4444', [6, 4]);
  drawStepped(ctx, times, fanData, mapX, mapTempY, '#10b981', [4, 4]);

  drawEvents(ctx, events, mapX, mapTempY, margin, cssWidth, cssHeight, tempMax);
  drawFooterText(ctx, cssWidth, cssHeight, margin, phases);

  ctx.save();
  ctx.font = '18px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  strokeFillText(ctx, title, cssWidth / 2, 24, '#0f172a');
  ctx.restore();

  return { samples,ror,events,...geometry,width:cssWidth,height:cssHeight };
}

function drawGrid(ctx, margin, width, height, tempMax, totalDuration, mapTempY, mapX) {
  ctx.save();
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.18)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (let t = 0; t <= tempMax; t += 10) {
    const y = mapTempY(t);
    ctx.beginPath();
    ctx.moveTo(margin.left, y);
    ctx.lineTo(width - margin.right, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const step = niceTimeStep(totalDuration);
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
  for (let t = 0; t <= totalDuration; t += step) {
    const x = mapX(t);
    ctx.beginPath();
    ctx.moveTo(x, margin.top);
    ctx.lineTo(x, height - margin.bottom);
    ctx.stroke();
  }
  ctx.restore();
}

function drawAxes(ctx, margin, width, height, tempMax, rightMax, totalDuration, mapTempY, mapRorY, mapX) {
  ctx.save();
  ctx.strokeStyle = '#1f2937';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(margin.left, margin.top);
  ctx.lineTo(margin.left, height - margin.bottom);
  ctx.lineTo(width - margin.right, height - margin.bottom);
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = '15px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let t = 0; t <= tempMax; t += 50) {
    const y = mapTempY(t);
    ctx.fillText(`${t}`, margin.left - 10, y);
    ctx.beginPath();
    ctx.moveTo(margin.left - 6, y);
    ctx.lineTo(margin.left, y);
    ctx.stroke();
  }

  ctx.textAlign = 'left';
  for (let r = 0; r <= rightMax; r += 5) {
    const y = mapRorY(r);
    ctx.fillText(`${r}`, width - margin.right + 10, y);
    ctx.beginPath();
    ctx.moveTo(width - margin.right, y);
    ctx.lineTo(width - margin.right + 6, y);
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const step = niceTimeStep(totalDuration);
  for (let t = 0; t <= totalDuration; t += step) {
    const x = mapX(t);
    ctx.fillText(formatTimeLabel(t), x, height - margin.bottom + 8);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = '#0f172a';
  ctx.font = '16px "Inter", system-ui, sans-serif';
  strokeFillText(ctx, '時間 (mm:ss)', (width - margin.left - margin.right) / 2 + margin.left, height - margin.bottom + 40, '#0f172a');
  ctx.save();
  ctx.translate(30, margin.top + plotCenter(margin, height));
  ctx.rotate(-Math.PI / 2);
  strokeFillText(ctx, '溫度 (°C)', 0, 0, '#0f172a');
  ctx.restore();

  ctx.save();
  ctx.translate(width - 30, margin.top + plotCenter(margin, height));
  ctx.rotate(Math.PI / 2);
  strokeFillText(ctx, '升溫率 (°C/分)', 0, 0, '#0f172a');
  ctx.restore();
  ctx.restore();
}

function plotCenter(margin, height) {
  return (height - margin.top - margin.bottom) / 2;
}

function drawLine(ctx, times, values, mapX, mapY, color, width) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  let started = false;
  for (let i = 0; i < times.length; i++) {
    if (!Number.isFinite(times[i]) || !Number.isFinite(values[i])) continue;
    const x = mapX(times[i]);
    const y = mapY(values[i]);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawStepped(ctx, times, values, mapX, mapY, color, dash) {
  if (!times.length) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash(dash);
  ctx.beginPath();

  let prevX = null;
  let prevY = null;
  for (let i = 0; i < times.length; i++) {
    if (!Number.isFinite(times[i]) || !Number.isFinite(values[i])) continue;
    const x = mapX(times[i]);
    const y = mapY(values[i]);
    if (prevX === null) {
      ctx.moveTo(x, y);
      prevX = x;
      prevY = y;
      continue;
    }
    ctx.lineTo(x, prevY);
    ctx.lineTo(x, y);
    prevX = x;
    prevY = y;
  }
  ctx.stroke();
  ctx.restore();
}

function drawEvents(ctx, events, mapX, mapY, margin, width, height, tempMax) {
  if (!events.length) return;
  ctx.save();
  ctx.fillStyle = '#f97316';
  ctx.strokeStyle = '#f97316';
  ctx.lineWidth = 1.5;
  ctx.font = '13px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const fontSize = 13;
  const padding = 2;
  const lineGap = 16;
  const yBandTop = margin.top + 6;
  const yBandBottom = Math.min(margin.top + 42, margin.top + (height - margin.top - margin.bottom) - 4);
  const anchorY = clamp(mapY(tempMax - 10), yBandTop, yBandBottom - lineGap);
  const laneCount = 3;
  const candidates = [];
  for (let i = 0; i < laneCount; i++) {
    const yCandidate = clamp(yBandTop + i * 18, yBandTop, yBandBottom - lineGap);
    candidates.push(yCandidate);
  }
  const laneYs = [...new Set(candidates)].sort((a, b) => Math.abs(a - anchorY) - Math.abs(b - anchorY));
  if (!laneYs.length) laneYs.push(anchorY);
  const laneBoxes = Array.from({ length: laneYs.length }, () => []);

  const measure = (text) => {
    const metrics = ctx.measureText(text);
    const h = (metrics.actualBoundingBoxAscent || fontSize) + (metrics.actualBoundingBoxDescent || 0);
    return { width: metrics.width, height: h };
  };

  const buildDimensions = (topLabel, tempLabel) => {
    const topMetrics = measure(topLabel);
    const tempMetrics = measure(tempLabel);
    const maxWidth = Math.max(topMetrics.width, tempMetrics.width);
    const totalWidth = maxWidth + padding * 2;
    const totalHeight = padding * 2 + topMetrics.height + tempMetrics.height + lineGap;
    return { totalWidth, totalHeight };
  };

  const clampX = (cx, halfWidth) =>
    clamp(cx, margin.left + padding + halfWidth, width - margin.right - padding - halfWidth);
  const overlaps = (a, b) => !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
  const placements = [];

  events.forEach((e) => {
    const x = mapX(e.t);
    const y = mapY(e.bt);
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();

    const topLabel = `${formatTimeLabel(e.t)} ${e.label}`;
    const tempLabel = Number.isFinite(e.bt) ? `${Math.round(e.bt)}°C` : '--°C';
    const dims = buildDimensions(topLabel, tempLabel);

    let chosen = null;
    let fallback = null;
    for (let laneIdx = 0; laneIdx < laneYs.length; laneIdx++) {
      const yText1 = laneYs[laneIdx];
      const boxY = yText1 - padding;
      const yText2 = yText1 + lineGap;
      const cx = clampX(x, dims.totalWidth / 2);
      const box = { x: cx - dims.totalWidth / 2, y: boxY, width: dims.totalWidth, height: dims.totalHeight };
      const collision = laneBoxes[laneIdx].some((b) => overlaps(b, box));
      if (!collision) {
        laneBoxes[laneIdx].push(box);
        chosen = { cx, box, topY: yText1, bottomY: yText2 };
        break;
      }
      const overlapScore = laneBoxes[laneIdx].reduce((acc, b) => acc + (overlaps(b, box) ? 1 : 0), 0);
      if (!fallback || overlapScore < fallback.score) {
        fallback = { laneIdx, box, cx, topY: yText1, bottomY: yText2, score: overlapScore };
      }
    }

    if (!chosen && fallback) {
      laneBoxes[fallback.laneIdx].push(fallback.box);
      chosen = { cx: fallback.cx, box: fallback.box, topY: fallback.topY, bottomY: fallback.bottomY };
    }
    if (!chosen) return;

    placements.push({
      e,
      placement: chosen,
      topLabel,
      tempLabel,
    });
  });

  ctx.strokeStyle = 'rgba(100,116,139,0.6)';
  ctx.lineWidth = 1;
  placements.forEach(({ e, placement, topLabel, tempLabel }) => {
    const eventX = mapX(e.t);
    const eventY = mapY(e.bt);
    ctx.beginPath();
    ctx.moveTo(placement.box.x + placement.box.width / 2, placement.box.y + placement.box.height / 2);
    ctx.lineTo(eventX, eventY);
    ctx.stroke();

    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineJoin = 'round';
    const radius = 4;
    const { x, y, width: w, height: h } = placement.box;
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.fill();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    strokeFillText(ctx, topLabel, placement.cx, placement.topY, '#0f172a');
    strokeFillText(ctx, tempLabel, placement.cx, placement.bottomY, '#0f172a');
  });
  ctx.restore();
}

function drawFooterText(ctx, width, height, margin, phases) {
  ctx.save();
  ctx.fillStyle = '#0f172a';
  ctx.font = '16px "Inter", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const center = (width - margin.left - margin.right) / 2 + margin.left;
  strokeFillText(ctx, phases.display, center, height - margin.bottom + 64, '#0f172a');
  ctx.fillStyle = '#334155';
  ctx.font = '15px "Inter", system-ui, sans-serif';
  strokeFillText(ctx, phases.dropText, center, height - margin.bottom + 96, '#334155');
  ctx.restore();
}

function setupVisualViewportScale() {
  const updateScale = () => {
    const s = window.visualViewport?.scale || 1;
    const inv = s > 0 ? 1 / s : 1;
    document.documentElement.style.setProperty('--vv-scale', String(inv));
  };
  updateScale();
  if (!window.visualViewport) return;
  window.visualViewport.addEventListener('resize', updateScale);
  window.visualViewport.addEventListener('scroll', updateScale);
}

function getPlotMaps(state) {
  const { margin, plotWidth, plotHeight, totalDuration, tempMax } = state;
  const mapX = (t) => margin.left + (Math.max(0, t) / totalDuration) * plotWidth;
  const mapTempY = (temp) => margin.top + plotHeight - (clamp(temp, 0, tempMax) / tempMax) * plotHeight;
  const mapRorY = (rorVal) => mapTempY(rorVal * 10);
  return { mapX, mapTempY, mapRorY };
}

function mount(batch) {
  const root = document.querySelector('#batch').content.firstElementChild.cloneNode(true);
  const chartCanvas = root.querySelector('canvas');
  const chartContainer = chartCanvas.parentElement;
  const [downloadBtn,shareBtn,removeBtn] = root.querySelectorAll('button');
  const report = message => root.querySelector('[role=status]').textContent = message;
  const controller = new AbortController();
  const { signal } = controller;
  let plotState, tooltipEl, activePointerId = null;
  root.querySelector('strong').textContent = '#' + batch.id + ' ' + batch.name;
  root.querySelector('.phase').textContent = batch.phases.display;
  root.querySelector('.minor').textContent = batch.phases.dropText;
  if (batch.totalTime < 30 || batch.samples.length < 30)
    root.querySelector('.meta').textContent = '警告：資料時間軸可能解析異常';
  document.querySelector('#charts').append(root);
  setupPointerInteractions();
  batch.draw = scale => {
    clearInteraction();
    plotState = renderChart(chartCanvas,batch,scale,1);
  };
  batch.dispose = () => {
    controller.abort();
    chartCanvas.width = 0;
    root.remove();
  };
  removeBtn.onclick = () => {
    batch.dispose();
    batches.splice(batches.indexOf(batch),1);
    if (shared.checked) redraw();
    panel.refresh();
    updateStatus('共 ' + batches.length + ' 批');
  };

  function exportImage(share) {
    const canvas = document.createElement('canvas');
    try {
      renderChart(canvas,batch,batch.scale,window.devicePixelRatio || 1);
      const blob = dataUrlToBlob(canvas.toDataURL('image/png'));
      if (!blob.size) throw new Error();
      const file = new File([blob],batch.title+'.png',{type:'image/png'});
      if (share && navigator.share && navigator.canShare?.({files:[file]})) {
        navigator.share({files:[file]}).then(() => report('已分享圖片。')).catch(e => {
          if (e.name === 'AbortError') report('已取消分享');
          else download(file);
        });
      } else download(file);
    } catch {
      report('無法匯出圖片，請確認裝置可用記憶體。');
    } finally {
      canvas.width = 0;
    }
  }
  function download(file) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),60000);
  }
  downloadBtn.onclick = () => exportImage(false);
  shareBtn.onclick = () => exportImage(true);

  function setupPointerInteractions() {
    chartCanvas.addEventListener('pointerdown', (evt) => {
      if (!plotState) return;
      if (activePointerId !== null) return;
      activePointerId = evt.pointerId;
      chartCanvas.setPointerCapture(evt.pointerId);
      handlePointerMove(evt);
    });
    chartCanvas.addEventListener('pointermove', (evt) => {
      if (evt.pointerId === activePointerId) handlePointerMove(evt);
    });
    // pointerup / pointercancel 都會由瀏覽器自動釋放 capture。
    chartCanvas.addEventListener('lostpointercapture', (evt) => {
      if (evt.pointerId === activePointerId) activePointerId = null;
    });
    document.addEventListener('pointerdown', (evt) => {
      if (chartCanvas.contains(evt.target)) return;
      if (tooltipEl && tooltipEl.contains(evt.target)) return;
      clearInteraction();
    }, { signal });
    document.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') clearInteraction();
    }, { signal });
  }


  function handlePointerMove(evt) {
    if (!plotState) return;
    const { margin, plotWidth, totalDuration, samples, ror, width, height } = plotState;
    if (!plotState.baseCanvas) {
      plotState.baseCanvas = document.createElement('canvas');
      plotState.baseCanvas.width = chartCanvas.width;
      plotState.baseCanvas.height = chartCanvas.height;
      plotState.baseCanvas.getContext('2d').drawImage(chartCanvas,0,0);
    }
    const rect = chartCanvas.getBoundingClientRect();
    const cssX = (evt.clientX - rect.left) * width / rect.width;
    const clampedX = clamp(cssX, margin.left, width - margin.right);
    const tClick = clamp(((clampedX - margin.left) / plotWidth) * totalDuration, 0, totalDuration);
    const nearestIdx = findNearestSampleIndex(samples, tClick);
    if (nearestIdx === -1) return;
    const sample = samples[nearestIdx];
    const maps = getPlotMaps(plotState);
    const ctx = chartCanvas.getContext('2d');
    restoreBaseImage(ctx, plotState.baseCanvas);

    const xCursor = maps.mapX(sample.t);
    ctx.save();
    ctx.strokeStyle = 'rgba(100,116,139,0.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xCursor, margin.top);
    ctx.lineTo(xCursor, height - margin.bottom);
    ctx.stroke();
    ctx.restore();

    drawCursorPoint(ctx, xCursor, maps.mapTempY(sample.bt), '#f97316');
    if (Number.isFinite(sample.et)) {
      drawCursorPoint(ctx, xCursor, maps.mapTempY(sample.et), '#94a3b8');
    }
    if (Number.isFinite(ror[nearestIdx])) {
      drawCursorPoint(ctx, xCursor, maps.mapRorY(ror[nearestIdx]), '#3b82f6');
    }

    const tooltip = getTooltip();
    const eventLabel = sample.event && sample.event !== 'NULL'
      ? sample.event
      : plotState.events.find((e) => e.idx === nearestIdx)?.label;
    const timeText = `時間 ${formatTimeLabel(sample.t)}`;
    const btText = `BT ${Number.isFinite(sample.bt) ? Math.round(sample.bt) : '--'}°C`;
    const etText = `ET ${Number.isFinite(sample.et) ? Math.round(sample.et) : '--'}°C`;
    const rorText = `RoR ${Number.isFinite(ror[nearestIdx]) ? ror[nearestIdx].toFixed(1) : '--'} °C/分`;
    const powerText = `火力 ${Number.isFinite(sample.power) ? sample.power : '--'}`;
    const fanText = `風門 ${Number.isFinite(sample.fan) ? sample.fan : '--'}`;
    const eventText = eventLabel ? `事件 ${eventLabel}` : '';
    setTooltipContent(tooltip, [timeText, btText, etText, rorText, `${powerText} ${fanText}`, eventText].filter(Boolean));
    positionTooltipCentered();
    tooltip.style.opacity = '1';
  }

  function setTooltipContent(tooltip, items) {
    tooltip.innerHTML = '';
    items.forEach((item, idx) => {
      if (idx > 0) {
        const separator = document.createElement('span');
        separator.textContent = '｜';
        separator.style.opacity = '0.65';
        separator.style.flex = '0 0 auto';
        tooltip.appendChild(separator);
      }
      const chunk = document.createElement('span');
      chunk.textContent = item;
      chunk.style.whiteSpace = 'nowrap';
      chunk.style.flex = '0 0 auto';
      tooltip.appendChild(chunk);
    });
  }


  function positionTooltipCentered() {
    if (!tooltipEl || !chartContainer) return;
    const containerWidth = chartContainer.getBoundingClientRect().width;
    const tooltipWidth = tooltipEl.offsetWidth;
    const xCenter = (containerWidth - tooltipWidth) / 2;
    const maxX = Math.max(8, containerWidth - tooltipWidth - 8);
    const x = Math.max(8, Math.min(xCenter, maxX));
    tooltipEl.style.left = `${x}px`;
  }

  function restoreBaseImage(ctx, baseCanvas) {
    if (!ctx || !baseCanvas) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, chartCanvas.width, chartCanvas.height);
    ctx.drawImage(baseCanvas, 0, 0);
    ctx.restore();
  }

  function drawCursorPoint(ctx, x, y, color) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function getTooltip() {
    if (tooltipEl) return tooltipEl;
    const containerStyle = window.getComputedStyle(chartContainer);
    if (containerStyle.position === 'static') {
      chartContainer.style.position = 'relative';
    }
    if (parseFloat(containerStyle.paddingTop) < 40) {
      chartContainer.style.paddingTop = '40px';
    }
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'cursor-tooltip';
    tooltipEl.style.position = 'absolute';
    tooltipEl.style.top = '0';
    tooltipEl.style.left = '0';
    tooltipEl.style.right = 'auto';
    tooltipEl.style.width = 'max-content';
    tooltipEl.style.transform = 'scale(var(--vv-scale, 1))';
    tooltipEl.style.transformOrigin = 'top left';
    tooltipEl.style.willChange = 'transform';
    tooltipEl.style.zIndex = '3';
    tooltipEl.style.padding = '6px 10px';
    tooltipEl.style.boxSizing = 'border-box';
    tooltipEl.style.background = 'rgba(255,255,255,0.95)';
    tooltipEl.style.border = '1px solid rgba(15,23,42,0.15)';
    tooltipEl.style.borderRadius = '8px 8px 0 0';
    tooltipEl.style.color = '#0f172a';
    tooltipEl.style.fontFamily = '"Inter", system-ui, sans-serif';
    tooltipEl.style.fontSize = 'clamp(12px, 3.5vw, 18px)';
    tooltipEl.style.lineHeight = '1.35';
    tooltipEl.style.maxWidth = 'calc(100% / var(--vv-scale, 1) - 16px)';
    tooltipEl.style.maxHeight = '30vh';
    tooltipEl.style.overflow = 'auto';
    tooltipEl.style.display = 'flex';
    tooltipEl.style.flexWrap = 'wrap';
    tooltipEl.style.gap = '0 6px';
    tooltipEl.style.whiteSpace = 'normal';
    tooltipEl.style.wordBreak = 'normal';
    tooltipEl.style.overflowWrap = 'normal';
    tooltipEl.style.pointerEvents = 'none';
    tooltipEl.style.opacity = '0';
    tooltipEl.style.transition = 'opacity 0.1s ease';
    chartContainer.appendChild(tooltipEl);
    return tooltipEl;
  }

  function findNearestSampleIndex(samples, target) {
    let lo = 0;
    let hi = samples.length - 1;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const tMid = samples[mid].t;
      if (tMid === target) return mid;
      if (tMid < target) lo = mid + 1;
      else hi = mid - 1;
    }
    const candidates = [];
    if (lo < samples.length) candidates.push(lo);
    if (lo - 1 >= 0) candidates.push(lo - 1);
    if (!candidates.length) return -1;
    let best = candidates[0];
    let bestDiff = Math.abs(samples[best].t - target);
    for (let i = 1; i < candidates.length; i++) {
      const idx = candidates[i];
      const diff = Math.abs(samples[idx].t - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = idx;
      }
    }
    return best;
  }

  function clearInteraction() {
    if (activePointerId !== null && chartCanvas?.hasPointerCapture?.(activePointerId)) {
      chartCanvas.releasePointerCapture(activePointerId);
    }
    activePointerId = null;
    if (tooltipEl) {
      tooltipEl.style.opacity = '0';
      tooltipEl.innerHTML = '';
    }
    if (plotState?.baseCanvas) {
      const ctx = chartCanvas.getContext('2d');
      restoreBaseImage(ctx, plotState.baseCanvas);
      plotState.baseCanvas.width = 0;
      plotState.baseCanvas = null;
    }
  }
}
