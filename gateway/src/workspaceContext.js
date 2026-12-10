import { randomUUID } from 'node:crypto';
import { getMemStore, isMockDb, q } from './db.js';

export const ORG_ROLES = ['owner', 'admin', 'supervisor', 'agent', 'viewer'];
export const INVITABLE_ROLES = ['admin', 'supervisor', 'agent', 'viewer'];

export const DEFAULT_AGENT_GREETING =
  "Hi {{customer_name}}, I'm {{agent_name}} from {{org_name}}. How can I help you today?";

export const BASE_DENIED_PERMISSIONS = [
  'audit:read',
  'settings:read',
  'infra:read',
  'infra:write',
  'plugins:read',
  'plugins:write',
  'integrations:manage',
  'apikeys:manage',
];

export function roleCapabilities(orgRole) {
  if (orgRole === 'viewer') {
    return {
      dashboardRole: 'viewer',
      deniedPermissions: [...BASE_DENIED_PERMISSIONS],
    };
  }
  if (orgRole === 'agent') {
    return {
      dashboardRole: 'operator',
      deniedPermissions: [...BASE_DENIED_PERMISSIONS, 'sessions:write', 'webhooks:manage'],
    };
  }
  return {
    dashboardRole: 'operator',
    deniedPermissions: [...BASE_DENIED_PERMISSIONS],
  };
}

function defaultOrgName(user) {
  const base = String(user?.name || 'My').trim();
  return base.toLowerCase().endsWith('s') ? `${base}' Workspace` : `${base}'s Workspace`;
}

/**
 * Ensures the signed-in user has their own personal organization + owner membership row,
 * and links any pending email invitations addressed to their email to their user_id.
 */
export async function ensurePersonalOrg(user) {
  if (!user?.id) return null;
  const lowerEmail = String(user.email || '').trim().toLowerCase();

  if (isMockDb()) {
    const mem = getMemStore();
    let org = [...mem.organizations.values()].find(o => o.owner_user_id === user.id);
    if (!org) {
      org = {
        id: randomUUID(),
        owner_user_id: user.id,
        name: defaultOrgName(user),
        created_at: new Date().toISOString(),
      };
      mem.organizations.set(org.id, org);
    }

    let ownerMember = [...mem.orgMembers.values()].find(
      m => m.org_id === org.id && (m.user_id === user.id || m.email.toLowerCase() === lowerEmail),
    );
    if (!ownerMember) {
      const now = new Date().toISOString();
      ownerMember = {
        id: randomUUID(),
        org_id: org.id,
        user_id: user.id,
        email: lowerEmail,
        display_name: user.name || '',
        role: 'owner',
        greeting_template: DEFAULT_AGENT_GREETING,
        status: 'active',
        invite_token_hash: null,
        invited_by: user.id,
        invited_at: now,
        joined_at: now,
        updated_at: now,
      };
      mem.orgMembers.set(ownerMember.id, ownerMember);
    } else if (ownerMember.role !== 'owner' || ownerMember.status !== 'active' || ownerMember.user_id !== user.id) {
      ownerMember.role = 'owner';
      ownerMember.status = 'active';
      ownerMember.user_id = user.id;
    }

    if (lowerEmail) {
      for (const m of mem.orgMembers.values()) {
        if (!m.user_id && m.email.toLowerCase() === lowerEmail) {
          m.user_id = user.id;
        }
      }
    }
    return org;
  }

  let { rows: orgRows } = await q(`SELECT id, owner_user_id, name, created_at FROM wm_organizations WHERE owner_user_id = $1`, [
    user.id,
  ]);
  if (!orgRows[0]) {
    const inserted = await q(
      `INSERT INTO wm_organizations (id, owner_user_id, name)
       VALUES ($1, $2, $3)
       ON CONFLICT (owner_user_id) DO UPDATE SET name = wm_organizations.name
       RETURNING id, owner_user_id, name, created_at`,
      [randomUUID(), user.id, defaultOrgName(user)],
    );
    orgRows = inserted.rows;
  }
  const org = orgRows[0];

  await q(
    `INSERT INTO wm_org_members (
       id, org_id, user_id, email, display_name, role, greeting_template, status, invited_by, joined_at
     ) VALUES ($1, $2, $3, $4, $5, 'owner', $6, 'active', $3, now())
     ON CONFLICT (org_id, lower(email)) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       role = 'owner',
       status = 'active',
       joined_at = COALESCE(wm_org_members.joined_at, now())`,
    [randomUUID(), org.id, user.id, lowerEmail, user.name || '', DEFAULT_AGENT_GREETING],
  );

  if (lowerEmail) {
    await q(`UPDATE wm_org_members SET user_id = $1 WHERE lower(email) = $2 AND user_id IS NULL`, [user.id, lowerEmail]);
  }
  return org;
}

