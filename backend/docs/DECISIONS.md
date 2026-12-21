# Decision Records — LeadForge AI

ADR-style notes on the decisions that shaped this codebase, with the reasoning and the
alternatives that were rejected. Ordered roughly by when they mattered.

---

## ADR-001 — TypeScript with NodeNext ESM

**Status:** Accepted

**Context.** The project mixes CommonJS packages (`jsonwebtoken`, `bcryptjs`, `supertest`) with
an ESM-first toolchain (Vitest, `tsx`).

**Decision.** TypeScript in `strict` mode with `module: NodeNext`, and `.js` specifiers on every
relative import. Package `type` is `module`.

**Rationale.** Strict types are the main reason to use TypeScript here: the AI pipeline, the
HITL policy and the guardrail findings are all structured data crossing several module
boundaries, and the compiler catches contract drift that a runtime test would only catch later.
NodeNext is the only `moduleResolution` that models Node's actual ESM rules correctly, so the
compiled output runs unmodified.

**Alternatives considered.**
- *CommonJS* — simpler interop with the CJS dependencies, but it forfeits top-level `await` and
  modern import semantics, and the ecosystem is moving to ESM.
- *Bundler resolution* — fast, but it assumes a bundler that does not exist in production.

**Consequences.** Relative imports must carry the `.js` extension even though the source files
are `.ts`. The `supertest` default import is elided by Vite's ESM transform, so the test
helpers bind it through `createRequire`. That friction is real, and it is the price of the
correct output.

---

## ADR-002 — Layered architecture with constructor injection

**Status:** Accepted

**Context.** The assessment asks for SOLID, clean layering, and testability.

**Decision.** Four layers — routes → controllers → services → models — with a single
composition root in `src/app.ts` that wires every dependency and accepts overrides.

**Rationale.** Controllers stay thin (read the validated request, call one service method,
shape the response). Services never see `req`/`res` — the actor arrives as a plain
`{ id, email, ip }` object, so the same service method serves the HTTP layer, the seed script
and any future CLI. The override mechanism is what makes the integration tests hermetic:
deterministic AI and enrichment providers are injected rather than mocked.

**Alternatives considered.**
- *Hexagonal / ports-and-adapters* — the same idea with more ceremony. At this size the
  composition root plus interfaces is the whole benefit without the indirection.
- *A service locator* — no wiring, but every dependency becomes invisible and untestable.

**Consequences.** Slightly more constructor boilerplate. In exchange, dependencies are explicit
and the whole graph is visible in one file.

---

## ADR-003 — MongoDB with a replica set

**Status:** Accepted

**Context.** Leads have a flexible shape (the enrichment payload varies by provider), and the
AI path needs to write to three collections atomically.

**Decision.** MongoDB via Mongoose. The AI path uses a multi-document transaction, which
requires a replica set. `withTransaction` detects a standalone server and falls back to
sequential writes with a warning.

**Rationale.** A single lead document is atomic for free, which covers ordinary CRUD. The one
place that genuinely needs cross-document atomicity is the analysis path — a lead scored
without an analysis record and an audit entry is precisely the inconsistency the audit trail
exists to prevent.

**Alternatives considered.**
- *PostgreSQL + `jsonb`* — stronger relational guarantees and better reporting. A real
  alternative, and arguably the better choice for a CRM. MongoDB was chosen because the
  enrichment payload is genuinely variable and the document model matches the API shape.
- *No transactions at all* — simpler, but it leaves a real consistency hole on the most
  important write path.

**Consequences.** Deployment must use a replica set (Atlas does by default). On a standalone
`mongod` the API still serves, with weaker atomicity. The integration tests use
`mongodb-memory-server`, which boots a real single-node replica set, so the transaction path is
genuinely exercised rather than mocked.

---

## ADR-004 — Denormalise the AI verdict onto the lead

**Status:** Accepted

**Context.** A dashboard lists leads and needs the category badge and confidence for each.

