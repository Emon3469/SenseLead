# Database — LeadForge AI

MongoDB, accessed through Mongoose. This document describes the collections, their fields and
indexes, the transaction strategy, and how the schema is expected to evolve.

---

## 1. Collections

| Collection | Purpose |
| --- | --- |
| `users` | Accounts, roles, activation state, password hashes. |
| `leads` | The core entity, plus a denormalised copy of the latest AI verdict. |
| `ai_analyses` | Immutable history of every AI run — the audit trail and the RAG grounding source. |
| `activities` | Append-only audit log of every mutation. |
| `refresh_tokens` | Hashed, rotating refresh tokens with family tracking. |
| `enrichment_cache` | TTL cache of third-party firmographics. |
| `knowledge_docs` | Chunked ICP documents used for RAG retrieval. |

---

## 2. Entity relationships

```mermaid
erDiagram
  USERS ||--o{ LEADS : "owns"
  USERS ||--o{ AI_ANALYSES : "owns"
  USERS ||--o{ REFRESH_TOKENS : "holds"
  USERS ||--o{ ACTIVITIES : "performs"
  LEADS ||--o{ AI_ANALYSES : "scored by"
  LEADS ||--o{ ACTIVITIES : "logs"

  USERS {
    ObjectId _id PK
    string email UK
    string passwordHash
    string name
    string role
    boolean isActive
    date lastLoginAt
    date createdAt
    date updatedAt
  }

  LEADS {
    ObjectId _id PK
    ObjectId ownerId FK
    string name
    string email
    string company
    string title
    string phone
    string message
    string status
    string category
    number confidence
    number score
    string summary
    string nextAction
    array reasons
    array sources
    object enrichment
    ObjectId assignedTo FK
    array tags
    boolean isDeleted
    date deletedAt
    date lastAnalyzedAt
    string aiModel
    string aiProvider
    string promptVersion
    date createdAt
    date updatedAt
  }

  AI_ANALYSES {
    ObjectId _id PK
    ObjectId leadId FK
    ObjectId ownerId FK
    string status
    string category
    number confidence
    number score
    string summary
    string nextAction
    array reasons
    array citations
    object guardrails
    object hitl
    object inputSnapshot
    string provider
    string model
    string promptVersion
    object usage
    number latencyMs
    ObjectId humanOverrideBy
    string humanOverrideNote
    date createdAt
  }

  ACTIVITIES {
    ObjectId _id PK
    ObjectId leadId FK
    ObjectId actorId FK
    string actorEmail
    string type
    string message
    object changes
    object metadata
    string ip
    string userAgent
    date createdAt
  }

  REFRESH_TOKENS {
    ObjectId _id PK
    ObjectId userId FK
    string tokenHash UK
    string familyId
    date revokedAt
    date expiresAt
    string ip
    string userAgent
    date createdAt
  }

  ENRICHMENT_CACHE {
    ObjectId _id PK
    string key UK
    string source
    object data
    date expiresAt
    date createdAt
  }

  KNOWLEDGE_DOCS {
    ObjectId _id PK
    string docId UK
    string title
    string source
    string category
    array tags
    string content
    array chunks
    date createdAt
  }
```

---

## 3. `leads` — the core collection

### 3.1 Fields

| Field | Type | Notes |
| --- | --- | --- |
| `ownerId` | ObjectId → `users` | The owner. Every query is scoped by this. |
| `name` | String | Required, 2–160 chars. |
| `email` | String | Required, lowercased. Unique **per owner** among live leads. |
| `phone` | String \| null | Free-form. |
| `company` | String \| null | |
| `title` | String \| null | Job title. A scoring signal. |
| `message` | String \| null | Free text. The highest-signal scoring input. |
| `status` | Enum | `New` \| `Contacted` \| `Qualified` \| `Closed`. |
| `category` | Enum \| null | `Hot` \| `Warm` \| `Cold`. Denormalised from the latest analysis. |
| `confidence` | Number \| null | 0–1. The model's confidence in the category. |
| `score` | Number \| null | 1 / 0.5 / 0 — `Hot` / `Warm` / `Cold`. Numeric, for sorting and swing detection. |
| `summary` | String \| null | One-paragraph explanation. |
| `nextAction` | String \| null | The recommended next step. |
| `reasons` | String[] | Why the model decided this. Always shown to the user. |
| `sources` | String[] | Provenance: `enrichment`, `rag`, `llm`, `human`. |
| `enrichment` | Object \| null | The firmographic payload — see §3.3. |
| `assignedTo` | ObjectId → `users` \| null | Triage owner. |
| `tags` | String[] | Free-form labels. |
| `isDeleted` | Boolean | Soft-delete flag. Defaults to `false`. |
| `deletedAt` | Date \| null | Set when soft-deleted. |
| `lastAnalyzedAt` | Date \| null | When the AI last scored this lead. |
| `aiModel` / `aiProvider` / `promptVersion` | String \| null | Which model produced the current verdict, under which prompt version. |

