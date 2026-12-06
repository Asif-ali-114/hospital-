import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  or,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, rtdb } from '../firebase';
import { onValue, ref as rtRef } from 'firebase/database';
import { clearDataQuery, recordFirestoreRead, reportDataQuery } from './dataStatus';

export const IS_DEMO = false;
export function seedIfEmpty() {}
export function resetDemoData() {}

export function uid(prefix = 'DOC') {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;
}

const COLLECTION_MAP = {
  users: 'users',
  hospitals: 'hospitals',
  ambulances: 'ambulances',
  patients: 'patients',
  emergencies: 'emergency_requests',
  notifications: 'notifications',
  blood_requests: 'blood_requests',
  blood_inventory: 'blood_banks',
  ai_predictions: 'ai_predictions',
  system_logs: 'system_alerts',
};

const QUERY_LIMITS = {
  patients: 25,
  notifications: 20,
  bloodRequests: 20,
  ambulances: 30,
  bloodInventory: 20,
  default: 100,
};

const BLOOD_STOCK_FIELDS = {
  'O+': 'stock_O_pos',
  'O-': 'stock_O_neg',
  'A+': 'stock_A_pos',
  'A-': 'stock_A_neg',
  'B+': 'stock_B_pos',
  'B-': 'stock_B_neg',
  'AB+': 'stock_AB_pos',
  'AB-': 'stock_AB_neg',
};

const USER_TYPE_BY_ROLE = {
  admin: 'System Admin',
  hospital: 'Hospital Staff',
  patient: 'Patient',
  donor: 'Blood Donor',
  driver: 'Ambulance Driver',
  doctor: 'Hospital Staff',
};

const HOSPITAL_NOTIF_TYPES = new Set([
  'donor_request',
  'blood_shortage',
  'incoming_patient',
  'ambulance_dispatched',
  'patient_arrived',
  'low_icu',
  'low_blood',
]);

let driverCache = [];
let driversLoading = null;
let driversLoadedAt = 0;
const DRIVER_CACHE_MS = 30 * 60 * 1000;
const sharedSubscriptions = new Map();
const canonicalHospitalIds = new Map();
const READ_TIMEOUT_MS = 12000;

function withReadTimeout(promise, operation) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(() => {
        const error = new Error(`${operation} timed out after ${READ_TIMEOUT_MS / 1000} seconds.`);
        error.code = 'firestore/timeout';
        reject(error);
      }, READ_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timeout));
}

function firestoreName(collectionName) {
  return COLLECTION_MAP[collectionName] || collectionName;
}

function rawValue(value) {
  if (value == null) return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    return new Date(value.seconds * 1000).toISOString();
  }
  return value;
}

function asString(value, fallback = '') {
  const v = rawValue(value);
  if (v == null || v === '') return fallback;
  return String(v);
}

function asNumber(value, fallback = 0) {
  const v = rawValue(value);
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asBool(value) {
  const v = rawValue(value);
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function pick(data, ...keys) {
  for (const key of keys) {
    if (data[key] != null && data[key] !== '') return rawValue(data[key]);
  }
  return undefined;
}

function mapAmbulanceStatus(status) {
  const s = asString(status).toLowerCase();
  if (['dispatched', 'enroute', 'en-route', 'on_the_way', 'on-the-way', 'in_transit'].includes(s)) return 'en_route';
  if (['busy', 'assigned'].includes(s)) return 'assigned';
  if (['on_scene', 'on-scene', 'at_patient', 'at-patient', 'picking_up', 'picking-up'].includes(s)) return 'at_patient';
  if (['to_hospital', 'to-hospital', 'returning_with_patient'].includes(s)) return 'en_route';
  if (s === 'maintenance' || s === 'inactive') return 'offline';
  if (['available', 'assigned', 'en_route', 'at_patient', 'at_hospital', 'returning', 'completed', 'offline'].includes(s)) return s;
  return s || 'available';
}

function mapEmergencyStatus(status) {
  const s = asString(status).toLowerCase();
  if (['completed', 'resolved', 'cancelled', 'canceled', 'closed'].includes(s)) return 'resolved';
  return 'in_progress';
}

function mapPatientStatus(data) {
  const explicit = asString(pick(data, 'status')).toLowerCase();
  if (explicit) {
    if (explicit === 'completed') return 'discharged';
    if (['on_the_way', 'on-the-way', 'dispatched', 'in_transit'].includes(explicit)) return 'incoming';
    return explicit.replace(/[\s-]/g, '_');
  }
  if (pick(data, 'discharge_at', 'discharged_at')) return 'discharged';
  if (pick(data, 'admitted_at')) return 'admitted';
  return 'incoming';
}

function mapUserRole(data) {
  const role = asString(pick(data, 'role'), '').toLowerCase();
  if (['hospital', 'hospital_admin', 'hospital staff', 'hospital_staff'].includes(role)) return 'hospital';
  if (['admin', 'system admin', 'system_admin'].includes(role)) return 'admin';
  if (['patient', 'driver', 'donor', 'doctor', 'user'].includes(role)) return role === 'user' ? 'patient' : role;
  if (data.bloodGroup != null || data.blood_group != null || data.isDonor != null || data.is_donor != null) return 'patient';
  return role || '';
}

function mapUser(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  const role = mapUserRole(data) || 'patient';
  const active = data.status != null
    ? asString(data.status).toLowerCase() !== 'disabled'
    : data.is_active == null ? true : asBool(data.is_active);
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    name: asString(pick(data, 'name', 'full_name', 'fullName'), 'Unknown user'),
    email: asString(pick(data, 'email')),
    phone: asString(pick(data, 'phone')),
    role,
    userType: asString(pick(data, 'userType', 'user_type'), USER_TYPE_BY_ROLE[role] || role || 'User'),
    status: active ? 'active' : 'disabled',
    hospitalId: asString(pick(data, 'hospitalId', 'hospital_id')) || null,
    createdAt: asString(pick(data, 'createdAt', 'created_at'), null),
  };
}

function mapHospital(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  const totalBeds = asNumber(pick(data, 'totalBeds', 'beds_total', 'total_beds'));
  const availableBeds = asNumber(pick(data, 'availableBeds', 'beds_available', 'available_beds'));
  const icuBeds = asNumber(pick(data, 'icuBeds', 'icu_beds', 'icu_total'));
  const ratio = asNumber(pick(data, 'beds_ratio'), totalBeds ? availableBeds / Math.max(totalBeds, 1) : 1);
  const availableIcu = data.availableIcuBeds != null || data.available_icu_beds != null
    ? asNumber(pick(data, 'availableIcuBeds', 'available_icu_beds'))
    : Math.max(0, Math.round(icuBeds * ratio));
  const totalVentilators = asNumber(pick(data, 'totalVentilators', 'ventilators_total', 'total_ventilators'));
  const availableVentilators = Math.min(totalVentilators, asNumber(pick(data, 'availableVentilators', 'available_ventilators', 'ventilators_available'), totalVentilators));
  const active = data.status != null
    ? asString(data.status).toLowerCase() === 'active'
    : data.is_active == null ? true : asBool(data.is_active);
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    name: asString(pick(data, 'name'), 'Unnamed hospital'),
    address: asString(pick(data, 'address', 'area')),
    contact: asString(pick(data, 'contact', 'phone')),
    emergencyContact: asString(pick(data, 'emergencyContact', 'emergency_contact', 'phone')),
    edInfo: asString(pick(data, 'edInfo', 'ed_info')) || (asBool(data.trauma_center) ? 'Trauma Center' : asBool(data.emergency_24h) ? '24h Emergency Dept.' : ''),
    email: asString(pick(data, 'email')),
    totalBeds,
    availableBeds,
    icuBeds,
    availableIcuBeds: availableIcu,
    totalVentilators,
    availableVentilators,
    status: active ? 'active' : 'inactive',
    lat: asNumber(pick(data, 'lat', 'latitude'), null),
    lng: asNumber(pick(data, 'lng', 'lon', 'longitude'), null),
    createdAt: asString(pick(data, 'createdAt', 'created_at'), null),
  };
}

