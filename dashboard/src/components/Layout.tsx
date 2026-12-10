import { useState, useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from './ErrorBoundary';
import {
  LayoutDashboard,
  Smartphone,
  MessageSquare,
  Bot,
  Users,
  UserPlus,
  Webhook,
  Key,
  FileText,
  ClipboardList,
  LogOut,
  Send,
  Server,
  Puzzle,
  Sun,
  Moon,
  Monitor,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Languages,
  UserCheck,
  KeyRound,
  QrCode,
  ChevronRight,
  Building2,
  ChevronsUpDown,
  Check,
} from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import { useRole, type UserRole } from '../hooks/useRole';
import { languageOptions, resolveSupportedLanguage, rtlLanguages, type SupportedLanguage } from '../i18n';
import { healthApi, infraApi, orgApi } from '../services/api';
import { isComposingKey } from '../utils/composition';
import { canAccessDashboardPage, type DashboardPagePath } from '../utils/dashboardAccess';
import './Layout.css';

interface LayoutProps {
  onLogout: () => void;
  userRole: UserRole | null;
}

// unscopedOnly: every route behind the page refuses a key restricted to selected sessions, whatever its role.
const allNavItems: Array<{
  to: DashboardPagePath;
  icon: typeof LayoutDashboard;
  key: string;
  label?: string;
  section: string;
  adminOnly: boolean;
  unscopedOnly?: boolean;
}> = [
  { to: '/', icon: LayoutDashboard, key: 'dashboard', section: 'Workspace', adminOnly: false },
  { to: '/sessions', icon: Smartphone, key: 'sessions', section: 'Workspace', adminOnly: false },
  { to: '/chats', icon: MessageSquare, key: 'chats', section: 'Workspace', adminOnly: false },
  { to: '/contacts', icon: Users, key: 'contacts', section: 'Workspace', adminOnly: false },
  { to: '/team', icon: Building2, key: 'team', label: 'Team & Agents', section: 'Workspace', adminOnly: false },
  { to: '/autoreply', icon: Bot, key: 'autoreply', section: 'Growth & Automation', adminOnly: false },
  { to: '/autosaver', icon: UserPlus, key: 'autosaver', section: 'Growth & Automation', adminOnly: false },
  { to: '/number-checker', icon: UserCheck, key: 'numberChecker', section: 'Growth & Automation', adminOnly: false },
  { to: '/templates', icon: ClipboardList, key: 'templates', section: 'Developer & Account', adminOnly: false },
  { to: '/webhooks', icon: Webhook, key: 'webhooks', section: 'Developer & Account', adminOnly: false },
  { to: '/api-keys', icon: Key, key: 'apiKeys', section: 'Developer & Account', adminOnly: true, unscopedOnly: true },
  { to: '/message-tester', icon: Send, key: 'messageTester', section: 'Developer & Account', adminOnly: false },
  { to: '/account', icon: KeyRound, key: 'account', section: 'Developer & Account', adminOnly: false },
  { to: '/infrastructure', icon: Server, key: 'infrastructure', section: 'System', adminOnly: true, unscopedOnly: true },
  { to: '/plugins', icon: Puzzle, key: 'plugins', section: 'System', adminOnly: true, unscopedOnly: true },
  { to: '/logs', icon: FileText, key: 'logs', section: 'System', adminOnly: true },
];

const themeIcons = { light: Sun, dark: Moon, system: Monitor };

// The phone layout switches on the query the phone styles in Layout.css sit under. A width test in script disagreed
// with them at a fractional width: at 110% zoom the window width rounds 767.3 CSS px to 767, which the query does
// not match, so the desktop sidebar was drawn and made inert.
const MOBILE_QUERY = '(max-width: 767px)';

export function Layout({ onLogout, userRole }: LayoutProps) {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const { theme, toggleTheme } = useTheme();
  const ThemeIcon = themeIcons[theme];
  const themeLabel = t(`theme.${theme}`);
  // toggleTheme cycles light, dark, system. The button's name starts with the mode it shows, the words a voice user
  // says to press it, then names the mode a click selects.
  const themeButtonName = t('common.joinedName', {
    first: themeLabel,
    second: t('theme.toggleTo', {
      value: t(`theme.${theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light'}`),
    }),
  });

  const {
    scoped,
    deniedPermissions = [],
    workspace,
    organizations = [],
    pendingInvites = [],
    applySessionPayload,
  } = useRole();
  const updateCheckDenied = deniedPermissions.includes('infra:read');
  const navItems = allNavItems.filter(
    item =>
      (!item.adminOnly || userRole === 'admin') &&
      (!item.unscopedOnly || !scoped) &&
      canAccessDashboardPage(item.to as DashboardPagePath, deniedPermissions),
  );

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  const collapsed = isCollapsed && !isMobile;
  const [version, setVersion] = useState(__APP_VERSION__);
  const [update, setUpdate] = useState<{ latest: string; url: string } | null>(null);
  const [isLanguageMenuOpen, setIsLanguageMenuOpen] = useState(false);
  const [isWorkspaceMenuOpen, setIsWorkspaceMenuOpen] = useState(false);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const languageMenuRef = useRef<HTMLDivElement>(null);
  const languageButtonRef = useRef<HTMLButtonElement>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const workspaceButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const phone = window.matchMedia(MOBILE_QUERY);
    const handleChange = () => {
      setIsMobile(phone.matches);
      if (!phone.matches) setIsMobileOpen(false);
    };
    phone.addEventListener('change', handleChange);
    return () => phone.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    let active = true;
    healthApi
      .check()
      .then(info => {
        if (active && info?.version) setVersion(info.version);
      })
      .catch(() => {
        /* keep the build-time fallback */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (userRole !== 'admin' || scoped || updateCheckDenied) {
      setUpdate(null);
      return;
    }
    let active = true;
    infraApi
      .getUpdateCheck()
      .then(check => {
        if (active && check.updateAvailable && check.latest && check.releaseUrl) {
          setUpdate({ latest: check.latest, url: check.releaseUrl });
        }
      })
      .catch(() => {
        /* no notice */
      });
    return () => {
      active = false;
    };
  }, [userRole, scoped, updateCheckDenied]);

  const handleNavClick = () => {
    if (isMobile) setIsMobileOpen(false);
  };

  useEffect(() => {
    if (!isMobileOpen || !mainRef.current) return;
    const main = mainRef.current;
    const closeForDialog = () => {
      if (!main.querySelector('[role="dialog"]')) return;
      setIsMobileOpen(false);
      mobileMenuButtonRef.current?.focus();
    };
    const observer = new MutationObserver(closeForDialog);
    observer.observe(main, { childList: true, subtree: true });
    closeForDialog();
    return () => observer.disconnect();
  }, [isMobileOpen]);

  // Escape dismisses the innermost overlay: while the language menu is open it takes the key, then the drawer does.
  // The drawer covers the page, so it takes the key before the page's own Escape handlers (on window, in the capture
  // phase) and keeps it from them: one press closed the drawer and the chat open behind it. A dialog renders above
  // the drawer and keeps its own Escape, and so does a composition being committed by an IME.
  useEffect(() => {
    if (!isMobileOpen || isLanguageMenuOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      setIsMobileOpen(false);
      // The focused link is about to slide off screen, so hand focus back to the control that opened the drawer.
      mobileMenuButtonRef.current?.focus();
    };

    window.addEventListener('keydown', closeOnEscape, true);
    return () => window.removeEventListener('keydown', closeOnEscape, true);
  }, [isMobileOpen, isLanguageMenuOpen]);

  useEffect(() => {
    if (!isLanguageMenuOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!languageMenuRef.current?.contains(event.target as Node)) {
        setIsLanguageMenuOpen(false);
      }
    };
    // Taken on window in the capture phase and marked handled, like the session picker's: the page's own Escape
    // handlers (the open chat, the emoji picker) skip a handled key, so one press closes only this list. A dialog
    // above the list keeps its own Escape.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setIsLanguageMenuOpen(false);
      // The focused item goes with the menu, so focus returns to the button that opened it.
      if (languageMenuRef.current?.contains(document.activeElement)) languageButtonRef.current?.focus();
    };

    document.addEventListener('mousedown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [isLanguageMenuOpen]);

  useEffect(() => {
    if (!isWorkspaceMenuOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!workspaceMenuRef.current?.contains(event.target as Node)) {
        setIsWorkspaceMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setIsWorkspaceMenuOpen(false);
      if (workspaceMenuRef.current?.contains(document.activeElement)) workspaceButtonRef.current?.focus();
    };

    document.addEventListener('mousedown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [isWorkspaceMenuOpen]);

  const handleSwitchOrg = async (orgId: string) => {
    if (orgId === workspace?.orgId || switchingOrgId) return;
    setSwitchingOrgId(orgId);
    try {
      const result = await orgApi.switchOrg(orgId);
      applySessionPayload?.(result.session, { bumpSocket: true, clearCache: true });
      setIsWorkspaceMenuOpen(false);
    } catch {
      // Errors surface on subsequent page refreshes or team view
    } finally {
      setSwitchingOrgId(null);
    }
  };

  const handleQuickAcceptInvite = async (memberId: string) => {
    if (switchingOrgId) return;
    setSwitchingOrgId(memberId);
    try {
      const result = await orgApi.acceptInvite(memberId, true);
      applySessionPayload?.(result.session, { bumpSocket: true, clearCache: true });
      setIsWorkspaceMenuOpen(false);
    } catch {
      // Handled gracefully
    } finally {
      setSwitchingOrgId(null);
    }
  };

  const toggleCollapse = () => setIsCollapsed(!isCollapsed);
  const toggleMobile = () => setIsMobileOpen(!isMobileOpen);

  const currentLang = resolveSupportedLanguage(i18n.resolvedLanguage || i18n.language);
  const languageLabel = languageOptions.find(option => option.value === currentLang)?.compactLabel ?? 'EN';
  const languageButtonName = t('common.joinedName', { first: languageLabel, second: t('common.changeLanguage') });
  const changeLanguage = (language: SupportedLanguage) => {
    setIsLanguageMenuOpen(false);
    languageButtonRef.current?.focus();
    void i18n.changeLanguage(language);
  };
  const isRtl = rtlLanguages.includes(currentLang);
  const activeNav = navItems.find(item => (item.to === '/' ? pathname === '/' : pathname.startsWith(item.to)));
  const routeHints: Record<string, string> = {
    '/': 'Overview of your connected WhatsApp lines, leads, and automation tools',
    '/sessions': 'Link WhatsApp numbers by scanning a QR code just like WhatsApp Web',
    '/contacts': 'Organize customer lists from spreadsheets or sync directly from chats',
    '/team': 'Invite agents by email, set roles & greeting templates, and switch organizations',
    '/autoreply': 'Set up instant automatic answers when customers message keywords',
    '/autosaver': 'Automatically save new leads into your WhatsApp phonebook',
    '/number-checker': 'Verify which phone numbers are active on WhatsApp before messaging',
    '/templates': 'Save reusable message scripts so your team replies faster',
    '/webhooks': 'Forward WhatsApp events automatically to external apps or workflows',
    '/api-keys': 'Manage access keys for team tools and external integrations',
    '/message-tester': 'Send a safe test message to check your WhatsApp line',
    '/account': 'Check your plan limits and manage API keys for external tools',
    '/infrastructure': 'Monitor server storage and gateway configuration',
    '/plugins': 'Install and configure extra workflow extensions',
    '/logs': 'Inspect recent system activity and troubleshooting events',
  };
  const showWorkspaceTopbar = !isMobile && !pathname.startsWith('/chats');
  const activeSectionLabel = activeNav ? activeNav.section : 'Workspace';
  const activePageLabel = activeNav ? (activeNav.label ?? t(`nav.${activeNav.key}`)) : t('nav.dashboard');
  const activeHint = routeHints[activeNav?.to ?? '/'] ?? routeHints['/'];

  return (
    <div className="layout">
      {isMobile && (
        <header className="mobile-header">
          <button
            ref={mobileMenuButtonRef}
            className="mobile-menu-btn"
            onClick={toggleMobile}
            aria-label={isMobileOpen ? t('common.close') : t('common.expand')}
            aria-expanded={isMobileOpen}
          >
            {isMobileOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
          <div className="mobile-brand">
            <div className="brand-logo-wrap"><img src="/whatsmefy_logo.svg" alt="WhatsMefy" className="sidebar-logo" /></div>
            <span className="brand-name">{t('common.appName')}</span>
          </div>
          <div style={{ width: 40 }} />
        </header>
      )}

      {isMobile && isMobileOpen && <div className="sidebar-overlay" onClick={() => setIsMobileOpen(false)} />}

      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''} ${isMobile ? 'mobile' : ''} ${isMobileOpen ? 'open' : ''}`}
        // Off screen is not out of reach: keep the closed drawer's links out of the tab order and the reading order.
        inert={isMobile && !isMobileOpen}
      >
        <div className="sidebar-header">
          <div className="brand-logo-wrap"><img src="/whatsmefy_logo.svg" alt="WhatsMefy" className="sidebar-logo" /></div>
          {!collapsed && (
            <div className="sidebar-brand">
              <span className="brand-name">{t('common.appName')}</span>
              <span className="brand-version">v{version}</span>
              {update && (
                <a
                  className="brand-update"
                  href={update.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t('common.updateAvailable', { version: update.latest })}
                >
                  {t('common.updateAvailable', { version: update.latest })}
                </a>
              )}
            </div>
          )}
          {/* At the end of the header row, or under the logo on the collapsed rail. The icon is picked for the
              reading direction, so the panel side follows the mirrored layout. */}
          {!isMobile && (
            <button
              className="collapse-toggle"
              onClick={toggleCollapse}
              title={isCollapsed ? t('common.expand') : t('common.collapse')}
              aria-label={isCollapsed ? t('common.expand') : t('common.collapse')}
            >
              {isCollapsed ? (
                isRtl ? (
                  <PanelRightOpen size={20} />
                ) : (
                  <PanelLeftOpen size={20} />
                )
              ) : isRtl ? (
                <PanelRightClose size={20} />
              ) : (
                <PanelLeftClose size={20} />
              )}
            </button>
          )}
        </div>

        {!collapsed && workspace && (
          <div className="workspace-switcher" ref={workspaceMenuRef}>
            <button
              ref={workspaceButtonRef}
              type="button"
              className="workspace-switcher-btn"
              onClick={() => setIsWorkspaceMenuOpen(open => !open)}
              aria-expanded={isWorkspaceMenuOpen}
              title={`${workspace.orgName} (${workspace.orgRole})`}
            >
              <span className="workspace-switcher-icon" aria-hidden="true">
                <Building2 size={15} />
              </span>
              <span className="workspace-switcher-text">
                <span className="workspace-switcher-name">{workspace.orgName}</span>
                <span className="workspace-switcher-role">
                  {workspace.orgRole}
                  {pendingInvites.length > 0 ? ` · ${pendingInvites.length} invite${pendingInvites.length > 1 ? 's' : ''}` : ''}
                </span>
              </span>
              <ChevronsUpDown size={14} className="workspace-switcher-caret" aria-hidden="true" />
            </button>

            {isWorkspaceMenuOpen && (
              <div className="workspace-switcher-menu" role="group" aria-label="Switch organization workspace">
                <div className="workspace-switcher-heading">Your Workspaces</div>
                {organizations.map(org => {
                  const isCurrent = org.id === workspace.orgId;
                  return (
                    <button
                      key={org.id}
                      type="button"
                      className={`workspace-switcher-item ${isCurrent ? 'active' : ''}`}
                      disabled={switchingOrgId === org.id}
                      onClick={() => handleSwitchOrg(org.id)}
                    >
                      <span className="workspace-item-copy">
                        <span className="workspace-item-name">{org.name}</span>
                        <span className="workspace-item-role">
                          {org.role}
                          {org.isPersonal ? ' · Personal' : ''}
                        </span>
                      </span>
                      {isCurrent && <Check size={14} aria-hidden="true" />}
                    </button>
                  );
                })}

                {pendingInvites.length > 0 && (
                  <>
                    <div className="workspace-switcher-heading">Pending Invitations</div>
                    {pendingInvites.map(inv => (
                      <div key={inv.memberId} className="workspace-invite-card">
                        <div className="workspace-invite-copy">
                          <span className="workspace-item-name">{inv.orgName}</span>
                          <span className="workspace-item-role">Invited as {inv.role}</span>
                        </div>
                        <button
                          type="button"
                          className="workspace-invite-accept"
                          disabled={switchingOrgId === inv.memberId}
                          onClick={() => handleQuickAcceptInvite(inv.memberId)}
                        >
                          Accept
                        </button>
                      </div>
                    ))}
                  </>
                )}

                <Link
                  to="/team"
                  className="workspace-switcher-manage"
                  onClick={() => {
                    setIsWorkspaceMenuOpen(false);
                    handleNavClick();
                  }}
                >
                  Manage Team &amp; Invites
                </Link>
              </div>
            )}
          </div>
        )}

        <nav className="sidebar-nav">
          {navItems.map(({ to, icon: Icon, key, label: explicitLabel, section }, index) => {
            const label = explicitLabel ?? t(`nav.${key}`);
            const showSection = !collapsed && (index === 0 || navItems[index - 1].section !== section);
            const showInviteBadge = to === '/team' && pendingInvites.length > 0;
            return (
              <div key={to} className="nav-group-entry">
                {showSection && <div className="nav-section-label">{section}</div>}
                <NavLink
                  to={to}
                  className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                  end={to === '/'}
                  onClick={handleNavClick}
                  title={label}
                >
                  <Icon size={19} />
                  {!collapsed && (
                    <span>
                      {label}
                      {showInviteBadge ? ` (${pendingInvites.length})` : ''}
                    </span>
                  )}
                </NavLink>
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="language-menu" ref={languageMenuRef}>
            <button
              ref={languageButtonRef}
              className="theme-toggle-btn"
              onClick={() => setIsLanguageMenuOpen(open => !open)}
              title={languageButtonName}
              aria-label={languageButtonName}
              aria-expanded={isLanguageMenuOpen}
            >
              <Languages size={18} />
              {!collapsed && <span>{languageLabel}</span>}
            </button>
            {/* A disclosure of plain buttons, not role="menu": it keeps no roving focus or arrow keys, and the
                role would promise them. */}
            {isLanguageMenuOpen && (
              <div className="language-menu-list" role="group" aria-label={t('common.language')}>
                {languageOptions.map(option => (
                  <button
                    key={option.value}
                    className={`language-menu-item ${option.value === currentLang ? 'active' : ''}`}
                    onClick={() => changeLanguage(option.value)}
                    aria-current={option.value === currentLang ? 'true' : undefined}
                  >
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="appearance-menu">
            <button
              className="theme-toggle-btn"
              onClick={toggleTheme}
              title={themeButtonName}
              aria-label={themeButtonName}
            >
              <span className="appearance-button-cue" aria-hidden="true">
                <ThemeIcon size={16} />
              </span>
              {!collapsed && <span>{themeLabel}</span>}
            </button>
          </div>
          <button className="logout-btn" onClick={onLogout} title={t('common.logout')}>
            <LogOut size={20} />
            {!collapsed && <span>{t('common.logout')}</span>}
          </button>
        </div>
      </aside>

      {/* The open drawer covers the page, so the page leaves the tab and reading order until it closes. */}
      <main
        ref={mainRef}
        className={`main-content ${collapsed ? 'expanded' : ''} ${isMobile ? 'mobile' : ''}`}
        inert={isMobile && isMobileOpen}
      >
        {showWorkspaceTopbar && (
          <div className="workspace-topbar">
            <div className="workspace-topbar-context">
              <span className="workspace-crumb-group">{activeSectionLabel}</span>
              <ChevronRight size={14} className="workspace-crumb-sep" aria-hidden="true" />
              <span className="workspace-crumb-current">{activePageLabel}</span>
              <span className="workspace-crumb-divider" aria-hidden="true">·</span>
              <span className="workspace-crumb-hint">{activeHint}</span>
            </div>
            <div className="workspace-topbar-actions">
              {pathname !== '/sessions' ? (
                <Link to="/sessions" className="workspace-quick-link">
                  <QrCode size={15} aria-hidden="true" />
                  <span>Link WhatsApp</span>
                </Link>
              ) : (
                <Link to="/chats" className="workspace-quick-link">
                  <MessageSquare size={15} aria-hidden="true" />
                  <span>Open Team Inbox</span>
                </Link>
              )}
            </div>
          </div>
        )}
        <ErrorBoundary resetKey={pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}
