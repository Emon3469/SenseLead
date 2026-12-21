/**
 * Hunter.io enrichment provider.
 *
 * Uses the Hunter v2 "Domain Search" endpoint, which returns firmographics and
 * a list of people at the domain — enough to enrich a lead without a paid
 * credit-consuming per-email lookup.
 *
 * Reference: https://hunter.io/api-documentation/v2/domain-search
 */
import { HttpClient } from '../http-client.js';
import {
  EnrichmentNotFoundError,
  EnrichmentProviderError,
  type EnrichmentProvider,
  type EnrichmentRequest,
} from '../enrichment-provider.js';
import type { EnrichmentData } from '../../../models/lead.model.js';
import { config } from '../../../config/index.js';
import { emailDomain, truncate } from '../../../utils/helpers.js';

interface HunterPerson {
  first_name?: string;
  last_name?: string;
  title?: string;
  seniority?: string;
  linkedin_url?: string;
}

interface HunterDomainResponse {
  data?: {
    domain?: string;
    organization?: string;
    description?: string;
    industry?: string;
    size?: string;
    location?: string;
    linkedin_url?: string;
    technologies?: Array<{ name?: string }>;
    _domain_id?: string;
  };
  emails?: HunterPerson[];
  meta?: { results?: number; limit?: number; offset?: number };
}

export class HunterProvider implements EnrichmentProvider {
  readonly name = 'hunter.io';
  readonly offline = false;
  private readonly client: HttpClient;

  constructor(client?: HttpClient) {
    this.client =
      client ??
      new HttpClient({
        name: 'hunter.io',
        baseUrl: config.enrichment.hunter.baseUrl,
        timeoutMs: config.enrichment.hunter.timeoutMs,
        maxRetries: config.enrichment.hunter.maxRetries,
        headers: { Authorization: `Bearer ${config.enrichment.hunter.apiKey}` },
      });
  }

  async enrich(request: EnrichmentRequest): Promise<EnrichmentData> {
    const domain = request.domain || emailDomain(request.email);
    if (!domain) {
      throw new EnrichmentNotFoundError('Cannot derive a company domain from the provided email');
    }

    const response = await this.client.request<HunterDomainResponse>({
      path: '/domain-search',
      query: { domain, limit: 10 },
    });

    const data = response.data?.data;
    if (!data) {
      throw new EnrichmentNotFoundError(`No Hunter.io record found for domain "${domain}"`);
    }

    // Pick the person whose name best matches the lead, otherwise the first one.
    const matchedPerson = this.matchPerson(response.data?.emails ?? [], request.fullName);

    return {
      source: this.name,
      status: 'success',
      fetchedAt: new Date(),
      domain: data.domain ?? domain,
      companyName: data.organization ?? undefined,
      companySize: data.size ?? undefined,
      industry: data.industry ?? undefined,
      location: data.location ?? undefined,
      description: truncate(data.description ?? '', 600) || undefined,
      technologies: (data.technologies ?? [])
        .map((tech) => tech.name)
        .filter((tech): tech is string => Boolean(tech))
        .slice(0, 25),
      linkedinUrl: matchedPerson?.linkedin_url ?? data.linkedin_url,
      seniority: matchedPerson?.seniority ?? undefined,
      emailDeliverable: undefined,
      emailType: undefined,
      raw: {
        peopleFound: response.data?.meta?.results ?? 0,
        organization: data.organization,
        _domain_id: data._domain_id,
      },
    };
  }

  private matchPerson(people: HunterPerson[], fullName?: string): HunterPerson | undefined {
    if (people.length === 0) return undefined;
    if (!fullName) return people[0];
    const normalized = fullName.trim().toLowerCase();
    const [first, last] = normalized.split(/\s+/);
    return (
      people.find((person) => {
        const personFirst = (person.first_name ?? '').toLowerCase();
        const personLast = (person.last_name ?? '').toLowerCase();
        return personFirst === first && (personLast === '' || personLast === last);
      }) ??
      people.find((person) => (person.last_name ?? '').toLowerCase() === last) ??
      people[0]
    );
  }
}

export { EnrichmentProviderError };
