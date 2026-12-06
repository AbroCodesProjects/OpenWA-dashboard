import { Router } from 'express';
import { pool } from '../db/pool.js';
import { createOrgSchema, inviteSchema, generateId } from '../utils/auth.js';
import { requireAuth, AuthRequest } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

/**
 * GET /organizations
 * List organizations the current user belongs to
 */
router.get('/', async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      `SELECT o.id, o.name, o.created_at, o.updated_at,
              m.role, m.status, m.created_at AS joined_at
       FROM organizations o
       JOIN organization_memberships m ON m.organization_id = o.id
       WHERE m.auth_user_id = $1 AND m.status = 'active'
       ORDER BY o.name`,
      [req.user!.userId]
    );

    res.json(
      result.rows.map((r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        status: r.status,
        joinedAt: r.joined_at,
        createdAt: r.created_at,
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /organizations
 * Create a new organization and make the current user the owner
 */
router.post('/', async (req: AuthRequest, res) => {
  const client = await pool.connect();
  try {
    const body = createOrgSchema.parse(req.body);
    const orgId = generateId(36); // uuid-ish length
    const now = new Date();

    await client.query('BEGIN');

    await client.query(
      `INSERT INTO organizations (id, name, created_at, updated_at)
       VALUES ($1, $2, $3, $3)`,
      [orgId, body.name, now]
    );

    await client.query(
      `INSERT INTO organization_memberships
         (organization_id, auth_user_id, role, status, created_at)
       VALUES ($1, $2, 'owner', 'active', $3)`,
      [orgId, req.user!.userId, now]
    );

    await client.query('COMMIT');

    res.status(201).json({
      id: orgId,
      name: body.name,
      role: 'owner',
      createdAt: now,
    });
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.name === 'ZodError') {
      return res.status(400).json({ error: 'Validation failed', details: err.errors });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

/**
 * GET /organizations/:id
 */
router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      `SELECT o.id, o.name, o.created_at, m.role, m.status
       FROM organizations o
       JOIN organization_memberships m ON m.organization_id = o.id
       WHERE o.id = $1 AND m.auth_user_id = $2 AND m.status = 'active'`,
      [req.params.id, req.user!.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const r = result.rows[0];
    res.json({
      id: r.id,
      name: r.name,
      role: r.role,
      status: r.status,
      createdAt: r.created_at,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /organizations/:id/members
 */
router.get('/:id/members', async (req: AuthRequest, res) => {
  try {
    // Verify the requester is a member
    const memberCheck = await pool.query(
      `SELECT role FROM organization_memberships
       WHERE organization_id = $1 AND auth_user_id = $2 AND status = 'active'`,
      [req.params.id, req.user!.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const result = await pool.query(
      `SELECT u.id, u.email, u.name, u.image, m.role, m.status, m.created_at AS joined_at
       FROM organization_memberships m
       JOIN "user" u ON u.id = m.auth_user_id
       WHERE m.organization_id = $1
       ORDER BY
         CASE m.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END,
         u.name`,
      [req.params.id]
    );

    res.json(
      result.rows.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.name,
        avatarUrl: r.image,
        role: r.role,
        status: r.status,
        joinedAt: r.joined_at,
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /organizations/:id/sessions
 * List WhatsApp sessions belonging to this organization
 */
router.get('/:id/sessions', async (req: AuthRequest, res) => {
  try {
    // Verify membership
    const memberCheck = await pool.query(
      `SELECT role FROM organization_memberships
       WHERE organization_id = $1 AND auth_user_id = $2 AND status = 'active'`,
      [req.params.id, req.user!.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const result = await pool.query(
      `SELECT id, name, gateway_name, gateway_session_id, created_by_user_id, created_at
       FROM whatsapp_sessions
       WHERE organization_id = $1
       ORDER BY created_at DESC`,
      [req.params.id]
    );

    res.json(
      result.rows.map((r) => ({
        id: r.id,
        name: r.name,
        gatewayName: r.gateway_name,
        gatewaySessionId: r.gateway_session_id,
        createdByUserId: r.created_by_user_id,
        createdAt: r.created_at,
      }))
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /organizations/:id/sessions
 * Register a new WhatsApp session under this organization
 * (The actual OpenWA session is still created via the OpenWA API)
 */
router.post('/:id/sessions', async (req: AuthRequest, res) => {
  try {
    const { name, gatewayName, gatewaySessionId } = req.body;

    if (!name || !gatewaySessionId) {
      return res.status(400).json({ error: 'name and gatewaySessionId are required' });
    }

    // Verify membership + permission
    const memberCheck = await pool.query(
      `SELECT role FROM organization_memberships
       WHERE organization_id = $1 AND auth_user_id = $2 AND status = 'active'`,
      [req.params.id, req.user!.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const role = memberCheck.rows[0].role;
    if (role !== 'owner' && role !== 'admin') {
      return res.status(403).json({ error: 'Only owners and admins can create sessions' });
    }

    const sessionId = generateId(36);
    const now = new Date();

    await pool.query(
      `INSERT INTO whatsapp_sessions
         (id, organization_id, gateway_name, gateway_session_id, name, created_by_user_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        sessionId,
        req.params.id,
        gatewayName || `wm-${sessionId}`,
        gatewaySessionId,
        name,
        req.user!.userId,
        now,
      ]
    );

    res.status(201).json({
      id: sessionId,
      name,
      gatewayName: gatewayName || `wm-${sessionId}`,
      gatewaySessionId,
      createdAt: now,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
