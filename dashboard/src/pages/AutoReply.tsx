import { useState, useEffect, useCallback } from 'react';
import {
  Bot,
  Plus,
  Trash2,
  Power,
  Sparkles,
  MessageCircleReply,
  Clock,
  CheckCircle2,
  Smartphone,
  Info,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useToastActions } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';
import { autoReplyApi, type AutoReplyRule, type AutoReplyLog } from '../services/api';
import './AutoReply.css';

const STARTER_PRESETS: Array<{
  title: string;
  summary: string;
  name: string;
  matchType: AutoReplyRule['match_type'];
  keywords: string;
  replyBody: string;
  targetScope: AutoReplyRule['target_scope'];
  cooldownMin: number;
  priority: number;
}> = [
  {
    title: 'Welcome greeting',
    summary: 'Greets customers who say hi or hello',
    name: 'Welcome Greeting',
    matchType: 'contains',
    keywords: 'hi, hello, hey, good morning',
    replyBody:
      '{Hi|Hello} {{name}}! Thanks for messaging us. Let us know what you need today and a team member will help shortly.',
    targetScope: 'private',
    cooldownMin: 60,
    priority: 10,
  },
  {
    title: 'Prices & catalog',
    summary: 'Sends pricing automatically when asked',
    name: 'Pricing & Catalog',
    matchType: 'contains',
    keywords: 'price, pricing, cost, how much, catalog',
    replyBody:
      'Hi {{name}}, here are our current packages:\n1. Starter Plan\n2. Growth Plan\nReply with the option you want and we will send payment details.',
    targetScope: 'private',
    cooldownMin: 15,
    priority: 5,
  },
  {
    title: 'After-hours fallback',
    summary: 'Catches any unmatched message',
    name: 'General Auto-Reply',
    matchType: 'fallback',
    keywords: '',
    replyBody:
      'Thanks for reaching out, {{name}}! We received your message and will get back to you as soon as possible.',
    targetScope: 'private',
    cooldownMin: 120,
    priority: 99,
  },
];

const MATCH_HELP: Record<AutoReplyRule['match_type'], string> = {
  contains: 'Triggers whenever the word appears anywhere in the customer’s message.',
  exact: 'Triggers only when the entire message matches one of your keywords.',
  starts_with: 'Triggers when the customer’s message starts with one of your keywords.',
  regex: 'Advanced pattern matching for developers using regular expressions.',
  fallback: 'Runs only when no other keyword rule matched the message.',
};

