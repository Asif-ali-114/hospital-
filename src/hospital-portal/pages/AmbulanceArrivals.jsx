import { useEffect, useMemo, useState } from 'react';
import { Phone, MapPin, CheckCircle2, Radio } from 'lucide-react';
import Card from '../../shared/components/Card';
import Button from '../../shared/components/Button';
import Badge from '../../shared/components/Badge';
import { Select } from '../../shared/components/Field';
import { Modal } from '../../shared/components/Modal';
import { Spinner, EmptyState, ErrorState } from '../../shared/components/States';
import MapView from '../../shared/components/MapView';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { useToast } from '../../shared/context/ToastContext';
import { useFleet } from '../../shared/hooks/useFleet';
import { dbUpdate, dbSubscribe } from '../../shared/data/db';
import { haversineKm } from '../../shared/utils/geo';
import { formatEta, getArrivalEta } from '../../shared/utils/eta';
import { timeAgo } from '../../shared/utils/format';

const STATUSES = ['available', 'assigned', 'en_route', 'at_patient', 'at_hospital', 'returning', 'completed', 'offline'];
const COLOR = { available: '#059669', assigned: '#2563eb', en_route: '#d97706', at_patient: '#ea580c', at_hospital: '#7c3aed', returning: '#64748b', completed: '#475569', offline: '#94a3b8' };

function getAmbulanceEtaLabel(ambulance, hospitalPoint) {
  const distance = hospitalPoint && !ambulance.locationStale
    && Number.isFinite(ambulance.lat) && Number.isFinite(ambulance.lng)
    ? haversineKm(ambulance, hospitalPoint)
    : null;
  const label = formatEta(getArrivalEta(ambulance.eta, ambulance.patient?.eta, distance));
  return label === 'Not provided' ? '—' : label;
}

