import { Router } from 'express';
import { pool } from '../db/pool.js';
import {
  signupSchema,
  loginSchema,
  hashPassword,
  verifyPassword,
  signToken,
  generateId,
} from '../utils/auth.js';
import { requireAuth, AuthRequest } from '../middleware/auth.js';

const router = Router();

/**
 * POST /auth/signup
 * Creates a user + credential account (compatible with existing Better Auth style tables)
 */
router.post('/signup', async (req, res) => {
  const client = await pool.connect();
  try {
    const body = signupSchema.parse(req.body);

    // Check if email already exists
    const existing = await client.query(
      `SELECT id FROM "user" WHERE email = $1`,
      [body.email]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const userId = generateId();
    const accountId = generateId();
    const passwordHash = await hashPassword(body.password);
    const now = new Date();

    await client.query('BEGIN');

    // Insert into "user"
    await client.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", image, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, false, null, $4, $4)`,
      [userId, body.fullName, body.email, now]
    );

    // Insert into "account" (credential provider)
    await client.query(
      `INSERT INTO account (
         id, "accountId", "providerId", "userId", password,
         "createdAt", "updatedAt"
       ) VALUES ($1, $2, 'credential', $3, $4, $5, $5)`,
      [accountId, body.email, userId, passwordHash, now]
    );

    await client.query('COMMIT');

    const token = signToken({ userId, email: body.email });

    res.status(201).json({
      user: {
        id: userId,
        email: body.email,
        fullName: body.fullName,
        createdAt: now,
      },
      token,
    });
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Validation failed', details: err.errors });
    }
    console.error('Signup error:', err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

/**
 * POST /auth/login
 */
router.post('/login', async (req, res) => {
  try {
    const body = loginSchema.parse(req.body);

    // Find user
    const userResult = await pool.query(
      `SELECT id, name, email FROM "user" WHERE email = $1`,
      [body.email]
    );

    if (userResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = userResult.rows[0];

    // Find credential account
    const accountResult = await pool.query(
      `SELECT password FROM account
       WHERE "userId" = $1 AND "providerId" = 'credential'`,
      [user.id]
    );

    if (accountResult.rows.length === 0 || !accountResult.rows[0].password) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const valid = await verifyPassword(body.password, accountResult.rows[0].password);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = signToken({ userId: user.id, email: user.email });

    res.json({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.name,
      },
      token,
    });
  } catch (err: any) {
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Validation failed', details: err.errors });
    }
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /auth/me
 */
router.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, email, image, "createdAt" FROM "user" WHERE id = $1`,
      [req.user!.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = result.rows[0];
    res.json({
      id: user.id,
      email: user.email,
      fullName: user.name,
      avatarUrl: user.image,
      createdAt: user.createdAt,
    });
  } catch (err) {
    console.error('Me error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
