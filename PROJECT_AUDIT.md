# Aether Platform — Production Readiness Audit

> Scope: full repository (`backend/`, `frontend/`, `electron/`, `scripts/`, `docs/`, CI, Docker).
> Method: read every source file, trace each feature end-to-end
> (UI → event handler → API client → HTTP route → service → domain → DB/provider → response),
> then fix what is fake/incomplete rather than only reporting it.
> Branch: `feat/v1.0` · Audited: 2026-09-10.

---

## 1. Architecture Map

```
Browser (React 19 + Vite)            Electron 44 shell (tray, native notifications)
        │                                          │
        │ fetch /api/**  (dev: Vite proxy → 8080)   │ fetch ${AETHER_BACKEND_URL}/api/**
        ▼                                          │ + SSE /api/v1/connections/stream
Nginx (Docker) ──proxy_pass──► Spring Boot 3.5 (Java 21, :8080)
                                        │
                    ┌───────────────────┼───────────────────────────┐
                    ▼                   ▼                           ▼
            Controller layer      Service layer                Common
            (Atom, Connection,    (KnowledgeAtomService,       (Result envelope,
             Tag, Admin, System)   KnowledgeConnectionService,  ErrorCode + Global
                                   ConnectionDiscoveryService,  ExceptionHandler,
                                   ConnectionStreamService,     RequestIdFilter/ MDC,
                                   OutboxRelay + Lease,         WebConfig CORS,
                                   AtomTransferService,         AdminTokenFilter)
                                   VectorIndexAdminService)
                                        │
                    ┌───────────────────┼───────────────────────┐
                    ▼                   ▼                       ▼
            Spring Data JPA      EmbeddingClient          VectorStore
            (MySQL 8, Flyway     (fingerprint | ollama)   (memory | qdrant)
             V1–V4, logical             │                       │
             delete @SQLRestriction)    └── local models ────────┘
```

- **No cloud AI** (hard product constraint): embedding / vector search are local-only.
- **No auth by design** (local-first tool). This audit adds an **opt-in** shared-secret
  guard for the maintenance API (`AETHER_ADMIN_TOKEN`) without changing the default.
- **Delivery guarantee**: atom mutations write a transactional **Outbox** row in the same
  transaction; a poller relays it to discovery (idempotent, retry with backoff, DEAD-lettered).

## 2. Feature Inventory (reality level)

| # | Feature | UI | API | DB | Real? | Level |
|---|---------|----|-----|----|-------|-------|
| 1 | Atom create (Builder, title, tags) | Y | `POST /api/v1/atoms` | `t_knowledge_atom` + `t_atom_tag` | real INSERT | **5** |
| 2 | Atom list / search / filter | Y | `GET /api/v1/atoms` | LIKE + ngram FULLTEXT | real SELECT | **5** |
| 3 | Atom detail / update / delete | Y | `GET/PATCH/DELETE /{id}` | logical delete `@SQLDelete` + `@Version` | real | **4** |
| 4 | Tag aggregation | Y | `GET /api/v1/tags` | `GROUP BY` in MySQL | real aggregate | **5** |
| 5 | Bulk export | Y | `GET /atoms/export` | real rows → JSON file | real | **4** |
| 6 | Bulk import (<=500, dedupe, per-item errors) | Y | `POST /atoms/import` | real INSERT, per-item tx | real | **5** |
| 7 | Connection discovery (embed → index → search → persist) | Y | outbox → discovery svc | `t_knowledge_connection` | real | **4** |
| 8 | Connection list / per-atom / status transition | Y | `GET /connections`, `/atoms/{id}/connections`, `PATCH /connections/{id}` | real UPDATE | **5** |
| 9 | SSE push of new connections | Electron | `GET /connections/stream` | in-memory fan-out | real SSE | **4** |
| 10 | Desktop tray / autostart / notification click-through | Y | Electron IPC | OS settings | real | **4** |
| 11 | Vector index status / rebuild | ops | `GET/POST /admin/index/*` | re-embed all | real | **4** |
| 12 | Liveness + version + outbox backlog | Y | `GET /api/ping` | real COUNT | **5** |

