# Multi-Agent Onboarding Case Reviewer

This is a full-stack TypeScript app for a synthetic bank onboarding review. A reviewer creates, uploads, or selects a case. Four specialised agents inspect it in order. The supervisor then produces Approve, Reject, or Refer for manual review. A human, or a limited policy rule, records the outcome.

Agents only recommend. They never open or reject an account.

## Architecture

```mermaid
flowchart LR
  Reviewer[Reviewer UI<br/>React + TypeScript]
  API[Express API<br/>Node.js + TypeScript]
  DB[(MySQL)]
  Supervisor[Supervisor<br/>orchestrator.ts]
  Agents[Specialist agents<br/>agents.ts]
  LLM[Optional LLM<br/>Ollama or OpenAI]
  Gate[Autonomy gate]
  Decision[Human decision API]

  Reviewer -->|create / upload / select case| API
  Reviewer -->|POST /api/runs SSE| API
  API --> DB
  API --> Supervisor
  Supervisor --> Agents
  Agents -->|typed findings| Supervisor
  Supervisor -.->|rewrite wording only| LLM
  Supervisor --> Gate
  Gate -->|AWAITING_HUMAN or AUTO_APPROVED| API
  Reviewer -->|Approve or Reject| Decision
  Decision --> DB
```

```mermaid
sequenceDiagram
  participant UI as Reviewer UI
  participant API as Express API
  participant S as Supervisor
  participant C as Completeness
  participant I as Identity
  participant R as Risk
  participant Rec as Recommendation
  participant G as Autonomy gate

  UI->>API: POST /api/runs with case and mode
  API->>S: conduct(case, mode)
  S->>C: case
  C-->>S: typed findings
  S->>I: case + completeness results
  I-->>S: typed findings
  S->>R: case
  R-->>S: typed findings
  S->>Rec: all prior agent results
  Rec-->>S: APPROVE / REJECT / REFER + reasons
  S->>G: recommendation + agent health
  G-->>API: AWAITING_HUMAN or AUTO_APPROVED
  API-->>UI: live start / result / handoff / done events
  UI->>API: human Approve or Reject when required
```

The frontend and backend are separate apps. Vite serves the UI on port 5173 and proxies `/api` to the Express server on port 3001. MySQL stores created cases, review runs, and human decisions.

The supervisor is a custom TypeScript orchestrator. It owns agent order, typed hand-offs, retries, timeouts, termination, and the autonomy gate.

## What you need

- Node.js 22+
- MySQL 8 (this machine already has a Docker container named `mysql`)
- Optional: Ollama with `llama3.2:3b` for clearer written explanations

Check the tools:

```bash
node -v
docker ps --filter name=mysql
ollama list
```

## First-time setup

### 1. Create the database

The local MySQL container uses user `root` and password `root`.

```bash
# Create the empty database
docker exec -i mysql mysql -uroot -proot -e "CREATE DATABASE IF NOT EXISTS onboarding;"

# Load tables for cases, review runs, and human decisions
docker exec -i mysql mysql -uroot -proot onboarding < db/schema.sql
```

If you use a local MySQL install instead of Docker:

```bash
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS onboarding;"
mysql -u root -p onboarding < db/schema.sql
```

### 2. Configure the backend

```bash
cd backend
cp .env.example .env
```

Edit `backend/.env`:

```bash
# MySQL connection used by the API
DATABASE_URL=mysql://root:root@127.0.0.1:3306/onboarding?allowPublicKeyRetrieval=true

# Local explanations. Use "off" to keep the original rule text.
LLM_PROVIDER=ollama
OLLAMA_URL=http://127.0.0.1:11434
OLLAMA_MODEL=llama3.2:3b
```

Start Ollama if you want the rewritten explanations:

```bash
ollama serve
ollama pull llama3.2:3b
```

The assignment allows a mocked AI implementation. With `LLM_PROVIDER=off`, the agents still run as deterministic specialists and the original rule text is shown.

### 3. Install dependencies

From the repo root:

```bash
npm run install:all
```

Or install each app separately:

```bash
cd backend && npm install
cd ../frontend && npm install
```

## Run the app

Use two terminals.

Terminal 1, API on http://localhost:3001:

```bash
cd backend
npm run dev
```

Terminal 2, UI on http://localhost:5173:

```bash
cd frontend
npm run dev
```

Open http://localhost:5173 and click **Run review**.

## Useful commands

```bash
# Run the automated workflow tests. These do not need MySQL or Ollama.
cd backend && npm test

# Check TypeScript in the backend
cd backend && npm run typecheck

# Check TypeScript in the frontend
cd frontend && npx tsc --noEmit

# See whether the API is using Ollama or rules only
curl http://127.0.0.1:3001/api/status

# List sample and saved cases
curl http://127.0.0.1:3001/api/cases
```

## Demo cases