### 3.2 Why the verdict is denormalised

The lead carries the current `category`, `confidence`, `score`, `summary`, `nextAction` and
`reasons` **as well as** the full history in `ai_analyses`.

The reason is read cost. A dashboard that lists 50 leads needs the badge and the confidence
for each one; joining to `ai_analyses` and taking the latest row per lead would turn one query
into an aggregation with a `$lookup` and a `$sort`. Since the latest verdict changes rarely
relative to reads, denormalising it onto the lead is the right trade.

The full record is never lost — `ai_analyses` keeps every run, and the denormalised copy is
always written from that same record inside the same transaction, so the two cannot diverge.

### 3.3 The `enrichment` sub-document

```js
{
  source: 'hunter',           // which provider produced this
  status: 'success',          // pending | success | failed | skipped
  fetchedAt: ISODate(),
  domain: 'northwind.example',
  companyName: 'Northwind Logistics',
  companySize: '250',
  industry: 'logistics',
  location: 'San Francisco, CA',
  description: '...',
  technologies: ['Node.js', 'MongoDB'],
  linkedinUrl: 'https://linkedin.com/company/...',
  seniority: 'vp',
  emailDeliverable: true,
  emailType: 'corporate',
  score: 82,
  raw: { /* provider-specific passthrough */ }
}
```

`raw` keeps the provider's original response so a schema change upstream never loses data.
`status: 'failed'` records *why* enrichment did not work — the analysis still runs, but the
verdict is flagged `unenriched` and routed to a human.

### 3.4 Indexes

| Index | Serves |
| --- | --- |
| `{ ownerId: 1, isDeleted: 1, status: 1, createdAt: -1 }` | **The hot path.** Every list query for a user's pipeline. |
| `{ ownerId: 1, isDeleted: 1, category: 1, createdAt: -1 }` | Filtering by AI category. |
| `{ ownerId: 1, email: 1 }` — unique, `partialFilterExpression: { isDeleted: false }` | Duplicate-lead detection. The partial filter keeps soft-deleted rows out of the uniqueness set, so a deleted lead's email can be reused. |
| `{ name: 'text', company: 'text', message: 'text', email: 'text' }` | Free-text search. |
| `{ assignedTo: 1, isDeleted: 1 }` | "My assignments" triage queue. |
| `{ createdAt: -1 }` | Global recency ordering and date-range filters. |

**On the partial unique index.** A plain unique index on `{ ownerId, email }` would make
soft-deleting a lead permanent — you could never create a replacement with the same address.
The `partialFilterExpression` scopes uniqueness to live rows, which is what the business rule
actually says. Restoring a lead whose email was meanwhile taken is caught in the service layer
and reported as a `409`.

**On search.** The text index exists for ad-hoc full-text queries, but the list endpoint uses a
**case-insensitive escaped regex** (`buildSearchRegex`) instead, because a salesperson expects
`search=acme` to match `Acme` in the middle of a word. Regex metacharacters in the search term
are escaped, so `.*` matches the literal string `.*` and not every row. This is asserted by a
test.

---

## 4. `ai_analyses` — the analysis history

One document per AI run. Append-only in practice: a run is never updated except to record the
human decision.

