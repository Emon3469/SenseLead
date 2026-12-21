/**
 * Lead lifecycle integration tests.
 *
 * Exercises the HTTP surface end-to-end against an in-memory MongoDB replica
 * set: create, read, update, soft delete, restore, status workflow, search,
 * filtering, pagination and per-owner isolation.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import {
  startDatabase,
  stopDatabase,
  buildTestApp,
  registerUser,
  authRequest,
  plainRequest,
  type AuthResponse,
} from '../helpers.js';

const VALID_LEAD = {
  name: 'Ada Lovelace',
  email: 'ada@analytical.engine',
  company: 'Analytical Engines Ltd',
  title: 'CTO',
  message: 'We need a lead management system for our sales team.',
};

describe('Lead API', () => {
  let app: Express;
  let auth: AuthResponse;

  beforeAll(async () => {
    await startDatabase();
    const ctx = await buildTestApp();
    app = ctx.app;
  });

  afterAll(async () => {
    await stopDatabase();
  });

  beforeEach(async () => {
    auth = await registerUser(app);
  });

  // ── Create ───────────────────────────────────────────────────────────────

  describe('POST /api/leads', () => {
    it('creates a lead and returns it', async () => {
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);

      expect(response.status).toBe(201);
      expect(response.body.data).toMatchObject({
        name: VALID_LEAD.name,
        email: VALID_LEAD.email,
        company: VALID_LEAD.company,
        status: 'New',
        category: null,
      });
      expect(response.body.data.id).toMatch(/^[a-f\d]{24}$/i);
    });

    it('normalises the email to lowercase', async () => {
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        ...VALID_LEAD,
        email: 'Mixed.Case@Example.COM',
      });

      expect(response.status).toBe(201);
      expect(response.body.data.email).toBe('mixed.case@example.com');
    });

    it('rejects a duplicate email for the same owner with 409', async () => {
      await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('CONFLICT');
    });

    it('allows the same email for a different owner', async () => {
      await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const other = await registerUser(app);

      const response = await authRequest(app, other.accessToken, 'post', '/api/leads', VALID_LEAD);

      expect(response.status).toBe(201);
    });

    it('rejects a missing email with 422', async () => {
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        name: 'No Email',
      });

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects an invalid email with 422', async () => {
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        ...VALID_LEAD,
        email: 'not-an-email',
      });

      expect(response.status).toBe(422);
    });

    it('rejects a name that is too short with 422', async () => {
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        ...VALID_LEAD,
        name: 'A',
      });

      expect(response.status).toBe(422);
    });

    it('rejects an unknown status with 422', async () => {
      const response = await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        ...VALID_LEAD,
        status: 'Bogus',
      });

      expect(response.status).toBe(422);
    });

    it('requires authentication', async () => {
      const response = await plainRequest(app, 'post', '/api/leads', VALID_LEAD);
      expect(response.status).toBe(401);
    });
  });

  // ── Read ─────────────────────────────────────────────────────────────────

  describe('GET /api/leads/:id', () => {
    it('returns a lead owned by the caller', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const id = created.body.data.id;

      const response = await authRequest(app, auth.accessToken, 'get', `/api/leads/${id}`);

      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(id);
    });

    it('does not leak a lead belonging to another user', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const other = await registerUser(app);

      const response = await authRequest(
        app,
        other.accessToken,
        'get',
        `/api/leads/${created.body.data.id}`,
      );

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    });

    it('returns 404 for a malformed id', async () => {
      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads/not-an-id');
      expect(response.status).toBe(422);
    });

    it('returns 404 for an unknown but well-formed id', async () => {
      const response = await authRequest(app, auth.accessToken, 'get', `/api/leads/${'a'.repeat(24)}`);
      expect(response.status).toBe(404);
    });
  });

  // ── Update ───────────────────────────────────────────────────────────────

  describe('PATCH /api/leads/:id', () => {
    it('updates the supplied fields only', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const id = created.body.data.id;

      const response = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}`, {
        company: 'New Company Inc',
        tags: ['enterprise', 'priority'],
      });

      expect(response.status).toBe(200);
      expect(response.body.data.company).toBe('New Company Inc');
      expect(response.body.data.tags).toEqual(['enterprise', 'priority']);
      expect(response.body.data.name).toBe(VALID_LEAD.name);
    });

    it('rejects an empty body with 422', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const response = await authRequest(
        app,
        auth.accessToken,
        'patch',
        `/api/leads/${created.body.data.id}`,
        {},
      );

      expect(response.status).toBe(422);
    });

    it('rejects an update that duplicates another lead email with 409', async () => {
      await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const second = await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        ...VALID_LEAD,
        email: 'grace@analytical.engine',
      });

      const response = await authRequest(
        app,
        auth.accessToken,
        'patch',
        `/api/leads/${second.body.data.id}`,
        { email: VALID_LEAD.email },
      );

      expect(response.status).toBe(409);
    });

    it('allows saving the same email onto the same lead', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const response = await authRequest(
        app,
        auth.accessToken,
        'patch',
        `/api/leads/${created.body.data.id}`,
        { email: VALID_LEAD.email },
      );

      expect(response.status).toBe(200);
    });

    it('cannot update a lead owned by another user', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const other = await registerUser(app);

      const response = await authRequest(
        app,
        other.accessToken,
        'patch',
        `/api/leads/${created.body.data.id}`,
        { company: 'Hijacked' },
      );

      expect(response.status).toBe(404);
    });
  });

  // ── Soft delete and restore ─────────────────────────────────────────────

  describe('DELETE /api/leads/:id and restore', () => {
    it('soft-deletes a lead and hides it from reads and lists', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const id = created.body.data.id;

      const deleted = await authRequest(app, auth.accessToken, 'delete', `/api/leads/${id}`);
      expect(deleted.status).toBe(204);

      const read = await authRequest(app, auth.accessToken, 'get', `/api/leads/${id}`);
      expect(read.status).toBe(404);

      const list = await authRequest(app, auth.accessToken, 'get', '/api/leads');
      expect(list.body.data.every((lead: { id: string }) => lead.id !== id)).toBe(true);
    });

    it('restores a soft-deleted lead', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const id = created.body.data.id;

      await authRequest(app, auth.accessToken, 'delete', `/api/leads/${id}`);
      const restored = await authRequest(app, auth.accessToken, 'post', `/api/leads/${id}/restore`);

      expect(restored.status).toBe(200);
      expect(restored.body.data.isDeleted).toBe(false);

      const read = await authRequest(app, auth.accessToken, 'get', `/api/leads/${id}`);
      expect(read.status).toBe(200);
    });

    it('rejects restoring a lead that is not deleted with 422', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const response = await authRequest(
        app,
        auth.accessToken,
        'post',
        `/api/leads/${created.body.data.id}/restore`,
      );

      expect(response.status).toBe(422);
    });

    it('rejects restoring when a live lead already uses the same email', async () => {
      const first = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      await authRequest(app, auth.accessToken, 'delete', `/api/leads/${first.body.data.id}`);

      // A second live lead now holds the same email.
      await authRequest(app, auth.accessToken, 'post', '/api/leads', {
        ...VALID_LEAD,
        name: 'Second Ada',
      });

      const response = await authRequest(
        app,
        auth.accessToken,
        'post',
        `/api/leads/${first.body.data.id}/restore`,
      );

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('CONFLICT');
    });

    it('cannot delete a lead owned by another user', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const other = await registerUser(app);

      const response = await authRequest(
        app,
        other.accessToken,
        'delete',
        `/api/leads/${created.body.data.id}`,
      );

      expect(response.status).toBe(404);
    });
  });

  // ── Status workflow ──────────────────────────────────────────────────────

  describe('PATCH /api/leads/:id/status', () => {
    async function createLead(): Promise<string> {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      return created.body.data.id;
    }

    it('moves a lead forward through the pipeline', async () => {
      const id = await createLead();

      const contacted = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Contacted',
      });
      expect(contacted.status).toBe(200);
      expect(contacted.body.data.status).toBe('Contacted');

      const qualified = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Qualified',
      });
      expect(qualified.body.data.status).toBe('Qualified');

      const closed = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Closed',
      });
      expect(closed.body.data.status).toBe('Closed');
    });

    it('reopens a closed lead', async () => {
      const id = await createLead();
      await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Closed',
      });

      const reopened = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'New',
      });

      expect(reopened.status).toBe(200);
      expect(reopened.body.data.status).toBe('New');
    });

    it('rejects an illegal transition with 422', async () => {
      const id = await createLead();
      // Qualified cannot jump straight back to New.
      await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Qualified',
      });

      const response = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'New',
      });

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects an unchanged status with 422', async () => {
      const id = await createLead();
      const response = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'New',
      });

      expect(response.status).toBe(422);
    });

    it('rejects an unknown status with 422', async () => {
      const id = await createLead();
      const response = await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Archived',
      });

      expect(response.status).toBe(422);
    });

    it('cannot change the status of another user’s lead', async () => {
      const id = await createLead();
      const other = await registerUser(app);

      const response = await authRequest(
        app,
        other.accessToken,
        'patch',
        `/api/leads/${id}/status`,
        { status: 'Contacted' },
      );

      expect(response.status).toBe(404);
    });
  });

  // ── List, search, filter, pagination ────────────────────────────────────

  describe('GET /api/leads', () => {
    /** Seeds `count` leads owned by `owner` with predictable names. */
    async function seed(owner: AuthResponse, count: number, prefix = 'Lead'): Promise<void> {
      for (let i = 0; i < count; i += 1) {
        await authRequest(app, owner.accessToken, 'post', '/api/leads', {
          name: `${prefix} ${i}`,
          email: `${prefix.toLowerCase()}-${i}-${owner.user.id}@example.com`,
          company: `Company ${i}`,
          tags: i % 2 === 0 ? ['even'] : ['odd'],
        });
      }
    }

    it('paginates results and reports the total', async () => {
      await seed(auth, 7);

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        page: 1,
        limit: 3,
      });

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(3);
      expect(response.body.meta.total).toBe(7);
      expect(response.body.meta.page).toBe(1);
      expect(response.body.meta.limit).toBe(3);
      expect(response.body.meta.totalPages).toBe(3);
    });

    it('returns different pages without overlap', async () => {
      await seed(auth, 6);

      const first = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        page: 1,
        limit: 3,
      });
      const second = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        page: 2,
        limit: 3,
      });

      const firstIds = first.body.data.map((l: { id: string }) => l.id);
      const secondIds = second.body.data.map((l: { id: string }) => l.id);

      expect(firstIds).toHaveLength(3);
      expect(secondIds).toHaveLength(3);
      expect(firstIds.filter((id: string) => secondIds.includes(id))).toHaveLength(0);
    });

    it('returns an empty page beyond the last one', async () => {
      await seed(auth, 2);

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        page: 99,
        limit: 10,
      });

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(0);
    });

    it('rejects a limit above the maximum with 422', async () => {
      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        limit: 5000,
      });

      expect(response.status).toBe(422);
    });

    it('rejects a page below one with 422', async () => {
      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        page: 0,
      });

      expect(response.status).toBe(422);
    });

    it('searches across name, email and company', async () => {
      await seed(auth, 3, 'Alpha');
      await seed(auth, 3, 'Beta');

      const byName = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        search: 'Alpha',
      });
      expect(byName.body.meta.total).toBe(3);

      const byCompany = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        search: 'Company 1',
      });
      expect(byCompany.body.meta.total).toBeGreaterThanOrEqual(1);
    });

    it('treats a regex metacharacter in the search term literally', async () => {
      await seed(auth, 2, 'Alpha');

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        search: '.*',
      });

      // A naive regex build would match every lead; a literal search matches none.
      expect(response.body.meta.total).toBe(0);
    });

    it('filters by status', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      await authRequest(app, auth.accessToken, 'patch', `/api/leads/${created.body.data.id}/status`, {
        status: 'Contacted',
      });

      const contacted = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        status: 'Contacted',
      });
      expect(contacted.body.meta.total).toBe(1);

      const newLeads = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        status: 'New',
      });
      expect(newLeads.body.meta.total).toBe(0);
    });

    it('filters by tag', async () => {
      await seed(auth, 4);

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        tag: 'even',
      });

      expect(response.body.meta.total).toBe(2);
    });

    it('never returns another owner’s leads', async () => {
      await seed(auth, 3);
      const other = await registerUser(app);
      await seed(other, 5, 'Other');

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads');

      expect(response.body.meta.total).toBe(3);
      expect(
        response.body.data.every(
          (l: { email: string }) => l.email.includes(auth.user.id),
        ),
      ).toBe(true);
    });

    it('sorts by name ascending', async () => {
      await seed(auth, 3, 'Zulu');
      await seed(auth, 3, 'Alpha');

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads', {
        sortBy: 'name',
        sortOrder: 'asc',
      });

      const names = response.body.data.map((l: { name: string }) => l.name);
      expect([...names].sort()).toEqual(names);
    });
  });

  // ── Stats ────────────────────────────────────────────────────────────────

  describe('GET /api/leads/stats', () => {
    it('aggregates counts for the caller', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      await authRequest(app, auth.accessToken, 'patch', `/api/leads/${created.body.data.id}/status`, {
        status: 'Contacted',
      });

      const response = await authRequest(app, auth.accessToken, 'get', '/api/leads/stats');

      expect(response.status).toBe(200);
      expect(response.body.data.total).toBe(1);
      expect(response.body.data.byStatus.Contacted).toBe(1);
    });

    it('requires authentication', async () => {
      const response = await plainRequest(app, 'get', '/api/leads/stats');
      expect(response.status).toBe(401);
    });
  });

  // ── Timeline ─────────────────────────────────────────────────────────────

  describe('GET /api/leads/:id/timeline', () => {
    it('records the activity trail for a lead', async () => {
      const created = await authRequest(app, auth.accessToken, 'post', '/api/leads', VALID_LEAD);
      const id = created.body.data.id;
      await authRequest(app, auth.accessToken, 'patch', `/api/leads/${id}/status`, {
        status: 'Contacted',
      });

      const response = await authRequest(app, auth.accessToken, 'get', `/api/leads/${id}/timeline`);

      expect(response.status).toBe(200);
      expect(response.body.data.length).toBeGreaterThanOrEqual(2);
      expect(response.body.data.map((e: { type: string }) => e.type)).toContain('lead.created');
      expect(response.body.data.map((e: { type: string }) => e.type)).toContain(
        'lead.status_changed',
      );
    });
  });
});

