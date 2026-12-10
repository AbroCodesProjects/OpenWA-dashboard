import express from 'express';
import { randomUUID } from 'node:crypto';
import { sessionMeta } from './auth.js';
import { getMemStore, isMockDb, q } from './db.js';
import { newToken, sha256 } from './security.js';
import { broadcastOrgEvent } from './socketBridge.js';
import { DEFAULT_AGENT_GREETING, INVITABLE_ROLES, resolveWorkspaceContext } from './workspaceContext.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const CHAT_STATUSES = new Set(['open', 'pending', 'resolved']);

export const orgsRouter = express.Router();
const json = express.json({ limit: '24kb' });

const canManageMembers = role => role === 'owner' || role === 'admin';
const canAssignOthers = role => role === 'owner' || role === 'admin' || role === 'supervisor';
const canOperateChats = role => role === 'owner' || role === 'admin' || role === 'supervisor' || role === 'agent';

function buildInviteUrl(req, rawToken) {
  const configured = process.env.APP_URL?.trim();
  const originHeader = req.get('origin');
  const host = req.get('host');
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const base = (configured || originHeader || (host ? `${proto}://${host}` : '')).replace(/\/$/, '');
  return `${base}/?invite=${encodeURIComponent(rawToken)}`;
}

async function sendInviteEmail({ to, orgName, inviterName, role, inviteUrl, greetingTemplate }) {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!resendKey || !from) {
    return { sent: false, reason: 'email_provider_not_configured' };
  }
  try {
    const subject = `${inviterName} invited you to join ${orgName} on WhatsMefy`;
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.5; color: #111827; max-width: 560px;">
        <h2 style="margin: 0 0 12px;">You're invited to ${escapeHtml(orgName)}</h2>
        <p style="margin: 0 0 12px;">
          <strong>${escapeHtml(inviterName)}</strong> invited you as a <strong>${escapeHtml(role)}</strong> on WhatsMefy.
        </p>
        ${
          greetingTemplate
            ? `<p style="margin: 0 0 12px; padding: 10px 12px; background: #f3f4f6; border-radius: 6px; font-size: 13px;">
                 <strong>Your preset greeting:</strong><br/>${escapeHtml(greetingTemplate)}
               </p>`
            : ''
        }
        <p style="margin: 18px 0;">
          <a href="${escapeHtml(inviteUrl)}" style="display: inline-block; background: #0f766e; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: 600;">
            Accept Invitation
          </a>
        </p>
        <p style="font-size: 12px; color: #6b7280;">
          If you don't have a WhatsMefy account yet, create one using <strong>${escapeHtml(to)}</strong> and this organization will appear automatically in your workspace switcher.
        </p>
      </div>
    `;
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, html }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { sent: false, reason: `provider_${res.status}` };
    return { sent: true, provider: 'resend' };
  } catch {
    return { sent: false, reason: 'provider_error' };
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatMember(row, actorUserId) {
  return {
    id: row.id,
    orgId: row.org_id,
    userId: row.user_id || null,
    email: row.email,
    displayName: row.display_name || row.account_name || '',
    accountName: row.account_name || '',
    role: row.role,
    greetingTemplate: row.greeting_template || '',
    status: row.status,
    invitedAt: row.invited_at,
    joinedAt: row.joined_at || null,
    isOwner: row.role === 'owner',
    isCurrentActor: row.user_id === actorUserId,
  };
}

async function listOrgMembers(orgId, actorUserId) {
  if (isMockDb()) {
    const mem = getMemStore();
    return [...mem.orgMembers.values()]
      .filter(m => m.org_id === orgId)
      .map(m => {
        const account = m.user_id ? mem.users.get(m.user_id) : null;
        return formatMember({ ...m, account_name: account?.name || '' }, actorUserId);
      })
      .sort((a, b) => {
        if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
        return String(a.email).localeCompare(String(b.email));
      });
  }

  const { rows } = await q(
    `SELECT m.id, m.org_id, m.user_id, m.email, m.display_name, u.name AS account_name,
            m.role, m.greeting_template, m.status, m.invited_at, m.joined_at
       FROM wm_org_members m
       LEFT JOIN wm_users u ON u.id = m.user_id
      WHERE m.org_id = $1
      ORDER BY (m.role = 'owner') DESC, m.invited_at ASC`,
    [orgId],
  );
  return rows.map(r => formatMember(r, actorUserId));
}

async function getMemberById(orgId, memberId) {
  if (!UUID_RE.test(memberId)) return null;
  if (isMockDb()) {
    const mem = getMemStore();
    const m = mem.orgMembers.get(memberId);
    if (!m || m.org_id !== orgId) return null;
    const account = m.user_id ? mem.users.get(m.user_id) : null;
    return { ...m, account_name: account?.name || '' };
  }
  const { rows } = await q(
    `SELECT m.*, u.name AS account_name
       FROM wm_org_members m
       LEFT JOIN wm_users u ON u.id = m.user_id
      WHERE m.id = $1 AND m.org_id = $2
      LIMIT 1`,
    [memberId, orgId],
  );
  return rows[0] || null;
}

async function sessionBelongsToWorkspace(sessionId, workspaceUserId) {
  if (!sessionId) return false;
  const { rowCount } = await q(
    `SELECT 1 FROM wm_sessions WHERE openwa_session_id = $1 AND user_id = $2 LIMIT 1`,
    [sessionId, workspaceUserId],
  );
  return rowCount > 0;
}

async function getEnrichedAssignment(orgId, sessionId, chatId) {
  if (isMockDb()) {
    const mem = getMemStore();
    const key = `${orgId}:${sessionId}:${chatId}`;
    const row = mem.chatAssignments.get(key);
    if (!row) return null;
    const member = row.assigned_member_id ? mem.orgMembers.get(row.assigned_member_id) : null;
    const account = member?.user_id ? mem.users.get(member.user_id) : null;
    return {
      orgId: row.org_id,
      sessionId: row.session_id,
      chatId: row.chat_id,
      assignedMemberId: row.assigned_member_id || null,
      assignedUserId: member?.user_id || null,
      assignedName: member ? member.display_name || account?.name || member.email : null,
      assignedEmail: member?.email || null,
      assignedRole: member?.role || null,
      status: row.status || 'open',
      greetingSentAt: row.greeting_sent_at || null,
      updatedAt: row.updated_at,
    };
  }

  const { rows } = await q(
    `SELECT a.org_id, a.session_id, a.chat_id, a.assigned_member_id, a.status,
            a.greeting_sent_at, a.updated_at,
            m.user_id AS assigned_user_id, m.display_name, m.email AS assigned_email,
            m.role AS assigned_role, u.name AS account_name
       FROM wm_chat_assignments a
       LEFT JOIN wm_org_members m ON m.id = a.assigned_member_id AND m.org_id = a.org_id
       LEFT JOIN wm_users u ON u.id = m.user_id
      WHERE a.org_id = $1 AND a.session_id = $2 AND a.chat_id = $3
      LIMIT 1`,
    [orgId, sessionId, chatId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    orgId: r.org_id,
    sessionId: r.session_id,
    chatId: r.chat_id,
    assignedMemberId: r.assigned_member_id || null,
    assignedUserId: r.assigned_user_id || null,
    assignedName: r.assigned_member_id ? r.display_name || r.account_name || r.assigned_email : null,
    assignedEmail: r.assigned_email || null,
    assignedRole: r.assigned_role || null,
    status: r.status || 'open',
    greetingSentAt: r.greeting_sent_at || null,
    updatedAt: r.updated_at,
  };
}

// ---------------------------------------------------------------------------------------------
// Public invite preview (used by Login/Signup page for ?invite=...)
// ---------------------------------------------------------------------------------------------
export async function handlePublicInviteLookup(req, res, next) {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token || token.length > 200) {
      return res.status(404).json({ message: 'This invitation link is invalid or has already been used.' });
    }
    const tokenHash = sha256(token);

    if (isMockDb()) {
      const mem = getMemStore();
      const m = [...mem.orgMembers.values()].find(
        row => row.invite_token_hash === tokenHash && row.status === 'pending',
      );
      if (!m) {
        return res.status(404).json({ message: 'This invitation link is invalid or has already been used.' });
      }
      const org = mem.organizations.get(m.org_id);
      const owner = org ? mem.users.get(org.owner_user_id) : null;
      return res.json({
        valid: true,
        orgId: m.org_id,
        orgName: org?.name || 'Workspace',
        ownerName: owner?.name || '',
        invitedEmail: m.email,
        displayName: m.display_name || '',
        role: m.role,
        greetingTemplate: m.greeting_template || '',
      });
    }

    const { rows } = await q(
      `SELECT m.org_id, m.email, m.display_name, m.role, m.greeting_template,
              o.name AS org_name, u.name AS owner_name
         FROM wm_org_members m
         JOIN wm_organizations o ON o.id = m.org_id
         JOIN wm_users u ON u.id = o.owner_user_id
        WHERE m.invite_token_hash = $1 AND m.status = 'pending'
        LIMIT 1`,
      [tokenHash],
    );
    const hit = rows[0];
    if (!hit) {
      return res.status(404).json({ message: 'This invitation link is invalid or has already been used.' });
    }
    return res.json({
      valid: true,
      orgId: hit.org_id,
      orgName: hit.org_name,
      ownerName: hit.owner_name || '',
      invitedEmail: hit.email,
      displayName: hit.display_name || '',
      role: hit.role,
      greetingTemplate: hit.greeting_template || '',
    });
  } catch (err) {
    next(err);
  }
}

// ---------------------------------------------------------------------------------------------
// Organizations & Workspace Switching
// ---------------------------------------------------------------------------------------------
orgsRouter.get('/', async (req, res, next) => {
  try {
    const ctx = await resolveWorkspaceContext(req.actor, req.org?.id);
    res.json({
      current: ctx.org,
      organizations: ctx.organizations,
      pendingInvites: ctx.pendingInvites,
    });
  } catch (err) {
    next(err);
  }
});

orgsRouter.post('/switch', json, async (req, res, next) => {
  try {
    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId.trim() : '';
    if (!UUID_RE.test(orgId)) {
      return res.status(400).json({ message: 'Select a valid organization workspace.' });
    }

    const ctx = await resolveWorkspaceContext(req.actor, orgId);
    if (ctx.org.id !== orgId) {
      return res.status(403).json({ message: 'You do not have active access to that organization.' });
    }

    if (req.auth?.via === 'cookie' && req.auth?.tokenHash) {
      await q(`UPDATE wm_browser_sessions SET active_org_id = $1 WHERE token_hash = $2`, [
        orgId,
        req.auth.tokenHash,
      ]);
    }

    const session = await sessionMeta(req.actor, orgId);
    res.json({ switched: true, session });
  } catch (err) {
    next(err);
  }
});

orgsRouter.patch('/current', json, async (req, res, next) => {
  try {
    if (!canManageMembers(req.org.role)) {
      return res.status(403).json({ message: 'Only organization owners or admins can rename the workspace.' });
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ message: 'Organization name must be between 2 and 80 characters.' });
    }

    if (isMockDb()) {
      const mem = getMemStore();
      const org = mem.organizations.get(req.org.id);
      if (!org) return res.status(404).json({ message: 'Organization not found.' });
      org.name = name;
    } else {
      await q(`UPDATE wm_organizations SET name = $1 WHERE id = $2`, [name, req.org.id]);
    }

    res.json({ id: req.org.id, name });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------------------------
// Team Members & Invitations
// ---------------------------------------------------------------------------------------------
orgsRouter.get('/current/members', async (req, res, next) => {
  try {
    const members = await listOrgMembers(req.org.id, req.actor.id);
    res.json({ orgId: req.org.id, orgName: req.org.name, members });
  } catch (err) {
    next(err);
  }
});

orgsRouter.post('/current/members', json, async (req, res, next) => {
  try {
    if (!canManageMembers(req.org.role)) {
      return res.status(403).json({ message: 'Only organization owners or admins can invite agents.' });
    }
    const body = req.body ?? {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const role = typeof body.role === 'string' ? body.role.trim().toLowerCase() : 'agent';
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const greetingTemplateRaw = typeof body.greetingTemplate === 'string' ? body.greetingTemplate.trim() : '';
    const greetingTemplate = greetingTemplateRaw || DEFAULT_AGENT_GREETING;

    if (!EMAIL_RE.test(email) || email.length > 254) {
      return res.status(400).json({ message: 'Enter a valid email address for the agent.' });
    }
    if (!INVITABLE_ROLES.includes(role)) {
      return res.status(400).json({ message: `Role must be one of: ${INVITABLE_ROLES.join(', ')}.` });
    }
    if (displayName.length > 80) {
      return res.status(400).json({ message: 'Agent display name must be 80 characters or fewer.' });
    }
    if (greetingTemplate.length > 1000) {
      return res.status(400).json({ message: 'Greeting message template must be 1,000 characters or fewer.' });
    }

    const rawToken = newToken(24);
    const tokenHash = sha256(rawToken);
    let memberRow;

    if (isMockDb()) {
      const mem = getMemStore();
      const existing = [...mem.orgMembers.values()].find(
        m => m.org_id === req.org.id && m.email.toLowerCase() === email,
      );
      if (existing && existing.role === 'owner') {
        return res.status(409).json({ message: 'The organization owner is already in this workspace.' });
      }
      if (existing && existing.status === 'active') {
        return res.status(409).json({ message: `${email} is already an active member of this organization.` });
      }
      const existingUser = [...mem.users.values()].find(u => u.email.toLowerCase() === email);
      const now = new Date().toISOString();
      if (existing) {
        existing.user_id = existingUser?.id || null;
        existing.display_name = displayName || existingUser?.name || existing.display_name || '';
        existing.role = role;
        existing.greeting_template = greetingTemplate;
        existing.status = 'pending';
        existing.invite_token_hash = tokenHash;
        existing.invited_by = req.actor.id;
        existing.invited_at = now;
        existing.updated_at = now;
        memberRow = { ...existing, account_name: existingUser?.name || '' };
      } else {
        const created = {
          id: randomUUID(),
          org_id: req.org.id,
          user_id: existingUser?.id || null,
          email,
          display_name: displayName || existingUser?.name || '',
          role,
          greeting_template: greetingTemplate,
          status: 'pending',
          invite_token_hash: tokenHash,
          invited_by: req.actor.id,
          invited_at: now,
          joined_at: null,
          updated_at: now,
        };
        mem.orgMembers.set(created.id, created);
        memberRow = { ...created, account_name: existingUser?.name || '' };
      }
    } else {
      const { rows: existingUsers } = await q(
        `SELECT id, name FROM wm_users WHERE lower(email) = $1 LIMIT 1`,
        [email],
      );
      const existingUser = existingUsers[0] || null;
      const { rows: existingMembers } = await q(
        `SELECT id, role, status FROM wm_org_members WHERE org_id = $1 AND lower(email) = $2 LIMIT 1`,
        [req.org.id, email],
      );
      const existing = existingMembers[0];
      if (existing && existing.role === 'owner') {
        return res.status(409).json({ message: 'The organization owner is already in this workspace.' });
      }
      if (existing && existing.status === 'active') {
        return res.status(409).json({ message: `${email} is already an active member of this organization.` });
      }

      if (existing) {
        const { rows } = await q(
          `UPDATE wm_org_members
              SET user_id = $1,
                  display_name = $2,
                  role = $3,
                  greeting_template = $4,
                  status = 'pending',
                  invite_token_hash = $5,
                  invited_by = $6,
                  invited_at = now(),
                  updated_at = now()
            WHERE id = $7
            RETURNING *`,
          [existingUser?.id || null, displayName || existingUser?.name || '', role, greetingTemplate, tokenHash, req.actor.id, existing.id],
        );
        memberRow = { ...rows[0], account_name: existingUser?.name || '' };
      } else {
        const { rows } = await q(
          `INSERT INTO wm_org_members (
             id, org_id, user_id, email, display_name, role, greeting_template, status, invite_token_hash, invited_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9)
           RETURNING *`,
          [
            randomUUID(),
            req.org.id,
            existingUser?.id || null,
            email,
            displayName || existingUser?.name || '',
            role,
            greetingTemplate,
            tokenHash,
            req.actor.id,
          ],
        );
        memberRow = { ...rows[0], account_name: existingUser?.name || '' };
      }
    }

    const inviteUrl = buildInviteUrl(req, rawToken);
    const emailResult = await sendInviteEmail({
      to: email,
      orgName: req.org.name,
      inviterName: req.actor.name || req.actor.email,
      role,
      inviteUrl,
      greetingTemplate,
    });

    res.status(201).json({
      member: formatMember(memberRow, req.actor.id),
      inviteUrl,
      emailSent: emailResult.sent,
    });
  } catch (err) {
    next(err);
  }
});

orgsRouter.patch('/current/members/:memberId', json, async (req, res, next) => {
  try {
    const member = await getMemberById(req.org.id, req.params.memberId);
    if (!member) return res.status(404).json({ message: 'Team member not found.' });

    const isSelf = member.user_id && member.user_id === req.actor.id;
    const body = req.body ?? {};

    const wantsRoleOrStatusChange = body.role !== undefined || body.status !== undefined || body.resend === true;
    const isAdmin = canManageMembers(req.org.role);
    const isSupervisorEditingSubordinate =
      req.org.role === 'supervisor' && (member.role === 'agent' || member.role === 'viewer');

    if (wantsRoleOrStatusChange && !isAdmin) {
      return res.status(403).json({ message: 'Only organization owners or admins can change roles or status.' });
    }
    if (!isAdmin && !isSupervisorEditingSubordinate && !(isSelf && req.org.role !== 'viewer')) {
      return res.status(403).json({ message: 'You do not have permission to edit this team member.' });
    }

    let nextRole = member.role;
    if (body.role !== undefined) {
      if (member.role === 'owner') {
        return res.status(400).json({ message: 'The organization owner role cannot be reassigned.' });
      }
      const role = typeof body.role === 'string' ? body.role.trim().toLowerCase() : '';
      if (!INVITABLE_ROLES.includes(role)) {
        return res.status(400).json({ message: `Role must be one of: ${INVITABLE_ROLES.join(', ')}.` });
      }
      nextRole = role;
    }

    let nextStatus = member.status;
    if (body.status !== undefined) {
      if (member.role === 'owner') {
        return res.status(400).json({ message: 'The organization owner cannot be suspended.' });
      }
      const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
      if (!['active', 'suspended', 'pending'].includes(status)) {
        return res.status(400).json({ message: 'Invalid member status.' });
      }
      nextStatus = status;
    }

    let nextDisplayName = member.display_name;
    if (body.displayName !== undefined) {
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
      if (displayName.length > 80) {
        return res.status(400).json({ message: 'Agent display name must be 80 characters or fewer.' });
      }
      nextDisplayName = displayName;
    }

    let nextGreeting = member.greeting_template;
    if (body.greetingTemplate !== undefined) {
      const tpl = typeof body.greetingTemplate === 'string' ? body.greetingTemplate.trim() : '';
      if (tpl.length > 1000) {
        return res.status(400).json({ message: 'Greeting message template must be 1,000 characters or fewer.' });
      }
      nextGreeting = tpl;
    }

    let inviteUrl = null;
    let emailSent = false;
    let nextTokenHash = member.invite_token_hash;
    if (body.resend === true && nextStatus === 'pending') {
      const rawToken = newToken(24);
      nextTokenHash = sha256(rawToken);
      inviteUrl = buildInviteUrl(req, rawToken);
      const emailResult = await sendInviteEmail({
        to: member.email,
        orgName: req.org.name,
        inviterName: req.actor.name || req.actor.email,
        role: nextRole,
        inviteUrl,
        greetingTemplate: nextGreeting,
      });
      emailSent = emailResult.sent;
    }

    if (isMockDb()) {
      const mem = getMemStore();
      const target = mem.orgMembers.get(member.id);
      target.role = nextRole;
      target.status = nextStatus;
      target.display_name = nextDisplayName;
      target.greeting_template = nextGreeting;
      target.invite_token_hash = nextTokenHash;
      target.updated_at = new Date().toISOString();
      const account = target.user_id ? mem.users.get(target.user_id) : null;
      return res.json({
        member: formatMember({ ...target, account_name: account?.name || '' }, req.actor.id),
        ...(inviteUrl ? { inviteUrl, emailSent } : {}),
      });
    }

    const { rows } = await q(
      `UPDATE wm_org_members
          SET role = $1,
              status = $2,
              display_name = $3,
              greeting_template = $4,
              invite_token_hash = $5,
              updated_at = now()
        WHERE id = $6 AND org_id = $7
        RETURNING *`,
      [nextRole, nextStatus, nextDisplayName, nextGreeting, nextTokenHash, member.id, req.org.id],
    );
    const updated = { ...rows[0], account_name: member.account_name || '' };
    res.json({
      member: formatMember(updated, req.actor.id),
      ...(inviteUrl ? { inviteUrl, emailSent } : {}),
    });
  } catch (err) {
    next(err);
  }
});

orgsRouter.delete('/current/members/:memberId', async (req, res, next) => {
  try {
    const member = await getMemberById(req.org.id, req.params.memberId);
    if (!member) return res.status(404).json({ message: 'Team member not found.' });
    if (member.role === 'owner') {
      return res.status(400).json({ message: 'The organization owner cannot be removed.' });
    }

    const isSelf = member.user_id && member.user_id === req.actor.id;
    if (!canManageMembers(req.org.role) && !isSelf) {
      return res.status(403).json({ message: 'Only organization owners or admins can remove members.' });
    }

    if (isMockDb()) {
      const mem = getMemStore();
      mem.orgMembers.delete(member.id);
      for (const assignment of mem.chatAssignments.values()) {
        if (assignment.org_id === req.org.id && assignment.assigned_member_id === member.id) {
          assignment.assigned_member_id = null;
        }
      }
      for (const bs of mem.browserSessions.values()) {
        if (bs.user_id === member.user_id && bs.active_org_id === req.org.id) {
          bs.active_org_id = null;
        }
      }
    } else {
      await q(`DELETE FROM wm_org_members WHERE id = $1 AND org_id = $2`, [member.id, req.org.id]);
      if (member.user_id) {
        await q(
          `UPDATE wm_browser_sessions SET active_org_id = NULL WHERE user_id = $1 AND active_org_id = $2`,
          [member.user_id, req.org.id],
        );
      }
    }

    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------------------------
// Accepting & Declining Invitations
// ---------------------------------------------------------------------------------------------
async function findPendingInviteByMemberId(memberId, actor) {
  if (!UUID_RE.test(memberId)) return null;
  const lowerEmail = String(actor.email || '').toLowerCase();
  if (isMockDb()) {
    const mem = getMemStore();
    const m = mem.orgMembers.get(memberId);
    if (!m || m.status !== 'pending') return null;
    if (m.user_id !== actor.id && m.email.toLowerCase() !== lowerEmail) return null;
    return m;
  }
  const { rows } = await q(
    `SELECT * FROM wm_org_members
      WHERE id = $1 AND status = 'pending' AND (user_id = $2 OR lower(email) = $3)
      LIMIT 1`,
    [memberId, actor.id, lowerEmail],
  );
  return rows[0] || null;
}

async function activateInviteAndMaybeSwitch(req, member, switchToOrg) {
  const now = new Date().toISOString();
  if (isMockDb()) {
    const mem = getMemStore();
    const target = mem.orgMembers.get(member.id);
    if (target) {
      target.user_id = req.actor.id;
      target.status = 'active';
      target.invite_token_hash = null;
      target.joined_at = target.joined_at || now;
      target.updated_at = now;
    }
  } else {
    await q(
      `UPDATE wm_org_members
          SET user_id = $1,
              status = 'active',
              invite_token_hash = NULL,
              joined_at = COALESCE(joined_at, now()),
              updated_at = now()
        WHERE id = $2`,
      [req.actor.id, member.id],
    );
  }

  if (switchToOrg && req.auth?.via === 'cookie' && req.auth?.tokenHash) {
    await q(`UPDATE wm_browser_sessions SET active_org_id = $1 WHERE token_hash = $2`, [
      member.org_id,
      req.auth.tokenHash,
    ]);
  }
  return sessionMeta(req.actor, switchToOrg ? member.org_id : req.org?.id);
}

orgsRouter.post('/invitations/accept-token', json, async (req, res, next) => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!rawToken || rawToken.length > 200) {
      return res.status(400).json({ message: 'Invalid invitation token.' });
    }
    const tokenHash = sha256(rawToken);
    const lowerEmail = String(req.actor.email || '').toLowerCase();

    let invite = null;
    if (isMockDb()) {
      const mem = getMemStore();
      invite = [...mem.orgMembers.values()].find(
        m => m.invite_token_hash === tokenHash && m.status === 'pending',
      ) || null;
    } else {
      const { rows } = await q(
        `SELECT * FROM wm_org_members WHERE invite_token_hash = $1 AND status = 'pending' LIMIT 1`,
        [tokenHash],
      );
      invite = rows[0] || null;
    }

    if (!invite) {
      return res.status(404).json({ message: 'This invitation link is invalid or has already been used.' });
    }
    if (invite.email.toLowerCase() !== lowerEmail) {
      return res.status(403).json({
        message: `This invitation belongs to ${invite.email}. Sign in with that email address to accept it.`,
      });
    }

    const switchToOrg = req.body?.switchToOrg !== false;
    const session = await activateInviteAndMaybeSwitch(req, invite, switchToOrg);
    res.json({ accepted: true, orgId: invite.org_id, session });
  } catch (err) {
    next(err);
  }
});

orgsRouter.post('/invitations/:memberId/accept', json, async (req, res, next) => {
  try {
    const invite = await findPendingInviteByMemberId(req.params.memberId, req.actor);
    if (!invite) return res.status(404).json({ message: 'Invitation not found or already handled.' });
    const switchToOrg = req.body?.switchToOrg !== false;
    const session = await activateInviteAndMaybeSwitch(req, invite, switchToOrg);
    res.json({ accepted: true, orgId: invite.org_id, session });
  } catch (err) {
    next(err);
  }
});

orgsRouter.post('/invitations/:memberId/decline', async (req, res, next) => {
  try {
    const invite = await findPendingInviteByMemberId(req.params.memberId, req.actor);
    if (!invite) return res.status(404).json({ message: 'Invitation not found or already handled.' });

    if (isMockDb()) {
      const mem = getMemStore();
      const target = mem.orgMembers.get(invite.id);
      if (target) {
        target.status = 'declined';
        target.invite_token_hash = null;
        target.updated_at = new Date().toISOString();
      }
    } else {
      await q(
        `UPDATE wm_org_members SET status = 'declined', invite_token_hash = NULL, updated_at = now() WHERE id = $1`,
        [invite.id],
      );
    }
    res.json({ declined: true, session: await sessionMeta(req.actor, req.org?.id) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------------------------
// Chat Assignments & Team Status (org-scoped, synced over WebSocket)
// ---------------------------------------------------------------------------------------------
orgsRouter.get('/chats/assignments', async (req, res, next) => {
  try {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    if (!sessionId) return res.status(400).json({ message: 'sessionId is required.' });
    if (!(await sessionBelongsToWorkspace(sessionId, req.user.id))) {
      return res.status(404).json({ message: 'Session not found.' });
    }

    if (isMockDb()) {
      const mem = getMemStore();
      const assignments = [];
      for (const a of mem.chatAssignments.values()) {
        if (a.org_id === req.org.id && a.session_id === sessionId) {
          const item = await getEnrichedAssignment(req.org.id, sessionId, a.chat_id);
          if (item) assignments.push(item);
        }
      }
      return res.json({ sessionId, assignments });
    }

    const { rows } = await q(
      `SELECT a.org_id, a.session_id, a.chat_id, a.assigned_member_id, a.status,
              a.greeting_sent_at, a.updated_at,
              m.user_id AS assigned_user_id, m.display_name, m.email AS assigned_email,
              m.role AS assigned_role, u.name AS account_name
         FROM wm_chat_assignments a
         LEFT JOIN wm_org_members m ON m.id = a.assigned_member_id AND m.org_id = a.org_id
         LEFT JOIN wm_users u ON u.id = m.user_id
        WHERE a.org_id = $1 AND a.session_id = $2`,
      [req.org.id, sessionId],
    );
    const assignments = rows.map(r => ({
      orgId: r.org_id,
      sessionId: r.session_id,
      chatId: r.chat_id,
      assignedMemberId: r.assigned_member_id || null,
      assignedUserId: r.assigned_user_id || null,
      assignedName: r.assigned_member_id ? r.display_name || r.account_name || r.assigned_email : null,
      assignedEmail: r.assigned_email || null,
      assignedRole: r.assigned_role || null,
      status: r.status || 'open',
      greetingSentAt: r.greeting_sent_at || null,
      updatedAt: r.updated_at,
    }));
    res.json({ sessionId, assignments });
  } catch (err) {
    next(err);
  }
});

orgsRouter.put('/chats/assignment', json, async (req, res, next) => {
  try {
    if (!canOperateChats(req.org.role)) {
      return res.status(403).json({ message: 'Viewers cannot modify chat assignments or status.' });
    }
    const body = req.body ?? {};
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';
    if (!sessionId || !chatId || chatId.length > 200) {
      return res.status(400).json({ message: 'Valid sessionId and chatId are required.' });
    }
    if (!(await sessionBelongsToWorkspace(sessionId, req.user.id))) {
      return res.status(404).json({ message: 'Session not found.' });
    }

    const existing = await getEnrichedAssignment(req.org.id, sessionId, chatId);

    let nextMemberId = existing ? existing.assignedMemberId : null;
    if (body.assignedMemberId !== undefined) {
      if (body.assignedMemberId === null || body.assignedMemberId === '') {
        if (!canAssignOthers(req.org.role) && existing?.assignedMemberId && existing.assignedMemberId !== req.org.memberId) {
          return res.status(403).json({ message: 'Only admins or supervisors can unassign chats owned by other agents.' });
        }
        nextMemberId = null;
      } else {
        const targetId = String(body.assignedMemberId).trim();
        if (!UUID_RE.test(targetId)) return res.status(400).json({ message: 'Invalid assignee.' });
        if (!canAssignOthers(req.org.role) && targetId !== req.org.memberId) {
          return res.status(403).json({ message: 'Only admins or supervisors can assign chats to other teammates.' });
        }
        const targetMember = await getMemberById(req.org.id, targetId);
        if (!targetMember || targetMember.status !== 'active') {
          return res.status(400).json({ message: 'Selected assignee must be an active member of this organization.' });
        }
        nextMemberId = targetId;
      }
    }

    let nextStatus = existing?.status || 'open';
    if (body.status !== undefined) {
      const s = String(body.status).trim().toLowerCase();
      if (!CHAT_STATUSES.has(s)) return res.status(400).json({ message: 'Invalid chat status.' });
      nextStatus = s;
    }

    const markGreetingSent = body.markGreetingSent === true;
    const now = new Date().toISOString();

    if (isMockDb()) {
      const mem = getMemStore();
      const key = `${req.org.id}:${sessionId}:${chatId}`;
      const current = mem.chatAssignments.get(key);
      mem.chatAssignments.set(key, {
        org_id: req.org.id,
        session_id: sessionId,
        chat_id: chatId,
        assigned_member_id: nextMemberId,
        assigned_by: req.actor.id,
        status: nextStatus,
        greeting_sent_at: markGreetingSent ? now : current?.greeting_sent_at || null,
        updated_at: now,
      });
    } else {
      await q(
        `INSERT INTO wm_chat_assignments (
           org_id, session_id, chat_id, assigned_member_id, assigned_by, status, greeting_sent_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN now() ELSE NULL END, now())
         ON CONFLICT (org_id, session_id, chat_id) DO UPDATE SET
           assigned_member_id = EXCLUDED.assigned_member_id,
           assigned_by = EXCLUDED.assigned_by,
           status = EXCLUDED.status,
           greeting_sent_at = CASE WHEN $7 THEN now() ELSE wm_chat_assignments.greeting_sent_at END,
           updated_at = now()`,
        [req.org.id, sessionId, chatId, nextMemberId, req.actor.id, nextStatus, markGreetingSent],
      );
    }

    const assignment = await getEnrichedAssignment(req.org.id, sessionId, chatId);
    broadcastOrgEvent(req.org.id, 'org.chat_assignment', { assignment });
    res.json({ assignment });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------------------------
// Internal Team Notes (private to organization members, never sent to WhatsApp)
// ---------------------------------------------------------------------------------------------
orgsRouter.get('/chats/notes', async (req, res, next) => {
  try {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    const chatId = typeof req.query.chatId === 'string' ? req.query.chatId.trim() : '';
    if (!sessionId || !chatId) return res.status(400).json({ message: 'sessionId and chatId are required.' });
    if (!(await sessionBelongsToWorkspace(sessionId, req.user.id))) {
      return res.status(404).json({ message: 'Session not found.' });
    }

    if (isMockDb()) {
      const mem = getMemStore();
      const notes = [...mem.chatNotes.values()]
        .filter(n => n.org_id === req.org.id && n.session_id === sessionId && n.chat_id === chatId)
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(-100)
        .map(n => ({
          id: n.id,
          orgId: n.org_id,
          sessionId: n.session_id,
          chatId: n.chat_id,
          authorUserId: n.author_user_id,
          authorName: n.author_name,
          body: n.body,
          createdAt: n.created_at,
        }));
      return res.json({ notes });
    }

    const { rows } = await q(
      `SELECT id, org_id, session_id, chat_id, author_user_id, author_name, body, created_at
         FROM wm_chat_notes
        WHERE org_id = $1 AND session_id = $2 AND chat_id = $3
        ORDER BY created_at ASC
        LIMIT 100`,
      [req.org.id, sessionId, chatId],
    );
    res.json({
      notes: rows.map(r => ({
        id: r.id,
        orgId: r.org_id,
        sessionId: r.session_id,
        chatId: r.chat_id,
        authorUserId: r.author_user_id,
        authorName: r.author_name,
        body: r.body,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

orgsRouter.post('/chats/notes', json, async (req, res, next) => {
  try {
    if (!canOperateChats(req.org.role)) {
      return res.status(403).json({ message: 'Viewers cannot add internal team notes.' });
    }
    const body = req.body ?? {};
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';
    const text = typeof body.body === 'string' ? body.body.trim() : '';
    if (!sessionId || !chatId || chatId.length > 200) {
      return res.status(400).json({ message: 'Valid sessionId and chatId are required.' });
    }
    if (!text || text.length > 2000) {
      return res.status(400).json({ message: 'Note must be between 1 and 2,000 characters.' });
    }
    if (!(await sessionBelongsToWorkspace(sessionId, req.user.id))) {
      return res.status(404).json({ message: 'Session not found.' });
    }

    const id = randomUUID();
    const authorName = req.org.displayName || req.actor.name || req.actor.email;
    let note;

    if (isMockDb()) {
      const mem = getMemStore();
      const row = {
        id,
        org_id: req.org.id,
        session_id: sessionId,
        chat_id: chatId,
        author_user_id: req.actor.id,
        author_name: authorName,
        body: text,
        created_at: new Date().toISOString(),
      };
      mem.chatNotes.set(id, row);
      note = {
        id: row.id,
        orgId: row.org_id,
        sessionId: row.session_id,
        chatId: row.chat_id,
        authorUserId: row.author_user_id,
        authorName: row.author_name,
        body: row.body,
        createdAt: row.created_at,
      };
    } else {
      const { rows } = await q(
        `INSERT INTO wm_chat_notes (id, org_id, session_id, chat_id, author_user_id, author_name, body)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, org_id, session_id, chat_id, author_user_id, author_name, body, created_at`,
        [id, req.org.id, sessionId, chatId, req.actor.id, authorName, text],
      );
      const r = rows[0];
      note = {
        id: r.id,
        orgId: r.org_id,
        sessionId: r.session_id,
        chatId: r.chat_id,
        authorUserId: r.author_user_id,
        authorName: r.author_name,
        body: r.body,
        createdAt: r.created_at,
      };
    }

    broadcastOrgEvent(req.org.id, 'org.chat_note', { action: 'created', note });
    res.status(201).json({ note });
  } catch (err) {
    next(err);
  }
});

orgsRouter.delete('/chats/notes/:noteId', async (req, res, next) => {
  try {
    if (!UUID_RE.test(req.params.noteId)) return res.status(404).json({ message: 'Note not found.' });

    let existing = null;
    if (isMockDb()) {
      const mem = getMemStore();
      const row = mem.chatNotes.get(req.params.noteId);
      if (row && row.org_id === req.org.id) existing = row;
    } else {
      const { rows } = await q(
        `SELECT * FROM wm_chat_notes WHERE id = $1 AND org_id = $2 LIMIT 1`,
        [req.params.noteId, req.org.id],
      );
      existing = rows[0] || null;
    }

    if (!existing) return res.status(404).json({ message: 'Note not found.' });
    if (existing.author_user_id !== req.actor.id && !canManageMembers(req.org.role)) {
      return res.status(403).json({ message: 'You can only delete your own internal notes.' });
    }

    if (isMockDb()) {
      getMemStore().chatNotes.delete(existing.id);
    } else {
      await q(`DELETE FROM wm_chat_notes WHERE id = $1 AND org_id = $2`, [existing.id, req.org.id]);
    }

    broadcastOrgEvent(req.org.id, 'org.chat_note', {
      action: 'deleted',
      noteId: existing.id,
      sessionId: existing.session_id,
      chatId: existing.chat_id,
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
