/* =============================================
   Agrometeorologia Vylor — app.js
   Dashboard consome apenas os CSVs consolidados
   pelo pipeline ETL (GitHub Actions diário).
   Nenhuma chave de API é exposta no browser.
   ============================================= */

const REFRESH_INTERVAL_MS = 30 * 60 * 1000; // re-lê os CSVs a cada 30 min
const CSV_SOURCES = ['dados_climaticos_brasil.csv', 'dados_davis_brasil.csv'];
const NASA_CSV = 'dados_nasa_power.csv';
const NASA_COMPARE_KEY = 'climaticos:nasaCompare';
const NASA_COLOR = '#e2e8f0';
const NASA_LABEL = 'NASA POWER';

const PALETTE = ['#38bdf8','#818cf8','#34d399','#fb923c','#f472b6','#facc15','#a78bfa','#22d3ee'];
const CHART_DEFAULTS = {
  responsive: true, maintainAspectRatio: false,
  plugins: { legend: { labels: { color: '#8b9ab0', font: { size: 11, family: 'Inter' }, boxWidth: 12 } } },
  scales: {
    x: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#8b9ab0', font: { size: 10 }, maxRotation: 45 } },
    y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#8b9ab0', font: { size: 10 } } }
  }
};

/* ==========================================
   UNIDADES DE TEMPERATURA E PARÂMETROS DE GDU
   ========================================== */
const TEMP_UNITS = { C: '°C', F: '°F' };
const TEMP_UNIT_KEY = 'climaticos:tempUnit';

const GDU_BASE_OPTIONS = [
  { v: 10, tag: 'Milho / Soja' },
  { v: 5,  tag: 'Trigo / Inverno' },
  { v: 12, tag: 'Feijão / Arroz' },
  { v: 15, tag: 'Cana / Algodão' },
  { v: 8,  tag: 'Girassol' }
];
const GDU_CAP_OPTIONS = [
  { v: 30,   tag: 'Milho (DuPont)' },
  { v: 32,   tag: 'Teto alto' },
  { v: 26,   tag: 'Teto baixo' },
  { v: null, tag: 'Sem teto (clássico)' }
];
const GDU_DEFAULT_BASE = 10; // 50 °F — milho
const GDU_DEFAULT_CAP = 30;  // 86 °F — milho
const GDU_CAP_NONE = 'none';

let tempUnit = 'C';
try {
  if (localStorage.getItem(TEMP_UNIT_KEY) === 'F') tempUnit = 'F';
} catch (e) { /* storage indisponível: mantém °C */ }

let rawData = [];
let filteredData = [];
let charts = {};
let refreshTimer = null;
let lastUpdate = null;
let dateRange = { min: '', max: '' };
let loading = false;
// Série de comparação NASA POWER (mesmas estações/coordenadas) e pares estação·dia
let nasaData = [];
let nasaFiltered = [];
let nasaCompare = false;
try { nasaCompare = localStorage.getItem(NASA_COMPARE_KEY) === '1'; } catch (e) { /* storage indisponível */ }
// ?nasa=1 / ?nasa=0 na URL tem prioridade (links compartilháveis)
const nasaParam = new URLSearchParams(location.search).get('nasa');
if (nasaParam === '1' || nasaParam === '0') nasaCompare = nasaParam === '1';

/* ==========================================
   CARGA DE DADOS — CSVs consolidados
   ========================================== */
function cachedUrl(file) {
  // Quebra o cache HTTP para buscar sempre a versão mais recente do CSV
  return file + '?t=' + encodeURIComponent(new Date().toISOString());
}

function parseCSV(url) {
  return new Promise((resolve, reject) => {
    Papa.parse(url, {
      download: true, header: true, dynamicTyping: true, skipEmptyLines: true,
      complete: (r) => resolve(r.data),
      error: (e) => reject(e)
    });
  });
}

function normalize(row) {
  // Uniformiza tipos numéricos vindos do PapaParse (strings em alguns casos)
  ['tair_mean','tair_max','tair_min','rh_mean','precip','et','wind_speed','wind_speed_max','wind_speed_min','vpd','swdw','ndvi','lat','lon']
    .forEach(k => { if (row[k] !== '' && row[k] != null) { const n = Number(row[k]); row[k] = isNaN(n) ? null : n; } });
  return row;
}

async function loadFromCSV(toastMsg = '📊 Dados carregados do pipeline ETL.') {
  if (loading) return;
  loading = true;
  setLoadingState(true, 'Carregando dados consolidados...');
  try {
    const sources = await Promise.all(
      CSV_SOURCES.map(source => parseCSV(cachedUrl(source)).then(rows => rows.map(normalize)))
    );
    const data = sources.flat().filter(r => r.device && r.date);
    if (!data.length) throw new Error('CSVs sem registros');
    rawData = data;
    // NASA POWER é opcional: falha na carga não impede o dashboard
    try {
      nasaData = (await parseCSV(cachedUrl(NASA_CSV))).map(normalize).filter(r => r.device && r.date);
    } catch (err) {
      console.warn('NASA POWER indisponível:', err);
      nasaData = [];
    }
    lastUpdate = new Date();
    setLoadingState(false);
    updateLastUpdateBadge();
    populateFilters();
    applyFilters();
    showToast(toastMsg);
  } catch (e) {
    console.error('Falha ao carregar CSVs:', e);
    if (rawData.length) {
      // Recarga falhou mas já há dados na tela: mantém o dashboard e só avisa
      setLoadingState(false);
      showToast('⚠️ Não foi possível atualizar os dados. Exibindo a última versão carregada.');
    } else {
      // Sem dados: mantém o overlay com a mensagem de erro (antes era removido logo em seguida)
      const overlay = document.getElementById('loadingOverlay');
      if (overlay) {
        overlay.innerHTML =
          '<div style="text-align:center"><div style="font-size:2rem;margin-bottom:12px">⚠️</div><div>Não foi possível carregar os dados.<br>Verifique sua conexão ou execute o pipeline ETL.</div></div>';
      }
    }
  } finally {
    loading = false;
  }
}

