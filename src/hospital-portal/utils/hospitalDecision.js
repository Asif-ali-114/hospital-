import { normalizeSeverity } from '../../shared/utils/severity.js';

export const AUTO_DECISION_DELAY_MS = 10000;
export const DECISION_TRIGGER = 'on_alert';
export const AUTO_DECISION_MAX_AGE_MS = 15 * 60 * 1000;

export function getBedPreferenceOrder(severity) {
  const normalized = normalizeSeverity(severity);
  if (normalized === 'critical') return ['icu', 'emergency'];
  if (normalized === 'serious') return ['emergency', 'general'];
  return ['general', 'emergency'];
}

export function chooseAvailableBedType(preferences, hospital) {
  return preferences.find((type) => (
    type === 'icu'
      ? Number(hospital?.availableIcuBeds) > 0
      : Number(hospital?.availableBeds) > 0
  )) || null;
}

export function decisionTriggerStatus() {
  return DECISION_TRIGGER === 'on_arrival' ? 'arrived' : 'incoming';
}

export function isRecentPatient(createdAt, now = Date.now()) {
  const millis = createdAt && typeof createdAt.toDate === 'function'
    ? createdAt.toDate().getTime()
    : typeof createdAt === 'number'
      ? createdAt
      : Date.parse(createdAt);
  return Number.isFinite(millis) && now >= millis && now - millis <= AUTO_DECISION_MAX_AGE_MS;
}

export function getDecisionResult(patient) {
  if (patient?.hospitalDecision === 'accepted' || patient?.hospitalDecision === 'auto_accepted') {
    const type = String(patient.bedType || 'general');
    const label = type === 'icu' ? 'ICU' : type === 'emergency' ? 'Emergency' : 'General';
    return {
      message: `Bed assigned (${label})`,
      automatic: patient.decisionBy === 'auto',
    };
  }
  if (patient?.hospitalDecision === 'rejected' || patient?.hospitalDecision === 'auto_rejected') {
    const reason = patient.decisionReason === 'No bed available'
      ? 'no bed available'
      : patient.decisionReason || 'no bed available';
    return {
      message: reason === 'Rejected by hospital staff' ? 'Rejected by hospital staff' : `Rejected: ${reason}`,
      automatic: patient.decisionBy === 'auto',
    };
  }
  return null;
}
