import {actions as reviewActions, batchMetrics, classify, groundComparison, referenceLabel, saveDownload, toCsv} from "./audit.mjs";
import {referenceIds} from "./references.mjs";

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const fmt = (value, digits = 3) => Number.isFinite(value) ? new Intl.NumberFormat("vi-VN", {maximumFractionDigits: digits}).format(value) : "–";
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[c]);

const titles = {
  inspect: "Kiểm định bề mặt",
  compare: "Đối chiếu mô hình",
  calibrate: "Hiệu chỉnh ngưỡng",
  benchmark: "Kết quả thực nghiệm",
  report: "Báo cáo kiểm định",
};
const state = {
  data: null, place: "inspect", lot: null, batch: [], selected: null, bundle: null, layer: "heat",
  busy: null, zoom: null, lotProgress: null, waiting: new Set(), results: new Map(), replay: null,
  decisions: new Map(), lotStop: false, useCache: readPref("anomalylab.useCache", true),
};

function readPref(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === "true"; } catch { return fallback; }
}

function writePref(key, value) {
  try { localStorage.setItem(key, String(value)); } catch { /* chế độ riêng tư: bỏ qua */ }
}

function applyReadonly() {
  if (!state.data.readonly) return;
  state.useCache = true;
  for (const id of ["upload-control", "folder-control"]) $(id).hidden = true;
  $("engine").disabled = true;
  $("engine").title = "Kết quả được tính trước bằng mô hình thật trên máy cục bộ. Bản web không nhận ảnh mới.";
  $("engine").textContent = "Chỉ xem · Kết quả tính sẵn";
}

const footerBase = () => state.data.bundles.length + " gói suy luận · " + state.data.benchmark.length + " tổ hợp thực nghiệm";

function showWarmup(w = {}) {
  const text = !w.total ? "Không tính sẵn (app chạy với --no-warmup)."
    : w.running ? "Đang chạy mô hình thật trên ảnh mẫu " + w.done + "/" + w.total + "…"
    : w.computed ? "Đã chạy mô hình thật cho " + w.computed + " kết quả mới trong " + fmt(w.seconds, 0) + " giây; đủ " + w.total + " kết quả, đã lưu ra đĩa."
    : "Đã nạp " + w.total + " kết quả lưu sẵn trên đĩa (tính bằng mô hình thật ở lần chạy trước).";
  $("warmup-status").textContent = text;
  $("warmup-run").disabled = Boolean(w.running);
  $("footer-status").textContent = footerBase() + (w.total ? (w.running ? " · Đang tính sẵn ảnh mẫu " + w.done + "/" + w.total
    : " · Đã tính sẵn " + w.done + " kết quả ảnh mẫu") : "");
  clearTimeout(state.warmupTimer);
  if (w.running) state.warmupTimer = setTimeout(() => request("/api/warmup").then(showWarmup).catch(() => {}), 3000);
}

async function rerunWarmup() {
  try {
    const w = await request("/api/warmup", {method: "POST"});
    state.results.clear();  // bỏ kết quả cũ phía trình duyệt; các lần xem sau lấy kết quả mới
    showWarmup(w);
    render();
  } catch (error) {
    $("warmup-status").textContent = error.message;
  }
}
const CACHED_DISPLAY_DELAY_MS = 500;
const labels = {pass: "Ảnh đạt", fail: "Ảnh lỗi", idle: "Chưa kiểm", review: "Cần xem lại", loading: "Đang quét"};
const prefs = () => ({alpha: Number($("alpha").value) / 100, method: $("method").value});
const current = () => state.batch.find(item => item.id === state.selected);
const resultKey = (item, bundle, config) => [item.id, bundle, config.alpha, config.method].join("|");
const findResult = (item, bundle = state.bundle, config = prefs()) => item && state.results.get(resultKey(item, bundle, config));
const bundleData = id => state.data.bundles.find(bundle => bundle.id === id);
const localeDataset = value => state.data.datasets[value] || value;
const modelName = value => state.data.models[value] || value;
const img = (url, alt, extra = "") => '<img src="' + esc(url) + '" alt="' + esc(alt) + '" ' + extra + '>';
const quiet = message => '<p class="quiet">' + esc(message) + '</p>';
const score = value => {
  if (!Number.isFinite(value)) return "–";
  return Math.abs(value) < 0.001 && value !== 0 ? value.toExponential(2) : fmt(value, 3);
};

async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(typeof error.detail === "string" ? error.detail : "Yêu cầu thất bại (" + response.status + ").");
  }
  return response.json();
}

function announce(message = "", error = false) {
  $("notice").textContent = message;
  $("notice").dataset.kind = error ? "error" : "";
  $("notice").hidden = !message;
}

function setOptions(node, choices, selected = "") {
  node.replaceChildren(...choices.map(([value, text]) => new Option(text, value)));
  if (choices.some(([value]) => value === selected)) node.value = selected;
}

function scopedBundles() {
  return state.lot?.id === "upload" || !state.lot
    ? state.data.bundles
    : state.data.bundles.filter(b => b.dataset === state.lot.dataset && b.category === state.lot.category);
}

function modelsForProduct() {
  const selected = bundleData(state.bundle);
  if (!selected) return [];
  return scopedBundles().filter(b => b.dataset === selected.dataset && b.category === selected.category);
}

function activeBundles() {
  if (!state.bundle) return [];
  return $("batch-mode").value === "all" ? modelsForProduct().map(b => b.id) : [state.bundle];
}

const decisionKey = (item, bundles = activeBundles(), config = prefs()) =>
  [item.id, [...bundles].sort().join(","), config.alpha, config.method].join("|");

function assessment(item, bundles = activeBundles(), config = prefs()) {
  const models = bundles.map(id => ({
    id, result: findResult(item, id, config), waiting: state.waiting.has(resultKey(item, id, config)),
  }));
  return {item, models, phase: classify(models), decision: state.decisions.get(decisionKey(item, bundles, config))};
}

function snapshot() {
  const bundles = activeBundles();
  const config = prefs();
  return state.batch.map(item => assessment(item, bundles, config));
}

