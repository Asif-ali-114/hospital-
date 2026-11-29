import { useEffect, useMemo, useState } from 'react';
import { Line, Bar, Doughnut } from 'react-chartjs-2';
import {
  Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, BarElement, ArcElement, Tooltip, Legend, Filler,
} from 'chart.js';
import { Download, Printer, Users, Timer, AlertTriangle, TrendingUp, MapPin } from 'lucide-react';
import Card from '../../shared/components/Card';
import Button from '../../shared/components/Button';
import StatCard from '../../shared/components/StatCard';
import MapView from '../../shared/components/MapView';
import { Select } from '../../shared/components/Field';
import { Spinner, EmptyState, ErrorState } from '../../shared/components/States';
import { useSelectedHospital } from '../../shared/context/SelectedHospitalContext';
import { dbSubscribe } from '../../shared/data/db';
import {
  inRange, responseMinutes, avg, countBy, topN, perDay, AGE_BUCKETS, ageBucket, byHourOfDay,
  hotspots, forecastDemand, toCSV, downloadCSV,
} from '../../shared/utils/analytics';
import { fmtDateTime } from '../../shared/utils/format';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, ArcElement, Tooltip, Legend, Filler);

const RED = '#dc2626';
const SEV_COLORS = { critical: '#dc2626', high: '#f59e0b', moderate: '#3b82f6', low: '#94a3b8' };
const opts = { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } };

const ChartCard = ({ title, children, className = '' }) => (
  <Card className={className}>
    <h3 className="font-bold mb-3 text-sm">{title}</h3>
    <div className="h-56">{children}</div>
  </Card>
);

