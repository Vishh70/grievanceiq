// src/components/admin/CivicIssuesManager.jsx
import React, { useState, useEffect, useMemo } from 'react';
import {
  GitMerge, ArrowRight, CheckCircle2, Clock, Lock, Play,
  Check, X, Plus, RefreshCw, Building2, ShieldCheck,
  Search, FileText, GitBranch
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../services/api';
import MunicipalDagViewer from './MunicipalDagViewer';

export default function CivicIssuesManager({
  civicIssues = [],
  onRefreshList,
  loading = false
}) {
  const [selectedIssueId, setSelectedIssueId] = useState(null);
  const [selectedIssue, setSelectedIssue] = useState(null);
  const [routingData, setRoutingData] = useState(null);
  const [executionPlan, setExecutionPlan] = useState(null);
  const [dependencies, setDependencies] = useState([]);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [routingInProgress, setRoutingInProgress] = useState(false);
  const [verifyingIssue, setVerifyingIssue] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [activeTab, setActiveTab] = useState('sequence'); // 'sequence' | 'complaints' | 'relationships'

  // Add dependency modal state
  const [showAddDepModal, setShowAddDepModal] = useState(false);
  const [targetTaskId, setTargetTaskId] = useState('');
  const [prereqTaskId, setPrereqTaskId] = useState('');
  const [savingDep, setSavingDep] = useState(false);

  useEffect(() => {
    if (civicIssues && civicIssues.length > 0) {
      if (!selectedIssueId || !civicIssues.some(i => i.id === selectedIssueId)) {
        loadIssueDetails(civicIssues[0].id);
      }
    }
  }, [civicIssues]);

  useEffect(() => {
    if (!showAddDepModal) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setShowAddDepModal(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showAddDepModal]);

  const loadIssueDetails = async (id) => {
    setSelectedIssueId(id);
    setLoadingDetails(true);
    try {
      const [issueRes, routingRes, planRes, depsRes] = await Promise.all([
        api.get(`/civic-issues/${id}`).catch(() => null),
        api.get(`/civic-issues/${id}/routing`).catch(() => null),
        api.get(`/civic-issues/${id}/execution-plan`).catch(() => null),
        api.get(`/civic-issues/${id}/dependencies`).catch(() => null)
      ]);

      if (issueRes?.data) setSelectedIssue(issueRes.data);
      if (routingRes?.data) setRoutingData(routingRes.data);
      if (planRes?.data) setExecutionPlan(planRes.data);
      if (depsRes?.data) setDependencies(depsRes.data || []);
    } catch {
      toast.error('Failed to load issue details');
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleTriggerRouting = async (id) => {
    setRoutingInProgress(true);
    const toastId = toast.loading('Generating department sequence...');
    try {
      await api.post(`/civic-issues/${id}/route`);
      toast.success('Department sequence updated.', { id: toastId });
      await loadIssueDetails(id);
      if (onRefreshList) onRefreshList();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Routing execution failed', { id: toastId });
    } finally {
      setRoutingInProgress(false);
    }
  };

  const handleUpdateTaskStatus = async (taskId, newStatus) => {
    const toastId = toast.loading(`Updating task to ${newStatus}...`);
    try {
      await api.patch(`/tasks/${taskId}/status`, { status: newStatus });
      toast.success(`Task marked ${newStatus}`, { id: toastId });
      if (selectedIssueId) await loadIssueDetails(selectedIssueId);
    } catch (err) {
      const errCode = err.response?.data?.error;
      const errMsg = err.response?.data?.message || err.response?.data?.error || 'Failed to update task status';
      if (errCode === 'TASK_locked') {
        toast.error('Prerequisite tasks must be completed first.', { id: toastId });
      } else {
        toast.error(errMsg, { id: toastId });
      }
    }
  };

  const handleVerifyTask = async (taskId) => {
    const toastId = toast.loading('Verifying task...');
    try {
      await api.post(`/tasks/${taskId}/verify`, { notes: 'Verified by municipal official.' });
      toast.success('Task verified!', { id: toastId });
      if (selectedIssueId) await loadIssueDetails(selectedIssueId);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to verify task', { id: toastId });
    }
  };

  const handleVerifyResolution = async () => {
    if (!selectedIssueId) return;
    setVerifyingIssue(true);
    const toastId = toast.loading('Verifying and closing issue...');
    try {
      await api.post(`/civic-issues/${selectedIssueId}/verify-resolution`, {
        notes: 'All department tasks completed and verified.'
      });
      toast.success('Issue verified and linked complaints resolved.', { id: toastId });
      await loadIssueDetails(selectedIssueId);
      if (onRefreshList) onRefreshList();
    } catch (err) {
      toast.error(err.response?.data?.message || err.response?.data?.error || 'Verification failed', { id: toastId });
    } finally {
      setVerifyingIssue(false);
    }
  };

  const handleAddDependency = async (e) => {
    e.preventDefault();
    if (!targetTaskId || !prereqTaskId || targetTaskId === prereqTaskId) {
      toast.error('Select two different tasks.');
      return;
    }
    setSavingDep(true);
    const toastId = toast.loading('Adding dependency...');
    try {
      await api.post(`/civic-issues/${selectedIssueId}/dependencies`, {
        taskId: targetTaskId,
        dependsOnTaskId: prereqTaskId
      });
      toast.success('Dependency added.', { id: toastId });
      setShowAddDepModal(false);
      setTargetTaskId('');
      setPrereqTaskId('');
      await loadIssueDetails(selectedIssueId);
    } catch (err) {
      toast.error(err.response?.data?.message || err.response?.data?.error || 'Failed to add dependency', { id: toastId });
    } finally {
      setSavingDep(false);
    }
  };

  const allTasks = useMemo(() => routingData?.tasks || [], [routingData]);

  const filteredIssues = useMemo(() => {
    return civicIssues.filter((issue) => {
      const matchesSearch =
        !searchQuery ||
        (issue.title && issue.title.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (issue.id && issue.id.toLowerCase().includes(searchQuery.toLowerCase()));

      const status = (issue.status || 'OPEN').toUpperCase();
      let matchesStatus = true;
      if (statusFilter === 'OPEN') matchesStatus = status === 'OPEN';
      else if (statusFilter === 'IN_PROGRESS') matchesStatus = status === 'IN_PROGRESS';
      else if (statusFilter === 'COMPLETED') matchesStatus = ['COMPLETED', 'RESOLVED', 'VERIFIED'].includes(status);

      return matchesSearch && matchesStatus;
    });
  }, [civicIssues, searchQuery, statusFilter]);

  const { taskPrereqsMap, taskDownstreamMap } = useMemo(() => {
    const prereqs = {};
    const downstream = {};
    allTasks.forEach((t) => {
      prereqs[t.id] = [];
      downstream[t.id] = [];
    });
    dependencies.forEach((dep) => {
      const prereqTask = allTasks.find((t) => t.id === dep.depends_on_task_id);
      const targetTask = allTasks.find((t) => t.id === dep.task_id);
      if (prereqTask && prereqs[dep.task_id]) prereqs[dep.task_id].push(prereqTask);
      if (targetTask && downstream[dep.depends_on_task_id]) downstream[dep.depends_on_task_id].push(targetTask);
    });
    return { taskPrereqsMap: prereqs, taskDownstreamMap: downstream };
  }, [allTasks, dependencies]);

  const getStatusStyle = (status) => {
    const s = (status || 'OPEN').toUpperCase();
    if (['COMPLETED', 'RESOLVED', 'VERIFIED'].includes(s)) {
      return { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' };
    }
    if (s === 'IN_PROGRESS') {
      return { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
    }
    if (s === 'CANCELLED') {
      return { bg: '#fef2f2', color: '#b91c1c', border: '#fecaca' };
    }
    return { bg: '#fffbeb', color: '#b45309', border: '#fde68a' };
  };

  const formatDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : 'N/A');

  const totalTasks = allTasks.length;
  const finishedTasks = allTasks.filter((t) => ['COMPLETED', 'VERIFIED'].includes(t.status)).length;
  const allTasksFinished = totalTasks > 0 && finishedTasks === totalTasks;
  const isIssueVerified = selectedIssue?.status === 'VERIFIED';

  return (
    <div style={{ display: 'grid', gridTemplateColumns: selectedIssueId ? '340px 1fr' : '1fr', gap: '1.25rem', alignItems: 'start' }}>
      {/* ── Left Column: Merged Issues List ── */}
      <div className="admin-card" style={{ padding: '1.15rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem', paddingBottom: '0.75rem', borderBottom: '1px solid var(--admin-border)' }}>
          <div>
            <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <GitMerge size={17} style={{ color: 'var(--admin-primary)' }} />
              <span>Merged Issues ({civicIssues.length})</span>
            </h3>
            <p style={{ fontSize: '0.75rem', color: 'var(--admin-text-muted)', margin: '0.2rem 0 0' }}>
              Close citizen complaints grouped together
            </p>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onRefreshList}
            disabled={loading}
            title="Refresh list"
            style={{ padding: '0.35rem 0.5rem' }}
          >
            <RefreshCw size={13} className={loading ? 'spinner' : ''} />
          </button>
        </div>

        {/* Search & Status Filter */}
        <div style={{ position: 'relative', marginBottom: '0.6rem' }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--admin-text-muted)' }} />
          <input
            type="text"
            placeholder="Search merged issues..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              width: '100%',
              padding: '0.45rem 0.75rem 0.45rem 2rem',
              fontSize: '0.8125rem',
              border: '1px solid var(--admin-border)',
              borderRadius: 'var(--admin-radius-sm)',
              background: '#f8fafc',
              boxSizing: 'border-box'
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', marginBottom: '0.85rem', flexWrap: 'wrap' }}>
          {['ALL', 'OPEN', 'IN_PROGRESS', 'COMPLETED'].map((st) => {
            const active = statusFilter === st;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                style={{
                  fontSize: '0.72rem',
                  fontWeight: 600,
                  padding: '0.2rem 0.55rem',
                  borderRadius: 999,
                  border: '1px solid',
                  borderColor: active ? 'var(--admin-primary)' : 'var(--admin-border)',
                  background: active ? 'var(--admin-primary)' : '#ffffff',
                  color: active ? '#ffffff' : 'var(--admin-text-muted)',
                  cursor: 'pointer'
                }}
              >
                {st === 'IN_PROGRESS' ? 'In Progress' : st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
              </button>
            );
          })}
        </div>

        {filteredIssues.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--admin-text-muted)', fontSize: '0.85rem' }}>
            No matching merged issues.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '640px', overflowY: 'auto' }}>
            {filteredIssues.map((issue) => {
              const isSelected = selectedIssueId === issue.id;
              const badge = getStatusStyle(issue.status);
              return (
                <button
                  key={issue.id}
                  type="button"
                  onClick={() => loadIssueDetails(issue.id)}
                  style={{
                    textAlign: 'left',
                    width: '100%',
                    padding: '0.8rem 0.9rem',
                    borderRadius: 'var(--admin-radius-sm)',
                    border: `1.5px solid ${isSelected ? 'var(--admin-primary)' : 'var(--admin-border)'}`,
                    background: isSelected ? 'var(--admin-primary-light)' : '#ffffff',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
                    <span style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--admin-text-main)' }}>
                      {issue.title || `Issue #${(issue.id || '').slice(-6)}`}
                    </span>
                    <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: badge.bg, color: badge.color, border: `1px solid ${badge.border}` }}>
                      {issue.status || 'OPEN'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--admin-text-muted)' }}>
                    <span><strong>{issue.complaint_count || 0}</strong> merged complaint(s)</span>
                    <span>{formatDate(issue.updated_at || issue.created_at)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Right Column: Issue Detail, Merging & Department Sequence ── */}
      {selectedIssueId && (
        <div className="admin-card" style={{ padding: '1.35rem' }}>
          {loadingDetails ? (
            <div style={{ textAlign: 'center', padding: '4rem 1rem', color: 'var(--admin-text-muted)' }}>
              <div className="spinner" style={{ margin: '0 auto 0.75rem', width: 26, height: 26 }} />
              <span>Loading workflow and department sequence...</span>
            </div>
          ) : (
            <>
              {/* Clean Issue Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', paddingBottom: '1rem', borderBottom: '1px solid var(--admin-border)', marginBottom: '1rem' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.3rem' }}>
                    <h2 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0, color: 'var(--admin-text-main)' }}>
                      {selectedIssue?.title || `Issue #${selectedIssueId.slice(0, 8)}`}
                    </h2>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: 4, ...getStatusStyle(selectedIssue?.status) }}>
                      {selectedIssue?.status || 'OPEN'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--admin-text-muted)', display: 'flex', gap: '0.85rem', flexWrap: 'wrap' }}>
                    <span>Merged Complaints: <strong>{selectedIssue?.complaints?.length || selectedIssue?.complaint_count || 0}</strong></span>
                    <span>Progress: <strong>{finishedTasks}/{totalTasks} tasks done</strong></span>
                    <span>Updated: <strong>{formatDate(selectedIssue?.updated_at || selectedIssue?.created_at)}</strong></span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {allTasksFinished && !isIssueVerified && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleVerifyResolution}
                      disabled={verifyingIssue}
                      style={{ background: '#059669', color: '#ffffff' }}
                    >
                      <ShieldCheck size={14} />
                      <span>{verifyingIssue ? 'Closing...' : 'Verify & Close Issue'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleTriggerRouting(selectedIssueId)}
                    disabled={routingInProgress}
                  >
                    <RefreshCw size={13} className={routingInProgress ? 'spinner' : ''} />
                    <span>{allTasks.length === 0 ? 'Generate Sequence' : 'Refresh Sequence'}</span>
                  </button>
                </div>
              </div>

              {/* 3 Clear Sub-Tabs */}
              <div style={{ display: 'flex', gap: '0.75rem', borderBottom: '1px solid var(--admin-border)', marginBottom: '1.15rem', overflowX: 'auto' }}>
                {[
                  { id: 'sequence', label: `Department Sequence (${executionPlan?.stages?.length || 0} Stages)`, icon: GitBranch },
                  { id: 'complaints', label: `Merged Complaints (${selectedIssue?.complaints?.length || selectedIssue?.complaint_count || 0})`, icon: FileText },
                  { id: 'relationships', label: 'Department Links & Rules', icon: Building2 }
                ].map((t) => {
                  const Icon = t.icon;
                  const active = activeTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveTab(t.id)}
                      style={{
                        padding: '0.55rem 0.4rem',
                        fontSize: '0.84rem',
                        fontWeight: 700,
                        border: 'none',
                        borderBottom: `2px solid ${active ? 'var(--admin-primary)' : 'transparent'}`,
                        background: 'none',
                        color: active ? 'var(--admin-primary)' : 'var(--admin-text-muted)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      <Icon size={14} />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* ── Sub-Tab 1: Department Execution Sequence ── */}
              {activeTab === 'sequence' && (
                <div>
                  {(!executionPlan?.stages || executionPlan.stages.length === 0) ? (
                    <div style={{ textAlign: 'center', padding: '2.5rem 1rem', background: '#f8fafc', borderRadius: 'var(--admin-radius-sm)', border: '1px dashed var(--admin-border)', color: 'var(--admin-text-muted)' }}>
                      <p style={{ margin: '0 0 0.85rem' }}>No department work sequence generated yet for this issue.</p>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => handleTriggerRouting(selectedIssueId)}
                        disabled={routingInProgress}
                      >
                        Generate Sequence Now
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* Horizontal Stage Overview */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', overflowX: 'auto', padding: '0.75rem', background: '#f8fafc', borderRadius: 'var(--admin-radius-sm)', border: '1px solid var(--admin-border)', marginBottom: '1rem' }}>
                        {executionPlan.stages.map((stage, idx) => {
                          const stageTasks = stage.tasks.map((id) => allTasks.find((t) => t.id === id)).filter(Boolean);
                          const depts = [...new Set(stageTasks.map((t) => t.department_id || t.department).filter(Boolean))];
                          const doneCount = stageTasks.filter((t) => ['COMPLETED', 'VERIFIED'].includes(t.status)).length;
                          const isComplete = stageTasks.length > 0 && doneCount === stageTasks.length;

                          return (
                            <React.Fragment key={stage.stage}>
                              <div style={{ padding: '0.45rem 0.75rem', borderRadius: 6, background: isComplete ? '#ecfdf5' : '#ffffff', border: `1px solid ${isComplete ? '#a7f3d0' : '#cbd5e1'}`, whiteSpace: 'nowrap' }}>
                                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--admin-text-main)' }}>
                                  Stage {stage.stage} ({doneCount}/{stageTasks.length})
                                </div>
                                <div style={{ fontSize: '0.7rem', color: 'var(--admin-text-muted)' }}>
                                  {depts.join(', ') || 'Assigned Dept'}
                                </div>
                              </div>
                              {idx < executionPlan.stages.length - 1 && <ArrowRight size={14} style={{ color: '#94a3b8', flexShrink: 0 }} />}
                            </React.Fragment>
                          );
                        })}
                      </div>

                      {/* Stage-by-Stage Task Table */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        {executionPlan.stages.map((stage) => {
                          const stageTasks = stage.tasks.map((id) => allTasks.find((t) => t.id === id)).filter(Boolean);
                          return (
                            <div key={stage.stage} style={{ border: '1px solid var(--admin-border)', borderRadius: 'var(--admin-radius-sm)', overflow: 'hidden' }}>
                              <div style={{ padding: '0.6rem 1rem', background: '#f8fafc', borderBottom: '1px solid var(--admin-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <strong style={{ fontSize: '0.85rem', color: 'var(--admin-text-main)' }}>
                                  Stage {stage.stage}
                                </strong>
                                <span style={{ fontSize: '0.75rem', color: 'var(--admin-text-muted)' }}>
                                  {stageTasks.filter((t) => ['COMPLETED', 'VERIFIED'].includes(t.status)).length} of {stageTasks.length} done
                                </span>
                              </div>

                              <div style={{ display: 'flex', flexDirection: 'column' }}>
                                {stageTasks.map((task, tIdx) => {
                                  const readiness = executionPlan.taskReadiness?.[task.id];
                                  const prereqs = taskPrereqsMap[task.id] || [];
                                  const downstreams = taskDownstreamMap[task.id] || [];
                                  const lockedBy = readiness?.lockedBy || [];
                                  const badge = getStatusStyle(task.status);
                                  const deptName = task.department_id || task.department || 'Municipal Dept';

                                  return (
                                    <div
                                      key={task.id}
                                      style={{
                                        padding: '0.85rem 1rem',
                                        borderTop: tIdx > 0 ? '1px solid var(--admin-border-subtle)' : 'none',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        gap: '1rem',
                                        flexWrap: 'wrap',
                                        background: '#ffffff'
                                      }}
                                    >
                                      <div style={{ flex: 1, minWidth: 240 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.2rem' }}>
                                          <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: '#eef2ff', color: '#4338ca' }}>
                                            {deptName}
                                          </span>
                                          <strong style={{ fontSize: '0.9rem', color: 'var(--admin-text-main)' }}>{task.title}</strong>
                                          <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: badge.bg, color: badge.color, border: `1px solid ${badge.border}` }}>
                                            {task.status}
                                          </span>
                                          <span style={{ fontSize: '0.72rem', color: 'var(--admin-text-muted)' }}>
                                            • {formatDate(task.completed_at || task.started_at || task.updated_at || task.created_at)}
                                          </span>
                                        </div>

                                        <p style={{ margin: '0 0 0.35rem', fontSize: '0.8rem', color: 'var(--admin-text-muted)' }}>
                                          {task.description}
                                        </p>

                                        {(prereqs.length > 0 || downstreams.length > 0 || (task.status === 'PENDING' && lockedBy.length > 0)) && (
                                          <div style={{ fontSize: '0.74rem', color: 'var(--admin-text-muted)', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                            {task.status === 'PENDING' && lockedBy.length > 0 && (
                                              <span style={{ color: '#b91c1c', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                                <Lock size={11} /> Waiting on: {lockedBy.map((id) => allTasks.find((t) => t.id === id)?.title || id.slice(0, 6)).join(', ')}
                                              </span>
                                            )}
                                            {prereqs.length > 0 && task.status !== 'PENDING' && (
                                              <span>After: {prereqs.map((p) => p.title).join(', ')}</span>
                                            )}
                                            {downstreams.length > 0 && (
                                              <span>Unlocks: {downstreams.map((d) => d.title).join(', ')}</span>
                                            )}
                                          </div>
                                        )}
                                      </div>

                                      <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                                        {task.status === 'PENDING' && readiness?.ready && (
                                          <button type="button" className="btn btn-primary btn-sm" onClick={() => handleUpdateTaskStatus(task.id, 'IN_PROGRESS')}>
                                            <Play size={12} /> <span>Start</span>
                                          </button>
                                        )}
                                        {task.status === 'IN_PROGRESS' && (
                                          <button type="button" className="btn btn-sm" onClick={() => handleUpdateTaskStatus(task.id, 'COMPLETED')} style={{ background: '#059669', color: '#ffffff' }}>
                                            <Check size={12} /> <span>Complete</span>
                                          </button>
                                        )}
                                        {task.status === 'COMPLETED' && (
                                          <button type="button" className="btn btn-sm" onClick={() => handleVerifyTask(task.id)} style={{ background: '#059669', color: '#ffffff' }}>
                                            <ShieldCheck size={12} /> <span>Verify</span>
                                          </button>
                                        )}
                                        {task.status === 'VERIFIED' && (
                                          <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#047857', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                            <CheckCircle2 size={13} /> Verified
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* ── Sub-Tab 2: Merged Citizen Complaints ── */}
              {activeTab === 'complaints' && (
                <div>
                  {(!selectedIssue?.complaints || selectedIssue.complaints.length === 0) ? (
                    <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--admin-text-muted)', background: '#f8fafc', borderRadius: 'var(--admin-radius-sm)' }}>
                      No linked complaints found for this issue.
                    </div>
                  ) : (
                    <div className="admin-table-container">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>ID</th>
                            <th>Complaint Description</th>
                            <th>Category</th>
                            <th>Priority</th>
                            <th>Status</th>
                            <th>Processing</th>
                            <th>Date</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedIssue.complaints.map((c) => {
                            const badge = getStatusStyle(c.status);
                            return (
                              <tr key={c.id}>
                                <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>#{c.id ? c.id.slice(-6) : ''}</td>
                                <td style={{ maxWidth: 320 }}>{c.description || c.title || 'Citizen complaint'}</td>
                                <td>{c.category || 'General'}</td>
                                <td>{c.priority || 'Medium'}</td>
                                <td>
                                  <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: badge.bg, color: badge.color, border: `1px solid ${badge.border}` }}>
                                    {c.status || 'Pending'}
                                  </span>
                                </td>
                                <td>{c.processing_status || 'PROCESSED'}</td>
                                <td style={{ whiteSpace: 'nowrap', color: 'var(--admin-text-muted)' }}>{formatDate(c.created_at)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* ── Sub-Tab 3: Department Links & Sequence Rules ── */}
              {activeTab === 'relationships' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
                    <div style={{ padding: '1rem', background: '#f8fafc', borderRadius: 'var(--admin-radius-sm)', border: '1px solid var(--admin-border)' }}>
                      <h4 style={{ margin: '0 0 0.65rem', fontSize: '0.85rem', fontWeight: 700 }}>Detected Issue Types</h4>
                      {(routingData?.issueTypes || []).length === 0 ? (
                        <span style={{ fontSize: '0.8rem', color: 'var(--admin-text-muted)' }}>None generated yet</span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                          {routingData.issueTypes.map((t, idx) => (
                            <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', background: '#ffffff', padding: '0.45rem 0.65rem', borderRadius: 4, border: '1px solid #e2e8f0', fontSize: '0.82rem' }}>
                              <span style={{ fontWeight: 600 }}>{t.label}</span>
                              <span style={{ color: 'var(--admin-primary)', fontWeight: 700 }}>{(t.confidence * 100).toFixed(0)}%</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div style={{ padding: '1rem', background: '#f8fafc', borderRadius: 'var(--admin-radius-sm)', border: '1px solid var(--admin-border)' }}>
                      <h4 style={{ margin: '0 0 0.65rem', fontSize: '0.85rem', fontWeight: 700 }}>Assigned Departments</h4>
                      {(routingData?.departments || []).length === 0 ? (
                        <span style={{ fontSize: '0.8rem', color: 'var(--admin-text-muted)' }}>None assigned yet</span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                          {routingData.departments.map((dept, idx) => {
                            const deptName = typeof dept === 'string' ? dept : dept.department || 'Department';
                            const reason = typeof dept === 'object' ? dept.reason : null;
                            return (
                              <div key={idx} style={{ background: '#ffffff', padding: '0.45rem 0.65rem', borderRadius: 4, border: '1px solid #e2e8f0' }}>
                                <div style={{ fontWeight: 700, fontSize: '0.82rem' }}>{deptName}</div>
                                {reason && <div style={{ fontSize: '0.73rem', color: 'var(--admin-text-muted)' }}>{reason}</div>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Explicit Department Sequence Links Table */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                      <h4 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 700 }}>Department Task Dependencies ({dependencies.length})</h4>
                      {allTasks.length >= 2 && (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowAddDepModal(true)}>
                          <Plus size={13} /> <span>Add Dependency</span>
                        </button>
                      )}
                    </div>

                    {dependencies.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--admin-text-muted)' }}>
                        No task dependencies recorded yet.
                      </p>
                    ) : (
                      <div className="admin-table-container">
                        <table className="admin-table">
                          <thead>
                            <tr>
                              <th>First (Prerequisite)</th>
                              <th>Department</th>
                              <th></th>
                              <th>Next (Unlocked After)</th>
                              <th>Department</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dependencies.map((dep, idx) => {
                              const pre = allTasks.find((t) => t.id === dep.depends_on_task_id);
                              const next = allTasks.find((t) => t.id === dep.task_id);
                              return (
                                <tr key={idx}>
                                  <td style={{ fontWeight: 600 }}>{pre?.title || dep.depends_on_task_id}</td>
                                  <td>{pre?.department_id || '—'}</td>
                                  <td style={{ textAlign: 'center', color: 'var(--admin-text-muted)' }}><ArrowRight size={14} /></td>
                                  <td style={{ fontWeight: 600 }}>{next?.title || dep.task_id}</td>
                                  <td>{next?.department_id || '—'}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Related Civic Issues (Knowledge Graph) */}
                  {Array.isArray(selectedIssue?.related_issues) && selectedIssue.related_issues.length > 0 && (
                    <div style={{ padding: '1rem', background: '#f8fafc', borderRadius: 'var(--admin-radius-sm)', border: '1px solid var(--admin-border)' }}>
                      <h4 style={{ margin: '0 0 0.65rem', fontSize: '0.85rem', fontWeight: 700 }}>
                        Related Civic Issues via Knowledge Graph ({selectedIssue.related_issues.length})
                      </h4>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                        {selectedIssue.related_issues.map((rel) => (
                          <div key={rel.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', background: '#ffffff', padding: '0.55rem 0.75rem', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--admin-text-main)' }}>{rel.title}</div>
                              <div style={{ fontSize: '0.74rem', color: 'var(--admin-text-muted)' }}>
                                {rel.primary_category} • {rel.priority} • {rel.evidence?.[0]?.reason || 'Related incident'}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => loadIssueDetails(rel.id)}
                            >
                              Inspect
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Staged Resolution & Causal Prerequisite Recommendations */}
                  <MunicipalDagViewer
                    selectedIssue={selectedIssue}
                    executionPlan={executionPlan}
                    allTasks={allTasks}
                    dependencies={dependencies}
                    onUpdateTaskStatus={handleUpdateTaskStatus}
                    onRefreshIssue={() => loadIssueDetails(selectedIssueId)}
                  />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Add Dependency Modal */}
      {showAddDepModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)', zIndex: 1300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
          onClick={() => setShowAddDepModal(false)}
        >
          <div
            className="admin-card"
            role="dialog"
            aria-modal="true"
            aria-label="Add Task Dependency"
            style={{ width: '100%', maxWidth: 480, padding: '1.5rem', position: 'relative' }}
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" onClick={() => setShowAddDepModal(false)} style={{ position: 'absolute', top: 14, right: 14, background: 'none', border: 'none', cursor: 'pointer' }}>
              <X size={18} />
            </button>
            <h3 style={{ margin: '0 0 0.35rem', fontSize: '1.1rem', fontWeight: 700 }}>Add Department Task Dependency</h3>
            <p style={{ margin: '0 0 1rem', fontSize: '0.8rem', color: 'var(--admin-text-muted)' }}>
              The prerequisite task must finish before the dependent task can start.
            </p>
            <form onSubmit={handleAddDependency}>
              <div style={{ marginBottom: '0.85rem' }}>
                <label className="form-label" style={{ display: 'block', marginBottom: '0.3rem', fontWeight: 600, fontSize: '0.8125rem' }}>
                  Prerequisite Task (Runs first)
                </label>
                <select className="form-select" value={prereqTaskId} onChange={(e) => setPrereqTaskId(e.target.value)} required style={{ width: '100%', padding: '0.5rem', borderRadius: 6, border: '1px solid var(--admin-border)' }}>
                  <option value="">Select prerequisite...</option>
                  {allTasks.map((t) => (
                    <option key={t.id} value={t.id}>{t.department_id ? `[${t.department_id}] ` : ''}{t.title}</option>
                  ))}
                </select>
              </div>
              <div style={{ marginBottom: '1.15rem' }}>
                <label className="form-label" style={{ display: 'block', marginBottom: '0.3rem', fontWeight: 600, fontSize: '0.8125rem' }}>
                  Dependent Task (Runs after)
                </label>
                <select className="form-select" value={targetTaskId} onChange={(e) => setTargetTaskId(e.target.value)} required style={{ width: '100%', padding: '0.5rem', borderRadius: 6, border: '1px solid var(--admin-border)' }}>
                  <option value="">Select dependent task...</option>
                  {allTasks.filter((t) => t.id !== prereqTaskId).map((t) => (
                    <option key={t.id} value={t.id}>{t.department_id ? `[${t.department_id}] ` : ''}{t.title}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
                <button type="button" className="btn btn-secondary" onClick={() => setShowAddDepModal(false)} disabled={savingDep}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={savingDep || !targetTaskId || !prereqTaskId}>
                  {savingDep ? 'Saving...' : 'Add Dependency'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