function filteredRows(rows) {
  const filter = $("queue-filter").value;
  if (filter === "all") return rows;
  if (filter === "reviewed") return rows.filter(row => row.decision);
  if (filter === "fp" || filter === "fn") return rows.filter(row => groundComparison(row) === filter);
  return rows.filter(row => row.phase === filter);
}

function bundleLabel(bundle, long = false) {
  const product = state.data.lots.find(lot => lot.category === bundle.category && lot.dataset === bundle.dataset)?.name || bundle.category;
  return (long ? product + " · " : "") + modelName(bundle.model) + (long ? " · " + localeDataset(bundle.dataset) : "");
}

function lotOptions() {
  return state.data.lots.map(lot => [
    lot.id, lot.dataset && lot.dataset !== "mvtec_ad" ? lot.name + " · " + localeDataset(lot.dataset) : lot.name,
  ]);
}
function setLot(lot) {
  state.lot = lot;
  state.batch = lot?.samples || [];
  state.selected = (state.batch.find(item => item.label === 1) || state.batch[0])?.id || null;
  state.layer = "heat";
  state.zoom = null;
  $("queue-filter").value = "all";
  const preferred = lot?.preferred_model || "patchcore";
  const bundles = scopedBundles().sort((a, b) =>
    Number(b.model === preferred) - Number(a.model === preferred));
  setOptions($("bundle"), bundles.map(b => [b.id, bundleLabel(b, lot?.id === "upload")]), state.bundle);
  state.bundle = $("bundle").value;
  render();
}

function normalReference() {
  let lot = state.lot;
  if (lot?.id === "upload") {
    const bundle = bundleData(state.bundle);
    lot = state.data.lots.find(example => example.dataset === bundle?.dataset && example.category === bundle?.category);
  }
  const id = referenceIds[lot?.id];
  if (id) return {url: `/assets/references/${lot.id}-${id}.webp`, id};
}

function navigate() {
  const next = location.hash.slice(1);
  state.place = Object.hasOwn(titles, next) ? next : "inspect";
  all("[data-nav]").forEach(link => {
    if (link.dataset.nav === state.place) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  Object.keys(titles).forEach(key => { $("page-" + key).hidden = key !== state.place; });
  $("actions").hidden = state.place !== "inspect";
  announce();
  render();
  scanDemoCase();
  if (state.place === "calibrate" && !state.replay && !state.busy) replay();
}

function render() {
  $("page-title").textContent = titles[state.place];
  if (!state.data) return;
  const lot = state.lot;
  const origin = lot?.id === "upload" ? "Ảnh đã nạp" : lot ? localeDataset(lot.dataset) + " · Lô mẫu " + lot.name : "Chưa có lô ảnh";
  $("page-context").textContent = ({
    inspect: origin,
    compare: origin + " · Cùng ảnh, cùng mức báo nhầm mục tiêu",
    calibrate: "Điểm lưu từ bộ kiểm thử · Mô phỏng chuyển ca chụp",
    benchmark: "Trung bình đều theo loại sản phẩm · AUPRO đến FPR 0,3",
    report: origin + " · Kết quả tự động và kết luận duyệt tay",
  })[state.place];
  const locked = Boolean(state.busy);
  const readonly = Boolean(state.data.readonly);
  $("run-lot").disabled = locked || !state.batch.length || !state.bundle;
  $("run-lot").textContent = state.lotProgress ? "Đã gửi lượt " + state.lotProgress : "▷ Quét cả lô";
  $("inspect-one").disabled = locked || !current() || !state.bundle;
  $("upload").disabled = locked || readonly;
  $("upload-control").disabled = locked || readonly;
  $("lot").disabled = locked;
  $("folder-control").disabled = locked || readonly;
  $("folder-upload").disabled = locked || readonly;
  $("batch-mode").disabled = locked || modelsForProduct().length < 2;
  if (modelsForProduct().length < 2) $("batch-mode").value = "single";
  $("batch-mode-info").textContent = $("batch-mode").value === "all"
    ? modelsForProduct().map(b => modelName(b.model)).join(" + ") + " · Chuyển duyệt khi bất đồng"
    : "";
  $("stop-lot").hidden = state.busy !== "lot";
  $("stop-lot").disabled = state.lotStop;
  $("stop-lot").textContent = state.lotStop ? "Đang dừng…" : "Dừng sau ảnh này";
  $("bundle").disabled = locked || !$("bundle").options.length;
  $("method").disabled = locked || readonly;
  $("alpha").disabled = locked || readonly;
  $("alpha-value").value = fmt(Number($("alpha").value), 1) + "%";
  if (state.place === "inspect") drawInspection();
  if (state.place === "compare") drawComparison();
  if (state.place === "benchmark") drawBenchmark();
  if (state.place === "calibrate") drawReplay();
  if (state.place === "report") drawReport();
}

function status(item, bundle = state.bundle) {
  if (state.waiting.has(resultKey(item, bundle, prefs()))) return "loading";
  const result = findResult(item, bundle);
  if (result?.error) return "review";
  if (!result) return "idle";
  return result.anomalous ? "fail" : "pass";
}

function drawInspection() {
  const item = current();
  const result = findResult(item);
  const reference = normalReference();
  const full = snapshot();
  const totals = batchMetrics(full);
  const defs = [["Ảnh trong lô", full.length, ""], ["Kết luận đạt", totals.pass, "pass"],
    ["Kết luận lỗi", totals.fail, "fail"], ["Cần xem lại", totals.review, "review"]];
  $("metrics").innerHTML = defs.map(([name, n, kind]) =>
    '<div><span>' + name + '</span><strong class="' + (n ? kind : "") + '">' + fmt(n, 0) + '</strong></div>').join("");
  $("export").disabled = !full.some(row => row.models.some(entry => entry.result));
  const rows = filteredRows(full);
  const index = rows.findIndex(row => row.item.id === item?.id);
  const scanningCase = state.busy === "single";
  $("previous-case").disabled = scanningCase || index <= 0;
  $("next-case").disabled = scanningCase || index >= rows.length - 1;
  $("queue-rows").innerHTML = rows.map(({item: row, phase, decision}) => {
    return '<li><button class="queue-item" data-select="' + esc(row.id) + '" aria-pressed="' + (row.id === item?.id) +
      '"' + (scanningCase ? ' disabled' : '') + '>' + img(row.url, "", 'loading="lazy"') + '<span><strong>' + esc(row.name) +
      '</strong><small class="' + phase + '">' + queueStatus(row, phase) + (decision ? " · Đã duyệt" : "") +
      '</small></span></button></li>';
  }).join("") || '<li>' + quiet(full.length ? "Không có ảnh trong bộ lọc này." : "Nạp ảnh hoặc chọn lô mẫu.") + '</li>';
  $("case-id").textContent = item ? "ẢNH " + String(state.batch.indexOf(item) + 1).padStart(2, "0") +
    " / " + String(state.batch.length).padStart(2, "0") : "";
  $("case-title").textContent = item?.name || "Ảnh kiểm định";
  $("case-path").textContent = item?.filename || "Nạp ảnh để bắt đầu";
  const usable = result && !result.error;
  const isMask = state.layer === "mask" && item?.mask;
  const isWipe = state.layer === "wipe" && usable;
  $("wipe-controls").hidden = !isWipe;
  $("source-label").textContent = item?.label === 1 ? "Ảnh lỗi gốc" : item?.label === 0 ? "Ảnh đạt đang kiểm" : "Ảnh đang kiểm";
  $("map-label").textContent = isMask ? "Nhãn vùng lỗi" : isWipe ? "Soi trượt" : "Kết quả mô hình";
  $("map-key").innerHTML = usable && !isMask ? '<span class="heat-key"><i></i><i></i><i></i><i></i></span> Điểm thấp → cao' : "";
  const region = usable && result.regions[state.zoom];
  const zoom = region ? zoomRule(region) : "";
  $("reset-zoom").hidden = !region;
  const referenceView = $("reference-view");
  if (referenceView.dataset.url !== (reference?.url || "")) {
    referenceView.dataset.url = reference?.url || "";
    referenceView.title = reference ? `Ảnh đối chiếu ${reference.id}` : "";
    referenceView.innerHTML = reference
      ? framed(img(reference.url, "Mẫu bình thường · " + reference.id), "")
      : quiet("Chưa có mẫu bình thường.");
  }
  $("source-view").innerHTML = item ? framed(img(usable ? result.image : item.url, "Ảnh gốc " + item.name), zoom) : quiet("Chưa có ảnh");
  const heat = usable ? framed(img(result.heat, "Bản đồ nhiệt " + item.name) + boxes(result, $("show-boxes").checked), zoom) : "";
  $("map-view").innerHTML = isMask ? framed(img(item.mask, "Nhãn vùng lỗi của bộ dữ liệu"), zoom)
    : isWipe ? framed(img(result.image, ""), zoom) + '<div class="wipe-layer">' + heat + '</div><i class="wipe-line" aria-hidden="true"></i>'
    : usable ? heat
    : item ? quiet(status(item) === "loading" ? "Đang suy luận…" : "Quét ảnh để xem bản đồ nhiệt")
    : quiet("Chưa có ảnh");
  $("layer-controls").querySelector('[data-layer="mask"]').disabled = !item?.mask;
  $("layer-controls").querySelector('[data-layer="wipe"]').disabled = !usable;
  $("layer-controls").querySelectorAll("button").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.layer === state.layer));
  });
  $("show-boxes").disabled = Boolean(isMask) || !usable;
  $("stage").classList.toggle("scanning", Boolean(item && status(item) === "loading"));
  drawVerdict(result, item);

  drawReview(item && full.find(row => row.item.id === item.id));
  const labeled = totals.tp + totals.tn + totals.fp + totals.fn;
  const pending = totals.idle + totals.loading;
  $("ground-summary").textContent = [
    pending ? pending + " ảnh chưa có kết quả" : full.length ? "Đã kiểm định cả lô" : "",
    labeled ? "Đối chiếu " + labeled + " ảnh đã có kết luận tự động · " + totals.fp + " báo nhầm · " + totals.fn + " bỏ sót" : "",
    totals.reviewed ? totals.reviewed + " ảnh đã duyệt tay" : "",
  ].filter(Boolean).join("  /  ");
}

