export const actions = {pass: "Xác nhận đạt", fail: "Xác nhận lỗi"};

export function classify(entries) {
  if (!entries.length) return "idle";
  if (entries.some(entry => entry.waiting)) return "loading";
  if (entries.some(entry => !entry.result)) return "idle";
  if (entries.some(entry => entry.result.error)) return "review";
  const fails = entries.filter(entry => entry.result.anomalous).length;
  if (!fails) return "pass";
  return fails === entries.length ? "fail" : "review";
}

export function batchMetrics(rows) {
  const totals = {pass: 0, fail: 0, review: 0, idle: 0, loading: 0, reviewed: 0, tp: 0, tn: 0, fp: 0, fn: 0};
  const times = [];
  for (const row of rows) {
    totals[row.phase]++;
    if (row.decision) totals.reviewed++;
    if (row.phase === "pass" || row.phase === "fail") {
      times.push(row.models.reduce((sum, entry) => sum + entry.result.latency, 0));
    }
    const kind = groundComparison(row);
    if (kind) totals[kind]++;
  }
  times.sort((a, b) => a - b);
  return {...totals, p95: times.length ? times[Math.ceil(times.length * .95) - 1] : null};
}

export function groundComparison(row) {
  const {phase, item: {label}} = row;
  if (label !== 0 && label !== 1) return null;
  if (phase === "pass") return label === 1 ? "fn" : "tn";
  if (phase === "fail") return label === 1 ? "tp" : "fp";
  return null;
}

export function referenceLabel(item) {
  return item.label === 1 ? "Lỗi" : item.label === 0 ? "Đạt" : "–";
}

export function toCsv(grid) {
  const field = value => {
    let content = String(value ?? "");
    if (typeof value === "string" && /^[=+\-@\t\r\n]/.test(content)) content = "'" + content;
    return '"' + content.replaceAll('"', '""') + '"';
  };
  return "\ufeff" + grid.map(row => row.map(field).join(",")).join("\r\n");
}

export function saveDownload(content, mime, filename) {
  const url = URL.createObjectURL(new Blob([content], {type: mime}));
  const link = Object.assign(document.createElement("a"), {href: url, download: filename});
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

