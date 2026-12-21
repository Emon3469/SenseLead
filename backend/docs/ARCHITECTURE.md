# Architecture — LeadForge AI

This document covers the high-level design (HLD), the low-level module map (LLD), the request
lifecycles, and the sequence diagrams for the two flows that matter most: the AI pipeline and
the human-in-the-loop loop.

---

## 1. High-level design

### 1.1 System context

```
┌────────────────┐        HTTPS + JWT         ┌──────────────────────┐
│  Web client    │───────────────────────────▶│   LeadForge API      │
│  (React SPA)   │◀───────────────────────────│   (Express, Node)    │
└────────────────┘        JSON responses      └──────────┬───────────┘
                                                            │
                            ┌───────────────────────────────┼───────────────────────────────┐
                            │                               │                               │
                 ┌──────────▼─────────┐        ┌────────────▼────────────┐      ┌────────▼─────────┐
                 │  MongoDB            │        │  Enrichment provider    │      │  LLM provider     │
                 │  (replica set)      │        │  (Hunter.io / mock)     │      │  (OpenAI/Anthropic │
                 │  leads · analyses   │        │  firmographics + email  │      │   /Gemini / mock) │
                 │  users · activities │        └─────────────────────────┘      └──────────────────┘
                 └────────────────────┘
                                                            │
                                            ┌───────────────▼───────────────┐
                                            │  Redis (optional)             │
                                            │  enrichment cache · rate limit │
                                            └───────────────────────────────┘
```

### 1.2 Container view

The API is a single deployable container. Inside it, four bounded modules cooperate:

| Module | Responsibility | Key files |
| --- | --- | --- |
| **Edge** | HTTP concerns: security headers, CORS, body parsing, rate limiting, correlation ids, request logging, metrics. | `src/app.ts`, `src/middleware/*` |
| **Identity** | Registration, login, token issuance and rotation, session revocation. | `src/services/auth/*`, `src/middleware/auth.ts` |
| **Leads** | The core entity: CRUD, workflow, search, soft deletion, activity logging. | `src/services/lead/*` |
| **Intelligence** | Enrichment, the AI pipeline, guardrails, RAG, HITL, and the analysis history. | `src/services/ai/*`, `src/services/enrichment/*` |

The modules depend on each other through explicit constructor injection, never through a
global registry. The composition root (`createApp`) is the single place where the graph is
wired — which is also what makes the integration tests able to swap in deterministic providers.

### 1.3 Layering

```
        ┌─────────────────────────────────────────────┐
        │  Routes            src/routes/index.ts       │  declares paths + schemas
        └──────────────────────┬──────────────────────┘
                               │
        ┌──────────────────────▼──────────────────────┐
        │  Controllers       src/controllers/*         │  HTTP in, HTTP out
        └──────────────────────┬──────────────────────┘
                               │
        ┌──────────────────────▼──────────────────────┐
        │  Services          src/services/*           │  business rules, transactions
        └──────────────────────┬──────────────────────┘
                               │
        ┌──────────────────────▼──────────────────────┐
        │  Models            src/models/*             │  persistence + indexes
        └──────────────────────┬──────────────────────┘
                               │
                    ┌──────────▼──────────┐
                    │  MongoDB            │
                    └─────────────────────┘
```

Rules that keep the layering honest:

- **Controllers never touch Mongoose.** They read the validated request, call one service
  method, and shape the response. No branching business logic.
- **Services never touch `req` / `res`.** The actor is passed as a plain `{ id, email, ip }`
  object, so the same service method serves the HTTP layer, the seed script and a future CLI.
- **Models never call services.** They describe shape and indexes only.
- **Dependencies point inward.** `services/ai` depends on the `LlmProvider` and `VectorStore`
  *interfaces*, not on OpenAI or MongoDB.

### 1.4 SOLID mapping