function framed(content, zoom) {
  return '<div class="scan-pixels" style="' + zoom + '">' + content + '</div>';
}

function zoomRule(region) {
  const [x, y, w, h] = region.relative;
  const scale = Math.min(3, 0.75 / Math.max(w, h));
  const clamp = value => Math.min(0, Math.max(1 - scale, 0.5 - scale * value)) * 100;
  return 'transform:translate(' + clamp(x + w / 2) + '%,' + clamp(y + h / 2) + '%) scale(' + scale + ');';
}

function referencePlot(result) {
  const ref = result.reference;
  const values = [...ref, result.score, result.threshold];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const left = value => Math.max(0, Math.min(100, 100 * (value - min) / span));
  const bins = Array(16).fill(0);
  for (const value of ref) bins[Math.min(15, Math.floor(left(value) * 0.16))]++;
  const height = Math.max(1, ...bins);
  return '<h3>Vị trí điểm so với ảnh đạt</h3><div class="mini-plot" role="img" aria-label="Phân phối hiệu chỉnh, vị trí điểm và ngưỡng">' +
    '<div class="mini-bins">' + bins.map(count => '<i style="height:' + (100 * count / height) + '%"></i>').join('') + '</div>' +
    '<span class="mini-threshold" style="left:' + left(result.threshold) + '%"></span>' +
    '<span class="mini-score" style="left:' + left(result.score) + '%"></span></div>' +
    '<div class="mini-scale"><span>' + score(min) + '</span><span>' + score(max) + '</span></div>' +
    '<div class="mini-legend"><span>— Ngưỡng</span><span>◆ Điểm ảnh này</span></div>';
}

function boxes(result, show = true) {
  if (!show) return "";
  return result.regions.map((r, i) => {
    const [x, y, w, h] = r.relative.map(n => (n * 100).toFixed(3) + "%");
    return '<span class="box" style="left:' + x + ';top:' + y + ';width:' + w + ';height:' + h +
      '" aria-hidden="true"></span>';
  }).join("");
}