function mapAmbulance(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  const driver = driverCache.find((d) => d.ambulance_id === recordId || d.ambulance_id === docId || d.ambulanceId === recordId);
  const lat = asNumber(pick(data, 'lat', 'current_lat', 'currentLat'), null);
  const lng = asNumber(pick(data, 'lng', 'current_lng', 'currentLng'), null);
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    registrationNumber: asString(pick(data, 'registration_number', 'registrationNumber')),
    driverName: asString(pick(data, 'driverName', 'driver_name', 'full_name'), driver?.full_name || driver?.name || 'Not provided'),
    driverPhone: asString(pick(data, 'driverPhone', 'driver_phone', 'phone'), driver?.phone || ''),
    currentLocation: asString(pick(data, 'currentLocation', 'current_location', 'area')),
    status: mapAmbulanceStatus(pick(data, 'status')),
    assignedPatientId: pick(data, 'assignedPatientId', 'assigned_patient_id') || null,
    assignedHospitalId: asString(pick(data, 'assignedHospitalId', 'hospital_id', 'hospitalId')) || null,
    eta: data.eta != null
      ? asNumber(data.eta, null)
      : data.eta_minutes != null
        ? asNumber(data.eta_minutes, null)
        : data.avg_response_time_sec != null
          ? Math.round(asNumber(data.avg_response_time_sec) / 60)
          : null,
    lat,
    lng,
    heading: asNumber(pick(data, 'heading', 'heading_deg'), 0),
    lastUpdated: asString(pick(data, 'lastUpdated', 'last_updated', 'updated_at', 'created_at'), null),
  };
}

function mapPatient(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  const rawSeverity = asString(pick(data, 'severity', 'triage_severity'), '').toLowerCase();
  const rawStatus = asString(pick(data, 'status'), '').toLowerCase();
  const rawEta = pick(data, 'eta', 'eta_minutes');
  const vitals = data.vitals && typeof data.vitals === 'object'
    ? data.vitals
    : data.vital_signs && typeof data.vital_signs === 'object'
      ? data.vital_signs
      : null;
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    name: asString(pick(data, 'name', 'full_name', 'fullName', 'patientName'), 'Unknown patient'),
    age: asNumber(pick(data, 'age'), null),
    gender: asString(pick(data, 'gender', 'sex')),
    emergencyType: asString(pick(data, 'emergencyType', 'emergency_type', 'condition', 'symptoms'), 'Emergency'),
    symptoms: asString(pick(data, 'symptoms', 'reported_symptoms')),
    notes: asString(pick(data, 'notes', 'note')),
    vitals: vitals || {
      heartRate: pick(data, 'heartRate', 'heart_rate'),
      bloodPressure: pick(data, 'bloodPressure', 'blood_pressure'),
      spo2: pick(data, 'spo2', 'oxygen_saturation'),
      temperature: pick(data, 'temperature'),
    },
    severity: rawSeverity || 'moderate',
    severityProvided: Boolean(rawSeverity),
    bloodGroup: asString(pick(data, 'bloodGroup', 'blood_group', 'blood_type')),
    ambulanceId: asString(pick(data, 'ambulanceId', 'ambulance_id')) || null,
    eta: rawEta == null ? null : asNumber(rawEta, null),
    location: asString(pick(data, 'location', 'pickup_area', 'pickup_address', 'area')),
    pickupLat: asNumber(
      pick(data, 'pickupLat', 'pickup_lat') ?? pick(data.pickup || {}, 'latitude', 'lat'),
      null,
    ),
    pickupLng: asNumber(
      pick(data, 'pickupLng', 'pickup_lng') ?? pick(data.pickup || {}, 'longitude', 'lng', 'lon'),
      null,
    ),
    tripStage: asString(pick(data, 'tripStage', 'trip_stage')),
    status: mapPatientStatus(data),
    statusProvided: Boolean(rawStatus),
    assignedHospitalId: asString(pick(data, 'assignedHospitalId', 'hospital_id', 'hospitalId')) || null,
    hospitalDecision: asString(pick(data, 'hospitalDecision')) || null,
    decisionBy: asString(pick(data, 'decisionBy')) || null,
    decisionReason: asString(pick(data, 'decisionReason')) || null,
    decidedAt: asString(pick(data, 'decidedAt')) || null,
    bedType: asString(pick(data, 'bedType')) || null,
    bedLabel: asString(pick(data, 'bedLabel')) || null,
    bedAssignedAt: asString(pick(data, 'bedAssignedAt')) || null,
    bedAssignedBy: asString(pick(data, 'bedAssignedBy')) || null,
    acknowledgedAt: asString(pick(data, 'acknowledgedAt')) || null,
    assignedBed: pick(data, 'assignedBed', 'assigned_bed') || null,
    assignedICU: asBool(pick(data, 'assignedICU', 'assigned_icu')),
    assignedVentilator: asBool(pick(data, 'assignedVentilator', 'assigned_ventilator')),
    lat: asNumber(pick(data, 'lat', 'latitude', 'pickup_lat'), null),
    lng: asNumber(pick(data, 'lng', 'lon', 'longitude', 'pickup_lng'), null),
    userId: asString(pick(data, 'userId', 'user_id', 'patient_uid')) || null,
    timeline: Array.isArray(data.timeline) ? data.timeline : [],
    createdAt: asString(pick(data, 'createdAt', 'created_at', 'admitted_at'), null),
  };
}

