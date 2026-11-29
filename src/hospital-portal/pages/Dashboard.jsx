import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BedDouble, HeartPulse, Ambulance, Users, AlertTriangle, Activity, ClipboardList, Droplet, Wind, TrendingUp } from 'lucide-react';
import Card from '../../shared/components/Card';
import StatCard from '../../shared/components/StatCard';
import Badge from '../../shared/components/Badge';
import { Spinner, EmptyState, ErrorState } from '../../shared/components/States';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { useToast } from '../../shared/context/ToastContext';
import { dbSubscribe } from '../../shared/data/db';
import { useFleet } from '../../shared/hooks/useFleet';
import { getDistanceEta, formatEta } from '../../shared/utils/eta';
import { timeAgo } from '../../shared/utils/format';
import { normalizeSeverity, severityLabel, severityRank } from '../../shared/utils/severity';
import { forecastDemand } from '../../shared/utils/analytics';
import { getBloodStatus } from '../../shared/data/bloodGroups';
import IncomingPatientModal from '../components/IncomingPatientModal';
import Button from '../../shared/components/Button';

const LiveHospitalMap = lazy(() => import('../components/LiveHospitalMap'));

const RISK_STYLE = {
  high: 'bg-red-50 border-lifeline-red text-lifeline-red',
  medium: 'bg-amber-50 border-amber-400 text-amber-700',
  low: 'bg-emerald-50 border-emerald-300 text-emerald-700',
};