function setLoadingState(loading, msg = '') {
  let overlay = document.getElementById('loadingOverlay');
  if (loading) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'loadingOverlay';
      overlay.style.cssText = `
        position:fixed;inset:0;background:rgba(11,15,25,0.92);
        display:flex;align-items:center;justify-content:center;
        z-index:9999;font-family:'Inter',sans-serif;color:#e8edf5;
        flex-direction:column;gap:16px;`;
      overlay.innerHTML = `
        <div class="spinner"></div>
        <div id="loadingMsg" style="font-size:0.9rem;color:#8b9ab0">${msg}</div>`;
      document.body.appendChild(overlay);
    } else {
      // Overlay pode estar com a mensagem de erro de uma tentativa anterior: restaura o spinner
      overlay.innerHTML = '<div class="spinner"></div><div id="loadingMsg" style="font-size:0.9rem;color:#8b9ab0"></div>';
      document.getElementById('loadingMsg').textContent = msg;
    }
  } else {
    if (overlay) overlay.remove();
  }
}

function updateLastUpdateBadge() {
  const badge = document.getElementById('lastUpdateBadge');
  if (!badge) return;
  if (lastUpdate) {
    badge.textContent = '↻ ' + lastUpdate.toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' });
    badge.title = 'Última atualização (CSVs): ' + lastUpdate.toLocaleString('pt-BR');
    badge.style.borderColor = 'var(--accent3)';
    badge.style.color = 'var(--accent3)';
  } else {
    badge.textContent = '—';
  }
}

function scheduleAutoRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    loadFromCSV('🔄 Dados atualizados automaticamente!');
  }, REFRESH_INTERVAL_MS);
}

function showToast(msg) {
  const t = document.createElement('div');
  t.style.cssText = `
    position:fixed;bottom:24px;right:24px;background:#1a2236;
    border:1px solid var(--accent3);color:var(--text);
    padding:12px 20px;border-radius:10px;font-size:0.82rem;
    font-family:'Inter',sans-serif;z-index:9998;
    animation:fadeIn 0.3s ease;box-shadow:0 8px 32px rgba(0,0,0,0.5);`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}

/* ==========================================
   FILTERS
   ========================================== */
function fillOption(select, value, label = value) {
  const exists = [...select.options].some(o => o.value === value);
  if (!exists) select.add(new Option(label, value));
}

/* Preenche as opções dos filtros (idempotente: pode rodar a cada recarga). */
function populateFilters() {
  const stations = [...new Set(rawData.map(r => r.device))].sort();
  const states   = [...new Set(rawData.map(r => r.state).filter(Boolean))].sort();
  const dates    = rawData.map(r => r.date).filter(Boolean).sort();
  dateRange = { min: dates[0] || '', max: dates[dates.length - 1] || '' };

  const stSel = document.getElementById('stationFilter');
  stations.forEach(s => {
    const info = rawData.find(r => r.device === s);
    fillOption(stSel, s, info && info.city ? `${s} · ${info.city}` : s);
  });

  const statesSel = document.getElementById('stateFilter');
  states.forEach(s => fillOption(statesSel, s));

  const startEl = document.getElementById('startDate');
  const endEl = document.getElementById('endDate');
  if (!startEl.value && dateRange.min) startEl.value = dateRange.min;
  if (!endEl.value && dateRange.max) endEl.value = dateRange.max;
}

/* Registra os eventos dos controles uma única vez (no boot). */
function bindControls() {
  const gduBaseSel = document.getElementById('gduBase');
  const gduCapSel = document.getElementById('gduCap');
  const tempUnitSel = document.getElementById('tempUnit');
  gduBaseSel.addEventListener('change', renderGDUDependents);
  gduCapSel.addEventListener('change', renderGDUDependents);
  tempUnitSel.addEventListener('change', () => {
    tempUnit = tempUnitSel.value === 'F' ? 'F' : 'C';
    try { localStorage.setItem(TEMP_UNIT_KEY, tempUnit); } catch (e) { /* ignora */ }
    applyTempUnit();
    updateKPIs();
    renderAll();
  });

  document.getElementById('kpi-gdu-alt').addEventListener('click', () => {
    tempUnitSel.value = tempUnit === 'C' ? 'F' : 'C';
    tempUnitSel.dispatchEvent(new Event('change'));
  });

  const nasaToggle = document.getElementById('nasaCompare');
  nasaToggle.checked = nasaCompare;
  nasaToggle.addEventListener('change', () => {
    nasaCompare = nasaToggle.checked;
    try { localStorage.setItem(NASA_COMPARE_KEY, nasaCompare ? '1' : '0'); } catch (e) { /* ignora */ }
    renderAll();
  });

  document.getElementById('applyFilter').addEventListener('click', applyFilters);
  document.getElementById('resetFilter').addEventListener('click', () => {
    document.getElementById('stationFilter').value = 'all';
    document.getElementById('stateFilter').value = 'all';
    gduBaseSel.value = String(GDU_DEFAULT_BASE);
    gduCapSel.value = String(GDU_DEFAULT_CAP);
    document.getElementById('startDate').value = dateRange.min;
    document.getElementById('endDate').value   = dateRange.max;
    applyFilters();
  });
  document.getElementById('refreshBtn').addEventListener('click', () => {
    loadFromCSV('🔄 Dados mais recentes carregados.');
  });
}

