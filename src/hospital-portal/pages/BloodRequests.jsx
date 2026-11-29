import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Droplet, Plus, Megaphone, CheckCircle2, XCircle, Users } from 'lucide-react';
import Card from '../../shared/components/Card';
import Button from '../../shared/components/Button';
import Badge from '../../shared/components/Badge';
import { Field, Input, Select, Textarea } from '../../shared/components/Field';
import { Modal } from '../../shared/components/Modal';
import { Spinner, EmptyState, ErrorState } from '../../shared/components/States';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { useToast } from '../../shared/context/ToastContext';
import { dbSubscribe, dbAdd, dbUpdate } from '../../shared/data/db';
import { createNotification, sendExternal, NOTIFY_CONFIGURED } from '../../shared/data/notify';
import { BLOOD_GROUPS, DONORS_FOR } from '../../shared/data/bloodGroups';
import { validateBloodRequest } from '../../shared/utils/validation';
import { timeAgo } from '../../shared/utils/format';

const URGENCY = { critical: 'critical', high: 'high', moderate: 'moderate' };

export default function BloodRequests() {
  const { selectedHospitalId } = useSelectedHospital();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [requests, setRequests] = useState(null);
  const [patients, setPatients] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [hospital, setHospital] = useState(null);
  const [statusFilter, setStatusFilter] = useState('pending');
  const [creating, setCreating] = useState(Boolean(params.get('patient') || params.get('group')));
  const [form, setForm] = useState({ group: params.get('group') || '', units: 2, urgency: 'high', patientId: params.get('patient') || '', note: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null);
  const [fulfil, setFulfil] = useState(null);
  const [addStock, setAddStock] = useState(true);
  const [sms, setSms] = useState(false);
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    const hid = selectedHospitalId;
    const u1 = dbSubscribe('blood_requests', (l, err) => { if (err) setLoadError(err); else setRequests(l.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))); }, hid);
    const u2 = dbSubscribe('patients', (l, err) => { if (err) setLoadError(err); else setPatients(l.filter((p) => !['discharged', 'cancelled'].includes(p.status))); }, hid);
    const u3 = dbSubscribe('blood_inventory', (l, err) => { if (err) setLoadError(err); else setInventory(l); }, hid);
    const u4 = dbSubscribe('hospitals', (l, err) => { if (err) setLoadError(err); else setHospital(l[0] || null); }, hid);
    return () => { u1(); u2(); u3(); u4(); };
  }, [selectedHospitalId]);

  const shown = useMemo(() => (requests || []).filter((r) => statusFilter === 'all' || r.status === statusFilter), [requests, statusFilter]);
  const patientName = (id) => patients.find((p) => p.id === id)?.name || (id ? id : '—');

  const onPatientChange = (id) => {
    const p = patients.find((x) => x.id === id);
    setForm((f) => ({ ...f, patientId: id, group: f.group || p?.bloodGroup || '', urgency: p?.severity === 'critical' ? 'critical' : f.urgency }));
  };

  const create = async (e) => {
    e.preventDefault();
    const errs = validateBloodRequest(form);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy('create');
    try {
      await dbAdd('blood_requests', {
        blood_group: form.group, units: Number(form.units), urgency: form.urgency, status: 'pending',
        patient_id: form.patientId || null, hospital_id: selectedHospitalId, note: form.note.trim(), responses: [],
      });
      toast.success('Blood request created.');
      setCreating(false);
      setParams({}, { replace: true });
      setForm({ group: '', units: 2, urgency: 'high', patientId: '', note: '' });
    } catch { toast.error('Could not create the request.'); } finally { setBusy(null); }
  };

  const alertDonors = async (r) => {
    setBusy(r.id);
    try {
      const message = `${r.urgency === 'critical' ? 'URGENT: ' : ''}${r.group} blood needed (${r.units} unit${r.units > 1 ? 's' : ''}) at ${hospital?.name || 'the hospital'}. Open the LIFELINE app to respond.`;
      await createNotification({
        scope: 'donor', type: 'donor_request', severity: r.urgency === 'critical' ? 'critical' : 'high', message,
        hospital_id: selectedHospitalId, sender_hospital_id: selectedHospitalId, request_id: r.id,
        audience_group: r.group, compatible_groups: DONORS_FOR[r.group] || [r.group], channels: ['in_app', ...(NOTIFY_CONFIGURED ? ['push', ...(sms ? ['sms'] : [])] : [])],
      });
      let extra = '';
      if (NOTIFY_CONFIGURED) {
        const res = await sendExternal({
          audience: 'donor', groups: DONORS_FOR[r.group] || [r.group], channels: ['push', ...(sms ? ['sms'] : [])],
          message, subject: `Blood needed: ${r.group}`, hospitalId: selectedHospitalId,
        });
        extra = Object.entries(res.results || {}).map(([k, v]) => `${k}: ${v.sent}`).join(' · ');
      }
      await dbUpdate('blood_requests', r.id, { alerted_at: new Date().toISOString() });
      toast.success(`Donors alerted.${extra ? ` ${extra}` : ''}`);
    } catch (err) { toast.error(err.message || 'Could not alert donors.'); } finally { setBusy(null); }
  };

  const confirmFulfil = async () => {
    const r = fulfil;
    setBusy(r.id);
    try {
      await dbUpdate('blood_requests', r.id, { status: 'fulfilled', fulfilled_at: new Date().toISOString() });
      if (addStock) {
        const row = inventory.find((i) => i.group === r.group);
        if (row) await dbUpdate('blood_inventory', row.id, { units: row.units + r.units });
      }
      toast.success('Request marked as fulfilled.');
      setFulfil(null);
    } catch { toast.error('Could not update the request.'); } finally { setBusy(null); }
  };

  const cancel = async (r) => {
    setBusy(r.id);
    try { await dbUpdate('blood_requests', r.id, { status: 'cancelled' }); toast.success('Request cancelled.'); }
    catch { toast.error('Could not cancel the request.'); } finally { setBusy(null); }
  };

  if (loadError) return <ErrorState message={loadError.message} onRetry={() => window.location.reload()} />;
  if (requests === null) return <Spinner label="Loading blood requests…" />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-44">
            {['pending', 'fulfilled', 'cancelled', 'all'].map((s) => <option key={s} value={s}>{s === 'all' ? 'All requests' : s}</option>)}
          </Select>
          <label className={`flex items-center gap-1.5 text-sm ${NOTIFY_CONFIGURED ? '' : 'opacity-50'}`}>
            <input type="checkbox" disabled={!NOTIFY_CONFIGURED} checked={sms} onChange={(e) => setSms(e.target.checked)} /> Also SMS donors
          </label>
        </div>
        <Button icon={Plus} onClick={() => setCreating((v) => !v)}>{creating ? 'Close form' : 'New blood request'}</Button>
      </div>

      {creating && (
        <Card>
          <form onSubmit={create}>
            <div className="grid sm:grid-cols-4 gap-4">
              <Field label="Linked patient" hint="Optional">
                <Select value={form.patientId} onChange={(e) => onPatientChange(e.target.value)}>
                  <option value="">— none —</option>
                  {patients.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.bloodGroup || '?'})</option>)}
                </Select>
              </Field>
              <Field label="Blood group" required error={errors.group}>
                <Select value={form.group} onChange={(e) => setForm({ ...form, group: e.target.value })} error={errors.group}>
                  <option value="">Select…</option>
                  {BLOOD_GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
                </Select>
              </Field>
              <Field label="Units" required error={errors.units}>
                <Input type="number" min={1} value={form.units} onChange={(e) => setForm({ ...form, units: e.target.value })} error={errors.units} />
              </Field>
              <Field label="Urgency">
                <Select value={form.urgency} onChange={(e) => setForm({ ...form, urgency: e.target.value })}>
                  <option value="critical">Critical</option><option value="high">High</option><option value="moderate">Moderate</option>
                </Select>
              </Field>
            </div>
            <Field label="Note"><Textarea value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Ward, contact person, deadline…" /></Field>
            <Button type="submit" icon={Droplet} loading={busy === 'create'}>Create request</Button>
          </form>
        </Card>
      )}

      <Card padded={false}>
        {shown.length === 0 ? (
          <EmptyState icon={Droplet} title="No blood requests" description="Create a request to alert matching donors." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-bold uppercase tracking-wide text-lifeline-sub border-b border-lifeline-border">
                  <th className="px-5 py-3">Group</th><th className="px-5 py-3">Units</th><th className="px-5 py-3">Urgency</th>
                  <th className="px-5 py-3">Patient</th><th className="px-5 py-3">Donors</th><th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-lifeline-border">
                {shown.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3.5 font-extrabold">{r.group}<p className="text-xs font-normal text-lifeline-sub">{timeAgo(r.createdAt)}</p></td>
                    <td className="px-5 py-3.5">{r.units}</td>
                    <td className="px-5 py-3.5"><Badge value={URGENCY[r.urgency] || 'moderate'} /></td>
                    <td className="px-5 py-3.5">{patientName(r.patientId)}{r.note && <p className="text-xs text-lifeline-sub max-w-[180px] truncate" title={r.note}>{r.note}</p>}</td>
                    <td className="px-5 py-3.5">
                      <span className="inline-flex items-center gap-1" title={r.responses.map((x) => x.name || x.donor_name || '').filter(Boolean).join(', ')}>
                        <Users size={13} /> {r.responses.length} responded
                      </span>
                      {r.alertedAt && <p className="text-xs text-lifeline-sub">alerted {timeAgo(r.alertedAt)}</p>}
                    </td>
                    <td className="px-5 py-3.5"><Badge value={r.status === 'pending' ? 'in_progress' : r.status === 'fulfilled' ? 'resolved' : 'cancelled'} label={r.status} /></td>
                    <td className="px-5 py-3.5">
                      {r.status === 'pending' && (
                        <div className="flex justify-end gap-1.5 flex-wrap">
                          <Button size="sm" variant="dark" icon={Megaphone} loading={busy === r.id} onClick={() => alertDonors(r)}>{r.alertedAt ? 'Re-alert' : 'Alert donors'}</Button>
                          <Button size="sm" variant="success" icon={CheckCircle2} onClick={() => { setAddStock(true); setFulfil(r); }}>Fulfilled</Button>
                          <Button size="sm" variant="outline" icon={XCircle} onClick={() => cancel(r)} disabled={busy === r.id}>Cancel</Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={!!fulfil} onClose={() => setFulfil(null)} title="Mark request fulfilled" footer={
        <>
          <Button variant="outline" onClick={() => setFulfil(null)}>Back</Button>
          <Button variant="success" loading={busy === fulfil?.id} onClick={confirmFulfil}>Confirm</Button>
        </>
      }>
        <p className="text-sm mb-3">{fulfil?.units} unit(s) of <b>{fulfil?.group}</b> received.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={addStock} onChange={(e) => setAddStock(e.target.checked)} />
          Add these units to this hospital's blood inventory
        </label>
      </Modal>
    </div>
  );
}
