import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Building2,
  Check,
  Copy,
  Edit3,
  MailPlus,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useToast } from '../hooks/useToast';
import { useRole } from '../hooks/useRole';
import { authApi, orgApi, type OrgMember } from '../services/api';
import type { OrgRole } from '../types/role';
import './Team.css';

const DEFAULT_GREETING =
  "Hi {{customer_name}}, I'm {{agent_name}} from {{org_name}}. How can I help you today?";

const ROLE_OPTIONS: Array<{ value: Exclude<OrgRole, 'owner'>; label: string; summary: string }> = [
  { value: 'admin', label: 'Admin', summary: 'Manage team members, greetings, WhatsApp lines & all chats' },
  { value: 'supervisor', label: 'Supervisor', summary: 'Assign chats across agents & edit agent greetings' },
  { value: 'agent', label: 'Agent', summary: 'Claim chats, send personal greeting, add internal notes' },
  { value: 'viewer', label: 'Viewer', summary: 'Read-only access to workspace conversations and status' },
];

const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  supervisor: 'Supervisor',
  agent: 'Agent',
  viewer: 'Viewer',
};

function renderGreetingPreview(template: string, agentName: string, orgName: string, roleLabel: string): string {
  const source = template.trim() || DEFAULT_GREETING;
  return source
    .replaceAll('{{customer_name}}', 'Alex')
    .replaceAll('{{agent_name}}', agentName || 'Agent')
    .replaceAll('{{org_name}}', orgName || 'Workspace')
    .replaceAll('{{agent_role}}', roleLabel);
}

