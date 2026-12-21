/**
 * Lead service — business logic for the core entity.
 *
 * Handles CRUD, the status workflow, filtering/search/pagination and soft
 * deletion. Ownership is enforced at the query level (every query filters on
 * `ownerId`), so a missing authorisation check can never leak another user's'
 * data.
 */
import type { FilterQuery } from 'mongoose';
import { Types } from 'mongoose';
import { Lead, type LeadAttrs, type LeadDocument } from '../../models/lead.model.js';
import { Activity } from '../../models/activity.model.js';
import { CATEGORY_SCORES, type LeadCategory, type LeadStatus } from '../../domain/enums.js';
import type { ActivityType } from '../../domain/enums.js';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { buildSearchRegex, normalizeEmail } from '../../utils/helpers.js';
import { paginate, type Paginated, type PaginationQuery } from '../../utils/pagination.js';

export interface LeadFilters extends PaginationQuery {
  status?: LeadStatus;
  category?: LeadCategory;
  search?: string;
  tag?: string;
  assignedTo?: string;
  minConfidence?: number;
  createdFrom?: Date;
  createdTo?: Date;
  sortBy?: 'createdAt' | 'updatedAt' | 'name' | 'company' | 'confidence' | 'score';
  sortOrder?: 'asc' | 'desc';
}

export interface CreateLeadInput {
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
  message?: string | null;
  status?: LeadStatus;
  tags?: string[];
  assignedTo?: string | null;
}

export interface UpdateLeadInput {
  name?: string;
  email?: string;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
  message?: string | null;
  tags?: string[];
  assignedTo?: string | null;
  category?: LeadCategory | null;
  summary?: string | null;
  nextAction?: string | null;
}

export interface Actor {
  id: string;
  email: string;
  ip?: string | null;
  userAgent?: string | null;
}

export class LeadService {
  /**
   * Builds the MongoDB filter for a lead list query.
   * Exposed for testing so filter semantics can be asserted directly.
   */
  buildFilter(ownerId: string, filters: LeadFilters): FilterQuery<LeadAttrs> {
    const query: FilterQuery<LeadAttrs> = { ownerId: new Types.ObjectId(ownerId), isDeleted: false };

    if (filters.status) query.status = filters.status;
    if (filters.category) query.category = filters.category;
    if (filters.tag) query.tags = filters.tag;
    if (filters.assignedTo) query.assignedTo = new Types.ObjectId(filters.assignedTo);

    if (filters.minConfidence !== undefined) {
      query.confidence = { $gte: filters.minConfidence };
    }

    if (filters.createdFrom || filters.createdTo) {
      query.createdAt = {};
      if (filters.createdFrom) query.createdAt.$gte = filters.createdFrom;
      if (filters.createdTo) query.createdAt.$lte = filters.createdTo;
    }

    if (filters.search) {
      const regex = buildSearchRegex(filters.search);
      query.$or = [
        { name: regex },
        { email: regex },
        { company: regex },
        { message: regex },
        { title: regex },
      ];
    }

    return query;
  }

  async list(ownerId: string, filters: LeadFilters): Promise<Paginated<LeadDocument>> {
    const query = this.buildFilter(ownerId, filters);

    const sortField: string = filters.sortBy ?? 'createdAt';
    const sortDirection = filters.sortOrder === 'asc' ? 1 : -1;
    const sort: Record<string, 1 | -1> = { [sortField]: sortDirection };
    // Stable tiebreaker so pagination never skips or repeats a row.
    if (sortField !== '_id') {
      sort._id = -1;
    }

    const skip = (filters.page - 1) * filters.limit;

    const [items, total] = await Promise.all([
      Lead.find(query).sort(sort).skip(skip).limit(filters.limit).exec(),
      Lead.countDocuments(query).exec(),
    ]);

    return paginate(items, filters, total);
  }

  async getById(ownerId: string, leadId: string): Promise<LeadDocument> {
    const lead = await Lead.findOne({
      _id: leadId,
      ownerId: new Types.ObjectId(ownerId),
      isDeleted: false,
    }).exec();
    if (!lead) throw new NotFoundError('Lead');
    return lead;
  }

  async getByIdForAdmin(leadId: string): Promise<LeadDocument> {
    const lead = await Lead.findById(leadId).exec();
    if (!lead || lead.isDeleted) throw new NotFoundError('Lead');
    return lead;
  }

  async create(ownerId: string, input: CreateLeadInput, actor: Actor): Promise<LeadDocument> {
    const email = normalizeEmail(input.email);

    const duplicate = await Lead.findOne({
      ownerId: new Types.ObjectId(ownerId),
      email,
      isDeleted: false,
    }).exec();

    if (duplicate) {
      throw new ConflictError('A lead with this email already exists', { email });
    }

    const lead = new Lead({
      ownerId: new Types.ObjectId(ownerId),
      name: input.name,
      email,
      phone: input.phone ?? null,
      company: input.company ?? null,
      title: input.title ?? null,
      message: input.message ?? null,
      status: input.status ?? 'New',
      tags: input.tags ?? [],
      assignedTo: input.assignedTo ? new Types.ObjectId(input.assignedTo) : null,
      isDeleted: false,
      deletedAt: null,
    });

    await lead.save();

    await this.recordActivity({
      leadId: String(lead._id),
      actor,
      type: 'lead.created',
      message: `Lead "${lead.name}" was created.`,
      changes: { status: { from: null, to: lead.status } },
    });

    return lead;
  }

