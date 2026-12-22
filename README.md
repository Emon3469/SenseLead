# SenseLead (LeadForge AI)

**Explainable, guarded, human-supervised AI lead management system.**

SenseLead treats an LLM as a **probabilistic component inside a deterministic, auditable pipeline**: every inbound lead is screened for safety and ethics, assessed for data quality, enriched via a resilient third-party provider, grounded with RAG context, scored with a Zod-validated JSON schema, checked for score freshness/decay, and — when risky, sparse, or high-impact — routed to a human reviewer before modifying the CRM.

---

## Quick Assessment Checklist (100-Mark Rubric Alignment)

| Area | Weight | What SenseLead Delivers |
| --- | --- | --- |
| **Third-party integration** | 25 | Hunter.io enrichment behind a provider interface with auth, exponential-backoff retries, circuit breaker, TTL caching, Redis-backed shared cache/rate-limiting (with automatic in-memory fallback), and graceful degradation. |
| **AI integration** | 25 | Multi-provider LLM (`openai`, `anthropic`, `gemini`, `mock`), strict Zod-validated JSON (`Hot` / `Warm` / `Cold`, summary, next action, reasons, BANT signals, risks), explainable RAG grounding, confidence gating, HITL queue, calibration loop, and hardened security + ethical-use guardrails. |
| **Business logic & problem-solving** | 20 | Full Lead CRUD + soft delete/restore, strict status workflow (`422` on illegal transitions), duplicate detection (`409`), tenant-isolated queries (IDOR-safe), score freshness/decay (`fresh`/`aging`/`stale`), and B2B email hygiene (`corporate`, `free_provider`, `role_based`, `disposable`). |
| **Code quality & implementation** | 20 | TypeScript strict mode, layered architecture (HTTP → Controllers → Services → Models), MongoDB transactions with replica-set auto-detection, usable frontend UI (`frontend/`), ESLint, and **431 automated unit & integration tests**. |
| **Documentation & explanation** | 10 | Root README + detailed [backend/README.md](backend/README.md), architecture overview, env var reference, AI-tool disclosure, and known limitations. |

---

## Project Structure

```text
SenseLead/
├── backend/                  # Node.js + Express + TypeScript + MongoDB + Redis API
│   ├── src/
│   │   ├── controllers/      # Thin HTTP handlers (auth, lead, ai, admin)
│   │   ├── infra/            # MongoDB transactions, Redis cache + memory fallback, metrics
│   │   ├── knowledge/        # ICP & qualification markdown docs for RAG grounding
│   │   ├── middleware/       # Auth, RBAC, rate-limiting (Redis/memory), validation, errors
│   │   ├── models/           # Mongoose schemas & indexes
│   │   └── services/
│   │       ├── ai/           # Pipeline, LLM providers, RAG, HITL, evidence, calibration
│   │       │   └── guardrails/  # Normalization, threat scan (SQLi/XSS/jailbreak/image phishing), ethical-use policy
│   │       ├── enrichment/   # Hunter.io + mock provider, HTTP retry, circuit breaker, cache
│   │       └── lead/         # Lead CRUD, data quality + email hygiene, freshness & decay
│   ├── tests/                # 431 unit, adversarial, integration & specialist E2E tests
│   └── README.md             # Deep-dive backend & API reference
└── frontend/                 # Next.js 14 (App Router) + TypeScript + Tailwind + shadcn/ui-style workspace
    ├── src/
    │   ├── app/              # /login, /register, /dashboard, /leads (Kanban), /contacts (Master-Detail), /approvals, /analyses, /calibration, /settings
    │   ├── components/       # UI primitives, deep-navy AppShell, LeadModal, AI/Guardrail/Policy verdict panel
    │   └── lib/              # Typed API client (with auto refresh-token rotation), types, utilities
    ├── vercel.json           # Ready for Vercel deployment
    └── .env.example          # NEXT_PUBLIC_API_URL
render.yaml                   # Ready for Render backend Blueprint deployment
```

---

## Setup & Run Instructions

