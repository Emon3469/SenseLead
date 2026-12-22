export type LeadStatus = 'New' | 'Contacted' | 'Qualified' | 'Closed';
export type LeadCategory = 'Hot' | 'Warm' | 'Cold';
export type UserRole = 'Admin' | 'Agent';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt?: string;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  user: User;
}

export interface SessionInfo {
  id: string;
  userAgent?: string | null;
  ip?: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface LeadEnrichment {
  status: 'success' | 'failed' | 'not_found' | 'pending';
  source: string;
  companyName?: string | null;
  companySize?: string | null;
  industry?: string | null;
  location?: string | null;
  website?: string | null;
  description?: string | null;
  seniority?: string | null;
  technologies?: string[];
  fetchedAt?: string | null;
}

export interface LeadFreshness {
  score: {
    freshness: 'fresh' | 'aging' | 'stale' | 'unknown';
    ageDays: number;
    needsReanalysis: boolean;
    explanation: string;
  };
  enrichment: {
    stale: boolean;
    ageDays: number | null;
    source: string | null;
    explanation: string;
  };
  decayedScore: number | null;
}

export interface Lead {
  id: string;
  _id?: string;
  ownerId: string | { _id?: string; email?: string; name?: string; role?: string };
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
  message?: string | null;
  status: LeadStatus;
  category?: LeadCategory | null;
  score?: number | null;
  confidence?: number | null;
  summary?: string | null;
  nextAction?: string | null;
  reasons?: string[];
  tags?: string[];
  enrichment?: LeadEnrichment | null;
  lastAnalyzedAt?: string | null;
  aiModel?: string | null;
  aiProvider?: string | null;
  promptVersion?: string | null;
  createdAt: string;
  updatedAt: string;
  freshness?: LeadFreshness;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface LeadStats {
  total: number;
  enriched: number;
  byStatus: Partial<Record<LeadStatus, number>>;
  byCategory: Partial<Record<LeadCategory, number>>;
}

export interface EmailQualityAssessment {
  kind: 'corporate' | 'free_provider' | 'role_based' | 'disposable' | 'missing';
  domain: string | null;
  warning: string | null;
}

export interface DataQualityAssessment {
  coverage: number;
  missingFields: string[];
  insufficientData: boolean;
  grade: 'insufficient' | 'poor' | 'partial' | 'good' | 'complete';
  recommendation: 'enrich' | 'clarify' | 'human_review' | 'score';
  explanation: string;
  enrichmentDependence: 'none' | 'partial' | 'full';
  enrichmentDegraded: boolean;
  emailQuality?: EmailQualityAssessment;
}

export interface EvidenceField {
  field: string;
  origin: 'stated' | 'enriched' | 'absent';
  weight: number;
  detail: string;
}

export interface LeadEvidence {
  fields: EvidenceField[];
  statedRatio: number;
  enrichedRatio: number;
  presentSignals: string[];
  missingSignals: string[];
}

export interface AnalyzeLeadResult {
  analysisId: string;
  outcome: 'completed' | 'pending_approval' | 'rejected' | 'failed';
  category: LeadCategory | null;
  confidence: number | null;
  score: number | null;
  summary: string | null;
  nextAction: string | null;
  reasons: string[];
  requiresApproval: boolean;
  approvalReason: string | null;
  applied: boolean;
  guardrails: {
    schemaValid: boolean;
    confidenceOk: boolean;
    injectionDetected: boolean;
    piiDetected: boolean;
    grounded: boolean;
    violations: string[];
  };
  policy: {
    decision: 'allow' | 'review' | 'refuse';
    reason: string | null;
    triggeredRules: string[];
  };
  dataQuality: DataQualityAssessment;
  signals: {
    budget: string | null;
    authority: string | null;
    need: string | null;
    timeline: string | null;
    fit: string | null;
  };
  risks: string[];
  evidence: LeadEvidence;
  latencyMs: number;
  error?: string | null;
}

export interface AiAnalysisRecord {
  _id: string;
  id?: string;
  leadId: string | { _id?: string; name?: string; email?: string; company?: string; status?: LeadStatus };
  status: 'completed' | 'pending_approval' | 'rejected' | 'failed';
  provider: string;
  model: string;
  promptVersion: string;
  category: LeadCategory | null;
  confidence: number | null;
  score: number | null;
  summary: string | null;
  nextAction: string | null;
  reasons: string[];
  sources: string[];
  signals: AnalyzeLeadResult['signals'];
  risks: string[];
  evidence?: LeadEvidence;
  guardrails: AnalyzeLeadResult['guardrails'];
  policy?: AnalyzeLeadResult['policy'];
  dataQuality?: DataQualityAssessment;
  requiresApproval: boolean;
  approvalReason: string | null;
  humanOverride?: {
    action: 'approved' | 'edited' | 'denied' | null;
    reviewerEmail: string | null;
    finalCategory: LeadCategory | null;
    note: string | null;
    at: string | null;
  };
  latencyMs: number;
  error?: string | null;
  createdAt: string;
}

export interface CalibrationReport {
  sampleSize: number;
  agreementRate: number;
  overrideRate: number;
  breakdown: {
    approved: number;
    edited: number;
    denied: number;
  };
  perCategory: Array<{
    category: LeadCategory;
    called: number;
    agreed: number;
    accuracy: number;
  }>;
  overCalled: LeadCategory[];
  underCalled: LeadCategory[];
  frequentlyMissingSignals: Array<{ signal: string; count: number }>;
  averageConfidenceWhenAgreed: number | null;
  averageConfidenceWhenOverridden: number | null;
  reliable: boolean;
  explanation: string;
}

export interface ActivityItem {
  _id: string;
  leadId?: string | null;
  actorEmail?: string | null;
  type: string;
  message: string;
  changes?: Record<string, { from: unknown; to: unknown }> | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}
