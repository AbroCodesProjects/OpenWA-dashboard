/**
 * WhatsMefy SaaS entry – Auth + Organizations + Org-scoped Sessions.
 *
 * Use this while we migrate the full OpenWA dashboard UI under the new multi-tenant layer.
 * Later we will merge the original Layout/Dashboard/Sessions etc. behind the AuthProvider.
 */
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { SignIn } from './pages/SignIn';
import { SignUp } from './pages/SignUp';
import { CreateOrganization } from './pages/CreateOrganization';
import { OrgSessions } from './pages/OrgSessions';

function Protected({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, loading, organizations, currentOrg } = useAuth();

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#0f172a', color: '#94a3b8' }}>
        Loading WhatsMefy…
      </div>
    );
  }

  if (!isAuthenticated) return <Navigate to="/signin" replace />;
  if (organizations.length === 0 || !currentOrg) return <Navigate to="/create-organization" replace />;

  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/signin" element={<SignIn />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/create-organization" element={<CreateOrganization />} />
          <Route
            path="/"
            element={
              <Protected>
                <OrgSessions />
              </Protected>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
