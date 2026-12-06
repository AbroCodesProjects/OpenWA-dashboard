import { FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import './Auth.css';

export function CreateOrganization() {
  const { createOrganization, isAuthenticated, loading, organizations, currentOrg } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (loading) return null;

  if (!isAuthenticated) return <Navigate to="/signin" replace />;

  // If they already have an org, go to the app
  if (organizations.length > 0 && currentOrg) {
    return <Navigate to="/" replace />;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Organization name must be at least 2 characters');
      return;
    }
    setSubmitting(true);
    try {
      await createOrganization(trimmed);
      navigate('/');
    } catch (err: any) {
      setError(err.message || 'Could not create organization');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <h1>WhatsMefy</h1>
          <p>Create your organization</p>
        </div>

        <p className="auth-hint">
          Organizations let you group WhatsApp sessions and invite teammates. You can create more later.
        </p>

        <form onSubmit={handleSubmit} className="auth-form">
          {error && <div className="auth-error">{error}</div>}

          <label>
            Organization name
            <input
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Marketing"
            />
          </label>

          <button type="submit" disabled={submitting} className="auth-btn primary">
            {submitting ? 'Creating…' : 'Create organization'}
          </button>
        </form>
      </div>
    </div>
  );
}
