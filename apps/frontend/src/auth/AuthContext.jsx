import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api from '../api/client.js';
import { setRequestActor } from '../api/pending.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [staff, setStaff] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/api/v1/auth/session')
      .then(({ data }) => { if (!cancelled) { setRequestActor(data.staff.id); setStaff(data.staff); } })
      .catch(() => !cancelled && setStaff(null))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onExpired = () => { setRequestActor(null); setStaff(null); };
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, []);

  const login = useCallback(async (credentials) => {
    const { data } = await api.post('/api/v1/auth/login', credentials);
    setRequestActor(data.staff.id);
    setStaff(data.staff);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/api/v1/auth/logout');
    } finally {
      setRequestActor(null);
      setStaff(null);
    }
  }, []);

  const refreshStaff = useCallback(async () => {
    const { data } = await api.get('/api/v1/auth/session');
    setStaff(data.staff);
    return data.staff;
  }, []);

  const value = useMemo(
    () => ({ staff, loading, login, logout, refreshStaff, isManager: staff?.role === 'manager' }),
    [staff, loading, login, logout, refreshStaff],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