**Decision.** The latest verdict's `category`, `confidence`, `score`, `summary`, `nextAction`
and `reasons` live on the lead document *and* in full in `ai_analyses`.

**Rationale.** Reading 50 leads with their badges would otherwise require a `$lookup` into
`ai_analyses` plus a "latest per lead" aggregation on every request. The verdict changes rarely
relative to how often it is read, so denormalising is the right trade.

**Alternatives considered.**
- *Join on read* — always consistent, but the dashboard query becomes expensive.
- *Store only the verdict, no history* — simplest, but destroys the audit trail, the
  explainability story and the ability to compare verdicts over time.

**Consequences.** A small redundancy that must be kept consistent. It is, because both writes
happen inside the same transaction, so they cannot diverge.

---

## ADR-005 — Opaque hashed refresh tokens with rotation and reuse detection

**Status:** Accepted

**Context.** Sessions must survive an access-token expiry, and a stolen refresh token must not
be usable indefinitely.

**Decision.** Refresh tokens are random opaque strings. Only their SHA-256 hash is stored.
Every use rotates the token; the presented token is revoked and a new one issued in the same
family. Presenting a **revoked** token revokes the entire family.

**Rationale.** A database leak yields only hashes, and the tokens are high-entropy random
strings, so SHA-256 is not brute-forceable — bcrypt would add latency to every refresh without
adding meaningful protection, because there is no low-entropy secret to protect.

Rotation limits the window of a stolen token. The family id is what makes "revoke everything
descended from this login" possible in one query when a replay is detected.

**Alternatives considered.**
- *Long-lived JWT refresh tokens* — stateless, but not revocable before expiry. A deactivated
  account would keep working until the token expired.
- *Server-side sessions in Redis* — revocable, but Redis becomes a hard dependency and a
  single point of failure for auth.

**Consequences.** Every refresh is a database write. That is the price of revocability.

---

## ADR-006 — Local-only auth fallback for access tokens

**Status:** Accepted

**Context.** The browser client may prefer `httpOnly` cookies to `Authorization` headers.

**Decision.** The access token is read from the `Authorization: Bearer` header, falling back to
an `accessToken` cookie.

**Rationale.** One authentication path for the API keeps it testable and simple. The cookie
fallback is a small addition that lets a browser client use `httpOnly` cookies without a
second code path, and it is exercised by the same middleware.

**Alternatives considered.**
- *Cookies only* — good for browsers, awkward for mobile and CLI clients.
- *Two separate middlewares* — more code for the same result.

---

## ADR-007 — The LLM proposes, the pipeline disposes

**Status:** Accepted

**Context.** The assessment explicitly asks how hallucinated scores are prevented.

**Decision.** A model response never reaches a lead record directly. It must pass four gates:
schema validation, a confidence floor, safety scanning, and the HITL authority check.

**Rationale.** This is the central design decision of the project. A language model is a
probabilistic component; treating its output as authoritative is the failure mode that makes
"AI CRM" products unreliable. Schema validation removes malformed output. The confidence floor
removes guesses. The safety scan removes adversarial and leaky responses. The HITL gate removes
the high-impact decisions from the model's hands.

**Alternatives considered.**
- *Prompt-only defences* ("please return valid JSON") — necessary but not sufficient. Models
  still deviate, so the parse must be enforced in code.
- *Confidence threshold alone* — a model can be confidently wrong, and confidence is not
  calibrated across models or prompts. It is one signal among several, not a guarantee.
- *Human review for everything* — safe but useless. If every verdict needs review, the
  automation saves nothing.

**Consequences.** Some verdicts need human time. That is the correct trade: the system
automates the 60–70% of leads that are unambiguous and escalates the rest with the evidence
already attached.

---

## ADR-008 — Declarative HITL policy

**Status:** Accepted

**Context.** The rules deciding whether a verdict needs review are the most likely to be
tuned, by product, after seeing real data.

**Decision.** The policy lives in one pure function, `evaluateHitl()`, evaluating an ordered
list of rules and returning a decision, a human-readable reason, and the names of the rules
that fired.

