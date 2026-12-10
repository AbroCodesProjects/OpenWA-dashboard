import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Eye, EyeOff, Languages, QrCode, ShieldCheck, Users } from 'lucide-react';
import { CustomSelect } from '../components/CustomSelect';
import { languageOptions, resolveSupportedLanguage, type SupportedLanguage } from '../i18n';
import { authApi, orgApi, type PublicInvitePreview } from '../services/api';
import type { OrganizationSummary, PendingInviteSummary, WorkspaceInfo } from '../types/role';
import { normalizeDeniedPermissions, setActiveOrgId, setFallbackSessionToken } from '../utils/authLifecycle';
import './Login.css';

export interface LoginSessionResult {
  role?: string;
  engineType?: string;
  scoped?: boolean;
  apiKeyId?: string;
  deniedPermissions?: string[];
  workspace?: WorkspaceInfo | null;
  organizations?: OrganizationSummary[];
  pendingInvites?: PendingInviteSummary[];
}

interface LoginProps {
  onLogin: (session: LoginSessionResult) => void;
}

type Mode = 'signin' | 'signup';

const MIN_PASSWORD_LENGTH = 8;
const CONNECTION_ERROR = 'Unable to reach WhatsMefy. Please check your connection and try again.';

const ONBOARDING_STEPS = [
  {
    step: '01',
    icon: QrCode,
    title: 'Link your WhatsApp in 30 seconds',
    detail: 'Scan a QR code or enter a pairing code—just like WhatsApp Web. Works with personal and Business numbers.',
  },
  {
    step: '02',
    icon: Bot,
    title: 'Automate replies & save leads',
    detail: 'Answer common questions automatically and save every new customer straight into your WhatsApp phonebook.',
  },
  {
    step: '03',
    icon: Users,
    title: 'Manage chats & contacts in one hub',
    detail: 'Reply from your browser, organize customer lists from spreadsheets, or connect external tools with zero guesswork.',
  },
] as const;

