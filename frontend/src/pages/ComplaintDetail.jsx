import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../services/api';
import Skeleton from '../components/Skeleton';
import { useAuth } from '../context/AuthContext';
import { MapPin, Calendar, Clock, AlertTriangle, Layers, Building, MessageSquare, Maximize2, X, CheckCircle2, ChevronLeft, Map, Globe, PlusCircle, Zap } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import ComplaintMap from '../components/ComplaintMap';

export default function ComplaintDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const [complaint, setComplaint] = useState(null);
  const [similar, setSimilar] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorStatus, setErrorStatus] = useState(null);
  const [lightbox, setLightbox] = useState(false);

  const fetchDetail = async () => {
    setLoading(true);
    setErrorStatus(null);
    try {
      const { data } = await api.get(`/complaints/${id}`);
      setComplaint(data.complaint);
      if (data.complaint.similarGroupId) {
        try {
          const simRes = await api.get(`/complaints/${id}/similar`);
          setSimilar(simRes.data.complaints || []);
        } catch (simErr) {
          console.warn('Failed to load similar complaints:', simErr);
        }
      }
    } catch (err) {
      console.error(err);
      setErrorStatus(err.response?.status || 500);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDetail();
  }, [id]);

  if (loading) return (
    <div className="page container">
      <Skeleton style={{ height: 180, borderRadius: 'var(--radius-md)', marginBottom: '2rem' }} />
      <div className="grid-responsive-sidebar" style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: '2rem' }}>
        <Skeleton style={{ height: 400, borderRadius: 'var(--radius-md)' }} />
        <Skeleton style={{ height: 400, borderRadius: 'var(--radius-md)' }} />
      </div>
    </div>
  );

  if (!complaint) return (
    <div className="page container" style={{ minHeight: '65vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <motion.div 
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="card text-center" 
        style={{ 
          maxWidth: '480px', 
          width: '100%',
          padding: '2.5rem 2rem', 
          background: 'rgba(15, 23, 42, 0.95)',
          backdropFilter: 'blur(20px)',
          border: '1px solid rgba(255,255,255,0.1)',
          boxShadow: '0 20px 40px rgba(0,0,0,0.5)',
          borderRadius: 'var(--radius-md)'
        }}
      >
        <div style={{
          width: '64px',
          height: '64px',
          borderRadius: '50%',
          background: 'rgba(239, 68, 68, 0.15)',
          border: '1px solid rgba(239, 68, 68, 0.3)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 1.25rem',
          color: '#ef4444'
        }}>
          <AlertTriangle size={32} />
        </div>
        <h2 style={{ fontSize: '1.4rem', fontWeight: 700, marginBottom: '0.5rem', color: '#f8fafc' }}>
          {errorStatus === 404 ? 'Complaint Not Found' : errorStatus === 403 ? 'Access Restricted' : 'Unable to Load Complaint'}
        </h2>
        <p className="text-muted text-sm" style={{ marginBottom: '1.5rem', lineHeight: 1.6 }}>
          {errorStatus === 404 
            ? 'The requested complaint ID does not exist or may have been removed. Explore the community feed to view active civic issues.'
            : errorStatus === 403
            ? 'You do not have permission to view internal details for this complaint.'
            : 'Could not communicate with the GrievanceIQ backend server. Please try again.'}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          {errorStatus && errorStatus !== 404 && errorStatus !== 403 && (
            <button onClick={fetchDetail} className="btn btn-primary" style={{ justifyContent: 'center', gap: '0.4rem', padding: '0.65rem' }}>
              Retry Connection
            </button>
          )}
          <Link to="/feed" className="btn btn-primary" style={{ textDecoration: 'none', justifyContent: 'center', gap: '0.4rem', padding: '0.65rem' }}>
            <Globe size={16} /> Explore Public Civic Feed
          </Link>
          <div style={{ display: 'flex', gap: '0.6rem' }}>
            <Link to="/complaints" className="btn btn-secondary" style={{ textDecoration: 'none', flex: 1, justifyContent: 'center', fontSize: '0.85rem' }}>
              My Complaints
            </Link>
            <Link to="/complaints/new" className="btn btn-secondary" style={{ textDecoration: 'none', flex: 1, justifyContent: 'center', fontSize: '0.85rem', gap: '0.3rem' }}>
              <PlusCircle size={14} /> New Issue
            </Link>
          </div>
        </div>
      </motion.div>
    </div>
  );

  const bColor = complaint.priority === 'Critical' ? 'var(--danger)' :
                 complaint.priority === 'High' ? 'var(--warning)' :
                 complaint.priority === 'Medium' ? 'var(--accent)' : 'var(--success)';

  return (
    <div className="page">
      <div className="container">
        
        {/* Navigation Breadcrumbs */}
        <div className="flex items-center gap-2 mb-2" style={{ fontSize: '0.88rem' }}>
          <button 
            type="button"
            onClick={() => window.history.length > 1 ? window.history.back() : window.location.assign('/feed')} 
            className="flex items-center gap-1 text-muted"
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: 'inherit', color: 'var(--text-muted)' }}
          >
            <ChevronLeft size={16} /> Back
          </button>
          <span style={{ color: 'var(--border)' }}>•</span>
          <Link to="/feed" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>Civic Feed</Link>
          <span style={{ color: 'var(--border)' }}>•</span>
          <Link to="/complaints" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>My Complaints</Link>
        </div>

        {/* Hero Banner (Light Theme) */}
        <motion.div 
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="card mb-2"
          style={{ 
            background: 'linear-gradient(135deg, #ffffff 0%, #f8fafc 100%)',
            borderLeft: `5px solid ${bColor}`,
            padding: '1.5rem 1.25rem',
            borderRadius: '16px',
            borderTop: '1px solid rgba(226, 232, 240, 0.9)',
            borderRight: '1px solid rgba(226, 232, 240, 0.9)',
            borderBottom: '1px solid rgba(226, 232, 240, 0.9)',
            boxShadow: '0 4px 20px -2px rgba(0, 0, 0, 0.05)'
          }}
        >
          <h1 style={{ fontSize: 'clamp(1.4rem, 3.5vw, 2rem)', fontWeight: 800, margin: '0.6rem 0 0.35rem', letterSpacing: '-0.02em', color: '#0f172a' }}>
            Complaint #{complaint._id.slice(-6).toUpperCase()}
          </h1>
          <p className="flex items-center gap-1 text-sm" style={{ color: '#64748b', flexWrap: 'wrap' }}>
            <Calendar size={14} /> Reported on {new Date(complaint.createdAt).toLocaleDateString()} by <strong style={{ color: '#334155' }}>{complaint.citizenId?.name || 'Citizen'}</strong>
          </p>
        </motion.div>

        <div className="grid-responsive-sidebar" style={{ paddingBottom: '6rem' }}>
          
          <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} className="flex-col gap-2">
            <div className="card" style={{ background: '#ffffff', border: '1px solid rgba(226, 232, 240, 0.9)', boxShadow: '0 4px 15px rgba(0,0,0,0.03)' }}>
              <h3 className="flex items-center gap-1 mb-1 pb-1" style={{ borderBottom: '1px solid var(--border)', color: '#0f172a' }}>
                <MessageSquare size={18} color="#4f46e5" /> Description
              </h3>
              <p style={{ fontSize: '1rem', whiteSpace: 'pre-wrap', color: '#1e293b', lineHeight: 1.7 }}>{complaint.text}</p>
            </div>

            {(complaint.imageBase64 || complaint.imageUrl) && (
              <div className="card" style={{ padding: '0.5rem', background: '#ffffff', border: '1px solid rgba(226, 232, 240, 0.9)' }}>
                <div 
                  style={{ position: 'relative', cursor: 'zoom-in', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}
                  onClick={() => setLightbox(true)}
                >
                  <img src={complaint.imageBase64 || complaint.imageUrl} alt="Evidence" style={{ width: '100%', maxHeight: '450px', objectFit: 'cover', display: 'block', transition: 'transform 0.3s' }} onMouseOver={e => e.currentTarget.style.transform='scale(1.02)'} onMouseOut={e => e.currentTarget.style.transform='scale(1)'} />
                  <div style={{ position: 'absolute', bottom: 15, right: 15, background: 'rgba(15, 23, 42, 0.85)', backdropFilter: 'blur(10px)', padding: '0.5rem 1rem', borderRadius: '30px', color: '#fff', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                    <Maximize2 size={14} /> Click to Enlarge
                  </div>
                </div>
              </div>
            )}

            <div className="card mt-2" style={{ background: '#ffffff', border: '1px solid rgba(226, 232, 240, 0.9)', boxShadow: '0 4px 15px rgba(0,0,0,0.03)' }}>
              <h3 className="mb-2 flex items-center gap-1" style={{ color: '#0f172a' }}><Clock size={18} color="#4f46e5"/> Status Timeline</h3>
              <div style={{ position: 'relative', paddingLeft: '1.5rem', marginTop: '1rem' }}>
                <div style={{ position: 'absolute', left: '11px', top: '24px', bottom: '24px', width: '2px', background: 'var(--border)' }}></div>
                {complaint.statusHistory.map((h, i) => {
                  const isLast = i === complaint.statusHistory.length - 1;
                  const isResolved = h.status === 'Resolved';
                  return (
                    <div key={i} style={{ position: 'relative', paddingLeft: '2.5rem', paddingBottom: isLast ? 0 : '2rem' }}>
                      <div style={{ 
                        position: 'absolute', left: '-5px', top: 0, width: '34px', height: '34px', 
                        borderRadius: '50%', background: isResolved ? 'var(--success)' : (isLast ? 'var(--accent)' : 'var(--bg-secondary)'), 
                        border: `4px solid var(--bg-card)`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: isLast || isResolved ? '#fff' : 'var(--text-muted)' 
                      }}>
                        {isResolved ? <CheckCircle2 size={16} /> : <Clock size={16} />}
                      </div>
                      <div className="card" style={{ padding: '1rem', background: isLast ? '#f8fafc' : 'transparent', border: isLast ? '1px solid #cbd5e1' : '1px solid var(--border)', boxShadow: 'none' }}>
                        <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '1rem' }}>{h.status}</div>
                        <div className="text-sm text-muted mt-1" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <Calendar size={12} /> {new Date(h.date || complaint.createdAt).toLocaleString()}
                        </div>
                        {h.note && (
                          <div className="text-sm mt-1" style={{ background: '#f1f5f9', padding: '0.75rem', borderRadius: 'var(--radius-sm)', borderLeft: '3px solid var(--accent-light)', marginTop: '0.75rem', color: '#334155' }}>
                            {h.note}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </motion.div>

          <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} className="flex-col gap-2">
            
            {/* Issue Summary Card — Single-Glance Overview */}
            <div className="card" style={{ background: '#ffffff', border: '1px solid rgba(226, 232, 240, 0.9)', boxShadow: '0 4px 15px rgba(0,0,0,0.04)' }}>
              <h3 className="mb-1 flex items-center gap-1" style={{ color: '#0f172a', fontSize: '1.05rem', fontWeight: 700 }}>
                <Layers size={18} color="#4f46e5" /> Issue Summary
              </h3>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.65rem', marginTop: '0.85rem' }}>
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.7rem 0.8rem' }}>
                  <div className="flex items-center gap-1" style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    <Layers size={12} /> Category
                  </div>
                  <div style={{ fontWeight: 700, fontSize: '0.92rem', color: '#0f172a', marginTop: '0.25rem' }}>
                    {complaint.category || 'Pending'}
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.7rem 0.8rem' }}>
                  <div className="flex items-center gap-1" style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    <Building size={12} /> Department
                  </div>
                  <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#0f172a', marginTop: '0.25rem', lineHeight: 1.3 }}>
                    {complaint.recommendedDepartment || 'Assigning...'}
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.7rem 0.8rem' }}>
                  <div className="flex items-center gap-1" style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    <AlertTriangle size={12} /> Priority
                  </div>
                  <div style={{ marginTop: '0.3rem' }}>
                    <span className={`badge badge-${(complaint.priority || 'medium').toLowerCase()}`}>{complaint.priority}</span>
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.7rem 0.8rem' }}>
                  <div className="flex items-center gap-1" style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    <Zap size={12} color="#d97706" /> Severity
                  </div>
                  {complaint.severityScore != null ? (
                    <div style={{ marginTop: '0.25rem' }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.35rem' }}>
                        <span style={{
                          fontWeight: 800,
                          fontSize: '0.95rem',
                          color: complaint.severityScore >= 8 ? '#dc2626' : complaint.severityScore >= 6 ? '#d97706' : '#2563eb'
                        }}>
                          {complaint.severityScore}/10
                        </span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#64748b' }}>
                          {complaint.severityScore >= 8 ? 'Severe' : complaint.severityScore >= 6 ? 'Moderate' : 'Low'}
                        </span>
                      </div>
                      <div style={{ width: '100%', height: '5px', background: '#e2e8f0', borderRadius: '10px', overflow: 'hidden', marginTop: '0.3rem' }}>
                        <div style={{
                          width: `${(complaint.severityScore / 10) * 100}%`,
                          height: '100%',
                          background: complaint.severityScore >= 8 ? '#dc2626' : complaint.severityScore >= 6 ? '#d97706' : '#2563eb',
                          borderRadius: '10px'
                        }} />
                      </div>
                    </div>
                  ) : (
                    <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginTop: '0.25rem' }}>Pending</div>
                  )}
                </div>
              </div>

            </div>

            <div className="card">
              <h3 className="mb-1 flex items-center gap-1"><MapPin size={18}/> Location</h3>
              {complaint.location?.address ? (
                <p className="text-sm mb-1" style={{ fontWeight: 500 }}>{complaint.location.address}</p>
              ) : (
                <div className="flex flex-col items-center justify-center text-center py-2 mt-1" style={{ background: 'var(--bg-secondary)', borderRadius: 'var(--radius-sm)', border: '1px dashed var(--border)' }}>
                  <Map size={24} color="var(--text-muted)" className="mb-1" />
                  <p className="text-sm text-muted">No precise GPS data provided</p>
                </div>
              )}
              {complaint.location?.lat && complaint.location?.lng && (
                <ComplaintMap 
                  lat={complaint.location.lat} 
                  lng={complaint.location.lng} 
                  address={complaint.location.address}
                  priority={complaint.priority}
                />
              )}
            </div>

            {similar.length > 0 && (
              <div className="card">
                <h3 className="mb-1">Similar Issues</h3>
                <ul style={{ listStyle: 'none', padding: 0 }}>
                  {similar.map(s => (
                    <li key={s._id} className="text-sm mb-1 pb-1 border-b" style={{ borderColor: 'var(--border)' }}>
                      <a href={`/complaints/${s._id}`} style={{ color: 'var(--text-primary)', textDecoration: 'none' }}>
                        <span style={{ color: 'var(--accent-light)', fontWeight: 600 }}>#{s._id.slice(-4).toUpperCase()}</span> — {s.text.substring(0, 50)}...
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

          </motion.div>
        </div>
      </div>

      {/* Lightbox Modal */}
      <AnimatePresence>
        {lightbox && (
          <motion.div 
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.9)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => setLightbox(false)}
          >
            <button style={{ position: 'absolute', top: 20, right: 20, background: 'none', border: 'none', color: '#fff', cursor: 'pointer' }}><X size={32}/></button>
            <motion.img 
              initial={{ scale: 0.9 }} animate={{ scale: 1 }} exit={{ scale: 0.9 }}
              src={complaint.imageBase64 || complaint.imageUrl} 
              alt="Evidence Fullscreen" 
              style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: '8px', boxShadow: '0 20px 50px rgba(0,0,0,0.5)' }} 
              onClick={(e) => e.stopPropagation()}
            />
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}
