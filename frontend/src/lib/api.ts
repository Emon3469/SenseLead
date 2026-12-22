import type {
  ActivityItem,
  AiAnalysisRecord,
  AnalyzeLeadResult,
  AuthResponse,
  CalibrationReport,
  Lead,
  LeadCategory,
  LeadStats,
  LeadStatus,
  PaginationMeta,
  SessionInfo,
  User,
} from './types';

/**
 * Normalizes any API base URL so every request targets `<origin>/api/...`.
 * - Trims whitespace and trailing slashes
 * - Collapses duplicate `/api/api` suffixes
 * - Appends `/api` automatically when omitted (prevents `POST /auth/login` 404s)
 */
export function normalizeApiBaseUrl(raw?: string | null): string {
  const cleaned = (raw ?? '').trim().replace(/\/+$/, '');
  if (!cleaned) return 'http://localhost:4000/api';
  const collapsed = cleaned.replace(/(\/api)+$/i, '/api');
  return /\/api$/i.test(collapsed) ? collapsed : `${collapsed}/api`;
}

export const DEFAULT_API_URL = normalizeApiBaseUrl(process.env.NEXT_PUBLIC_API_URL);

const STORAGE_KEYS = {
  accessToken: 'senselead_access_token',
  refreshToken: 'senselead_refresh_token',
  user: 'senselead_user',
  apiUrl: 'senselead_api_url',
} as const;

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, status: number, code = 'API_ERROR', details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getApiBaseUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_API_URL;
  const saved = localStorage.getItem(STORAGE_KEYS.apiUrl);
  if (!saved) return DEFAULT_API_URL;
  const normalized = normalizeApiBaseUrl(saved);
  // Self-heal stale or malformed overrides (e.g. missing `/api` or trailing `/`).
  if (normalized === DEFAULT_API_URL) {
    localStorage.removeItem(STORAGE_KEYS.apiUrl);
  } else if (normalized !== saved) {
    localStorage.setItem(STORAGE_KEYS.apiUrl, normalized);
  }
  return normalized;
}

export function setApiBaseUrl(url: string): string {
  const normalized = normalizeApiBaseUrl(url);
  if (typeof window === 'undefined') return normalized;
  if (normalized === DEFAULT_API_URL) {
    localStorage.removeItem(STORAGE_KEYS.apiUrl);
  } else {
    localStorage.setItem(STORAGE_KEYS.apiUrl, normalized);
  }
  return normalized;
}

export function resetApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(STORAGE_KEYS.apiUrl);
  }
  return DEFAULT_API_URL;
}

export function getStoredTokens() {
  if (typeof window === 'undefined') {
    return { accessToken: null as string | null, refreshToken: null as string | null };
  }
  return {
    accessToken: localStorage.getItem(STORAGE_KEYS.accessToken),
    refreshToken: localStorage.getItem(STORAGE_KEYS.refreshToken),
  };
}

export function getStoredUser(): User | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(STORAGE_KEYS.user);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function persistAuth(auth: AuthResponse) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(STORAGE_KEYS.accessToken, auth.accessToken);
  localStorage.setItem(STORAGE_KEYS.refreshToken, auth.refreshToken);
  localStorage.setItem(STORAGE_KEYS.user, JSON.stringify(auth.user));
}

export function clearAuth() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(STORAGE_KEYS.accessToken);
  localStorage.removeItem(STORAGE_KEYS.refreshToken);
  localStorage.removeItem(STORAGE_KEYS.user);
}

let refreshPromise: Promise<string | null> | null = null;

