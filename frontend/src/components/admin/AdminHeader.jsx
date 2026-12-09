import React from 'react';
import { RefreshCw, Download, Building2, Scale } from 'lucide-react';

export default function AdminHeader({
  lastRefreshed,
  onRefresh,
  onExportCsv,
  onOpenReviews,
  isRefreshing,
  isExporting,
  pendingReviewsCount = 0,
  totalComplaints = 0
}) {
  return (
    <header className="admin-header">
      <div className="admin-header-title-wrap">
        <div className="admin-header-badge-icon" aria-hidden="true">
          <Building2 size={22} />
        </div>
        <div>
          <h1 className="admin-header-title">Municipal Operations Center</h1>
          <div className="admin-header-subtitle">
            <span>Department Complaint Tracking &amp; Workflow Coordination</span>
            {totalComplaints > 0 && (
              <>
                <span aria-hidden="true">•</span>
                <span>{totalComplaints} Total Records</span>
              </>
            )}
            {lastRefreshed && (
              <>
                <span aria-hidden="true">•</span>
                <span>Updated {lastRefreshed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="admin-header-actions">
        {pendingReviewsCount > 0 && onOpenReviews && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenReviews}
            title="Review borderline complaint pairs"
            style={{ borderColor: '#fcd34d', background: '#fffbeb', color: '#92400e' }}
          >
            <Scale size={14} />
            <span>Pending Reviews ({pendingReviewsCount})</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onRefresh}
          disabled={isRefreshing}
          title="Refresh dashboard data"
        >
          <RefreshCw size={14} className={isRefreshing ? 'spinner' : ''} />
          <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
        </button>

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={onExportCsv}
          disabled={isExporting}
          title="Export matching complaints to CSV"
        >
          <Download size={14} />
          <span>{isExporting ? 'Exporting...' : 'Export CSV'}</span>
        </button>
      </div>
    </header>
  );
}