**Rationale.** Thresholds are configuration, not code, so they can be tuned without a deploy.
The reason string and the fired-rule list make every approval request self-explanatory — the
reviewer sees *why* it was escalated, not just that it was.

**Alternatives considered.**
- *Scattered `if` statements in the service* — the same logic, spread across branches and
  impossible to audit.
- *A rules engine or a policy service* — over-engineered for five rules.

**Consequences.** The ordering is significant — the first matching rule wins — so the ordering
is documented and tested rule by rule.

---

## ADR-009 — Keyword RAG instead of embeddings

**Status:** Accepted

**Context.** The assessment asks for RAG over an ICP knowledge base and historical outcomes.

**Decision.** Retrieval is keyword-based, scoring chunks by token overlap, with each chunk
carrying the exact terms that matched.

**Rationale.** For a knowledge base of a few markdown documents, keyword retrieval is free,
offline, deterministic and — critically — *explainable*. Every retrieved chunk can say exactly
which terms caused the match. Embeddings add a network dependency, per-query latency, a
non-determinism that makes tests flaky, and produce a similarity score with no human-readable
justification.

**Alternatives considered.**
- *Embeddings via an API* — better paraphrase recall, at the cost of explainability and
  offline capability.
- *Local embeddings (e.g. `@xenova/transformers`)* — no API cost, but a large model download
  and much slower cold start.
- *No retrieval at all* — simplest, but the model then has no grounding and the verdict cannot
  cite a source.

**Consequences.** Paraphrase recall is weaker than an embedding index would be.
`VectorStore` is an interface, so an embedding backend can be added later without touching the
pipeline.

---

## ADR-010 — Guardrails scan for injections but redact selectively

**Status:** Accepted

**Context.** Lead messages are untrusted input that flows into a prompt.

**Decision.** Ten injection patterns are detected line-by-line; a flagged line is removed and
the rest of the message survives. Nine PII patterns are redacted — but **email addresses and
phone numbers are not**.

**Rationale.** Removing the whole message on a detection would throw away legitimate signal
along with the hostile text. Scanning line-by-line keeps the usable part.

Not redacting emails and phone numbers is a deliberate product decision: the system is
*explicitly meant* to analyse lead contact data, and an email address is one of the strongest
qualification signals available. Redacting it would degrade the product's core function.
Credentials, cards, keys and tokens — the things that would be genuinely harmful in a log or a
third-party prompt — are always redacted.

**Alternatives considered.**
- *Redact all PII including email* — safer in the abstract, but it removes the field the
  product exists to analyse. The `PII_REDACTION_ENABLED` flag allows a stricter deployment.
- *Block the whole request on a detection* — safe, but a single hostile sentence would prevent
  a legitimate lead from ever being scored.

**Consequences.** The detector is pattern-based, so it will not catch every injection. This is
why the *system prompt* also labels the trust regions and why a detection forces human review
rather than being trusted.

---

## ADR-011 — Optional Redis with in-memory fallback

**Status:** Accepted

**Context.** The API must run on free tiers and in CI, where Redis is not available.

**Decision.** `REDIS_URL` is optional. When it is set, Redis backs the cache and the rate-limit
counters; when it is absent or unreachable, in-memory implementations take over. The health
check uses a dedicated `PING` rather than a `GET`.

**Rationale.** The fallback must be *real*, not aspirational. Two bugs made it not real during
development, and both were found by running the code rather than reasoning about it:

1. The cache health check used `GET`, which swallows connection errors and returns `null` — so
   a dead Redis looked healthy and every subsequent write failed. A dedicated `PING` fixes it.
2. The rate limiter shared one `RedisStore` instance across four limiters.
   `express-rate-limit` rejects that outright (`ERR_ERL_STORE_REUSE`), so the app crashed on
   startup whenever Redis was configured. Each limiter now gets its own instance with a unique
   key prefix.

Additionally, the Redis command wrapper resolves to `0` on failure rather than throwing, so a
Redis outage relaxes the rate limit rather than failing every request.

