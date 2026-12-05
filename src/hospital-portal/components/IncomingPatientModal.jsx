import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Ambulance, BedDouble, Clock3, Droplet, Phone, Wind } from 'lucide-react';
import { Modal } from '../../shared/components/Modal';
import Button from '../../shared/components/Button';
import { Input, Select } from '../../shared/components/Field';
import { useToast } from '../../shared/context/ToastContext';
import { dbUpdate, dbAllocatePatientBed } from '../../shared/data/db';
import { createNotification } from '../../shared/data/notify';
import { haversineKm } from '../../shared/utils/geo';
import { formatEta, getArrivalEta, getDistanceEta } from '../../shared/utils/eta';
import { normalizeSeverity, severityLabel } from '../../shared/utils/severity';
import { getBloodStatus } from '../../shared/data/bloodGroups';

const LiveHospitalMap = lazy(() => import('./LiveHospitalMap'));

function severityInfo(patient) {
  if (!patient?.severityProvided) return { label: 'Not provided', className: 'bg-slate-100 text-slate-600' };
  const severity = normalizeSeverity(patient.severity);
  if (severity === 'critical') return { label: severityLabel(severity), className: 'bg-red-100 text-red-800' };
  if (severity === 'serious') return { label: severityLabel(severity), className: 'bg-amber-100 text-amber-800' };
  if (severity === 'stable') return { label: severityLabel(severity), className: 'bg-emerald-100 text-emerald-800' };
  return { label: 'Not provided', className: 'bg-slate-100 text-slate-600' };
}

