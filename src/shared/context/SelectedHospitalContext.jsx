import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { dbGetAll } from '../data/db';
import { useAuth } from './AuthContext';

const SelectedHospitalContext = createContext(null);
const STORAGE_KEY = 'lifeline_selected_hospital';
const HOSPITALS_QUERY_LIMIT = 100;

function readStoredSelection() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeSelection(id) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage can be unavailable in private browsing; keep the in-memory choice.
  }
}

function clearStoredSelection() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

export function SelectedHospitalProvider({ children }) {
  const { user } = useAuth();
  const [hospitals, setHospitals] = useState(null);
  const [selectedHospitalId, setSelectedHospitalId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestStarted = useRef(false);
  const requestInFlight = useRef(null);

  const loadHospitals = useCallback(() => {
    if (requestInFlight.current) return requestInFlight.current;
    if (requestStarted.current) return Promise.resolve();
    requestStarted.current = true;
    setLoading(true);
    setError(null);

    const request = Promise.resolve().then(async () => {
      try {
        const list = await dbGetAll('hospitals', HOSPITALS_QUERY_LIMIT);
        setHospitals(list);

        const savedId = readStoredSelection();
        const saved = list.find((hospital) => hospital.docId === savedId);
        const own = list.find((hospital) =>
          [hospital.docId, hospital.id, hospital.recordId].some((id) => id === user?.hospitalId),
        );
        const initial = saved || own || null;
        const canonicalId = initial?.docId || null;
        setSelectedHospitalId(canonicalId);
        if (canonicalId) storeSelection(canonicalId);
        else clearStoredSelection();
      } catch (loadError) {
        requestStarted.current = false;
        console.error('[data] Failed to load Firestore collection "hospitals".', loadError);
        setError(loadError);
      } finally {
        setLoading(false);
        requestInFlight.current = null;
      }
    });
    requestInFlight.current = request;
    return request;
  }, [user]);

  useEffect(() => {
    if (user?.uid) loadHospitals();
  }, [user?.uid, loadHospitals]);

  const selectHospital = useCallback((id) => {
    if (!hospitals?.some((hospital) => hospital.docId === id)) return;
    setSelectedHospitalId(id);
    storeSelection(id);
  }, [hospitals]);

  const retry = useCallback(() => {
    requestStarted.current = false;
    return loadHospitals();
  }, [loadHospitals]);

  const selectedHospital = hospitals?.find((hospital) => hospital.docId === selectedHospitalId) || null;
  const value = useMemo(() => ({
    hospitals: hospitals || [],
    selectedHospital,
    selectedHospitalId,
    selectHospital,
    loading,
    error,
    retry,
  }), [hospitals, selectedHospital, selectedHospitalId, selectHospital, loading, error, retry]);

  return (
    <SelectedHospitalContext.Provider value={value}>
      {children}
    </SelectedHospitalContext.Provider>
  );
}

export function useSelectedHospital() {
  const context = useContext(SelectedHospitalContext);
  if (!context) throw new Error('useSelectedHospital must be used within SelectedHospitalProvider');
  return context;
}
