import { useEffect, useMemo, useState } from 'react';
import { dbSubscribe, subscribeAmbulanceLocations } from '../data/db';

const STALE_LOCATION_AFTER_MS = 2 * 60 * 1000;
const LOCATION_AGE_REFRESH_MS = 15000;

function timestampMillis(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

// Ambulances merged with live GPS from the Realtime Database and linked to this hospital's patients.
export function useFleet(hospitalId) {
  const [fleetData, setFleetData] = useState(() => ({
    hospitalId,
    ambulances: null,
    patients: null,
    ambulanceError: null,
    patientError: null,
  }));
  const [locs, setLocs] = useState({});
  const [clock, setClock] = useState(() => Date.now());
  const currentFleetData = fleetData.hospitalId === hospitalId
    ? fleetData
    : { hospitalId, ambulances: null, patients: null, ambulanceError: null, patientError: null };

  useEffect(() => {
    const update = (patch) => setFleetData((current) => ({
      ...(current.hospitalId === hospitalId
        ? current
        : { hospitalId, ambulances: null, patients: null, ambulanceError: null, patientError: null }),
      ...patch,
    }));
    const u1 = dbSubscribe('ambulances', (l, err) => {
      update({ ambulanceError: err || null, ambulances: err ? [] : l || [] });
    }, hospitalId);
    const u2 = dbSubscribe('patients', (l, err) => {
      update({ patientError: err || null, patients: err ? [] : l || [] });
    }, hospitalId);
    const u3 = subscribeAmbulanceLocations((next, locationError) => {
      if (locationError) {
        console.error('[data] Ambulance GPS listener failed; keeping last known coordinates.', locationError);
        return;
      }
      setLocs((current) => ({ ...current, ...(next || {}) }));
    });
    return () => { u1(); u2(); u3(); };
  }, [hospitalId]);

  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), LOCATION_AGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const { ambulances, patients, ambulanceError, patientError } = currentFleetData;
  const fleet = useMemo(() => (ambulances || []).map((a) => {
    const ids = [a.id, a.docId, a.registrationNumber].filter(Boolean);
    const live = ids.map((i) => locs[i]).find(Boolean);
    const timestamp = live ? timestampMillis(live.updatedAt) : null;
    const timestampProvided = live && live.updatedAt != null && live.updatedAt !== '';
    const timestampValid = Number.isFinite(timestamp) && Number.isFinite(new Date(timestamp).getTime());
    const locationStale = Boolean(timestampProvided && (
      !timestampValid || clock - timestamp > STALE_LOCATION_AFTER_MS
    ));
    const lastSeenMinutes = locationStale && timestampValid
      ? Math.max(0, Math.floor((clock - timestamp) / 60000))
      : null;
    const liveUpdatedAt = timestampValid
      ? new Date(timestamp).toISOString()
      : live?.updatedAt || null;
    return {
      ...a,
      ...(live ? { lat: live.lat, lng: live.lng, heading: live.heading, lastUpdated: liveUpdatedAt } : {}),
      live: Boolean(live && !locationStale),
      locationStale,
      lastSeenMinutes,
      patient: (patients || []).find((p) =>
        (p.ambulanceId && ids.includes(p.ambulanceId))
        || [p.id, p.docId].includes(a.assignedPatientId),
      ) || null,
    };
  }), [ambulances, patients, locs, clock]);

  const mine = useMemo(() => fleet.filter((a) => a.assignedHospitalId === hospitalId || a.patient), [fleet, hospitalId]);

  return {
    loading: ambulances === null || patients === null,
    error: ambulanceError || patientError,
    fleet,
    mine,
    patients: patients || [],
  };
}