function display(value) {
  if (value == null || value === '') return 'Not provided';
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return 'Not provided';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function actionErrorMessage(error, fallback) {
  if (String(error?.code || '').endsWith('permission-denied')) {
    return 'Your account is not allowed to save this action';
  }
  return error?.message || fallback;
}

export default function IncomingPatientModal({
  patient,
  ambulance,
  hospital,
  bloodInventory = [],
  onClose,
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [bedType, setBedType] = useState(() => normalizeSeverity(patient?.severityProvided ? patient.severity : null) === 'critical' && (hospital?.availableIcuBeds || 0) > 0 ? 'icu' : 'emergency');
  const [bedNumber, setBedNumber] = useState('');
  const [openedAt] = useState(() => Date.now());
  const etaAtOpen = getArrivalEta(patient?.eta, ambulance?.eta, null);
  const [etaMinutesAtOpen] = useState(() => etaAtOpen?.minutes ?? Number.NaN);
  const [now, setNow] = useState(() => Date.now());
  const severity = severityInfo(patient);
  const remainingSeconds = Number.isFinite(etaMinutesAtOpen) && etaMinutesAtOpen >= 0
    ? Math.max(0, Math.ceil(etaMinutesAtOpen * 60 - (now - openedAt) / 1000))
    : null;
  const bloodStock = useMemo(
    () => bloodInventory.find((item) => item.group === patient?.bloodGroup)?.units,
    [bloodInventory, patient?.bloodGroup],
  );
  const respiratoryConcern = /breath|respirat|oxygen|chest/i.test(
    `${patient?.symptoms || ''} ${patient?.emergencyType || ''} ${patient?.notes || ''}`,
  ) || Number(patient?.vitals?.spo2 ?? patient?.spo2) < 92;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!patient) return null;

  const appendAction = async (label, patch = {}) => {
    setBusy(true);
    try {
      const event = { ts: new Date().toISOString(), event: label };
      await dbUpdate('patients', patient.id, {
        ...patch,
        timeline: [...(patient.timeline || []), event],
      });
      toast.success(`${label}.`);
    } catch (error) {
      toast.error(actionErrorMessage(error, `Could not ${label.toLowerCase()}.`));
    } finally {
      setBusy(false);
    }
  };

  const notifyTeam = async () => {
    setBusy(true);
    try {
      await createNotification({
        scope: 'hospital',
        type: 'incoming_patient',
        severity: patient.severity || 'moderate',
        message: `Prepare for incoming patient ${patient.name && patient.name !== 'Unknown patient' ? patient.name : patient.id}.`,
        hospital_id: hospital?.docId || hospital?.id,
        patient_id: patient.id,
      }, `incoming-team-${String(hospital?.docId || hospital?.id || 'hospital').replace(/[^\w-]/g, '_')}-${String(patient.id).replace(/[^\w-]/g, '_')}`);
      toast.success('Emergency team notification recorded.');
    } catch (error) {
      toast.error(actionErrorMessage(error, 'Could not notify the emergency team.'));
    } finally {
      setBusy(false);
    }
  };

  const availableBeds = Number(hospital?.availableBeds) || 0;
  const availableIcuBeds = Number(hospital?.availableIcuBeds) || 0;
  const bloodCondition = bloodStock == null ? null : getBloodStatus(bloodStock);
  const bloodStatus = patient.bloodGroup
    ? bloodStock == null ? 'Stock not provided' : `${bloodCondition} stock (${bloodStock} units)`
    : 'Blood group not provided';
  const ventilatorCapacityKnown = Number(hospital?.totalVentilators) > 0;
  const ventilatorShort = respiratoryConcern && ventilatorCapacityKnown && (Number(hospital?.availableVentilators) || 0) <= 0;
  const vitals = patient.vitals ?? patient.vital_signs ?? patient.vitalSigns ?? Object.fromEntries([
    ['heartRate', patient.heart_rate ?? patient.heartRate],
    ['bloodPressure', patient.blood_pressure ?? patient.bloodPressure],
    ['oxygenSaturation', patient.spo2 ?? patient.oxygen_saturation],
    ['temperature', patient.temperature],
  ].filter(([, value]) => value != null && value !== ''));
  const canAssignBed = availableBeds > 0 && bedNumber.trim().length > 0;
  const ambulancePoint = ambulance && Number.isFinite(ambulance.lat) && Number.isFinite(ambulance.lng);
  const distanceAvailable = ambulancePoint && !ambulance.locationStale
    && hospital && Number.isFinite(hospital.lat) && Number.isFinite(hospital.lng);
  const minutes = remainingSeconds == null ? null : Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds == null ? null : remainingSeconds % 60;
  const arrivalEta = getDistanceEta(
    patient.eta,
    ambulance?.eta,
    ambulancePoint && !ambulance.locationStale ? ambulance : null,
    hospital,
  );
  const etaText = Number.isFinite(etaMinutesAtOpen)
    ? remainingSeconds == null ? 'Not provided' : `${minutes}:${String(seconds).padStart(2, '0')}`
    : formatEta(arrivalEta);

  return (
    <Modal open={!!patient} onClose={onClose} title="Patient arriving at your hospital" size="xl" footer={
      <Button variant="outline" onClick={onClose}>Close</Button>
    }>
      <div className="space-y-5">
        <div className={`rounded-xl border p-4 ${severity.label === 'Critical' ? 'border-red-300 bg-red-50' : 'border-lifeline-border bg-slate-50'}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-bold text-lifeline-ink">{patient.name && patient.name !== 'Unknown patient' ? patient.name : patient.id || 'Not provided'}</p>
              <p className="mt-1 text-sm text-lifeline-sub">
                ETA {etaText} · Distance {distanceAvailable ? `${haversineKm(ambulance, hospital).toFixed(1)} km` : 'Not provided'}
              </p>
            </div>
            <span className={`rounded-full px-3 py-1 text-xs font-bold ${severity.className}`}>{severity.label}</span>
          </div>
        </div>

        <section>
          <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-lifeline-sub">Patient details</h3>
          <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <Detail label="Patient name / ID" value={patient.name && patient.name !== 'Unknown patient' ? patient.name : patient.id} />
            <Detail label="Age" value={patient.age} />
            <Detail label="Gender" value={patient.gender ?? patient.sex} />
            <Detail label="Blood group" icon={Droplet} value={patient.bloodGroup} />
            <Detail label="Emergency type" value={patient.emergencyType !== 'Emergency' ? patient.emergencyType : null} />
            <Detail label="Reported symptoms" value={patient.symptoms ?? patient.reported_symptoms} />
            <Detail label="Notes" value={patient.notes ?? patient.note} />
            <Detail label="Vitals" icon={Activity} value={vitals} />
          </div>
        </section>

        <section className="rounded-xl border border-lifeline-border p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-lifeline-sub"><Ambulance size={16} /> Ambulance</h3>
          <div className="mb-3 grid gap-3 text-sm sm:grid-cols-2">
            <Detail label="Ambulance ID" value={ambulance?.id || patient.ambulanceId} />
            <Detail label="Driver" value={ambulance?.driverName} />
            <Detail label="Driver contact" icon={Phone} value={ambulance?.driverPhone} />
            <Detail label="Current status" value={ambulance?.status === 'assigned' ? 'on duty' : ambulance?.status?.replace(/_/g, ' ')} />
          </div>
          {ambulance && hospital && (
            <Suspense fallback={<div className="flex h-[220px] items-center justify-center rounded-xl border border-lifeline-border text-sm text-lifeline-sub">Loading route map…</div>}>
              <LiveHospitalMap selectedHospital={hospital} hospitals={[hospital]} ambulances={[ambulance]} compact height={220} />
            </Suspense>
          )}
        </section>

        <section className="rounded-xl border border-lifeline-border p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-lifeline-sub"><AlertTriangle size={16} /> Prepare now</h3>
          <ul className="space-y-2 text-sm">
            <Checklist icon={BedDouble} label={`Bed: ${availableIcuBeds > 0 && normalizeSeverity(patient.severityProvided ? patient.severity : null) === 'critical' ? 'ICU recommended' : availableBeds > 0 ? 'Emergency / general bed available' : 'No beds available'}`} warning={availableBeds <= 0} />
            <Checklist icon={Droplet} label={`Blood (${display(patient.bloodGroup)}): ${bloodStatus}`} warning={['critical', 'low'].includes(bloodCondition)} />
            <Checklist
              icon={Wind}
              label={respiratoryConcern
                ? `Prepare oxygen / respiratory team; ventilators ${ventilatorCapacityKnown ? `${hospital.availableVentilators} available` : 'availability not provided'}`
                : 'Respiratory support need: Not provided'}
              warning={ventilatorShort}
            />
            <Checklist icon={Clock3} label="Notify emergency team and relevant specialist" />
          </ul>
          {(availableBeds <= 0 || ['critical', 'low'].includes(bloodCondition) || ventilatorShort) && (
            <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
              Resource warning: confirm bed capacity and blood stock before arrival.
            </p>
          )}
        </section>

        <section className="space-y-3 border-t border-lifeline-border pt-4">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="success" loading={busy} onClick={() => appendAction('Acknowledged by hospital')}>Acknowledge</Button>
            <Button size="sm" variant="outline" loading={busy} onClick={notifyTeam}>Notify team</Button>
            <Button size="sm" variant="danger" loading={busy} onClick={() => appendAction('Rejected / redirect requested', { status: 'cancelled' })}>Reject / Redirect</Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Select value={bedType} onChange={(event) => setBedType(event.target.value)} aria-label="Bed type">
              <option value="icu">ICU</option>
              <option value="emergency">Emergency</option>
              <option value="general">General</option>
            </Select>
            <Input value={bedNumber} onChange={(event) => setBedNumber(event.target.value)} placeholder="Enter available bed number" aria-label="Bed number" />
            <Button size="sm" loading={busy} disabled={!canAssignBed} onClick={async () => {
              setBusy(true);
              try {
                await dbAllocatePatientBed(patient.docId || patient.id, hospital?.docId || patient.assignedHospitalId, bedNumber.trim(), bedType);
                toast.success(`Bed ${bedNumber.trim()} assigned and patient admitted.`);
              } catch (error) {
                toast.error(actionErrorMessage(error, 'Could not allocate the bed.'));
              } finally {
                setBusy(false);
              }
            }}>Assign bed</Button>
          </div>
          {availableBeds <= 0 && <p className="text-xs font-semibold text-red-700">No available beds are recorded for this hospital.</p>}
        </section>
      </div>
    </Modal>
  );
}

function Detail({ label, value, icon: Icon }) {
  return (
    <div className="min-w-0">
      <p className="mb-0.5 flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-lifeline-sub">{Icon && <Icon size={12} />}{label}</p>
      <p className="break-words font-medium text-lifeline-ink">{display(value)}</p>
    </div>
  );
}

function Checklist({ icon: Icon, label, warning = false }) {
  return (
    <li className={`flex items-start gap-2 ${warning ? 'text-amber-800' : 'text-lifeline-ink'}`}>
      <Icon size={15} className="mt-0.5 shrink-0" />
      <span>{label}</span>
    </li>
  );
}