  async update(
    ownerId: string,
    leadId: string,
    input: UpdateLeadInput,
    actor: Actor,
  ): Promise<LeadDocument> {
    const lead = await this.getById(ownerId, leadId);

    const changes: Record<string, { from: unknown; to: unknown }> = {};

    if (input.email !== undefined) {
      const email = normalizeEmail(input.email);
      if (email !== lead.email) {
        const duplicate = await Lead.findOne({
          ownerId: new Types.ObjectId(ownerId),
          email,
          isDeleted: false,
          _id: { $ne: lead._id },
        }).exec();
        if (duplicate) {
          throw new ConflictError('A lead with this email already exists', { email });
        }
        changes.email = { from: lead.email, to: email };
        lead.email = email;
      }
    }

    /**
     * Scalar fields that can be edited directly on the lead document.
     * Kept as a const tuple so each field keeps its precise type.
     */
    const scalarFields = [
      'name',
      'phone',
      'company',
      'title',
      'message',
      'summary',
      'nextAction',
    ] as const satisfies ReadonlyArray<keyof UpdateLeadInput>;

    for (const field of scalarFields) {
      const nextValue = input[field];
      if (nextValue === undefined) continue;

      const currentValue = lead[field];
      if (nextValue === currentValue) continue;

      changes[field] = { from: currentValue, to: nextValue };
      // The field and its value share a type via the `satisfies` clause above.
      Object.assign(lead, { [field]: nextValue });
    }

    if (input.category !== undefined) {
      changes.category = { from: lead.category, to: input.category };
      lead.category = input.category;
      lead.score = input.category ? CATEGORY_SCORES[input.category] : null;
    }

    if (input.tags !== undefined) {
      changes.tags = { from: lead.tags, to: input.tags };
      lead.tags = input.tags;
    }

    if (input.assignedTo !== undefined) {
      changes.assignedTo = { from: lead.assignedTo, to: input.assignedTo };
      lead.assignedTo = input.assignedTo ? new Types.ObjectId(input.assignedTo) : null;
    }

    await lead.save();

    if (Object.keys(changes).length > 0) {
      await this.recordActivity({
        leadId: String(lead._id),
        actor,
        type: 'lead.updated',
        message: `Lead "${lead.name}" was updated (${Object.keys(changes).join(', ')}).`,
        changes,
      });
    }

    return lead;
  }

  /**
   * Soft-deletes a lead.
   * The row is retained so audit history and RAG grounding stay intact, but it
   * disappears from all normal queries.
   */
  async softDelete(ownerId: string, leadId: string, actor: Actor): Promise<void> {
    const lead = await this.getById(ownerId, leadId);
    lead.isDeleted = true;
    lead.deletedAt = new Date();
    await lead.save();

    await this.recordActivity({
      leadId: String(lead._id),
      actor,
      type: 'lead.deleted',
      message: `Lead "${lead.name}" was deleted.`,
      changes: { isDeleted: { from: false, to: true } },
    });
  }

  async restore(ownerId: string, leadId: string, actor: Actor): Promise<LeadDocument> {
    const lead = await Lead.findOne({
      _id: leadId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!lead) throw new NotFoundError('Lead');
    if (!lead.isDeleted) {
      throw new ValidationError('Lead is not deleted');
    }

    const emailTaken = await Lead.findOne({
      ownerId: new Types.ObjectId(ownerId),
      email: lead.email,
      isDeleted: false,
      _id: { $ne: lead._id },
    }).exec();
    if (emailTaken) {
      throw new ConflictError('Cannot restore: another live lead already uses this email', {
        email: lead.email,
      });
    }

    lead.isDeleted = false;
    lead.deletedAt = null;
    await lead.save();

    await this.recordActivity({
      leadId: String(lead._id),
      actor,
      type: 'lead.restored',
      message: `Lead "${lead.name}" was restored.`,
      changes: { isDeleted: { from: true, to: false } },
    });

    return lead;
  }

  /** Appends an activity to the audit trail. Never throws. */
  async recordActivity(params: {
    leadId?: string | null;
    actor: Actor;
    type: ActivityType;
    message: string;
    changes?: Record<string, { from: unknown; to: unknown }> | null;
    metadata?: Record<string, unknown> | null;
  }): Promise<void> {
    try {
      await Activity.create({
        leadId: params.leadId ?? null,
        actorId: params.actor.id ? new Types.ObjectId(params.actor.id) : null,
        actorEmail: params.actor.email ?? null,
        type: params.type,
        message: params.message,
        changes: params.changes ?? null,
        metadata: params.metadata ?? null,
        ip: params.actor.ip ?? null,
        userAgent: params.actor.userAgent ?? null,
      });
    } catch (error) {
      // The audit trail must never break the primary operation.
      // eslint-disable-next-line no-console
      console.error('Failed to write activity log', error);
    }
  }

  /** Aggregate counts for the dashboard. */
  async stats(ownerId: string) {
    const ownerObjectId = new Types.ObjectId(ownerId);
    const [byStatus, byCategory, total, enriched] = await Promise.all([
      Lead.aggregate([
        { $match: { ownerId: ownerObjectId, isDeleted: false } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      Lead.aggregate([
        { $match: { ownerId: ownerObjectId, isDeleted: false, category: { $ne: null } } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]),
      Lead.countDocuments({ ownerId: ownerObjectId, isDeleted: false }).exec(),
      Lead.countDocuments({
        ownerId: ownerObjectId,
        isDeleted: false,
        'enrichment.status': 'success',
      }).exec(),
    ]);

    return {
      total,
      enriched,
      byStatus: Object.fromEntries(byStatus.map((row) => [row._id as string, row.count as number])),
      byCategory: Object.fromEntries(
        byCategory.map((row) => [row._id as string, row.count as number]),
      ),
    };
  }
}
