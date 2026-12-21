/**
 * Deterministic mock enrichment provider.
 *
 * Enables a fully offline demo and makes tests reproducible: the same email
 * always yields the same firmographics. The data is derived from a hash of the
 * domain so the output looks plausible without pretending to be real.
 */
import crypto from 'node:crypto';
import {
  EnrichmentNotFoundError,
  type EnrichmentProvider,
  type EnrichmentRequest,
} from '../enrichment-provider.js';
import type { EnrichmentData } from '../../../models/lead.model.js';
import { emailDomain } from '../../../utils/helpers.js';

const INDUSTRIES = [
  'SaaS / B2B Software',
  'E-commerce & Retail',
  'Financial Services',
  'Healthcare & MedTech',
  'Logistics & Supply Chain',
  'Professional Services',
  'Manufacturing',
  'Education & EdTech',
];

const SIZES = ['1-10', '11-50', '51-200', '201-500', '501-1000', '1001-5000'];
const LOCATIONS = [
  'London, United Kingdom',
  'Berlin, Germany',
  'Amsterdam, Netherlands',
  'New York, United States',
  'Austin, United States',
  'Toronto, Canada',
  'Singapore',
  'Sydney, Australia',
];
const TECH_STACKS = [
  ['Salesforce', 'HubSpot', 'Slack', 'Segment'],
  ['Shopify', 'Klaviyo', 'Stripe', 'Gorgias'],
  ['Snowflake', 'Datadog', 'AWS', 'dbt'],
  ['Workday', 'Okta', 'ServiceNow'],
];
const SENIORITIES = ['founder', 'c_level', 'partner', 'vp', 'director', 'manager', 'senior', 'entry'];

export class MockEnrichmentProvider implements EnrichmentProvider {
  readonly name = 'mock';
  readonly offline = true;

  constructor(private readonly options: { failRate?: number; random?: () => number } = {}) {
    this.options.random = options.random ?? Math.random;
  }

  async enrich(request: EnrichmentRequest): Promise<EnrichmentData> {
    const domain = request.domain || emailDomain(request.email);
    if (!domain) {
      throw new EnrichmentNotFoundError('Cannot derive a company domain from the provided email');
    }

    const failRate = this.options.failRate ?? 0;
    if (failRate > 0 && this.options.random!() < failRate) {
      throw new EnrichmentNotFoundError(`Simulated enrichment failure for "${domain}"`);
    }

    const hash = crypto.createHash('sha256').update(domain).digest();
    /** Deterministically selects an element of `list` using a hash byte. */
    const pick = <T>(list: readonly T[], offset: number): T => {
      const byte = hash[offset % hash.length] ?? 0;
      return list[byte % list.length] as T;
    };
    /** Deterministically selects a byte value from the hash. */
    const byteAt = (offset: number): number => hash[offset % hash.length] ?? 0;

    const companyRoot = domain.split('.').filter(Boolean)[0] ?? 'Example';
    const companyName = companyRoot.charAt(0).toUpperCase() + companyRoot.slice(1);

    return {
      source: this.name,
      status: 'success',
      fetchedAt: new Date(),
      domain,
      companyName: request.company ?? companyName,
      companySize: pick(SIZES, 0),
      industry: pick(INDUSTRIES, 1),
      location: pick(LOCATIONS, 2),
      description: `${companyName} is a ${pick(SIZES, 0).toLowerCase()}-employee company in ${pick(INDUSTRIES, 1).toLowerCase()}.`,
      technologies: pick(TECH_STACKS, 3),
      seniority: pick(SENIORITIES, 4),
      emailDeliverable: byteAt(5) % 10 !== 0,
      emailType: byteAt(6) % 3 === 0 ? 'generic' : 'personal',
      score: (byteAt(7) % 100) / 100,
      raw: { mock: true, domain },
    };
  }
}