// Ảnh mẫu có nhãn: so kết luận với nhãn thật. "Đúng"/"Sai" chỉ có nghĩa khi đã có kết luận Ảnh đạt/Ảnh lỗi.
function correctness(item, phase) {
  if (!(item.label === 0 || item.label === 1) || !(phase === "pass" || phase === "fail")) return "";
  const right = (phase === "fail") === (item.label === 1);
  return '<b class="verdict-' + (right ? "right" : "wrong") + '">' + (right ? "Dự đoán đúng" : "Dự đoán sai") + '</b>';
}

// Hàng kiểm định: ảnh mẫu có nhãn ghi đúng/sai thay cho Ảnh đạt/Ảnh lỗi; ảnh tự nạp giữ kết luận.
const queueStatus = (item, phase) => (phase === "pass" || phase === "fail")
  ? "Kết luận " + labels[phase].toLowerCase() + (correctness(item, phase) ? " → " + correctness(item, phase) : "") : labels[phase];

const latencyLabel = () => state.data.readonly ? "Đo trên máy cục bộ" : "Suy luận trên CPU";

function provenance(result) {
  if (!result.cached) return "";
  const when = result.computed === "warmup" ? "trước bằng mô hình thật (lưu sẵn)" : "ở lần quét trước";
  return '<p class="rank">Kết quả đã tính ' + when + ' · độ trễ là số đo thật của lần tính đó.</p>';
}

function members(result) {
  if (!result.members?.length) return "";
  const total = result.members.reduce((sum, m) => sum + Math.max(m.weight * m.z, 0), 0) || 1;
  return '<div class="members"><p class="quiet">Đóng góp vào điểm gộp (điểm chuẩn hoá z × trọng số)</p>' +
    result.members.map(m => {
      const part = m.weight * m.z;
      return '<div class="member"><span>' + esc(m.name) + ' <small>×' + fmt(m.weight, 1) + '</small></span>' +
        '<span class="bar"><i style="width:' + Math.max(0, Math.min(100, part / total * 100)).toFixed(1) + '%"></i></span>' +
        '<b class="' + (m.anomalous ? "fail" : "pass") + '">' + fmt(part, 1) + '</b></div>';
    }).join("") + '<p class="quiet">Nhãn màu: kết luận riêng của từng mô hình.</p></div>';
}

function drawVerdict(result, item) {
  const pending = item && status(item) === "loading";
  $("reference-plot").hidden = !result || Boolean(result.error) || pending;
  if (!result || pending || result.error) {
    $("verdict-content").innerHTML = quiet(pending ? "Đang chạy mô hình…" : result?.error || "Kết quả xuất hiện sau khi quét ảnh.");
    $("regions").innerHTML = quiet("Chưa có vùng để hiển thị.");
    return;
  }
  const phase = result.anomalous ? "fail" : "pass";
  const note = result.method !== prefs().method ? "Đang dùng phân vị thực nghiệm vì phương pháp đã chọn chưa xác định được ngưỡng." : "";
  $("verdict-content").innerHTML = '<div class="verdict-state ' + phase + '"><i></i>Mô hình kết luận: ' + labels[phase].toLowerCase() + '</div>' +
    (item && correctness(item, phase) ? '<p class="verdict-check">→ ' + correctness(item, phase) + '</p>' : "") +
    '<dl class="readouts"><div><dt>Điểm bất thường</dt><dd>' + score(result.score) + '</dd></div>' +
    '<div><dt>Ngưỡng cấp ảnh</dt><dd>' + score(result.threshold) + '</dd></div>' +
    '<div><dt>' + latencyLabel() + '</dt><dd>' + fmt(result.latency, 0) + ' <small>ms</small></dd></div></dl>' +
    provenance(result) +
    '<p class="rank">' + fmt(result.rank, 1) + '% trong ' + result.reference.length + ' ảnh hiệu chỉnh có điểm ≥ ảnh này.</p>' +
    members(result) +
    (note ? '<p class="rank review">' + note + '</p>' : "");
  $("regions").innerHTML = result.regions.length ? result.regions.map((region, i) =>
    '<button class="region" data-region="' + i + '" aria-pressed="' + (state.zoom === i) + '" title="Soi vùng ' + (i + 1) +
    '"><span>' + String(i + 1).padStart(2, "0") + '</span><span><strong>' + esc(region.shape) + '</strong>' +
    '<small>' + esc(region.position) + (region.peak_fallback ? " · vùng điểm cao nhất, chưa vượt ngưỡng điểm ảnh" : "") +
    '</small></span><b>' + fmt(region.area_pct, 2) + '%</b></button>').join("")
    : quiet(result.anomalous ? "Điểm bất thường vượt ngưỡng cấp ảnh. Chưa xác định được vùng vượt ngưỡng điểm ảnh." : "Không có vùng được đánh dấu.");
  $("reference-plot").innerHTML = referencePlot(result);
}

