// Role types for RBAC
export type UserRole = 'admin' | 'operator' | 'viewer';
export type OrgRole = 'owner' | 'admin' | 'supervisor' | 'agent' | 'viewer';

export interface WorkspaceInfo {
  orgId: string;
  orgName: string;
  orgRole: OrgRole;
  isPersonal: boolean;
  memberId: string;
  displayName: string;
  greetingTemplate: string;
  ownerUserId: string;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  ownerUserId: string;
  ownerName: string;
  ownerEmail: string;
  isPersonal: boolean;
  role: OrgRole;
  memberId: string;
  displayName: string;
  greetingTemplate: string;
  joinedAt: string | null;
}

export interface PendingInviteSummary {
  memberId: string;
  orgId: string;
  orgName: string;
  ownerName: string;
  ownerEmail: string;
  role: OrgRole;
  greetingTemplate: string;
  invitedAt: string;
}

export interface WorkspaceSessionSync {
  role?: string;
  scoped?: boolean;
  engineType?: string;
  apiKeyId?: string;
  deniedPermissions?: string[];
  workspace?: WorkspaceInfo | null;
  organizations?: OrganizationSummary[];
  pendingInvites?: PendingInviteSummary[];
}

export interface RoleContextType {
  role: UserRole | null;
  setRole: (role: UserRole | null) => void;
  isAdmin: boolean;
  isOperator: boolean;
  isViewer: boolean;
  canWrite: boolean;
  /** Capabilities the active API key is explicitly blocked from. */
  deniedPermissions?: readonly string[];
  setDeniedPermissions?: (permissions: readonly string[]) => void;
  isCapabilityDenied?: (capability: string) => boolean;
  /** Engine the gateway runs, as /auth/session reported it; null until it has answered. */
  engineType: string | null;
  setEngineType: (engineType: string | null) => void;
  /** Whether the key is restricted to selected sessions, so the cross-session routes refuse it. */
  scoped: boolean;
  setScoped: (scoped: boolean) => void;
  /** Non-secret UUID of the API key backing the active browser session; null when signed out. */
  apiKeyId?: string | null;
  setApiKeyId?: (apiKeyId: string | null) => void;
  /** Monotonic generation bumped on session rotation/re-login so live sockets reconnect even for the same apiKeyId. */
  sessionEpoch?: number;
  bumpSessionEpoch?: () => void;
  /** Current signed-in user's active organization workspace and memberships. */
  workspace?: WorkspaceInfo | null;
  setWorkspace?: (workspace: WorkspaceInfo | null) => void;
  organizations?: OrganizationSummary[];
  setOrganizations?: (organizations: OrganizationSummary[]) => void;
  pendingInvites?: PendingInviteSummary[];
  setPendingInvites?: (invites: PendingInviteSummary[]) => void;
  applySessionPayload?: (payload: WorkspaceSessionSync, options?: { bumpSocket?: boolean; clearCache?: boolean }) => void;
}
