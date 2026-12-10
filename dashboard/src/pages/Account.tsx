import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Info, KeyRound, Loader2, Plus, Terminal, Trash2 } from 'lucide-react';
import { accountApi, type CreatedWhatsMefyKey, type WhatsMefyKey } from '../services/api';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useToast } from '../hooks/useToast';
import { copyToClipboard } from '../utils/clipboard';
import './Account.css';

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : '—');

/** Plan usage and WhatsMefy API keys, so customers can call WhatsMefy from their own apps. */
export function Account() {
  useDocumentTitle('API access');
  const toast = useToast();
  const queryClient = useQueryClient();
  const [keyName, setKeyName] = useState('');
  const [newKey, setNewKey] = useState<CreatedWhatsMefyKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const me = useQuery({ queryKey: ['account', 'me'], queryFn: accountApi.me });
  const keys = useQuery({ queryKey: ['account', 'keys'], queryFn: accountApi.listKeys });

  const createKey = useMutation({
    mutationFn: (name: string) => accountApi.createKey(name),
    onSuccess: created => {
      setNewKey(created);
      setCopied(false);
      setKeyName('');
      void queryClient.invalidateQueries({ queryKey: ['account', 'keys'] });
    },
    onError: err => toast.error('Could not create the key', err instanceof Error ? err.message : undefined),
  });

  const revokeKey = useMutation({
    mutationFn: (id: string) => accountApi.revokeKey(id),
    onSuccess: () => {
      toast.success('Key revoked');
      void queryClient.invalidateQueries({ queryKey: ['account', 'keys'] });
    },
    onError: err => toast.error('Could not revoke the key', err instanceof Error ? err.message : undefined),
  });

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const name = keyName.trim();
    if (!name || createKey.isPending) return;
    createKey.mutate(name);
  };

  const handleCopy = async () => {
    if (!newKey) return;
    const ok = await copyToClipboard(newKey.key);
    setCopied(ok);
    if (!ok) toast.error('Could not copy', 'Select the key and copy it manually.');
  };

  const activeKeys: WhatsMefyKey[] = (keys.data ?? []).filter(k => !k.revokedAt);
  const revokedKeys: WhatsMefyKey[] = (keys.data ?? []).filter(k => k.revokedAt);
  const apiBase = `${window.location.origin}/api`;
  const curlExample = `curl -H "X-API-Key: YOUR_API_KEY" "${apiBase}/sessions"`;

  const handleCopySnippet = async () => {
    const ok = await copyToClipboard(curlExample);
    setCopiedSnippet(ok);
    if (ok) toast.success('Example command copied');
  };

  return (
    <div className="account-page">
      <PageHeader
        title="API access"
        subtitle="Check your workspace limits and create secret keys to connect tools like Zapier, Make, Shopify, or your own website."
      />

      <div className="account-explainer" role="note">
        <Info size={16} aria-hidden="true" />
        <span>
          <strong>What is an API key?</strong> Think of it like a private pass for another app (such as Zapier, Make, or
          your online store) so it can send WhatsApp order updates through your account without needing your login
          password.
        </span>
      </div>

      <section className="account-card">
        <h2>Your workspace plan</h2>
        {me.isLoading ? (
          <Loader2 className="animate-spin" size={20} />
        ) : me.data ? (
          <dl className="account-facts">
            <div>
              <dt>Signed in as</dt>
              <dd>
                {me.data.name} · {me.data.email}
              </dd>
            </div>
            <div>
              <dt>Connected WhatsApp lines</dt>
              <dd className="tabular-nums">
                {me.data.sessionCount} of {me.data.sessionLimit} used
              </dd>
            </div>
          </dl>
        ) : (
          <p className="account-muted">Could not load your account.</p>
        )}
      </section>

      <section className="account-card">
        <h2>API keys</h2>
        <p className="account-muted">
          Paste a key into the <code>X-API-Key</code> header when connecting an outside app to <code>{apiBase}</code>.
          Each new key is shown only once when created, so save it somewhere safe right away.
        </p>

        <form className="account-create" onSubmit={handleCreate}>
          <input
            type="text"
            value={keyName}
            onChange={e => setKeyName(e.target.value)}
            placeholder="Give this key a label (e.g. Shopify Store or Zapier)"
            maxLength={60}
            aria-label="Key name"
          />
          <button type="submit" className="btn-primary" disabled={!keyName.trim() || createKey.isPending}>
            {createKey.isPending ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}
            <span>Create key</span>
          </button>
        </form>

        {newKey && (
          <div className="account-newkey" role="status">
            <strong>Copy your new key now. You will not see it again.</strong>
            <div className="account-newkey-row">
              <code>{newKey.key}</code>
              <button type="button" className="btn-secondary" onClick={() => void handleCopy()}>
                {copied ? <Check size={16} /> : <Copy size={16} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <button type="button" className="account-dismiss" onClick={() => setNewKey(null)}>
              I have saved it
            </button>
          </div>
        )}

        {keys.isLoading ? (
          <Loader2 className="animate-spin" size={20} />
        ) : activeKeys.length === 0 ? (
          <p className="account-muted">No active keys yet. Create one above if you want to connect an external app.</p>
        ) : (
          <div className="account-table-wrap">
            <table className="account-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Key Preview</th>
                  <th>Created</th>
                  <th>Last used</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {activeKeys.map(key => (
                  <tr key={key.id}>
                    <td>
                      <KeyRound size={14} aria-hidden="true" /> {key.name}
                    </td>
                    <td>
                      <code>{key.prefix}…</code>
                    </td>
                    <td>{formatDate(key.createdAt)}</td>
                    <td>{formatDate(key.lastUsedAt)}</td>
                    <td>
                      <button
                        type="button"
                        className="btn-danger"
                        disabled={revokeKey.isPending}
                        onClick={() => {
                          if (window.confirm(`Revoke "${key.name}"? Apps using it will stop working.`)) {
                            revokeKey.mutate(key.id);
                          }
                        }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Revoke</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {revokedKeys.length > 0 && (
          <p className="account-muted">
            {revokedKeys.length} revoked key{revokedKeys.length === 1 ? '' : 's'} not shown.
          </p>
        )}
      </section>

      <section className="account-card">
        <h2>
          <Terminal size={17} aria-hidden="true" /> Quick connection reference
        </h2>
        <p className="account-muted">
          If a developer or automation tool asks for your endpoint details, share these three values:
        </p>
        <dl className="account-facts account-facts-spaced">
          <div>
            <dt>API Base URL</dt>
            <dd>
              <code>{apiBase}</code>
            </dd>
          </div>
          <div>
            <dt>Auth Header</dt>
            <dd>
              <code>X-API-Key</code>
            </dd>
          </div>
        </dl>
        <div className="account-snippet-box">
          <pre>{curlExample}</pre>
          <button type="button" className="btn-secondary" onClick={() => void handleCopySnippet()}>
            {copiedSnippet ? <Check size={15} /> : <Copy size={15} />}
            <span>{copiedSnippet ? 'Copied' : 'Copy test command'}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

export default Account;
