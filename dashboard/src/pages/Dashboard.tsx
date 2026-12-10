import { Suspense, useState } from 'react';
import { lazyWithRetry as lazy } from '../utils/lazyWithRetry';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  MessageSquare,
  Send,
  Webhook,
  Activity,
  Loader2,
  Bot,
  UserPlus,
  ArrowUpRight,
  QrCode,
  CheckCircle2,
  Compass,
  Users,
  X,
} from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { useToast } from '../hooks/useToast';
import {
  useSessionsQuery,
  useSessionStatsQuery,
  useWebhooksQuery,
  useStopSessionMutation,
  useStatsOverviewQuery,
} from '../hooks/queries';
import { PageHeader } from '../components/PageHeader';
import { isSessionStarted } from '../utils/sessionActions';
import './Dashboard.css';
import { formatLastActive, formatSessionStatus } from '../utils/sessionDisplay';

// recharts is heavy (~116 kB gzip); load the analytics section on demand so it never bloats the
// main/login bundle, and only for an unscoped admin key: /stats/messages refuses every other key.
const DashboardCharts = lazy(() => import('../components/DashboardCharts').then(m => ({ default: m.DashboardCharts })));

// How often the overview re-reads the sessions and their statistics while it stays open. It holds no socket, so without
// this a session dropping changed nothing here until the window lost and regained focus. Paused while the tab is hidden.
const SESSION_REFRESH_MS = 30_000;
const GUIDE_HIDDEN_STORAGE_KEY = 'wm_hide_setup_guide';

