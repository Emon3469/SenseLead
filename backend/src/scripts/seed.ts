/**
 * Seed script — populates a database with demo users and leads.
 *
 * Usage:
 *   npm run seed            # seed demo data (existing emails are reused)
 *   npm run seed -- --reset # wipe the demo data first, then seed
 */
import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import { config } from '../config/index.js';
import { logger } from '../config/logger.js';
import { connectDatabase, disconnectDatabase } from '../infra/database.js';
import { closeCacheStore } from '../infra/cache.js';
import { User } from '../models/user.model.js';
import { Lead } from '../models/lead.model.js';
import { Activity } from '../models/activity.model.js';
import { AiAnalysis } from '../models/ai-analysis.model.js';
import { RefreshToken } from '../models/refresh-token.model.js';
import { seedKnowledgeBase } from '../services/knowledge/knowledge.service.js';
import { bcryptRounds, normalizeEmail } from '../utils/helpers.js';
import type { LeadCategory, LeadStatus } from '../domain/enums.js';

interface SeedUser {
  email: string;
  name: string;
  password: string;
  role: 'Admin' | 'Agent';
}

interface SeedLead {
  name: string;
  email: string;
  company: string;
  title: string;
  phone: string;
  message: string;
  status: LeadStatus;
  category: LeadCategory | null;
  confidence: number | null;
  tags: string[];
  summary?: string;
  nextAction?: string;
  reasons?: string[];
}

const ADMIN_USER: SeedUser = {
  email: config.seed.admin.email,
  name: 'Avery Admin',
  password: config.seed.admin.password,
  role: 'Admin',
};

const AGENT_USER: SeedUser = {
  email: config.seed.agent.email,
  name: 'Sam Agent',
  password: config.seed.agent.password,
  role: 'Agent',
};

const DEMO_LEADS: SeedLead[] = [
  {
    name: 'Priya Raman',
    email: 'priya@northwind.example',
    company: 'Northwind Logistics',
    title: 'VP of Revenue Operations',
    phone: '+1 415 555 0101',
    message:
      'We have an approved annual contract and a signed purchase order. Rolling this out to the whole sales team this quarter — urgent.',
    status: 'Qualified',
    category: 'Hot',
    confidence: 0.91,
    tags: ['enterprise', 'inbound'],
    summary:
      'Northwind Logistics has a signed purchase order for an annual contract and wants a company-wide rollout this quarter.',
    nextAction: 'Send the procurement contact the enterprise onboarding plan and book a kickoff call.',
    reasons: [
      'Signed purchase order and approved annual contract indicate committed budget.',
      'VP-level sponsor owns the buying decision.',
      'Company-wide rollout signals a multi-team deployment.',
    ],
  },
  {
    name: 'Marcus Feld',
    email: 'marcus@brightpath.example',
    company: 'Brightpath Health',
    title: 'Director of Sales',
    phone: '+1 206 555 0142',
    message:
      'We are evaluating options for the sales team and would like to see a demo. Planning the rollout for next quarter.',
    status: 'Contacted',
    category: 'Warm',
    confidence: 0.74,
    tags: ['inbound', 'demo'],
    summary:
      'Brightpath Health is running an active evaluation for a next-quarter rollout across their sales team.',
    nextAction: 'Send a demo booking link and share the healthcare case study.',
    reasons: [
      'Explicit request for a demo indicates active evaluation.',
      'Timeline stated as next quarter, so intent is real but not urgent.',
    ],
  },
  {
    name: 'Sofia Marchetti',
    email: 'sofia@atlasforge.example',
    company: 'Atlas Forge',
    title: 'RevOps Manager',
    phone: '+44 20 7946 0812',
    message:
      'Interested in pricing for a team of about 40 people. We are comparing a few vendors and would appreciate a quote.',
    status: 'Contacted',
    category: 'Warm',
    confidence: 0.7,
    tags: ['inbound', 'pricing'],
    summary:
      'Atlas Forge is comparing vendors for a 40-person RevOps team and has asked for pricing.',
    nextAction: 'Send tiered pricing for a 40-seat team and offer a comparison call.',
    reasons: ['Vendor comparison and pricing request show mid-funnel intent.', 'Company size of ~40 fits the target segment.'],
  },
  {
    name: 'Daniel Okoye',
    email: 'daniel@quietco.example',
    company: 'Quiet Co',
    title: 'Coordinator',
    phone: '+1 312 555 0177',
    message:
      'Just asking a general question about a newsletter you published. No timeline at this point, just curious.',
    status: 'New',
    category: 'Cold',
    confidence: 0.62,
    tags: ['inbound'],
    summary: 'Quiet Co made a low-commitment general enquiry with no stated budget or timeline.',
    nextAction: 'Send the newsletter follow-up template; do not spend sales time yet.',
    reasons: ['Message contains no buying signals, budget or timeline.', 'Explicitly described as a general question.'],
  },
  {
    name: 'Elena Novak',
    email: 'elena@vertexlabs.example',
    company: 'Vertex Labs',
    title: 'CTO',
    phone: '+49 30 901820',
    message:
      'We are ready to buy. The budget is approved and we need procurement to start immediately — enterprise contract, annual.',
    status: 'New',
    category: 'Hot',
    confidence: 0.88,
    tags: ['enterprise', 'inbound'],
    summary: 'Vertex Labs has an approved enterprise budget and wants to start procurement immediately.',
    nextAction: 'Escalate to the account executive and send the enterprise order form.',
    reasons: [
      'Budget explicitly approved with procurement already in motion.',
      'Enterprise contract scale and immediate need indicate a hot opportunity.',
    ],
  },
  {
    name: 'Chen Wei',
    email: 'chen@driftwood.example',
    company: 'Driftwood Studio',
    title: 'Founder',
    phone: '+65 6555 0188',
    message:
      'Looking into a trial for a small team of five. Just learning how this works for now, no budget decided yet.',
    status: 'New',
    category: 'Cold',
    confidence: 0.58,
    tags: ['inbound', 'smb'],
    summary: 'Driftwood Studio is a five-person team exploring a trial with no budget decided.',
    nextAction: 'Enrol them in the self-serve trial and check back in after two weeks.',
    reasons: ['Company size of five is below the target segment.', 'No budget or timeline stated.'],
  },
  {
    name: 'Amara Diallo',
    email: 'amara@finchbank.example',
    company: 'Finch Bank',
    title: 'Head of Compliance',
    phone: '+33 1 4234 5678',
    message:
      'We need to understand how data is stored before we can proceed. Our procurement and compliance teams are involved.',
    status: 'Contacted',
    category: 'Warm',
    confidence: 0.73,
    tags: ['enterprise', 'security-review'],
    summary: 'Finch Bank is running a compliance review before committing, with procurement involved.',
    nextAction: 'Send the security and data-handling document and loop in the account executive.',
    reasons: [
      'Active review process with multiple stakeholders.',
      'Compliance is a legitimate blocker that can be resolved with documentation.',
    ],
  },
  {
    name: 'Jonas Weber',
    email: 'jonas@beaconmedia.example',
    company: 'Beacon Media',
    title: 'Marketing Manager',
    phone: '+49 30 201110',
    message: 'We had a webinar last month and wanted to follow up on how it works for a marketing team of 12.',
    status: 'New',
    category: null,
    confidence: null,
    tags: ['inbound', 'webinar'],
  },
];

