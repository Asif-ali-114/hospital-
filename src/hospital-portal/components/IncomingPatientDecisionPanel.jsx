import Button from '../../shared/components/Button';
import {
  chooseAvailableBedType,
  decisionTriggerStatus,
  getBedPreferenceOrder,
  getDecisionResult,
  isRecentPatient,
} from '../utils/hospitalDecision';

function bedLabel(type) {
  if (type === 'icu') return 'ICU';
  if (type === 'emergency') return 'Emergency';
  if (type === 'general') return 'General';
  return 'Not available';
}

export default function IncomingPatientDecisionPanel({
  patient,
  hospital,
  selectedHospitalId,
  secondsRemaining,
  busy = false,
  error = '',
  onDecision,
  onNotify,
}) {
  if (!patient) return null;

  const hospitalId = hospital?.docId || hospital?.id;
  const assignedHere = Boolean(
    hospitalId
    && hospitalId === selectedHospitalId
    && patient.assignedHospitalId === hospitalId,
  );
  const result = getDecisionResult(patient);
  const triggerStatus = decisionTriggerStatus();
  const recent = isRecentPatient(patient.createdAt);
  const triggerReady = patient.status === triggerStatus;
  const bedType = chooseAvailableBedType(
    getBedPreferenceOrder(patient.severityProvided ? patient.severity : null),
    hospital,
  );
  const disabled = busy || !assignedHere;

  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-4" aria-label="Incoming patient decision">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-bold text-lifeline-ink">Hospital decision</h3>
          <p className="mt-1 text-sm text-lifeline-sub">
            Suggested bed: <span className="font-semibold text-lifeline-ink">{bedLabel(bedType)}</span>
            {' · '}General / emergency available: {Number(hospital?.availableBeds) || 0}
            {' · '}ICU available: {Number(hospital?.availableIcuBeds) || 0}
          </p>
        </div>
        {result && (
          <span className="rounded-full bg-white px-3 py-1 text-sm font-bold text-lifeline-ink" role="status">
            {result.message}
          </span>
        )}
      </div>

      {result ? (
        <div className="mt-2 space-y-1 text-sm">
          {result.automatic && <p className="font-semibold text-lifeline-sub">Decision made automatically.</p>}
          {patient.hospitalDecision?.endsWith('rejected') && (
            <p className="font-semibold text-amber-800">Ambulance redirection is not automatic yet.</p>
          )}
        </div>
      ) : (
        <>
          <p className="mt-2 text-sm font-semibold text-lifeline-ink" aria-live="polite">
            {!assignedHere
              ? 'This patient is assigned to a different hospital. Select the assigned hospital before acting.'
              : secondsRemaining != null
                ? secondsRemaining > 0
                  ? `Automatic decision in ${secondsRemaining} second${secondsRemaining === 1 ? '' : 's'}.`
                  : 'Automatic decision in progress…'
                : busy
                  ? 'Saving the hospital decision…'
                : error
                  ? 'No automatic decision is pending. Staff can still act below.'
                : !recent
                  ? 'Automatic decisions are unavailable for alerts older than 15 minutes. Staff may still decide manually.'
                  : triggerReady
                    ? 'Starting the automatic decision countdown…'
                    : `Automatic decision starts when patient status is "${triggerStatus}".`}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="success"
              loading={busy}
              disabled={disabled || !bedType}
              onClick={() => onDecision?.(patient, 'accept')}
            >
              Accept and assign bed
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={busy}
              disabled={disabled}
              onClick={() => onDecision?.(patient, 'reject')}
            >
              Reject
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={busy}
              disabled={disabled}
              onClick={() => onNotify?.(patient)}
            >
              Notify team
            </Button>
          </div>
        </>
      )}
      {error && <p className="mt-3 text-sm font-semibold text-red-700" role="alert">{error}</p>}
    </section>
  );
}
