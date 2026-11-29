// Pure analytics helpers: aggregation, k-means hotspots, demand forecast, CSV export.

export const DAY = 86400000;

export function inRange(list, days, key = 'createdAt') {
  const from = Date.now() - days * DAY;
  return list.filter((p) => p[key] && new Date(p[key]).getTime() >= from);
}

// Minutes between case creation and the hospital accepting / marking arrival.
export function responseMinutes(p) {
  if (!p.createdAt) return null;
  const hit = (p.timeline || []).find((t) => /accepted|arrived/i.test(t.event || ''));
  if (!hit) return null;
  const mins = (new Date(hit.ts).getTime() - new Date(p.createdAt).getTime()) / 60000;
  return mins >= 0 && mins < 24 * 60 ? mins : null;
}

export const avg = (nums) => {
  const v = nums.filter((n) => Number.isFinite(n));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export function countBy(list, fn) {
  const m = new Map();
  list.forEach((x) => {
    const k = fn(x);
    if (k != null && k !== '') m.set(k, (m.get(k) || 0) + 1);
  });
  return m;
}

export function topN(map, n = 6) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

export function perDay(patients, days) {
  const labels = [];
  const total = [];
  const critical = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * DAY);
    const key = d.toDateString();
    labels.push(d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    const day = patients.filter((p) => p.createdAt && new Date(p.createdAt).toDateString() === key);
    total.push(day.length);
    critical.push(day.filter((p) => p.severity === 'critical').length);
  }
  return { labels, total, critical };
}

export const AGE_BUCKETS = ['0–12', '13–17', '18–35', '36–50', '51–65', '65+'];
export function ageBucket(age) {
  if (age == null || !Number.isFinite(age)) return null;
  if (age <= 12) return AGE_BUCKETS[0];
  if (age <= 17) return AGE_BUCKETS[1];
  if (age <= 35) return AGE_BUCKETS[2];
  if (age <= 50) return AGE_BUCKETS[3];
  if (age <= 65) return AGE_BUCKETS[4];
  return AGE_BUCKETS[5];
}

export function byHourOfDay(patients) {
  const h = Array(24).fill(0);
  patients.forEach((p) => { if (p.createdAt) h[new Date(p.createdAt).getHours()] += 1; });
  return h;
}

// ---------------------------------------------------------------------------
// K-means (deterministic farthest-point init) for emergency hotspots
// ---------------------------------------------------------------------------
const d2 = (a, b) => (a.lat - b.lat) ** 2 + (a.lng - b.lng) ** 2;

export function kmeans(points, k, iterations = 30) {
  if (!points.length) return [];
  k = Math.max(1, Math.min(k, points.length));
  const centers = [{ lat: points[0].lat, lng: points[0].lng }];
  while (centers.length < k) {
    let best = null;
    let bestD = -1;
    points.forEach((p) => {
      const dist = Math.min(...centers.map((c) => d2(p, c)));
      if (dist > bestD) { bestD = dist; best = p; }
    });
    centers.push({ lat: best.lat, lng: best.lng });
  }
  let assign = new Array(points.length).fill(0);
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    assign = points.map((p, i) => {
      let bi = 0;
      let bd = Infinity;
      centers.forEach((c, ci) => { const d = d2(p, c); if (d < bd) { bd = d; bi = ci; } });
      if (bi !== assign[i]) moved = true;
      return bi;
    });
    centers.forEach((c, ci) => {
      const m = points.filter((_, i) => assign[i] === ci);
      if (m.length) {
        c.lat = m.reduce((s, p) => s + p.lat, 0) / m.length;
        c.lng = m.reduce((s, p) => s + p.lng, 0) / m.length;
      }
    });
    if (!moved && it > 0) break;
  }
  return centers.map((c, ci) => ({ ...c, members: points.filter((_, i) => assign[i] === ci) }));
}

// Hotspots from GPS when available (k-means), otherwise grouped by location text.
export function hotspots(patients, maxK = 4) {
  const geo = patients.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (geo.length >= 3) {
    const k = Math.min(maxK, Math.max(1, Math.floor(geo.length / 2)));
    return {
      method: 'kmeans',
      spots: kmeans(geo, k)
        .filter((c) => c.members.length)
        .map((c, i) => {
          const name = topN(countBy(c.members, (p) => p.location), 1)[0]?.[0];
          return {
            id: `H${i + 1}`,
            lat: c.lat,
            lng: c.lng,
            count: c.members.length,
            critical: c.members.filter((p) => p.severity === 'critical').length,
            label: name || `Cluster ${i + 1}`,
          };
        })
        .sort((a, b) => b.count - a.count),
    };
  }
  const groups = topN(countBy(patients, (p) => (p.location || '').trim()), maxK + 2);
  return {
    method: 'area',
    spots: groups.map(([label, count], i) => ({
      id: `H${i + 1}`, lat: null, lng: null, count, label,
      critical: patients.filter((p) => (p.location || '').trim() === label && p.severity === 'critical').length,
    })),
  };
}

// ---------------------------------------------------------------------------
// Demand forecast (moving-average of hourly arrivals) → bed / ICU shortage risk
// ---------------------------------------------------------------------------
const risk = (ratio) => (ratio >= 1 ? 'high' : ratio >= 0.6 ? 'medium' : 'low');

export function forecastDemand(patients, hospital, horizonHours = 6) {
  const now = Date.now();
  const hourly = Array(24).fill(0);
  patients.forEach((p) => {
    if (!p.createdAt) return;
    const age = Math.floor((now - new Date(p.createdAt).getTime()) / 3600000);
    if (age >= 0 && age < 24) hourly[age] += 1;
  });
  const baseline = hourly.reduce((a, b) => a + b, 0) / 24;
  const recent = hourly.slice(0, 6).reduce((a, b) => a + b, 0) / 6;
  const rate = 0.6 * recent + 0.4 * baseline;
  const expected = rate * horizonHours;
  const week = patients.filter((p) => p.createdAt && now - new Date(p.createdAt).getTime() < 7 * DAY);
  const critShare = week.length ? week.filter((p) => p.severity === 'critical').length / week.length : 0.15;
  const hours = byHourOfDay(week);
  const peakHour = hours.some(Boolean) ? hours.indexOf(Math.max(...hours)) : null;
  const expectedBeds = expected * 0.6;
  const expectedIcu = expected * Math.max(critShare, 0.05);
  const availBeds = hospital?.availableBeds ?? 0;
  const availIcu = hospital?.availableIcuBeds ?? 0;
  const bedRisk = availBeds <= 0 ? 'high' : risk(expectedBeds / availBeds);
  const icuRisk = (hospital?.icuBeds || 0) === 0 ? 'low' : availIcu <= 0 ? 'high' : risk(expectedIcu / availIcu);
  const order = { low: 0, medium: 1, high: 2 };
  return {
    horizonHours, rate, expected, expectedBeds, expectedIcu, peakHour, hourly,
    bedRisk, icuRisk,
    risk: order[bedRisk] >= order[icuRisk] ? bedRisk : icuRisk,
    enoughData: week.length >= 5,
  };
}

// ---------------------------------------------------------------------------
export function toCSV(rows, columns) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => columns.map((c) => esc(c.get(r))).join(','))].join('\n');
}

export function downloadCSV(filename, text) {
  const blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
