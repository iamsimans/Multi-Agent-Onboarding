import express from 'express';
import { readFileSync } from 'node:fs';
import mysql, { type ResultSetHeader } from 'mysql2/promise';
import { z } from 'zod';
import { conduct } from './orchestrator.js';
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

const samples = CaseSchema.array().parse(
  JSON.parse(readFileSync(new URL('../../data/cases.json', import.meta.url), 'utf8')),
);

async function ensureSchema() {
  await db.query(`CREATE TABLE IF NOT EXISTS cases (
    id VARCHAR(40) PRIMARY KEY,
    source VARCHAR(20) NOT NULL,
    payload JSON NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
}

async function storedCases(): Promise<OnboardingCase[]> {
  const [rows] = await db.query<mysql.RowDataPacket[]>('SELECT payload FROM cases ORDER BY created_at ASC');
  return rows.map((row) => CaseSchema.parse(typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload));
}

async function saveCase(onboardingCase: OnboardingCase, source: 'created' | 'uploaded') {
  await db.execute(
    'INSERT INTO cases (id, source, payload) VALUES (?,?,?) ON DUPLICATE KEY UPDATE source=VALUES(source), payload=VALUES(payload)',
    [onboardingCase.id, source, JSON.stringify(onboardingCase)],
  );
}

app.get('/api/cases', async (_req, res) => {
  try {
    const created = await storedCases();
    const byId = new Map<string, OnboardingCase>();
    for (const sample of samples) byId.set(sample.id, sample);
    for (const item of created) byId.set(item.id, item);
    res.json([...byId.values()]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not load cases' });
  }
});

app.post('/api/cases', async (req, res) => {
  const body = CaseSchema.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());
  try {
    await saveCase(body.data, 'created');
    res.status(201).json(body.data);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not save case' });
  }
});

app.post('/api/cases/upload', async (req, res) => {
  const body = UploadBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());
  const uploaded = Array.isArray(body.data) ? body.data : [body.data];
  try {
    for (const item of uploaded) await saveCase(item, 'uploaded');
    res.status(201).json(uploaded);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not upload cases' });
  }
});

app.get('/api/runs/:id', async (req, res) => {
  try {
    const [runs] = await db.execute<mysql.RowDataPacket[]>('SELECT * FROM runs WHERE id=?', [req.params.id]);
    if (!runs.length) return res.status(404).json({ error: 'Run not found' });
    const [decisions] = await db.execute<mysql.RowDataPacket[]>('SELECT * FROM decisions WHERE run_id=?', [req.params.id]);
    res.json({ ...runs[0], decision: decisions[0] ?? null });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not load run' });
  }
});

app.post('/api/runs', async (req, res) => {
  const body = RunBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());
  try {
    const run = await conduct(body.data.case, body.data.mode);
    const [r] = await db.execute<ResultSetHeader>(
      'INSERT INTO runs (case_id, mode, status, input, output) VALUES (?,?,?,?,?)',
      [body.data.case.id, body.data.mode, run.status, JSON.stringify(body.data.case), JSON.stringify(run)],
    );
    res.status(201).json({ id: r.insertId, ...run });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Run failed' });
  }
});

app.post('/api/runs/:id/decision', async (req, res) => {
  const body = DecisionBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [u] = await conn.execute<ResultSetHeader>(
      "UPDATE runs SET status='DECIDED' WHERE id=? AND status='AWAITING_HUMAN'",
      [req.params.id],
    );
    if (!u.affectedRows) {
      await conn.rollback();
      return res.status(409).json({ error: 'Not awaiting a decision' });
    }
    await conn.execute(
      'INSERT INTO decisions (run_id, decision, reviewer, note) VALUES (?,?,?,?)',
      [req.params.id, body.data.decision, body.data.reviewer, body.data.note],
    );
    await conn.commit();
    res.json({ status: 'DECIDED' });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Decision failed' });
  } finally {
    conn.release();
  }
});

await ensureSchema();
app.listen(3001, () => console.log('API on :3001'));