function drawComparison() {
  const item = current();
  if (!item) {
    $("compare-source").innerHTML = quiet("Nạp ảnh từ chế độ Kiểm định.");
    $("compare-grid").innerHTML = "";
    $("compare-run").disabled = true;
    return;
  }
  const bundles = modelsForProduct().sort((a, b) => Object.keys(state.data.models).indexOf(a.model) - Object.keys(state.data.models).indexOf(b.model));
  $("compare-run").disabled = Boolean(state.busy) || !bundles.length;
  $("compare-run").textContent = state.busy === "compare" ? "Đang đối chiếu…" : "▷ Chạy đối chiếu";
  $("compare-source").innerHTML = img(item.url, "Ảnh gốc " + item.name) +
    '<div><p class="quiet">Ảnh đối chiếu</p><h2>' + esc(item.name) + '</h2><p class="quiet">' + esc(item.filename) + '</p></div>';
  $("compare-strip").innerHTML = state.batch.map(row => '<button data-select="' + esc(row.id) + '" aria-pressed="' +
    (row.id === item.id) + '" title="' + esc(row.name) + '">' + img(row.url, row.name, 'loading="lazy"') + '</button>').join("");
  const results = bundles.map(b => findResult(item, b.id)).filter(r => r && !r.error);
  const mismatch = results.some(r => r.anomalous) && results.some(r => !r.anomalous);
  $("compare-note").textContent = mismatch ? "Cần xem lại · Các mô hình cho kết luận khác nhau."
    : results.length ? results.length + " mô hình đã đưa kết luận."
    : bundles.length + " mô hình có gói cho sản phẩm này.";
  $("compare-note").classList.toggle("review", mismatch);
  $("compare-grid").innerHTML = Object.entries(state.data.models).map(([kind, title]) => {
    const bundle = bundles.find(b => b.model === kind);
    const result = bundle && findResult(item, bundle.id);
    const phase = bundle ? status(item, bundle.id) : "idle";
    const usable = result && !result.error;
    const caption = bundle ? labels[phase] : "Chưa có gói";
    return '<article class="panel model-card"><div class="panel-heading"><h2>' + esc(title) +
      '</h2><span class="' + phase + '">' + caption + '</span></div><div class="scanframe">' +
      (usable ? img(result.heat, "Bản đồ nhiệt " + title) + boxes(result) : quiet(result?.error || caption)) +
      '</div><dl class="readouts"><div><dt>Điểm / Ngưỡng</dt><dd>' +
      (usable ? score(result.score) + " / " + score(result.threshold) : "–") +
      '</dd></div><div><dt>' + latencyLabel() + '</dt><dd>' + (usable ? fmt(result.latency, 0) + " ms" : "–") +
      '</dd></div><div><dt>Vùng đánh dấu</dt><dd>' + (usable ? result.regions.length : "–") +
      '</dd></div></dl>' + (usable ? provenance(result) : "") +
      (usable && result.method !== prefs().method ? '<p class="rank review">Dùng phân vị thực nghiệm vì ngưỡng đã chọn chưa xác định.</p>' : "") +
      '</article>';
  }).join("");
}

async function infer(item, bundle, config, force = false) {
  const key = resultKey(item, bundle, config);
  if (!force && state.results.has(key) && !state.results.get(key).error) return;
  state.waiting.add(key);
  render();
  const form = new FormData();
  form.append("bundle", bundle);
  form.append("alpha", config.alpha);
  form.append("method", config.method);
  if (!state.useCache) form.append("fresh", "true");
  if (item.file) form.append("image", item.file);
  else form.append("sample", item.id);
  try {
    const result = await request("/api/infer", {method: "POST", body: form});
    // Nhịp trình diễn: kết quả lấy từ bộ đệm hiện sau 0,5 s để người xem theo kịp từng ảnh.
    // Chỉ làm chậm phần hiển thị; số "Suy luận trên CPU" vẫn là độ trễ đo thật lúc tính.
    if (result.cached) await new Promise(resolve => setTimeout(resolve, CACHED_DISPLAY_DELAY_MS));
    state.results.set(key, result);
  } catch (error) {
    state.results.set(key, {error: error.message});
  } finally {
    state.waiting.delete(key);
    render();
  }
}

async function run(tasks, action) {
  if (state.busy || !tasks.length) return;
  state.busy = action;
  state.lotStop = false;
  announce();
  const config = prefs();
  try {
    for (const [index, [item, bundle]] of tasks.entries()) {
      if (action === "lot") state.lotProgress = (index + 1) + "/" + tasks.length;
      await infer(item, bundle, config, !state.useCache);
      if (state.lotStop && tasks[index + 1]?.[0].id !== item.id) {
        announce("Đã tạm dừng. Bấm Quét cả lô để tiếp tục từ các ảnh còn thiếu.");
        break;
      }
    }
  } finally {
    state.lotProgress = null;
    state.lotStop = false;
    state.busy = null;
    render();
  }
}

function runOne() {
  const item = current();
  if (item) return run(activeBundles().map(id => [item, id]), "single");
}

function scanDemoCase() {
  if (state.place === "inspect" && state.lot?.id !== "upload" && !findResult(current())) runOne();
}

function selectItem(id) {
  if (state.busy === "single") return;
  state.selected = id;
  state.layer = "heat";
  state.zoom = null;
  render();
  scanDemoCase();
}

function importFiles(files) {
  if (state.busy || !state.data || state.data.readonly) return;
  const pictures = [...files].filter(f => f.type.startsWith("image/") ||
    /\.(png|jpe?g|webp|tif?f|bmp)$/i.test(f.name));
  if (!pictures.length) {
    announce("Chọn ít nhất một tệp ảnh.", true);
    return;
  }
  const old = state.data.lots.find(lot => lot.id === "upload");
  if (old) {
    const retired = new Set(old.samples.map(item => item.id));
    old.samples.forEach(item => URL.revokeObjectURL(item.url));
    for (const key of state.results.keys()) if (retired.has(key.split("|")[0])) state.results.delete(key);
    for (const key of state.decisions.keys()) if (retired.has(key.split("|")[0])) state.decisions.delete(key);
  }
  const lot = {id: "upload", name: "Ảnh đã nạp", samples: pictures.map((file, index) => ({
    id: "uploaded-" + index, name: file.name, filename: file.webkitRelativePath || file.name,
    file, url: URL.createObjectURL(file),
  }))};
  state.data.lots = [...state.data.lots.filter(l => l.id !== "upload"), lot];
  setOptions($("lot"), lotOptions(), "upload");
  setLot(lot);
  announce("Đã nạp " + pictures.length + " ảnh. Chọn gói phù hợp với sản phẩm trước khi quét.");
}

function drawReview(row) {
  const note = $("review-note");
  const key = row ? decisionKey(row.item) : "";
  const eligible = row && ["pass", "fail", "review"].includes(row.phase);
  const decision = row?.decision;
  if (note.dataset.entry !== key) {
    note.dataset.entry = key;
    note.value = decision?.note || "";
  }
  note.disabled = !eligible;
  $("jump-review").disabled = !eligible;
  all("[data-review]").forEach(button => {
    button.disabled = button.dataset.review === "clear" ? !decision : !eligible;
    button.setAttribute("aria-pressed", String(decision?.verdict === button.dataset.review));
  });
  $("review-state").textContent = decision ? "Đã duyệt · " + reviewActions[decision.verdict] : eligible ? labels[row.phase] : "Quét ảnh trước khi duyệt";
  $("review-signals").innerHTML = row ? row.models.map(({id, result, waiting}) => {
    const phase = waiting ? "loading" : result?.error ? "review" : result ? (result.anomalous ? "fail" : "pass") : "idle";
    return '<span>' + esc(bundleLabel(bundleData(id))) + ' <b class="' + phase + '">' + labels[phase] + '</b></span>';
  }).join("") : "";
}

