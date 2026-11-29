import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import { LocateFixed } from 'lucide-react';
import Button from '../../shared/components/Button';
import { haversineKm } from '../../shared/utils/geo';
import { formatEta, getArrivalEta } from '../../shared/utils/eta';
import { severityLabel } from '../../shared/utils/severity';
import './LiveHospitalMap.css';

L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

const DEFAULT_RADIUS_KM = 10;
const MAX_AMBULANCES = 30;
const UPDATE_INTERVAL_MS = 10000;
const STALE_MARKER_COLOR = '#6b7280';
const AMBULANCE_COLORS = {
  available: '#059669',
  assigned: '#2563eb',
  en_route: '#d97706',
  at_hospital: '#7c3aed',
  returning: '#64748b',
  offline: '#94a3b8',
};

function hasPoint(value) {
  return Number.isFinite(value?.lat) && Number.isFinite(value?.lng);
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
  return String(status || 'Not provided').replace(/_/g, ' ');
}

function makeIcon(kind, color, pulse = false) {
  const symbol = kind === 'hospital' ? 'H' : 'A';
  return L.divIcon({
    className: '',
    html: `<span class="lifeline-map-marker${pulse ? ' lifeline-map-marker-pulse' : ''}" style="--marker-color:${color}">${symbol}</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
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
  const timerRef = useRef(null);
  const lastFleetUpdateRef = useRef(0);
  const latestFleetRef = useRef(ambulances);
  const [radiusKm, setRadiusKm] = useState(DEFAULT_RADIUS_KM);
  const [visible, setVisible] = useState({ hospitals: true, ambulances: true, incoming: true });
  const [renderedAmbulances, setRenderedAmbulances] = useState(ambulances);

  useEffect(() => {
    latestFleetRef.current = ambulances;
  }, [ambulances]);

  useEffect(() => {
    const elapsed = Date.now() - lastFleetUpdateRef.current;
    const delay = Math.max(0, UPDATE_INTERVAL_MS - elapsed);
    if (timerRef.current) return undefined;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      lastFleetUpdateRef.current = Date.now();
      setRenderedAmbulances(latestFleetRef.current);
    }, delay);
    return undefined;
  }, [ambulances]);

  useEffect(() => () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
  }, []);

  useEffect(() => {
    if (!elementRef.current || mapRef.current) return undefined;
    const map = L.map(elementRef.current, { center: [0, 0], zoom: 2 });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    mapRef.current = map;
    const markers = markersRef.current;
    const routes = routesRef.current;
    const resize = setTimeout(() => map.invalidateSize(), 0);
    return () => {
      clearTimeout(resize);
      if (timerRef.current) clearTimeout(timerRef.current);
      markers.forEach((entry) => entry.marker.remove());
      routes.forEach((route) => route.remove());
      markers.clear();
      routes.clear();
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
    if (!hasPoint(selectedHospital)) return [];
    const center = { lat: selectedHospital.lat, lng: selectedHospital.lng };
    const otherHospitals = hospitals
      .filter((hospital) => hospital.docId !== selectedHospital.docId && hasPoint(hospital))
      .map((hospital) => ({ hospital, distance: haversineKm(center, hospital) }))
      .filter((item) => item.distance <= radiusKm);
    const nearbyAmbulances = renderedAmbulances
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
  }, [selectedHospital, hospitals, renderedAmbulances, radiusKm, compact]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapItems.center) return;
    const wanted = new Set();
    const upsert = (id, point, icon, popupLines, clickHandler) => {
      wanted.add(id);
      let entry = markersRef.current.get(id);
      if (!entry) {
        const marker = L.marker([point.lat, point.lng], { icon }).addTo(map);
        entry = { marker, point: null, iconKey: null, popupKey: null, tooltipKey: null };
        markersRef.current.set(id, entry);
      }
      if (!entry.point || entry.point.lat !== point.lat || entry.point.lng !== point.lng) {
        entry.marker.setLatLng([point.lat, point.lng]);
        entry.point = point;
      }
      const popupKey = JSON.stringify(popupLines);
      if (entry.popupKey !== popupKey) {
        entry.marker.unbindPopup();
        entry.marker.bindPopup(safePopup(popupLines));
        if (clickHandler) entry.marker.off('click').on('click', clickHandler);
        entry.popupKey = popupKey;
      }
      if (entry.iconKey !== icon.options.html) {
        entry.marker.setIcon(icon);
        entry.iconKey = icon.options.html;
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
      mapItems.nearbyAmbulances.forEach(({ ambulance, distance }) => {
        const isIncoming = mapItems.incoming.some((item) => item.ambulance.id === ambulance.id);
        if (isIncoming && !visible.incoming && !compact) return;
        const eta = getArrivalEta(
          ambulance.eta,
          ambulance.patient?.eta,
          ambulance.locationStale ? null : distance,
        );
        const lastSeen = ambulance.locationStale
          ? ambulance.lastSeenMinutes == null ? 'Last seen time unknown' : `Last seen ${ambulance.lastSeenMinutes} min ago`
          : null;
        const markerId = `ambulance:${ambulance.id}`;
        upsert(markerId, ambulance, makeIcon(
          'ambulance',
          ambulance.locationStale ? STALE_MARKER_COLOR : isIncoming ? '#dc2626' : statusColor(ambulance.status),
          isIncoming,
        ), [
          ['Ambulance', ambulance.id],
          ['Status', lastSeen || statusLabel(ambulance.status)],
          ['Distance', `${distance.toFixed(1)} km`],
          ['ETA', formatEta(eta)],
          ...(ambulance.patient ? [['Severity', severityLabel(ambulance.patient.severityProvided ? ambulance.patient.severity : null)]] : []),
          ...(ambulance.patient ? [['Patient', ambulance.patient.name || ambulance.patient.id]] : []),
        ], isIncoming && onIncomingSelect ? () => onIncomingSelect(ambulance.patient, ambulance) : null);
        const entry = markersRef.current.get(markerId);
        const tooltip = lastSeen;
        if (entry && entry.tooltipKey !== tooltip) {
          entry.marker.unbindTooltip();
          if (tooltip) entry.marker.bindTooltip(tooltip, { permanent: true, direction: 'top' });
          entry.tooltipKey = tooltip;
        }
      });
    }

    markersRef.current.forEach((entry, id) => {
      if (!wanted.has(id)) {
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    });

    const routeIds = new Set();
    if (compact || (visible.ambulances && visible.incoming)) {
      mapItems.incoming.forEach(({ ambulance }) => {
        const id = `route:${ambulance.id}`;
        routeIds.add(id);
        const positions = [[ambulance.lat, ambulance.lng], [mapItems.center.lat, mapItems.center.lng]];
        let route = routesRef.current.get(id);
        if (!route) {
          route = L.polyline(positions, { color: '#dc2626', weight: 4, opacity: 0.8, dashArray: '7 7' }).addTo(map);
          routesRef.current.set(id, route);
        } else {
          route.setLatLngs(positions);
        }
      });
    }
    routesRef.current.forEach((route, id) => {
      if (!routeIds.has(id)) {
        route.remove();
        routesRef.current.delete(id);
      }
    });
  }, [mapItems, selectedHospital, visible, compact, onIncomingSelect]);

  const centerOnHospital = () => {
    if (mapRef.current && hasPoint(selectedHospital)) mapRef.current.setView([selectedHospital.lat, selectedHospital.lng], 14);
  };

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
