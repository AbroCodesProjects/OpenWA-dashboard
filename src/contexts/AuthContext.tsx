import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  authApi,
  setToken,
  getToken,
  setCurrentOrgId,
  getCurrentOrgId,
  type User,
  type Organization,
} from '../services/authApi';

interface AuthState {
  user: User | null;
  organizations: Organization[];
  currentOrg: Organization | null;
  loading: boolean;
  isAuthenticated: boolean;
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, fullName: string) => Promise<void>;
  logout: () => void;
  refreshOrganizations: () => Promise<void>;
  createOrganization: (name: string) => Promise<Organization>;
  setCurrentOrganization: (org: Organization | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrg, setCurrentOrg] = useState<Organization | null>(null);
  const [loading, setLoading] = useState(true);

  const loadOrganizations = useCallback(async () => {
    try {
      const orgs = await authApi.listOrganizations();
      setOrganizations(orgs);

      const savedId = getCurrentOrgId();
      if (savedId) {
        const found = orgs.find((o) => o.id === savedId);
        if (found) {
          setCurrentOrg(found);
          return;
        }
      }
      // Default to first org if any
      if (orgs.length > 0) {
        setCurrentOrg(orgs[0]);
        setCurrentOrgId(orgs[0].id);
      } else {
        setCurrentOrg(null);
        setCurrentOrgId(null);
      }
    } catch {
      setOrganizations([]);
      setCurrentOrg(null);
    }
  }, []);

  // Bootstrap from stored token
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = getToken();
      if (!token) {
        setLoading(false);
        return;
      }
      try {
        const { user: me } = await authApi.me();
        if (cancelled) return;
        setUser(me);
        await loadOrganizations();
      } catch {
        setToken(null);
        setUser(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadOrganizations]);

  const login = useCallback(
    async (email: string, password: string) => {
      const { user: u, token } = await authApi.login({ email, password });
      setToken(token);
      setUser(u);
      await loadOrganizations();
    },
    [loadOrganizations],
  );

  const signup = useCallback(
    async (email: string, password: string, fullName: string) => {
      const { user: u, token } = await authApi.signup({ email, password, fullName });
      setToken(token);
      setUser(u);
      await loadOrganizations();
    },
    [loadOrganizations],
  );

  const logout = useCallback(() => {
    setToken(null);
    setCurrentOrgId(null);
    setUser(null);
    setOrganizations([]);
    setCurrentOrg(null);
  }, []);

  const createOrganization = useCallback(async (name: string) => {
    const org = await authApi.createOrganization(name);
    setOrganizations((prev) => [...prev, org]);
    setCurrentOrg(org);
    setCurrentOrgId(org.id);
    return org;
  }, []);

  const setCurrentOrganization = useCallback((org: Organization | null) => {
    setCurrentOrg(org);
    setCurrentOrgId(org?.id ?? null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      organizations,
      currentOrg,
      loading,
      isAuthenticated: Boolean(user),
      login,
      signup,
      logout,
      refreshOrganizations: loadOrganizations,
      createOrganization,
      setCurrentOrganization,
    }),
    [
      user,
      organizations,
      currentOrg,
      loading,
      login,
      signup,
      logout,
      loadOrganizations,
      createOrganization,
      setCurrentOrganization,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