function reviewCase(verdict) {
  const item = current();
  if (!item) return;
  const key = decisionKey(item);
  if (verdict === "clear") {
    state.decisions.delete(key);
    $("review-note").value = "";
  } else if (Object.hasOwn(reviewActions, verdict) && ["pass", "fail", "review"].includes(assessment(item).phase)) {
    state.decisions.set(key, {verdict, note: $("review-note").value.trim()});
  }
  drawInspection();
}

function moveCase(delta) {
  const rows = filteredRows(snapshot());
  const currentIndex = rows.findIndex(row => row.item.id === state.selected);
  const candidate = rows[currentIndex + delta];
  if (candidate) selectItem(candidate.item.id);
}

function scannedRows() {
  return snapshot().filter(row => row.models.some(entry => entry.result));
}

function downloadCsv() {
  const grid = [["Ảnh", "Tự động", "Nhãn chuẩn", "Duyệt tay", "Ghi chú duyệt", "Mô hình", "Kết quả mô hình",
    "Phương pháp", "Điểm", "Ngưỡng", "Suy luận (ms)", "Vùng lỗi", "Lỗi suy luận"]];
  for (const row of scannedRows()) {
    for (const {id, result} of row.models) {
      grid.push([row.item.filename, labels[row.phase], referenceLabel(row.item),
        reviewActions[row.decision?.verdict], row.decision?.note, bundleLabel(bundleData(id), true),
        result?.error ? "Lỗi suy luận" : result ? labels[result.anomalous ? "fail" : "pass"] : "Chưa kiểm",
        state.data.methods[result?.method], result?.score, result?.threshold, result?.latency?.toFixed(1),
        result?.regions?.length, result?.error]);
    }
  }
  saveDownload(toCsv(grid), "text/csv;charset=utf-8", reportName() + ".csv");
}

function reportName() {
  return "AnomalyLab-" + (state.lot?.id || "inspection");
}

function reportSummary(totals) {
  const fraction = (n, d) => d ? n + "/" + d + " · " + fmt(100 * n / d, 1) + "%" : "–";
  const figures = [
    ["Kết luận đạt", totals.pass], ["Kết luận lỗi", totals.fail], ["Cần xem lại", totals.review],
    ["Đã duyệt tay", totals.reviewed], ["FPR trên ca đã kết luận", fraction(totals.fp, totals.tn + totals.fp)],
    ["FNR trên ca đã kết luận", fraction(totals.fn, totals.tp + totals.fn)],
    ["CPU p95 / ảnh đã kết luận", Number.isFinite(totals.p95) ? fmt(totals.p95, 0) + " ms" : "–"],
  ];
  return '<dl class="report-figures">' + figures.map(([title, value]) =>
    "<div><dt>" + esc(title) + "</dt><dd>" + esc(value) + "</dd></div>").join("") + "</dl>";
}

function reportDetails(rows) {
  const headers = [["Ảnh"], ["Tự động"], ["Nhãn chuẩn"], ["Duyệt tay"], ["Ghi chú"], ["Từng mô hình"]];
  return table(headers, rows.map(row => {
    const decisions = row.models.map(({id, result}) => bundleLabel(bundleData(id)) + " · " +
      (result?.error ? "Lỗi suy luận" : result ? labels[result.anomalous ? "fail" : "pass"] : "Chưa kiểm"));
    return [row.item.filename, labels[row.phase], referenceLabel(row.item),
      reviewActions[row.decision?.verdict] || "–", row.decision?.note || "–", decisions.join(" / ")];
  }));
}

function drawReport() {
  const rows = scannedRows();
  $("report-csv").disabled = !rows.length;
  $("report-html").disabled = !rows.length;
  if (!rows.length) {
    $("report-body").innerHTML = quiet("Quét ảnh trong chế độ Kiểm định để tạo biên bản.");
    return;
  }
  $("report-body").innerHTML = reportSummary(batchMetrics(snapshot())) +
    '<div class="table-wrap">' + reportDetails(rows) + '</div>' +
    quiet("FPR và FNR dùng các ảnh có nhãn chuẩn và đã có kết luận tự động. Ca chuyển duyệt không nằm trong mẫu số.");
}

function downloadReport() {
  const rows = scannedRows();
  const config = prefs();
  const summary = reportSummary(batchMetrics(snapshot()));
  const evidence = rows.filter(row => row.phase === "fail" || row.phase === "review" || groundComparison(row) === "fn");
  const cards = evidence.slice(0, 12).map(row => {
    const entry = row.models.find(({result}) => result?.anomalous) ||
      row.models.find(({result}) => result && !result.error);
    if (!entry) return "";
    const {result} = entry;
    return '<article><h3>' + esc(row.item.name) + '</h3><p>' + esc(row.item.filename) + ' · ' +
      esc(bundleLabel(bundleData(entry.id))) + ' · ' + esc(labels[row.phase]) + '</p><div class="images">' +
      img(result.image, "Ảnh gốc") + img(result.heat, "Bản đồ nhiệt") + '</div></article>';
  }).filter(Boolean);
  const header = $("page-context").textContent;
  const content = '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>Biên bản AnomalyLab</title><style>' +
    'body{max-width:1120px;margin:32px auto;padding:0 16px;font:15px/1.5 system-ui;color:#171717}' +
    'table{width:100%;border-collapse:collapse}td,th{text-align:left;border-bottom:1px solid #ddd;padding:8px}' +
    '.report-figures{display:flex;flex-wrap:wrap;gap:14px;margin:18px 0}.report-figures div{border-top:1px solid #999;padding:6px}' +
    'dd{margin:0;font-weight:700}.evidence{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}' +
    'article{border-top:1px solid #aaa;break-inside:avoid}.images{display:flex;gap:6px}.images img{width:calc(50% - 3px)}' +
    '@media(max-width:700px){.evidence{grid-template-columns:1fr}body{overflow-wrap:anywhere}}</style>' +
    '<body><h1>Biên bản AnomalyLab</h1><p>' + esc(header) + '</p><p>' +
    esc(new Date().toLocaleString("vi-VN")) + ' · ' + esc(state.data.methods[config.method]) +
    ' · FPR mục tiêu ' + fmt(config.alpha * 100, 1) + '%</p>' + summary + reportDetails(rows) +
    '<p>FPR và FNR tính trên ảnh có nhãn đã có kết luận tự động. Ca chuyển duyệt được ghi riêng.</p>' +
    (cards.length ? '<h2>Ảnh bằng chứng (' + cards.length + ')</h2><div class="evidence">' + cards.join("") + '</div>' : '') +
    '</body></html>';
  saveDownload(content, "text/html;charset=utf-8", reportName() + ".html");
}