function mapEmergency(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    patientName: asString(pick(data, 'patientName', 'patient_name', 'full_name', 'description'), 'Emergency request'),
    ambulanceId: asString(pick(data, 'ambulanceId', 'ambulance_id')) || '—',
    hospitalId: asString(pick(data, 'hospitalId', 'hospital_id')) || null,
    severity: asString(pick(data, 'severity', 'triage_severity'), 'moderate').toLowerCase(),
    location: asString(pick(data, 'location', 'pickup_address', 'pickup_area')),
    eta: data.eta == null && data.eta_minutes == null ? null : asNumber(pick(data, 'eta', 'eta_minutes'), null),
    status: mapEmergencyStatus(pick(data, 'status')),
    createdAt: asString(pick(data, 'createdAt', 'created_at'), null),
  };
}

function mapNotification(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  const type = asString(pick(data, 'type'), 'info');
  const scope = asString(pick(data, 'scope')) || (HOSPITAL_NOTIF_TYPES.has(type) ? 'hospital' : 'admin');
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    scope,
    type,
    message: asString(pick(data, 'message', 'title'), 'Notification'),
    read: data.read != null ? asBool(data.read) : asBool(pick(data, 'is_read')),
    severity: asString(pick(data, 'severity'), type.includes('blood') || type.includes('critical') ? 'critical' : 'moderate'),
    createdAt: asString(pick(data, 'createdAt', 'created_at'), null),
  };
}

function mapBloodBanks(id, data) {
  const hospitalId = asString(pick(data, 'hospitalId', 'hospital_id'), id);
  const lastDonation = asString(pick(data, 'lastDonation', 'last_updated', 'created_at'), null);
  return Object.entries(BLOOD_STOCK_FIELDS).map(([group, field]) => ({
    id: `${id}__${group}`,
    bankId: id,
    hospitalId,
    group,
    units: asNumber(pick(data, field), 0),
    lastDonation,
  }));
}

function mapPrediction(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    patientId: asString(pick(data, 'patientId', 'patient_id', 'request_id')),
    predictionType: asString(pick(data, 'predictionType', 'prediction_type', 'module')),
    result: pick(data, 'result', 'output') ?? null,
    error: pick(data, 'error') || null,
    requestedAt: asString(pick(data, 'requestedAt', 'requested_at', 'created_at'), null),
  };
}

function mapSystemLog(id, data) {
  const docId = id;
  const recordId = asString(pick(data, 'id'), docId);
  const severity = asString(pick(data, 'severity', 'level'), 'info').toLowerCase();
  return {
    ...data,
    id: recordId,
    docId,
    recordId,
    level: severity === 'critical' || severity === 'error' ? 'error' : severity === 'high' ? 'warn' : 'info',
    message: asString(pick(data, 'message', 'title'), 'System alert'),
    createdAt: asString(pick(data, 'createdAt', 'created_at'), null),
  };
}

function mapBloodRequest(id, data) {
  const recordId = asString(pick(data, 'id'), id);
  return {
    ...data,
    id: recordId,
    docId: id,
    recordId,
    group: asString(pick(data, 'group', 'blood_group', 'bloodGroup', 'blood_type')),
    units: asNumber(pick(data, 'units', 'units_needed'), 1),
    urgency: asString(pick(data, 'urgency', 'priority'), 'high').toLowerCase(),
    status: asString(pick(data, 'status'), 'pending').toLowerCase(),
    patientId: asString(pick(data, 'patientId', 'patient_id')) || null,
    hospitalId: asString(pick(data, 'hospitalId', 'hospital_id')) || null,
    note: asString(pick(data, 'note', 'notes')),
    responses: Array.isArray(data.responses) ? data.responses : [],
    alertedAt: asString(pick(data, 'alertedAt', 'alerted_at'), null),
    createdAt: asString(pick(data, 'createdAt', 'created_at'), null),
  };
}

function mapDoc(collectionName, id, data) {
  switch (collectionName) {
    case 'users': return mapUser(id, data);
    case 'hospitals': return mapHospital(id, data);
    case 'ambulances': return mapAmbulance(id, data);
    case 'patients': return mapPatient(id, data);
    case 'emergencies': return mapEmergency(id, data);
    case 'notifications': return mapNotification(id, data);
    case 'ai_predictions': return mapPrediction(id, data);
    case 'system_logs': return mapSystemLog(id, data);
    case 'blood_requests': return mapBloodRequest(id, data);
    default: return { id, ...data };
  }
}

function normalizeQuerySnapshot(snapshot) {
  if (Array.isArray(snapshot?.docs)) return { docs: snapshot.docs };
  if (snapshot && typeof snapshot.exists === 'function') {
    return { docs: snapshot.exists() ? [snapshot] : [] };
  }
  return { docs: [] };
}