| Case      | What it shows                                                         |
| --------- | --------------------------------------------------------------------- |
| `C-001` | Clean file. All agents should pass.                                   |
| `C-002` | Missing address proof. Completeness and Identity both flag it.        |
| `C-003` | Date of birth on the ID does not match the profile.                   |
| `C-004` | Sanctions hit. Risk blocks the case and the recommendation is Reject. |
| `C-005` | Identity agent fails on purpose, retries, then the case is referred.  |
| `C-006` | PEP and high-risk country. Refer for manual review.                   |

You can also upload `data/upload-example.json` from the UI.

## Agent responsibilities

Each agent has a goal, typed input, typed output, and one role in the workflow. The brief asks for more than a set of helper functions: Identity reads Completeness output, Recommendation reads every prior result, and a failed agent cannot be ignored.

| Agent                | Goal                                                  | Input                       | Output                                   |
| -------------------- | ----------------------------------------------------- | --------------------------- | ---------------------------------------- |
| DocumentCompleteness | Find missing identity, address, or employer evidence  | Case                        | Typed findings                           |
| IdentityConsistency  | Compare profile details with documents                | Case + completeness results | Typed findings, including skipped checks |
| RiskIndicator        | Flag PEP, sanctions, and high-risk country indicators | Case                        | Typed findings                           |
| Recommendation       | Turn specialist results into APPROVE / REJECT / REFER | All prior agent results     | Recommendation, reasons, findings        |

Finding shape:

```ts
{ code: string, severity: 'info' | 'warn' | 'block', evidence: string }
```

## Workflow and orchestration

1. The UI sends the selected case and autonomy mode to `POST /api/runs`.
2. The supervisor starts Document Completeness and waits for a typed result.
3. Identity Consistency runs next and uses the completeness findings.
4. Risk Indicator runs after identity.
5. Recommendation reads every prior result and returns APPROVE, REJECT, or REFER with reasons.
6. Each agent output is validated with Zod. Invalid or thrown output is retried up to 3 times, with a 5 second timeout per attempt.
7. If an agent still fails, the supervisor records the failure, continues, and Recommendation returns REFER.
8. The autonomy gate then decides whether a human must act.
9. The UI shows live start, retry, result, and hand-off events, then the execution trace, findings, reasons, and final outcome.

Termination conditions:

- All four agents have finished or failed after retries.
- Recommendation has produced a final outcome, or REFER if that agent failed.
- The run ends as `AWAITING_HUMAN` or `AUTO_APPROVED`.
- A human decision can move an awaiting run to `DECIDED`.

Rules decide findings and the recommendation. The optional LLM may rewrite the wording. It cannot change finding codes, severity, or Approve / Reject / Refer.

## Autonomy modes

- `APPROVAL_REQUIRED`: every recommendation waits for a named reviewer.
- `EXCEPTION_ONLY`: a clean `APPROVE` with healthy agents is stored as `AUTO_APPROVED`. Warnings, rejects, and failures still wait for a human.

In both modes, agents do not execute an account-opening or account-rejection action. The executable action is a separate human decision write, or a policy record in exception-only mode.

## Project layout

```text
backend/src/types.ts              Shared Zod contracts and TypeScript types
backend/src/agents.ts             The four agents and their rule checks
backend/src/orchestrator.ts       Supervisor: order, retries, hand-offs, autonomy
backend/src/llm.ts                Optional Ollama or OpenAI explanation rewrite
backend/src/server.ts             Express API and MySQL persistence
backend/src/orchestrator.test.ts  Workflow tests
frontend/src/main.tsx             Reviewer UI
frontend/src/api.ts               Browser calls to the API
frontend/src/agentCatalog.ts      Short labels shown on the agent cards
data/cases.json                   Synthetic sample cases
data/upload-example.json          Sample upload file
db/schema.sql                     MySQL tables
backend/.env.example              Environment template
```

## Requirements coverage

| Requirement                                             | Where it is covered                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| React, Node.js, TypeScript                              | `frontend/` and `backend/`                                                   |
| Relational database                                     | MySQL tables in `db/schema.sql`                                                |
| Agent orchestration                                     | Custom supervisor in `backend/src/orchestrator.ts`                             |
| LLM or mocked AI                                        | Rule agents by default; optional Ollama or OpenAI explanations                   |
| Create, upload, or select a case                        | UI sidebar, create form, JSON upload                                             |
| Profile, identity, address, employment, documents, risk | Case schema and sample data                                                      |
| At least three specialised agents                       | Four agents in `backend/src/agents.ts`                                         |
| Typed hand-offs                                         | `Finding`, `AgentResult`, `RecommendationOutput`                           |
| Supervisor / orchestrator                               | `conduct()`                                                                    |
| Approve / Reject / Refer with reasons                   | Recommendation agent and UI outcome panel                                        |
| Execution trace, findings, outcome                      | Live agent cards plus the execution trace table                                  |
| Failure and incomplete output                           | 3 retries, timeout, failed status, REFER                                         |
| Two autonomy modes                                      | Human approval, and review only on exception                                     |
| Synthetic data only                                     | `data/cases.json` and `data/upload-example.json`                             |
| `.env.example`, schema, sample data, tests            | `backend/.env.example`, `db/schema.sql`, `data/`, `orchestrator.test.ts` |

