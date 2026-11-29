import { haversineKm } from './geo.js';

export const AVERAGE_AMBULANCE_SPEED_KMH = 40;

export function getArrivalEta(primaryEta, secondaryEta, distanceKm) {
  for (const value of [primaryEta, secondaryEta]) {
    if (value == null || value === '') continue;
    const minutes = Number(value);
    if (Number.isFinite(minutes)) return { minutes, estimated: false };
  }

  if (!Number.isFinite(distanceKm)) return null;
  const minutes = (distanceKm / AVERAGE_AMBULANCE_SPEED_KMH) * 60;
  return { minutes: Math.round(minutes * 10) / 10, estimated: true };
}

export function getDistanceEta(primaryEta, secondaryEta, from, to) {
  const distanceKm = from && to
    && Number.isFinite(from.lat) && Number.isFinite(from.lng)
    && Number.isFinite(to.lat) && Number.isFinite(to.lng)
    ? haversineKm(from, to)
    : null;
  return getArrivalEta(primaryEta, secondaryEta, distanceKm);
}

export function formatEta(eta) {
  if (!eta) return 'Not provided';
  const minutes = Number.isInteger(eta.minutes) ? eta.minutes : eta.minutes.toFixed(1);
  return `${minutes} min${eta.estimated ? ' (estimated)' : ''}`;
}