export default function Analytics() {
  const { selectedHospitalId } = useSelectedHospital();
  const [patients, setPatients] = useState(null);
  const [hospital, setHospital] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [days, setDays] = useState(14);

  useEffect(() => {
    const u1 = dbSubscribe('patients', (l, err) => { if (err) setLoadError(err); else setPatients(l); }, selectedHospitalId);
    const u2 = dbSubscribe('hospitals', (l, err) => { if (err) setLoadError(err); else setHospital(l[0] || null); }, selectedHospitalId);
    return () => { u1(); u2(); };
  }, [selectedHospitalId]);

  const data = useMemo(() => {
    if (!patients) return null;
    const list = inRange(patients, days);
    const resp = avg(list.map(responseMinutes));
    const crit = list.filter((p) => p.severity === 'critical').length;
    const sev = countBy(list, (p) => p.severity);
    const status = countBy(list, (p) => p.status);
    const ages = countBy(list, (p) => ageBucket(p.age));
    const types = topN(countBy(list, (p) => p.emergencyType), 6);
    const blood = countBy(list, (p) => p.bloodGroup);
    return {
      list, resp, crit, sev, status, ages, types, blood,
      etaAvg: avg(list.map((p) => p.eta)),
      daily: perDay(list, Math.min(days, 30)),
      hours: byHourOfDay(list),
      spots: hotspots(list),
      forecast: hospital ? forecastDemand(patients, hospital) : null,
    };
  }, [patients, hospital, days]);

  if (loadError) return <ErrorState message={loadError.message} onRetry={() => window.location.reload()} />;
  if (!data) return <Spinner label="Crunching analytics…" />;
  const { list, spots, forecast } = data;

  const exportCSV = () => {
    const csv = toCSV(list, [
      { label: 'Patient ID', get: (p) => p.id }, { label: 'Name', get: (p) => p.name }, { label: 'Age', get: (p) => p.age },
      { label: 'Emergency', get: (p) => p.emergencyType }, { label: 'Severity', get: (p) => p.severity }, { label: 'Blood group', get: (p) => p.bloodGroup },
      { label: 'Status', get: (p) => p.status }, { label: 'Location', get: (p) => p.location }, { label: 'ETA (min)', get: (p) => p.eta },
      { label: 'Response (min)', get: (p) => { const r = responseMinutes(p); return r == null ? '' : r.toFixed(1); } },
      { label: 'Created', get: (p) => p.createdAt },
    ]);
    downloadCSV(`lifeline-analytics-${days}d-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  };

  const sevKeys = ['critical', 'high', 'moderate', 'low'].filter((k) => data.sev.has(k));
  const mapCircles = spots.spots.filter((s) => s.lat != null).map((s) => ({ lat: s.lat, lng: s.lng, radius: 400 + s.count * 150 }));
  const mapMarkers = spots.spots.filter((s) => s.lat != null).map((s) => ({ id: s.id, lat: s.lat, lng: s.lng, label: String(s.count), title: `${s.label} — ${s.count} cases` }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-44">
          {[7, 14, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
        </Select>
        <div className="flex gap-2">
          <Button variant="outline" icon={Download} onClick={exportCSV} disabled={!list.length}>Export CSV</Button>
          <Button variant="outline" icon={Printer} onClick={() => window.print()}>Print / Save PDF</Button>
        </div>
      </div>

      {list.length === 0 ? (
        <Card><EmptyState title="No cases in this period" description="Try a longer date range." /></Card>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard icon={Users} label="Total cases" value={list.length} tone="blue" />
            <StatCard icon={AlertTriangle} label="Critical share" value={`${Math.round((data.crit / list.length) * 100)}%`} tone="red" />
            <StatCard icon={Timer} label="Avg. response time" value={data.resp != null ? `${data.resp.toFixed(1)} min` : '—'} tone="amber" />
            <StatCard icon={TrendingUp} label="Avg. ambulance ETA" value={data.etaAvg != null ? `${data.etaAvg.toFixed(0)} min` : '—'} tone="emerald" />
          </div>

          {forecast && (
            <Card>
              <h3 className="font-bold mb-1 text-sm">Demand forecast — next {forecast.horizonHours}h</h3>
              <p className="text-xs text-lifeline-sub mb-3">Moving average of hourly arrivals (60% last 6h, 40% last 24h). {forecast.enoughData ? '' : 'Limited history: low confidence.'}</p>
              <div className="grid sm:grid-cols-4 gap-3 text-sm">
                <div><p className="text-xs uppercase font-bold text-lifeline-sub">Expected arrivals</p><p className="text-2xl font-extrabold">{forecast.expected.toFixed(1)}</p></div>
                <div><p className="text-xs uppercase font-bold text-lifeline-sub">Bed shortage risk</p><p className="text-2xl font-extrabold capitalize">{forecast.bedRisk}</p></div>
                <div><p className="text-xs uppercase font-bold text-lifeline-sub">ICU shortage risk</p><p className="text-2xl font-extrabold capitalize">{forecast.icuRisk}</p></div>
                <div><p className="text-xs uppercase font-bold text-lifeline-sub">Peak hour (7d)</p><p className="text-2xl font-extrabold">{forecast.peakHour != null ? `${String(forecast.peakHour).padStart(2, '0')}:00` : '—'}</p></div>
              </div>
            </Card>
          )}

          <div className="grid lg:grid-cols-2 gap-4">
            <ChartCard title="Cases per day (trend)" className="lg:col-span-2">
              <Line options={{ ...opts, plugins: { legend: { display: true, position: 'bottom' } } }} data={{
                labels: data.daily.labels,
                datasets: [
                  { label: 'All cases', data: data.daily.total, borderColor: '#2563eb', backgroundColor: 'rgba(37,99,235,.1)', fill: true, tension: 0.3 },
                  { label: 'Critical', data: data.daily.critical, borderColor: RED, tension: 0.3 },
                ],
              }} />
            </ChartCard>
            <ChartCard title="Severity breakdown">
              <Doughnut options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right' } } }} data={{
                labels: sevKeys, datasets: [{ data: sevKeys.map((k) => data.sev.get(k)), backgroundColor: sevKeys.map((k) => SEV_COLORS[k]) }],
              }} />
            </ChartCard>
            <ChartCard title="Patient demographics — age groups">
              <Bar options={opts} data={{ labels: AGE_BUCKETS, datasets: [{ data: AGE_BUCKETS.map((b) => data.ages.get(b) || 0), backgroundColor: '#3b82f6' }] }} />
            </ChartCard>
            <ChartCard title="Arrivals by hour of day">
              <Bar options={opts} data={{ labels: data.hours.map((_, h) => String(h).padStart(2, '0')), datasets: [{ data: data.hours, backgroundColor: RED }] }} />
            </ChartCard>
            <ChartCard title="Top emergency types">
              <Bar options={{ ...opts, indexAxis: 'y', scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } }} data={{ labels: data.types.map(([k]) => k), datasets: [{ data: data.types.map(([, v]) => v), backgroundColor: '#f59e0b' }] }} />
            </ChartCard>
            <ChartCard title="Current status of cases">
              <Bar options={opts} data={{ labels: [...data.status.keys()].map((k) => k.replace(/_/g, ' ')), datasets: [{ data: [...data.status.values()], backgroundColor: '#10b981' }] }} />
            </ChartCard>
            <ChartCard title="Blood groups of patients">
              <Bar options={opts} data={{ labels: [...data.blood.keys()], datasets: [{ data: [...data.blood.values()], backgroundColor: RED }] }} />
            </ChartCard>
          </div>

          <Card>
            <div className="flex items-center gap-2 mb-1"><MapPin size={18} className="text-lifeline-red" /><h3 className="font-bold">Emergency hotspots</h3></div>
            <p className="text-xs text-lifeline-sub mb-4">
              {spots.method === 'kmeans' ? 'K-means clustering of pickup GPS coordinates.' : 'Grouped by reported location (no GPS coordinates on these cases).'}
            </p>
            {spots.method === 'kmeans' && <div className="mb-4 no-print"><MapView markers={mapMarkers} circles={mapCircles} height={300} /></div>}
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs font-bold uppercase text-lifeline-sub border-b border-lifeline-border"><th className="py-2">#</th><th>Area</th><th>Cases</th><th>Critical</th></tr></thead>
              <tbody className="divide-y divide-lifeline-border">
                {spots.spots.map((s) => <tr key={s.id}><td className="py-2 font-semibold">{s.id}</td><td>{s.label || '—'}</td><td>{s.count}</td><td>{s.critical}</td></tr>)}
              </tbody>
            </table>
          </Card>
          <p className="text-xs text-lifeline-sub">Generated {fmtDateTime(new Date().toISOString())} for {hospital?.name || 'hospital'}.</p>
        </>
      )}
    </div>
  );
}