| Field | Purpose |
| --- | --- |
| `leadId`, `ownerId` | The lead and its owner. |
| `status` | `completed` \| `pending_approval` \| `rejected` \| `failed`. |
| `category`, `confidence`, `score` | The verdict. |
| `summary`, `nextAction`, `reasons` | The explanation. |
| `citations` | The retrieved chunks' `docId` + title, so a verdict can be traced to its sources. |
| `guardrails` | The full verdict of every safety check. |
| `hitl` | The policy decision, the rules that fired and the reason. |
| `inputSnapshot` | A **redacted** copy of what was sent to the model. Lets you reproduce a run without re-sending data. |
| `provider`, `model`, `promptVersion` | Full provenance. |
| `usage` | Token counts, for cost tracking. |
| `latencyMs` | Pipeline duration. |
| `humanOverrideBy`, `humanOverrideNote` | Who changed the verdict, and why. |

**Indexes**

| Index | Serves |
| --- | --- |
| `{ leadId: 1, createdAt: -1 }` | "Show me this lead's history". |
| `{ status: 1, requiresApproval: 1, createdAt: -1 }` | **The HITL queue.** |
| `{ status: 1, category: 1, createdAt: -1 }` | Filtering the history by outcome. |
| `leadId`, `ownerId`, `category`, `confidence`, `status`, `requiresApproval`, `promptVersion` | Single-field lookups. |

---

## 5. `activities` — the audit trail

Append-only. One document per mutation.

| Field | Purpose |
| --- | --- |
| `leadId` | The lead affected (`null` for account-level events). |
| `actorId`, `actorEmail` | Who acted. The email is denormalised so the trail survives account deletion. |
| `type` | One of the `ACTIVITY_TYPES` enum values. |
| `message` | A human-readable summary. |
| `changes` | `{ field: { from, to } }` — the before/after of each changed field. |
| `metadata` | Free-form extra context (e.g. the AI verdict that triggered an approval). |
| `ip`, `userAgent` | Request context. |

**Indexes:** `{ leadId: 1, createdAt: -1 }` (timeline), `{ createdAt: -1 }` (recency),
`{ type: 1, createdAt: -1 }` (filtered audit queries).

**Durability note.** Activity writes for ordinary CRUD happen *outside* the transaction and
their failures are swallowed deliberately — a broken audit insert must never fail the user's
edit. The AI path is different: there the activity is part of the transaction, because an
analysis without its audit record is a genuine inconsistency.

---

## 6. `users` and `refresh_tokens`

### `users`

`email` is unique, lowercased and trimmed. `passwordHash` is declared `select: false`, so it
is excluded from every query unless explicitly requested with `.select('+passwordHash')` — the
login path is the only place that does this.

`role` is `Admin` or `Agent`. `isActive` gates the account; a deactivated account gets `403`
on every authenticated route, even with a valid token.

### `refresh_tokens`

| Field | Purpose |
| --- | --- |
| `userId` | The owner. |
| `tokenHash` | **SHA-256 of the token.** The raw token is never stored. Unique. |
| `familyId` | Groups the tokens descended from one login. |
| `revokedAt` | When it was revoked (rotation or logout). |
| `expiresAt` | TTL — the index is `expireAfterSeconds: 0`, so MongoDB removes the document itself. |
| `ip`, `userAgent` | Session context. |

**Rotation and reuse detection.** On `/auth/refresh`, the presented token is revoked and a new
one is issued in the same family. If a **revoked** token is presented again, that is the
signature of a stolen token being replayed, so the entire family is revoked and the user must
re-authenticate. The family id is what makes "revoke everything descended from this login"
possible in one query.

**Why a hash.** A database leak yields only hashes. Because refresh tokens are high-entropy
random strings, a SHA-256 hash is not brute-forceable — bcrypt would be unnecessary here
(there is no low-entropy secret to protect), and it would make every refresh request
deliberately slow.

---

## 7. `enrichment_cache` and `knowledge_docs`

### `enrichment_cache`

Keyed by a provider-specific composite key (for Hunter.io, the email domain). `key` is
unique. `expiresAt` is indexed with `expireAfterSeconds: 0`, so MongoDB garbage-collects
expired entries — no cron job needed.

### `knowledge_docs`