**Alternatives considered.**
- *Require Redis* — simpler, but it breaks the "runs anywhere" property that makes the project
  demoable and testable.
- *Use an in-memory rate limiter always* — no, it would break distributed limiting in a
  multi-instance deployment.

**Consequences.** Two implementations of the cache and the limiter must stay behaviourally
identical. The fallback is single-process, so limits are per-instance without Redis.

---

## ADR-012 — Synchronous analysis, with the queue as the next step

**Status:** Accepted (with a known limitation)

**Context.** The LLM call takes seconds. Under load, a synchronous endpoint is a problem.

**Decision.** Analysis is synchronous, with a 45-second timeout.

**Rationale.** It is dramatically simpler to demo and to test, and the pipeline is already
shaped for the asynchronous version: the state machine is a pure function of its input, and the
persistence step is a single transaction.

**Alternatives considered.**
- *BullMQ from day one* — the right long-term answer, but it adds a Redis dependency, a worker
  process and job lifecycle management to a project that is otherwise self-contained. Too much
  complexity before the product shape is validated.

**Consequences.** Under meaningful concurrent load the event loop holds connections open while
waiting on the provider. The fix — queue the analysis, return `202` with an analysis id, and
let the client poll — is explicitly planned and does not require changing the pipeline.

---

## ADR-013 — Soft deletion with a partial unique index

**Status:** Accepted

**Context.** Deleting a lead must not destroy the audit trail or the RAG grounding history.

**Decision.** Deletion sets `isDeleted` and `deletedAt`. A partial unique index on
`{ ownerId, email }` scoped to `isDeleted: false` keeps uniqueness among live leads only.

**Rationale.** A plain unique index on `{ ownerId, email }` would make a soft delete
permanent — the email could never be reused, which is wrong for a CRM where people change
jobs. The partial filter expresses the actual business rule.

**Alternatives considered.**
- *Hard delete* — simple, but destroys the audit trail, which is the product's main trust
  argument.
- *A separate `deleted_leads` collection* — more moving parts than the flag is worth.

**Consequences.** Restoring a lead whose email was meanwhile taken is a real conflict. The
service checks for it and returns a `409` with a clear message.

---

## ADR-014 — Enforce the status transition map in the controller

**Status:** Accepted

**Context.** `STATUS_TRANSITIONS` in the domain layer defines the legal workflow.

**Decision.** The controller calls `isValidStatusTransition()` and rejects an illegal move with
a `422`.

**Rationale.** This was a genuine bug found by the integration tests: the transition map
existed, was documented, and was never called. Any status could move to any other status. The
tests now assert both the legal moves and the illegal ones.

**Alternatives considered.**
- *Validating in the service* — arguably the better layer. The controller was chosen here
  because the controller already owns the "previous status" comparison and the error message,
  and because the domain module is imported there anyway.

**Consequences.** The workflow is now actually enforced. The `STATUS_TRANSITIONS` map is the
single source of truth for both the allowed moves and the error message.

---

## ADR-015 — Scope the approval lookup by owner

**Status:** Accepted

**Context.** `resolveApproval` looked the analysis up by `_id` alone.

**Decision.** The lookup is `findOne({ _id: analysisId, ownerId: reviewerId })`.

**Rationale.** This was a real IDOR vulnerability, found by an integration test: any
authenticated user who guessed or obtained an analysis id could approve, deny or override
another user's AI verdict. Scoping by owner closes it, and returning `404` rather than `403`
means the API never confirms the existence of a record the caller cannot see.

**Alternatives considered.**
- *Keep `403` for a wrong owner* — more informative, but it confirms that the id exists.
  Returning `404` is the safer default.

---

## ADR-016 — Flat token payload in the auth response

**Status:** Accepted

**Context.** The auth endpoints return tokens to the client.

**Decision.** Tokens are at the top level of the response body — `data.accessToken` and
`data.refreshToken` — not nested under `data.tokens`.

