// WhatsMefy Auth + Organizations API client
// Talks to the whatsmefy-auth service (default http://localhost:4100)

const AUTH_BASE = (import.meta.env.VITE_AUTH_URL ?? 'http://localhost:4100').replace(/\/+$/, '');

export interface User {
  id: string;
  email: string;
  fullName: string;
  createdAt?: string;
}

export interface Organization {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
  status?: string;
  joinedAt?: string;
  createdAt?: string;
}

export interface OrgSession {
  id: string;
  name: string;
  gatewayName: string;
  gatewaySessionId: string;
  createdAt: string;
}

function getToken(): string | null {
  return localStorage.getItem('wm_token');
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem('wm_token', token);
  else localStorage.removeItem('wm_token');
}

export function getCurrentOrgId(): string | null {
  return localStorage.getItem('wm_org_id');
}

export function setCurrentOrgId(id: string | null) {
  if (id) localStorage.setItem('wm_org_id', id);
  else localStorage.removeItem('wm_org_id');
}

async function authFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${AUTH_BASE}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${res.status})`);
  }

  if (res.status === 204) return undefined as T;
  return res.json();
}

export const authApi = {
  signup: (data: { email: string; password: string; fullName: string }) =>
    authFetch<{ user: User; token: string }>('/auth/signup', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  login: (data: { email: string; password: string }) =>
    authFetch<{ user: User; token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  me: () => authFetch<{ user: User }>('/auth/me'),

  listOrganizations: () => authFetch<Organization[]>('/organizations'),

  createOrganization: (name: string) =>
    authFetch<Organization>('/organizations', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  getOrganization: (id: string) => authFetch<Organization>(`/organizations/${id}`),

  listOrgSessions: (orgId: string) =>
    authFetch<OrgSession[]>(`/organizations/${orgId}/sessions`),

  /**
   * Record a WhatsApp session under an organization after it was created on the OpenWA gateway.
   */
  createOrgSession: (
    orgId: string,
    data: { name: string; gatewaySessionId: string; gatewayName?: string },
  ) =>
    authFetch<OrgSession>(`/organizations/${orgId}/sessions`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};