async function tryRefreshToken(): Promise<string | null> {
  const { refreshToken } = getStoredTokens();
  if (!refreshToken) return null;

  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });
        if (!res.ok) {
          clearAuth();
          return null;
        }
        const body = (await res.json()) as { data: AuthResponse };
        persistAuth(body.data);
        return body.data.accessToken;
      } catch {
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

async function request<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; retried?: boolean } = {},
): Promise<T> {
  const { skipAuth, retried, ...init } = options;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };

  if (!skipAuth) {
    const { accessToken } = getStoredTokens();
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
  }

  let res: Response;
  try {
    res = await fetch(`${getApiBaseUrl()}${path}`, {
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(
      'Unable to reach the SenseLead backend API. Check that the server is running and CORS allows this origin.',
      0,
      'NETWORK_ERROR',
    );
  }

  if (res.status === 401 && !skipAuth && !retried) {
    const nextToken = await tryRefreshToken();
    if (nextToken) {
      return request<T>(path, { ...options, retried: true });
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      body?.error?.message || `Request failed with status ${res.status}`,
      res.status,
      body?.error?.code || 'API_ERROR',
      body?.error?.details,
    );
  }
  return body as T;
}

export const api = {
  // Health
  health: () =>
    request<{ status: string; service: string; uptimeSeconds: number; timestamp: string }>(
      '/health',
      { skipAuth: true },
    ),

  // Auth
  login: (payload: { email: string; password: string }) =>
    request<{ data: AuthResponse }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  register: (payload: { name: string; email: string; password: string }) =>
    request<{ data: AuthResponse }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipAuth: true,
    }),

  logout: (refreshToken: string) =>
    request<void>('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
      skipAuth: true,
    }),

  logoutAll: () => request<void>('/auth/logout-all', { method: 'POST' }),

  me: () => request<{ data: User }>('/auth/me'),

  sessions: () => request<{ data: SessionInfo[] }>('/auth/sessions'),

  // Leads
  listLeads: (params?: {
    page?: number;
    limit?: number;
    status?: LeadStatus | '';
    category?: LeadCategory | '';
    search?: string;
    sortBy?: 'createdAt' | 'updatedAt' | 'name' | 'company' | 'confidence' | 'score';
    sortOrder?: 'asc' | 'desc';
  }) => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.status) query.set('status', params.status);
    if (params?.category) query.set('category', params.category);
    if (params?.search) query.set('search', params.search);
    if (params?.sortBy) query.set('sortBy', params.sortBy);
    if (params?.sortOrder) query.set('sortOrder', params.sortOrder);
    const qs = query.toString();
    return request<{ data: Lead[]; meta: PaginationMeta }>(`/leads${qs ? `?${qs}` : ''}`);
  },

  getLead: (id: string) => request<{ data: Lead }>(`/leads/${id}`),

  createLead: (payload: {
    name: string;
    email: string;
    phone?: string;
    company?: string;
    title?: string;
    message?: string;
    status?: LeadStatus;
    tags?: string[];
  }) =>
    request<{ data: Lead }>('/leads', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateLead: (
    id: string,
    payload: {
      name?: string;
      email?: string;
      phone?: string | null;
      company?: string | null;
      title?: string | null;
      message?: string | null;
      tags?: string[];
      category?: LeadCategory | null;
    },
  ) =>
    request<{ data: Lead }>(`/leads/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteLead: (id: string) => request<void>(`/leads/${id}`, { method: 'DELETE' }),

  restoreLead: (id: string) => request<{ data: Lead }>(`/leads/${id}/restore`, { method: 'POST' }),

  updateLeadStatus: (id: string, status: LeadStatus, reason?: string) =>
    request<{ data: Lead }>(`/leads/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    }),

  leadStats: () => request<{ data: LeadStats }>('/leads/stats'),

  leadTimeline: (id: string) => request<{ data: ActivityItem[] }>(`/leads/${id}/timeline`),

  // AI
  analyzeLead: (id: string, skipEnrichment = false) =>
    request<{ data: AnalyzeLeadResult }>(`/leads/${id}/analyze`, {
      method: 'POST',
      body: JSON.stringify({ skipEnrichment }),
    }),

  listApprovals: () =>
    request<{ data: AiAnalysisRecord[]; meta: { count: number } }>('/ai/approvals'),

  decideApproval: (
    analysisId: string,
    payload: { action: 'approve' | 'edit' | 'deny'; finalCategory?: LeadCategory; note?: string },
  ) =>
    request<{ data: AnalyzeLeadResult }>(`/ai/analyses/${analysisId}/decision`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listAnalyses: (params?: { page?: number; limit?: number; status?: string; leadId?: string }) => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.status) query.set('status', params.status);
    if (params?.leadId) query.set('leadId', params.leadId);
    const qs = query.toString();
    return request<{ data: AiAnalysisRecord[]; meta: PaginationMeta }>(
      `/ai/analyses${qs ? `?${qs}` : ''}`,
    );
  },

  getAnalysis: (analysisId: string) =>
    request<{ data: AiAnalysisRecord }>(`/ai/analyses/${analysisId}`),

  calibration: (days?: number) =>
    request<{ data: CalibrationReport }>(`/ai/calibration${days ? `?days=${days}` : ''}`),

  // Admin
  adminListLeads: (page = 1, limit = 50) =>
    request<{ data: Lead[]; meta: PaginationMeta }>(`/admin/leads?page=${page}&limit=${limit}`),
};

export function normalizeLeadId(lead: { id?: string; _id?: string }): string {
  return lead.id || lead._id || '';
}
