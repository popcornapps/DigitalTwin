import React, { createContext, useContext, useEffect, useState } from 'react';
import { setUnauthorizedHandler } from '../lib/api';

export interface AuthUser {
  name: string | null;
  email: string | null;
  oid: string | null;
}

type AuthStatus = 'loading' | 'authed' | 'unauthed';

interface AuthContextType {
  status: AuthStatus;
  user: AuthUser | null;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error('Not authenticated');
        return res.json();
      })
      .then((data: AuthUser) => {
        setUser(data);
        setStatus('authed');
      })
      .catch(() => {
        setUser(null);
        setStatus('unauthed');
      });
  }, []);

  // A 401 on ANY api.ts call (session expired/revoked mid-use, not just the
  // initial /api/auth/me check above) flips straight to the login screen
  // instead of leaving every page stuck showing a generic error banner.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setStatus('unauthed');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const logout = () => {
    // POST (not a GET navigation) so logout can't be triggered cross-site
    // (e.g. a forged <img>). The backend clears the session and returns the
    // Entra logout URL, which we then navigate to. Falls back to the app root
    // if the request fails.
    fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
      .then((r) => r.json())
      .then((data) => { window.location.href = data.logout_url; })
      .catch(() => { window.location.href = '/'; });
  };

  return <AuthContext.Provider value={{ status, user, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
