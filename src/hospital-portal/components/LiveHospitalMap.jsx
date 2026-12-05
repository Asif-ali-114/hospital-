import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed } from 'lucide-react';
import Button from '../../shared/components/Button';
import { haversineKm, interpolatePoint } from '../../shared/utils/geo';
import { formatEta, getArrivalEta } from '../../shared/utils/eta';
import { severityLabel } from '../../shared/utils/severity';
import { loadGoogleMaps, MAPS_CONFIGURED } from '../../shared/utils/maps';
import './LiveHospitalMap.css';

const DEFAULT_RADIUS_KM = 10;
const MAX_AMBULANCES = 30;
const STALE_MARKER_COLOR = '#6b7280';
const ROUTE_REFRESH_DISTANCE_KM = 0.35;
const ROUTE_REFRESH_INTERVAL_MS = 15000;
const ROUTE_RETRY_INTERVAL_MS = 60000;
const EMPTY_ROUTE_PATH = [];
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
  const symbol = 'H';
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

function remainingRoadPath(path, point) {
  if (!Array.isArray(path) || path.length < 2) return [];
  let closestIndex = 0;
  let closestDistance = Infinity;
  path.forEach((candidate, index) => {
    const distance = haversineKm(point, candidate);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestIndex = index;
    }
  });
  return [point, ...path.slice(closestIndex + 1)];
}