| Principle | How it is applied |
| --- | --- |
| **Single Responsibility** | `LeadService` owns lead rules; `EnrichmentService` owns third-party calls; `GuardrailService` owns safety rules; `HitlPolicy` owns the approval rules. Each file has one reason to change. |
| **Open/Closed** | Adding an LLM or enrichment provider means implementing one interface — no existing file changes. `createLlmProvider()` is the only switch point. |
| **Liskov Substitution** | Every `LlmProvider` returns the same `LlmCompletionResult` shape, so the pipeline cannot tell a mock from a real model. |
| **Interface Segregation** | `VectorStore` exposes `search`/`upsert` only — a client never depends on embedding internals. |
| **Dependency Inversion** | Services depend on `LlmProvider`, `VectorStore` and `EnrichmentProvider` abstractions; the composition root binds them to concrete implementations. |

---

## 2. Low-level design

### 2.1 Module map

```
src/
├── app.ts                     Composition root: middleware stack + dependency wiring
├── server.ts                  Process lifecycle: connect → seed KB → listen → graceful shutdown
├── config/
│   ├── index.ts               Zod-validated environment → typed `config` object
│   └── logger.ts              pino logger + child loggers
├── domain/
│   └── enums.ts               Canonical vocabularies + the status transition map
├── dto/index.ts               Zod schemas — one per endpoint contract
├── middleware/
│   ├── auth.ts                requireAuth · requireRole · optionalAuth · token signing
│   ├── validate.ts            Zod request validation → structured 422
│   ├── error-handler.ts       AppError hierarchy → HTTP status + structured body
│   ├── rate-limit.ts          Per-route limiters, Redis-backed with in-memory fallback
│   └── request-context.ts     Correlation id, body sanitisation, no-store headers
├── models/                    Mongoose schemas, indexes and virtuals
├── services/
│   ├── auth/                  Registration, login, rotation, revocation
│   ├── lead/                  CRUD, workflow, search, activity log
│   ├── ai/
│   │   ├── ai-pipeline.ts     The state machine
│   │   ├── ai.service.ts      Orchestration + transaction boundary
│   │   ├── guardrails/        Injection, PII, secret-leak, schema checks
│   │   ├── hitl/              The approval policy engine
│   │   ├── llm/               Provider interface + mock/OpenAI/Anthropic/Gemini
│   │   ├── prompts/           Prompt templates and the input snapshot builder
│   │   ├── rag/               Keyword retriever over the knowledge collection
│   │   └── schemas/           The Zod schema for the model output
│   ├── enrichment/            HTTP client, retry, circuit breaker, providers, cache
│   └── knowledge/             Loads the markdown ICP documents into MongoDB
├── knowledge/                 The ICP documents themselves (markdown)
└── utils/                     Errors, helpers, pagination
```

### 2.2 Error hierarchy

```
AppError (base)
├── ValidationError      422  — failed schema validation or an illegal state change
├── UnauthenticatedError 401  — missing / invalid / expired token
├── ForbiddenError       403  — authenticated but not permitted, or a deactivated account
├── NotFoundError        404  — resource absent or not visible to the caller
├── ConflictError        409  — uniqueness or state conflict
└── RateLimitError       429  — too many requests
```

`errorHandler` maps any `AppError` to its status code and code string, translates Mongoose
`ValidationError` and duplicate-key errors into `422`/`409`, and converts anything else into a
generic `500` whose `debug` field is only populated outside production. Every error response
carries the `requestId` so a client report can be traced to a log line.

### 2.3 Data flow — read a lead

```
GET /api/leads/:id
  → correlationId        attaches X-Request-Id
  → global rate limiter  (per user id, else per IP)
  → requireAuth          verifies the JWT, loads the user, rejects deactivated accounts
  → validate({ params }) Zod-validates the ObjectId
  → leadController.getById
  → leadService.getById(ownerId, leadId)
  → Lead.findOne({ _id, ownerId, isDeleted: false })
  → 404 if absent
  → { data: lead }
```

Note the ownership filter lives **inside the query**, not in a separate check. A controller
that forgot to authorise would still not leak another user's lead.

### 2.4 Data flow — analyse a lead

