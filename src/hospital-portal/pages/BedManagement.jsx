import { useEffect, useRef, useState } from 'react';
import { Save, RotateCcw, BedDouble, Wind } from 'lucide-react';
import Card from '../../shared/components/Card';
import Button from '../../shared/components/Button';
import { Field, Input } from '../../shared/components/Field';
import { Spinner, ErrorState } from '../../shared/components/States';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { useToast } from '../../shared/context/ToastContext';
import { dbSubscribe, dbUpdate } from '../../shared/data/db';
import { validateBedForm } from '../../shared/utils/validation';

const emptyForm = { totalBeds: '', availableBeds: '', icuBeds: '', availableIcuBeds: '', totalVentilators: '', availableVentilators: '' };
const FIELDS = Object.keys(emptyForm);
const pickForm = (h) => Object.fromEntries(FIELDS.map((k) => [k, h[k]]));

export default function BedManagement() {
  const { selectedHospitalId } = useSelectedHospital();
  const toast = useToast();
  const [status, setStatus] = useState('loading');
  const [hospital, setHospital] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(null);

  const dirtyRef = useRef(false);

  // Live: keep counts in sync when patients are admitted/discharged elsewhere (unless the user is mid-edit).
  useEffect(() => {
    const unsub = dbSubscribe('hospitals', (list, err) => {
      if (err) { setLoadError(err); setStatus('error'); return; }
      const h = list.find((x) => [x.id, x.recordId, x.docId].includes(selectedHospitalId));
      if (!h) { setStatus('error'); return; }
      setHospital(h);
      if (!dirtyRef.current) setForm(pickForm(h));
      setStatus('ready');
    }, selectedHospitalId);
    return unsub;
  }, [selectedHospitalId]);

  const dirty = hospital && (
    Number(form.totalBeds) !== hospital.totalBeds ||
    Number(form.availableBeds) !== hospital.availableBeds ||
    Number(form.icuBeds) !== hospital.icuBeds ||
    Number(form.availableIcuBeds) !== hospital.availableIcuBeds ||
    Number(form.totalVentilators) !== hospital.totalVentilators ||
    Number(form.availableVentilators) !== hospital.availableVentilators
  );
  dirtyRef.current = Boolean(dirty);

  const handleChange = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const handleCancel = () => {
    setForm(pickForm(hospital));
    setErrors({});
  };

  const handleSave = async () => {
    const e = validateBedForm(form);
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      const updated = await dbUpdate('hospitals', hospital.id, {
        totalBeds: Number(form.totalBeds), availableBeds: Number(form.availableBeds),
        icuBeds: Number(form.icuBeds), availableIcuBeds: Number(form.availableIcuBeds),
        totalVentilators: Number(form.totalVentilators), availableVentilators: Number(form.availableVentilators),
      });
      setHospital(updated);
      dirtyRef.current = false;
      setForm(pickForm(updated));
      toast.success('Bed availability updated. Dashboard statistics refreshed.');
    } catch {
      toast.error('Could not update beds. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const quickAdjust = async (field, delta) => {
    const next = Math.max(0, (form[field] === '' ? hospital[field] : Number(form[field])) + delta);
    setForm((f) => ({ ...f, [field]: next }));
  };

  if (status === 'loading') return <Spinner label="Loading bed data…" />;
  if (status === 'error') return <ErrorState message={loadError?.message || 'Hospital data could not be loaded.'} onRetry={() => window.location.reload()} />;

  const occupied = Math.max(0, (Number(form.totalBeds) || 0) - (Number(form.availableBeds) || 0));

  return (
    <div className="max-w-3xl space-y-6">
      <Card>
        <div className="flex items-center gap-2 mb-5">
          <BedDouble size={20} className="text-lifeline-red" />
          <h3 className="font-bold text-lg">General Ward Beds</h3>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Total Beds" required error={errors.totalBeds}>
            <Input type="number" min={0} value={form.totalBeds} onChange={handleChange('totalBeds')} error={errors.totalBeds} />
          </Field>
          <Field label="Available Beds" required error={errors.availableBeds}>
            <Input type="number" min={0} value={form.availableBeds} onChange={handleChange('availableBeds')} error={errors.availableBeds} />
          </Field>
        </div>
        <div className="flex items-center gap-2 mb-1">
          <Button variant="outline" size="sm" onClick={() => quickAdjust('availableBeds', -1)}>− Mark 1 Occupied</Button>
          <Button variant="outline" size="sm" onClick={() => quickAdjust('availableBeds', 1)}>+ Mark 1 Available</Button>
        </div>
        <p className="text-sm text-lifeline-sub mt-3">Currently occupied: <span className="font-bold text-lifeline-ink">{occupied}</span> beds</p>
      </Card>

      <Card>
        <div className="flex items-center gap-2 mb-5">
          <BedDouble size={20} className="text-lifeline-red" />
          <h3 className="font-bold text-lg">ICU Beds</h3>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Total ICU Beds" required error={errors.icuBeds}>
            <Input type="number" min={0} value={form.icuBeds} onChange={handleChange('icuBeds')} error={errors.icuBeds} />
          </Field>
          <Field label="Available ICU Beds" required error={errors.availableIcuBeds}>
            <Input type="number" min={0} value={form.availableIcuBeds} onChange={handleChange('availableIcuBeds')} error={errors.availableIcuBeds} />
          </Field>
        </div>
      </Card>

      <Card>
        <div className="flex items-center gap-2 mb-5">
          <Wind size={20} className="text-lifeline-red" />
          <h3 className="font-bold text-lg">Ventilators</h3>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Total Ventilators" required error={errors.totalVentilators}>
            <Input type="number" min={0} value={form.totalVentilators} onChange={handleChange('totalVentilators')} error={errors.totalVentilators} />
          </Field>
          <Field label="Available Ventilators" required error={errors.availableVentilators}>
            <Input type="number" min={0} value={form.availableVentilators} onChange={handleChange('availableVentilators')} error={errors.availableVentilators} />
          </Field>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => quickAdjust('availableVentilators', -1)}>− Mark 1 In Use</Button>
          <Button variant="outline" size="sm" onClick={() => quickAdjust('availableVentilators', 1)}>+ Mark 1 Free</Button>
        </div>
      </Card>

      <div className="flex justify-end gap-2 sticky bottom-0 bg-lifeline-bg py-2">
        <Button variant="outline" icon={RotateCcw} onClick={handleCancel} disabled={!dirty || saving}>Cancel</Button>
        <Button icon={Save} onClick={handleSave} loading={saving} disabled={!dirty}>Save Changes</Button>
      </div>
    </div>
  );
}