### Prerequisites
- Node.js **20.11+**
- MongoDB (Atlas or local replica set)
- Redis (optional — falls back automatically to in-memory cache and rate limiting if unreachable)

### 1. Start the Backend API

```bash
cd backend
npm install
cp .env.example .env
```

Edit `backend/.env` and configure:
- `MONGODB_URI`
- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (minimum 32 chars each, must differ)
- Optional: `REDIS_URL`, `ENRICHMENT_PROVIDER=hunter` + `HUNTER_API_KEY`, `AI_PROVIDER=openai|anthropic|gemini` + matching API key

Seed demo users, leads, and the RAG knowledge base, then boot the API:

```bash
npm run seed
npm run dev
```

The API runs at `http://localhost:4000` (health check: `GET http://localhost:4000/api/health`).

### 2. Start the Next.js Frontend UI

```bash
cd frontend
npm install
cp .env.example .env.local
npm run dev
```

Open `http://localhost:3000`, sign in with the seeded demo presets (`Fill Agent` or `Fill Admin`), and explore:
- **Leads Board (`/leads`)**: Salessage-style Kanban board + Table toggle, smart-view filters, drag-and-drop status transitions, CSV export, quick AI analyze, freshness badges.
- **Contacts (`/contacts`)**: Marketprod-style master-detail profile with underlined tabs (`Contact info`, `AI & Guardrails`, `Activity`).
- **HITL Approvals (`/approvals`)**: Approve, Override (`Hot`/`Warm`/`Cold`), or Deny with reviewer notes.
- **AI Analyses (`/analyses`)**: Full audit log of verdicts, policy refusals, latency, and providers.
- **Calibration (`/calibration`)**: Agreement rate, override rate, per-category accuracy, over/under-called tiers, and missing signals.
- **Dashboard (`/dashboard`) & Settings (`/settings`)**: Live pipeline stats, active JWT sessions, revoke-all, and live backend health check.

### 3. Deploy to Vercel (Frontend) & Render (Backend)

- **Backend on Render**: Connect this repo in Render and apply [render.yaml](render.yaml) (Blueprint). Fill in `MONGODB_URI`, `REDIS_URL` (optional), and `CORS_ORIGINS` (your Vercel URL, e.g. `https://senselead.vercel.app`). `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` auto-generate.
- **Frontend on Vercel**: Import the repo with **Root Directory** set to `frontend` ([frontend/vercel.json](frontend/vercel.json) is preconfigured). Set `NEXT_PUBLIC_API_URL` to `https://<your-render-service>.onrender.com/api`.

### 3. Run Tests, Typecheck & Build

```bash
cd backend
npm run typecheck
npm run build
npm test
```

Latest verification: **15/15 test files, 431/431 tests passing** (unit, adversarial guardrail, integration, and specialist RevOps E2E tests).

---

## Environment Variables

See [backend/.env.example](backend/.env.example) for the complete annotated list. Key variables:

| Variable | Purpose | Default |
| --- | --- | --- |
| `MONGODB_URI` | MongoDB connection string | *(required)* |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Auth signing secrets (≥ 32 chars, distinct) | *(required)* |
| `REDIS_URL` | Optional Redis instance for distributed cache & rate limiting | *(in-memory fallback)* |
| `ENRICHMENT_PROVIDER` | `mock` or `hunter` | `mock` |
| `HUNTER_API_KEY` | API key when `ENRICHMENT_PROVIDER=hunter` | *(optional)* |
| `AI_PROVIDER` | `mock`, `openai`, `anthropic`, or `gemini` | `mock` |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | API key for selected AI provider | *(optional)* |
| `AI_CONFIDENCE_FLOOR` | Minimum confidence to auto-apply AI verdict | `0.55` |
| `AI_HOT_APPROVAL_THRESHOLD` | Confident `Hot` threshold routed to HITL | `0.8` |
| `PII_REDACTION_ENABLED` | Redact sensitive credentials/tokens before LLM calls | `true` |

> **Security note:** Never commit `.env` files or API keys. `.gitignore` excludes `.env` and `.env.*` (except `.env.example`).

---

## Architecture & Key Technical Decisions