```
POST /api/leads/:id/analyze
  → requireAuth → validate
  → aiService.analyzeLead({ leadId, ownerId })
      → leadService.getById          (404 for another user's lead)
      → enrichmentService.enrich     (cache → provider → cache write)
      → runAnalysisPipeline(...)     (the graph — see §3)
      → withTransaction(...)         (lead + ai_analyses + activities)
  → 200 { data: verdict, guardrails, outcome, analysisId }
```

---

## 3. The AI pipeline

### 3.1 Node graph

```
  ┌──────────────┐
  │ 1. sanitize  │  PII redaction + prompt-injection detection on untrusted lead text.
  └──────┬───────┘  A detection is recorded as a guardrail violation.
         ▼
  ┌──────────────┐
  │ 2. enrich    │  Firmographics from the provider (or cache). Injected by the caller
  └──────┬───────┘  so the node stays pure and the graph stays readable.
         ▼
  ┌──────────────┐
  │ 3. retrieve  │  Keyword retrieval over the ICP knowledge base. Produces the chunks
  └──────┬───────┘  that ground the verdict, plus the citations stored with it.
         ▼
  ┌──────────────┐
  │ 4. score     │  One structured LLM call. The provider returns a JSON object that is
  └──────┬───────┘  parsed against the Zod analysis schema. Also builds the input snapshot.
         ▼
  ┌──────────────┐
  │ 5. guardrail │  Schema validity, confidence floor, secret-leak scan, evidence check.
  └──────┬───────┘
         ▼
  ┌──────────────┐
  │ 6. HITL gate │  Declarative policy → auto_apply | require_approval | reject.
  └──────┬───────┘
         ▼
  ┌──────────────┐
  │ 7. persist   │  Transaction: lead update + ai_analyses insert + activity entries.
  └──────────────┘
```

### 3.2 Sequence — analysis

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant A as API
  participant AS as AiService
  participant EN as EnrichmentService
  participant P as Pipeline
  participant R as Retriever
  participant L as LlmProvider
  participant DB as MongoDB

  C->>A: POST /api/leads/:id/analyze
  A->>AS: analyzeLead({ leadId, ownerId })
  AS->>DB: findOne({ _id, ownerId, isDeleted: false })
  DB-->>AS: lead (or 404)
  AS->>EN: enrich(lead)
  EN->>DB: cache lookup
  alt cache miss
    EN->>EN: provider call (retry + circuit breaker)
    EN->>DB: cache write
  end
  EN-->>AS: enrichment data
  AS->>P: runAnalysisPipeline(state, deps)
  P->>P: sanitize input (PII, injection)
  P->>R: search(retrievalQuery, topK)
  R->>DB: keyword search over knowledge docs
  R-->>P: chunks + citations
  P->>L: complete({ system, user, jsonSchema })
  L-->>P: parsed analysis + usage
  P->>P: guardrails (schema, confidence, secrets, evidence)
  P->>P: HITL policy evaluation
  P-->>AS: final state
  AS->>DB: withTransaction: lead + ai_analyses + activities
  DB-->>AS: committed
  AS-->>A: verdict + guardrails + outcome
  A-->>C: 200 { data }
```

### 3.3 Sequence — human-in-the-loop

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant A as API
  participant AS as AiService
  participant DB as MongoDB

  C->>A: POST /api/leads/:id/analyze
  A->>AS: analyzeLead(...)
  AS->>DB: withTransaction: analysis (status=pending_approval)
  AS-->>C: 200 { outcome: "pending_approval", requiresApproval: true }
  Note over AS,DB: The lead is NOT updated. A high-impact verdict waits for a human.

  C->>A: GET /api/ai/approvals
  A->>DB: find({ ownerId, status: pending_approval })
  DB-->>C: 200 { data: [...], meta: { count } }

  C->>A: POST /api/ai/analyses/:id/decision { action, finalCategory?, note? }
  A->>AS: resolveApproval({ analysisId, reviewerId, action, ... })
  AS->>DB: findOne({ _id: analysisId, ownerId: reviewerId })
  Note right of AS: Scoped by owner — a different user gets 404, not someone else's verdict.
  AS->>DB: withTransaction: apply verdict + mark analysis decided + activity
  DB-->>AS: committed
  AS-->>C: 200 { data: { outcome, applied, category } }
```