function docsToList(collectionName, snapshot) {
  const docs = normalizeQuerySnapshot(snapshot).docs;
  if (collectionName === 'blood_inventory') {
    return docs.flatMap((d) => mapBloodBanks(d.id, d.data() || {}));
  }
  return docs.map((d) => mapDoc(collectionName, d.id, d.data() || {}));
}

async function ensureDrivers() {
  if (driversLoading) return driversLoading;
  if (driversLoadedAt && Date.now() - driversLoadedAt < DRIVER_CACHE_MS) return;
  driversLoading = (async () => {
    try {
      const snap = await withReadTimeout(
        getDocs(query(collection(db, 'ambulance_drivers'), limit(100))),
        'Loading ambulance drivers',
      );
      recordFirestoreRead();
      driverCache = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
      driversLoadedAt = Date.now();
    } catch (err) {
      console.warn('[data] Failed to load ambulance drivers.', err);
      driverCache = [];
      reportDataQuery('ambulance_drivers', 'limit(100)', 0, err);
    } finally {
      driversLoading = null;
    }
  })();
  return driversLoading;
}

function stripVirtual(patch) {
  const out = { ...patch };
  delete out.docId;
  delete out.recordId;
  delete out.userType;
  delete out.registrationNumber;
  delete out.bankId;
  return out;
}

function toFirestorePatch(collectionName, patch) {
  const src = stripVirtual(patch);
  const out = {};

  const assign = (from, to, transform) => {
    if (src[from] === undefined) return;
    out[to] = transform ? transform(src[from]) : src[from];
  };

  if (collectionName === 'users') {
    assign('name', 'name');
    assign('name', 'full_name');
    assign('email', 'email');
    assign('phone', 'phone');
    assign('role', 'role');
    assign('hospitalId', 'hospital_id');
    if (src.status !== undefined) {
      out.status = src.status;
      out.is_active = src.status === 'active' ? 'True' : 'False';
    }
    Object.entries(src).forEach(([k, v]) => {
      if (!['name', 'email', 'phone', 'role', 'hospitalId', 'status', 'id'].includes(k) && v !== undefined) out[k] = v;
    });
    return out;
  }

  if (collectionName === 'hospitals') {
    assign('name', 'name');
    assign('address', 'address');
    assign('contact', 'phone');
    assign('emergencyContact', 'emergency_contact');
    assign('edInfo', 'ed_info');
    assign('email', 'email');
    assign('lat', 'lat', (v) => String(v));
    assign('lng', 'lng', (v) => String(v));
    if (src.totalBeds !== undefined) out.beds_total = String(src.totalBeds);
    if (src.availableBeds !== undefined) out.beds_available = String(src.availableBeds);
    if (src.icuBeds !== undefined) out.icu_beds = String(src.icuBeds);
    if (src.availableIcuBeds !== undefined) out.available_icu_beds = String(src.availableIcuBeds);
    if (src.totalVentilators !== undefined) out.ventilators_total = String(src.totalVentilators);
    if (src.availableVentilators !== undefined) out.available_ventilators = String(src.availableVentilators);
    if (src.status !== undefined) {
      out.status = src.status;
      out.is_active = src.status === 'active' ? 'True' : 'False';
    }
    return out;
  }

  if (collectionName === 'ambulances') {
    assign('driverName', 'driver_name');
    assign('driverPhone', 'driver_phone');
    assign('currentLocation', 'area');
    assign('status', 'status');
    assign('lat', 'current_lat', (v) => String(v));
    assign('lng', 'current_lng', (v) => String(v));
    if (src.lastUpdated !== undefined) out.last_updated = src.lastUpdated;
    if (src.id && src.id !== src.recordId) out.registration_number = src.id;
    return { ...out, ...(src.status ? { status: src.status } : {}) };
  }

  if (collectionName === 'patients') {
    assign('name', 'full_name');
    assign('status', 'status');
    assign('assignedBed', 'assigned_bed');
    assign('assignedICU', 'assigned_icu');
    assign('assignedVentilator', 'assigned_ventilator');
    assign('timeline', 'timeline');
    assign('severity', 'severity');
    return out;
  }

  if (collectionName === 'emergencies') {
    assign('status', 'status');
    if (src.status === 'resolved') out.status = 'completed';
    if (src.status === 'in_progress') out.status = 'dispatched';
    return out;
  }

  if (collectionName === 'notifications') {
    if (src.read !== undefined) {
      out.read = src.read;
      out.is_read = src.read ? 'True' : 'False';
    }
    Object.entries(src).forEach(([k, v]) => {
      if (!['read', 'id'].includes(k) && v !== undefined) out[k] = v;
    });
    return out;
  }

  Object.entries(src).forEach(([k, v]) => {
    if (v !== undefined) out[k] = v;
  });
  return out;
}

async function findDoc(collectionName, id) {
  const name = firestoreName(collectionName);
  const direct = await withReadTimeout(getDoc(doc(db, name, id)), `Loading ${collectionName}`);
  recordFirestoreRead();
  if (direct.exists()) return direct;

  const byId = await withReadTimeout(
    getDocs(query(collection(db, name), where('id', '==', id), limit(1))),
    `Finding ${collectionName}`,
  );
  recordFirestoreRead();
  if (!byId.empty) return byId.docs[0];

  if (collectionName === 'hospitals') {
    const byRecordId = await withReadTimeout(
      getDocs(query(collection(db, name), where('recordId', '==', id), limit(1))),
      'Finding hospital',
    );
    recordFirestoreRead();
    if (!byRecordId.empty) return byRecordId.docs[0];
  }

  if (collectionName === 'ambulances') {
    const byReg = await withReadTimeout(
      getDocs(query(collection(db, name), where('registration_number', '==', id), limit(1))),
      'Finding ambulance',
    );
    recordFirestoreRead();
    if (!byReg.empty) return byReg.docs[0];
  }
  return null;
}

export async function dbGetAll(collectionName, maxDocs = 100) {
  if (collectionName === 'ambulances') await ensureDrivers();
  const snap = await withReadTimeout(
    getDocs(query(collection(db, firestoreName(collectionName)), limit(maxDocs))),
    `Loading ${collectionName}`,
  );
  recordFirestoreRead();
  reportDataQuery(collectionName, `limit(${maxDocs})`, snap.size, null);
  return docsToList(collectionName, snap);
}

