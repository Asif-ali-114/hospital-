import { useEffect, useRef, useState } from 'react';
import { MapPin, ExternalLink } from 'lucide-react';
import { loadGoogleMaps, MAPS_CONFIGURED, mapsPointLink, mapsDirectionsLink } from '../utils/maps';

// markers: [{ id, lat, lng, label, color, title }]  circles: [{ lat, lng, radius, color }]
// route: { origin: {lat,lng}, destination: {lat,lng} }  onRoute({ distanceText, durationText, durationSec })
export default function MapView({ markers = [], circles = [], route = null, onRoute, height = 360 }) {
  const el = useRef(null);
  const map = useRef(null);
  const overlays = useRef([]);
  const renderer = useRef(null);
  const [state, setState] = useState(MAPS_CONFIGURED ? 'loading' : 'no-key');
  const latest = useRef({});
  latest.current = { markers, circles, route, onRoute };
  const dataKey = JSON.stringify([markers, circles]);
  const routeKey = route?.origin && route?.destination ? `${route.origin.lat},${route.origin.lng}>${route.destination.lat},${route.destination.lng}` : '';

  useEffect(() => {
    if (!MAPS_CONFIGURED) return undefined;
    let cancelled = false;
    loadGoogleMaps()
      .then((maps) => {
        if (cancelled || !el.current) return;
        map.current = new maps.Map(el.current, { center: { lat: 30.3753, lng: 69.3451 }, zoom: 5, mapTypeControl: false, streetViewControl: false });
        setState('ready');
      })
      .catch(() => !cancelled && setState('error'));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (state !== 'ready') return;
    const { markers, circles, route } = latest.current;
    const maps = window.google.maps;
    overlays.current.forEach((o) => o.setMap(null));
    overlays.current = [];
    const bounds = new maps.LatLngBounds();
    markers.filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng)).forEach((m) => {
      const mk = new maps.Marker({
        map: map.current,
        position: { lat: m.lat, lng: m.lng },
        title: m.title || m.label,
        label: m.label ? { text: String(m.label).slice(0, 3), color: '#fff', fontSize: '11px', fontWeight: '700' } : undefined,
        icon: { path: maps.SymbolPath.CIRCLE, scale: 13, fillColor: m.color || '#dc2626', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
      });
      overlays.current.push(mk);
      bounds.extend(mk.getPosition());
    });
    circles.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lng)).forEach((c) => {
      const ci = new maps.Circle({ map: map.current, center: { lat: c.lat, lng: c.lng }, radius: c.radius, fillColor: c.color || '#dc2626', fillOpacity: 0.18, strokeColor: c.color || '#dc2626', strokeWeight: 1 });
      overlays.current.push(ci);
      bounds.extend(ci.getCenter());
    });
    if (!bounds.isEmpty() && !route) {
      map.current.fitBounds(bounds, 48);
      if (markers.length + circles.length === 1) map.current.setZoom(14);
    }
  }, [state, dataKey, routeKey]);

  useEffect(() => {
    if (state !== 'ready') return;
    const { route } = latest.current;
    const maps = window.google.maps;
    if (renderer.current) { renderer.current.setMap(null); renderer.current = null; }
    if (!route?.origin || !route?.destination) return;
    renderer.current = new maps.DirectionsRenderer({ map: map.current, suppressMarkers: true, polylineOptions: { strokeColor: '#dc2626', strokeWeight: 5 } });
    new maps.DirectionsService().route(
      { origin: route.origin, destination: route.destination, travelMode: maps.TravelMode.DRIVING },
      (res, status) => {
        if (status !== 'OK' || !renderer.current) return;
        renderer.current.setDirections(res);
        const leg = res.routes[0]?.legs[0];
        if (leg && latest.current.onRoute) latest.current.onRoute({ distanceText: leg.distance.text, durationText: leg.duration.text, durationSec: leg.duration.value });
      },
    );
  }, [state, routeKey]);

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
            Open route in Google Maps <ExternalLink size={13} />
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="relative rounded-xl overflow-hidden border border-lifeline-border" style={{ height }}>
      <div ref={el} className="w-full h-full" />
      {state === 'loading' && <div className="absolute inset-0 flex items-center justify-center bg-slate-50 text-sm text-lifeline-sub">Loading map…</div>}
    </div>
  );
}
