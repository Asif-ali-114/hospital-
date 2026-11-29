import { dbUpdate, dbAdjustHospital } from '../shared/data/db';
import { createNotification } from '../shared/data/notify';

const tl = (p, event) => [...(p.timeline || []), { ts: new Date().toISOString(), event }];

// Tell the ambulance driver and the patient app what the hospital decided.
export async function notifyCase(patient, message, type = 'case_update', severity = 'moderate') {
  const base = { type, severity, message, hospital_id: patient.assignedHospitalId, patient_id: patient.id };
  const jobs = [];
  if (patient.ambulanceId) jobs.push(createNotification({ ...base, scope: 'driver', target_id: patient.ambulanceId }));
  if (patient.userId) jobs.push(createNotification({ ...base, scope: 'patient', target_id: patient.userId }));
  await Promise.allSettled(jobs);
}

export async function releaseResources(patient) {
  const d = {};
  if (patient.assignedBed) d.availableBeds = 1;
  if (patient.assignedICU) d.availableIcuBeds = 1;
  if (patient.assignedVentilator) d.availableVentilators = 1;
  if (Object.keys(d).length && patient.assignedHospitalId) await dbAdjustHospital(patient.assignedHospitalId, d);
}

export async function acceptPatient(p) {
  await dbUpdate('patients', p.id, { status: 'arrived', timeline: tl(p, 'Accepted by hospital staff') });
  await notifyCase(p, `Hospital accepted ${p.name}. Proceed to the emergency entrance.`, 'case_accepted');
}

export async function rejectPatient(p) {
  await releaseResources(p);
  await dbUpdate('patients', p.id, { status: 'cancelled', assignedBed: null, assignedICU: false, assignedVentilator: false, timeline: tl(p, 'Rejected by hospital staff') });
  await notifyCase(p, `Hospital cannot accept ${p.name} right now. Please redirect to another hospital.`, 'case_rejected', 'high');
}

export async function markArrived(p) {
  await dbUpdate('patients', p.id, { status: 'arrived', timeline: tl(p, 'Marked arrived at hospital') });
}

export async function assignBed(p, bed) {
  if (!p.assignedBed) await dbAdjustHospital(p.assignedHospitalId, { availableBeds: -1 });
  await dbUpdate('patients', p.id, { assignedBed: bed, status: 'admitted', timeline: tl(p, `Assigned bed ${bed}`) });
  await notifyCase(p, `${p.name} admitted to bed ${bed}.`, 'patient_admitted');
}

export async function toggleICU(p) {
  if (!p.assignedICU) {
    await dbAdjustHospital(p.assignedHospitalId, { availableIcuBeds: -1 });
    await dbUpdate('patients', p.id, { assignedICU: true, status: 'icu', timeline: tl(p, 'Assigned to ICU') });
  } else {
    await dbAdjustHospital(p.assignedHospitalId, { availableIcuBeds: 1 });
    await dbUpdate('patients', p.id, { assignedICU: false, timeline: tl(p, 'Released from ICU') });
  }
}

export async function toggleVentilator(p) {
  if (!p.assignedVentilator) {
    await dbAdjustHospital(p.assignedHospitalId, { availableVentilators: -1 });
    await dbUpdate('patients', p.id, { assignedVentilator: true, timeline: tl(p, 'Ventilator assigned') });
  } else {
    await dbAdjustHospital(p.assignedHospitalId, { availableVentilators: 1 });
    await dbUpdate('patients', p.id, { assignedVentilator: false, timeline: tl(p, 'Ventilator released') });
  }
}

export async function updatePatientStatus(p, next) {
  const patch = { status: next, timeline: tl(p, `Status updated to ${next.replace(/_/g, ' ')}`) };
  if (['discharged', 'cancelled'].includes(next)) {
    await releaseResources(p);
    Object.assign(patch, { assignedBed: null, assignedICU: false, assignedVentilator: false });
  }
  await dbUpdate('patients', p.id, patch);
  if (next === 'discharged') await notifyCase(p, `${p.name} has been discharged.`, 'patient_discharged');
}