export async function dbGetById(collectionName, id) {
  if (!id) return null;
  if (collectionName === 'blood_inventory') {
    const [bankId, group] = String(id).split('__');
    const found = await findDoc('blood_inventory', bankId);
    if (!found) return null;
    return mapBloodBanks(found.id, found.data() || {}).find((r) => r.group === group) || null;
  }
  if (collectionName === 'ambulances') await ensureDrivers();
  const found = await findDoc(collectionName, id);
  if (!found) return null;
  return mapDoc(collectionName, found.id, found.data() || {});
}

export async function dbAdd(collectionName, payload) {
  const name = firestoreName(collectionName);
  const patch = toFirestorePatch(collectionName, payload);
  const createdAt = new Date().toISOString();
  const ref = await addDoc(collection(db, name), { created_at: createdAt, createdAt, ...patch });
  if (!patch.id) {
    try { await updateDoc(ref, { id: ref.id }); } catch (err) {
      console.warn('[data] Failed to store generated document id.', err);
    }
  }
  const saved = await getDoc(ref);
  recordFirestoreRead();
  if (collectionName === 'blood_inventory') {
    return mapBloodBanks(saved.id, saved.data() || {})[0];
  }
  return mapDoc(collectionName, saved.id, saved.data() || {});
}

export async function dbUpdate(collectionName, id, patch) {
  if (collectionName === 'blood_inventory') {
    const [bankId, group] = String(id).split('__');
    const found = await findDoc('blood_inventory', bankId);
    if (!found) throw new Error('Record not found');
    const field = BLOOD_STOCK_FIELDS[group];
    if (!field) throw new Error('Unknown blood group');
    await updateDoc(found.ref, {
      [field]: String(patch.units ?? 0),
      last_updated: new Date().toISOString(),
    });
    const saved = await getDoc(found.ref);
    recordFirestoreRead();
    return mapBloodBanks(saved.id, saved.data() || {}).find((r) => r.group === group);
  }

  const found = await findDoc(collectionName, id);
  if (!found) throw new Error('Record not found');
  const payload = toFirestorePatch(collectionName, patch);
  payload.updated_at = new Date().toISOString();
  payload.updatedAt = payload.updated_at;
  await updateDoc(found.ref, payload);
  const saved = await getDoc(found.ref);
  recordFirestoreRead();
  if (collectionName === 'ambulances') await ensureDrivers();
  return mapDoc(collectionName, saved.id, saved.data() || {});
}

export async function dbDelete(collectionName, id) {
  const found = await findDoc(collectionName, id);
  if (!found) throw new Error('Record not found');
  await deleteDoc(found.ref);
  return true;
}

async function resolveHospitalRef(hospitalId) {
  if (!hospitalId) return null;
  const direct = await withReadTimeout(getDoc(doc(db, 'hospitals', hospitalId)), 'Finding hospital');
  recordFirestoreRead();
  if (direct.exists()) {
    canonicalHospitalIds.set(hospitalId, direct.id);
    return direct;
  }
  for (const field of ['id', 'recordId']) {
    const snap = await withReadTimeout(
      getDocs(query(collection(db, 'hospitals'), where(field, '==', hospitalId), limit(1))),
      'Finding hospital',
    );
    recordFirestoreRead();
    if (!snap.empty) {
      canonicalHospitalIds.set(hospitalId, snap.docs[0].id);
      return snap.docs[0];
    }
  }
  return null;
}

async function canonicalHospitalId(hospitalId) {
  if (canonicalHospitalIds.has(hospitalId)) return canonicalHospitalIds.get(hospitalId);
  const found = await resolveHospitalRef(hospitalId);
  return found?.id || hospitalId;
}

function scopedQueries(collectionName, hospitalId) {
  const name = firestoreName(collectionName);
  if (collectionName === 'hospitals') return null;
  const makeSingleQuery = (field, maxDocs) => ({
    ref: query(collection(db, name), where(field, '==', hospitalId), limit(maxDocs)),
    filters: [{ field, value: hospitalId }],
    maxDocs,
  });
  const makeOrQuery = (fields, maxDocs) => ({
    ref: query(
      collection(db, name),
      or(...fields.map((field) => where(field, '==', hospitalId))),
      limit(maxDocs),
    ),
    filters: fields.map((field) => ({ field, value: hospitalId })),
    maxDocs,
  });
  if (collectionName === 'blood_inventory') {
    return [
      makeSingleQuery('hospitalId', QUERY_LIMITS.bloodInventory),
      makeSingleQuery('hospital_id', QUERY_LIMITS.bloodInventory),
    ];
  }
  if (collectionName === 'patients') {
    return [
      makeSingleQuery('assignedHospitalId', QUERY_LIMITS.patients),
      makeSingleQuery('hospital_id', QUERY_LIMITS.patients),
      makeSingleQuery('hospitalId', QUERY_LIMITS.patients),
    ];
  }
  if (collectionName === 'blood_requests') {
    return [
      makeSingleQuery('hospitalId', QUERY_LIMITS.bloodRequests),
      makeSingleQuery('hospital_id', QUERY_LIMITS.bloodRequests),
    ];
  }
  if (collectionName === 'notifications') {
    return [
      makeSingleQuery('hospital_id', QUERY_LIMITS.notifications),
      makeSingleQuery('hospitalId', QUERY_LIMITS.notifications),
    ];
  }
  if (collectionName === 'ambulances') {
    return [makeOrQuery(['assignedHospitalId', 'hospital_id', 'hospitalId'], QUERY_LIMITS.ambulances)];
  }
  return [{ ref: query(collection(db, name), limit(QUERY_LIMITS.default)), filters: [], maxDocs: QUERY_LIMITS.default }];
}