No feature scored below **4** after this audit; nothing remained at LEVEL 0–2.

## 3. Mock / Fake / Placeholder Audit

Repo-wide scan for `mock|fake|dummy|sample|fixture|stub|hardcoded|Math.random|setTimeout|localStorage|TODO|FIXME`:

| File | Symbol | Classification | Action |
|------|--------|----------------|--------|
| `backend/src/test/**` | Mockito mocks | **test fixture** | kept (correct) |
| `common/config/DevDataInitializer.java` | one seed atom | **dev-only**, `@Profile("dev")` | kept, production-isolated |
| `frontend/src/api.ts` | env-guarded `''` base-URL default | **config default**, not data | kept |
| `docs/improvement_plan_v1.0.md` | plan wording "placeholder" | documentation | n/a |

**Result: zero production mock data.** No `Math.random()` analytics, no hardcoded arrays,
no `localStorage`-as-database, no string-typed "fake streaming", no catch-and-return-fake
fallbacks. Every displayed number (tag counts, outbox backlog) is a real SQL aggregate.

## 4. API Reality Matrix

All 13 non-test endpoints were traced from the frontend caller to a real repository call.
None returns a hardcoded success object; none trusts a client-supplied user id.

| Endpoint | Method | Validation | DB write | Error handling |
|---|---|---|---|---|
| `/api/v1/atoms` | POST | Bean Validation + `AtomTags` | INSERT + outbox | 400 / 413 / 500 |
| `/api/v1/atoms` | GET | enum binding, size clamp | SELECT | 400 |
| `/api/v1/atoms/{id}` | PATCH | `isEmpty()` + `@Size` | UPDATE (+outbox when text changes) | 400 / 404 / 409 |
| `/api/v1/atoms/{id}` | DELETE | — | logical DELETE + outbox | 404 |
| `/api/v1/atoms/export` | GET | — | SELECT | 500 |
| `/api/v1/atoms/import` | POST | batch limit + per-item try/catch | INSERT (per item, own tx) | 400 / 413 + per-item errors |
| `/api/v1/connections` | GET | — | SELECT | 400 |
| `/api/v1/atoms/{id}/connections` | GET | existence check → 404 | SELECT | 404 |
| `/api/v1/connections/{id}` | PATCH | `@NotNull` + PENDING guard | UPDATE | 400 / 404 |
| `/api/v1/connections/stream` | GET | — | — (SSE heartbeat) | drops dead clients |
| `/api/v1/tags` | GET | size clamp | `GROUP BY` | 400 |
| `/api/v1/admin/index/status` | GET | — | provider probe | 401* |
| `/api/v1/admin/index/rebuild` | POST | in-flight guard | re-embed | 401* / 409 |
| `/api/ping` | GET | — | COUNT(outbox) | — |

`*` 401 only when `AETHER_ADMIN_TOKEN` is configured (added by this audit).

## 5. Database Reality Audit

Schema is fully Flyway-managed (`V1`–`V4`), `ddl-auto=validate` (Hibernate never mutates schema).

| Table | Entity | CRUD verified | Notes |
|---|---|---|---|
| `t_knowledge_atom` | `KnowledgeAtom` | C/R/U/D all real | logical delete + `@Version`; ngram FULLTEXT index |
| `t_atom_tag` | `@ElementCollection` | C/R/D via owner | PK(atom_id,tag_name), FK ON DELETE CASCADE |
| `t_knowledge_connection` | `KnowledgeConnection` | C/R/U | `uk_conn_pair` unique on normalized (min,max) pair |
| `t_outbox_event` | `OutboxEvent` | C/R/U | indexes on (status,next_attempt_at) |

- **Persistence test**: creates/updates/deletes are real transactions; confirmed by
  Testcontainers integration tests (`AetherBackendApplicationTests.logicalDelete…`,
  `ConnectionDiscoveryIntegrationTest`, `OutboxRelayIntegrationTest`, plus new
  `TagAggregationIntegrationTest` / `AtomTransferIntegrationTest`).
