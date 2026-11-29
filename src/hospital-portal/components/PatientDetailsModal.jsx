import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Phone, MapPin, Clock, Droplet, Ambulance, History, Wind } from 'lucide-react';
import { Modal, ConfirmDialog } from '../../shared/components/Modal';
import Button from '../../shared/components/Button';
import Badge from '../../shared/components/Badge';
import { Field, Input, Select } from '../../shared/components/Field';
import { useToast } from '../../shared/context/ToastContext';
import { fmtDateTime } from '../../shared/utils/format';
import { mapsPointLink } from '../../shared/utils/maps';
import { acceptPatient, rejectPatient, markArrived, assignBed, toggleICU, toggleVentilator, updatePatientStatus } from '../caseActions';

const STATUSES = ['incoming', 'arrived', 'admitted', 'emergency_treatment', 'icu', 'discharged', 'cancelled'];

export default function PatientDetailsModal({ patient, onClose, onChanged }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [bedInput, setBedInput] = useState(patient?.assignedBed || '');
  const [nextStatus, setNextStatus] = useState(patient?.status || 'incoming');
  const [confirmReject, setConfirmReject] = useState(false);

  if (!patient) return null;

  const run = async (fn, successMsg) => {
    setBusy(true);
    try {
      await fn();
      toast.success(successMsg);
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Action failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = () => run(async () => {
    await rejectPatient(patient);
    setConfirmReject(false);
  }, `${patient.name} was rejected. Driver notified.`);

  const handleAssignBed = () => run(async () => {
    if (!bedInput.trim()) throw new Error('Enter a bed number first.');
    await assignBed(patient, bedInput.trim());
  }, `Bed ${bedInput.trim()} assigned.`);

  const requestBlood = () => {
    onClose();
    navigate(`/blood-requests?patient=${encodeURIComponent(patient.id)}&group=${encodeURIComponent(patient.bloodGroup || '')}`);
  };

  return (
    <>
      <Modal open={!!patient} onClose={onClose} title={`Patient — ${patient.name}`} size="lg" footer={
        <Button variant="outline" onClick={onClose}>Close</Button>
      }>
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge value={patient.severity} />
            <Badge value={patient.status} />
            {patient.assignedICU && <Badge value="icu" label="In ICU" />}
            {patient.assignedVentilator && <Badge value="icu" label="On ventilator" />}
          </div>

          <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
            <Info label="Patient ID" value={patient.id} />
            <Info label="Age" value={patient.age} />
            <Info label="Emergency Type" value={patient.emergencyType} />
            <Info label="Blood Group" icon={Droplet} value={patient.bloodGroup} />
            <Info label="Ambulance ID" icon={Ambulance} value={patient.ambulanceId || '—'} />
            <Info label="ETA" icon={Clock} value={patient.eta != null ? `${patient.eta} min` : '—'} />
            <Info label="Current Location" icon={MapPin} value={patient.location} />
            <Info label="Assigned Bed" value={patient.assignedBed || 'Not assigned'} />
            <Info label="Created" value={fmtDateTime(patient.createdAt)} />
          </div>
          {Number.isFinite(patient.lat) && Number.isFinite(patient.lng) && (
            <a className="text-sm font-semibold text-lifeline-red hover:underline" href={mapsPointLink(patient.lat, patient.lng)} target="_blank" rel="noreferrer">View pickup point on Google Maps</a>
          )}

          <div className="border-t border-lifeline-border pt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-lifeline-sub mb-3">Quick Actions</p>
            <div className="flex flex-wrap gap-2">
              {patient.status === 'incoming' && (
                <>
                  <Button size="sm" variant="success" loading={busy} onClick={() => run(() => acceptPatient(patient), `${patient.name} accepted. Driver notified.`)}>Accept Patient</Button>
                  <Button size="sm" variant="danger" onClick={() => setConfirmReject(true)} disabled={busy}>Reject</Button>
                </>
              )}
              {['incoming', 'arrived'].includes(patient.status) && (
                <Button size="sm" variant="outline" loading={busy} onClick={() => run(() => markArrived(patient), 'Patient marked as arrived.')}>Mark Arrived</Button>
              )}
              <Button size="sm" variant={patient.assignedICU ? 'outline' : 'dark'} loading={busy}
                onClick={() => run(() => toggleICU(patient), patient.assignedICU ? 'Patient released from ICU.' : 'Patient assigned to ICU.')}>
                {patient.assignedICU ? 'Release ICU Bed' : 'Assign ICU'}
              </Button>
              <Button size="sm" variant={patient.assignedVentilator ? 'outline' : 'dark'} icon={Wind} loading={busy}
                onClick={() => run(() => toggleVentilator(patient), patient.assignedVentilator ? 'Ventilator released.' : 'Ventilator assigned.')}>
                {patient.assignedVentilator ? 'Release Ventilator' : 'Assign Ventilator'}
              </Button>
              <Button size="sm" variant="outline" icon={Droplet} onClick={requestBlood}>Request Blood</Button>
              {patient.ambulanceId && <span className="inline-flex items-center gap-1 text-xs text-lifeline-sub"><Phone size={12} /> Driver is notified on every decision</span>}
            </div>
          </div>

          <div className="border-t border-lifeline-border pt-4 grid sm:grid-cols-2 gap-4">
            <Field label="Assign Bed Number">
              <div className="flex gap-2">
                <Input value={bedInput} onChange={(e) => setBedInput(e.target.value)} placeholder="e.g. 14B" />
                <Button size="md" onClick={handleAssignBed} loading={busy}>Assign</Button>
              </div>
            </Field>
            <Field label="Update Status">
              <div className="flex gap-2">
                <Select value={nextStatus} onChange={(e) => setNextStatus(e.target.value)}>
                  {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
                </Select>
                <Button size="md" variant="dark" loading={busy} onClick={() => run(() => updatePatientStatus(patient, nextStatus), 'Patient status updated.')}>Update</Button>
              </div>
            </Field>
          </div>

          <div className="border-t border-lifeline-border pt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-lifeline-sub mb-3 flex items-center gap-1.5"><History size={14} /> Timeline</p>
            <ul className="space-y-2">
              {(patient.timeline || []).slice().reverse().map((t, i) => (
                <li key={i} className="text-sm flex items-start gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-lifeline-red mt-1.5 shrink-0" />
                  <span><span className="font-medium">{t.event}</span> <span className="text-lifeline-sub">· {fmtDateTime(t.ts)}</span></span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmReject}
        onClose={() => setConfirmReject(false)}
        onConfirm={handleReject}
        title={`Reject ${patient.name}?`}
        description="This will cancel the incoming case, release any reserved beds/ventilators and tell the driver to redirect. This action can't be undone."
        confirmLabel="Reject Patient"
        loading={busy}
      />
    </>
  );
}

function Info({ label, value, icon: Icon }) {
  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-wide text-lifeline-sub mb-0.5 flex items-center gap-1">
        {Icon && <Icon size={12} />} {label}
      </p>
      <p className="font-medium text-lifeline-ink">{value}</p>
    </div>
  );
}
