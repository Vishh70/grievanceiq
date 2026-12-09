import { useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../services/api';
import Skeleton from '../components/Skeleton';
import { Layers, AlertTriangle, Clock, CheckCircle2, ArrowRight, Building2, GitMerge, Eye, Edit3, Loader } from 'lucide-react';

import '../components/admin/admin.css';
import AdminHeader from '../components/admin/AdminHeader';
import AdminNav from '../components/admin/AdminNav';
import KpiCard from '../components/admin/KpiCard';
import ComplaintsTable from '../components/admin/ComplaintsTable';
import ComplaintDrawer from '../components/admin/ComplaintDrawer';
import StatusUpdateModal from '../components/admin/StatusUpdateModal';
import CivicIssuesManager from '../components/admin/CivicIssuesManager';
import IncidentMapSection from '../components/admin/IncidentMapSection';
import WicrReviewQueue from '../components/admin/WicrReviewQueue';

export default function AdminDashboard() {
  const [searchParams, setSearchParams] = useSearchParams();
  const validTabs = ['overview', 'complaints', 'civic-issues', 'wicr-reviews', 'incident-map'];
  const requestedTab = searchParams.get('tab');
  const initialTab = validTabs.includes(requestedTab) ? requestedTab : 'overview';

  const [activeTab, setActiveTab] = useState(initialTab);

  // Synchronize state if URL query param changes
  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam && validTabs.includes(tabParam) && tabParam !== activeTab) {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  const handleTabChange = (newTab) => {
    setActiveTab(newTab);
    setSearchParams(newTab === 'overview' ? {} : { tab: newTab });
  };
  const [initialLoading, setInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState(null);

  // Core Data State
  const [summary, setSummary] = useState(null);
  const [similarGroups, setSimilarGroups] = useState([]);
  const [civicIssues, setCivicIssues] = useState([]);
  const [pendingReviewsCount, setPendingReviewsCount] = useState(0);
  const [complaintsData, setComplaintsData] = useState({
    complaints: [],
    total: 0,
    page: 1,
    pages: 1
  });

  // Complaint Filters & Pagination
  const INITIAL_FILTERS = {
    search: '',
    category: '',
    priority: '',
    status: '',
    department: ''
  };

  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [complaintsLoading, setComplaintsLoading] = useState(false);

  // Active Modals & Drawer State
  const [drawerComplaint, setDrawerComplaint] = useState(null);
  const [statusModalComplaint, setStatusModalComplaint] = useState(null);

  // Stale request guard for complaints
  const complaintsRequestSeq = useRef(0);
  const pollTimerRef = useRef(null);
  const pollCountRef = useRef(0);

  // Fetch Summary, Similar Groups, and Civic Issues
  const fetchGlobalMetrics = useCallback(async () => {
    try {
      const [sumRes, simRes, civicRes, wicrRes] = await Promise.all([
        api.get('/dashboard/summary'),
        api.get('/dashboard/similar-groups').catch(() => ({ data: { groups: [] } })),
        api.get('/civic-issues').catch(() => ({ data: [] })),
        api.get('/wicr/stats').catch(() => ({ data: { stats: { pending: 0 } } }))
      ]);

      setSummary(sumRes.data);
      setSimilarGroups(simRes.data.groups || []);
      setCivicIssues(civicRes.data || []);
      setPendingReviewsCount(wicrRes.data?.stats?.pending || 0);
      setLastRefreshed(new Date());
    } catch (err) {
      console.error('Failed to load dashboard metrics:', err);
      toast.error('Failed to refresh dashboard metrics.');
    }
  }, []);

  // Fetch Complaints with pagination & filtering
  const fetchComplaints = useCallback(async (targetPage = 1, currentFilters = filters) => {
    setComplaintsLoading(true);
    const seq = ++complaintsRequestSeq.current;

    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    try {
      const params = {
        page: targetPage,
        limit: 10
      };
      if (currentFilters.search) params.search = currentFilters.search.trim();
      if (currentFilters.category) params.category = currentFilters.category;
      if (currentFilters.priority) params.priority = currentFilters.priority;
      if (currentFilters.status) params.status = currentFilters.status;
      if (currentFilters.department) params.department = currentFilters.department;

      const res = await api.get('/complaints', { params });

      // Guard against out-of-order stale responses
      if (seq === complaintsRequestSeq.current) {
        const list = res.data.complaints || [];
        setComplaintsData({
          complaints: list,
          total: res.data.total ?? list.length,
          page: res.data.page ?? targetPage,
          pages: res.data.pages ?? 1
        });

        // Bounded polling: if active background processing is underway, refresh up to 5 times
        const hasActiveJobs = list.some(c => c.processingStatus === 'PROCESSING' || c.processingStatus === 'PENDING');
        if (hasActiveJobs && pollCountRef.current < 5) {
          pollCountRef.current += 1;
          pollTimerRef.current = setTimeout(() => {
            fetchComplaints(targetPage, currentFilters);
          }, 3500);
        } else if (!hasActiveJobs) {
          pollCountRef.current = 0;
        }
      }
    } catch (err) {
      if (seq === complaintsRequestSeq.current) {
        console.error('Failed to load complaints:', err);
        toast.error('Failed to load complaints table.');
      }
    } finally {
      if (seq === complaintsRequestSeq.current) {
        setComplaintsLoading(false);
      }
    }
  }, [filters]);

  // Clean up polling timer on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  // Initial Data Load
  useEffect(() => {
    const init = async () => {
      setInitialLoading(true);
      await Promise.all([fetchGlobalMetrics(), fetchComplaints(1, filters)]);
      setInitialLoading(false);
    };
    init();
  }, []); // Run once on mount

  // Watch filter/page changes
  const handleFilterChange = (key, val) => {
    const updated = { ...filters, [key]: val };
    setFilters(updated);
    setPage(1);
    fetchComplaints(1, updated);
  };

  // Atomic reset callback for all filters
  const handleResetFilters = () => {
    setFilters(INITIAL_FILTERS);
    setPage(1);
    fetchComplaints(1, INITIAL_FILTERS);
  };

  const handlePageChange = (newPage) => {
    setPage(newPage);
    fetchComplaints(newPage, filters);
  };

  // Full Refresh
  const handleRefresh = async () => {
    setIsRefreshing(true);
    await Promise.all([fetchGlobalMetrics(), fetchComplaints(page, filters)]);
    setIsRefreshing(false);
    toast.success('Dashboard data refreshed');
  };

  // Safe Filtered CSV Export (fetches up to 250 filtered records)
  const handleExportCsv = async () => {
    setIsExporting(true);
    const toastId = toast.loading('Preparing filtered export (up to 250 records)...');

    try {
      const params = {
        page: 1,
        limit: 250
      };
      if (filters.search) params.search = filters.search.trim();
      if (filters.category) params.category = filters.category;
      if (filters.priority) params.priority = filters.priority;
      if (filters.status) params.status = filters.status;
      if (filters.department) params.department = filters.department;

      const res = await api.get('/complaints', { params });
      const exportItems = res.data.complaints || [];

      if (exportItems.length === 0) {
        toast.error('No complaints match the current filters to export.', { id: toastId });
        return;
      }

      const headers = [
        'Complaint ID',
        'Category',
        'Priority',
        'AI Severity (1-10)',
        'Status',
        'Department',
        'Reported Date',
        'Address',
        'Description'
      ];

      const csvRows = exportItems.map((c) => {
        const id = c._id || '';
        const cat = c.category || '';
        const prio = c.priority || '';
        const sev = c.severityScore != null ? String(c.severityScore) : 'Unscored';
        const st = c.status || '';
        const dept = c.recommendedDepartment || 'Unassigned';
        const dt = c.createdAt ? new Date(c.createdAt).toISOString() : '';
        const addr = c.location?.address ? `"${c.location.address.replace(/"/g, '""')}"` : '""';
        const desc = c.text ? `"${c.text.replace(/"/g, '""')}"` : '""';

        return [id, cat, prio, sev, st, dept, dt, addr, desc].join(',');
      });

      const csvString = [headers.join(','), ...csvRows].join('\r\n');
      const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      const dateStr = new Date().toISOString().split('T')[0];
      link.setAttribute('download', `grievanceiq_operations_${dateStr}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      toast.success(`Exported ${exportItems.length} complaints successfully!`, { id: toastId });
    } catch (err) {
      console.error('Export error:', err);
      toast.error('Failed to generate CSV export', { id: toastId });
    } finally {
      setIsExporting(false);
    }
  };

  // Open drawer for a complaint (or fetch full single record if needed)
  const handleOpenDrawer = async (complaint) => {
    try {
      const res = await api.get(`/complaints/${complaint._id}`);
      setDrawerComplaint(res.data.complaint || complaint);
    } catch (err) {
      // Fall back to in-memory complaint if detail fetch fails
      setDrawerComplaint(complaint);
    }
  };

  // Retry AI processing for a complaint
  const handleRetryProcessing = async (complaintOrId) => {
    try {
      const id = typeof complaintOrId === 'object' && complaintOrId?._id ? complaintOrId._id : complaintOrId;
      const res = await api.post(`/complaints/${id}/retry`);
      toast.success(res.data.message || 'AI processing job enqueued');
      await fetchComplaints(page, filters);
      if (drawerComplaint && drawerComplaint._id === id) {
        setDrawerComplaint((prev) => ({
          ...prev,
          processingStatus: 'PROCESSING',
          processingError: null
        }));
      }
      return true;
    } catch (err) {
      console.error('Retry processing error:', err);
      const msg = err.response?.data?.error || err.message || 'Failed to queue reprocessing';
      toast.error(msg);
      return false;
    }
  };

  if (initialLoading) {
    return (
      <div className="admin-dashboard">
        <div className="admin-container">
          <Skeleton style={{ height: 90, borderRadius: 14, marginBottom: '1.5rem' }} />
          <Skeleton style={{ height: 50, borderRadius: 10, marginBottom: '1.5rem' }} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1rem', marginBottom: '1.5rem' }}>
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} style={{ height: 110, borderRadius: 10 }} />
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '1.5rem' }}>
            <Skeleton style={{ height: 320, borderRadius: 10 }} />
            <Skeleton style={{ height: 320, borderRadius: 10 }} />
          </div>
        </div>
      </div>
    );
  }

  const s = summary?.summary || {};
  const analytics = summary?.analytics || {};
  const priorityData = summary?.priorityBreakdown || [];
  const deptData = summary?.departmentBreakdown || [];
  const trendData = summary?.trend || [];
  const categoryData = summary?.categoryBreakdown || [];
  const mapPins = summary?.mapPins || [];

  return (
    <div className="admin-dashboard">
      <div className="admin-container">
        {/* Operations Header */}
        <AdminHeader
          lastRefreshed={lastRefreshed}
          onRefresh={handleRefresh}
          onExportCsv={handleExportCsv}
          onOpenReviews={() => handleTabChange('wicr-reviews')}
          isRefreshing={isRefreshing}
          isExporting={isExporting}
          pendingReviewsCount={pendingReviewsCount}
          totalComplaints={complaintsData.total}
        />

        {/* Navigation Tabs */}
        <AdminNav
          activeTab={activeTab}
          onChangeTab={handleTabChange}
          counts={{
            complaints: complaintsData.total,
            civicIssues: civicIssues.length,
            wicrReviews: pendingReviewsCount,
            mapPins: mapPins.length
          }}
        />

        {/* ── Tab 1: Overview (Department Board + Recent Status) ── */}
        {activeTab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* 4 Essential Summary Cards */}
            <div className="admin-kpi-grid">
              <KpiCard
                title="Total Complaints"
                value={s.total ?? complaintsData.total ?? 0}
                subtitle="All submitted complaints"
                icon={Layers}
                iconBg="rgba(79, 70, 229, 0.1)"
                iconColor="var(--admin-primary)"
                onClick={() => handleTabChange('complaints')}
              />

              <KpiCard
                title="Active / Pending"
                value={s.pending ?? 0}
                subtitle="Pending, in review, or assigned"
                icon={Clock}
                iconBg="rgba(217, 119, 6, 0.1)"
                iconColor="var(--admin-warning)"
                onClick={() => {
                  handleFilterChange('status', 'Pending');
                  handleTabChange('complaints');
                }}
              />

              <KpiCard
                title="High / Critical"
                value={s.highPriority ?? 0}
                subtitle="Requires priority attention"
                icon={AlertTriangle}
                iconBg="rgba(220, 38, 38, 0.1)"
                iconColor="var(--admin-danger)"
                onClick={() => {
                  handleFilterChange('priority', 'High');
                  handleTabChange('complaints');
                }}
              />

              <KpiCard
                title="Resolved"
                value={s.resolved ?? 0}
                subtitle="Completed & closed"
                icon={CheckCircle2}
                iconBg="rgba(5, 150, 105, 0.1)"
                iconColor="var(--admin-success)"
                onClick={() => {
                  handleFilterChange('status', 'Resolved');
                  handleTabChange('complaints');
                }}
              />
            </div>

            {/* Department-Wise Complaints Board */}
            <div className="admin-card">
              <div className="admin-card-header" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <h2 className="admin-card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Building2 size={18} style={{ color: 'var(--admin-primary)' }} />
                    <span>Department-Wise Complaints</span>
                  </h2>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--admin-text-muted)' }}>
                    Select a department to view and manage its assigned citizen complaints.
                  </p>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleTabChange('civic-issues')}
                >
                  <GitMerge size={14} />
                  <span>Merged Issues &amp; Sequences ({civicIssues.length})</span>
                </button>
              </div>

              {deptData.length === 0 ? (
                <p style={{ margin: 0, color: 'var(--admin-text-muted)', fontSize: '0.875rem' }}>
                  No department assignments recorded yet.
                </p>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Department</th>
                        <th>Complaints</th>
                        <th>Workload Share</th>
                        <th style={{ textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deptData.map((dept) => {
                        const totalCount = s.total || complaintsData.total || 1;
                        const pct = Math.min(100, Math.round((dept.value / totalCount) * 100));
                        return (
                          <tr key={dept.name}>
                            <td style={{ fontWeight: 600, color: 'var(--admin-text-main)' }}>{dept.name}</td>
                            <td style={{ fontWeight: 700 }}>{dept.value}</td>
                            <td style={{ minWidth: 160 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                                <div style={{ flex: 1, height: 7, background: '#e2e8f0', borderRadius: 999, overflow: 'hidden' }}>
                                  <div style={{ width: `${pct}%`, height: '100%', background: 'var(--admin-primary)' }} />
                                </div>
                                <span style={{ fontSize: '0.78rem', color: 'var(--admin-text-muted)', minWidth: 36 }}>{pct}%</span>
                              </div>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  handleFilterChange('department', dept.name);
                                  handleTabChange('complaints');
                                }}
                              >
                                <span>View Complaints</span>
                                <ArrowRight size={13} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Recent Complaints with Date, Status & Processing */}
            <div className="admin-card">
              <div className="admin-card-header" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <h2 className="admin-card-title">Recent Complaints &amp; Processing Status</h2>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--admin-text-muted)' }}>
                    Latest citizen grievances with reported date, assigned department, status, and AI processing state.
                  </p>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleTabChange('complaints')}
                >
                  <span>Open Full Registry</span>
                  <ArrowRight size={13} />
                </button>
              </div>

              {complaintsData.complaints.length === 0 ? (
                <p style={{ margin: 0, color: 'var(--admin-text-muted)', fontSize: '0.875rem' }}>
                  No complaints available yet.
                </p>
              ) : (
                <div className="admin-table-container">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Complaint</th>
                        <th>Department</th>
                        <th>Date</th>
                        <th>Status</th>
                        <th>Processing</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {complaintsData.complaints.slice(0, 8).map((c) => {
                        const shortId = (c._id || '').slice(-6);
                        const statusSlug = (c.status || 'pending').toLowerCase().replace(/\s+/g, '');
                        return (
                          <tr key={c._id}>
                            <td style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--admin-primary)' }}>
                              #{shortId}
                            </td>
                            <td style={{ maxWidth: 280 }}>
                              <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={c.text}>
                                {c.text}
                              </div>
                            </td>
                            <td>{c.recommendedDepartment || 'Unassigned'}</td>
                            <td style={{ color: 'var(--admin-text-muted)', whiteSpace: 'nowrap' }}>
                              {c.createdAt ? new Date(c.createdAt).toLocaleDateString() : 'N/A'}
                            </td>
                            <td>
                              <span className={`admin-badge admin-badge-status-${statusSlug}`}>
                                {c.status}
                              </span>
                            </td>
                            <td>
                              {c.processingStatus === 'PROCESSED' ? (
                                <span className="admin-badge admin-badge-resolved">Processed</span>
                              ) : c.processingStatus === 'PROCESSING' ? (
                                <span className="admin-badge admin-badge-inreview" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  <Loader size={11} className="spinner-icon" /> Processing
                                </span>
                              ) : c.processingStatus === 'FAILED' ? (
                                <span className="admin-badge admin-badge-critical">Failed</span>
                              ) : (
                                <span className="admin-badge admin-badge-pending">Pending</span>
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => handleOpenDrawer(c)}
                                >
                                  <Eye size={13} />
                                  <span>Details</span>
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setStatusModalComplaint(c)}
                                >
                                  <Edit3 size={13} />
                                  <span>Status</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Tab 2: Complaint Intelligence ─────────────────────── */}
        {activeTab === 'complaints' && (
          <ComplaintsTable
            complaints={complaintsData.complaints}
            total={complaintsData.total}
            page={complaintsData.page}
            pages={complaintsData.pages}
            limit={10}
            filters={filters}
            categories={categoryData}
            departments={deptData}
            onFilterChange={handleFilterChange}
            onResetFilters={handleResetFilters}
            onPageChange={handlePageChange}
            onOpenDrawer={handleOpenDrawer}
            onOpenStatusModal={setStatusModalComplaint}
            onRetryProcessing={handleRetryProcessing}
            loading={complaintsLoading}
          />
        )}

        {/* ── Tab 3: Civic Issues & DAG Workflow ───────────────── */}
        {activeTab === 'civic-issues' && (
          <CivicIssuesManager
            civicIssues={civicIssues}
            onRefreshList={fetchGlobalMetrics}
          />
        )}

        {/* ── Tab: WICR Review Queue (FR06) ──────────────────────── */}
        {activeTab === 'wicr-reviews' && (
          <WicrReviewQueue />
        )}

        {/* ── Tab 4: Incident Map ────────────────────────────────── */}
        {activeTab === 'incident-map' && (
          <IncidentMapSection
            mapPins={mapPins}
            similarGroups={similarGroups}
            onSelectComplaint={handleOpenDrawer}
          />
        )}
      </div>

      {/* Complaint Details Drawer */}
      <ComplaintDrawer
        complaint={drawerComplaint}
        isOpen={Boolean(drawerComplaint)}
        onClose={() => setDrawerComplaint(null)}
        onOpenStatusModal={setStatusModalComplaint}
        onRetryProcessing={handleRetryProcessing}
      />

      {/* Status Update Modal */}
      <StatusUpdateModal
        complaint={statusModalComplaint}
        isOpen={Boolean(statusModalComplaint)}
        onClose={() => setStatusModalComplaint(null)}
        onSuccess={() => {
          fetchGlobalMetrics();
          fetchComplaints(page, filters);
        }}
      />
    </div>
  );
}