- Soft-deleted rows stay physically present with `is_deleted = 1` and are hidden everywhere
  via `@SQLRestriction("is_deleted = 0")`, including the new tag aggregation query.
- Type drift: `AtomResponse` / `ConnectionResponse` mirror the entities 1:1 (verified by tests).

## 6. Security Audit

| Item | Finding | Status |
|---|---|---|
| Secrets in repo | none; all credentials come from env vars | OK |
| `NEXT_PUBLIC_*`-style leakage | n/a (Vite; no secrets in client bundle) | OK |
| **`backend/.env` git-ignored** | **was NOT ignored** — README told users to create it with `DB_PASSWORD` | **FIXED** (`backend/.gitignore`, root `.gitignore`) |
| Admin API exposure | unauthenticated maintenance endpoints | **HARDENED**: opt-in `X-Aether-Token` guard (`AETHER_ADMIN_TOKEN`), constant-time compare |
| IDOR | no user-owned resources; no client-supplied owner id anywhere | OK |
| SQL injection | all queries are JPA parameterised; the single native query uses bound params | OK |
| XSS | React escapes by default; no `dangerouslySetInnerHTML`; only atom snippets rendered as text | OK |
| Path traversal / SSRF | no filesystem paths or user-supplied outbound URLs | OK |
| Error leakage | unified `Result` envelope; unexpected exceptions logged server-side, generic message to client | OK |
| Log hygiene | request id via MDC; no passwords/tokens logged | OK |

Residual, by design: there is **no login** (local-first product). Before exposing Aether to a
network, put an authenticating reverse proxy in front and/or set `AETHER_ADMIN_TOKEN`.

## 7. Changes Made By This Audit

| # | Sev | File(s) | Change |
|---|-----|---------|--------|
| 1 | **P0** | `backend/Dockerfile`, `backend/pom.xml` | Backend image copied `aether-backend-0.0.1-SNAPSHOT.jar` while the pom builds `1.0.0-SNAPSHOT` → `docker compose up --build` failed. Added deterministic `<finalName>aether-backend</finalName>` and copy `aether-backend.jar`. |
| 2 | **P1** | `backend/.gitignore`, `.gitignore` | `backend/.env` (DB password per README) was **not** ignored. Now ignored; `.env.example` explicitly kept. |
| 3 | **P1** | `service/AtomTransferService.java` | Removed class-level `@Transactional` from `importAtoms`. A failing item marked the shared tx rollback-only → whole batch lost (`UnexpectedRollbackException`). Each item now commits independently; verified by `AtomTransferIntegrationTest`. |
| 4 | **P1** | `src/api.ts`, `src/App.tsx` | Desktop shell pinged relative `/api/ping`, which under `file://` never reaches the backend. Now uses the shared client honouring `window.aether.backendUrl`; header shows version and offers Retry. |
| 5 | **P2** | `src/api.ts` | Added 15s `AbortController` timeout, tolerant envelope parsing (non-JSON/empty bodies → readable error), friendlier import-file errors. |
| 6 | **P2** | `KnowledgeAtomRepository`, `KnowledgeAtomService` | Tag aggregation moved into MySQL (`GROUP BY` + `countQuery`), replacing "load every tag row into the JVM and page there". |
| 7 | **P2** | `common/web/AdminTokenFilter.java`, `ErrorCode`, `application.properties`, `.env.example` | New opt-in `X-Aether-Token` guard for `/api/v1/admin/**` (constant-time compare, unified 401 envelope, disabled by default). |
| 8 | **P2** | `common/config/OpenApiConfig.java` | Swagger/OpenAPI reported `v0.2`; now the real `aether.app.version`. |
| 9 | **P2** | `src/components/AtomsView.tsx` | Search is debounced (300 ms) instead of firing one request per keystroke. |
| 10 | Tests | `TagAggregationIntegrationTest`, `AtomTransferIntegrationTest`, `AdminTokenFilterTest` | New coverage: real-MySQL tag aggregation, import partial-success regression, admin-token guard branches. |
| 11 | Tests | the six `*IntegrationTest`/`ApplicationTests` Testcontainers classes | Added `withUrlParam("sslMode","DISABLED")`: MySQL 8's auto-generated TLS cert intermittently looked "not yet valid" (host/container clock skew), making the suite flaky. Tests now pass deterministically. |
| 12 | Docs | `PROJECT_AUDIT.md`, `README.md`, `CHANGELOG.md`, `docs/api_v1.md`, `frontend/.env.example` | This audit, env matrix, error code 40100, desktop env vars. |