export function Team() {
  const toast = useToast();
  const { workspace, organizations = [], pendingInvites = [], applySessionPayload } = useRole();

  const [members, setMembers] = useState<OrgMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);

  // Rename current org
  const [orgNameInput, setOrgNameInput] = useState(workspace?.orgName ?? '');
  const [savingOrgName, setSavingOrgName] = useState(false);

  // Invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<Exclude<OrgRole, 'owner'>>('agent');
  const [inviteGreeting, setInviteGreeting] = useState(DEFAULT_GREETING);
  const [inviting, setInviting] = useState(false);
  const [lastInviteLink, setLastInviteLink] = useState<{ email: string; url: string; emailSent: boolean } | null>(null);

  // My greeting & display name
  const [myDisplayName, setMyDisplayName] = useState(workspace?.displayName ?? '');
  const [myGreeting, setMyGreeting] = useState(workspace?.greetingTemplate || DEFAULT_GREETING);
  const [savingSelf, setSavingSelf] = useState(false);

  // Editing another member's greeting / name
  const [editingMember, setEditingMember] = useState<OrgMember | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editGreeting, setEditGreeting] = useState('');
  const [savingMemberId, setSavingMemberId] = useState<string | null>(null);

  const orgRole = workspace?.orgRole ?? 'owner';
  const isOrgAdmin = orgRole === 'owner' || orgRole === 'admin';
  const isSupervisor = orgRole === 'supervisor';
  const canEditGreetingFor = (m: OrgMember) =>
    isOrgAdmin || (isSupervisor && (m.role === 'agent' || m.role === 'viewer')) || (m.isCurrentActor && orgRole !== 'viewer');

  useEffect(() => {
    setOrgNameInput(workspace?.orgName ?? '');
    setMyDisplayName(workspace?.displayName ?? '');
    setMyGreeting(workspace?.greetingTemplate || DEFAULT_GREETING);
  }, [workspace?.orgId, workspace?.orgName, workspace?.displayName, workspace?.greetingTemplate]);

  const syncSessionFromServer = useCallback(async () => {
    const res = await authApi.getSession();
    if (!res.ok) return;
    const payload = await res.json().catch(() => null);
    if (payload && applySessionPayload) {
      applySessionPayload(payload);
    }
  }, [applySessionPayload]);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    try {
      const data = await orgApi.listMembers();
      setMembers(data.members);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load team members');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers, workspace?.orgId]);

  const handleSwitchOrg = async (orgId: string) => {
    if (orgId === workspace?.orgId) return;
    setSwitchingOrgId(orgId);
    try {
      const result = await orgApi.switchOrg(orgId);
      applySessionPayload?.(result.session, { bumpSocket: true, clearCache: true });
      setLastInviteLink(null);
      setEditingMember(null);
      toast.success(`Switched workspace to ${result.session.workspace?.orgName ?? 'organization'}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to switch organization');
    } finally {
      setSwitchingOrgId(null);
    }
  };

  const handleAcceptInvite = async (memberId: string, orgName: string) => {
    try {
      const result = await orgApi.acceptInvite(memberId, true);
      applySessionPayload?.(result.session, { bumpSocket: true, clearCache: true });
      toast.success(`Joined ${orgName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not accept invitation');
    }
  };

  const handleDeclineInvite = async (memberId: string, orgName: string) => {
    try {
      const result = await orgApi.declineInvite(memberId);
      applySessionPayload?.(result.session);
      toast.info(`Declined invitation from ${orgName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not decline invitation');
    }
  };

  const handleRenameOrg = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = orgNameInput.trim();
    if (trimmed.length < 2) {
      toast.error('Workspace name must be at least 2 characters');
      return;
    }
    setSavingOrgName(true);
    try {
      await orgApi.renameOrg(trimmed);
      await syncSessionFromServer();
      toast.success('Workspace name updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to rename workspace');
    } finally {
      setSavingOrgName(false);
    }
  };

  const handleInviteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) {
      toast.error('Enter the agent email address');
      return;
    }
    setInviting(true);
    try {
      const result = await orgApi.inviteMember({
        email: inviteEmail.trim(),
        role: inviteRole,
        displayName: inviteName.trim() || undefined,
        greetingTemplate: inviteGreeting.trim() || DEFAULT_GREETING,
      });
      setLastInviteLink({
        email: result.member.email,
        url: result.inviteUrl,
        emailSent: result.emailSent,
      });
      setInviteEmail('');
      setInviteName('');
      setInviteRole('agent');
      setInviteGreeting(DEFAULT_GREETING);
      await loadMembers();
      toast.success(
        result.emailSent
          ? `Invitation email sent to ${result.member.email}`
          : `Invitation ready for ${result.member.email}`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to invite agent');
    } finally {
      setInviting(false);
    }
  };

  const handleSaveSelfGreeting = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace?.memberId) return;
    setSavingSelf(true);
    try {
      await orgApi.updateMember(workspace.memberId, {
        displayName: myDisplayName.trim(),
        greetingTemplate: myGreeting.trim(),
      });
      await syncSessionFromServer();
      await loadMembers();
      toast.success('Your greeting template has been saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save greeting');
    } finally {
      setSavingSelf(false);
    }
  };

  const handleRoleChange = async (member: OrgMember, nextRole: Exclude<OrgRole, 'owner'>) => {
    setSavingMemberId(member.id);
    try {
      await orgApi.updateMember(member.id, { role: nextRole });
      await loadMembers();
      toast.success(`Updated role for ${member.displayName || member.email}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update role');
    } finally {
      setSavingMemberId(null);
    }
  };

  const handleResendInvite = async (member: OrgMember) => {
    setSavingMemberId(member.id);
    try {
      const result = await orgApi.updateMember(member.id, { resend: true });
      if (result.inviteUrl) {
        setLastInviteLink({
          email: member.email,
          url: result.inviteUrl,
          emailSent: Boolean(result.emailSent),
        });
      }
      toast.success('Fresh invitation link generated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to regenerate invite link');
    } finally {
      setSavingMemberId(null);
    }
  };

  const handleSaveMemberEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingMember) return;
    setSavingMemberId(editingMember.id);
    try {
      await orgApi.updateMember(editingMember.id, {
        displayName: editDisplayName.trim(),
        greetingTemplate: editGreeting.trim(),
      });
      if (editingMember.isCurrentActor) {
        await syncSessionFromServer();
      }
      setEditingMember(null);
      await loadMembers();
      toast.success('Agent settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save agent settings');
    } finally {
      setSavingMemberId(null);
    }
  };

  const handleRemoveMember = async (member: OrgMember) => {
    setSavingMemberId(member.id);
    try {
      await orgApi.removeMember(member.id);
      if (member.isCurrentActor) {
        await syncSessionFromServer();
        toast.info(`Left ${workspace?.orgName ?? 'organization'}`);
      } else {
        await loadMembers();
        toast.success(`Removed ${member.displayName || member.email}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove member');
    } finally {
      setSavingMemberId(null);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy to clipboard');
    }
  };

  return (
    <div className="team-page page-container">
      <PageHeader
        title="Team & Organizations"
        subtitle="Manage your team workspaces, invite agents by email, assign roles, and customize per-agent greeting templates."
      />

      {pendingInvites.length > 0 && (
        <section className="team-card team-invites-banner" aria-label="Pending organization invitations">
          <div className="team-card-header">
            <div className="team-card-title-row">
              <MailPlus size={18} aria-hidden="true" />
              <h2>Pending Organization Invitations ({pendingInvites.length})</h2>
            </div>
            <p className="team-card-subtitle">
              Your email was invited to collaborate in these organizations. Accept to switch into their shared inbox.
            </p>
          </div>
          <div className="team-invite-list">
            {pendingInvites.map(inv => (
              <div key={inv.memberId} className="team-invite-row">
                <div className="team-invite-info">
                  <div className="team-invite-org">{inv.orgName}</div>
                  <div className="team-invite-meta">
                    Invited by {inv.ownerName || inv.ownerEmail} · Role: {ROLE_LABELS[inv.role]}
                  </div>
                </div>
                <div className="team-invite-actions">
                  <button
                    type="button"
                    className="team-btn-primary"
                    onClick={() => handleAcceptInvite(inv.memberId, inv.orgName)}
                  >
                    <Check size={15} aria-hidden="true" />
                    <span>Accept &amp; Open</span>
                  </button>
                  <button
                    type="button"
                    className="team-btn-secondary"
                    onClick={() => handleDeclineInvite(inv.memberId, inv.orgName)}
                  >
                    <span>Decline</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="team-grid">
        <section className="team-card" aria-label="Your organizations">
          <div className="team-card-header">
            <div className="team-card-title-row">
              <Building2 size={18} aria-hidden="true" />
              <h2>Your Organizations ({organizations.length})</h2>
            </div>
            <p className="team-card-subtitle">
              Every account includes a personal workspace plus every organization you have joined.
            </p>
          </div>

          <div className="team-org-list">
            {organizations.map(org => {
              const isCurrent = org.id === workspace?.orgId;
              return (
                <div key={org.id} className={`team-org-row ${isCurrent ? 'active' : ''}`}>
                  <div className="team-org-meta">
                    <div className="team-org-name-line">
                      <span className="team-org-name">{org.name}</span>
                      {org.isPersonal && <span className="team-org-kind">Personal</span>}
                    </div>
                    <div className="team-org-sub">
                      Role: {ROLE_LABELS[org.role]} · Owner: {org.ownerName || org.ownerEmail}
                    </div>
                  </div>
                  <div className="team-org-action">
                    {isCurrent ? (
                      <span className="team-current-tag">
                        <UserCheck size={14} aria-hidden="true" />
                        <span>Active</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="team-btn-secondary"
                        disabled={switchingOrgId === org.id}
                        onClick={() => handleSwitchOrg(org.id)}
                      >
                        {switchingOrgId === org.id ? 'Switching...' : 'Switch'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {isOrgAdmin && (
            <form className="team-rename-form" onSubmit={handleRenameOrg}>
              <label htmlFor="team-org-name-input">Active organization name</label>
              <div className="team-inline-row">
                <input
                  id="team-org-name-input"
                  type="text"
                  value={orgNameInput}
                  onChange={e => setOrgNameInput(e.target.value)}
                  maxLength={80}
                  placeholder="e.g. Acme Customer Support"
                />
                <button type="submit" className="team-btn-secondary" disabled={savingOrgName}>
                  {savingOrgName ? 'Saving...' : 'Save Name'}
                </button>
              </div>
            </form>
          )}
        </section>

        {orgRole !== 'viewer' && (
          <section className="team-card" aria-label="Your chat greeting">
            <div className="team-card-header">
              <div className="team-card-title-row">
                <Sparkles size={18} aria-hidden="true" />
                <h2>Your Greeting in {workspace?.orgName || 'Workspace'}</h2>
              </div>
              <p className="team-card-subtitle">
                Used by the one-click Greeting Quick-Bar inside Chats. Variables:{' '}
                <code>{'{{customer_name}}'}</code>, <code>{'{{agent_name}}'}</code>, <code>{'{{org_name}}'}</code>.
              </p>
            </div>

            <form className="team-form" onSubmit={handleSaveSelfGreeting}>
              <div className="team-field">
                <label htmlFor="team-self-name">Agent display name</label>
                <input
                  id="team-self-name"
                  type="text"
                  value={myDisplayName}
                  onChange={e => setMyDisplayName(e.target.value)}
                  maxLength={80}
                  placeholder="How customers and teammates see you"
                />
              </div>
              <div className="team-field">
                <label htmlFor="team-self-greeting">Greeting template</label>
                <textarea
                  id="team-self-greeting"
                  rows={3}
                  value={myGreeting}
                  onChange={e => setMyGreeting(e.target.value)}
                  maxLength={1000}
                  placeholder={DEFAULT_GREETING}
                />
              </div>
              <div className="team-preview-box">
                <span className="team-preview-label">Preview:</span>
                <span>
                  {renderGreetingPreview(
                    myGreeting,
                    myDisplayName || workspace?.displayName || 'Agent',
                    workspace?.orgName || 'Workspace',
                    ROLE_LABELS[orgRole],
                  )}
                </span>
              </div>
              <div className="team-form-actions">
                <button type="submit" className="team-btn-primary" disabled={savingSelf}>
                  {savingSelf ? 'Saving...' : 'Save My Greeting'}
                </button>
              </div>
            </form>
          </section>
        )}
      </div>

      {isOrgAdmin && (
        <section className="team-card" aria-label="Invite agent by email">
          <div className="team-card-header">
            <div className="team-card-title-row">
              <MailPlus size={18} aria-hidden="true" />
              <h2>Invite an Agent by Email</h2>
            </div>
            <p className="team-card-subtitle">
              Invited teammates keep their own WhatsMefy login and see this organization automatically in their workspace
              switcher.
            </p>
          </div>

          <form className="team-invite-form" onSubmit={handleInviteSubmit}>
            <div className="team-invite-fields">
              <div className="team-field">
                <label htmlFor="team-invite-email">Agent email</label>
                <input
                  id="team-invite-email"
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={e => setInviteEmail(e.target.value)}
                  placeholder="agent@company.com"
                />
              </div>
              <div className="team-field">
                <label htmlFor="team-invite-name">Display name (optional)</label>
                <input
                  id="team-invite-name"
                  type="text"
                  value={inviteName}
                  onChange={e => setInviteName(e.target.value)}
                  maxLength={80}
                  placeholder="e.g. Sarah Support"
                />
              </div>
              <div className="team-field">
                <label htmlFor="team-invite-role">Role</label>
                <select
                  id="team-invite-role"
                  value={inviteRole}
                  onChange={e => setInviteRole(e.target.value as Exclude<OrgRole, 'owner'>)}
                >
                  {ROLE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="team-role-hint">
              <Shield size={14} aria-hidden="true" />
              <span>{ROLE_OPTIONS.find(r => r.value === inviteRole)?.summary}</span>
            </div>

            <div className="team-field">
              <label htmlFor="team-invite-greeting">Agent greeting template</label>
              <textarea
                id="team-invite-greeting"
                rows={2}
                value={inviteGreeting}
                onChange={e => setInviteGreeting(e.target.value)}
                maxLength={1000}
                placeholder={DEFAULT_GREETING}
              />
            </div>

            <div className="team-form-actions">
              <button type="submit" className="team-btn-primary" disabled={inviting}>
                <MailPlus size={15} aria-hidden="true" />
                <span>{inviting ? 'Inviting...' : 'Send Invite & Generate Link'}</span>
              </button>
            </div>
          </form>

          {lastInviteLink && (
            <div className="team-invite-link-box" role="status">
              <div className="team-invite-link-copy">
                <strong>
                  {lastInviteLink.emailSent
                    ? `Email sent to ${lastInviteLink.email}`
                    : `Invite created for ${lastInviteLink.email}`}
                </strong>
                <span>
                  Share this direct link (or ask them to sign up/sign in with {lastInviteLink.email}):
                </span>
                <code className="team-invite-url">{lastInviteLink.url}</code>
              </div>
              <button
                type="button"
                className="team-btn-secondary"
                onClick={() => copyText(lastInviteLink.url, 'Invite link')}
              >
                <Copy size={14} aria-hidden="true" />
                <span>Copy Link</span>
              </button>
            </div>
          )}
        </section>
      )}

      <section className="team-card" aria-label="Team members directory">
        <div className="team-card-header team-directory-head">
          <div>
            <div className="team-card-title-row">
              <Users size={18} aria-hidden="true" />
              <h2>Team Members in {workspace?.orgName || 'Workspace'} ({members.length})</h2>
            </div>
            <p className="team-card-subtitle">
              Roles and greeting templates apply across the shared Chats inbox.
            </p>
          </div>
          <button type="button" className="team-btn-secondary" onClick={() => loadMembers()} disabled={loading}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="team-table-wrap">
          <table className="team-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Role</th>
                <th>Status</th>
                <th>Greeting Template</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {members.map(member => (
                <tr key={member.id}>
                  <td>
                    <div className="team-member-name">
                      <span>{member.displayName || member.email}</span>
                      {member.isCurrentActor && <span className="team-you-tag">You</span>}
                    </div>
                    <div className="team-member-email">{member.email}</div>
                  </td>
                  <td>
                    {isOrgAdmin && !member.isOwner ? (
                      <select
                        aria-label={`Role for ${member.displayName || member.email}`}
                        value={member.role}
                        disabled={savingMemberId === member.id}
                        onChange={e => handleRoleChange(member, e.target.value as Exclude<OrgRole, 'owner'>)}
                      >
                        {ROLE_OPTIONS.map(opt => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="team-role-text">{ROLE_LABELS[member.role]}</span>
                    )}
                  </td>
                  <td>
                    <span className={`team-status-dot status-${member.status}`}>
                      {member.status === 'active'
                        ? 'Active'
                        : member.status === 'pending'
                          ? 'Pending'
                          : member.status === 'declined'
                            ? 'Declined'
                            : 'Suspended'}
                    </span>
                  </td>
                  <td>
                    <div className="team-greeting-snippet" title={member.greetingTemplate}>
                      {member.greetingTemplate || DEFAULT_GREETING}
                    </div>
                  </td>
                  <td>
                    <div className="team-row-actions">
                      {canEditGreetingFor(member) && (
                        <button
                          type="button"
                          className="team-icon-btn"
                          title="Edit greeting & display name"
                          aria-label={`Edit ${member.displayName || member.email}`}
                          onClick={() => {
                            setEditingMember(member);
                            setEditDisplayName(member.displayName || member.accountName || '');
                            setEditGreeting(member.greetingTemplate || DEFAULT_GREETING);
                          }}
                        >
                          <Edit3 size={15} aria-hidden="true" />
                        </button>
                      )}
                      {isOrgAdmin && member.status === 'pending' && (
                        <button
                          type="button"
                          className="team-icon-btn"
                          title="Generate new invite link"
                          aria-label={`Regenerate invite link for ${member.email}`}
                          disabled={savingMemberId === member.id}
                          onClick={() => handleResendInvite(member)}
                        >
                          <RefreshCw size={15} aria-hidden="true" />
                        </button>
                      )}
                      {!member.isOwner && (isOrgAdmin || member.isCurrentActor) && (
                        <button
                          type="button"
                          className="team-icon-btn danger"
                          title={member.isCurrentActor ? 'Leave organization' : 'Remove member'}
                          aria-label={
                            member.isCurrentActor
                              ? `Leave ${workspace?.orgName}`
                              : `Remove ${member.displayName || member.email}`
                          }
                          disabled={savingMemberId === member.id}
                          onClick={() => handleRemoveMember(member)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && members.length === 0 && (
                <tr>
                  <td colSpan={5} className="team-empty-cell">
                    No team members found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {editingMember && (
          <form className="team-edit-drawer" onSubmit={handleSaveMemberEdit}>
            <div className="team-edit-head">
              <h3>Edit Agent Settings: {editingMember.displayName || editingMember.email}</h3>
              <button type="button" className="team-btn-secondary" onClick={() => setEditingMember(null)}>
                Cancel
              </button>
            </div>
            <div className="team-invite-fields">
              <div className="team-field">
                <label htmlFor="team-edit-name">Display name</label>
                <input
                  id="team-edit-name"
                  type="text"
                  value={editDisplayName}
                  onChange={e => setEditDisplayName(e.target.value)}
                  maxLength={80}
                />
              </div>
              <div className="team-field team-field-wide">
                <label htmlFor="team-edit-greeting">Greeting template</label>
                <textarea
                  id="team-edit-greeting"
                  rows={2}
                  value={editGreeting}
                  onChange={e => setEditGreeting(e.target.value)}
                  maxLength={1000}
                />
              </div>
            </div>
            <div className="team-form-actions">
              <button type="submit" className="team-btn-primary" disabled={savingMemberId === editingMember.id}>
                {savingMemberId === editingMember.id ? 'Saving...' : 'Save Agent Settings'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

export default Team;