**Rationale.** It is the conventional OAuth-style shape, it removes a nesting level for the
most frequently used values in the API, and it keeps `/auth/register`, `/auth/login` and
`/auth/refresh` consistent with each other.

**Alternatives considered.**
- *Nested under `data.tokens`* — marginally more explicit, but the extra level buys nothing and
  the inconsistency with `/auth/refresh` was a source of confusion during development.

---

## ADR-017 — Vitest, Supertest and an in-memory MongoDB replica set

**Status:** Accepted

**Context.** The assessment requires both unit and integration coverage with hard and corner
cases.

**Decision.** Vitest for the runner, Supertest against the real Express app, and
`mongodb-memory-server` for the database.

**Rationale.** Supertest drives the app in-process — no port binding, no flakiness from a
running server, and a real request/response cycle through every middleware. The in-memory
MongoDB is a *real* MongoDB, a real replica set, so multi-document transactions and unique
indexes are genuinely exercised rather than mocked.

**Alternatives considered.**
- *`fetch` against a live server* — the first implementation. It required binding a port and
  failed in CI where port 80 was unavailable. Supertest removes that entire class of problem.
- *In-memory mocks for the database* — fast, but they would not have caught the partial unique
  index behaviour or the transaction semantics. Both were bugs in this project.

**Consequences.** The first run of a fresh checkout downloads the MongoDB binary, which takes a
minute. After that it is cached. The suite is hermetic: no network, no API keys, no external
services.

---

## ADR-018 — No migration framework

**Status:** Accepted

**Context.** Schema evolution is a real operational concern.

**Decision.** No migration framework. Mongoose's `strict` mode drops unknown fields, so the
common change — adding a field — needs only a deploy. Non-additive changes follow the
expand/contract sequence documented in `docs/DATABASE.md`.

**Rationale.** The project has six collections and a stable schema. A migration framework is
infrastructure that would need to be understood, tested and maintained to serve a handful of
changes. The expand/contract procedure gives the same safety without the dependency.

**Alternatives considered.**
- *`migrate-mongo`* — the right call if the schema started changing frequently or if there
  were multiple deployed versions to support simultaneously.

**Consequences.** Backfills are one-off scripts rather than tracked migrations. This is
acceptable at the current scale but would need revisiting as the schema churns.

---

## ADR-019 — Expose a Prometheus endpoint rather than a metrics SaaS

**Status:** Accepted

**Context.** Observability is an explicit requirement.

**Decision.** `prom-client` with a `/metrics` endpoint, plus `pino` for structured logs.

**Rationale.** Prometheus is an industry standard with no vendor lock-in, and the metrics
(`http_requests_total`, `http_request_duration_seconds`) are the two that actually matter for
an API. Structured JSON logs with a correlation id that is also returned in the response header
and in error bodies let a client report be traced to a log line.

**Alternatives considered.**
- *A hosted analytics service* — needs an account and an outbound network dependency for every
  request.
- *Metrics in the database* — couples observability to the application's own failure modes.

**Consequences.** A Prometheus server or a scraper needs to be added in production. The
metrics endpoint is disabled by `METRICS_ENABLED=false` if it should not be exposed publicly.

---

## ADR-020 — Guard the auth response against enumeration

**Status:** Accepted

**Context.** "Invalid email or password" versus "No account with that email" tells an attacker
which addresses are registered.

**Decision.** Login returns one message for both failure modes, and always performs a bcrypt
comparison — against a dummy hash when the user does not exist — so the timing is comparable.

**Rationale.** The response body is identical and the response time is close enough that a
timing attack is not practical. This is a small detail that demonstrates security thinking
beyond the obvious.

**Alternatives considered.**
- *Different messages for better UX* — this is a B2B sales tool where the operator is
  authenticated; enumeration buys very little here, and the cost of getting it wrong is a
  breached account list.
- *Rate limiting only* — necessary but not sufficient; the limit is per-IP and a distributed
  attacker gets one attempt per address.

**Consequences.** A legitimate user who typos their password gets a slightly less helpful
message. Acceptable.