export default function HospitalDashboard() {
  const { selectedHospitalId, hospitals } = useSelectedHospital();
  const toast = useToast();
  const [hospital, setHospital] = useState(undefined);
  const [blood, setBlood] = useState(null);
  const [hospitalError, setHospitalError] = useState(null);
  const [bloodError, setBloodError] = useState(null);
  const { loading: fleetLoading, error: fleetError, fleet, mine, patients } = useFleet(selectedHospitalId);
  const [activeIncoming, setActiveIncoming] = useState(null);
  const [newCriticalIds, setNewCriticalIds] = useState([]);
  const seenCriticalRef = useRef(new Set());
  const highlightTimersRef = useRef(new Map());

  useEffect(() => {
    const hospitalUnsubscribe = dbSubscribe('hospitals', (list, err) => {
      if (err) setHospitalError(err);
      else {
        setHospitalError(null);
        setHospital(list?.find((item) => [item.docId, item.id, item.recordId].includes(selectedHospitalId)) || null);
      }
    }, selectedHospitalId);
    const bloodUnsubscribe = dbSubscribe('blood_inventory', (list, err) => {
      if (err) setBloodError(err);
      else {
        setBloodError(null);
        setBlood(list || []);
      }
    }, selectedHospitalId);
    return () => {
      hospitalUnsubscribe();
      bloodUnsubscribe();
    };
  }, [selectedHospitalId]);

  const forecast = useMemo(() => (hospital ? forecastDemand(patients, hospital) : null), [patients, hospital]);
  const incoming = useMemo(() => patients
    .filter((patient) => {
      const ambulance = fleet.find((item) => item.patient?.id === patient.id);
      return Boolean(ambulance && (
        (patient.statusProvided && ['incoming', 'arrived'].includes(patient.status))
        || ['assigned', 'en_route'].includes(ambulance?.status)
      ));
    })
    .sort((a, b) => {
      const severityA = severityRank(a.severityProvided ? a.severity : null);
      const severityB = severityRank(b.severityProvided ? b.severity : null);
      return severityA - severityB || new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    }), [patients, fleet]);
  const incomingAmbulance = useCallback((patient) => {
    if (!patient) return null;
    return fleet.find((ambulance) => (
      ambulance.patient?.id === patient.id
      || [ambulance.id, ambulance.docId, ambulance.registrationNumber].includes(patient.ambulanceId)
    )) || null;
  }, [fleet]);
  const firstIncomingAmbulance = incoming.length ? incomingAmbulance(incoming[0]) : null;
  const firstIncomingEta = incoming.length
    ? getDistanceEta(
      incoming[0].eta,
      firstIncomingAmbulance?.eta,
      firstIncomingAmbulance?.locationStale ? null : firstIncomingAmbulance,
      hospital,
    )
    : null;
  const openIncoming = useCallback((patient, ambulance = incomingAmbulance(patient)) => {
    if (patient) setActiveIncoming({ patient, ambulance });
  }, [incomingAmbulance]);

  useEffect(() => {
    const storageKey = `lifeline_seen_critical:${selectedHospitalId}`;
    const timers = highlightTimersRef.current;
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
      seenCriticalRef.current = new Set(stored);
    } catch {
      seenCriticalRef.current = new Set();
    }
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, [selectedHospitalId]);

  useEffect(() => {
    if (!selectedHospitalId) return;
    const newlyArrived = incoming.filter((patient) =>
      normalizeSeverity(patient.severityProvided ? patient.severity : null) === 'critical'
      && !seenCriticalRef.current.has(patient.id),
    );
    if (!newlyArrived.length) return;
    newlyArrived.forEach((patient) => seenCriticalRef.current.add(patient.id));
    setNewCriticalIds((current) => [...new Set([...current, ...newlyArrived.map((patient) => patient.id)])]);
    newlyArrived.forEach((patient) => {
      const name = patient.name && patient.name !== 'Unknown patient' ? patient.name : patient.id;
      toast.info(`Critical incoming patient: ${name}`, {
        label: 'View',
        duration: 8000,
        onClick: () => openIncoming(patient),
      });
      const timer = setTimeout(() => {
        setNewCriticalIds((current) => current.filter((id) => id !== patient.id));
        highlightTimersRef.current.delete(patient.id);
      }, 2500);
      highlightTimersRef.current.set(patient.id, timer);
    });
    try {
      sessionStorage.setItem(`lifeline_seen_critical:${selectedHospitalId}`, JSON.stringify([...seenCriticalRef.current]));
    } catch {
      // The visual alert still works when browser storage is unavailable.
    }
  }, [incoming, openIncoming, selectedHospitalId, toast]);
  const activePatient = activeIncoming
    ? patients.find((patient) => patient.id === activeIncoming.patient.id) || activeIncoming.patient
    : null;
  const activeAmbulance = activePatient ? incomingAmbulance(activePatient) || activeIncoming?.ambulance : null;

  const loadError = hospitalError || bloodError || fleetError;
  if (loadError) return <ErrorState message={loadError.message} onRetry={() => window.location.reload()} />;
  if (hospital === undefined || blood === null || fleetLoading) return <Spinner label="Loading dashboard…" />;

  const critical = patients.filter((p) =>
    normalizeSeverity(p.severityProvided ? p.severity : null) === 'critical'
    && !['discharged', 'cancelled'].includes(p.status),
  );
  const activeAmbulances = mine.filter((a) => ['assigned', 'en_route', 'at_hospital'].includes(a.status));
  const occupied = (hospital?.totalBeds || 0) - (hospital?.availableBeds || 0);
  const totalBloodUnits = blood.reduce((sum, b) => sum + (b.units || 0), 0);
  const criticalBloodGroups = blood.filter((b) => getBloodStatus(b.units) === 'critical');

  return (
    <div className="space-y-6">
      {incoming.length > 0 && (
        <Card className={incoming.some((patient) => newCriticalIds.includes(patient.id)) ? 'border-red-300 bg-red-50 lifeline-critical-arrival' : 'border-amber-200 bg-amber-50'}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="font-bold text-lifeline-ink">Incoming patient alert · {incoming.length} patient{incoming.length === 1 ? '' : 's'}</p>
              <p className="mt-1 truncate text-sm text-lifeline-sub">
                {incoming[0].name && incoming[0].name !== 'Unknown patient' ? incoming[0].name : incoming[0].id} · {severityLabel(incoming[0].severityProvided ? incoming[0].severity : null)} · ETA {formatEta(firstIncomingEta)}
              </p>
            </div>
            <Button size="sm" variant="danger" onClick={() => openIncoming(incoming[0])}>View incoming patient</Button>
          </div>
        </Card>
      )}

      <Card>
        <div className="mb-4">
          <h3 className="font-bold text-lg">Live hospital map</h3>
          <p className="mt-1 text-sm text-lifeline-sub">OpenStreetMap locations and shared live ambulance GPS, limited to the nearest 30 vehicles.</p>
        </div>
        <Suspense fallback={<div className="flex h-[420px] items-center justify-center rounded-xl border border-lifeline-border text-sm text-lifeline-sub">Loading map…</div>}>
          <LiveHospitalMap
            selectedHospital={hospital}
            hospitals={hospitals.map((item) => item.docId === hospital?.docId ? hospital : item)}
            ambulances={fleet}
            onIncomingSelect={openIncoming}
          />
        </Suspense>
      </Card>

      {forecast && (
        <div className={`rounded-2xl border px-5 py-4 flex items-start gap-3 ${RISK_STYLE[forecast.risk]}`}>
          <TrendingUp size={20} className="mt-0.5 shrink-0" />
          <div className="text-sm">
            <p className="font-bold">
              Demand forecast (next {forecast.horizonHours}h): {forecast.risk === 'high' ? 'shortage risk HIGH' : forecast.risk === 'medium' ? 'shortage risk moderate' : 'capacity looks sufficient'}
            </p>
            <p className="opacity-90 mt-0.5">
              ≈{forecast.expected.toFixed(1)} arrivals expected · bed risk {forecast.bedRisk} · ICU risk {forecast.icuRisk}
              {forecast.peakHour != null && ` · busiest hour of day ${String(forecast.peakHour).padStart(2, '0')}:00`}
              {!forecast.enoughData && ' · (limited history — low confidence)'}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard icon={BedDouble} label="Total Beds" value={hospital?.totalBeds ?? '—'} tone="blue" />
        <StatCard icon={BedDouble} label="Available Beds" value={hospital?.availableBeds ?? '—'} tone="emerald" />
        <StatCard icon={BedDouble} label="Occupied Beds" value={occupied} tone="amber" />
        <StatCard icon={HeartPulse} label="ICU Beds (Avail.)" value={`${hospital?.availableIcuBeds ?? 0} / ${hospital?.icuBeds ?? 0}`} tone="red" />
        <StatCard icon={Wind} label="Ventilators (Avail.)" value={`${hospital?.availableVentilators ?? 0} / ${hospital?.totalVentilators ?? 0}`} tone="blue" />
        <StatCard icon={Users} label="Incoming Patients" value={incoming.length} tone="blue" />
        <StatCard icon={Ambulance} label="Active Ambulances" value={activeAmbulances.length} tone="amber" />
        <StatCard icon={AlertTriangle} label="Critical Patients" value={critical.length} alert={critical.length > 0} />
        <StatCard icon={Activity} label="ED Capacity" value={hospital?.edInfo ? 'Operational' : '—'} tone="emerald" />
        <StatCard icon={Droplet} label="Blood Units in Stock" value={totalBloodUnits} tone="red" />
        <StatCard icon={Droplet} label="Blood Groups Critical" value={criticalBloodGroups.length} alert={criticalBloodGroups.length > 0} />
      </div>

      <Card padded={false}>
        <div className="px-6 py-4 border-b border-lifeline-border flex items-center gap-2">
          <ClipboardList size={18} className="text-lifeline-red" />
          <h3 className="font-bold">Recent Emergency Activity</h3>
        </div>
        {patients.length === 0 ? (
          <EmptyState title="No recent activity" description="New emergency cases will appear here as they come in." />
        ) : (
          <ul className="divide-y divide-lifeline-border">
            {[...patients].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6).map((p) => (
              <li key={p.id} className="px-6 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-sm truncate">{p.name} <span className="text-lifeline-sub font-normal">· {p.emergencyType}</span></p>
                  <p className="text-xs text-lifeline-sub mt-0.5">{timeAgo(p.createdAt)}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge value={p.severity} />
                  <Badge value={p.status} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <IncomingPatientModal
        key={activePatient?.id || 'no-incoming-patient'}
        patient={activePatient}
        ambulance={activeAmbulance}
        hospital={hospital}
        bloodInventory={blood}
        onClose={() => setActiveIncoming(null)}
      />
    </div>
  );
}