function queryFilterLabel(collectionName, hospitalId) {
  if (collectionName === 'hospitals') return `documentId == ${hospitalId} or id/recordId == ${hospitalId}`;
  if (collectionName === 'ambulances') return `assignedHospitalId/hospital_id/hospitalId == ${hospitalId}, limit(${QUERY_LIMITS.ambulances})`;
  if (collectionName === 'patients') return `assignedHospitalId/hospital_id/hospitalId == ${hospitalId}, limit(${QUERY_LIMITS.patients})`;
  if (collectionName === 'blood_inventory') return `hospitalId/hospital_id == ${hospitalId}, limit(${QUERY_LIMITS.bloodInventory})`;
  if (collectionName === 'blood_requests') return `hospitalId/hospital_id == ${hospitalId}, limit(${QUERY_LIMITS.bloodRequests})`;
  if (collectionName === 'notifications') return `hospital_id/hospitalId == ${hospitalId}, limit(${QUERY_LIMITS.notifications})`;
  return `limit(${QUERY_LIMITS.default})`;
}

function queryDiagnosticFilters(queryInfo) {
  return queryInfo.filters.length
    ? queryInfo.filters.map(({ field, value }) => `${field} == ${JSON.stringify(value)}`).join(' OR ')
    : '(no field filter)';
}

function mergeSnapshots(collectionName, snapshots) {
  const byId = new Map();
  snapshots.forEach((snap) => normalizeQuerySnapshot(snap).docs.forEach((d) => byId.set(d.id, d)));
  return docsToList(collectionName, { docs: [...byId.values()] });
}

function invokeSubscriber(collectionName, listener, list, error) {
  clearTimeout(listener.timeout);
  listener.timeout = null;
  try {
    listener.callback(list, error);
  } catch (callbackError) {
    console.error(`[data] ${collectionName} subscriber callback failed.`, callbackError);
    if (error) return;
    const deliveryError = new Error(`Could not process ${collectionName} data.`);
    deliveryError.code = 'firestore/subscriber-callback';
    deliveryError.cause = callbackError;
    try {
      listener.callback(null, deliveryError);
    } catch (errorCallbackError) {
      console.error(`[data] ${collectionName} subscriber error callback failed.`, errorCallbackError);
    }
  }
}

function startSharedSubscription(key, collectionName, hospitalId) {
  const entry = {
    listeners: new Set(),
    snapshots: [],
    errors: [],
    received: false,
    value: null,
    error: null,
    mappingError: null,
    closed: false,
    unsubs: [],
    logged: false,
    cleanupTimer: null,
  };
  sharedSubscriptions.set(key, entry);
  const emit = () => {
    if (entry.closed) return;
    let list;
    try {
      list = collectionName === 'hospitals'
        ? (entry.snapshots[0] ? docsToList(collectionName, entry.snapshots[0]) : [])
        : mergeSnapshots(collectionName, entry.snapshots);
    } catch (err) {
      entry.received = true;
      entry.value = null;
      entry.mappingError = err;
      entry.error = err;
      console.error(`[data] Failed to map ${collectionName} snapshot.`, err);
      reportDataQuery(collectionName, queryFilterLabel(collectionName, hospitalId), null, err);
      entry.listeners.forEach((listener) => invokeSubscriber(collectionName, listener, null, err));
      return;
    }
    entry.received = true;
    entry.value = list;
    entry.mappingError = null;
    entry.error = entry.errors.find(Boolean) || null;
    const first = list[0];
    const rawSample = entry.snapshots.find((snap) => snap?.docs?.length)?.docs[0];
    const rawData = rawSample?.data?.() || {};
    const rawHospitalId = rawData.hospitalId ?? rawData.hospital_id ?? rawData.assignedHospitalId;
    reportDataQuery(collectionName, queryFilterLabel(collectionName, hospitalId), list.length, entry.error, {
      documentId: first?.docId || first?.id || null,
      documentFieldId: first?.recordId || first?.id || null,
      sampleKeys: Object.keys(rawData),
      sampleHospitalId: rawHospitalId == null ? null : String(rawHospitalId),
    });
    if (!entry.logged) {
      entry.logged = true;
      console.log(`[data] ${collectionName} ${list.length} docs (${queryFilterLabel(collectionName, hospitalId)})`);
    }
    entry.listeners.forEach((listener) => invokeSubscriber(collectionName, listener, entry.error ? null : list, entry.error));
  };
  const fail = (index, err) => {
    if (entry.closed) return;
    entry.errors[index] = err;
    entry.error = entry.errors.find(Boolean) || err;
    reportDataQuery(collectionName, queryFilterLabel(collectionName, hospitalId), null, err);
    entry.listeners.forEach((listener) => invokeSubscriber(collectionName, listener, null, entry.error));
  };
  const attachSnapshot = (refOrQuery, index, queryInfo = null) => {
    if (entry.closed) return;
    const unsubscribe = onSnapshot(refOrQuery, (snap) => {
      if (entry.closed) return;
      entry.snapshots[index] = snap;
      entry.errors[index] = null;
      recordFirestoreRead();
      if (queryInfo) {
        console.log(`[data] Query ${collectionName} (${firestoreName(collectionName)}): ${queryDiagnosticFilters(queryInfo)}, limit(${queryInfo.maxDocs}); result count: ${snap.size}`);
      }
      emit();
    }, (err) => {
      if (queryInfo) {
        console.error(`[data] Query ${collectionName} (${firestoreName(collectionName)}): ${queryDiagnosticFilters(queryInfo)}, limit(${queryInfo.maxDocs}); failed.`, err);
      }
      fail(index, err);
    });
    if (entry.closed) unsubscribe();
    else entry.unsubs.push(unsubscribe);
  };

  const attach = async () => {
    try {
      if (collectionName === 'hospitals') {
        const found = await resolveHospitalRef(hospitalId);
        if (entry.closed) return;
        if (!found) {
          emit();
          return;
        }
        attachSnapshot(found.ref, 0);
      } else {
        const scopedId = await canonicalHospitalId(hospitalId);
        if (entry.closed) return;
        const queries = scopedQueries(collectionName, scopedId);
        queries.forEach((queryInfo, index) => {
          attachSnapshot(queryInfo.ref, index, queryInfo);
        });
      }
    } catch (err) {
      fail(0, err);
    }
  };
  attach();
  return entry;
}