function table(headers, rows) {
  return '<table><thead><tr>' + headers.map(([label, numeric]) =>
    '<th scope="col"' + (numeric ? ' class="num"' : '') + '>' + esc(label) + '</th>').join("") +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map((value, i) =>
      '<td' + (headers[i][1] ? ' class="num"' : '') + '>' + esc(value) + '</td>').join("") +
    '</tr>').join("") + '</tbody></table>';
}

function drawBenchmark() {
  const dataset = $("benchmark-dataset").value;
  const rows = state.data.benchmark.filter(r => !dataset || r.dataset === dataset);
  $("benchmark-table").innerHTML = rows.length ? table(
    [["Bộ dữ liệu"], ["Mô hình"], ["Số loại", true], ["AUROC ảnh", true], ["AUROC điểm ảnh", true],
      ["AUPRO", true], ["Suy luận GPU / ảnh", true]],
    rows.map(r => [localeDataset(r.dataset), modelName(r.model), r.count, ...["img_auroc", "pix_auroc", "aupro"]
      .map(k => fmt(r[k] * 100, 2) + "%"), fmt(r.ms_per_img, 1) + " ms"]))
    : quiet("Chưa có số liệu thực nghiệm.");
}

async function replay() {
  if (!$("replay-bundle").value || state.busy) return;
  const bundle = $("replay-bundle").value;
  state.busy = "replay";
  state.replay = null;
  $("replay-result").innerHTML = quiet("Đang tách mẫu và tính lại ngưỡng…");
  render();
  const {alpha, method} = prefs();
  const query = new URLSearchParams({bundle, alpha, method, count: $("replay-n").value});
  try {
    state.replay = await request("/api/replay?" + query);
    $("replay-n").max = state.replay.max_count;
    $("replay-n").value = state.replay.incoming.length;
    $("replay-value").value = state.replay.incoming.length;
  } catch (error) {
    state.replay = {error: error.message};
  } finally {
    state.busy = null;
    render();
  }
}

function drawReplay() {
  const r = state.replay;
  $("replay-bundle").disabled = Boolean(state.busy) || !state.data.replays.length;
  $("replay-run").disabled = Boolean(state.busy) || !$("replay-bundle").value;
  $("replay-n").disabled = Boolean(state.busy);
  $("calibration-rates").innerHTML = "";
  $("chart-caption").textContent = "";
  if (!r || r.error) {
    if (state.busy !== "replay") $("replay-result").innerHTML = quiet(r?.error || "Chọn gói có dữ liệu để phát lại.");
    drawChart(null);
    return;
  }
  const signal = r.p < 0.05;
  $("replay-result").innerHTML = '<div class="verdict-state ' + (signal ? "review" : "") + '"><i></i>' +
    (signal ? "Cảnh báo lệch điểm" : "Chưa có cảnh báo") + '</div>' +
    '<dl class="readouts"><div><dt>p Mann–Whitney</dt><dd>' + score(r.p) + '</dd></div>' +
    '<div><dt>Ngưỡng gốc</dt><dd>' + score(r.old) + '</dd></div>' +
    '<div><dt>Ngưỡng thử</dt><dd>' + score(r.candidate) + '</dd></div></dl>' +
    '<p class="rank">Ngưỡng thử dịch theo chênh lệch trung vị. Phương pháp gốc: ' +
    esc(state.data.methods[r.method]) + '.</p>';
  $("chart-caption").textContent = r.reference.length + " ảnh hiệu chỉnh gốc · " + r.incoming.length +
    " ảnh đạt dùng để thử ngưỡng · Đơn vị: điểm mô hình";
  const rate = (n, d) => n + "/" + d + " · " + fmt(100 * n / d, 1) + "%";
  $("calibration-rates").innerHTML = table([["Ngưỡng"], ["Báo nhầm (FPR)", true], ["Bỏ sót (FNR)", true]],
    [["Ngưỡng gốc", rate(r.before.fp, r.before.normal), rate(r.before.fn, r.before.abnormal)],
      ["Ngưỡng thử", rate(r.after.fp, r.after.normal), rate(r.after.fn, r.after.abnormal)]]);
  drawChart(r);
}

