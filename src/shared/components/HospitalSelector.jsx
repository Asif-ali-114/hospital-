import { useMemo, useState } from 'react';
import { Building2, ChevronDown, Search } from 'lucide-react';
import Button from './Button';
import { useSelectedHospital } from '../context/SelectedHospitalContext';

export default function HospitalSelector() {
  const { hospitals, selectedHospital, selectedHospitalId, selectHospital, loading, error, retry } = useSelectedHospital();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return hospitals;
    return hospitals.filter((hospital) =>
      [hospital.name, hospital.city, hospital.area, hospital.address]
        .some((value) => String(value || '').toLowerCase().includes(term)),
    );
  }, [hospitals, search]);

  const select = (hospital) => {
    selectHospital(hospital.docId);
    setSearch('');
    setOpen(false);
  };

  return (
    <div className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="flex max-w-[min(48vw,260px)] items-center gap-2 rounded-xl border border-lifeline-border bg-white px-2.5 py-2 text-left text-xs font-semibold text-lifeline-ink hover:bg-slate-50 sm:max-w-[300px] sm:px-3 sm:text-sm"
      >
        <Building2 size={16} className="shrink-0 text-lifeline-red" />
        <span className="truncate">
          {loading ? 'Loading hospitals…' : selectedHospital?.name || (error ? 'Hospitals unavailable' : 'Select a hospital')}
        </span>
        <ChevronDown size={14} className="shrink-0 text-lifeline-sub" />
      </button>

      {open && (
        <div className="absolute right-0 z-[1000] mt-2 w-[min(92vw,360px)] rounded-xl border border-lifeline-border bg-white p-3 shadow-xl">
          {error ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-lifeline-ink">Could not load hospitals</p>
              <p className="break-words text-xs text-red-700">{error.message}</p>
              <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
            </div>
          ) : loading ? (
            <p className="py-3 text-center text-sm text-lifeline-sub">Loading hospitals…</p>
          ) : hospitals.length === 0 ? (
            <div className="space-y-2 py-2">
              <p className="text-sm text-lifeline-sub">No hospitals found in Firestore.</p>
              <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
            </div>
          ) : (
            <>
              <label className="mb-2 flex items-center gap-2 rounded-lg border border-lifeline-border px-3">
                <Search size={15} className="shrink-0 text-slate-400" />
                <input
                  autoFocus
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search hospitals…"
                  className="w-full py-2 text-sm outline-none"
                />
              </label>
              <ul role="listbox" aria-label="Hospitals" className="max-h-72 overflow-y-auto">
                {filtered.map((hospital) => {
                  const active = hospital.status === 'active';
                  const location = hospital.city || hospital.area || hospital.address || 'Location not provided';
                  return (
                    <li key={hospital.docId}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selectedHospitalId === hospital.docId}
                        onClick={() => select(hospital)}
                        className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-slate-50"
                      >
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-lifeline-ink">{hospital.name}</span>
                          <span className="block truncate text-xs text-lifeline-sub">{location}</span>
                        </span>
                        <span className={`text-[10px] font-bold uppercase ${active ? 'text-emerald-700' : 'text-slate-500'}`}>
                          {hospital.status || 'status not provided'}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {filtered.length === 0 && <li className="px-3 py-4 text-center text-sm text-lifeline-sub">No matching hospitals.</li>}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
