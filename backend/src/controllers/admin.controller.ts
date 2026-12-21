/**
 * Admin controller — cross-tenant visibility for administrators.
 */
import type { Request, Response } from 'express';
import type { LeadService } from '../services/lead/lead.service.js';
import { asyncRoute } from '../middleware/error-handler.js';
import { Lead } from '../models/lead.model.js';
import { paginate } from '../utils/pagination.js';
import { paginationSchema } from '../utils/pagination.js';
import { ForbiddenError } from '../utils/errors.js';

export function createAdminController(service: LeadService) {
  return {
    listAllLeads: asyncRoute(async (req: Request, res: Response) => {
      const query = paginationSchema.parse(req.query);
      const skip = (query.page - 1) * query.limit;

      const [items, total] = await Promise.all([
        Lead.find({ isDeleted: false })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(query.limit)
          .populate('ownerId', 'email name role')
          .lean()
          .exec(),
        Lead.countDocuments({ isDeleted: false }).exec(),
      ]);

      res.status(200).json({ data: items, meta: paginate(items, query, total).meta });
    }),

    getAnyLead: asyncRoute(async (req: Request, res: Response) => {
      const lead = await service.getByIdForAdmin(req.params.id!);
      res.status(200).json({ data: lead });
    }),

    requireAdmin: asyncRoute(async (req: Request, _res: Response) => {
      if (req.user?.role !== 'Admin') {
        throw new ForbiddenError('Admin role required');
      }
    }),
  };
}

export type AdminController = ReturnType<typeof createAdminController>;
