# Multi-Agent Onboarding Case Reviewer

This is a full-stack TypeScript app. A reviewer picks a **synthetic** bank onboarding case. Four agents inspect it in order, then a human or a policy rule records the outcome.

Agents only recommend. They never open or reject an account.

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
DATABASE_URL=mysql://root:root@127.0.0.1:3306/onboarding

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

The Vite dev server forwards `/api` to the backend, so the browser only needs port 5173.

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

| Case | What it shows |
| --- | --- |
| `C-001` | Clean file. All agents should pass. |
| `C-002` | Missing address proof. Completeness and Identity both flag it. |
| `C-003` | Date of birth on the ID does not match the profile. |
| `C-004` | Sanctions hit. Risk blocks the case and the recommendation is Reject. |
| `C-005` | Identity agent fails on purpose, retries, then the case is referred. |
| `C-006` | PEP and high-risk country. Refer for manual review. |

You can also upload `data/upload-example.json` from the UI.

## How a review works

1. The UI sends the selected case and autonomy mode to `POST /api/runs`.
2. The supervisor runs agents one at a time:
   - Document Completeness
   - Identity Consistency, using the completeness result
   - Risk Indicator
   - Recommendation
3. Each finished agent passes typed findings to the next agent.
4. The UI receives those steps as a live stream, so you can watch the hand-off.
5. Rules decide the findings and the recommendation. Ollama may rewrite the wording. It cannot change Approve / Reject / Refer.
6. In **Human approval**, every case waits for a named reviewer. In **Review on exception**, only a clean Approve can be recorded automatically.

## Project layout

```text
backend/src/types.ts          Shared Zod contracts and TypeScript types
backend/src/agents.ts         The four agents and their rule checks
backend/src/orchestrator.ts   Supervisor: order, retries, hand-offs, autonomy
backend/src/llm.ts            Optional Ollama or OpenAI explanation rewrite
backend/src/server.ts         Express API and MySQL persistence
backend/src/orchestrator.test.ts
frontend/src/main.tsx         Reviewer UI
frontend/src/api.ts           Browser calls to the API
frontend/src/agentCatalog.ts  Short labels shown on the agent cards
data/cases.json               Synthetic sample cases
db/schema.sql                 MySQL tables
```

## Agent responsibilities

| Agent | Goal | Input | Output |
| --- | --- | --- | --- |
| DocumentCompleteness | Find missing identity, address, or employer evidence | Case | Typed findings |
| IdentityConsistency | Compare profile details with documents | Case + completeness results | Typed findings, including skipped checks |
| RiskIndicator | Flag PEP, sanctions, and high-risk country indicators | Case | Typed findings |
| Recommendation | Turn specialist results into APPROVE / REJECT / REFER | All prior agent results | Recommendation, reasons, findings |

## Autonomy modes

- `APPROVAL_REQUIRED`: every recommendation waits for a named reviewer.
- `EXCEPTION_ONLY`: a clean `APPROVE` with healthy agents is stored as `AUTO_APPROVED`. Warnings, rejects, and failures still wait for a human.

## Assumptions

- All customers, documents, and risk flags are synthetic.
- Rule checks decide findings and the recommendation.
- Local Ollama only rewrites explanations. If it is unavailable, the original rule text is kept.
- A sanctions hit is blocking. Other issues refer the case.
- Auto-approval is a policy record, not a core-banking action.

## Completed functionality

- Create, upload, or select a synthetic case
- Four specialised agents with typed hand-offs
- Live sequential execution in the UI
- Approve / reject / refer recommendation with reasons
- Human approval required, and human review only on exception
- Audit tables for cases, runs, and decisions
- Automated tests for autonomy, hand-off, rejection, failure, and event order

## Known limitations

- No real identity, document, or sanctions providers
- No authentication or role-based access
- The UI is a single review workstation, not a queue manager
- A small local model can still write awkward explanations

## Security considerations

- Use synthetic data only. Do not load real customer or banking records.
- Keep `DATABASE_URL` and API keys in `.env`, never in source control.
- Request bodies are validated with Zod before orchestration or persistence.
- Decision writes are transactional and only allowed while a run is `AWAITING_HUMAN`.
- Agents cannot approve an account by themselves in the default mode.

## Productionising

- Replace the local rule agents with provider adapters behind the same typed contracts
- Add authentication, reviewer identity from SSO, and immutable audit logs
- Move orchestration to a durable workflow engine with idempotent retries
- Add schema migrations, secrets management, structured logging, and metrics
- Require maker-checker control for high-risk cases

## Increasing autonomy safely

1. Keep human approval required for every case.
2. Auto-record only clean approvals, as exception-only mode does now.
3. Auto-refer or auto-reject only after measured precision on synthetic and shadow traffic.
4. Require dual control for sanctions, PEP, and failed-agent cases.
5. Let agents draft actions, then execute only through a separate policy service with kill switches.

## AI tools and decisions

This solution was implemented with Cursor / Grok. The rule engine stays in charge of the decision. The LLM is used only to explain that decision in plainer language.