function readGuideHidden(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(GUIDE_HIDDEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function Dashboard() {
  const { t } = useTranslation();
  useDocumentTitle(t('dashboard.title'));
  const navigate = useNavigate();
  const { canWrite, isAdmin, scoped, deniedPermissions = [] } = useRole();
  const [guideHidden, setGuideHidden] = useState<boolean>(readGuideHidden);
  // The cross-session statistics also refuse a session-scoped key, whatever its role, and a key that blocks them.
  const canReadStats = isAdmin && !scoped && !deniedPermissions.includes('stats:read');
  const toast = useToast();
  const {
    data: sessions = [],
    isLoading: loadingSessions,
    error: sessionsError,
    isLoadingError: sessionsNeverLoaded,
  } = useSessionsQuery(SESSION_REFRESH_MS);
  const { data: stats } = useSessionStatsQuery(SESSION_REFRESH_MS);
  // GET /webhooks is OPERATOR-only and /stats/overview ADMIN-only. A key without the role, or blocked from
  // the capability, is not sent them, since the gateway audits every refusal as a failed authentication;
  // their cards show the unavailable placeholder.
  const canReadWebhooks = canWrite && !deniedPermissions.includes('webhooks:read');
  const { data: webhooks } = useWebhooksQuery(canReadWebhooks);
  const { data: overview } = useStatsOverviewQuery(canReadStats);
  const stopMutation = useStopSessionMutation();
  const unavailable = '—';
  const messagesToday = overview ? overview.messages.today.sent + overview.messages.today.received : unavailable;
  const totalMessages = overview ? overview.messages.sent + overview.messages.received : unavailable;
  const loading = loadingSessions;
  // Statistics that are unread or refused do not mean no session is connected: the list says which are.
  const readyCount = stats?.ready ?? sessions.filter(session => session.status === 'ready').length;
  // Only a read that never succeeded replaces the page: a failed background refetch keeps its cached
  // data (as the webhook card below does), so the last good view stays on screen.
  const error = sessionsNeverLoaded
    ? sessionsError instanceof Error
      ? sessionsError.message
      : t('dashboard.loadError')
    : null;
  // A viewer is not sent the webhook read, and a pending or failed read is not zero webhooks either.
  // A failed background refetch keeps the cached list, which still counts.
  const webhookCount = !canReadWebhooks || !webhooks ? unavailable : webhooks.length;

  const toggleGuideVisibility = (hidden: boolean) => {
    setGuideHidden(hidden);
    try {
      if (typeof localStorage !== 'undefined') {
        if (hidden) localStorage.setItem(GUIDE_HIDDEN_STORAGE_KEY, '1');
        else localStorage.removeItem(GUIDE_HIDDEN_STORAGE_KEY);
      }
    } catch {
      // Ignore storage failures.
    }
  };

  const handleDisconnect = async (id: string) => {
    try {
      await stopMutation.mutateAsync(id);
    } catch (err) {
      toast.error(t('dashboard.disconnectFailed'), err instanceof Error ? err.message : undefined);
    }
  };

  const statsCards = [
    {
      // `stats.active` counts running engines — which includes initializing/qr_ready/connecting — so
      // it overstates what an operator reads as "connected". READY is the only status where the
      // session can actually send and receive.
      label: t('dashboard.stats.activeSessions'),
      value: readyCount,
      icon: MessageSquare,
      detail: stats
        ? t('dashboard.stats.sessionsDetail', { running: stats.active, total: stats.total })
        : 'Linked WhatsApp numbers ready to message',
    },
    {
      label: t('dashboard.stats.messagesToday'),
      value: messagesToday,
      icon: Send,
      detail: 'Sent and received across your workspace today',
    },
    {
      label: t('dashboard.stats.webhooksConfigured'),
      value: webhookCount,
      icon: Webhook,
      detail: 'Automatic event connections to outside tools',
    },
    {
      label: t('dashboard.stats.totalMessages'),
      value: totalMessages,
      icon: Activity,
      detail: 'All-time tracked messages on your account',
    },
  ];

  const onboardingSteps = [
    {
      num: '1',
      title: 'Connect a WhatsApp phone',
      done: readyCount > 0,
      inProgress: sessions.length > 0 && readyCount === 0,
      description:
        readyCount > 0
          ? `${readyCount} phone ${readyCount === 1 ? 'line is' : 'lines are'} connected and ready to send.`
          : sessions.length > 0
            ? 'You created a phone line. Open Sessions to scan the QR code and finish linking.'
            : 'Click below to name your phone line and scan a QR code—just like WhatsApp Web.',
      cta: readyCount > 0 ? 'Manage lines' : sessions.length > 0 ? 'Scan QR code' : 'Link WhatsApp',
      to: '/sessions',
    },
    {
      num: '2',
      title: 'Reply in Team Inbox',
      done: typeof totalMessages === 'number' && totalMessages > 0,
      inProgress: false,
      description: 'Read incoming customer chats, share photos or PDFs, and reply right from your browser.',
      cta: 'Open Inbox',
      to: '/chats',
    },
    {
      num: '3',
      title: 'Turn on Auto-Reply & Lead Saver',
      done: false,
      inProgress: false,
      description: 'Answer common questions automatically and save new customer numbers to your phonebook.',
      cta: 'Set up Auto-Reply',
      to: '/autoreply',
    },
    {
      num: '4',
      title: 'Import contacts or connect apps',
      done: typeof webhookCount === 'number' && webhookCount > 0,
      inProgress: false,
      description: 'Upload a customer spreadsheet or generate an API key to link your website or store.',
      cta: 'Manage Contacts',
      to: '/contacts',
    },
  ];

  if (loading) {
    return (
      <div
        className="dashboard"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '400px' }}
      >
        <Loader2 className="animate-spin" size={32} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="dashboard" style={{ padding: '2rem' }}>
        <div
          role="alert"
          style={{
            background: 'rgba(239, 68, 68, 0.12)',
            padding: '1rem',
            borderRadius: '8px',
            color: 'var(--error-text)',
          }}
        >
          {t('dashboard.errorPrefix', { message: error })}
        </div>
      </div>
    );
  }

  return (
    <div className="dashboard">
      <PageHeader
        title={t('dashboard.title')}
        subtitle={t('dashboard.subtitle')}
        badge={
          <span className={`status-badge ${readyCount > 0 ? 'connected' : 'disconnected'}`}>
            {readyCount > 0 ? t('common.connected') : t('common.disconnected')}
          </span>
        }
        actions={
          <div className="dashboard-header-actions">
            {guideHidden && (
              <button type="button" className="btn-secondary" onClick={() => toggleGuideVisibility(false)}>
                <Compass size={16} aria-hidden="true" />
                <span>Setup guide</span>
              </button>
            )}
            <button type="button" className="btn-primary" onClick={() => navigate('/sessions')}>
              <QrCode size={16} aria-hidden="true" />
              <span>{readyCount > 0 ? 'Manage WhatsApp' : 'Connect WhatsApp'}</span>
            </button>
          </div>
        }
      />

      {!guideHidden && (
        <section className="onboarding-guide" aria-label="Getting started checklist">
          <div className="onboarding-guide-header">
            <div className="onboarding-guide-title">
              <Compass size={18} aria-hidden="true" />
              <div>
                <h2>Getting started with WhatsMefy</h2>
                <p>Follow these simple steps—no technical experience needed.</p>
              </div>
            </div>
            <button
              type="button"
              className="onboarding-dismiss-btn"
              onClick={() => toggleGuideVisibility(true)}
              aria-label="Hide setup guide"
            >
              <X size={15} aria-hidden="true" />
              <span>Hide guide</span>
            </button>
          </div>

          <div className="onboarding-steps-grid">
            {onboardingSteps.map(step => (
              <div
                key={step.num}
                className={`onboarding-step-card ${step.done ? 'is-done' : step.inProgress ? 'is-progress' : ''}`}
              >
                <div className="onboarding-step-top">
                  <span className="onboarding-step-marker" aria-hidden="true">
                    {step.done ? <CheckCircle2 size={16} /> : step.num}
                  </span>
                  <span className="onboarding-step-state">
                    {step.done ? 'Ready' : step.inProgress ? 'Needs QR scan' : `Step ${step.num}`}
                  </span>
                </div>
                <h3>{step.title}</h3>
                <p>{step.description}</p>
                <button type="button" className="onboarding-step-link" onClick={() => navigate(step.to)}>
                  <span>{step.cta}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="quick-actions-grid" aria-label="Quick actions">
        <button type="button" className="quick-action-card" onClick={() => navigate('/sessions')}>
          <div className="quick-action-icon">
            <QrCode size={18} />
          </div>
          <div className="quick-action-copy">
            <span className="quick-action-title">Link WhatsApp</span>
            <span className="quick-action-desc">Connect a phone via QR code</span>
          </div>
          <ArrowUpRight size={16} className="quick-action-arrow" />
        </button>

        <button type="button" className="quick-action-card" onClick={() => navigate('/chats')}>
          <div className="quick-action-icon">
            <MessageSquare size={18} />
          </div>
          <div className="quick-action-copy">
            <span className="quick-action-title">Team Inbox</span>
            <span className="quick-action-desc">Reply to chats &amp; share files</span>
          </div>
          <ArrowUpRight size={16} className="quick-action-arrow" />
        </button>

        <button type="button" className="quick-action-card" onClick={() => navigate('/autoreply')}>
          <div className="quick-action-icon">
            <Bot size={18} />
          </div>
          <div className="quick-action-copy">
            <span className="quick-action-title">Auto-Reply</span>
            <span className="quick-action-desc">Answer common keywords 24/7</span>
          </div>
          <ArrowUpRight size={16} className="quick-action-arrow" />
        </button>

        <button type="button" className="quick-action-card" onClick={() => navigate('/autosaver')}>
          <div className="quick-action-icon">
            <UserPlus size={18} />
          </div>
          <div className="quick-action-copy">
            <span className="quick-action-title">Auto-Saver</span>
            <span className="quick-action-desc">Save new leads automatically</span>
          </div>
          <ArrowUpRight size={16} className="quick-action-arrow" />
        </button>
      </div>

      <div className="stats-grid">
        {statsCards.map(({ label, value, icon: Icon, detail }) => (
          <div key={label} className="stat-card">
            <div className="stat-header">
              <span className="stat-label">{label}</span>
              <span className="stat-icon-pill">
                <Icon size={17} className="stat-icon" />
              </span>
            </div>
            <div className="stat-value">{typeof value === 'number' ? value.toLocaleString() : value}</div>
            {detail && <div className="stat-detail">{detail}</div>}
          </div>
        ))}
      </div>

      {canReadStats && (
        <Suspense fallback={null}>
          <DashboardCharts />
        </Suspense>
      )}

      <section className="sessions-section">
        <div className="section-header">
          <div>
            <h2>{t('dashboard.sessionsOverview')}</h2>
            <p className="section-explainer">
              Each WhatsApp phone number you connect appears here as a live line.
            </p>
          </div>
          <span className="section-subtitle">
            {t('dashboard.showingSessions', { shown: sessions.length, total: stats?.total ?? sessions.length })}
          </span>
        </div>

        <div className="sessions-table">
          <div className="table-header">
            <span>{t('dashboard.columns.sessionId')}</span>
            <span>{t('dashboard.columns.phone')}</span>
            <span>{t('dashboard.columns.status')}</span>
            <span>{t('dashboard.columns.lastActive')}</span>
            <span>{t('dashboard.columns.actions')}</span>
          </div>
          {sessions.length === 0 ? (
            <div className="table-row table-row-empty">
              <p className="empty-table-message">{t('dashboard.noSessions')}</p>
              <div className="empty-table-cta">
                <button type="button" className="btn-primary" onClick={() => navigate('/sessions')}>
                  <QrCode size={16} aria-hidden="true" />
                  <span>Connect your first WhatsApp</span>
                </button>
                <button type="button" className="btn-secondary" onClick={() => navigate('/contacts')}>
                  <Users size={16} aria-hidden="true" />
                  <span>Import contacts</span>
                </button>
              </div>
            </div>
          ) : (
            sessions.map(session => (
              <div key={session.id} className="table-row">
                <div className="session-info-cell">
                  <span className="session-id">{session.id.substring(0, 12)}</span>
                  <span className="session-name" title={session.name}>
                    {session.name}
                  </span>
                </div>
                <span className="phone">{session.phone || '—'}</span>
                <span className={`status-pill ${session.status}`}>{formatSessionStatus(t, session.status)}</span>
                <span className="last-active">{formatLastActive(t, session.lastActive)}</span>
                <div className="actions">
                  <button className="btn-sm" onClick={() => navigate('/sessions')}>
                    {t('dashboard.view')}
                  </button>
                  {/* Stopping a session is an operator write; a read-only key would only collect a 403. */}
                  {canWrite && isSessionStarted(session) && (
                    <button className="btn-sm danger" onClick={() => handleDisconnect(session.id)}>
                      {t('dashboard.disconnect')}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
