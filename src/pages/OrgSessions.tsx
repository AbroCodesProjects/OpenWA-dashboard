import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { authApi, type OrgSession } from '../services/authApi';
import { sessionApi } from '../services/api';
import './Auth.css';

/**
 * Org-scoped WhatsApp Sessions page.
 *
 * Flow when creating a session:
 * 1. Call the real OpenWA API (sessionApi.create) to spin up the WhatsApp instance.
 * 2. Record ownership under the current organization via the WhatsMefy auth service.
 *
 * Listing only shows sessions that belong to the current organization.
 */
export function OrgSessions() {
  const { isAuthenticated, loading, currentOrg, user, logout, organizations, setCurrentOrganization } =
    useAuth();

  const [sessions, setSessions] = useState<OrgSession[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadSessions = useCallback(async () => {
    if (!currentOrg) return;
    setListLoading(true);
    setError('');
    try {
      const list = await authApi.listOrgSessions(currentOrg.id);
      setSessions(list);
    } catch (err: any) {
      setError(err.message || 'Failed to load sessions');
    } finally {
      setListLoading(false);
    }
  }, [currentOrg]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  if (loading) {
    return (
      <div className="auth-page">
        <div className="auth-card">Loading…</div>
      </div>
    );
  }

  if (!isAuthenticated) return <Navigate to="/signin" replace />;
  if (!currentOrg) return <Navigate to="/create-organization" replace />;

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!currentOrg) return;

    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Session name must be at least 2 characters');
      return;
    }

    setCreating(true);
    setError('');
    setSuccess('');

    try {
      // 1. Create the real session on the OpenWA gateway
      const openwaSession = await sessionApi.create(trimmed);

      // 2. Record ownership under the current organization
      const recorded = await authApi.createOrgSession(currentOrg.id, {
        name: trimmed,
        gatewaySessionId: openwaSession.id,
        gatewayName: openwaSession.id, // or openwaSession.name if available
      });

      setSessions((prev) => [recorded, ...prev]);
      setName('');
      setSuccess(`Session “${trimmed}” created and linked to ${currentOrg.name}`);
    } catch (err: any) {
      // Common case: OpenWA API still expects the old API-key cookie auth.
      // We surface a clear message so the user knows what is missing.
      setError(
        err.message ||
          'Could not create session. Make sure the OpenWA API is reachable and the dashboard is authenticated to it.',
      );
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="auth-page" style={{ alignItems: 'flex-start', paddingTop: '3rem' }}>
      <div className="auth-card" style={{ maxWidth: 560 }}>
        <div className="auth-brand">
          <h1>WhatsMefy</h1>
          <p>
            {user?.fullName || user?.email} · <strong>{currentOrg.name}</strong>
          </p>
        </div>

        {/* Org switcher */}
        {organizations.length > 1 && (
          <div style={{ marginBottom: '1.25rem' }}>
            <label style={{ fontSize: '0.875rem', color: '#94a3b8' }}>
              Switch organization
              <select
                value={currentOrg.id}
                onChange={(e) => {
                  const org = organizations.find((o) => o.id === e.target.value) || null;
                  setCurrentOrganization(org);
                }}
                style={{
                  display: 'block',
                  width: '100%',
                  marginTop: 4,
                  padding: '0.5rem',
                  borderRadius: 8,
                  background: '#0f172a',
                  color: '#f1f5f9',
                  border: '1px solid #475569',
                }}
              >
                {organizations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.role})
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        <h2 style={{ margin: '0 0 1rem', fontSize: '1.15rem', color: '#f1f5f9' }}>
          WhatsApp Sessions
        </h2>

        {error && <div className="auth-error" style={{ marginBottom: '1rem' }}>{error}</div>}
        {success && (
          <div
            style={{
              background: '#052e16',
              border: '1px solid #166534',
              color: '#bbf7d0',
              padding: '0.65rem 0.85rem',
              borderRadius: 8,
              fontSize: '0.875rem',
              marginBottom: '1rem',
            }}
          >
            {success}
          </div>
        )}

        {/* Create form */}
        <form onSubmit={handleCreate} className="auth-form" style={{ marginBottom: '1.75rem' }}>
          <label>
            New session name
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Support Line"
              required
            />
          </label>
          <button type="submit" disabled={creating} className="auth-btn primary">
            {creating ? 'Creating…' : 'Create session under this organization'}
          </button>
        </form>

        {/* List */}
        <div>
          {listLoading ? (
            <p style={{ color: '#94a3b8' }}>Loading sessions…</p>
          ) : sessions.length === 0 ? (
            <p style={{ color: '#94a3b8', fontSize: '0.9rem' }}>
              No sessions yet for this organization. Create one above.
            </p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {sessions.map((s) => (
                <li
                  key={s.id}
                  style={{
                    padding: '0.75rem 0',
                    borderBottom: '1px solid #334155',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <div>
                    <div style={{ color: '#f1f5f9', fontWeight: 500 }}>{s.name}</div>
                    <div style={{ color: '#64748b', fontSize: '0.8rem' }}>
                      Gateway ID: {s.gatewaySessionId}
                    </div>
                  </div>
                  <div style={{ color: '#64748b', fontSize: '0.8rem' }}>
                    {new Date(s.createdAt).toLocaleDateString()}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div style={{ marginTop: '1.75rem', display: 'flex', gap: '0.75rem' }}>
          <button
            type="button"
            className="auth-btn"
            style={{ background: '#334155', color: '#e2e8f0', flex: 1 }}
            onClick={() => loadSessions()}
          >
            Refresh
          </button>
          <button
            type="button"
            className="auth-btn"
            style={{ background: '#7f1d1d', color: '#fecaca', flex: 1 }}
            onClick={logout}
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