/**
 * Resolves all workspace memberships & pending invitations for `actorUser`,
 * selects `requestedOrgId` if active (or falls back to personal org), and resolves
 * the workspace owner's user row so sessions/OpenWA calls stay scoped cleanly.
 */
export async function resolveWorkspaceContext(actorUser, requestedOrgId = null) {
  const personalOrg = await ensurePersonalOrg(actorUser);
  const lowerEmail = String(actorUser.email || '').trim().toLowerCase();

  let membershipRows = [];
  if (isMockDb()) {
    const mem = getMemStore();
    membershipRows = [...mem.orgMembers.values()]
      .filter(m => m.user_id === actorUser.id || (lowerEmail && m.email.toLowerCase() === lowerEmail))
      .map(m => {
        const org = mem.organizations.get(m.org_id);
        const owner = org ? mem.users.get(org.owner_user_id) : null;
        if (!org || !owner) return null;
        return {
          member_id: m.id,
          org_id: org.id,
          org_name: org.name,
          owner_user_id: owner.id,
          owner_email: owner.email,
          owner_name: owner.name,
          owner_prefix: owner.name_prefix,
          role: m.role,
          status: m.status,
          display_name: m.display_name,
          greeting_template: m.greeting_template,
          invited_at: m.invited_at,
          joined_at: m.joined_at,
        };
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (a.owner_user_id === actorUser.id && b.owner_user_id !== actorUser.id) return -1;
        if (b.owner_user_id === actorUser.id && a.owner_user_id !== actorUser.id) return 1;
        return String(a.org_name).localeCompare(String(b.org_name));
      });
  } else {
    const { rows } = await q(
      `SELECT m.id AS member_id,
              o.id AS org_id,
              o.name AS org_name,
              o.owner_user_id,
              u.email AS owner_email,
              u.name AS owner_name,
              u.name_prefix AS owner_prefix,
              m.role,
              m.status,
              m.display_name,
              m.greeting_template,
              m.invited_at,
              m.joined_at
         FROM wm_org_members m
         JOIN wm_organizations o ON o.id = m.org_id
         JOIN wm_users u ON u.id = o.owner_user_id
        WHERE m.user_id = $1 OR ($2 <> '' AND lower(m.email) = $2)
        ORDER BY (o.owner_user_id = $1) DESC, o.created_at ASC`,
      [actorUser.id, lowerEmail],
    );
    membershipRows = rows;
  }

  const activeList = membershipRows.filter(r => r.status === 'active');
  const pendingList = membershipRows.filter(r => r.status === 'pending');

  const chosen =
    (requestedOrgId ? activeList.find(r => r.org_id === requestedOrgId) : null) ??
    activeList.find(r => r.org_id === personalOrg?.id) ??
    activeList[0];

  const workspaceOwner = chosen
    ? {
        id: chosen.owner_user_id,
        email: chosen.owner_email,
        name: chosen.owner_name,
        prefix: chosen.owner_prefix,
      }
    : {
        id: actorUser.id,
        email: actorUser.email,
        name: actorUser.name,
        prefix: actorUser.prefix,
      };

  const org = chosen
    ? {
        id: chosen.org_id,
        name: chosen.org_name,
        ownerUserId: chosen.owner_user_id,
        isPersonal: chosen.owner_user_id === actorUser.id,
        role: chosen.role,
        memberId: chosen.member_id,
        displayName: chosen.display_name || actorUser.name,
        greetingTemplate: chosen.greeting_template || DEFAULT_AGENT_GREETING,
      }
    : {
        id: personalOrg?.id ?? actorUser.id,
        name: defaultOrgName(actorUser),
        ownerUserId: actorUser.id,
        isPersonal: true,
        role: 'owner',
        memberId: actorUser.id,
        displayName: actorUser.name,
        greetingTemplate: DEFAULT_AGENT_GREETING,
      };

  const organizations = activeList.map(r => ({
    id: r.org_id,
    name: r.org_name,
    ownerUserId: r.owner_user_id,
    ownerName: r.owner_name,
    ownerEmail: r.owner_email,
    isPersonal: r.owner_user_id === actorUser.id,
    role: r.role,
    memberId: r.member_id,
    displayName: r.display_name || actorUser.name,
    greetingTemplate: r.greeting_template || '',
    joinedAt: r.joined_at,
  }));

  const pendingInvites = pendingList.map(r => ({
    memberId: r.member_id,
    orgId: r.org_id,
    orgName: r.org_name,
    ownerName: r.owner_name,
    ownerEmail: r.owner_email,
    role: r.role,
    greetingTemplate: r.greeting_template || '',
    invitedAt: r.invited_at,
  }));

  return { org, workspaceOwner, organizations, pendingInvites };
}
