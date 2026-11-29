import { useState } from 'react';
import { useDataStatus } from '../data/dataStatus';
import { useSelectedHospital } from '../context/SelectedHospitalContext';

export default function DataStatusPanel({ user }) {
  const [open, setOpen] = useState(false);
  const status = useDataStatus();
  const { selectedHospitalId } = useSelectedHospital();
  const hospital = status.queries.find((query) => query.collection === 'hospitals');
  const severe = status.queries.some((query) => /resource-exhausted|permission-denied/i.test(query.lastError || ''));

  return (
    <div className="fixed bottom-4 right-4 z-50">
      <button type="button" onClick={() => setOpen((value) => !value)} className="rounded-full bg-lifeline-ink px-4 py-2 text-xs font-bold text-white shadow-lg">
        Data
      </button>
      {open && (
        <div className="absolute bottom-12 right-0 w-[min(92vw,460px)] max-h-[75vh] overflow-auto rounded-xl border border-lifeline-border bg-white p-4 text-xs shadow-xl">
          <div className="mb-3 grid grid-cols-2 gap-2">
            <p><b>Email:</b> {user?.email || '—'}</p>
            <p><b>Role:</b> {user?.role || '—'}</p>
            <p className="col-span-2"><b>Selected hospitalId:</b> {String(selectedHospitalId)} ({typeof selectedHospitalId})</p>
            <p><b>Hospital found:</b> {hospital?.documents ? 'yes' : hospital?.lastError ? 'error' : 'no'}</p>
            <p><b>Hospital document:</b> {hospital?.documentId || '—'}</p>
            <p><b>Hospital id field:</b> {hospital?.documentFieldId || '—'}</p>
          </div>
          {severe && <p className="mb-3 font-bold text-red-600">Firestore permission/quota error detected.</p>}
          <p className="mb-2 font-bold">Firestore reads this session: {status.firestoreReads}</p>
          <div className="space-y-2">
            {status.queries.filter((query) => query.active).map((query) => (
              <div key={query.key} className="rounded-lg bg-slate-50 p-2">
                <p className="font-bold">{query.collection} · {query.documents ?? '—'} docs</p>
                <p>Filter: {query.filter}</p>
                {query.sampleKeys?.length > 0 && <p>Sample fields: {query.sampleKeys.join(', ')}</p>}
                {query.sampleHospitalId && <p>Sample hospital field: {query.sampleHospitalId}</p>}
                <p className={query.lastError ? 'text-red-600' : 'text-lifeline-sub'}>Last error: {query.lastError || '—'}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