function applyFilters() {
  const station   = document.getElementById('stationFilter').value;
  const state     = document.getElementById('stateFilter').value;
  const startDate = document.getElementById('startDate').value;
  const endDate   = document.getElementById('endDate').value;

  filteredData = rawData.filter(r => {
    if (station !== 'all' && r.device !== station) return false;
    if (state   !== 'all' && r.state   !== state)   return false;
    if (startDate && r.date < startDate) return false;
    if (endDate   && r.date > endDate)   return false;
    return true;
  });

  // Comparação justa: só os mesmos pares estação·dia presentes nos dados das estações
  const pairs = new Set(filteredData.map(r => r.device + '|' + r.date));
  nasaFiltered = nasaData.filter(r => pairs.has(r.device + '|' + r.date));

  updateKPIs();
  renderAll();
}

/* ==========================================
   KPIs
   ========================================== */
function values(arr, key) { return arr.map(r => r[key]).filter(x => x != null && x !== '' && !isNaN(x)); }
function avg(arr, key) { const v = values(arr, key); return v.length ? v.reduce((a,b) => a+b, 0)/v.length : null; }
function sum(arr, key) { return values(arr, key).reduce((a,b) => a+b, 0); }
// reduce em vez de Math.max(...v): evita estouro de pilha com muitos registros
function maxVal(arr, key) { const v = values(arr, key); return v.length ? v.reduce((a,b) => a > b ? a : b) : null; }
function minVal(arr, key) { const v = values(arr, key); return v.length ? v.reduce((a,b) => a < b ? a : b) : null; }
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHTML(v) { return String(v ?? '').replace(/[&<>"']/g, c => HTML_ESCAPES[c]); }
function fmt(v, dec=1) {
  if (v == null || isNaN(v)) return '—';
  return Number(v).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function toNum(v) { return (v == null || v === '' || isNaN(v)) ? null : Number(v); }

function tempUnitLabel() { return TEMP_UNITS[tempUnit] || TEMP_UNITS.C; }
function altUnitLabel() { return tempUnit === 'F' ? TEMP_UNITS.C : TEMP_UNITS.F; }
function cToF(c) { return c * 9 / 5 + 32; }
function toUnit(c) { const n = toNum(c); return n == null ? null : (tempUnit === 'F' ? cToF(n) : n); }

// Conversões de Graus-Dia (GDU): 1 °C·dia = 1.8 °F·dia (variação de temperatura)
function toGduUnit(celsiusGDU) {
  const n = toNum(celsiusGDU);
  return n == null ? null : (tempUnit === 'F' ? n * 9 / 5 : n);
}
function toAltGduUnit(celsiusGDU) {
  const n = toNum(celsiusGDU);
  return n == null ? null : (tempUnit === 'F' ? n : n * 9 / 5);
}

function getTBase() {
  const el = document.getElementById('gduBase');
  if (!el) return GDU_DEFAULT_BASE;
  const v = parseFloat(el.value);
  return isNaN(v) ? GDU_DEFAULT_BASE : v;
}

function getTCap() {
  const el = document.getElementById('gduCap');
  if (!el || el.value === GDU_CAP_NONE) return null;
  const v = parseFloat(el.value);
  return isNaN(v) ? GDU_DEFAULT_CAP : v;
}

function gduBasisLabel() {
  const base = getTBase();
  const cap = getTCap();
  const u = tempUnitLabel();
  const baseTxt = `Base ${fmt(toUnit(base), 0)} ${u}`;
  return cap == null ? `${baseTxt} · Sem teto` : `${baseTxt} · Teto ${fmt(toUnit(cap), 0)} ${u}`;
}

/* Graus-Dia de Desenvolvimento — Soma Térmica (Gilmore & Rogers, 1958;
   DuPont Pioneer, Corn Growth and Development).

     GDD = ((Tmín. + Tmáx.) / 2) − Tbase

   Tmín. é a temperatura diária mínima, limitada a Tbase e Tteto.
   Tmáx. é a temperatura diária máxima, limitada a Tbase e Tteto.
   Para o milho: Tbase = 50 °F (10 °C) e Tteto = 86 °F (30 °C).

   Calculado internamente em °C e convertido para °F·dia via toGduUnit() quando aplicável. */
function calcGDU(row, tBase = getTBase(), tCap = getTCap()) {
  let tMin = toNum(row.tair_min);
  let tMax = toNum(row.tair_max);
  if (tMin == null || tMax == null) {
    tMin = toNum(row.tair_mean);
    tMax = tMin;
  }
  if (tMin == null) return null;
  let lo = Math.max(tMin, tBase);
  if (tCap != null) lo = Math.min(lo, tCap);
  let hi = tCap == null ? Math.max(tMax, tBase) : Math.max(tBase, Math.min(tMax, tCap));
  if (hi < lo) return 0;
  return Math.max(0, (lo + hi) / 2 - tBase);
}

function dailyMeanGDU(data, tBase, tCap) {
  const dates = getDateLabels(data);
  const dateMap = new Map();
  dates.forEach(d => dateMap.set(d, []));
  data.forEach(r => {
    if (dateMap.has(r.date)) {
      const g = calcGDU(r, tBase, tCap);
      if (g != null) dateMap.get(r.date).push(g);
    }
  });
  return dates.map(dt => {
    const vals = dateMap.get(dt);
    return (vals && vals.length) ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  });
}

function renderGDUDependents() {
  updateKPIs();
  renderGDUChart();
  renderTable();
}

function updateKPIs() {
  const d = filteredData;
  const stations = [...new Set(d.map(r => r.device))];
  const u = tempUnitLabel();
  const altU = altUnitLabel();
  document.getElementById('totalStations').textContent = `${stations.length} Estações`;
  document.getElementById('totalRecords').textContent  = `${d.length} Registros`;

  document.getElementById('kpi-temp-val').textContent   = fmt(toUnit(avg(d,'tair_mean'))) + ' ' + u;
  document.getElementById('kpi-temp-range').textContent = `Máx ${fmt(toUnit(maxVal(d,'tair_max')))} · Mín ${fmt(toUnit(minVal(d,'tair_min')))} ${u}`;
  document.getElementById('kpi-rh-val').textContent     = fmt(avg(d,'rh_mean'),0) + ' %';
  // Chuva acumulada = soma das médias diárias entre estações (como o GDU).
  // Somar todas as linhas multiplicava o total pelo número de estações.
  const precipDaily = aggregateByDate(d, 'precip').filter(v => v != null);
  document.getElementById('kpi-precip-val').textContent = fmt(precipDaily.reduce((a, b) => a + b, 0), 0) + ' mm';
  const precipSub = document.getElementById('kpi-precip-sub');
  if (precipSub) precipSub.textContent = stations.length > 1 ? 'Período · média regional' : 'Período selecionado';
  document.getElementById('kpi-et-val').textContent     = fmt(avg(d,'et')) + ' mm/dia';
  // Vento — média geral, mínima e máxima (rajada) do período
  document.getElementById('kpi-wind-val').textContent   = fmt(avg(d,'wind_speed'));
  document.getElementById('kpi-wind-min').textContent   = fmt(windMin(d));
  document.getElementById('kpi-wind-max').textContent   = fmt(windMax(d));
  document.getElementById('kpi-vpd-val').textContent    = fmt(avg(d,'vpd')) + ' kPa';
  document.getElementById('kpi-swdw-val').textContent   = fmt(avg(d,'swdw')) + ' MJ/m²';
  document.getElementById('kpi-ndvi-val').textContent   = fmt(avg(d,'ndvi'),2);

  // GDU — Soma térmica convertida conforme a unidade de temperatura selecionada
  const tBase = getTBase();
  const tCap = getTCap();
  const dailyGDUsC = dailyMeanGDU(d, tBase, tCap);
  const totalGDUC = dailyGDUsC.reduce((a, b) => a + b, 0);
  const avgGDUC = dailyGDUsC.length ? totalGDUC / dailyGDUsC.length : 0;

  const totalGDU = toGduUnit(totalGDUC);
  const avgGDU = toGduUnit(avgGDUC);
  const altGDU = toAltGduUnit(totalGDUC);
  const isSingleStation = document.getElementById('stationFilter') && document.getElementById('stationFilter').value !== 'all';

  const gduValEl = document.getElementById('kpi-gdu-val');
  const gduUnitEl = document.getElementById('kpi-gdu-unit');
  const gduAltEl = document.getElementById('kpi-gdu-alt');
  const gduSubEl = document.getElementById('kpi-gdu-sub');

  if (gduValEl) {
    gduValEl.textContent = fmt(totalGDU, 0);
  }
  if (gduUnitEl) {
    gduUnitEl.textContent = `${u}·dia`;
  } else if (gduValEl) {
    gduValEl.textContent = `${fmt(totalGDU, 0)} ${u}·dia`;
  }

  if (gduAltEl) {
    gduAltEl.textContent = `≡ ${fmt(altGDU, 0)} ${altU}·dia`;
    gduAltEl.title = `Equivalente: clique para alternar para ${altU}`;
  }
  if (gduSubEl) {
    gduSubEl.innerHTML = `<span>${gduBasisLabel()}</span><span class="gdu-sep">·</span><span>Média <strong>${fmt(avgGDU, 1)}</strong> ${u}/dia${isSingleStation ? '' : ' (Reg.)'}</span>`;
  }
}

/* Rótulos estáticos que dependem da unidade de temperatura */
function findOption(id, value) {
  const el = document.getElementById(id);
  return el ? [...el.options].find(o => o.value === value) : null;
}

function applyTempUnit() {
  const u = tempUnitLabel();
  const tempUnitSel = document.getElementById('tempUnit');
  if (tempUnitSel) tempUnitSel.value = tempUnit;

  GDU_BASE_OPTIONS.forEach(o => {
    const opt = findOption('gduBase', String(o.v));
    if (opt) opt.textContent = `${fmt(toUnit(o.v), 0)} ${u} · ${o.tag}`;
  });
  GDU_CAP_OPTIONS.forEach(o => {
    const opt = findOption('gduCap', o.v == null ? GDU_CAP_NONE : String(o.v));
    if (opt) opt.textContent = o.v == null ? o.tag : `${fmt(toUnit(o.v), 0)} ${u} · ${o.tag}`;
  });

  const labels = {
    chartTempTitle: `🌡️ Temperatura Diária (${u})`,
    chartCompareSub: `Temperatura média (${u})`,
    thTempMean: `T. Média (${u})`,
    thTempMax: `T. Max (${u})`,
    thTempMin: `T. Min (${u})`,
    thGDU: `GDU Acum. (${u}·dia)`
  };
  Object.entries(labels).forEach(([id, text]) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  });
}

/* ==========================================
   CHARTS
   ========================================== */
function destroyChart(id) { if (charts[id]) { charts[id].destroy(); charts[id] = null; } }
function getDateLabels(data) { return [...new Set(data.map(r => r.date).filter(Boolean))].sort(); }
function groupBy(data, key) {
  const map = new Map();
  data.forEach(r => {
    const k = r[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  });
  return map;
}
function aggregateByDate(data, key, fn='avg') {
  const byDate = groupBy(data, 'date');
  return getDateLabels(data).map(d => {
    const vals = values(byDate.get(d) || [], key);
    if (!vals.length) return null;
    const total = vals.reduce((a,b)=>a+b,0);
    return fn === 'sum' ? total : total/vals.length;
  });
}

function makeLineChart(id, labels, datasets, yLabel='') {
  destroyChart(id);
  const ctx = document.getElementById(id).getContext('2d');
  charts[id] = new Chart(ctx, {
    type: 'line', data: { labels, datasets },
    options: {
      ...CHART_DEFAULTS,
      interaction: { mode: 'index', intersect: false },
      plugins: { ...CHART_DEFAULTS.plugins, tooltip: { mode: 'index', intersect: false } },
      scales: {
        x: { ...CHART_DEFAULTS.scales.x,
          ticks: { ...CHART_DEFAULTS.scales.x.ticks, callback(v,i) {
            const skip = Math.ceil(labels.length / 15);
            return i % skip === 0 ? labels[i] : '';
          }}
        },
        y: { ...CHART_DEFAULTS.scales.y, title: { display: !!yLabel, text: yLabel, color: '#8b9ab0', font:{size:10} } }
      }
    }
  });
}

function makeBarChart(id, labels, datasets) {
  destroyChart(id);
  const ctx = document.getElementById(id).getContext('2d');
  charts[id] = new Chart(ctx, { type: 'bar', data: { labels, datasets }, options: { ...CHART_DEFAULTS } });
}

function renderAll() {
  renderTempChart(); renderPrecipChart(); renderRHChart();
  renderETChart(); renderVPDChart(); renderCompareChart();
  renderGDUChart(); renderWindChart(); renderSWDWChart(); renderTable();
  renderNasaTable();
}

/* Série NASA POWER (tracejada) alinhada às datas do gráfico; [] se a comparação estiver desligada */
function nasaSeries(labels, key, label, { fn = 'avg', map = v => v, type } = {}) {
  if (!nasaCompare || !nasaFiltered.length) return [];
  const byDate = groupBy(nasaFiltered, 'date');
  const data = labels.map(d => {
    const vals = values(byDate.get(d) || [], key);
    if (!vals.length) return null;
    const total = vals.reduce((a, b) => a + b, 0);
    return map(fn === 'sum' ? total : total / vals.length);
  });
  const ds = { label: `${NASA_LABEL} · ${label}`, data, borderColor: NASA_COLOR,
    backgroundColor: 'rgba(226,232,240,0.35)', borderDash: [5, 4], borderWidth: 1.5,
    tension: 0.3, fill: false, pointRadius: 0, spanGaps: true };
  if (type) ds.type = type;
  return [ds];
}

function renderTempChart() {
  const labels = getDateLabels(filteredData);
  const u = tempUnitLabel();
  const inUnit = key => aggregateByDate(filteredData, key).map(v => toUnit(v));
  makeLineChart('chartTemp', labels, [
    { label: `T. Máx (${u})`, data: inUnit('tair_max'), borderColor: '#fb923c', tension:0.3, fill:false, pointRadius:0 },
    { label: `T. Média (${u})`, data: inUnit('tair_mean'), borderColor: '#38bdf8', tension:0.3, fill:false, pointRadius:0 },
    { label: `T. Mín (${u})`, data: inUnit('tair_min'), borderColor: '#818cf8', backgroundColor:'rgba(129,140,248,0.08)', tension:0.3, fill:'-1', pointRadius:0 },
    ...nasaSeries(labels, 'tair_mean', `T. Média (${u})`, { map: toUnit }),
  ], u);
}

function renderPrecipChart() {
  const labels = getDateLabels(filteredData);
  // média entre estações (com uma estação = o valor dela); somar inflava pelo nº de estações
  const precip = aggregateByDate(filteredData, 'precip');
  makeBarChart('chartPrecip', labels, [{ label:'Precipitação (mm)', data:precip,
    backgroundColor: precip.map(v => v > 0 ? 'rgba(56,189,248,0.75)' : 'rgba(56,189,248,0.15)'),
    borderColor:'#38bdf8', borderWidth:1, borderRadius:3 },
    ...nasaSeries(labels, 'precip', 'Precipitação (mm)', { type: 'line' })]);
}

function renderRHChart() {
  const labels = getDateLabels(filteredData);
  makeLineChart('chartRH', labels, [{ label:'UR (%)', data:aggregateByDate(filteredData,'rh_mean'),
    borderColor:'#34d399', backgroundColor:'rgba(52,211,153,0.1)', fill:true, tension:0.3, pointRadius:0 },
    ...nasaSeries(labels, 'rh_mean', 'UR (%)')], '%');
}

function renderETChart() {
  const labels = getDateLabels(filteredData);
  makeLineChart('chartET', labels, [{ label:'ETo (mm/dia)', data:aggregateByDate(filteredData,'et'),
    borderColor:'#a78bfa', backgroundColor:'rgba(167,139,250,0.1)', fill:true, tension:0.3, pointRadius:0 },
    ...nasaSeries(labels, 'et', 'ETo Hargreaves (mm/dia)')], 'mm/dia');
}

function renderVPDChart() {
  const labels = getDateLabels(filteredData);
  makeLineChart('chartVPD', labels, [{ label:'VPD (kPa)', data:aggregateByDate(filteredData,'vpd'),
    borderColor:'#facc15', backgroundColor:'rgba(250,204,21,0.1)', fill:true, tension:0.3, pointRadius:0 },
    ...nasaSeries(labels, 'vpd', 'VPD (kPa)')], 'kPa');
}

function renderSWDWChart() {
  const labels = getDateLabels(filteredData);
  makeLineChart('chartSWDW', labels, [{ label:'Radiação Solar (MJ/m²)', data:aggregateByDate(filteredData,'swdw'),
    borderColor:'#fb923c', backgroundColor:'rgba(251,146,60,0.1)', fill:true, tension:0.3, pointRadius:0 },
    ...nasaSeries(labels, 'swdw', 'Radiação (MJ/m²)')], 'MJ/m²');
}

function renderCompareChart() {
  const stations = [...new Set(filteredData.map(r => r.device))].sort();
  // array = rótulo em duas linhas (o Chart.js não quebra em '\n')
  const labels   = stations.map(s => { const i = filteredData.find(r=>r.device===s); return [s, i.city || '']; });
  const means    = stations.map(s => toUnit(avg(filteredData.filter(r=>r.device===s),'tair_mean')));
  const datasets = [{ label:`T. Média (${tempUnitLabel()})`, data:means,
    backgroundColor: stations.map((_,i)=>PALETTE[i%PALETTE.length]+'99'),
    borderColor: stations.map((_,i)=>PALETTE[i%PALETTE.length]), borderWidth:1.5, borderRadius:6 }];
  if (nasaCompare && nasaFiltered.length) {
    const nasaBy = groupBy(nasaFiltered, 'device');
    datasets.push({ label:`${NASA_LABEL} · T. Média (${tempUnitLabel()})`,
      data: stations.map(s => toUnit(avg(nasaBy.get(s) || [], 'tair_mean'))),
      backgroundColor:'rgba(226,232,240,0.25)', borderColor:NASA_COLOR, borderWidth:1.5, borderRadius:6 });
  }
  makeBarChart('chartCompare', labels, datasets);
}

function renderGDUChart() {
  destroyChart('chartGDU');
  const canvas = document.getElementById('chartGDU');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const labels = getDateLabels(filteredData);
  const tBase = getTBase();
  const tCap = getTCap();
  const u = tempUnitLabel();
  const dailyC = dailyMeanGDU(filteredData, tBase, tCap);
  const daily = dailyC.map(v => toGduUnit(v));
  const basis = gduBasisLabel();

  let runningSum = 0;
  const cumulative = daily.map(v => {
    runningSum += (v || 0);
    return Number(runningSum.toFixed(1));
  });

  charts['chartGDU'] = new Chart(ctx, {
    data: {
      labels,
      datasets: [
        {
          type: 'bar',
          label: `GDU Diário (${basis})`,
          data: daily.map(v => Number(v.toFixed(1))),
          backgroundColor: 'rgba(56, 189, 248, 0.4)',
          borderColor: '#38bdf8',
          borderWidth: 1,
          borderRadius: 2,
          yAxisID: 'y'
        },
        {
          type: 'line',
          label: `GDU Acumulado (${u}·dia)`,
          data: cumulative,
          borderColor: '#34d399',
          backgroundColor: 'rgba(52, 211, 153, 0.08)',
          fill: true,
          tension: 0.25,
          pointRadius: 0,
          borderWidth: 2,
          yAxisID: 'y1'
        }
      ]
    },
    options: {
      ...CHART_DEFAULTS,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        ...CHART_DEFAULTS.plugins,
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            label(context) {
              const val = context.parsed.y;
              return `${context.dataset.label}: ${fmt(val, 1)} ${u}·dia`;
            }
          }
        }
      },
      scales: {
        x: {
          ...CHART_DEFAULTS.scales.x,
          ticks: {
            ...CHART_DEFAULTS.scales.x.ticks,
            callback(v, i) {
              const skip = Math.ceil(labels.length / 15);
              return i % skip === 0 ? labels[i] : '';
            }
          }
        },
        y: {
          type: 'linear',
          position: 'left',
          title: { display: true, text: `GDU / dia (${u}·dia)`, color: '#8b9ab0', font: { size: 10 } },
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#8b9ab0', font: { size: 10 } }
        },
        y1: {
          type: 'linear',
          position: 'right',
          title: { display: true, text: `GDU Acumulado (${u}·dia)`, color: '#34d399', font: { size: 10 } },
          grid: { drawOnChartArea: false },
          ticks: { color: '#34d399', font: { size: 10 } }
        }
      }
    }
  });
}

/* Vento mín./máx. (rajada) diários vêm do ETL (wind_speed_min / wind_speed_max).
   Registros antigos sem esses campos usam a média diária como aproximação. */
function windMinOf(r) { return toNum(r.wind_speed_min) ?? toNum(r.wind_speed); }
function windMaxOf(r) { return toNum(r.wind_speed_max) ?? toNum(r.wind_speed); }
function windMin(rows) { return minVal(rows.map(r => ({ v: windMinOf(r) })), 'v'); }
function windMax(rows) { return maxVal(rows.map(r => ({ v: windMaxOf(r) })), 'v'); }

function renderWindChart() {
  const labels   = getDateLabels(filteredData);
  const stations = [...new Set(filteredData.map(r => r.device))].sort();
  const sub = document.getElementById('chartWindSub');
  if (sub) sub.textContent = stations.length === 1 ? 'Máx (rajada) · Média · Mín' : 'Média diária por estação';
  // Uma estação: faixa Máx (rajada) · Média · Mín, como no gráfico de temperatura
  if (stations.length === 1) {
    const byDate = groupBy(filteredData, 'date');
    const series = fn => labels.map(d => fn(byDate.get(d) || []));
    makeLineChart('chartWind', labels, [
      { label:'Máx / rajada (m/s)', data:series(windMax), borderColor:'#fb923c', tension:0.3, fill:false, pointRadius:0, borderWidth:1.5 },
      { label:'Média (m/s)', data:series(rows => avg(rows, 'wind_speed')), borderColor:'#38bdf8', tension:0.3, fill:false, pointRadius:0, borderWidth:1.5 },
      { label:'Mín (m/s)', data:series(windMin), borderColor:'#818cf8', backgroundColor:'rgba(129,140,248,0.08)', tension:0.3, fill:'-1', pointRadius:0, borderWidth:1.5 },
      ...nasaSeries(labels, 'wind_speed', 'Média 2 m (m/s)'),
    ], 'm/s');
    return;
  }
  const byStation = groupBy(filteredData, 'device');
  const datasets = stations.map((s,i) => {
    const sd = byStation.get(s);
    const byDate = groupBy(sd, 'date');
    return { label:`${s}·${sd[0].city}`, borderColor:PALETTE[i%PALETTE.length],
      backgroundColor:'transparent', tension:0.3, pointRadius:0, borderWidth:1.5,
      data: labels.map(d => avg(byDate.get(d) || [], 'wind_speed')) };
  });
  datasets.push(...nasaSeries(labels, 'wind_speed', 'Média 2 m (m/s)'));
  makeLineChart('chartWind', labels, datasets, 'm/s');
}

/* Direção predominante = moda do período (antes usava só o 1º registro) */
function prevailingWindDir(rows) {
  const counts = new Map();
  rows.forEach(r => { if (r.wind_dir) counts.set(r.wind_dir, (counts.get(r.wind_dir) || 0) + 1); });
  let best = null, bestN = 0;
  counts.forEach((n, dir) => { if (n > bestN) { best = dir; bestN = n; } });
  return best || '—';
}

function renderTable() {
  const stations = [...new Set(filteredData.map(r => r.device))].sort();
  const tbody = document.getElementById('stationsTableBody');
  tbody.innerHTML = '';
  const tBase = getTBase();
  const tCap = getTCap();
  const byStation = groupBy(filteredData, 'device');
  stations.forEach(s => {
    const d = byStation.get(s);
    const info = d[0];
    const mx = maxVal(d,'tair_max');
    const mn = minVal(d,'tair_min');
    const gduStationC = d.map(r => calcGDU(r, tBase, tCap)).filter(v => v != null).reduce((a,b) => a+b, 0);
    const gduStation = toGduUnit(gduStationC);
    const row = document.createElement('tr');
    row.innerHTML = `
      <td>${escapeHTML(s)}</td><td>${escapeHTML(info.site)}</td><td>${escapeHTML(info.city)}</td><td>${escapeHTML(info.state)}</td>
      <td>${fmt(toUnit(avg(d,'tair_mean')))}</td><td>${fmt(toUnit(mx))}</td><td>${fmt(toUnit(mn))}</td>
      <td><strong>${fmt(gduStation, 0)}</strong></td>
      <td>${fmt(avg(d,'rh_mean'),0)}</td><td>${fmt(sum(d,'precip'),1)}</td>
      <td>${fmt(avg(d,'et'))}</td>
      <td>${fmt(avg(d,'wind_speed'))}</td><td>${fmt(windMin(d))}</td><td>${fmt(windMax(d))}</td>
      <td>${escapeHTML(prevailingWindDir(d))}</td><td>${fmt(avg(d,'vpd'))}</td>
      <td>${fmt(avg(d,'swdw'))}</td><td>${fmt(avg(d,'ndvi'),2)}</td>
      <td>${toNum(info.lat) != null ? Number(info.lat).toFixed(4) : '—'}</td>
      <td>${toNum(info.lon) != null ? Number(info.lon).toFixed(4) : '—'}</td>`;
    tbody.appendChild(row);
  });
}

/* Tabela Estação × NASA POWER — mesmos pares estação·dia; diferenças grandes destacadas */
function pctDiff(station, nasa) {
  if (station == null || nasa == null || nasa === 0) return null;
  return (station - nasa) / Math.abs(nasa) * 100;
}

function deltaCell(station, nasa, dec, { pct = false, warn = Infinity } = {}) {
  if (station == null || nasa == null) return '<td>—</td>';
  const diff = pct ? pctDiff(station, nasa) : station - nasa;
  if (diff == null) return '<td>—</td>';
  const txt = (diff > 0 ? '+' : '') + fmt(diff, pct ? 0 : dec) + (pct ? ' %' : '');
  return `<td class="${Math.abs(diff) >= warn ? 'delta-warn' : 'delta'}">${txt}</td>`;
}

function renderNasaTable() {
  const section = document.getElementById('nasaSection');
  if (!section) return;
  section.hidden = !nasaCompare;
  if (!nasaCompare) return;
  const tbody = document.getElementById('nasaTableBody');
  const note = document.getElementById('nasaNote');
  tbody.innerHTML = '';
  const u = tempUnitLabel();
  document.getElementById('thNasaTemp').textContent = `T. Média (${u}) Est. / NASA`;

  if (!nasaData.length) {
    note.textContent = 'Dados NASA POWER ainda não disponíveis — execute o pipeline (fonte "nasa").';
    return;
  }
  note.textContent = 'Comparação nos mesmos dias com dados da estação. NASA POWER: satélite/modelo em grade de ~50 km; '
    + 'precipitação publicada com ~3 dias de atraso e radiação com ~7. ETo NASA por Hargreaves-Samani.';

  const stations = [...new Set(filteredData.map(r => r.device))].sort();
  const stBy = groupBy(filteredData, 'device');
  const nasaBy = groupBy(nasaFiltered, 'device');
  stations.forEach(s => {
    const d = stBy.get(s);
    const n = nasaBy.get(s) || [];
    const nasaByDate = new Map(n.map(r => [r.date, r]));
    // Cada variável só nos dias em que AS DUAS fontes têm valor (a NASA publica
    // chuva com ~3 dias e radiação com ~7 dias de atraso)
    const paired = key => {
      const st = [], na = [];
      d.forEach(r => {
        const m = nasaByDate.get(r.date);
        if (m && toNum(r[key]) != null && toNum(m[key]) != null) { st.push(r); na.push(m); }
      });
      return [st, na];
    };
    const [pStRows, pNaRows] = paired('precip');
    const pSt = pStRows.length ? sum(pStRows, 'precip') : null;
    const pNa = pNaRows.length ? sum(pNaRows, 'precip') : null;
    const pairAvg = (key, conv = v => v) => {
      const [st, na] = paired(key);
      return [conv(avg(st, key)), conv(avg(na, key))];
    };
    const [tSt, tNa] = pairAvg('tair_mean', toUnit);
    const [sSt, sNa] = pairAvg('swdw');
    const [wSt, wNa] = pairAvg('wind_speed');
    const [eSt, eNa] = pairAvg('et');
    const pair = (a, b, dec = 1) => `<td>${fmt(a, dec)} / ${fmt(b, dec)}</td>`;
    const row = document.createElement('tr');
    row.innerHTML = `
      <td>${escapeHTML(s)}</td><td>${escapeHTML(d[0].city)}</td><td>${n.length}</td>
      ${pair(pSt, pNa)}${deltaCell(pSt, pNa, 1, { pct: true, warn: 30 })}
      ${pair(tSt, tNa)}${deltaCell(tSt, tNa, 1, { warn: tempUnit === 'F' ? 3.6 : 2 })}
      ${pair(sSt, sNa)}${deltaCell(sSt, sNa, 1, { pct: true, warn: 25 })}
      ${pair(wSt, wNa)}${deltaCell(wSt, wNa, 1)}
      ${pair(eSt, eNa)}${deltaCell(eSt, eNa, 1)}`;
    tbody.appendChild(row);
  });
}

/* ==========================================
   BOOT
   ========================================== */
document.addEventListener('DOMContentLoaded', () => {
  // Intervalo padrão: últimos 48 meses (4 anos)
  const today = new Date();
  const start = new Date(today);
  start.setMonth(start.getMonth() - 48);
  const fmt8601 = d => d.toISOString().split('T')[0];

  document.getElementById('startDate').value = fmt8601(start);
  document.getElementById('endDate').value   = fmt8601(today);

  applyTempUnit();
  bindControls();
  loadFromCSV();
  scheduleAutoRefresh();
});

// CSS do spinner inline
const spinnerStyle = document.createElement('style');
spinnerStyle.textContent = `
  .spinner { width:48px;height:48px;border:4px solid rgba(56,189,248,0.2);
    border-top-color:#38bdf8;border-radius:50%;animation:spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes fadeIn { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
`;
document.head.appendChild(spinnerStyle);