One document per markdown file in `src/knowledge`. `docId` is unique. `chunks` holds the
overlapping windows that retrieval searches. `category` and `tags` are indexed so the
retriever can narrow the corpus before scoring.

The knowledge base is seeded at boot by `seedKnowledgeBase()`, which is idempotent — a second
run updates the existing documents rather than duplicating them.

---

## 8. Transactions

### 8.1 Where transactions are used

Only one place: the AI analysis path.

```ts
await withTransaction(async (session) => {
  await Lead.updateOne(
    { _id: leadId },
    { $set: { category, confidence, score, summary, nextAction, reasons, lastAnalyzedAt } },
    { session },
  );
  await AiAnalysis.create([analysisDoc], { session });
  await Activity.create([activityDoc], { session });
});
```

All three writes commit together or not at all. Without this, a crash between the lead update
and the analysis insert would leave a lead scored with no audit record and no history — exactly
the state the audit trail exists to prevent.

### 8.2 Why not everywhere

MongoDB's single-document atomicity already covers ordinary CRUD: updating a lead's fields is
one document, so it is atomic for free. Adding a transaction to every write would impose
replica-set round-trip costs for no additional guarantee.

### 8.3 The replica-set requirement

Multi-document transactions require a **replica set**. A standalone `mongod` does not support
them.

`withTransaction` handles this: it detects that the server has no session support, logs a
warning, and falls back to sequential writes. The API keeps serving, with weaker atomicity.
The deployment path is therefore:

- **Atlas** — a replica set by default. Transactions work.
- **Local replica set** — `mongod --replSet rs0`, then `rs.initiate()`. Transactions work.
- **Plain local `mongod`** — works, with the atomicity caveat above.

The integration tests use `mongodb-memory-server`, which boots a real single-node replica
set — so the transaction path is genuinely exercised in CI, not mocked.

---

## 9. Schema evolution

The project has **no migration framework**, deliberately. Mongoose's `strict` mode ignores
unknown fields and the schemas are additive, so the common change — adding a field — needs
nothing beyond deploying the new code.

When a change is not additive, use this order:

1. **Add, don't remove.** Introduce the new field with a default and write both old and new
   code paths. Deploy.
2. **Backfill.** A one-off script that walks the affected documents and fills the new field.
3. **Switch the read path.** Deploy code that reads the new field, falling back to the old one.
4. **Remove.** Deploy code that stops writing the old field.
5. **Drop.** Remove the old field from the schema.

### 9.1 Enum changes

`LEAD_STATUSES`, `LEAD_CATEGORIES`, `USER_ROLES` and `ACTIVITY_TYPES` live in
`src/domain/enums.ts` and are imported by the Mongoose schemas, the Zod DTOs and the AI
pipeline. **One source of truth** — a value cannot be accepted in one layer and rejected in
another.

To add a status:

1. Add it to `LEAD_STATUSES`.
2. Add its transitions to `STATUS_TRANSITIONS`. A missing key means every transition *from*
   that status is rejected, so this step is not optional.
3. Update the `updateStatusSchema` if the new value needs extra validation.

### 9.2 Mongoose's `strict` mode

Unknown fields are dropped rather than stored. This is a security property as much as a
correctness one: a client cannot smuggle `ownerId` or `isActive` into a lead by adding them to
the request body.

---

## 10. Operational notes

### 10.1 Connection configuration

```ts
mongoose.connect(config.mongo.uri, {
  maxPoolSize: 20,
  serverSelectionTimeoutMS: 10_000,
  retryWrites: true,
});
```

`retryWrites: true` requires a replica set or a sharded cluster — which is another reason to
run one.

### 10.2 Index creation

Indexes are declared in the schemas and built by Mongoose on model compilation. In production
with a large dataset, build the indexes ahead of time with a rolling deployment rather than
letting the first request pay for the build.

### 10.3 Backups and retention

- `leads`, `ai_analyses` and `activities` are the business record — back these up.
- `refresh_tokens` and `enrichment_cache` are ephemeral; the TTL indexes clean them up.
- `knowledge_docs` is derived from the markdown files in the repository and can be rebuilt at
  any time by re-running the seed.
