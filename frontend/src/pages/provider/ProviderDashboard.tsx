import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { GlassCard } from '../../components/GlassCard';
import { ToastMessage, ToastContainer } from '../../components/Toast';
import {
  Users,
  AlertTriangle,
  Search,
  Check,
  X,
  ChevronRight,
  TrendingUp,
  Activity,
  HeartPulse,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { usePageMeta } from '../../hooks/usePageMeta';

export const ProviderDashboard: React.FC = () => {
  usePageMeta('Provider Dashboard', 'Clinical patient roster, adherence risk monitoring, and pending care assignments.');
  const navigate = useNavigate();
  const { t } = useI18n();

  const [patients, setPatients] = useState<any[]>([]);
  const [pendingRequests, setPendingRequests] = useState<any[]>([]);
  const [criticalAlerts, setCriticalAlerts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = (type: 'success' | 'warning' | 'error' | 'info', message: string) => {
    setToasts((prev) => [...prev, { id: Math.random().toString(36).substring(2, 9), type, message }]);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const loadProviderData = async () => {
    try {
      setLoading(true);
      const [dashRes, requestsRes] = await Promise.allSettled([
        api.get<any>('/provider/dashboard'),
        api.get<any[]>('/provider/pending-requests'),
      ]);

      if (dashRes.status === 'fulfilled' && dashRes.value.success && dashRes.value.data) {
        const d = dashRes.value.data;
        const pts = (d.patients || []).map((p: any) => ({
          id: p.patient_id,
          full_name: p.profiles?.full_name,
          email: p.profiles?.email,
          contact_number: p.profiles?.contact_number,
          adherence_rate: p.adherence?.weekly_percentage ?? 100,
          risk_level: p.risk_level,
          active_medicines: p.next_medication ? 1 : 0,
        }));
        setPatients(pts);
        setCriticalAlerts(pts.filter((p: any) => p.adherence_rate < 70));
      }

      if (requestsRes.status === 'fulfilled' && requestsRes.value.success && requestsRes.value.data) {
        setPendingRequests(requestsRes.value.data);
      }
    } catch (err: any) {
      addToast('error', err.message || 'Failed to load provider data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProviderData();
  }, []);

  const handleApproveRequest = async (patientId: string) => {
    try {
      const res = await api.patch<any>(`/provider/requests/${patientId}/accept`);
      if (res.success) {
        addToast('success', 'Patient assignment approved!');
        loadProviderData();
      }
    } catch (err: any) {
      addToast('error', err.message || 'Failed to approve request');
    }
  };

  const handleRejectRequest = async (patientId: string) => {
    try {
      const res = await api.patch<any>(`/provider/requests/${patientId}/decline`);
      if (res.success) {
        addToast('info', 'Patient request declined.');
        loadProviderData();
      }
    } catch (err: any) {
      addToast('error', err.message || 'Failed to decline request');
    }
  };

  const filteredPatients = patients.filter((p) =>
    (p.full_name || p.email || '').toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <ToastContainer toasts={toasts} onDismiss={removeToast} />

      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight flex items-center gap-2">
          <Users className="w-7 h-7 text-primary" />
          <span>{t('provider.title')}</span>
        </h1>
        <p className="text-xs sm:text-sm text-on-surface-variant mt-1">
          {t('provider.subtitle')}
        </p>
      </div>

      {/* Critical Adherence Alerts Banner (<70%) */}
      {criticalAlerts.length > 0 && (
        <div className="p-4 rounded-2xl bg-status-warning/10 border border-status-warning/30 space-y-2 glow-amber">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-5 h-5 text-status-warning shrink-0" />
            <span className="text-sm font-bold text-status-warning">
              {criticalAlerts.length} {t('provider.low_adherence_banner')}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {criticalAlerts.map((patient) => (
              <div
                key={patient.id}
                onClick={() => navigate(`/provider/patient/${patient.id}`)}
                className="p-2.5 rounded-xl bg-surface-container/90 border border-status-warning/20 flex items-center justify-between text-xs cursor-pointer hover:bg-surface-container"
              >
                <div>
                  <span className="font-bold text-white block">{patient.full_name || patient.email}</span>
                  <span className="text-[11px] text-status-warning font-semibold">
                    {t('provider.adherence_rate_label')}: {patient.adherence_rate}%
                  </span>
                </div>
                <ChevronRight className="w-4 h-4 text-status-warning" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pending Assignment Requests */}
      {pendingRequests.length > 0 && (
        <GlassCard className="p-6">
          <h3 className="text-base font-bold text-white mb-4 pb-3 border-b border-white/10 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-secondary" />
              <span>{t('provider.pending_requests')}</span>
            </span>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-secondary/20 text-secondary font-bold">
              {pendingRequests.length} {t('provider.pending_badge')}
            </span>
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pendingRequests.map((req) => (
              <div
                key={req.id}
                className="p-4 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between"
              >
                <div>
                  <span className="font-bold text-sm text-white block">
                    {req.profiles?.full_name || t('dashboard.patient')}
                  </span>
                  <span className="text-xs text-on-surface-variant block">
                    {req.profiles?.email}
                  </span>
                  <span className="text-[10px] text-on-surface-variant/70 block mt-1">
                    {t('provider.requested_on')} {new Date(req.assigned_on).toLocaleDateString()}
                  </span>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={() => handleApproveRequest(req.patient_id)}
                    className="btn-press flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-status-success text-surface font-bold text-xs"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('provider.accept')}</span>
                  </button>
                  <button
                    onClick={() => handleRejectRequest(req.patient_id)}
                    className="btn-press flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-status-error/10 text-red-300 hover:bg-status-error/20 font-semibold text-xs"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{t('provider.decline')}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      )}

      {/* Patient Roster Table */}
      <GlassCard className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
          <div>
            <h3 className="text-base font-bold text-white">{t('provider.roster_title')}</h3>
            <p className="text-xs text-on-surface-variant">{t('provider.roster_sub')}</p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 absolute left-3 top-3 text-on-surface-variant" />
            <input
              id="search-patients"
              name="searchPatients"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('provider.search_placeholder')}
              className="w-full pl-9 pr-3 py-2 rounded-xl glass-input text-xs"
            />
          </div>
        </div>

        <div className="mt-4 overflow-x-auto min-h-[380px]">
          <table className="w-full text-left text-xs text-on-surface">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-on-surface-variant">
                <th className="py-3 px-4 font-semibold">{t('provider.col_patient')}</th>
                <th className="py-3 px-4 font-semibold">{t('provider.col_contact_tz')}</th>
                <th className="py-3 px-4 font-semibold">{t('provider.col_adherence')}</th>
                <th className="py-3 px-4 font-semibold">{t('provider.col_active_rx')}</th>
                <th className="py-3 px-4 font-semibold text-right">{t('provider.col_actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={`provider-skel-${idx}`} className="animate-pulse">
                    <td className="py-3 px-4">
                      <div className="flex items-center space-x-3">
                        <div className="w-8 h-8 rounded-full bg-white/10 shrink-0" />
                        <div className="space-y-1.5 flex-1">
                          <div className="h-3 w-28 bg-white/15 rounded" />
                          <div className="h-2.5 w-36 bg-white/10 rounded" />
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="h-3 w-16 bg-white/10 rounded" />
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center space-x-2">
                        <div className="h-3 w-8 bg-white/15 rounded" />
                        <div className="w-16 bg-white/10 rounded-full h-1.5" />
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="h-5 w-12 bg-white/10 rounded-full" />
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="h-7 w-20 bg-white/10 rounded-lg ml-auto" />
                    </td>
                  </tr>
                ))
              ) : filteredPatients.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center">
                    <Users className="w-10 h-10 text-on-surface-variant/40 mx-auto mb-2" />
                    <p className="text-sm font-semibold text-white">{t('provider.no_patients')}</p>
                    <p className="text-xs text-on-surface-variant mt-1">
                      {t('provider.no_patients_sub')}
                    </p>
                  </td>
                </tr>
              ) : (
                filteredPatients.map((patient) => {
                  const rate = patient.adherence_rate ?? 100;
                  const isWarning = rate < 70;
                  return (
                    <tr
                      key={patient.id}
                      onClick={() => navigate(`/provider/patient/${patient.id}`)}
                      className="hover:bg-white/5 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center space-x-3">
                          <div className="w-8 h-8 rounded-full bg-primary/20 text-primary flex items-center justify-center font-bold uppercase text-xs shrink-0">
                            {patient.full_name?.charAt(0) || 'P'}
                          </div>
                          <div>
                            <span className="font-bold text-white block">
                              {patient.full_name || t('dashboard.patient')}
                            </span>
                            <span className="text-[11px] text-on-surface-variant">
                              {patient.email}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-on-surface-variant">
                        <span>{patient.timezone || 'UTC'}</span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center space-x-2">
                          <span
                            className={`font-bold ${
                              isWarning ? 'text-status-warning' : 'text-status-success'
                            }`}
                          >
                            {rate}%
                          </span>
                          <div className="w-16 bg-white/10 rounded-full h-1.5 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                isWarning ? 'bg-status-warning' : 'bg-status-success'
                              }`}
                              style={{ width: `${Math.min(rate, 100)}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/5 text-[11px] font-semibold text-white">
                          {patient.active_medicines_count ?? '-'} Rx
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/provider/patient/${patient.id}`);
                          }}
                          className="btn-press px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white font-semibold text-xs inline-flex items-center space-x-1"
                        >
                          <span>{t('provider.review')}</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </GlassCard>
    </div>
  );
};
