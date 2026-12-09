import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff, Languages } from 'lucide-react';
import { CustomSelect } from '../components/CustomSelect';
import { languageOptions, resolveSupportedLanguage, type SupportedLanguage } from '../i18n';
import { authApi } from '../services/api';
import { normalizeDeniedPermissions } from '../utils/authLifecycle';
import './Login.css';

export interface LoginSessionResult {
  role?: string;
  engineType?: string;
  scoped?: boolean;
  apiKeyId?: string;
  deniedPermissions?: string[];
}

interface LoginProps {
  onLogin: (session: LoginSessionResult) => void;
}

type Mode = 'signin' | 'signup';

const MIN_PASSWORD_LENGTH = 8;
const CONNECTION_ERROR = 'Unable to reach WhatsMefy. Please check your connection and try again.';

/** WhatsMefy sign-in / sign-up screen. Replaces the original single API-key field. */
export function Login({ onLogin }: LoginProps) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const currentLang = resolveSupportedLanguage(i18n.resolvedLanguage || i18n.language);
  const isSignup = mode === 'signup';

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
        } = await response.json().catch(() => ({}));
        // A 200 only counts if the gateway says the session is valid: a proxy serving the app's HTML for a
        // misrouted /api would otherwise sign anyone in.
        if (data.valid !== true) {
          setError(CONNECTION_ERROR);
          return;
        }
        // The browser must keep the session cookie, or every request after this one answers 401.
        if ((await authApi.getSession()).status === 401) {
          setError('Your browser did not keep the sign-in cookie. Make sure cookies are enabled and try again.');
          return;
        }
        setPassword('');
        onLogin({
          role: data.role,
          engineType: typeof data.engineType === 'string' ? data.engineType : undefined,
          scoped: data.scoped === true,
          apiKeyId: typeof data.apiKeyId === 'string' && data.apiKeyId.length > 0 ? data.apiKeyId : undefined,
          deniedPermissions: normalizeDeniedPermissions(data.deniedPermissions),
        });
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
      <div className="login-card">
        <div className="login-logo">
          <img src="/whatsmefy_logo.svg" alt="WhatsMefy" className="logo-icon" />
          <h1 className="auth-title">{isSignup ? 'Create your account' : 'Welcome back'}</h1>
          <p className="auth-subtitle">
            {isSignup ? 'Connect WhatsApp and start sending in minutes.' : 'Sign in to manage your WhatsApp sessions.'}
          </p>
        </div>

        <div className="login-language">
          <Languages size={18} />
          <CustomSelect
            value={currentLang}
            onChange={value => changeLanguage(value as SupportedLanguage)}
            options={languageOptions.map(opt => ({ value: opt.value, label: opt.label }))}
            ariaLabel={t('common.language')}
          />
        </div>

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
              <label htmlFor="wm-name">Name</label>
              <div className="input-wrapper">
                <input
                  id="wm-name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Your name"
                  maxLength={80}
                />
              </div>
            </div>
          )}

          <div className="input-group">
            <label htmlFor="wm-email">Email</label>
            <div className="input-wrapper">
              <input
                id="wm-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="you@example.com"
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
                placeholder={isSignup ? `At least ${MIN_PASSWORD_LENGTH} characters` : 'Your password'}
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
            {error && (
              <span id="wm-auth-error" className="error-message" role="alert">
                {error}
              </span>
            )}
          </div>

          <button type="submit" className="connect-btn" disabled={isLoading}>
            {isLoading ? 'Please wait...' : isSignup ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <p className="login-help">
          {isSignup ? 'Already have an account?' : 'New to WhatsMefy?'}{' '}
          <button type="button" className="auth-link" onClick={() => switchMode(isSignup ? 'signin' : 'signup')}>
            {isSignup ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </div>

      <footer className="login-footer">
        <span>© {new Date().getFullYear()} WhatsMefy</span>
      </footer>
    </div>
  );
}
