import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed } from 'lucide-react';
import Button from '../../shared/components/Button';
import { haversineKm, interpolatePoint } from '../../shared/utils/geo';
import { formatEta, getArrivalEta } from '../../shared/utils/eta';
import { severityLabel } from '../../shared/utils/severity';
import {
  buildOsrmRouteUrl,
  distanceToRoadMeters,
  OSRM_FAILURE_COOLDOWN_MS,
  OSRM_MAX_CONCURRENT_REQUESTS,
  OSRM_MOVED_REFRESH_METERS,
  OSRM_OFF_ROUTE_REFRESH_METERS,
  OSRM_REFRESH_INTERVAL_MS,
  OSRM_REQUEST_TIMEOUT_MS,
  parseOsrmRoute,
  remainingRoadMetrics,
  remainingRoadPath,
  resolveOsrmBaseUrl,
} from '../../shared/utils/osrm';
import './LiveHospitalMap.css';

const DEFAULT_RADIUS_KM = 10;
const MAX_AMBULANCES = 30;
const MAX_ROUTED_AMBULANCES = 3;
const MARKER_UPDATE_THROTTLE_MS = 10000;
const STALE_MARKER_COLOR = '#6b7280';
const OSRM_BASE_URL = import.meta.env.VITE_OSRM_BASE_URL || '';
const ALLOW_PUBLIC_ROUTING = import.meta.env.VITE_ALLOW_PUBLIC_ROUTING || 'false';
const AMBULANCE_COLORS = {
  available: '#059669',
  assigned: '#2563eb',
  en_route: '#d97706',
  at_patient: '#ea580c',
  at_hospital: '#7c3aed',
  returning: '#64748b',
  offline: '#94a3b8',
};

function hasPoint(value) {
  return Number.isFinite(value?.lat) && Number.isFinite(value?.lng);
}