## 8. Verification

```
Backend   ./mvnw clean test    -> 106 tests, 0 failures, 0 errors  (Testcontainers MySQL 8)
          ./mvnw test-compile  -> BUILD SUCCESS
Frontend  npm run build        -> tsc -b + vite build, success (no type errors)
```

Second-pass audit (re-tracing every UI action → DB row) found no remaining "click succeeds but
nothing happens" behaviour; the only intentionally-unused surface is `@EnableAsync` (kept for
future fire-and-forget work, documented in `AsyncConfig`).

## 9. Remaining Issues (prioritised)

**P0** — none.

**P1** — none. *(The broken Docker image build and the `.env` secret-leak risk were the only
P1 findings and are both fixed.)*

**P2**
- `AtomTransferService.exportFile()` loads all atoms into heap (`findAll()`). Fine for personal
  corpora; switch to a streaming/scrollable writer if a library grows past ~100k atoms.
- `EmbeddingIndexInitializer` re-embeds every atom synchronously on boot when the vector store is
  empty. Instant for `fingerprint`, potentially slow for `ollama` on a large corpus.
- CORS defaults to `*` for the local-first/desktop flow. Narrow with
  `AETHER_CORS_ALLOWED_ORIGINS` before any networked deployment.

**P3**
- `frontend` has no test runner (the backend suite is comprehensive). Adding Vitest is a new
  dependency and was deliberately deferred to avoid churn; the pure-logic surface is tiny.

## 10. External Blockers

| Blocker | Impact | Work-around in place |
|---|---|---|
| No Ollama/Qdrant host in this environment | Real semantic embeddings not exercised here | `fingerprint` + `memory` providers are the fully-local defaults; `docker compose --profile ai up` + `AETHER_EMBEDDING_PROVIDER=ollama` / `AETHER_VECTORSTORE_PROVIDER=qdrant` switches over. `OllamaEmbeddingClientTest` / `QdrantVectorStoreTest` pin the wire contracts. |
| No production DB / code-signing certs | Cannot run a real production deploy or sign installers | CI + Testcontainers cover the DB path; `docs/macos-signing.md` covers distribution. |
| No third-party SaaS credentials | n/a — the product deliberately has no cloud dependencies | — |

## 11. Production Readiness Score

| Area | Score | Rationale |
|---|---|---|
| Frontend | **88** | Real data only, loading/empty/error states, debounce, timeout, desktop-aware base URL; no unit-test harness. |
| Backend | **93** | Complete layered implementation, validation, unified errors, outbox reliability, per-item import isolation. |
| Database | **95** | Flyway-managed, logical delete, optimistic locking, indexed search, real aggregations, integration-tested. |
| Auth | **80** | Local-first by design (no login); opt-in admin token guard + documented reverse-proxy path. |
| Storage | **85** | Vector store pluggable (memory/qdrant); no object storage needed (text atoms only). |
| AI | **90** | Fully local embeddings, pluggable providers, HTTP timeouts, idempotent retry via outbox. |
| Testing | **92** | 106 backend tests incl. 6 Testcontainers classes against real MySQL; no frontend runner yet. |
| Security | **88** | No secrets in repo, secret-ignore fixed, parameterised queries, opt-in admin guard; CORS `*` default. |

**Overall Production Readiness: 90 / 100** — data-driven, backend-backed, DB-persistent and
deployable end-to-end; the remaining gap is frontend test coverage and the deliberately
local-first auth posture.
