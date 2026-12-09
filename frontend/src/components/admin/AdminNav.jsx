// src/components/admin/AdminNav.jsx
import React from 'react';
import { LayoutDashboard, FileText, GitMerge, MapPin, Scale } from 'lucide-react';

export default function AdminNav({ activeTab, onChangeTab, counts = {} }) {
  const tabs = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    {
      id: 'complaints',
      label: 'All Complaints',
      ariaLabel: 'All Complaints & Complaint Intelligence',
      icon: FileText,
      count: counts.complaints
    },
    {
      id: 'civic-issues',
      label: 'Merged Issues & Workflow',
      ariaLabel: 'Merged Issues and Department Workflow',
      icon: GitMerge,
      count: counts.civicIssues
    },
    {
      id: 'wicr-reviews',
      label: 'Human Verification',
      ariaLabel: 'Human Verification',
      icon: Scale,
      count: counts.wicrReviews
    },
    {
      id: 'incident-map',
      label: 'Incident Map',
      ariaLabel: 'Incident Map',
      icon: MapPin,
      count: counts.mapPins
    }
  ];

  return (
    <nav className="admin-nav-bar" aria-label="Dashboard views" role="tablist">
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            className={`admin-nav-tab ${isActive ? 'active' : ''}`}
            onClick={() => onChangeTab(tab.id)}
            aria-selected={isActive}
            aria-label={tab.ariaLabel || tab.label}
            role="tab"
          >
            <Icon size={16} />
            <span>{tab.label}</span>
            {tab.count != null && tab.count > 0 && (
              <span className="admin-tab-count">{tab.count}</span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