function updateRouteState(setRoadRoutes, id, patch) {
  setRoadRoutes((current) => {
    const previous = current[id] || {};
    const next = { ...previous, ...patch };
    if (
      previous.status === next.status
      && previous.error === next.error
      && previous.durationText === next.durationText
      && previous.distanceText === next.distanceText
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
  const routingServiceRef = useRef(null);
  const mapsLoaderRef = useRef(null);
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

  useEffect(() => {
    const incoming = mapItems.incoming;
    if (!incoming.length) return;

    if (!MAPS_CONFIGURED) {
      incoming.forEach(({ ambulance }) => {
        updateRouteState(setRoadRoutes, ambulance.docId || ambulance.id, {
          status: 'unavailable',
          error: 'Set VITE_GOOGLE_MAPS_API_KEY to enable Google road routing.',
          path: EMPTY_ROUTE_PATH,
        });
      });
      return;
    }

    if (!mapsLoaderRef.current) mapsLoaderRef.current = loadGoogleMaps();
    mapsLoaderRef.current.then((maps) => {
      if (!mountedRef.current) return;
      if (!routingServiceRef.current) routingServiceRef.current = new maps.DirectionsService();
      const service = routingServiceRef.current;

      incoming.forEach(({ ambulance }) => {
        const id = ambulance.docId || ambulance.id;
        const origin = { lat: ambulance.lat, lng: ambulance.lng };
        const destination = { lat: mapItems.center.lat, lng: mapItems.center.lng };
        const previous = routeRequestsRef.current.get(id);
        const now = Date.now();
        const destinationChanged = previous && haversineKm(previous.destination, destination) > 0.02;
        const movedEnough = !previous || haversineKm(previous.origin, origin) >= ROUTE_REFRESH_DISTANCE_KM;
        const retryDue = previous?.status === 'unavailable'
          && now - previous.requestedAt >= ROUTE_RETRY_INTERVAL_MS;

        if (previous?.inFlight) return;
        if (previous && !destinationChanged && !retryDue) {
          if (!movedEnough || now - previous.requestedAt < ROUTE_REFRESH_INTERVAL_MS) return;
        }

        const sequence = (previous?.sequence || 0) + 1;
        routeRequestsRef.current.set(id, {
          origin,
          destination,
          requestedAt: now,
          sequence,
          inFlight: true,
          status: 'loading',
        });
        updateRouteState(setRoadRoutes, id, {
          status: 'loading',
          error: null,
          path: previous?.path || [],
        });

        service.route({
          origin,
          destination,
          travelMode: maps.TravelMode.DRIVING,
        }, (result, status) => {
          const current = routeRequestsRef.current.get(id);
          if (!mountedRef.current || current?.sequence !== sequence) return;
          current.inFlight = false;
          current.status = status === 'OK' ? 'ready' : 'unavailable';
          if (status !== 'OK') {
            updateRouteState(setRoadRoutes, id, {
              status: 'unavailable',
              error: `Google Directions could not find a road route (${status}).`,
              path: EMPTY_ROUTE_PATH,
            });
            return;
          }

          const route = result?.routes?.[0];
          const leg = route?.legs?.[0];
          const path = route?.overview_path?.map((point) => ({ lat: point.lat(), lng: point.lng() })) || [];
          if (path.length < 2) {
            current.status = 'unavailable';
            updateRouteState(setRoadRoutes, id, {
              status: 'unavailable',
              error: 'Google Directions returned no usable road geometry.',
              path: EMPTY_ROUTE_PATH,
            });
            return;
          }
          updateRouteState(setRoadRoutes, id, {
            status: 'ready',
            error: null,
            path,
            durationText: leg?.duration?.text || null,
            distanceText: leg?.distance?.text || null,
          });
        });
      });
    }).catch((error) => {
      if (!mountedRef.current) return;
      incoming.forEach(({ ambulance }) => {
        const id = ambulance.docId || ambulance.id;
        const previous = routeRequestsRef.current.get(id);
        routeRequestsRef.current.set(id, {
          ...previous,
          origin: { lat: ambulance.lat, lng: ambulance.lng },
          destination: mapItems.center,
          requestedAt: Date.now(),
          inFlight: false,
          status: 'unavailable',
        });
        updateRouteState(setRoadRoutes, id, {
          status: 'unavailable',
          error: error?.message || 'Google road routing is unavailable.',
          path: EMPTY_ROUTE_PATH,
        });
      });
    });
  }, [mapItems.incoming, mapItems.center]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapItems.center) return;
    const wanted = new Set();
    const upsert = (id, point, icon, popupLines, clickHandler, options = {}) => {
      wanted.add(id);
      let entry = markersRef.current.get(id);
      if (!entry) {
        const marker = L.marker([point.lat, point.lng], { icon }).addTo(map);
        entry = {
          marker,
          point: { lat: point.lat, lng: point.lng },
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
        const route = roadRoutes[id];
        const reportedEta = formatEta(getArrivalEta(ambulance.eta, ambulance.patient?.eta, null));
        const lastSeen = ambulance.locationStale
          ? ambulance.lastSeenMinutes == null ? 'Last seen time unknown' : `Last seen ${ambulance.lastSeenMinutes} min ago`
          : null;
        upsert(`ambulance:${id}`, ambulance, makeIcon('ambulance'), [
          ['Ambulance', ambulance.registrationNumber || ambulance.id],
          ['Driver', ambulance.driverName || 'Not provided'],
          ['Driver phone', ambulance.driverPhone || 'Not provided'],
          ['Status', lastSeen || statusLabel(ambulance.status)],
          ['Road distance', route?.status === 'ready' ? route.distanceText : 'Unavailable'],
          ['Road ETA', route?.status === 'ready' ? route.durationText : 'Unavailable'],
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

    markersRef.current.forEach((entry, id) => {
      if (!wanted.has(id)) {
        stopMarkerAnimation(entry);
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    });

    const routeIds = new Set();
    if (compact || (visible.ambulances && visible.incoming)) {
      mapItems.incoming.forEach(({ ambulance }) => {
        const ambulanceId = ambulance.docId || ambulance.id;
        const roadRoute = roadRoutes[ambulanceId];
        if (!Array.isArray(roadRoute?.path) || roadRoute.path.length < 2) return;
        const id = `route:${ambulanceId}`;
        routeIds.add(id);
        const positions = remainingRoadPath(roadRoute.path, ambulance);
        if (positions.length < 2) return;
        let route = routesRef.current.get(id);
        if (!route) {
          route = L.polyline(positions.map((point) => [point.lat, point.lng]), {
            color: '#dc2626',
            weight: 5,
            opacity: 0.9,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(map);
          routesRef.current.set(id, route);
        } else {
          route.setLatLngs(positions.map((point) => [point.lat, point.lng]));
        }
      });
    }
    routesRef.current.forEach((route, id) => {
      if (!routeIds.has(id)) {
        route.remove();
        routesRef.current.delete(id);
      }
    });
  }, [mapItems, roadRoutes, selectedHospital, visible, compact, onIncomingSelect]);

  const centerOnHospital = () => {
    if (mapRef.current && hasPoint(selectedHospital)) mapRef.current.setView([selectedHospital.lat, selectedHospital.lng], 14);
  };
  const hasIncoming = mapItems.incoming.length > 0;
  const routeUnavailable = hasIncoming && mapItems.incoming.some(({ ambulance }) => {
    const status = roadRoutes[ambulance.docId || ambulance.id]?.status;
    return status === 'unavailable';
  });
  const routeLoading = hasIncoming && mapItems.incoming.some(({ ambulance }) => (
    roadRoutes[ambulance.docId || ambulance.id]?.status === 'loading'
  ));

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
      {hasIncoming && (routeUnavailable || routeLoading) && (
        <p className={`rounded-lg px-3 py-2 text-xs ${routeUnavailable ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-600'}`} role="status">
          {routeUnavailable
            ? !MAPS_CONFIGURED
              ? 'Road routes are unavailable. Configure VITE_GOOGLE_MAPS_API_KEY to enable Google Directions; no straight-line route is shown.'
              : 'A road route is currently unavailable. The ambulance GPS marker remains live; no straight-line route is shown.'
            : 'Loading road route from Google Directions…'}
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
