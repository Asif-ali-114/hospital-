const CRITICAL_VALUES = new Set(['critical', 'red', 'p1', '1', 'immediate', 'emergency']);
const SERIOUS_VALUES = new Set(['serious', 'severe', 'high', 'orange', 'yellow', 'p2', '2', 'urgent', 'moderate']);
const STABLE_VALUES = new Set(['stable', 'mild', 'low', 'green', 'p3', '3']);

export function normalizeSeverity(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (CRITICAL_VALUES.has(raw)) return 'critical';
  if (SERIOUS_VALUES.has(raw)) return 'serious';
  if (STABLE_VALUES.has(raw)) return 'stable';
  return null;
}

export function severityLabel(value) {
  const severity = normalizeSeverity(value);
  if (severity === 'critical') return 'Critical';
  if (severity === 'serious') return 'Serious';
  if (severity === 'stable') return 'Stable';
  return 'Not provided';
}

export function severityRank(value) {
  const severity = normalizeSeverity(value);
  if (severity === 'critical') return 0;
  if (severity === 'serious') return 1;
  if (severity === 'stable') return 2;
  return 3;
}