export default function AmbulanceArrivals() {
  const { selectedHospitalId } = useSelectedHospital();
  const toast = useToast();
  const { loading, error: fleetError, fleet, mine } = useFleet(selectedHospitalId);
  const [hospital, setHospital] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [routeView, setRouteView] = useState(null);
  const [routeInfo, setRouteInfo] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => dbSubscribe('hospitals', (l, err) => { if (err) setLoadError(err); else setHospital(l.find((h) => [h.id, h.recordId, h.docId].includes(selectedHospitalId)) || null); }, selectedHospitalId), [selectedHospitalId]);

  const rows = showAll ? fleet : mine;
  const hospitalPoint = useMemo(
    () => Number.isFinite(hospital?.lat) && Number.isFinite(hospital?.lng) ? { lat: hospital.lat, lng: hospital.lng } : null,
    [hospital],
  );

  const markers = useMemo(() => [
    ...(hospitalPoint ? [{ id: 'hospital', ...hospitalPoint, label: 'H', color: '#dc2626', title: hospital?.name || 'Hospital' }] : []),
    ...rows.filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lng)).map((a) => ({
      id: a.id,
      lat: a.lat,
      lng: a.lng,
      label: 'A',
      color: a.locationStale ? '#6b7280' : COLOR[a.status] || '#2563eb',
      title: a.locationStale
        ? `${a.id} · Last seen ${a.lastSeenMinutes == null ? 'time unknown' : `${a.lastSeenMinutes} min ago`}`
        : `${a.id} · ${a.status.replace(/_/g, ' ')}`,
      ambulance: true,
      moving: true,
      heading: a.heading,
      updatedAt: a.lastUpdated,
    })),
  ], [rows, hospitalPoint, hospital?.name]);

  const setStatus = async (a, status) => {
    setBusyId(a.id);
    try {
      await dbUpdate('ambulances', a.id, { status, lastUpdated: new Date().toISOString() });
      toast.success(`${a.id} status updated to ${status.replace(/_/g, ' ')}.`);
    } catch {
      toast.error('Could not update ambulance status.');
    } finally {
      setBusyId(null);
    }
  };

  const openRoute = (a) => { setRouteInfo(null); setRouteView(a); };
  const routeAmb = routeView ? fleet.find((a) => a.id === routeView.id) || routeView : null; // stays live while modal is open
  const canRoute = routeAmb?.live && !routeAmb.locationStale
    && Number.isFinite(routeAmb.lat) && hospitalPoint;

  if (loadError || fleetError) return <ErrorState message={`Could not load ambulance fleet: ${(loadError || fleetError).message}`} onRetry={() => window.location.reload()} />;
  if (loading) return <Spinner label="Loading ambulance fleet…" />;

  return (
    <div className="space-y-4">
      <MapView markers={markers} height={320} />

      <div className="flex items-center justify-between">
        <p className="text-sm text-lifeline-sub">
          {showAll ? 'Showing the entire fleet' : 'Showing ambulances assigned to this hospital or carrying its patients'} · {rows.length}
        </p>
        <Button size="sm" variant="outline" onClick={() => setShowAll((v) => !v)}>{showAll ? 'This hospital only' : 'Show entire fleet'}</Button>
      </div>

      <Card padded={false}>
        {rows.length === 0 ? (
          <EmptyState title="No ambulances for this hospital" description="Ambulances appear here when assigned to this hospital or transporting one of its patients." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-bold uppercase tracking-wide text-lifeline-sub border-b border-lifeline-border">
                  <th className="px-5 py-3">Ambulance</th>
                  <th className="px-5 py-3">Driver</th>
                  <th className="px-5 py-3">Patient</th>
                  <th className="px-5 py-3">Priority</th>
                  <th className="px-5 py-3">ETA</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-lifeline-border">
                {rows.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3.5 font-semibold">
                      {a.id}
                      {a.live && <span title={`Live GPS · ${timeAgo(a.lastUpdated)}`} className="ml-2 inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-600"><Radio size={11} /> LIVE</span>}
                      {a.locationStale && <span className="ml-2 text-[10px] font-bold text-slate-500">Last seen {a.lastSeenMinutes == null ? 'time unknown' : `${a.lastSeenMinutes} min ago`}</span>}
                    </td>
                    <td className="px-5 py-3.5">{a.driverName}</td>
                    <td className="px-5 py-3.5">{a.patient ? a.patient.name : <span className="text-lifeline-sub">Unassigned</span>}</td>
                    <td className="px-5 py-3.5">{a.patient ? <Badge value={a.patient.severity} /> : '—'}</td>
                    <td className="px-5 py-3.5">{getAmbulanceEtaLabel(a, hospitalPoint)}</td>
                    <td className="px-5 py-3.5">
                      <Select value={a.status} onChange={(e) => setStatus(a, e.target.value)} disabled={busyId === a.id} className="!py-1 !text-xs w-36">
                        {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
                      </Select>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex justify-end gap-1.5 flex-wrap">
                        {a.status === 'en_route' && (
                          <Button size="sm" variant="success" icon={CheckCircle2} onClick={() => setStatus(a, 'at_hospital')} loading={busyId === a.id}>Accept</Button>
                        )}
                        {a.driverPhone && (
                          <a href={`tel:${a.driverPhone.replace(/\s+/g, '')}`}>
                            <Button size="sm" variant="outline" icon={Phone}>Contact</Button>
                          </a>
                        )}
                        <Button size="sm" variant="outline" icon={MapPin} onClick={() => openRoute(a)}>Route</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={!!routeView} onClose={() => setRouteView(null)} size="lg" title={`Live Route — ${routeView?.id}`} footer={<Button variant="outline" onClick={() => setRouteView(null)}>Close</Button>}>
        {routeAmb && (
          <div className="space-y-3">
            {!canRoute && (
              <p className="text-sm text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                {hospitalPoint
                  ? routeAmb.locationStale
                    ? `Last seen ${routeAmb.lastSeenMinutes == null ? 'time unknown' : `${routeAmb.lastSeenMinutes} min ago`}.`
                    : 'No live GPS from this ambulance yet.'
                  : 'This hospital has no lat/lng saved, so a route cannot be drawn.'} Last known area: {routeAmb.currentLocation || '—'}.
              </p>
            )}
            <MapView
              height={340}
              markers={[
                ...(Number.isFinite(routeAmb.lat) ? [{
                  id: routeAmb.id,
                  lat: routeAmb.lat,
                  lng: routeAmb.lng,
                  label: 'A',
                  color: routeAmb.locationStale ? '#6b7280' : '#d97706',
                  title: routeAmb.locationStale
                    ? `Last seen ${routeAmb.lastSeenMinutes == null ? 'time unknown' : `${routeAmb.lastSeenMinutes} min ago`}`
                    : routeAmb.id,
                  ambulance: true,
                  moving: true,
                  heading: routeAmb.heading,
                  updatedAt: routeAmb.lastUpdated,
                }] : []),
                ...(hospitalPoint ? [{ id: 'hospital', ...hospitalPoint, label: 'H', color: '#dc2626', title: hospital?.name }] : []),
              ]}
              route={canRoute ? { origin: { lat: routeAmb.lat, lng: routeAmb.lng }, destination: hospitalPoint } : null}
              onRoute={setRouteInfo}
            />
            {routeInfo && (
              <p className="text-sm font-semibold">Driving ETA to hospital: <span className="text-lifeline-red">{routeInfo.durationText}</span> · {routeInfo.distanceText}</p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
