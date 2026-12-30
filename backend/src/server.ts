/**
 * HTTP API for the reviewer UI.
 *
 * Start with:
 *   cd backend && npm run dev
 *
 * Useful checks:
 *   curl http://127.0.0.1:3001/api/status
 *   curl http://127.0.0.1:3001/api/cases
 */
import express from 'express';
import { readFileSync } from 'node:fs';
import mysql, { type ResultSetHeader } from 'mysql2/promise';
import { z } from 'zod';
import { conduct } from './orchestrator.js';
import { llmStatus } from './llm.js';
import { CaseSchema, type OnboardingCase } from './types.js';

const db = mysql.createPool(process.env.DATABASE_URL!);
const app = express();
app.use(express.json({ limit: '1mb' }));

const RunBody = z.object({
  case: CaseSchema,
  mode: z.enum(['APPROVAL_REQUIRED', 'EXCEPTION_ONLY']),
});
const DecisionBody = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reviewer: z.string().min(1),
  note: z.string().min(1),
});
const UploadBody = z.union([CaseSchema, z.array(CaseSchema).min(1)]);

const sampleCases = CaseSchema.array().parse(
  JSON.parse(readFileSync(new URL('../../data/cases.json', import.meta.url), 'utf8')),
);

/** The API creates the cases table if an older database is missing it. */
async function ensureSchema() {
  await db.query(`CREATE TABLE IF NOT EXISTS cases (
    id VARCHAR(40) PRIMARY KEY,
    source VARCHAR(20) NOT NULL,
    payload JSON NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
}

async function loadStoredCases(): Promise<OnboardingCase[]> {
  const [rows] = await db.query<mysql.RowDataPacket[]>('SELECT payload FROM cases ORDER BY created_at ASC');
  return rows.map((row) => CaseSchema.parse(typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload));
}

async function saveCase(onboardingCase: OnboardingCase, source: 'created' | 'uploaded') {
  await db.execute(
    'INSERT INTO cases (id, source, payload) VALUES (?,?,?) ON DUPLICATE KEY UPDATE source=VALUES(source), payload=VALUES(payload)',
    [onboardingCase.id, source, JSON.stringify(onboardingCase)],
  );
}

async function saveRun(
  onboardingCase: OnboardingCase,
  mode: string,
  run: Awaited<ReturnType<typeof conduct>>,
) {
  const [result] = await db.execute<ResultSetHeader>(
    'INSERT INTO runs (case_id, mode, status, input, output) VALUES (?,?,?,?,?)',
    [onboardingCase.id, mode, run.status, JSON.stringify(onboardingCase), JSON.stringify(run)],
  );
  return result.insertId;
}

// GET /api/status — tells the UI whether explanations come from Ollama, OpenAI, or rules only.
app.get('/api/status', (_req, res) => {
  res.json(llmStatus());
});

// GET /api/cases — sample cases plus any case created or uploaded in the UI.
app.get('/api/cases', async (_req, res) => {
  try {
    const stored = await loadStoredCases();
    const byId = new Map<string, OnboardingCase>();
    for (const sample of sampleCases) byId.set(sample.id, sample);
    for (const item of stored) byId.set(item.id, item);
    res.json([...byId.values()]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Could not load cases' });
  }
});

// POST /api/cases — save a case typed in the UI form.
app.post('/api/cases', async (req, res) => {
  const body = CaseSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  try {
    await saveCase(body.data, 'created');
    res.status(201).json(body.data);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Could not save case' });
  }
});

// POST /api/cases/upload — save one case or an array of cases from a JSON file.
app.post('/api/cases/upload', async (req, res) => {
  const body = UploadBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  const uploaded = Array.isArray(body.data) ? body.data : [body.data];
  try {
    for (const item of uploaded) await saveCase(item, 'uploaded');
    res.status(201).json(uploaded);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Could not upload cases' });
  }
});

// GET /api/runs/:id — reload a saved review and any human decision.
app.get('/api/runs/:id', async (req, res) => {
  try {
    const [runs] = await db.execute<mysql.RowDataPacket[]>('SELECT * FROM runs WHERE id=?', [req.params.id]);
    if (!runs.length) return res.status(404).json({ error: 'Run not found' });

    const [decisions] = await db.execute<mysql.RowDataPacket[]>('SELECT * FROM decisions WHERE run_id=?', [req.params.id]);
    res.json({ ...runs[0], decision: decisions[0] ?? null });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Could not load run' });
  }
});

/**
 * POST /api/runs
 * If the browser asks for text/event-stream, the API sends live agent events.
 * Otherwise it waits and returns the finished run as JSON.
 */
app.post('/api/runs', async (req, res) => {
  const body = RunBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  const wantsStream = req.headers.accept?.includes('text/event-stream');

  try {
    if (wantsStream) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      const send = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const run = await conduct(body.data.case, body.data.mode, {
        paceMs: 700,
        onProgress: async (event) => {
          send(event.type, event);
          if (event.type === 'retry') {
            await new Promise((resolve) => setTimeout(resolve, 450));
          }
        },
      });

      const id = await saveRun(body.data.case, body.data.mode, run);
      send('done', { id, ...run });
      res.end();
      return;
    }

    const run = await conduct(body.data.case, body.data.mode);
    const id = await saveRun(body.data.case, body.data.mode, run);
    res.status(201).json({ id, ...run });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.status(500).json({ error: 'Run failed' });
    else res.end();
  }
});

// POST /api/runs/:id/decision — a human records Approve or Reject. Agents cannot call this.
app.post('/api/runs/:id/decision', async (req, res) => {
  const body = DecisionBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [update] = await connection.execute<ResultSetHeader>(
      "UPDATE runs SET status='DECIDED' WHERE id=? AND status='AWAITING_HUMAN'",
      [req.params.id],
    );

    if (!update.affectedRows) {
      await connection.rollback();
      return res.status(409).json({ error: 'Not awaiting a decision' });
    }

    await connection.execute(
      'INSERT INTO decisions (run_id, decision, reviewer, note) VALUES (?,?,?,?)',
      [req.params.id, body.data.decision, body.data.reviewer, body.data.note],
    );
    await connection.commit();
    res.json({ status: 'DECIDED' });
  } catch (error) {
    await connection.rollback();
    console.error(error);
    res.status(500).json({ error: 'Decision failed' });
  } finally {
    connection.release();
  }
});

await ensureSchema();
app.listen(3001, () => console.log('API on :3001'));
