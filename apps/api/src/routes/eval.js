// Test hooks for automated grading. Only mounted when EVAL_HOOKS=1.
import express from 'express';
import crypto from 'node:crypto';
import { wrap, signToken } from '../lib.js';
import { createUser, createWorkspace } from './auth.js';
import { createBoard } from './boards.js';

export default function evalRoutes(pool) {
  const r = express.Router();
  r.post('/session', wrap(async (_req, res) => {
    const tag = crypto.randomBytes(4).toString('hex');
    const mk = (role) => createUser(pool, { email: `eval-${role}-${tag}@mirro.test`, name: `${role[0].toUpperCase()}${role.slice(1)} ${tag}`, password: null });
    const owner = await mk('owner');
    const wid = await createWorkspace(pool, owner.id, `Eval ${tag}`);
    const boardId = await createBoard(pool, { workspaceId: wid, userId: owner.id, title: `Eval board ${tag}` });
    const out = { board_id: boardId, owner_token: signToken(owner, '7d') };
    for (const role of ['editor', 'commenter', 'viewer']) {
      const u = await mk(role);
      await pool.query('INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,$3)', [boardId, u.id, role]);
      out[`${role}_token`] = signToken(u, '7d');
    }
    res.status(201).json(out);
  }));
  return r;
}
