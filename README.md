# Multi-Agent Onboarding Case Reviewer

Full-stack TypeScript app that reviews a **synthetic** banking onboarding case with specialised agents, a supervisor, and two autonomy modes.

## Setup

1. Start MySQL and create the database:

```sql
CREATE DATABASE onboarding;
```

2. Load the schema:

```bash
mysql -u root -p onboarding < db/schema.sql
```

If the `mysql` client is not on your PATH, start the API once; it creates the `cases` table if needed. `runs` and `decisions` still need to exist, or you can apply `db/schema.sql` through any MySQL client.

3. Backend:

```bash
cd backend
cp .env.example .env   # set DATABASE_URL
npm install
npm test
npm run dev            # http://localhost:3001
```

4. Frontend:

```bash
cd frontend
npm install
npm run dev            # http://localhost:5173
```

The Vite dev server proxies `/api` to the backend.

## Architecture

- `frontend/` — React UI for creating, uploading, or selecting a case, running a review, inspecting the trace, and recording a human decision.
- `backend/` — Express API, Zod contracts, agent supervisor, MySQL persistence.
- `data/cases.json` — synthetic sample cases covering clean, incomplete, inconsistent, sanctions, PEP, and simulated-failure paths.
- `db/schema.sql` — `cases`, `runs`, and `decisions`.

The recommendation is stored on the run. A human decision is a separate record. Agents never execute an account-opening or rejection action.

## Agent responsibilities

| Agent | Goal | Input | Output |
| --- | --- | --- | --- |
| DocumentCompleteness | Find missing identity, address, or employer evidence | Case | Typed findings |
| IdentityConsistency | Compare profile details with documents | Case + completeness results | Typed findings, including skipped checks |
| RiskIndicator | Flag PEP, sanctions, and high-risk country indicators | Case | Typed findings |
| Recommendation | Consolidate specialist results into APPROVE / REJECT / REFER | Case + all prior agent results | Recommendation, reasons, findings |

Each agent has a name, goal, typed input, and typed output. The recommendation agent advises only.

## Workflow and orchestration

The supervisor in `backend/src/orchestrator.ts`:

1. Runs DocumentCompleteness.
2. Passes that typed result to IdentityConsistency.
3. Runs RiskIndicator.
4. Passes every specialist result to Recommendation.
5. Applies the autonomy gate.

Each agent call is validated with Zod, timed out after 5 seconds, and retried up to 3 times. A failed agent produces `REFER` and always waits for a human. The workflow terminates after the recommendation and policy gate; it does not loop.

Autonomy modes:

- `APPROVAL_REQUIRED` — every recommendation waits for a named reviewer.
- `EXCEPTION_ONLY` — a clean `APPROVE` with all agents healthy is recorded as `AUTO_APPROVED`. Any warning, rejection, or failure still waits for a human.

## Assumptions

- All customers, documents, and risk flags are synthetic.
- Agents are deterministic mocks, so outcomes are repeatable without an LLM key.
- A sanctions hit is blocking. Other issues refer the case.
- Auto-approval is a policy record, not a core-banking action.

## Completed functionality

- Create, upload, or select a synthetic case
- Case profile, identity, address, employment, documents, and risk indicators
- Four specialised agents with typed hand-offs
- Supervisor orchestration, retries, timeouts, and failure handling
- Approve / reject / refer recommendation with reasons
- Execution trace, findings, and final outcome in the UI
- Human approval required, and human review only on exception
- Audit tables for cases, runs, and decisions
- Automated tests for autonomy, hand-off, rejection, and agent failure

## Known limitations

- No real identity, document, or sanctions providers
- No authentication or role-based access
- Created cases are stored, but there is no case-edit history
- The UI is a single review workstation, not a queue manager
- Mock agents do not demonstrate model uncertainty or prompt injection controls

## Security considerations

- Use synthetic data only. Do not load real customer or banking records.
- Keep `DATABASE_URL` in `.env`, never in source control.
- Request bodies are validated with Zod before orchestration or persistence.
- Decision writes are transactional and only allowed while a run is `AWAITING_HUMAN`.
- Recommendation and executable action are separated: agents cannot approve an account by themselves in the default mode.

## Productionising

- Replace mock agents with provider adapters behind the same typed contracts
- Add authn/authz, reviewer identity from SSO, and immutable audit logs
- Move orchestration to a durable workflow engine with idempotent retries
- Add schema migrations, secrets management, structured logging, and metrics
- Put human decisions behind a maker-checker control for high-risk cases
- Add contract tests against identity, document, and screening vendors

## Increasing autonomy safely

1. Keep human approval required for every case.
2. Auto-record only clean approvals, as exception-only mode does now.
3. Auto-refer or auto-reject only after measured precision on synthetic and shadow traffic.
4. Require dual control for sanctions, PEP, and failed-agent cases.
5. Allow agents to draft actions, then execute only through a separate policy service with kill switches, sampling, and rollback.

## AI tools and decisions

This solution was implemented with Cursor / Grok. Personal decisions: keep agents deterministic for a 60-minute screening, use a sequential supervisor so later agents can consume earlier typed findings, store recommendations separately from human decisions, and treat auto-approval as policy rather than an agent side effect.