/** Creates the user if it does not exist, otherwise reuses the existing one. */
async function upsertUser(seed: SeedUser): Promise<string> {
  const email = normalizeEmail(seed.email);
  const existing = await User.findOne({ email }).exec();

  if (existing) {
    logger.info({ email }, 'User already exists; reusing');
    return String(existing._id);
  }

  const passwordHash = await bcrypt.hash(seed.password, bcryptRounds());
  const created = await User.create({
    email,
    name: seed.name,
    role: seed.role,
    passwordHash,
    isActive: true,
  });

  logger.info({ email, role: seed.role }, 'Created user');
  return String(created._id);
}

/** Removes the demo data owned by the given user. */
async function resetDemoData(ownerId: string): Promise<void> {
  const owner = new Types.ObjectId(ownerId);
  await Lead.deleteMany({ ownerId: owner });
  await AiAnalysis.deleteMany({ ownerId: owner });
  await Activity.deleteMany({ actorId: owner });
  await RefreshToken.deleteMany({});
  logger.info({ ownerId }, 'Removed existing demo data');
}

/** Creates the demo leads for the given owner. */
async function seedLeads(ownerId: string): Promise<void> {
  const owner = new Types.ObjectId(ownerId);

  for (const seed of DEMO_LEADS) {
    const email = normalizeEmail(seed.email);
    const existing = await Lead.findOne({ ownerId: owner, email, isDeleted: false }).exec();
    if (existing) {
      logger.info({ email }, 'Lead already exists; skipping');
      continue;
    }

    await Lead.create({
      ownerId: owner,
      name: seed.name,
      email,
      company: seed.company,
      title: seed.title,
      phone: seed.phone,
      message: seed.message,
      status: seed.status,
      category: seed.category,
      confidence: seed.confidence,
      score:
        seed.category === 'Hot' ? 1 : seed.category === 'Warm' ? 0.5 : seed.category === 'Cold' ? 0 : null,
      summary: seed.summary ?? null,
      nextAction: seed.nextAction ?? null,
      reasons: seed.reasons ?? [],
      sources: seed.category ? ['seed'] : [],
      tags: seed.tags,
      isDeleted: false,
      deletedAt: null,
      aiModel: seed.category ? 'mock-scorer-v1' : null,
      aiProvider: seed.category ? 'mock' : null,
      promptVersion: seed.category ? config.ai.promptVersion : null,
    });

    await Activity.create({
      actorId: owner,
      actorEmail: seed.email,
      type: 'lead.created',
      message: `Lead "${seed.name}" was seeded.`,
    });

    logger.info({ email, category: seed.category }, 'Created lead');
  }
}

async function main(): Promise<void> {
  const shouldReset = process.argv.includes('--reset');

  logger.info({ env: config.env, reset: shouldReset }, 'Starting seed');
  await connectDatabase();

  try {
    const knowledgeCount = await seedKnowledgeBase();
    logger.info({ documents: knowledgeCount }, 'Knowledge base ready');

    const adminId = await upsertUser(ADMIN_USER);
    await upsertUser(AGENT_USER);

    if (shouldReset) {
      await resetDemoData(adminId);
    }

    await seedLeads(adminId);

    logger.info(
      { admin: ADMIN_USER.email, agent: AGENT_USER.email, leads: DEMO_LEADS.length },
      'Seed complete',
    );
    /* eslint-disable no-console */
    console.log('\nDemo credentials');
    console.log(`  Admin : ${ADMIN_USER.email} / ${ADMIN_USER.password}`);
    console.log(`  Agent : ${AGENT_USER.email} / ${AGENT_USER.password}\n`);
    /* eslint-enable no-console */
  } finally {
    await disconnectDatabase();
    await closeCacheStore();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    logger.fatal({ err: error }, 'Seed failed');
    process.exit(1);
  });
