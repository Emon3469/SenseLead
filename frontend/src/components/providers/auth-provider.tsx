'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, clearAuth, getStoredTokens, getStoredUser, persistAuth } from '@/lib/api';
import type { User } from '@/lib/types';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  pendingApprovalsCount: number;
  refreshPendingCount: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);

  const refreshPendingCount = useCallback(async () => {
    const { accessToken } = getStoredTokens();
    if (!accessToken) {
      setPendingApprovalsCount(0);
      return;
    }
    try {
      const res = await api.listApprovals();
      setPendingApprovalsCount(res.meta?.count ?? res.data?.length ?? 0);
    } catch {
      // Non-fatal badge refresh
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const cached = getStoredUser();
      const { accessToken } = getStoredTokens();
      if (!accessToken) {
        if (active) {
          setUser(null);
          setLoading(false);
        }
        return;
      }
      if (cached && active) {
        setUser(cached);
      }
      try {
        const meRes = await api.me();
        if (active) {
          setUser(meRes.data);
          await refreshPendingCount();
        }
      } catch {
        clearAuth();
        if (active) setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshPendingCount]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api.login({ email, password });
      persistAuth(res.data);
      setUser(res.data.user);
      await refreshPendingCount();
    },
    [refreshPendingCount],
  );

  const register = useCallback(
    async (name: string, email: string, password: string) => {
      const res = await api.register({ name, email, password });
      persistAuth(res.data);
      setUser(res.data.user);
      await refreshPendingCount();
    },
    [refreshPendingCount],
  );

  const logout = useCallback(async () => {
    const { refreshToken } = getStoredTokens();
    if (refreshToken) {
      await api.logout(refreshToken).catch(() => undefined);
    }
    clearAuth();
    setUser(null);
    setPendingApprovalsCount(0);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        pendingApprovalsCount,
        refreshPendingCount,
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