### 1. Third-Party Integration (Resilient Enrichment)
External firmographic lookups (`Hunter.io` behind `EnrichmentProvider`) use:
- Explicit timeouts, exponential-backoff retries with jitter, and a **circuit breaker**
- Persistent & distributed **TTL caching** (Redis with automatic in-memory fallback)
- **Graceful degradation** — a third-party outage never crashes or blocks lead creation or scoring; `dataQuality.enrichmentDegraded` explicitly informs the reviewer.

### 2. AI Pipeline & Guardrails (Defense in Depth)
```text
Unauthenticated/Untrusted Lead Input (all fields)
  → 1. Input PII redaction & prompt-injection stripping
  → 2. Normalized threat scan (Unicode, zero-width, Cyrillic homographs,
       fullwidth, Base64/hex, percent-encoding, leetspeak, typoglycemia)
       • Prompt injection & jailbreak defense
       • SQLi & NoSQLi defense
       • XSS / markup abuse defense
       • Image phishing & tracking beacon defense (HTML/Markdown/SVG/CSS/punycode/MFA/QR)
  → 3. Ethical-use policy engine (separate from security)
       • GDPR erasure/access/opt-out/consent withdrawal (PRIVACY-01..04)
       • Minor/child data protection (PRIVACY-05)
       • Fairness & anti-discrimination (FAIR-01..04)
       • Score manipulation & competitor suppression (MANIP-01..03)
       • Illegal scraping/phishing/harassment refusal (SAFETY-02)
  → 4. Data quality & email hygiene gate (sparse "Hi" leads → human review, never fake Cold)
  → 5. RAG retrieval over ICP markdown docs
  → 6. Trust-boundary-neutralized prompt → Zod-validated structured JSON
  → 7. Output secret-leak scan + evidence provenance (`statedRatio` vs `enrichedRatio`)
  → 8. HITL approval gate + MongoDB transactional persistence + audit trail
```

### 3. Why SenseLead Solves Real-Life RevOps Problems
- **Honest uncertainty over fake confidence:** Sparse leads are routed to human review with missing-field guidance instead of silently graded `Cold`.
- **Ethics separated from security:** A GDPR erasure request is not an attack — it is refused with an auditable clause (`PRIVACY-01`) so sales never emails someone asking to be forgotten.
- **Score freshness & decay:** Old `Hot` scores age (`fresh` → `aging` → `stale`) and expose a `decayedScore` and `needsReanalysis` flag in `GET /api/leads`.
- **Closed-loop calibration:** Every human approve/edit/deny feeds `GET /api/ai/calibration` to measure model agreement and surface drift.

---

## AI Tools Used & How

AI-assisted development tools were used during implementation and review to:
- Scaffold boilerplate modules, DTO schemas, and unit/integration test cases.
- Brainstorm adversarial red-team test vectors (jailbreaks, Unicode homographs, SQLi/NoSQLi bypasses, image phishing beacons, ethical edge cases).
- Review architecture, catch edge cases (e.g., `RedisCacheStore` `lazyConnect` handshake, timeline IDOR tenant isolation, unclosed SQL tautologies, obfuscated line stripping), and tighten TypeScript types.

All code was reviewed, verified by automated tests (`431/431` passing), typechecked, built, and validated against live Redis Cloud connectivity.

---

## Known Limitations

- `AI_PROVIDER=mock` and `ENRICHMENT_PROVIDER=mock` are enabled by default in `.env.example` so reviewers can run the full workflow locally without paid API keys; switch them to live providers (`openai`/`anthropic`/`gemini` and `hunter`) with valid keys for production use.
- The frontend (`frontend/`) is built with Next.js 14 (App Router), TypeScript, Tailwind CSS, and accessible shadcn/ui-style primitives. All 10 routes compile statically with zero errors and connect synchronously to the backend API with automatic refresh-token rotation.
- Keyword-based RAG retrieval ships with local markdown ICP docs; scaling to thousands of documents would benefit from vector embeddings.
- Guardrails are deterministic and rule/normalization-based for speed, auditability, and zero external latency; pairing them with a dedicated classifier model would further increase recall on novel phrasing in production.
