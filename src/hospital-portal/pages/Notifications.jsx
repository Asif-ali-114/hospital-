import { useEffect, useState } from 'react';
import { Bell, CheckCheck, Send, BellRing } from 'lucide-react';
import Card from '../../shared/components/Card';
import Button from '../../shared/components/Button';
import Badge from '../../shared/components/Badge';
import { Field, Select, Textarea } from '../../shared/components/Field';
import { Spinner, EmptyState, ErrorState } from '../../shared/components/States';
import { useAuth } from '../../shared/context/AuthContext';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { useToast } from '../../shared/context/ToastContext';
import { dbSubscribe, dbUpdate } from '../../shared/data/db';
import { AUDIENCES, NOTIFY_CONFIGURED, createNotification, sendExternal, getForwardAlerts, setForwardAlerts } from '../../shared/data/notify';
import { enableBrowserPush, PUSH_CONFIGURED } from '../../shared/push';
import { BLOOD_GROUPS } from '../../shared/data/bloodGroups';
import { validateNotification } from '../../shared/utils/validation';
import { timeAgo } from '../../shared/utils/format';

const CHANNELS = [
  { key: 'push', label: 'Push' },
  { key: 'sms', label: 'SMS' },
  { key: 'email', label: 'Email' },
];

export default function HospitalNotifications() {
  const { user } = useAuth();
  const { selectedHospitalId } = useSelectedHospital();
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [all, setAll] = useState([]);
  const [tab, setTab] = useState('inbox');
  const [form, setForm] = useState({ audience: 'driver', severity: 'high', message: '', group: '', channels: [] });
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [forward, setForward] = useState(getForwardAlerts());

  useEffect(() => {
    const unsub = dbSubscribe('notifications', (list, err) => {
      if (err) { setLoadError(err); setLoading(false); return; }
      setAll(list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
      setLoading(false);
    }, selectedHospitalId);
    return unsub;
  }, [selectedHospitalId]);

  const inbox = all.filter((n) => n.scope === 'hospital');
  const sent = all.filter((n) => n.sender_hospital_id === selectedHospitalId);
  const items = tab === 'inbox' ? inbox : sent;

  const markRead = async (n) => {
    try { await dbUpdate('notifications', n.id, { read: !n.read }); }
    catch { toast.error('Could not update notification.'); }
  };

  const markAllRead = async () => {
    try { await Promise.all(inbox.filter((n) => !n.read).map((n) => dbUpdate('notifications', n.id, { read: true }))); toast.success('All notifications marked as read.'); }
    catch { toast.error('Could not update notifications.'); }
  };

  const toggleChannel = (key) => setForm((f) => ({ ...f, channels: f.channels.includes(key) ? f.channels.filter((c) => c !== key) : [...f.channels, key] }));

  const send = async (e) => {
    e.preventDefault();
    const errs = validateNotification(form);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSending(true);
    try {
      const message = form.message.trim();
      await createNotification({
        scope: form.audience, type: 'broadcast', severity: form.severity, message,
        hospital_id: selectedHospitalId, sender_hospital_id: selectedHospitalId, sender_name: user.name,
        audience_group: form.group || null, channels: ['in_app', ...form.channels],
      });
      let extra = '';
      if (form.channels.length) {
        const res = await sendExternal({ audience: form.audience, group: form.group || null, channels: form.channels, message, subject: 'LIFELINE alert', hospitalId: selectedHospitalId });
        extra = Object.entries(res.results || {}).map(([k, v]) => `${k}: ${v.sent} sent${v.failed ? `, ${v.failed} failed` : ''}`).join(' · ');
      }
      toast.success(`Notification sent.${extra ? ` ${extra}` : ''}`);
      setForm((f) => ({ ...f, message: '' }));
      setTab('sent');
    } catch (err) {
      toast.error(err.message || 'Could not send notification.');
    } finally {
      setSending(false);
    }
  };

  const enablePush = async () => {
    try {
      await enableBrowserPush(user.uid, (p) => toast.success(p.notification?.title || 'New alert'));
      toast.success('Browser push notifications enabled on this device.');
    } catch (err) { toast.error(err.message); }
  };

  if (loading) return <Spinner label="Loading notifications…" />;
  if (loadError) return <ErrorState message={loadError.message} onRetry={() => window.location.reload()} />;

  return (
    <div className="max-w-3xl space-y-6">
      <Card>
        <div className="flex items-center gap-2 mb-4">
          <Send size={18} className="text-lifeline-red" />
          <h3 className="font-bold text-lg">Send Alert</h3>
        </div>
        <form onSubmit={send}>
          <div className="grid sm:grid-cols-3 gap-4">
            <Field label="Audience" required error={errors.audience}>
              <Select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
                {AUDIENCES.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
              </Select>
            </Field>
            <Field label="Severity">
              <Select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="moderate">Normal</option>
              </Select>
            </Field>
            <Field label="Blood group filter" hint={form.audience === 'donor' ? 'Donors only' : 'Applies to donors'}>
              <Select value={form.group} onChange={(e) => setForm({ ...form, group: e.target.value })} disabled={form.audience !== 'donor'}>
                <option value="">All groups</option>
                {BLOOD_GROUPS.map((g) => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Message" required error={errors.message} hint={`${form.message.length}/300`}>
            <Textarea value={form.message} maxLength={300} onChange={(e) => setForm({ ...form, message: e.target.value })} placeholder="e.g. Mass-casualty incident: all available ambulances report to ED." error={errors.message} />
          </Field>
          <div className="flex flex-wrap items-center gap-4 mb-4 text-sm">
            <span className="text-xs font-bold uppercase tracking-wide text-lifeline-sub">Also send via</span>
            {CHANNELS.map((c) => (
              <label key={c.key} className={`flex items-center gap-1.5 ${NOTIFY_CONFIGURED ? '' : 'opacity-50'}`}>
                <input type="checkbox" disabled={!NOTIFY_CONFIGURED} checked={form.channels.includes(c.key)} onChange={() => toggleChannel(c.key)} /> {c.label}
              </label>
            ))}
            {!NOTIFY_CONFIGURED && <span className="text-xs text-lifeline-sub">Set VITE_NOTIFY_API_URL to enable push/SMS/email.</span>}
          </div>
          <Button type="submit" icon={Send} loading={sending}>Send</Button>
        </form>
      </Card>

      <Card>
        <h3 className="font-bold mb-3">Delivery settings</h3>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Button size="sm" variant="outline" icon={BellRing} onClick={enablePush} disabled={!PUSH_CONFIGURED}>Enable browser push on this device</Button>
          {!PUSH_CONFIGURED && <span className="text-xs text-lifeline-sub">Set VITE_FIREBASE_VAPID_KEY to enable.</span>}
          <label className={`flex items-center gap-2 ${NOTIFY_CONFIGURED ? '' : 'opacity-50'}`}>
            <input type="checkbox" disabled={!NOTIFY_CONFIGURED} checked={forward} onChange={(e) => { setForward(e.target.checked); setForwardAlerts(e.target.checked); }} />
            Forward critical alerts to hospital phone/email (SMS + email)
          </label>
        </div>
      </Card>

      <div className="flex items-center justify-between">
        <div className="inline-flex rounded-lg border border-lifeline-border bg-white p-0.5 text-sm font-semibold">
          {[['inbox', `Inbox (${inbox.filter((n) => !n.read).length})`], ['sent', `Sent / History (${sent.length})`]].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-md ${tab === k ? 'bg-lifeline-red text-white' : 'text-lifeline-sub'}`}>{l}</button>
          ))}
        </div>
        {tab === 'inbox' && (
          <Button size="sm" variant="outline" icon={CheckCheck} onClick={markAllRead} disabled={!inbox.some((n) => !n.read)}>Mark all read</Button>
        )}
      </div>

      <Card padded={false}>
        {items.length === 0 ? (
          <EmptyState icon={Bell} title={tab === 'inbox' ? 'No notifications' : 'Nothing sent yet'} description={tab === 'inbox' ? "You're all caught up." : 'Alerts you send will be listed here.'} />
        ) : (
          <ul className="divide-y divide-lifeline-border">
            {items.map((n) => (
              <li key={n.id} className={`px-5 py-4 flex items-start gap-3 ${tab === 'inbox' && !n.read ? 'bg-red-50/30' : ''}`}>
                <span className={`w-2 h-2 rounded-full mt-2 shrink-0 ${tab === 'inbox' && !n.read ? 'bg-lifeline-red' : 'bg-slate-300'}`} />
                <div className="flex-1 min-w-0">
                  <p className={`text-sm ${tab === 'inbox' && n.read ? 'text-lifeline-sub' : 'font-semibold text-lifeline-ink'}`}>{n.message}</p>
                  <p className="text-xs text-lifeline-sub mt-1 flex items-center gap-2 flex-wrap">
                    {timeAgo(n.createdAt)}
                    {tab === 'sent' && <Badge value="unread" label={`to ${n.scope}`} />}
                    <Badge value={n.severity} />
                    {n.auto && <span className="font-bold uppercase text-[10px]">auto</span>}
                    {tab === 'sent' && Array.isArray(n.channels) && <span>via {n.channels.join(', ').replace('in_app', 'in-app')}</span>}
                  </p>
                </div>
                {tab === 'inbox' && (
                  <button onClick={() => markRead(n)} className="text-xs font-semibold text-lifeline-red shrink-0 hover:underline">
                    {n.read ? 'Mark unread' : 'Mark read'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