export function dbSubscribe(collectionName, callback, hospitalId = '') {
  const key = `${collectionName}:${hospitalId}`;
  const entry = sharedSubscriptions.get(key) || startSharedSubscription(key, collectionName, hospitalId);
  if (entry.cleanupTimer) {
    clearTimeout(entry.cleanupTimer);
    entry.cleanupTimer = null;
  }
  const listener = { callback, timeout: null };
  entry.listeners.add(listener);
  if (entry.error) {
    invokeSubscriber(collectionName, listener, null, entry.error);
  } else if (entry.received) {
    invokeSubscriber(collectionName, listener, entry.value, null);
  } else {
    listener.timeout = setTimeout(() => {
      listener.timeout = null;
      const err = new Error('Still loading - slow connection');
      err.code = 'firestore/timeout';
      reportDataQuery(collectionName, queryFilterLabel(collectionName, hospitalId), null, err);
      invokeSubscriber(collectionName, listener, null, err);
    }, READ_TIMEOUT_MS);
  }
  return () => {
    if (listener.unsubscribed) return;
    listener.unsubscribed = true;
    clearTimeout(listener.timeout);
    entry.listeners.delete(listener);
    if (entry.listeners.size) return;
    entry.cleanupTimer = setTimeout(() => {
      entry.cleanupTimer = null;
      if (entry.listeners.size) return;
      entry.closed = true;
      entry.unsubs.forEach((unsub) => unsub());
      if (sharedSubscriptions.get(key) === entry) {
        clearDataQuery(collectionName, queryFilterLabel(collectionName, hospitalId));
        sharedSubscriptions.delete(key);
      }
    }, 0);
  };
}

export async function findUserProfile({ uid, email }) {
  if (uid) {
    const byUid = await withReadTimeout(getDoc(doc(db, 'users', uid)), 'Loading user profile');
    recordFirestoreRead();
    if (byUid.exists()) return mapUser(byUid.id, byUid.data() || {});
  }
  if (email) {
    const byEmail = await withReadTimeout(
      getDocs(query(collection(db, 'users'), where('email', '==', email), limit(1))),
      'Finding user profile',
    );
    recordFirestoreRead();
    if (!byEmail.empty) {
      const d = byEmail.docs[0];
      return mapUser(d.id, d.data() || {});
    }
  }
  return null;
}

export async function defaultHospitalId() {
  try {
    const hospitals = await withReadTimeout(
      getDocs(query(collection(db, 'hospitals'), limit(1))),
      'Finding a default hospital',
    );
    recordFirestoreRead();
    if (!hospitals.empty) {
      const d = hospitals.docs[0];
      return d.data()?.id || d.id;
    }
  } catch (err) {
    console.warn('[data] Failed to find a default hospital.', err);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Atomic bed / ICU / ventilator counters (Firestore transaction, no lost updates)
// deltas example: { availableBeds: -1, availableVentilators: +1 }
// ---------------------------------------------------------------------------
export async function dbAdjustHospital(id, deltas) {
  const found = await findDoc('hospitals', id);
  if (!found) throw new Error('Hospital record not found.');
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(found.ref);
    const h = mapHospital(snap.id, snap.data() || {});
    const specs = {
      availableBeds: { field: 'beds_available', max: h.totalBeds, label: 'beds' },
      availableIcuBeds: { field: 'available_icu_beds', max: h.icuBeds, label: 'ICU beds' },
      availableVentilators: { field: 'available_ventilators', max: h.totalVentilators, label: 'ventilators' },
    };
    const patch = {};
    const next = { ...h };
    for (const [key, delta] of Object.entries(deltas)) {
      const spec = specs[key];
      if (!spec || !delta) continue;
      const value = h[key] + delta;
      if (value < 0) throw new Error(`No available ${spec.label}.`);
      next[key] = Math.min(spec.max, value);
      patch[spec.field] = String(next[key]);
    }
    if (Object.keys(patch).length) {
      patch.updated_at = new Date().toISOString();
      tx.update(found.ref, patch);
    }
    return next;
  });
}

