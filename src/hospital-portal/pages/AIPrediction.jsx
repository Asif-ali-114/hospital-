import { useEffect, useMemo, useState } from 'react';
import { Sparkles, RefreshCw, AlertTriangle, Clock } from 'lucide-react';
import Card from '../../shared/components/Card';
import Button from '../../shared/components/Button';
import { Field, Select } from '../../shared/components/Field';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { dbSubscribe, dbAdd } from '../../shared/data/db';
import { requestAIPrediction } from '../../shared/data/aiClient';
import { forecastDemand } from '../../shared/utils/analytics';
import { fmtDateTime } from '../../shared/utils/format';
import { ErrorState } from '../../shared/components/States';

const PREDICTION_TYPES = [
  { value: 'hospital_load', label: 'Hospital Load & Shortage Forecast', needsPatient: false },
  { value: 'priority', label: 'Patient Priority', needsPatient: true },
  { value: 'severity', label: 'Emergency Severity (triage)', needsPatient: true },
  { value: 'bed_requirement', label: 'Bed Requirement', needsPatient: true },
  { value: 'icu_requirement', label: 'ICU Requirement', needsPatient: true },
  { value: 'eta', label: 'Estimated Arrival', needsPatient: true },
];
const LEVEL = { high: 'bg-red-100 text-red-700', critical: 'bg-red-100 text-red-700', medium: 'bg-amber-100 text-amber-700', moderate: 'bg-amber-100 text-amber-700', low: 'bg-emerald-100 text-emerald-700' };
const pretty = (k) => k.replace(/_/g, ' ');

export default function AIPrediction() {
  const { selectedHospitalId } = useSelectedHospital();
  const [patients, setPatients] = useState([]);
  const [hospital, setHospital] = useState(null);
  const [patientId, setPatientId] = useState('');
  const [predType, setPredType] = useState('hospital_load');
  const [state, setState] = useState({ status: 'idle', result: null, error: null, requestedAt: null });
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    const u1 = dbSubscribe('patients', (list, err) => {
      if (err) { setLoadError(err); return; }
      setPatients(list);
      setPatientId((cur) => cur || list[0]?.id || '');
    }, selectedHospitalId);
    const u2 = dbSubscribe('hospitals', (l, err) => { if (err) setLoadError(err); else setHospital(l[0] || null); }, selectedHospitalId);
    return () => { u1(); u2(); };
  }, [selectedHospitalId]);

  const type = PREDICTION_TYPES.find((t) => t.value === predType);
  const forecast = useMemo(() => (hospital ? forecastDemand(patients, hospital) : null), [patients, hospital]);

  const runPrediction = async () => {
    const patient = type.needsPatient ? patients.find((p) => p.id === patientId) : null;
    const requestedAt = new Date().toISOString();
    setState({ status: 'loading', result: null, error: null, requestedAt });
    const context = hospital && {
      hospital: {
        id: selectedHospitalId, name: hospital.name, lat: hospital.lat, lng: hospital.lng,
        totalBeds: hospital.totalBeds, availableBeds: hospital.availableBeds, icuBeds: hospital.icuBeds, availableIcuBeds: hospital.availableIcuBeds,
        totalVentilators: hospital.totalVentilators, availableVentilators: hospital.availableVentilators,
      },
      incoming: patients.filter((p) => p.status === 'incoming').length,
      criticalActive: patients.filter((p) => p.severity === 'critical' && !['discharged', 'cancelled'].includes(p.status)).length,
      hourlyArrivals: forecast?.hourly || [],
    };
    try {
      const result = await requestAIPrediction({ patient, predictionType: predType, hospitalId: selectedHospitalId, context });
      setState({ status: 'success', result, error: null, requestedAt: new Date().toISOString() });
      await dbAdd('ai_predictions', { patientId: patient?.id || '', predictionType: predType, result, requestedAt }).catch(() => {});
    } catch (err) {
      setState({ status: 'error', result: null, error: err.message, requestedAt: new Date().toISOString() });
      await dbAdd('ai_predictions', { patientId: patient?.id || '', predictionType: predType, error: err.message, requestedAt }).catch(() => {});
    }
  };

  const r = state.result;
  if (loadError) return <ErrorState message={loadError.message} onRetry={() => window.location.reload()} />;
  return (
    <div className="max-w-2xl space-y-6">
      <Card>
        <div className="flex items-center gap-2 mb-5">
          <Sparkles size={20} className="text-lifeline-red" />
          <h3 className="font-bold text-lg">Request AI Prediction</h3>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Prediction Type">
            <Select value={predType} onChange={(e) => setPredType(e.target.value)}>
              {PREDICTION_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="Patient" hint={type.needsPatient ? undefined : 'Not needed — uses hospital-wide data'}>
            <Select value={patientId} onChange={(e) => setPatientId(e.target.value)} disabled={!type.needsPatient}>
              {patients.length === 0 && <option value="">No patients available</option>}
              {patients.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
            </Select>
          </Field>
        </div>
        <Button icon={Sparkles} onClick={runPrediction} loading={state.status === 'loading'} disabled={type.needsPatient && !patientId}>
          Get AI Prediction
        </Button>
      </Card>

      {state.status !== 'idle' && (
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold">Prediction Result</h3>
            {state.requestedAt && <span className="text-xs text-lifeline-sub flex items-center gap-1"><Clock size={12} /> {fmtDateTime(state.requestedAt)}</span>}
          </div>

          {state.status === 'loading' && (
            <div className="flex items-center gap-3 text-lifeline-sub py-6 justify-center">
              <RefreshCw size={18} className="animate-spin text-lifeline-red" /> Contacting AI service…
            </div>
          )}

          {state.status === 'error' && (
            <div className="flex flex-col items-center text-center gap-3 py-6">
              <div className="w-11 h-11 rounded-full bg-amber-50 flex items-center justify-center"><AlertTriangle size={20} className="text-amber-600" /></div>
              <p className="font-semibold text-lifeline-ink">AI service is currently unavailable.</p>
              <p className="text-sm text-lifeline-sub max-w-sm">{state.error !== 'AI service is currently unavailable.' ? state.error : 'Start the backend (see backend/README) and set VITE_AI_API_URL. The dashboard demand forecast still works without it.'}</p>
              <Button variant="outline" size="sm" icon={RefreshCw} onClick={runPrediction}>Retry</Button>
            </div>
          )}

          {state.status === 'success' && (r?.summary ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 flex-wrap">
                {r.level && <span className={`px-3 py-1 rounded-full text-xs font-bold uppercase ${LEVEL[String(r.level).toLowerCase()] || 'bg-slate-100 text-slate-600'}`}>{r.label || r.type}: {r.level}</span>}
                {r.score != null && <span className="text-sm text-lifeline-sub">score {r.score}</span>}
              </div>
              <p className="text-sm font-medium">{r.summary}</p>
              {r.details && (
                <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  {Object.entries(r.details).map(([k, v]) => (
                    <div key={k}><dt className="text-xs font-bold uppercase text-lifeline-sub">{pretty(k)}</dt><dd className="font-medium">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>
                  ))}
                </dl>
              )}
              {r.method && <p className="text-xs text-lifeline-sub border-t border-lifeline-border pt-3">Method: {r.method}. Decision support only — a clinician makes the final call.</p>}
            </div>
          ) : (
            <pre className="bg-slate-50 rounded-lg p-4 text-xs overflow-x-auto">{JSON.stringify(r, null, 2)}</pre>
          ))}
        </Card>
      )}
    </div>
  );
}
