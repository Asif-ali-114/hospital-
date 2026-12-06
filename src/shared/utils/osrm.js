import { haversineKm } from './geo.js';

export const PUBLIC_OSRM_BASE_URL = 'https://router.project-osrm.org';
export const OSRM_MAX_CONCURRENT_REQUESTS = 3;
export const OSRM_REQUEST_TIMEOUT_MS = 5000;
export const OSRM_FAILURE_COOLDOWN_MS = 60000;
export const OSRM_OFF_ROUTE_REFRESH_METERS = 150;
export const OSRM_MOVED_REFRESH_METERS = 400;
export const OSRM_REFRESH_INTERVAL_MS = 60000;

export function isTestPatient(patient) {
  return patient?.isTest === true || String(patient?.id || '').startsWith('TEST-');
}

export function resolveOsrmBaseUrl(configuredBaseUrl, allowPublicRouting, patient) {
  const configured = String(configuredBaseUrl || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (allowPublicRouting === 'true' || isTestPatient(patient)) return PUBLIC_OSRM_BASE_URL;
  return null;
}

export function buildOsrmRouteUrl(baseUrl, origin, destination) {
  if (!baseUrl || !Number.isFinite(origin?.lat) || !Number.isFinite(origin?.lng)
    || !Number.isFinite(destination?.lat) || !Number.isFinite(destination?.lng)) {
    throw new Error('A routing endpoint and valid coordinates are required.');
  }
  const base = String(baseUrl).replace(/\/+$/, '');
  return `${base}/route/v1/driving/${origin.lng},${origin.lat};${destination.lng},${destination.lat}?overview=full&geometries=geojson`;
}

export function parseOsrmRoute(data) {
  const route = data?.code === 'Ok' ? data.routes?.[0] : null;
  const coordinates = route?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    throw new Error('OSRM did not return usable road geometry.');
  }
  const path = coordinates
    .filter((coordinate) => Array.isArray(coordinate) && coordinate.length >= 2
      && Number.isFinite(coordinate[0]) && Number.isFinite(coordinate[1]))
    .map(([lng, lat]) => ({ lat, lng }));
  if (path.length < 2) throw new Error('OSRM did not return usable road geometry.');
  return {
    path,
    distanceMeters: Number.isFinite(route.distance) ? route.distance : null,
    durationSeconds: Number.isFinite(route.duration) ? route.duration : null,
  };
}

function nearestPointOnSegment(point, start, end) {
  const middleLatitude = ((point.lat + start.lat + end.lat) / 3) * Math.PI / 180;
  const lngScale = Math.cos(middleLatitude);
  const project = ({ lat, lng }) => ({ x: lng * lngScale, y: lat });
  const p = project(point);
  const a = project(start);
  const b = project(end);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const amount = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
  const projected = {
    lat: start.lat + (end.lat - start.lat) * amount,
    lng: start.lng + (end.lng - start.lng) * amount,
  };
  return {
    point: projected,
    distanceMeters: haversineKm(point, projected) * 1000,
  };
}

export function nearestRoadPoint(path, point) {
  if (!Array.isArray(path) || path.length < 2 || !Number.isFinite(point?.lat) || !Number.isFinite(point?.lng)) {
    return null;
  }
  let nearest = null;
  for (let index = 0; index < path.length - 1; index += 1) {
    const projected = nearestPointOnSegment(point, path[index], path[index + 1]);
    if (!nearest || projected.distanceMeters < nearest.distanceMeters) {
      nearest = { ...projected, nextIndex: index + 1 };
    }
  }
  return nearest;
}

export function distanceToRoadMeters(path, point) {
  return nearestRoadPoint(path, point)?.distanceMeters ?? Infinity;
}

export function remainingRoadPath(path, point) {
  const nearest = nearestRoadPoint(path, point);
  if (!nearest) return [];
  return [nearest.point, ...path.slice(nearest.nextIndex)];
}

export function remainingRoadMetrics(path, point, route = {}) {
  const remainingPath = remainingRoadPath(path, point);
  if (remainingPath.length < 2) {
    return { distanceMeters: 0, durationSeconds: 0 };
  }
  const totalGeometryMeters = path.slice(1).reduce((total, next, index) => (
    total + haversineKm(path[index], next) * 1000
  ), 0);
  const remainingGeometryMeters = remainingPath.slice(1).reduce((total, next, index) => (
    total + haversineKm(remainingPath[index], next) * 1000
  ), 0);
  const remainingFraction = totalGeometryMeters > 0
    ? Math.max(0, Math.min(1, remainingGeometryMeters / totalGeometryMeters))
    : 0;
  return {
    distanceMeters: Number.isFinite(route.distanceMeters)
      ? route.distanceMeters * remainingFraction
      : remainingGeometryMeters,
    durationSeconds: Number.isFinite(route.durationSeconds)
      ? route.durationSeconds * remainingFraction
      : null,
  };
}