// Atomically allocate a bed and admit a patient. Repeated calls for the same
// patient and bed are idempotent and never decrement the counter twice.
export async function dbAllocatePatientBed(patientId, hospitalId, bedId, bedType = 'general') {
  if (!bedId?.trim()) throw new Error('Enter a bed number first.');
  const patientRef = await findDoc('patients', patientId);
  const hospitalRef = await findDoc('hospitals', hospitalId);
  if (!patientRef) throw new Error('Patient record not found.');
  if (!hospitalRef) throw new Error('Hospital record not found.');

  return runTransaction(db, async (tx) => {
    const patientSnap = await tx.get(patientRef.ref);
    const hospitalSnap = await tx.get(hospitalRef.ref);
    if (!patientSnap.exists() || !hospitalSnap.exists()) throw new Error('Allocation record unavailable.');

    const patient = patientSnap.data() || {};
    const hospital = mapHospital(hospitalSnap.id, hospitalSnap.data() || {});
    const normalizedType = String(bedType).toLowerCase();
    const field = normalizedType === 'icu'
      ? 'available_icu_beds'
      : normalizedType === 'ventilator'
        ? 'available_ventilators'
        : 'beds_available';
    const available = normalizedType === 'icu'
      ? hospital.availableIcuBeds
      : normalizedType === 'ventilator'
        ? hospital.availableVentilators
        : hospital.availableBeds;
    const existingBed = pick(patient, 'assignedBed', 'assigned_bed');

    if (existingBed === bedId && mapPatientStatus(patient) === 'admitted') {
      return mapPatient(patientSnap.id, patient);
    }
    if (available <= 0) throw new Error(`No available ${normalizedType === 'general' ? 'beds' : `${normalizedType} capacity`}.`);

    const timeline = Array.isArray(patient.timeline) ? patient.timeline : [];
    tx.update(hospitalSnap.ref, {
      [field]: String(Math.max(0, available - 1)),
      updated_at: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    tx.update(patientSnap.ref, {
      status: 'admitted',
      assignedBed: bedId,
      assigned_bed: bedId,
      ...(normalizedType === 'icu' ? { assignedICU: true, assigned_icu: true } : {}),
      ...(normalizedType === 'ventilator'
        ? { assignedVentilator: true, assigned_ventilator: true }
        : {}),
      timeline: [...timeline, { ts: new Date().toISOString(), event: `Assigned ${normalizedType} bed ${bedId}; admitted` }],
      updated_at: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    return mapPatient(patientSnap.id, {
      ...patient,
      status: 'admitted',
      assignedBed: bedId,
      assigned_bed: bedId,
    });
  });
}

export async function dbRecordPatientDecision(
  patientDocId,
  hospitalId,
  { action, decisionBy = 'staff', decisionReason = '', preferredBedTypes = [] },
) {
  if (!patientDocId || !hospitalId) throw new Error('Patient and hospital IDs are required.');
  if (!['accept', 'reject'].includes(action)) throw new Error('Unsupported hospital decision.');
  if (!['staff', 'auto'].includes(decisionBy)) throw new Error('Unsupported decision source.');

  const patientRef = doc(db, firestoreName('patients'), patientDocId);
  const hospitalRef = doc(db, firestoreName('hospitals'), hospitalId);
  return runTransaction(db, async (tx) => {
    const patientSnap = await tx.get(patientRef);
    if (!patientSnap.exists()) throw new Error('Patient record not found.');

    const patient = patientSnap.data() || {};
    if (patient.hospitalDecision) {
      return {
        applied: false,
        hospitalDecision: patient.hospitalDecision,
        decisionBy: patient.decisionBy || null,
        decisionReason: patient.decisionReason || null,
        bedType: patient.bedType || null,
        bedLabel: patient.bedLabel || null,
      };
    }

    const assignedHospitalId = asString(pick(patient, 'assignedHospitalId', 'hospital_id', 'hospitalId'));
    if (assignedHospitalId !== hospitalId) {
      throw new Error('Patient is not assigned to the selected hospital.');
    }

    const now = new Date().toISOString();
    if (decisionBy === 'auto') {
      const createdAt = pick(patient, 'createdAt', 'created_at');
      const createdMillis = typeof createdAt === 'number'
        ? (createdAt < 1e12 ? createdAt * 1000 : createdAt)
        : Date.parse(createdAt);
      if (!Number.isFinite(createdMillis) || Date.now() - createdMillis > 15 * 60 * 1000) {
        throw new Error('Automatic decision skipped because the patient alert is older than 15 minutes.');
      }
    }

    let hospitalDecision = decisionBy === 'auto' ? 'auto_rejected' : 'rejected';
    let reason = decisionReason || (decisionBy === 'auto' ? 'No bed available' : 'Rejected by hospital staff');
    let bedType;
    let bedLabel;
    if (action === 'accept') {
      const hospitalSnap = await tx.get(hospitalRef);
      if (!hospitalSnap.exists()) throw new Error('Hospital record not found.');
      const hospital = mapHospital(hospitalSnap.id, hospitalSnap.data() || {});
      bedType = preferredBedTypes.find((type) => (
        ['icu', 'emergency', 'general'].includes(type)
        && (type === 'icu' ? hospital.availableIcuBeds > 0 : hospital.availableBeds > 0)
      ));
      if (bedType) {
        hospitalDecision = decisionBy === 'auto' ? 'auto_accepted' : 'accepted';
        reason = decisionBy === 'auto' ? 'Accepted automatically based on bed availability' : 'Accepted by hospital staff';
        bedLabel = bedType === 'icu' ? 'ICU' : bedType === 'emergency' ? 'Emergency' : 'General';
      } else if (decisionBy !== 'auto') {
        throw new Error('No suitable bed is available.');
      } else {
        reason = 'No bed available';
      }
    }

    const timeline = Array.isArray(patient.timeline) ? patient.timeline : [];
    const event = hospitalDecision.endsWith('rejected')
      ? `Patient ${decisionBy === 'auto' ? 'automatically ' : ''}rejected: ${reason}`
      : `Patient ${decisionBy === 'auto' ? 'automatically ' : ''}accepted; ${bedLabel} bed assigned`;
    const patch = {
      hospitalDecision,
      decisionBy,
      decisionReason: reason,
      decidedAt: now,
      updatedAt: now,
      timeline: [...timeline, { ts: now, event }],
    };
    if (decisionBy === 'staff') patch.acknowledgedAt = now;
    if (hospitalDecision.endsWith('accepted')) {
      patch.bedType = bedType;
      patch.bedLabel = bedLabel;
      patch.bedAssignedAt = now;
      patch.bedAssignedBy = decisionBy;
    }
    tx.update(patientRef, patch);
    return { applied: true, hospitalDecision, bedType: bedType || null, bedLabel: bedLabel || null };
  });
}

// Idempotent write used for de-duplicated auto alerts (same key => same doc).
export async function dbCreateOnce(collectionName, key, payload) {
  const ref = doc(db, firestoreName(collectionName), key);
  const existing = await getDoc(ref);
  recordFirestoreRead();
  if (existing.exists()) return false;
  const now = new Date().toISOString();
  const patch = toFirestorePatch(collectionName, payload);
  await setDoc(ref, { id: key, created_at: now, createdAt: now, ...patch });
  return true;
}

// ---------------------------------------------------------------------------
// Live ambulance GPS from Firebase Realtime Database.
// Expected shape (written by the Driver App):
//   /ambulance_locations/<ambulanceId> = { lat, lng, heading?, updated_at? }
// ---------------------------------------------------------------------------
export const LIVE_LOCATION_PATH = import.meta.env.VITE_RTDB_LOCATION_PATH || 'ambulance_locations';

export function subscribeAmbulanceLocations(callback) {
  return onValue(
    rtRef(rtdb, LIVE_LOCATION_PATH),
    (snap) => {
      const out = {};
      Object.entries(snap.val() || {}).forEach(([id, loc]) => {
        const lat = Number(loc?.lat ?? loc?.latitude);
        const lng = Number(loc?.lng ?? loc?.lon ?? loc?.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          out[id] = { lat, lng, heading: Number(loc.heading ?? 0) || 0, updatedAt: loc.updated_at ?? loc.timestamp ?? null };
        }
      });
      callback(out);
    },
    (error) => callback(null, error),
  );
}
