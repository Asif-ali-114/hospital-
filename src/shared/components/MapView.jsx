import { useEffect, useRef, useState } from 'react';
import { MapPin, ExternalLink } from 'lucide-react';
import { haversineKm, interpolatePoint } from '../utils/geo';
import { loadGoogleMaps, MAPS_CONFIGURED, mapsPointLink, mapsDirectionsLink } from '../utils/maps';

const ROUTE_REFRESH_DISTANCE_KM = 0.35;
const ROUTE_REFRESH_INTERVAL_MS = 15000;

function markerIcon(m, maps) {
  const fillColor = m.color || '#dc2626';
  if (m.ambulance) {
    return {
      path: maps.SymbolPath.FORWARD_CLOSED_ARROW,
      scale: 6,
      rotation: Number(m.heading) || 0,
      fillColor,
      fillOpacity: 1,
      strokeColor: '#fff',
      strokeWeight: 2,
    };
  }
  return {
    path: maps.SymbolPath.CIRCLE,
    scale: 13,
    fillColor,
    fillOpacity: 1,
    strokeColor: '#fff',
    strokeWeight: 2,
  };
}

function stopAnimation(entry) {
  if (entry.frameId != null) {
    cancelAnimationFrame(entry.frameId);
    entry.frameId = null;
  }
}

function animateMarker(entry, target, duration) {
  stopAnimation(entry);
  const current = entry.marker.getPosition()?.toJSON();
  if (!current) {
    entry.marker.setPosition(target);
    return;
  }
  const start = { lat: current.lat, lng: current.lng };
  const startedAt = performance.now();
  const frame = (now) => {
    const progress = Math.min(1, (now - startedAt) / duration);
    const eased = progress * progress * (3 - 2 * progress);
    entry.marker.setPosition(interpolatePoint(start, target, eased));
    if (progress < 1) entry.frameId = requestAnimationFrame(frame);
    else {
      entry.frameId = null;
      entry.marker.setPosition(target);
    }
  };
  entry.frameId = requestAnimationFrame(frame);
}