export function AutoReply() {
  useDocumentTitle('Keyword Auto-Reply');
  const { success: toastSuccess, error: toastError } = useToastActions();
  const { data: sessions = [] } = useSessionsQuery(30_000);
  const [rules, setRules] = useState<AutoReplyRule[]>([]);
  const [logs, setLogs] = useState<AutoReplyLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [showBuilder, setShowBuilder] = useState(false);

  // Rule form state
  const [name, setName] = useState('');
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [matchType, setMatchType] = useState<AutoReplyRule['match_type']>('contains');
  const [keywords, setKeywords] = useState('');
  const [replyType, setReplyType] = useState<AutoReplyRule['reply_type']>('text');
  const [replyBody, setReplyBody] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [targetScope, setTargetScope] = useState<AutoReplyRule['target_scope']>('private');
  const [cooldownMin, setCooldownMin] = useState(0);
  const [priority, setPriority] = useState(10);
  const [saving, setSaving] = useState(false);

  const formatSessionLabel = (id: string) => {
    const s = sessions.find(item => item.id === id);
    const shortId = id.replace(/^[a-z0-9]+_/i, '');
    return s?.phone ? `${shortId} (+${s.phone})` : shortId;
  };

  const toggleSessionSelection = (id: string) => {
    setSelectedSessionIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const applyPreset = (preset: (typeof STARTER_PRESETS)[number]) => {
    setName(preset.name);
    setMatchType(preset.matchType);
    setKeywords(preset.keywords);
    setReplyType('text');
    setReplyBody(preset.replyBody);
    setMediaUrl('');
    setTargetScope(preset.targetScope);
    setCooldownMin(preset.cooldownMin);
    setPriority(preset.priority);
    setShowBuilder(true);
  };

  const loadData = useCallback(async () => {
    try {
      const data = await autoReplyApi.list();
      setRules(data.rules || []);
      setLogs(data.logs || []);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to load auto-replies');
    } finally {
      setLoading(false);
    }
  }, [toastError]);

  useEffect(() => {
    void loadData();
    const timer = setInterval(() => void loadData(), 6000);
    return () => clearInterval(timer);
  }, [loadData]);

  const handleCreate = async () => {
    if (!name.trim()) return toastError('Enter a rule name');
    if (matchType !== 'fallback' && !keywords.trim()) return toastError('Enter at least one keyword');
    if (replyType === 'text' && !replyBody.trim()) return toastError('Enter the reply message');

    setSaving(true);
    try {
      await autoReplyApi.create({
        name,
        sessionIds: selectedSessionIds,
        matchType,
        keywords,
        replyType,
        replyBody,
        mediaUrl: replyType === 'text' ? null : mediaUrl,
        targetScope,
        cooldownMin,
        priority,
      });
      toastSuccess('Auto-reply rule created');
      setShowBuilder(false);
      setName('');
      setSelectedSessionIds([]);
      setKeywords('');
      setReplyBody('');
      setMediaUrl('');
      void loadData();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Could not save rule');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (id: string) => {
    try {
      await autoReplyApi.toggle(id);
      void loadData();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Toggle failed');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await autoReplyApi.remove(id);
      toastSuccess('Rule deleted');
      void loadData();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="autoreply-page">
      <PageHeader
        title="Keyword Auto-Reply"
        subtitle="Automatically answer incoming WhatsApp messages with instant replies—no coding needed."
        actions={
          <button type="button" className="btn-primary" onClick={() => setShowBuilder(v => !v)}>
            <Plus size={18} aria-hidden="true" />
            <span>{showBuilder ? 'Close Builder' : 'New Auto-Reply'}</span>
          </button>
        }
      />

      <section className="autoreply-presets-card" aria-label="Quick starter templates">
        <div className="autoreply-presets-head">
          <div className="autoreply-presets-title">
            <Info size={16} aria-hidden="true" />
            <span>Start fast with a ready-made template (click any example to customize)</span>
          </div>
        </div>
        <div className="autoreply-presets-grid">
          {STARTER_PRESETS.map(preset => (
            <button
              key={preset.title}
              type="button"
              className="autoreply-preset-btn"
              onClick={() => applyPreset(preset)}
            >
              <strong>{preset.title}</strong>
              <span>{preset.summary}</span>
            </button>
          ))}
        </div>
      </section>

      {showBuilder && (
        <div className="autoreply-builder">
          {/* Left: Trigger Setup */}
          <div className="autoreply-col">
            <h3>1. When should this reply run?</h3>

            <div className="autoreply-field">
              <label htmlFor="ar-rule-name">Rule Name</label>
              <input
                id="ar-rule-name"
                type="text"
                placeholder="e.g. Price List Inquiry"
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </div>

            <div className="autoreply-field">
              <span className="autoreply-label">Target WhatsApp Line(s)</span>
              <div className="autoreply-chip-row">
                <button
                  type="button"
                  className={selectedSessionIds.length === 0 ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'}
                  onClick={() => setSelectedSessionIds([])}
                >
                  All Lines
                </button>
                {sessions.map(s => {
                  const active = selectedSessionIds.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={active ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'}
                      onClick={() => toggleSessionSelection(s.id)}
                    >
                      <Smartphone size={12} aria-hidden="true" /> {formatSessionLabel(s.id)}
                    </button>
                  );
                })}
              </div>
              <p className="autoreply-hint">
                {selectedSessionIds.length === 0
                  ? 'Active on all connected WhatsApp lines.'
                  : `Active only on ${selectedSessionIds.length} selected line(s).`}
              </p>
            </div>

            <div className="autoreply-field">
              <span className="autoreply-label">How to match incoming messages</span>
              <div className="autoreply-chip-row">
                {(
                  [
                    ['contains', 'Contains word'],
                    ['exact', 'Exact phrase'],
                    ['starts_with', 'Starts with'],
                    ['fallback', 'Any other message'],
                    ['regex', 'Pattern (Regex)'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={matchType === val ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'}
                    onClick={() => setMatchType(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="autoreply-hint">{MATCH_HELP[matchType]}</p>
            </div>

            {matchType !== 'fallback' && (
              <div className="autoreply-field">
                <label htmlFor="ar-keywords">
                  {matchType === 'regex' ? 'Regular Expression' : 'Trigger Words (separate multiple with commas)'}
                </label>
                <input
                  id="ar-keywords"
                  type="text"
                  placeholder={matchType === 'regex' ? '^(price|cost|how much)\\b' : 'price, pricing, how much, catalog'}
                  value={keywords}
                  onChange={e => setKeywords(e.target.value)}
                />
              </div>
            )}

            <div className="autoreply-two-col">
              <div className="autoreply-field">
                <label htmlFor="ar-scope">Where to reply</label>
                <select
                  id="ar-scope"
                  value={targetScope}
                  onChange={e => setTargetScope(e.target.value as AutoReplyRule['target_scope'])}
                >
                  <option value="private">1-on-1 Chats Only</option>
                  <option value="group">Group Chats Only</option>
                  <option value="all">Both Private &amp; Groups</option>
                </select>
              </div>
              <div className="autoreply-field">
                <label htmlFor="ar-cooldown">Wait before repeating (minutes)</label>
                <input
                  id="ar-cooldown"
                  type="number"
                  min={0}
                  value={cooldownMin}
                  onChange={e => setCooldownMin(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="autoreply-field">
              <label htmlFor="ar-priority">Rule Priority (lower number checks first)</label>
              <input
                id="ar-priority"
                type="number"
                min={1}
                value={priority}
                onChange={e => setPriority(Number(e.target.value))}
              />
            </div>
          </div>

          {/* Right: Automated Response */}
          <div className="autoreply-col">
            <h3>2. What should WhatsMefy send back?</h3>

            <div className="autoreply-field">
              <span className="autoreply-label">Message Format</span>
              <div className="autoreply-chip-row">
                {(['text', 'image', 'video', 'document'] as const).map(kind => (
                  <button
                    key={kind}
                    type="button"
                    className={replyType === kind ? 'btn-primary btn-xs cap' : 'btn-secondary btn-xs cap'}
                    onClick={() => setReplyType(kind)}
                  >
                    {kind}
                  </button>
                ))}
              </div>
            </div>

            {replyType !== 'text' && (
              <div className="autoreply-field">
                <label htmlFor="ar-media-url">Public File or Image Link (URL)</label>
                <input
                  id="ar-media-url"
                  type="url"
                  placeholder="https://example.com/pricelist.pdf"
                  value={mediaUrl}
                  onChange={e => setMediaUrl(e.target.value)}
                />
              </div>
            )}

            <div className="autoreply-field autoreply-field-grow">
              <div className="autoreply-label-row">
                <label htmlFor="ar-reply-body">
                  {replyType === 'document' ? 'Document Filename' : 'Reply Message'}
                </label>
                <div className="autoreply-chip-row">
                  <button
                    type="button"
                    className="btn-secondary btn-xxs"
                    onClick={() => setReplyBody(b => `${b} {{name}}`.trim())}
                  >
                    + Customer Name
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xxs"
                    onClick={() => setReplyBody(b => `{Hi|Hello|Hey} {{name}}, ${b}`.trim())}
                  >
                    <Sparkles size={12} aria-hidden="true" /> + Greeting Variation
                  </button>
                </div>
              </div>
              <textarea
                id="ar-reply-body"
                rows={6}
                placeholder="{Hi|Hello} {{name}}! Thanks for reaching out. Here is our price list..."
                value={replyBody}
                onChange={e => setReplyBody(e.target.value)}
              />
              <p className="autoreply-hint">
                Tip: <code>{'{{name}}'}</code> inserts the sender’s WhatsApp name, and{' '}
                <code>{'{Hi|Hello}'}</code> rotates greetings naturally.
              </p>
            </div>

            <button type="button" className="btn-primary autoreply-save-btn" disabled={saving} onClick={handleCreate}>
              <Bot size={18} aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save & Activate Rule'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Active Rules List */}
      {loading ? (
        <div className="autoreply-state-box">Loading auto-reply rules...</div>
      ) : rules.length === 0 ? (
        <div className="autoreply-empty-box">
          <Bot size={40} aria-hidden="true" />
          <h3>No auto-reply rules yet</h3>
          <p>
            Pick a starter template above or click <strong>New Auto-Reply</strong> so WhatsMefy answers messages when
            customers write words like <code>price</code>, <code>info</code>, or <code>hello</code>.
          </p>
          <button type="button" className="btn-primary" onClick={() => setShowBuilder(true)}>
            <Plus size={16} aria-hidden="true" />
            <span>Create your first rule</span>
          </button>
        </div>
      ) : (
        <div className="autoreply-rules-list">
          {rules.map(r => {
            const targetSessions = Array.isArray(r.session_ids) ? r.session_ids : [];
            return (
              <div key={r.id} className={`autoreply-rule-card ${r.is_active ? '' : 'is-paused'}`}>
                <div className="autoreply-rule-main">
                  <div className="autoreply-rule-top">
                    <strong>{r.name}</strong>
                    <span className={`autoreply-status-tag ${r.is_active ? 'is-active' : 'is-paused'}`}>
                      {r.is_active ? 'Active' : 'Paused'}
                    </span>
                    <span className="autoreply-rule-match">
                      {r.match_type === 'fallback'
                        ? 'Fallback · Any unmatched message'
                        : `${r.match_type.replace('_', ' ')} · "${r.keywords}"`}
                    </span>
                  </div>
                  <p className="autoreply-rule-reply">
                    Reply ({r.reply_type}): <em>{r.reply_body || r.media_url}</em>
                  </p>
                  <div className="autoreply-rule-meta">
                    <span>
                      <Smartphone size={13} aria-hidden="true" /> Lines:{' '}
                      <strong>
                        {targetSessions.length === 0
                          ? 'All Lines'
                          : targetSessions.map(formatSessionLabel).join(', ')}
                      </strong>
                    </span>
                    <span>Scope: {r.target_scope}</span>
                    <span>
                      <Clock size={13} aria-hidden="true" /> Cooldown: {r.cooldown_min}m
                    </span>
                    <span>
                      <CheckCircle2 size={13} aria-hidden="true" /> Sent: <strong>{r.hit_count}</strong>
                    </span>
                  </div>
                </div>

                <div className="autoreply-rule-actions">
                  <button type="button" className="btn-secondary btn-xs" onClick={() => handleToggle(r.id)}>
                    <Power size={14} aria-hidden="true" />
                    <span>{r.is_active ? 'Pause' : 'Enable'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => handleDelete(r.id)}
                    aria-label={`Delete ${r.name}`}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Recent Auto-Reply Activity Log */}
      {logs.length > 0 && (
        <section className="autoreply-logs-card">
          <h3>
            <MessageCircleReply size={18} aria-hidden="true" /> Recent Auto-Replies ({logs.length})
          </h3>
          <div className="autoreply-table-wrap">
            <table className="autoreply-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Line</th>
                  <th>Customer</th>
                  <th>Incoming Message</th>
                  <th>Rule</th>
                  <th>Reply Sent</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id}>
                    <td className="mono">{new Date(l.created_at).toLocaleTimeString()}</td>
                    <td>{l.session_id ? formatSessionLabel(l.session_id) : '—'}</td>
                    <td>{l.sender_name || l.chat_id}</td>
                    <td>{l.incoming_text}</td>
                    <td className="strong-cell">{l.rule_name}</td>
                    <td>{l.reply_sent}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
