import { useEffect } from 'react';
import { dbSubscribe } from '../data/db';
import { createNotification, getForwardAlerts, sendExternal, NOTIFY_CONFIGURED } from '../data/notify';
import { getBloodStatus } from '../data/bloodGroups';
import { forecastDemand } from '../utils/analytics';

const BUCKET = 6 * 3600000; // same alert at most once per 6h per hospital (across all open tabs)

// Watches hospital resources and raises de-duplicated alerts (in-app, optionally SMS/email).
export function useAutoAlerts(selectedHospitalId) {
  useEffect(() => {
    const hid = selectedHospitalId;
    if (!hid) return undefined;
    const safe = String(hid).replace(/[^\w-]/g, '_');
    let hospital = null;
    let patients = [];
    let blood = [];
    let timer = null;

    const raise = async (key, type, severity, message) => {
      try {
        const created = await createNotification({ scope: 'hospital', type, severity, message, hospital_id: hid, auto: true }, key);
        if (created && severity === 'critical' && getForwardAlerts() && NOTIFY_CONFIGURED) {
          await sendExternal({
            channels: ['sms', 'email'],
            message: `[LIFELINE] ${message}`,
            subject: 'LIFELINE critical alert',
            recipients: { phones: [hospital?.emergencyContact].filter(Boolean), emails: [hospital?.email].filter(Boolean) },
          });
        }
      } catch (err) {
        console.warn('[data] Automatic alert failed.', err);
      }
    };

    const evaluate = () => {
      if (!hospital) return;
      const b = Math.floor(Date.now() / BUCKET);
      const k = (t) => `auto_${safe}_${t}_${b}`;
      if (hospital.icuBeds > 0 && hospital.availableIcuBeds <= 1) {
        raise(k('low_icu'), 'low_icu', hospital.availableIcuBeds === 0 ? 'critical' : 'high', `ICU capacity ${hospital.availableIcuBeds === 0 ? 'exhausted' : 'almost full'}: ${hospital.availableIcuBeds}/${hospital.icuBeds} ICU beds free.`);
      }
      if (hospital.totalBeds > 0 && hospital.availableBeds / hospital.totalBeds <= 0.1) {
        raise(k('low_beds'), 'low_beds', hospital.availableBeds === 0 ? 'critical' : 'high', `General beds nearly full: ${hospital.availableBeds}/${hospital.totalBeds} free.`);
      }
      if (hospital.totalVentilators > 0 && hospital.availableVentilators <= 1) {
        raise(k('low_vent'), 'low_ventilators', hospital.availableVentilators === 0 ? 'critical' : 'high', `Ventilators running out: ${hospital.availableVentilators}/${hospital.totalVentilators} free.`);
      }
      const crit = blood.filter((r) => getBloodStatus(r.units) === 'critical').map((r) => r.group);
      if (crit.length) raise(k('low_blood'), 'low_blood', 'critical', `Critical blood shortage: ${crit.join(', ')}.`);

      const fc = forecastDemand(patients, hospital);
      if (fc.enoughData && fc.risk === 'high') {
        raise(k('forecast'), 'demand_forecast', 'high', `Forecast: about ${Math.ceil(fc.expected)} arrivals expected in the next ${fc.horizonHours}h — bed/ICU shortage risk is high.`);
      }
      patients
        .filter((p) => p.severity === 'critical' && p.status === 'incoming' && Date.now() - new Date(p.createdAt || 0).getTime() < 86400000)
        .forEach((p) => raise(`auto_${safe}_critical_${String(p.id).replace(/[^\w-]/g, '_')}`, 'incoming_patient', 'critical',
          `Critical case incoming: ${p.name} — ${p.emergencyType}${p.eta != null ? ` (ETA ${p.eta} min)` : ''}.`));
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(evaluate, 1500); };

    const u1 = dbSubscribe('hospitals', (l) => { if (l) hospital = l[0] || null; schedule(); }, hid);
    const u2 = dbSubscribe('patients', (l) => { if (l) patients = l; schedule(); }, hid);
    const u3 = dbSubscribe('blood_inventory', (l) => { if (l) blood = l; schedule(); }, hid);
    return () => { clearTimeout(timer); u1(); u2(); u3(); };
  }, [selectedHospitalId]);
}
