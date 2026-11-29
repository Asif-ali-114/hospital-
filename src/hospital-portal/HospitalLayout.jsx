import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { LayoutDashboard, BedDouble, Droplet, Droplets, Users, Siren, Sparkles, Bell, UserCog, TrendingUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import AppShell from '../shared/components/AppShell';
import { useAuth } from '../shared/context/AuthContext';
import { useToast } from '../shared/context/ToastContext';
import { useSelectedHospital } from '../shared/context/SelectedHospitalContext';
import { EmptyState, ErrorState, Spinner } from '../shared/components/States';
import { dbSubscribe } from '../shared/data/db';
import { getBloodStatus } from '../shared/data/bloodGroups';
import { useAutoAlerts } from '../shared/hooks/useAutoAlerts';

const TITLES = {
  '/dashboard': 'Hospital Dashboard',
  '/beds': 'Bed Management',
  '/blood-availability': 'Blood Availability',
  '/patients': 'Incoming Patients',
  '/blood-requests': 'Blood Requests & Donors',
  '/analytics': 'Analytics & Reports',
  '/ambulances': 'Ambulance Arrivals',
  '/ai-prediction': 'AI Prediction',
  '/notifications': 'Notifications',
  '/profile': 'Hospital Profile',
};

export default function HospitalLayout() {
  const { user, logout } = useAuth();
  const { selectedHospitalId, selectedHospital, hospitals, loading: hospitalsLoading, error: hospitalsError, retry } = useSelectedHospital();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  useAutoAlerts(selectedHospitalId);
  const [unread, setUnread] = useState(0);
  const [criticalBlood, setCriticalBlood] = useState(0);

  useEffect(() => {
    const unsub = dbSubscribe('notifications', (list) => {
      if (!list) return;
      setUnread(list.filter((n) => n.scope === 'hospital' && !n.read).length);
    }, selectedHospitalId);
    return unsub;
  }, [selectedHospitalId]);

  useEffect(() => {
    const unsub = dbSubscribe('blood_inventory', (list) => {
      if (!list) return;
      setCriticalBlood(list.filter((r) => getBloodStatus(r.units) === 'critical').length);
    }, selectedHospitalId);
    return unsub;
  }, [selectedHospitalId]);

  const navItems = [
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, end: true },
    { to: '/beds', label: 'Bed Management', icon: BedDouble },
    { to: '/blood-availability', label: 'Blood Availability', icon: Droplet, badge: criticalBlood },
    { to: '/patients', label: 'Incoming Patients', icon: Users },
    { to: '/blood-requests', label: 'Blood Requests', icon: Droplets },
    { to: '/ambulances', label: 'Ambulance Arrivals', icon: Siren },
    { to: '/analytics', label: 'Analytics', icon: TrendingUp },
    { to: '/ai-prediction', label: 'AI Prediction', icon: Sparkles },
    { to: '/notifications', label: 'Notifications', icon: Bell, badge: unread },
    { to: '/profile', label: 'Hospital Profile', icon: UserCog },
  ];

  const handleLogout = async () => {
    await logout();
    toast.success('You have been logged out.');
    navigate('/login', { replace: true });
  };

  const content = hospitalsLoading ? (
    <Spinner label="Loading hospitals…" />
  ) : hospitalsError ? (
    <ErrorState message={`Could not load hospitals: ${hospitalsError.message}`} onRetry={retry} />
  ) : hospitals.length === 0 ? (
    <EmptyState title="No hospitals found in Firestore" description="Check the hospitals collection, deployed read rules, and the signed-in account." />
  ) : !selectedHospital ? (
    <EmptyState title="Select a hospital" description="Choose a hospital from the selector in the top bar." />
  ) : (
    <Outlet key={selectedHospitalId} />
  );

  return (
    <AppShell
      brandLabel="HOSPITAL PORTAL"
      navItems={navItems}
      user={user}
      onLogout={handleLogout}
      notifCount={unread}
      onBellClick={() => navigate('/notifications')}
      pageTitle={TITLES[location.pathname] || 'Hospital Portal'}
    >
      {content}
    </AppShell>
  );
}
