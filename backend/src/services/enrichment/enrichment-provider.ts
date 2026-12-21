/**
 * Enrichment provider interface (Dependency Inversion).
 *
 * The rest of the application depends on this contract, never on a concrete
 * third-party SDK. Swapping Hunter.io for Clearbit or Apollo is a one-line
 * change in the composition root.
 */
import type { EnrichmentData } from '../../models/lead.model.js';

export interface EnrichmentRequest {
  email: string;
  domain?: string;
  company?: string;
  fullName?: string;
}

export interface EnrichmentProvider {
  readonly name: string;
  /** True when the provider can run without a network call (e.g. the mock). */
  readonly offline: boolean;
  enrich(request: EnrichmentRequest): Promise<EnrichmentData>;
}

export class EnrichmentNotFoundError extends Error {
  constructor(message = 'No enrichment data found for this contact') {
    super(message);
    this.name = 'EnrichmentNotFoundError';
  }
}

export class EnrichmentProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'EnrichmentProviderError';
  }
}