## Assumptions

- All customers, documents, and risk flags are synthetic.
- Rule checks decide findings and the recommendation.
- Local Ollama only rewrites explanations. If it is unavailable, the original rule text is kept.
- A sanctions hit is blocking. Other issues refer the case.
- Auto-approval is a policy record, not a core-banking action.
- Identity can continue with reduced context if Completeness failed, and it records that limitation.

## Completed functionality

- Create, upload, or select a synthetic case
- Four specialised agents with typed hand-offs
- Live sequential execution in the UI
- Execution trace with agent status, attempts, and findings
- Approve / reject / refer recommendation with reasons
- Human approval required, and human review only on exception
- Audit tables for cases, runs, and decisions
- Automated tests for autonomy, hand-off, rejection, failure, and event order

## Known limitations

- Agents are deterministic specialists, not independently reasoning LLM workers
- No real identity, document, or sanctions providers
- No authentication or role-based access
- The UI is a single review workstation, not a queue manager
- A small local model can still write awkward explanations
- There is no durable workflow engine, so an interrupted run is not resumed

## Security considerations

- Use synthetic data only. Do not load real customer or banking records.
- Keep `DATABASE_URL` and API keys in `.env`, never in source control.
- Request bodies are validated with Zod before orchestration or persistence.
- Decision writes are transactional and only allowed while a run is `AWAITING_HUMAN`.
- Agents cannot approve an account by themselves in the default mode.
- The LLM is not trusted to change the decision. Unsafe rewrites are discarded.

## Productionising

- Replace the local rule agents with provider adapters behind the same typed contracts
- Add authentication, reviewer identity from SSO, and immutable audit logs
- Move orchestration to a durable workflow engine with idempotent retries
- Add schema migrations, secrets management, structured logging, and metrics
- Require maker-checker control for high-risk cases
- Keep recommendation, policy, and core-banking execution as separate services

## Increasing autonomy safely

1. Keep human approval required for every case.
2. Auto-record only clean approvals, as exception-only mode does now.
3. Auto-refer or auto-reject only after measured precision on synthetic and shadow traffic.
4. Require dual control for sanctions, PEP, and failed-agent cases.
5. Let agents draft actions, then execute only through a separate policy service with kill switches.
6. Increase autonomy one case type at a time, and keep a human override on every automated path.

## AI tools and decisions

### Tools used

This assignment was implemented with **Cursor**, using **Grok** as the AI coding assistant. The assistant was used to draft and revise application code, tests, comments, and this README. The running app was checked against the assignment brief after the main implementation steps.

### What the assistant was used for

- Scaffolding the React UI, Express API, MySQL persistence, and TypeScript contracts
- Implementing the four agents, supervisor, retries, and autonomy modes
- Adding the live sequential run view and optional Ollama explanations
- Writing workflow tests and setup documentation

### I made these decisions

These are the decisions that shape the submitted design:

1. **Custom TypeScript supervisor, not an external agent framework.** The workflow is a short, ordered pipeline. A small orchestrator makes hand-offs, retries, and termination easy to inspect in a screening review.
2. **Mocked specialist agents with deterministic rules.** The brief allows a mocked AI implementation. Rules keep Approve / Reject / Refer auditable and keep tests independent of a model.
3. **LLM used only for explanation.** Ollama or OpenAI may rewrite findings in plainer English. Finding codes, severity, and the recommendation stay under rule control. If the model is off or returns unsafe wording, the original text is kept.
4. **Typed contracts between agents.** Each agent returns a Zod-validated structure. Identity depends on Completeness output. Recommendation depends on every prior `AgentResult`.
5. **Recommendation is separate from action.** Agents produce a recommendation. A human decision, or exception-only policy, is a later step. Agents never write the `decisions` table.
6. **Two autonomy modes with a conservative exception path.** Human approval is the default. Exception-only mode auto-records only a clean Approve with healthy agents.
7. **Failure is visible and safe.** Each agent has a timeout and up to three attempts. A failed agent cannot produce Approve. The case is referred for manual review.
8. **Synthetic data and local MySQL.** Sample cases use fictional names and addresses. The database stores the case, the full run output, and any human decision for audit.

### How the result was checked

- `cd backend && npm test` covers clean approval, mismatch referral, sanctions rejection, agent failure, typed hand-off, and sequential event order.
- The UI was used to run clean, missing-document, and sanctions cases, including both autonomy modes.
- The recommendation remains Approve, Reject, or Refer even when the LLM rewrites the explanation.