/** WhatsMefy sign-in / sign-up screen with a plain-English walkthrough for new users. */
export function Login({ onLogin }: LoginProps) {
  const { t, i18n } = useTranslation();
  const [inviteToken] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('invite');
  });
  const [invitePreview, setInvitePreview] = useState<PublicInvitePreview | null>(null);
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const currentLang = resolveSupportedLanguage(i18n.resolvedLanguage || i18n.language);
  const isSignup = mode === 'signup';

  useEffect(() => {
    if (!inviteToken) return;
    let active = true;
    orgApi
      .getPublicInvite(inviteToken)
      .then(preview => {
        if (!active || !preview?.valid) return;
        setInvitePreview(preview);
        setEmail(prev => prev || preview.invitedEmail);
        if (preview.displayName) setName(prev => prev || preview.displayName);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [inviteToken]);

  const changeLanguage = (language: SupportedLanguage) => {
    void i18n.changeLanguage(language);
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setError('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();

    if (isSignup && !trimmedName) {
      setError('Please enter your name.');
      return;
    }
    if (!trimmedEmail || !password) {
      setError('Enter your email and password.');
      return;
    }
    if (isSignup && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setIsLoading(true);
    setError('');

    try {
      const response = isSignup
        ? await authApi.signup(trimmedName, trimmedEmail, password)
        : await authApi.login(trimmedEmail, password);

      if (response.ok) {
        const data: {
          valid?: unknown;
          role?: string;
          engineType?: string;
          scoped?: unknown;
          apiKeyId?: unknown;
          deniedPermissions?: unknown;
          sessionToken?: unknown;
          workspace?: WorkspaceInfo | null;
          organizations?: OrganizationSummary[];
          pendingInvites?: PendingInviteSummary[];
        } = await response.json().catch(() => ({}));
        // A 200 only counts if the gateway says the session is valid: a proxy serving the app's HTML for a
        // misrouted /api would otherwise sign anyone in.
        if (data.valid !== true) {
          setError(CONNECTION_ERROR);
          return;
        }
        setFallbackSessionToken(null);
        // The browser must keep the session cookie, or every request after this one answers 401.
        // If a cross-origin preview iframe blocks third-party cookies, fall back to the per-tab session token.
        if ((await authApi.getSession()).status === 401) {
          if (typeof data.sessionToken === 'string' && data.sessionToken.length > 0) {
            setFallbackSessionToken(data.sessionToken);
          }
          if ((await authApi.getSession()).status === 401) {
            setFallbackSessionToken(null);
            setError('Your browser did not keep the sign-in cookie. Make sure cookies are enabled and try again.');
            return;
          }
        }
        let sessionResult: LoginSessionResult = {
          role: data.role,
          engineType: typeof data.engineType === 'string' ? data.engineType : undefined,
          scoped: data.scoped === true,
          apiKeyId: typeof data.apiKeyId === 'string' && data.apiKeyId.length > 0 ? data.apiKeyId : undefined,
          deniedPermissions: normalizeDeniedPermissions(data.deniedPermissions),
          workspace: data.workspace ?? null,
          organizations: Array.isArray(data.organizations) ? data.organizations : [],
          pendingInvites: Array.isArray(data.pendingInvites) ? data.pendingInvites : [],
        };
        if (inviteToken) {
          try {
            const accepted = await orgApi.acceptInviteToken(inviteToken, true);
            if (accepted?.session) {
              sessionResult = {
                role: accepted.session.role ?? sessionResult.role,
                engineType: accepted.session.engineType ?? sessionResult.engineType,
                scoped: accepted.session.scoped ?? sessionResult.scoped,
                apiKeyId: accepted.session.apiKeyId ?? sessionResult.apiKeyId,
                deniedPermissions: accepted.session.deniedPermissions ?? sessionResult.deniedPermissions,
                workspace: accepted.session.workspace ?? sessionResult.workspace,
                organizations: accepted.session.organizations ?? sessionResult.organizations,
                pendingInvites: accepted.session.pendingInvites ?? sessionResult.pendingInvites,
              };
            }
          } catch {
            // Invite could belong to a different email or already be claimed; user still logs into their own account.
          }
          if (typeof window !== 'undefined') {
            const url = new URL(window.location.href);
            url.searchParams.delete('invite');
            window.history.replaceState({}, '', `${url.pathname}${url.search}`);
          }
        }
        if (sessionResult.workspace?.orgId) {
          setActiveOrgId(sessionResult.workspace.orgId);
        }
        setPassword('');
        onLogin(sessionResult);
      } else {
        // 4xx answers carry a readable reason (wrong password, email taken, too many attempts); a 5xx or a
        // non-JSON body is a connection problem rather than anything the user typed.
        const errorData: { message?: unknown } = await response.json().catch(() => ({}));
        const reason = response.status < 500 && typeof errorData.message === 'string' ? errorData.message : '';
        setError(reason || CONNECTION_ERROR);
      }
    } catch {
      setError(CONNECTION_ERROR);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="login-container">
      <div className="login-shell">
        <section className="login-showcase" aria-label="How WhatsMefy works">
          <div className="showcase-brand">
            <div className="showcase-brand-mark">
              <img src="/whatsmefy_logo.svg" alt="" className="showcase-logo" />
            </div>
            <span className="showcase-brand-name">WhatsMefy</span>
            <span className="showcase-brand-tag">WhatsApp Workspace</span>
          </div>

          <h2 className="showcase-headline">Turn your WhatsApp into an organized, automated business desk.</h2>
          <p className="showcase-lead">
            Built for business owners, support teams, and creators—connect your phone without writing a single line of
            code.
          </p>

          <ol className="showcase-steps">
            {ONBOARDING_STEPS.map(({ step, icon: Icon, title, detail }) => (
              <li key={step} className="showcase-step">
                <div className="showcase-step-icon" aria-hidden="true">
                  <Icon size={18} />
                </div>
                <div className="showcase-step-copy">
                  <div className="showcase-step-title">
                    <span className="showcase-step-num">{step}</span>
                    <span>{title}</span>
                  </div>
                  <p>{detail}</p>
                </div>
              </li>
            ))}
          </ol>

          <div className="showcase-trust">
            <ShieldCheck size={16} aria-hidden="true" />
            <span>No coding required · Quick QR linking · Guided setup inside</span>
          </div>
        </section>

        <div className="login-card">
          <div className="login-logo">
            <img src="/whatsmefy_logo.svg" alt="WhatsMefy" className="logo-icon" />
            <h1 className="auth-title">{isSignup ? 'Create your workspace' : 'Sign in to WhatsMefy'}</h1>
            <p className="auth-subtitle">
              {isSignup
                ? 'Start with a free account and connect your WhatsApp in under a minute.'
                : 'Access your connected numbers, team inbox, and message automations.'}
            </p>
          </div>

          <div className="login-language">
            <Languages size={18} aria-hidden="true" />
            <CustomSelect
              value={currentLang}
              onChange={value => changeLanguage(value as SupportedLanguage)}
              options={languageOptions.map(opt => ({ value: opt.value, label: opt.label }))}
              ariaLabel={t('common.language')}
            />
          </div>

          {invitePreview && (
            <div className="invite-banner" role="status">
              <strong>Team Invitation:</strong> {invitePreview.ownerName || 'Workspace Admin'} invited{' '}
              <strong>{invitePreview.invitedEmail}</strong> to join <strong>{invitePreview.orgName}</strong> as{' '}
              <strong>{invitePreview.role}</strong>. Sign in or create an account with this email to join.
            </div>
          )}

          <div className="auth-tabs" role="tablist" aria-label="Account">
            <button
              type="button"
              role="tab"
              aria-selected={!isSignup}
              className={`auth-tab ${!isSignup ? 'active' : ''}`}
              onClick={() => switchMode('signin')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isSignup}
              className={`auth-tab ${isSignup ? 'active' : ''}`}
              onClick={() => switchMode('signup')}
            >
              Create account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="login-form" noValidate>
            {isSignup && (
              <div className="input-group">
                <label htmlFor="wm-name">Your name or business name</label>
                <div className="input-wrapper">
                  <input
                    id="wm-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    placeholder="e.g. Alex Rivera or Bloom Studio"
                    maxLength={80}
                  />
                </div>
              </div>
            )}

            <div className="input-group">
              <label htmlFor="wm-email">Email address</label>
              <div className="input-wrapper">
                <input
                  id="wm-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className={error ? 'error' : ''}
                />
              </div>
            </div>

            <div className="input-group">
              <label htmlFor="wm-password">Password</label>
              <div className="input-wrapper">
                <input
                  id="wm-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isSignup ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder={isSignup ? `At least ${MIN_PASSWORD_LENGTH} characters` : 'Enter your password'}
                  className={error ? 'error' : ''}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'wm-auth-error' : undefined}
                />
                <button
                  type="button"
                  className="toggle-visibility"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                </button>
              </div>
              {isSignup && !error && (
                <span className="field-hint">Use at least {MIN_PASSWORD_LENGTH} characters for account security.</span>
              )}
              {error && (
                <span id="wm-auth-error" className="error-message" role="alert">
                  {error}
                </span>
              )}
            </div>

            <button type="submit" className="connect-btn" disabled={isLoading}>
              {isLoading ? 'Please wait...' : isSignup ? 'Create free account' : 'Sign in to dashboard'}
            </button>
          </form>

          <p className="login-help">
            {isSignup ? 'Already have an account?' : 'First time here?'}{' '}
            <button type="button" className="auth-link" onClick={() => switchMode(isSignup ? 'signin' : 'signup')}>
              {isSignup ? 'Sign in instead' : 'Create a new account'}
            </button>{' '}
            ·{' '}
            <a href="#onboarding" onClick={e => { e.preventDefault(); switchMode(isSignup ? 'signin' : 'signup'); }}>
              {isSignup ? 'Sign-in guide' : 'Quick start'}
            </a>
          </p>
        </div>
      </div>

      <footer className="login-footer">
        <span>© {new Date().getFullYear()} WhatsMefy · WhatsApp Messaging &amp; Automation Platform</span>
      </footer>
    </div>
  );
}