function drawChart(data) {
  const canvas = $("distribution");
  if ($("page-calibrate").hidden) return;
  const {width, height} = canvas.getBoundingClientRect();
  const dpr = devicePixelRatio || 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const pad = {left: 43, top: 33, right: 16, bottom: 36};
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  if (w <= 0 || h <= 0) return;
  const values = data ? [...data.reference, ...data.incoming, data.old, data.candidate] : [0, 1];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const n = width < 480 ? 9 : 15;
  const bucket = series => {
    const bins = Array(n).fill(0);
    series.forEach(value => { bins[Math.min(n - 1, Math.max(0, Math.floor(n * (value - lo) / span)))]++; });
    return bins.map(count => 100 * count / (series.length || 1));
  };
  const original = bucket(data?.reference || []);
  const fresh = bucket(data?.incoming || []);
  const max = Math.max(10, Math.ceil(Math.max(...original, ...fresh) / 10) * 10);
  ctx.font = '12px "Public Sans", system-ui';
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + h * i / 4;
    ctx.strokeStyle = "#333136";
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillStyle = "#aca8a5";
    ctx.fillText(fmt(max * (4 - i) / 4, 1) + "%", pad.left - 7, y + 4);
  }
  for (const [index, values] of [original, fresh].entries()) {
    ctx.fillStyle = index ? "#d8aa72" : "#6e6b69";
    values.forEach((value, bin) => {
      const step = w / n;
      const bar = Math.max(1, (step - 5) / 2);
      ctx.fillRect(pad.left + bin * step + 2 + index * bar, pad.top + h * (1 - value / max), bar, h * value / max);
    });
  }
  ctx.fillStyle = "#b7b2ad";
  for (let i = 0; i <= 3; i++) {
    ctx.textAlign = i === 0 ? "left" : i === 3 ? "right" : "center";
    ctx.fillText(score(lo + span * i / 3), pad.left + w * i / 3, height - 12);
  }
  if (data) {
    for (const [index, value] of [data.old, data.candidate].entries()) {
      const x = pad.left + w * (value - lo) / span;
      ctx.strokeStyle = index ? "#efb56c" : "#e0dbd3";
      ctx.setLineDash(index ? [] : [4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, pad.top - 4);
      ctx.lineTo(x, pad.top + h);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.textAlign = x > width - 78 ? "right" : "left";
      ctx.fillText(index ? "Thử" : "Gốc", x + (x > width - 78 ? -5 : 5), index ? 23 : 13);
    }
  }
}

function bind() {
  $("use-cache").checked = state.useCache;
  $("engine").onclick = () => $("settings").showModal();
  $("use-cache").onchange = () => { state.useCache = $("use-cache").checked; writePref("anomalylab.useCache", state.useCache); };
  $("warmup-run").onclick = rerunWarmup;
  window.addEventListener("hashchange", navigate);
  document.addEventListener("click", event => {
    const pick = event.target.closest("[data-select]");
    if (pick) selectItem(pick.dataset.select);
    const region = event.target.closest("[data-region]");
    if (region) {
      const index = Number(region.dataset.region);
      state.zoom = state.zoom === index ? null : index;
      drawInspection();
      document.querySelector("[data-region='" + index + "']")?.focus({preventScroll: true});
    }
    const review = event.target.closest("[data-review]");
    if (review) reviewCase(review.dataset.review);
    const layer = event.target.closest("[data-layer]");
    if (layer) {
      state.layer = layer.dataset.layer;
      drawInspection();
    }
  });
  $("run-lot").onclick = () => {
    const bundles = activeBundles();
    run(state.batch.flatMap(item => bundles.map(id => [item, id])), "lot");
  };
  $("stop-lot").onclick = () => { state.lotStop = true; render(); };
  $("batch-mode").onchange = render;
  $("previous-case").onclick = () => moveCase(-1);
  $("next-case").onclick = () => moveCase(1);
  $("jump-review").onclick = () => $("review-note").focus();
  $("wipe-position").oninput = () => $("map-view").style.setProperty("--wipe", $("wipe-position").value + "%");
  $("inspect-one").onclick = runOne;
  $("reset-zoom").onclick = () => { state.zoom = null; drawInspection(); };
  $("compare-run").onclick = () => {
    const item = current();
    if (item) run(modelsForProduct().map(b => [item, b.id]), "compare");
  };
  $("lot").onchange = () => {
    setLot(state.data.lots.find(lot => lot.id === $("lot").value));
    scanDemoCase();
  };
  $("bundle").onchange = () => { state.bundle = $("bundle").value; state.zoom = null; render(); scanDemoCase(); };
  for (const id of ["queue-filter", "show-boxes"]) $(id).onchange = drawInspection;
  $("method").onchange = () => { state.zoom = null; state.replay = null; render(); runOne(); };
  $("alpha").oninput = () => { $("alpha-value").value = fmt(Number($("alpha").value), 1) + "%"; };
  $("alpha").onchange = () => { state.zoom = null; state.replay = null; render(); runOne(); };
  $("upload-control").onclick = () => $("upload").click();
  $("folder-control").onclick = () => $("folder-upload").click();
  for (const id of ["upload", "folder-upload"]) {
    $(id).onchange = event => { importFiles(event.target.files); event.target.value = ""; };
  }
  $("stage").addEventListener("dragover", event => { event.preventDefault(); });
  $("stage").addEventListener("drop", event => { event.preventDefault(); importFiles(event.dataTransfer.files); });
  $("export").onclick = downloadCsv;
  $("report-csv").onclick = downloadCsv;
  $("report-html").onclick = downloadReport;
  $("benchmark-dataset").onchange = drawBenchmark;
  $("replay-run").onclick = replay;
  $("replay-bundle").onchange = () => { $("replay-n").max = "25"; $("replay-n").value = "14"; replay(); };
  $("replay-n").oninput = () => { $("replay-value").value = $("replay-n").value; };
  $("replay-n").onchange = replay;
  new ResizeObserver(() => drawChart(state.replay?.error ? null : state.replay)).observe($("distribution"));
}

async function init() {
  try {
    state.data = await request("/api/catalog");
    setOptions($("lot"), lotOptions());
    setOptions($("method"), Object.entries(state.data.methods), "conformal");
    setOptions($("benchmark-dataset"), [["", "Tất cả bộ dữ liệu"], ...Object.entries(state.data.datasets)]);
    setOptions($("replay-bundle"), state.data.replays.map(id => [id, bundleLabel(bundleData(id), true)]), "mvtec_ad_patchcore_carpet");
    applyReadonly();
    showWarmup(state.data.warmup || {});
    const requested = new URLSearchParams(location.search).get("lot");
    const initialLot = state.data.lots.find(lot => lot.id === requested) || state.data.lots[0];
    setLot(initialLot);
    if (initialLot) $("lot").value = initialLot.id;
    bind();
    navigate();
  } catch (error) {
    announce("Không mở được bàn kiểm định. " + error.message, true);
  }
}

init();