### 3.4 Failure handling

The pipeline **never throws for an expected failure**. It represents the outcome in the state:

| Failure | `state.outcome` | Effect |
| --- | --- | --- |
| Provider call failed / timed out | `failed` | Analysis recorded as failed; the lead is untouched. |
| Output failed schema validation | `rejected` | Nothing applied; a human reviews. |
| Confidence below the floor | `rejected` | Nothing applied; a human reviews. |
| Guardrail violation | `pending_approval` | Queued for a human. |
| Enrichment failed | `pending_approval` | Flagged `unenriched`; the verdict is still computed from the raw message. |

---

## 4. Cross-cutting concerns

### 4.1 Transactions

`withTransaction` wraps the AI path so the lead update, the analysis record and the activity
entries commit together:

```ts
await withTransaction(async (session) => {
  await Lead.updateOne({ _id: leadId }, { $set: { category, confidence, summary, ... } }, { session });
  await AiAnalysis.create([analysisDoc], { session });
  await Activity.create([activityDoc], { session });
});
```

MongoDB multi-document transactions require a **replica set**. `withTransaction` detects a
standalone server and falls back to sequential writes, logging a warning — the API keeps
serving, with weaker atomicity. Atlas is a replica set by default.

### 4.2 Rate limiting

Four limiters, each with its own budget: global, auth, AI and enrichment. Keys are
`u:<userId>` when authenticated and `ip:<address>` otherwise, so one account cannot consume a
shared NAT range's quota.

With `REDIS_URL` set, each limiter gets its **own** `RedisStore` instance with a unique key
prefix — `express-rate-limit` rejects a shared store outright. If Redis is unreachable, the
`sendCommand` wrapper resolves to `0` rather than throwing, so a Redis outage relaxes the limit
instead of failing every request.

### 4.3 Caching

`getCacheStore()` returns a `RedisCacheStore` when Redis answers a `PING`, and an in-memory
`MemoryCacheStore` otherwise. The health check uses a dedicated `PING` rather than a `GET`,
because `GET` swallows connection errors and returns `null` — which would look like a healthy
cache that silently fails on every subsequent write.

### 4.4 Logging and metrics

`pino-http` logs one line per request with the correlation id. `prom-client` records request
count and duration labelled by method, route and status code. Health and metrics routes are
excluded from request logging to avoid noise.

### 4.5 Graceful shutdown

`SIGTERM` / `SIGINT` stop accepting connections, drain in-flight requests, close the MongoDB
connection and the cache, then exit. A 10-second watchdog force-exits if a connection will not
drain.

---

## 5. Deployment topology

```
                    ┌──────────────┐
   Users ──────────▶│  CDN / SPA   │
                    └──────┬───────┘
                           │ HTTPS
                    ┌──────▼───────┐
                    │  Load        │
                    │  Balancer    │
                    └──┬────────┬──┘
              ┌────────┘        └────────┐
       ┌──────▼──────┐              ┌──────▼──────┐
       │  API #1     │              │  API #2     │
       └──────┬──────┘              └──────┬──────┘
              │                             │
       ┌──────▼─────────────────────────────▼──────┐
       │  MongoDB replica set (primary + secondaries)│
       └────────────────────────────────────────────┘
              │
       ┌──────▼──────┐
       │  Redis       │  shared cache + rate-limit counters
       └─────────────┘
```

Both API instances are stateless: JWT carries the session, the database and Redis carry
everything else. The only stateful component is MongoDB, and it is a replica set so that
failover and transactions both work.

**Scaling the AI path.** Analysis is synchronous and the LLM call dominates the latency. The
first scaling step is to move analysis onto a queue (BullMQ) and return `202 Accepted` with an
analysis id, letting the client poll or subscribe. The pipeline is already shaped for this:
the state machine is a pure function of its input, and the persistence step is a single
transaction.