function timestampMillis(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function safePopup(lines) {
  const root = document.createElement('div');
  lines.forEach(([label, value]) => {
    const row = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = `${label}: `;
    row.append(strong, document.createTextNode(String(value ?? 'Not provided')));
    root.appendChild(row);
  });
  return root;
}

function statusColor(status) {
  return AMBULANCE_COLORS[status] || '#2563eb';
}

function statusLabel(status) {
  if (status === 'assigned') return 'on duty';
  if (status === 'at_patient') return 'at patient / picking up';
  if (status === 'completed') return 'at hospital / completed';
  return String(status || 'Not provided').replace(/_/g, ' ');
}

function makeIcon(kind, color, pulse = false) {
  if (kind === 'ambulance') {
    return L.divIcon({
      className: 'lifeline-map-div-icon',
      html: '<span class="lifeline-ambulance-marker"><span class="lifeline-ambulance-icon"><svg viewBox="0 0 48 36" aria-hidden="true"><path fill="#fff" d="M4 7h23a3 3 0 0 1 3 3v4h7l7 8v8h-4a6 6 0 0 1-12 0H19a6 6 0 0 1-12 0H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm28 10v6h12l-5-6h-7Z"/><path fill="#dc2626" d="M16 9h4v5h5v4h-5v5h-4v-5h-5v-4h5zM4 25h5v3H4zm22 0h5v3h-5z"/><circle cx="13" cy="30" r="4" fill="#172033"/><circle cx="36" cy="30" r="4" fill="#172033"/></svg></span></span>',
      iconSize: [44, 44],
      iconAnchor: [22, 22],
      popupAnchor: [0, -20],
    });
  }
  const symbol = kind === 'pickup' ? 'P' : 'H';
  return L.divIcon({
    className: 'lifeline-map-div-icon',
    html: `<span class="lifeline-map-marker${pulse ? ' lifeline-map-marker-pulse' : ''}" style="--marker-color:${color}">${symbol}</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
}

function stopMarkerAnimation(entry) {
  if (entry.frameId != null) {
    cancelAnimationFrame(entry.frameId);
    entry.frameId = null;
  }
}

function animateMarker(entry, target, duration) {
  stopMarkerAnimation(entry);
  const start = entry.marker.getLatLng();
  const from = { lat: start.lat, lng: start.lng };
  const startedAt = performance.now();

  const frame = (now) => {
    const progress = Math.min(1, (now - startedAt) / duration);
    const eased = progress * progress * (3 - 2 * progress);
    const point = interpolatePoint(from, target, eased);
    entry.marker.setLatLng([point.lat, point.lng]);
    if (progress < 1) {
      entry.frameId = requestAnimationFrame(frame);
    } else {
      entry.frameId = null;
      entry.marker.setLatLng([target.lat, target.lng]);
    }
  };

  entry.frameId = requestAnimationFrame(frame);
}

function pickupPoint(patient) {
  const pickup = patient?.pickup || {};
  const lat = Number(patient?.pickupLat ?? patient?.pickup_lat ?? pickup.latitude ?? pickup.lat);
  const lng = Number(patient?.pickupLng ?? patient?.pickup_lng ?? pickup.longitude ?? pickup.lng ?? pickup.lon);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function updateRouteState(setRoadRoutes, id, patch) {
  setRoadRoutes((current) => {
    const previous = current[id] || {};
    const next = { ...previous, ...patch };
    if (
      previous.status === next.status
      && previous.error === next.error
      && previous.distanceMeters === next.distanceMeters
      && previous.durationSeconds === next.durationSeconds
      && previous.path === next.path
    ) return current;
    return { ...current, [id]: next };
  });
}

export default function LiveHospitalMap({
  selectedHospital,
  hospitals = [],
  ambulances = [],
  onIncomingSelect,
  height = 420,
  compact = false,
}) {
  const elementRef = useRef(null);
  const mapRef = useRef(null);
  const markersRef = useRef(new Map());
  const routesRef = useRef(new Map());
  const routeRequestsRef = useRef(new Map());
  const routeQueueRef = useRef([]);
  const activeRouteCountRef = useRef(0);
  const activeAmbulanceRoutesRef = useRef(new Set());
  const lastAmbulanceRequestAtRef = useRef(new Map());
  const routeControllersRef = useRef(new Set());
  const pumpRouteQueueRef = useRef(() => {});
  const mountedRef = useRef(false);
  const [radiusKm, setRadiusKm] = useState(DEFAULT_RADIUS_KM);
  const [visible, setVisible] = useState({ hospitals: true, ambulances: true, incoming: true });
  const [roadRoutes, setRoadRoutes] = useState({});

  useEffect(() => {
    mountedRef.current = true;
    const markerEntries = markersRef.current;
    const routeEntries = routesRef.current;
    const routeRequests = routeRequestsRef.current;
    if (!elementRef.current || mapRef.current) return undefined;
    const map = L.map(elementRef.current, { center: [0, 0], zoom: 2 });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    mapRef.current = map;
    const resize = setTimeout(() => map.invalidateSize(), 0);
    return () => {
      mountedRef.current = false;
      clearTimeout(resize);
      markerEntries.forEach((entry) => {
        stopMarkerAnimation(entry);
        entry.marker.remove();
      });
      routeEntries.forEach((route) => route.remove());
      markerEntries.clear();
      routeEntries.clear();
      routeQueueRef.current = [];
      routeControllersRef.current.forEach((controller) => controller.abort());
      routeControllersRef.current.clear();
      activeAmbulanceRoutesRef.current.clear();
      lastAmbulanceRequestAtRef.current.clear();
      activeRouteCountRef.current = 0;
      routeRequests.clear();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map && hasPoint(selectedHospital)) {
      map.setView([selectedHospital.lat, selectedHospital.lng], 13);
    }
  }, [selectedHospital]);

  const mapItems = useMemo(() => {
    if (!hasPoint(selectedHospital)) return { center: null, otherHospitals: [], nearbyAmbulances: [], incoming: [] };
    const center = { lat: selectedHospital.lat, lng: selectedHospital.lng };
    const otherHospitals = hospitals
      .filter((hospital) => hospital.docId !== selectedHospital.docId && hasPoint(hospital))
      .map((hospital) => ({ hospital, distance: haversineKm(center, hospital) }))
      .filter((item) => item.distance <= radiusKm);
    const nearbyAmbulances = ambulances
      .filter(hasPoint)
      .map((ambulance) => ({ ambulance, distance: haversineKm(center, ambulance) }))
      .filter((item) => compact || item.distance <= radiusKm)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, MAX_AMBULANCES);

    const targetIds = [selectedHospital.docId, selectedHospital.id, selectedHospital.recordId].filter(Boolean);
    const incoming = nearbyAmbulances.filter(({ ambulance }) => {
      const patient = ambulance.patient;
      const assignedHere = targetIds.includes(ambulance.assignedHospitalId)
        || targetIds.includes(patient?.assignedHospitalId);
      return Boolean(ambulance.live && !ambulance.locationStale && patient && assignedHere && (
        ['assigned', 'en_route'].includes(ambulance.status)
        || (patient.statusProvided && patient.status === 'incoming')
      ));
    });

    return { center, otherHospitals, nearbyAmbulances, incoming };
  }, [selectedHospital, hospitals, ambulances, radiusKm, compact]);

  const routePlans = useMemo(() => {
    if (!mapItems.center) return [];
    const hospitalId = selectedHospital?.docId || selectedHospital?.id;
    return mapItems.incoming.slice(0, MAX_ROUTED_AMBULANCES).map(({ ambulance }) => {
      const patient = ambulance.patient;
      const pickup = pickupPoint(patient);
      const tripStage = String(patient?.tripStage || patient?.trip_stage || '').toLowerCase();
      const goingToPickup = Boolean(pickup && ['to_patient', 'at_patient'].includes(tripStage));
      const ambulanceId = ambulance.docId || ambulance.id;
      const origin = goingToPickup ? ambulance : pickup || ambulance;
      const destination = goingToPickup ? pickup : mapItems.center;
      const leg = goingToPickup ? 'pickup' : 'hospital';
      return {
        ambulance,
        ambulanceId,
        patient,
        hospitalId,
        pickup,
        goingToPickup,
        leg,
        cacheKey: `${ambulanceId}:${hospitalId}:${leg}`,
        origin: { lat: origin.lat, lng: origin.lng },
        destination: { lat: destination.lat, lng: destination.lng },
        fallbackOrigin: { lat: ambulance.lat, lng: ambulance.lng },
        fallbackDestination: goingToPickup ? pickup : mapItems.center,
        routingBaseUrl: resolveOsrmBaseUrl(OSRM_BASE_URL, ALLOW_PUBLIC_ROUTING, patient),
      };
    }).filter((plan) => plan.hospitalId && hasPoint(plan.origin) && hasPoint(plan.destination));
  }, [mapItems.center, mapItems.incoming, selectedHospital]);

  useEffect(() => {
    const activeKeys = new Set(routePlans.map((plan) => plan.cacheKey));
    routeQueueRef.current = routeQueueRef.current.filter((job) => {
      if (activeKeys.has(job.cacheKey)) return true;
      const record = routeRequestsRef.current.get(job.cacheKey);
      if (record) record.queued = false;
      return false;
    });

    const pumpQueue = () => {
      while (
        mountedRef.current
        && activeRouteCountRef.current < OSRM_MAX_CONCURRENT_REQUESTS
      ) {
        const index = routeQueueRef.current.findIndex((job) => (
          !activeAmbulanceRoutesRef.current.has(job.ambulanceId)
        ));
        if (index < 0) return;
        const [job] = routeQueueRef.current.splice(index, 1);
        const record = routeRequestsRef.current.get(job.cacheKey);
        if (!record || record.inFlight) continue;

        record.queued = false;
        record.inFlight = true;
        record.lastRequestedAt = Date.now();
        lastAmbulanceRequestAtRef.current.set(job.ambulanceId, record.lastRequestedAt);
        record.requestOrigin = job.origin;
        activeRouteCountRef.current += 1;
        activeAmbulanceRoutesRef.current.add(job.ambulanceId);
        const controller = new AbortController();
        routeControllersRef.current.add(controller);
        let timedOut = false;
        const timeout = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, OSRM_REQUEST_TIMEOUT_MS);
        updateRouteState(setRoadRoutes, job.cacheKey, {
          status: 'loading',
          error: null,
          path: record.path || null,
        });

        fetch(buildOsrmRouteUrl(job.routingBaseUrl, job.origin, job.destination), {
          signal: controller.signal,
        })
          .then((response) => {
            if (!response.ok) throw new Error(`OSRM returned HTTP ${response.status}.`);
            return response.json();
          })
          .then((payload) => {
            const route = parseOsrmRoute(payload);
            if (!mountedRef.current) return;
            record.path = route.path;
            record.distanceMeters = route.distanceMeters;
            record.durationSeconds = route.durationSeconds;
            record.status = 'ready';
            record.lastFailedAt = null;
            updateRouteState(setRoadRoutes, job.cacheKey, {
              status: 'ready',
              error: null,
              path: route.path,
              distanceMeters: route.distanceMeters,
              durationSeconds: route.durationSeconds,
            });
          })
          .catch(() => {
            if (!mountedRef.current) return;
            record.path = null;
            record.distanceMeters = null;
            record.durationSeconds = null;
            record.status = 'unavailable';
            record.lastFailedAt = Date.now();
            updateRouteState(setRoadRoutes, job.cacheKey, {
              status: 'unavailable',
              error: timedOut ? 'Road routing timed out.' : 'Road routing failed.',
              path: null,
              distanceMeters: null,
              durationSeconds: null,
            });
          })
          .finally(() => {
            clearTimeout(timeout);
            routeControllersRef.current.delete(controller);
            activeRouteCountRef.current = Math.max(0, activeRouteCountRef.current - 1);
            activeAmbulanceRoutesRef.current.delete(job.ambulanceId);
            record.inFlight = false;
            pumpRouteQueueRef.current();
          });
      }
    };
    pumpRouteQueueRef.current = pumpQueue;

    const now = Date.now();
    routePlans.forEach((plan) => {
      let record = routeRequestsRef.current.get(plan.cacheKey);
      if (!plan.routingBaseUrl) {
        if (!record || record.status !== 'unavailable' || record.error !== 'Public routing is disabled for this patient.') {
          record = { ...(record || {}), status: 'unavailable', path: null, error: 'Public routing is disabled for this patient.' };
          routeRequestsRef.current.set(plan.cacheKey, record);
          updateRouteState(setRoadRoutes, plan.cacheKey, {
            status: 'unavailable',
            error: record.error,
            path: null,
          });
        }
        return;
      }
      if (!record) {
        record = { path: null, status: null, lastRequestedAt: 0, lastFailedAt: null, inFlight: false, queued: false };
        routeRequestsRef.current.set(plan.cacheKey, record);
      }
      if (record.inFlight || record.queued) return;

      let shouldRequest = !record.status;
      if (record.path?.length > 1) {
        const offRoute = distanceToRoadMeters(record.path, plan.ambulance) > OSRM_OFF_ROUTE_REFRESH_METERS;
        const moved = record.requestOrigin
          && haversineKm(record.requestOrigin, plan.origin) * 1000 > OSRM_MOVED_REFRESH_METERS;
        const refreshDue = now - record.lastRequestedAt >= OSRM_REFRESH_INTERVAL_MS;
        shouldRequest = offRoute || (refreshDue && moved);
      } else if (record.status === 'unavailable') {
        shouldRequest = record.lastFailedAt != null
          && now - record.lastFailedAt >= OSRM_FAILURE_COOLDOWN_MS;
      }
      if (!shouldRequest) return;
      if (record.lastRequestedAt && now - record.lastRequestedAt < OSRM_REFRESH_INTERVAL_MS) return;
      const lastAmbulanceRequestAt = lastAmbulanceRequestAtRef.current.get(plan.ambulanceId) || 0;
      if (lastAmbulanceRequestAt && now - lastAmbulanceRequestAt < OSRM_REFRESH_INTERVAL_MS) return;

      record.queued = true;
      routeQueueRef.current.push({ ...plan });
      updateRouteState(setRoadRoutes, plan.cacheKey, {
        status: 'loading',
        error: null,
        path: record.path || null,
        distanceMeters: record.distanceMeters || null,
        durationSeconds: record.durationSeconds || null,
      });
    });
    pumpQueue();
  }, [routePlans]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapItems.center) return;
    const wanted = new Set();
    const routePlanByAmbulanceId = new Map(routePlans.map((plan) => [plan.ambulanceId, plan]));
    const upsert = (id, point, icon, popupLines, clickHandler, options = {}) => {
      wanted.add(id);
      let entry = markersRef.current.get(id);
      if (!entry) {
        const marker = L.marker([point.lat, point.lng], { icon }).addTo(map);
        entry = {
          marker,
          point: { lat: point.lat, lng: point.lng },
          lastMarkerUpdateAt: Date.now(),
          iconKey: icon.options.html,
          popupKey: null,
          clickHandler: null,
          frameId: null,
          gpsTimestamp: timestampMillis(options.updatedAt),
        };
        markersRef.current.set(id, entry);
      } else {
        const timestamp = timestampMillis(options.updatedAt);
        if (!entry.point || entry.point.lat !== point.lat || entry.point.lng !== point.lng) {
          const now = Date.now();
          const throttled = options.animate && entry.point
            && now - entry.lastMarkerUpdateAt < MARKER_UPDATE_THROTTLE_MS;
          if (throttled) {
            entry.pendingPoint = { lat: point.lat, lng: point.lng };
            if (entry.frameId != null) {
              const interval = timestamp && entry.gpsTimestamp && timestamp > entry.gpsTimestamp
                ? timestamp - entry.gpsTimestamp
                : 5000;
              animateMarker(entry, point, Math.max(1000, Math.min(interval, 8000)));
            }
          } else {
            if (options.animate && entry.point) {
              const interval = timestamp && entry.gpsTimestamp && timestamp > entry.gpsTimestamp
                ? timestamp - entry.gpsTimestamp
                : 5000;
              animateMarker(entry, point, Math.max(1000, Math.min(interval, 8000)));
            } else {
              stopMarkerAnimation(entry);
              entry.marker.setLatLng([point.lat, point.lng]);
            }
            entry.point = { lat: point.lat, lng: point.lng };
            entry.lastMarkerUpdateAt = now;
            entry.pendingPoint = null;
          }
        }
        if (timestamp) entry.gpsTimestamp = timestamp;
        if (entry.iconKey !== icon.options.html) {
          entry.marker.setIcon(icon);
          entry.iconKey = icon.options.html;
        }
      }

      if (options.ambulance) {
        const element = entry.marker.getElement();
        const iconElement = element?.querySelector('.lifeline-ambulance-icon');
        if (element && iconElement) {
          const heading = Number(options.heading);
          if (Number.isFinite(heading)) iconElement.style.transform = `rotate(${heading}deg)`;
          element.classList.toggle('lifeline-ambulance-marker-stale', Boolean(options.stale));
          element.classList.toggle('lifeline-ambulance-marker-incoming', Boolean(options.incoming));
          element.style.setProperty('--ambulance-status-color', options.color || '#dc2626');
        }
      }

      const popupKey = JSON.stringify(popupLines);
      if (entry.popupKey !== popupKey) {
        if (entry.popupKey == null) entry.marker.bindPopup(safePopup(popupLines));
        else entry.marker.setPopupContent(safePopup(popupLines));
        entry.popupKey = popupKey;
      }
      if (entry.clickHandler !== clickHandler) {
        entry.marker.off('click');
        if (clickHandler) entry.marker.on('click', clickHandler);
        entry.clickHandler = clickHandler;
      }
    };

    upsert('selected-hospital', mapItems.center, makeIcon('hospital', '#dc2626'), [
      ['Hospital', selectedHospital?.name || 'Selected hospital'],
      ['Available beds', selectedHospital?.availableBeds ?? 'Not provided'],
      ['Status', selectedHospital?.status || 'Not provided'],
    ]);

    if (!compact && visible.hospitals) {
      mapItems.otherHospitals.forEach(({ hospital, distance }) => {
        upsert(`hospital:${hospital.docId}`, hospital, makeIcon('hospital', '#7c3aed'), [
          ['Hospital', hospital.name],
          ['Distance', `${distance.toFixed(1)} km`],
          ['Available beds', hospital.availableBeds ?? 'Not provided'],
        ]);
      });
    }

    if (compact || visible.ambulances) {
      mapItems.nearbyAmbulances.forEach(({ ambulance }) => {
        const isIncoming = mapItems.incoming.some((item) => item.ambulance.id === ambulance.id);
        if (isIncoming && !visible.incoming && !compact) return;
        const id = ambulance.docId || ambulance.id;
        const plan = routePlanByAmbulanceId.get(id);
        const route = plan ? roadRoutes[plan.cacheKey] : null;
        const reportedEta = formatEta(getArrivalEta(ambulance.eta, ambulance.patient?.eta, null));
        const remainingMetrics = route?.status === 'ready' && route.path?.length > 1
          ? remainingRoadMetrics(route.path, ambulance, route)
          : null;
        const fallbackDistance = plan ? haversineKm(ambulance, plan.fallbackDestination) : null;
        const routeDistance = remainingMetrics && Number.isFinite(remainingMetrics.distanceMeters)
          ? `${(remainingMetrics.distanceMeters / 1000).toFixed(1)} km`
          : Number.isFinite(fallbackDistance) ? `${fallbackDistance.toFixed(1)} km (approx.)` : 'Unavailable';
        const routeEta = remainingMetrics && Number.isFinite(remainingMetrics.durationSeconds)
          ? formatEta({ minutes: remainingMetrics.durationSeconds / 60, estimated: false })
          : plan
            ? formatEta(getArrivalEta(ambulance.eta, ambulance.patient?.eta, fallbackDistance))
            : reportedEta;
        const lastSeen = ambulance.locationStale
          ? ambulance.lastSeenMinutes == null ? 'Last seen time unknown' : `Last seen ${ambulance.lastSeenMinutes} min ago`
          : null;
        upsert(`ambulance:${id}`, ambulance, makeIcon('ambulance'), [
          ['Ambulance', ambulance.registrationNumber || ambulance.id],
          ['Driver', ambulance.driverName || 'Not provided'],
          ['Driver phone', ambulance.driverPhone || 'Not provided'],
          ['Status', lastSeen || statusLabel(ambulance.status)],
          ['Route distance', routeDistance],
          ['ETA', routeEta],
          ['Reported ETA', reportedEta],
          ...(ambulance.patient ? [['Severity', severityLabel(ambulance.patient.severityProvided ? ambulance.patient.severity : null)]] : []),
          ...(ambulance.patient ? [['Patient', ambulance.patient.name || ambulance.patient.id]] : []),
        ], isIncoming && onIncomingSelect ? () => onIncomingSelect(ambulance.patient, ambulance) : null, {
          ambulance: true,
          animate: true,
          updatedAt: ambulance.lastUpdated,
          heading: ambulance.heading,
          stale: ambulance.locationStale,
          incoming: isIncoming,
          color: ambulance.locationStale ? STALE_MARKER_COLOR : statusColor(ambulance.status),
        });
      });
    }

    if (compact || visible.incoming) {
      routePlans.forEach((plan) => {
        if (!plan.pickup) return;
        upsert(`pickup:${plan.ambulanceId}`, plan.pickup, makeIcon('pickup', '#0284c7'), [
          ['Pickup location', plan.patient.name || plan.patient.id || 'Patient pickup'],
          ['Trip stage', plan.patient.tripStage || plan.patient.trip_stage || 'Not provided'],
        ]);
      });
    }

    markersRef.current.forEach((entry, id) => {
      if (!wanted.has(id)) {
        stopMarkerAnimation(entry);
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    });

    const routeIds = new Set();
    if (compact || (visible.ambulances && visible.incoming)) {
      routePlans.forEach((plan) => {
        const routeState = roadRoutes[plan.cacheKey];
        const hasRoadPath = Array.isArray(routeState?.path) && routeState.path.length >= 2;
        const roadPath = hasRoadPath
          ? remainingRoadPath(routeState.path, plan.ambulance)
          : null;
        if (hasRoadPath && roadPath.length < 2) return;
        const positions = hasRoadPath ? roadPath : [plan.fallbackOrigin, plan.fallbackDestination];
        if (positions.length < 2) return;
        const id = `route:${plan.cacheKey}`;
        routeIds.add(id);
        const approximate = !hasRoadPath;
        const color = approximate ? '#64748b' : plan.goingToPickup ? '#d97706' : '#dc2626';
        const dashArray = approximate || plan.goingToPickup ? '8 7' : null;
        const label = approximate
          ? 'Approximate route'
          : plan.goingToPickup ? 'Road route to pickup' : 'Road route to hospital';
        let route = routesRef.current.get(id);
        if (!route) {
          route = L.polyline(positions.map((point) => [point.lat, point.lng]), {
            color,
            weight: 5,
            opacity: 0.9,
            lineCap: 'round',
            lineJoin: 'round',
            dashArray,
          }).addTo(map);
          routesRef.current.set(id, route);
        } else {
          route.setLatLngs(positions.map((point) => [point.lat, point.lng]));
          route.setStyle({ color, dashArray });
        }
        if (route.options.routeLabel !== label) {
          route.unbindTooltip();
          route.bindTooltip(label, {
            permanent: true,
            direction: 'center',
            className: 'lifeline-route-label',
          });
          route.options.routeLabel = label;
        }
      });
    }
    routesRef.current.forEach((route, id) => {
      if (!routeIds.has(id)) {
        route.remove();
        routesRef.current.delete(id);
      }
    });
  }, [mapItems, routePlans, roadRoutes, selectedHospital, visible, compact, onIncomingSelect]);

  const centerOnHospital = () => {
    if (mapRef.current && hasPoint(selectedHospital)) mapRef.current.setView([selectedHospital.lat, selectedHospital.lng], 14);
  };
  const routeUnavailable = routePlans.some((plan) => roadRoutes[plan.cacheKey]?.status === 'unavailable');
  const routeLoading = routePlans.some((plan) => roadRoutes[plan.cacheKey]?.status === 'loading');

  return (
    <section className="space-y-3">
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {[
              ['hospitals', 'Nearby hospitals'],
              ['ambulances', 'Nearby ambulances'],
              ['incoming', 'Incoming ambulances'],
            ].map(([key, label]) => (
              <label key={key} className="inline-flex items-center gap-1.5 rounded-lg border border-lifeline-border bg-white px-2.5 py-1.5 text-xs font-medium">
                <input type="checkbox" checked={visible[key]} onChange={(event) => setVisible((current) => ({ ...current, [key]: event.target.checked }))} />
                {label}
              </label>
            ))}
            <label className="inline-flex items-center gap-2 text-xs font-medium text-lifeline-sub">
              Radius
              <select value={radiusKm} onChange={(event) => setRadiusKm(Number(event.target.value))} className="rounded-lg border border-lifeline-border bg-white px-2 py-1.5 text-lifeline-ink">
                {[5, 10, 20, 50].map((radius) => <option key={radius} value={radius}>{radius} km</option>)}
              </select>
            </label>
          </div>
          <Button size="sm" variant="outline" icon={LocateFixed} onClick={centerOnHospital}>Centre on hospital</Button>
        </div>
      )}
      <div ref={elementRef} className="w-full rounded-xl border border-lifeline-border" style={{ height }} role="application" aria-label="OpenStreetMap showing hospital and ambulance locations" />
      {routePlans.length > 0 && (routeUnavailable || routeLoading) && (
        <p className={`rounded-lg px-3 py-2 text-xs ${routeUnavailable ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-600'}`} role="status">
          {routeUnavailable
            ? 'An OSRM road route is unavailable. The dashed approximate route remains visible.'
            : 'Loading OSRM road geometry; a dashed approximate route remains visible.'}
        </p>
      )}
      {!compact && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-lifeline-sub" aria-label="Map legend">
          <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-red-600" />Selected hospital</span>
          <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-violet-600" />Nearby hospital</span>
          <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-emerald-600" />Available ambulance</span>
          <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-amber-600" />On duty / en route</span>
          <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-red-600 lifeline-map-marker-pulse" />Incoming patient</span>
          {!hasPoint(selectedHospital) && <span className="w-full text-amber-700">Hospital coordinates are not provided; map locations cannot be filtered by distance.</span>}
        </div>
      )}
    </section>
  );
}