function timestampMillis(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export default function MapView({ markers = [], circles = [], route = null, onRoute, height = 360 }) {
  const el = useRef(null);
  const map = useRef(null);
  const markersRef = useRef(new Map());
  const circlesRef = useRef(new Map());
  const renderer = useRef(null);
  const routeRequest = useRef(null);
  const fitted = useRef(false);
  const [state, setState] = useState(MAPS_CONFIGURED ? 'loading' : 'no-key');
  const [routeStatus, setRouteStatus] = useState('');
  const dataKey = JSON.stringify([markers, circles]);
  const routeKey = route?.origin && route?.destination
    ? `${route.origin.lat},${route.origin.lng}>${route.destination.lat},${route.destination.lng}`
    : '';

  useEffect(() => {
    if (!MAPS_CONFIGURED) return undefined;
    let cancelled = false;
    const markerEntries = markersRef.current;
    const circleEntries = circlesRef.current;
    const directionsRenderer = renderer;
    loadGoogleMaps()
      .then((maps) => {
        if (cancelled || !el.current) return;
        map.current = new maps.Map(el.current, {
          center: { lat: 30.3753, lng: 69.3451 },
          zoom: 5,
          mapTypeControl: false,
          streetViewControl: false,
        });
        setState('ready');
      })
      .catch(() => !cancelled && setState('error'));
    return () => {
      cancelled = true;
      markerEntries.forEach((entry) => {
        stopAnimation(entry);
        entry.marker.setMap(null);
      });
      circleEntries.forEach((circle) => circle.setMap(null));
      directionsRenderer.current?.setMap(null);
      markerEntries.clear();
      circleEntries.clear();
      routeRequest.current = null;
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (state !== 'ready') return;
    const maps = window.google.maps;
    const wantedMarkers = new Set();
    const wantedCircles = new Set();
    const bounds = new maps.LatLngBounds();

    markers.filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng)).forEach((m) => {
      const id = String(m.id);
      wantedMarkers.add(id);
      const position = { lat: m.lat, lng: m.lng };
      const icon = markerIcon(m, maps);
      const iconKey = JSON.stringify(icon);
      const title = m.title || m.label || '';
      const label = m.label ? { text: String(m.label).slice(0, 3), color: '#fff', fontSize: '11px', fontWeight: '700' } : undefined;
      const labelKey = JSON.stringify(label);
      let entry = markersRef.current.get(id);
      if (!entry) {
        const marker = new maps.Marker({
          map: map.current,
          position,
          title,
          label,
          icon,
        });
        entry = {
          marker,
          point: position,
          frameId: null,
          gpsTimestamp: timestampMillis(m.updatedAt),
          iconKey,
          labelKey,
          title,
        };
        markersRef.current.set(id, entry);
      } else {
        const timestamp = timestampMillis(m.updatedAt);
        if (entry.point.lat !== position.lat || entry.point.lng !== position.lng) {
          if (m.moving) {
            const interval = timestamp && entry.gpsTimestamp && timestamp > entry.gpsTimestamp
              ? timestamp - entry.gpsTimestamp
              : 5000;
            animateMarker(entry, position, Math.max(1000, Math.min(interval, 8000)));
          } else {
            stopAnimation(entry);
            entry.marker.setPosition(position);
          }
          entry.point = position;
        }
        if (timestamp) entry.gpsTimestamp = timestamp;
        const options = {};
        if (entry.title !== title) {
          options.title = title;
          entry.title = title;
        }
        if (entry.labelKey !== labelKey) {
          options.label = label;
          entry.labelKey = labelKey;
        }
        if (entry.iconKey !== iconKey) {
          options.icon = icon;
          entry.iconKey = iconKey;
        }
        if (Object.keys(options).length) entry.marker.setOptions(options);
      }
      bounds.extend(position);
    });

    circles.forEach((c, index) => {
      if (!Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return;
      const id = String(c.id ?? index);
      wantedCircles.add(id);
      const center = { lat: c.lat, lng: c.lng };
      let circle = circlesRef.current.get(id);
      if (!circle) {
        circle = new maps.Circle({
          map: map.current,
          center,
          radius: c.radius,
          fillColor: c.color || '#dc2626',
          fillOpacity: 0.18,
          strokeColor: c.color || '#dc2626',
          strokeWeight: 1,
        });
        circlesRef.current.set(id, circle);
      } else {
        circle.setOptions({
          center,
          radius: c.radius,
          fillColor: c.color || '#dc2626',
          strokeColor: c.color || '#dc2626',
        });
      }
      bounds.extend(center);
    });

    markersRef.current.forEach((entry, id) => {
      if (!wantedMarkers.has(id)) {
        stopAnimation(entry);
        entry.marker.setMap(null);
        markersRef.current.delete(id);
      }
    });
    circlesRef.current.forEach((circle, id) => {
      if (!wantedCircles.has(id)) {
        circle.setMap(null);
        circlesRef.current.delete(id);
      }
    });

    if (!fitted.current && !bounds.isEmpty()) {
      map.current.fitBounds(bounds, 48);
      if (markers.length + circles.length === 1) map.current.setZoom(14);
      fitted.current = true;
    }
  }, [state, dataKey, markers, circles]);

  useEffect(() => {
    if (state !== 'ready') return;
    if (!route?.origin || !route?.destination) {
      renderer.current?.setMap(null);
      renderer.current = null;
      routeRequest.current = null;
      return;
    }

    const now = Date.now();
    const previous = routeRequest.current;
    const movedEnough = !previous || haversineKm(previous.origin, route.origin) >= ROUTE_REFRESH_DISTANCE_KM;
    const destinationChanged = previous
      && haversineKm(previous.destination, route.destination) >= 0.02;
    if (previous?.inFlight) return;
    if (previous && !destinationChanged && (
      !movedEnough || now - previous.requestedAt < ROUTE_REFRESH_INTERVAL_MS
    )) return;

    const sequence = (previous?.sequence || 0) + 1;
    routeRequest.current = {
      origin: route.origin,
      destination: route.destination,
      requestedAt: now,
      sequence,
      inFlight: true,
    };
    new window.google.maps.DirectionsService().route(
      { origin: route.origin, destination: route.destination, travelMode: window.google.maps.TravelMode.DRIVING },
      (result, status) => {
        if (routeRequest.current?.sequence !== sequence) return;
        routeRequest.current.inFlight = false;
        if (status !== 'OK') {
          renderer.current?.setMap(null);
          renderer.current = null;
          setRouteStatus('unavailable');
          return;
        }
        if (!renderer.current) {
          renderer.current = new window.google.maps.DirectionsRenderer({
            map: map.current,
            suppressMarkers: true,
            polylineOptions: { strokeColor: '#dc2626', strokeWeight: 5 },
          });
        }
        renderer.current.setDirections(result);
        const leg = result.routes[0]?.legs[0];
        if (leg && onRoute) onRoute({
          distanceText: leg.distance.text,
          durationText: leg.duration.text,
          durationSec: leg.duration.value,
        });
        setRouteStatus('ready');
      },
    );
  }, [state, routeKey, route, onRoute]);

  if (state !== 'ready' && state !== 'loading') {
    const pts = markers.filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng));
    return (
      <div className="rounded-xl border border-lifeline-border bg-slate-50 p-5 text-sm" style={{ minHeight: 120 }}>
        <p className="text-lifeline-sub mb-3">
          {state === 'no-key'
            ? 'Interactive map is off. Set VITE_GOOGLE_MAPS_API_KEY to enable it. Locations still open in Google Maps:'
            : 'Google Maps could not load. Locations still open in Google Maps:'}
        </p>
        {pts.length === 0 && <p className="text-lifeline-sub">No GPS coordinates available yet.</p>}
        <ul className="space-y-1.5">
          {pts.map((m) => (
            <li key={m.id} className="flex items-center gap-2">
              <MapPin size={14} className="text-lifeline-red shrink-0" />
              <a className="font-medium hover:underline" href={mapsPointLink(m.lat, m.lng)} target="_blank" rel="noreferrer">{m.title || m.label || m.id}</a>
              <ExternalLink size={12} className="text-lifeline-sub" />
            </li>
          ))}
        </ul>
        {route?.origin && route?.destination && (
          <a className="inline-flex items-center gap-1 mt-3 font-semibold text-lifeline-red hover:underline" href={mapsDirectionsLink(route.origin, route.destination)} target="_blank" rel="noreferrer">
            Open road route in Google Maps <ExternalLink size={13} />
          </a>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="relative overflow-hidden rounded-xl border border-lifeline-border" style={{ height }}>
        <div ref={el} className="w-full h-full" />
        {state === 'loading' && <div className="absolute inset-0 flex items-center justify-center bg-slate-50 text-sm text-lifeline-sub">Loading map…</div>}
      </div>
      {route && routeStatus === 'unavailable' && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">Road route unavailable. No straight-line route is shown.</p>}
    </div>
  );
}
