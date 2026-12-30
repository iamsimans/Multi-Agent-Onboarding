import express from 'express';
import mysql, { type ResultSetHeader } from 'mysql2/promise';
import { z } from 'zod';
import { conduct } from './orchestrator.js';
import { CaseSchema } from './types.js';

const db = mysql.createPool(process.env.DATABASE_URL!);
const app = express();
app.use(express.json());

const RunBody = z.object({ case: CaseSchema, mode: z.enum(['APPROVAL_REQUIRED', 'EXCEPTION_ONLY']) });
const DecisionBody = z.object({ decision: z.enum(['APPROVE', 'REJECT']), reviewer: z.string().min(1), note: z.string().min(1) });

app.post('/api/runs', async (req, res) => {
  const body = RunBody.safeParse(req.body);
  if (!body.success) return res.status(400).json(body.error.flatten());
  try {
    const run = await conduct(body.data.case, body.data.mode);
    const [r] = await db.execute<ResultSetHeader>(
      'INSERT INTO runs (case_id, mode, status, input, output) VALUES (?,?,?,?,?)',
      [body.data.case.id, body.data.mode, run.status, JSON.stringify(body.data.case), JSON.stringify(run)]);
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
      "UPDATE runs SET status='DECIDED' WHERE id=? AND status='AWAITING_HUMAN'", [req.params.id]);
    if (!u.affectedRows) { await conn.rollback(); return res.status(409).json({ error: 'Not awaiting a decision' }); }
    await conn.execute('INSERT INTO decisions (run_id, decision, reviewer, note) VALUES (?,?,?,?)',
      [req.params.id, body.data.decision, body.data.reviewer, body.data.note]);
    await conn.commit();
    res.json({ status: 'DECIDED' });
  } catch (e) {
    await conn.rollback();
    console.error(e);
    res.status(500).json({ error: 'Decision failed' });
  } finally { conn.release(); }
});

app.listen(3001, () => console.log('API on :3001'));
