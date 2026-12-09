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
} from 'lucide-react';
import { useToastActions } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';

interface AutoReplyRule {
  id: string;
  name: string;
  session_ids?: string[];
  match_type: 'contains' | 'exact' | 'starts_with' | 'regex' | 'fallback';
  keywords: string;
  reply_type: 'text' | 'image' | 'video' | 'document';
  reply_body: string;
  media_url: string | null;
  target_scope: 'private' | 'group' | 'all';
  cooldown_min: number;
  priority: number;
  is_active: boolean;
  hit_count: number;
  created_at: string;
}

interface AutoReplyLog {
  id: string;
  rule_name: string;
  session_id?: string;
  chat_id: string;
  sender_name: string;
  incoming_text: string;
  reply_sent: string;
  created_at: string;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(init?.headers || {}),
    },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `Request failed (${res.status})`);
  return data as T;
}

export function AutoReply() {
  const { success: toastSuccess, error: toastError } = useToastActions();
  const { data: sessions = [] } = useSessionsQuery(30_000);
  const [rules, setRules] = useState<AutoReplyRule[]>([]);
  const [logs, setLogs] = useState<AutoReplyLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [showBuilder, setShowBuilder] = useState(false);

  // Rule form state
  const [name, setName] = useState('');
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [matchType, setMatchType] = useState<'contains' | 'exact' | 'starts_with' | 'regex' | 'fallback'>('contains');
  const [keywords, setKeywords] = useState('');
  const [replyType, setReplyType] = useState<'text' | 'image' | 'video' | 'document'>('text');
  const [replyBody, setReplyBody] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [targetScope, setTargetScope] = useState<'private' | 'group' | 'all'>('private');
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

  const loadData = useCallback(async () => {
    try {
      const data = await apiFetch<{ rules: AutoReplyRule[]; logs: AutoReplyLog[] }>('/autoreplies');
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
      await apiFetch('/autoreplies', {
        method: 'POST',
        body: JSON.stringify({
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
        }),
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
      await apiFetch(`/autoreplies/${id}/toggle`, { method: 'PATCH' });
      void loadData();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Toggle failed');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/autoreplies/${id}`, { method: 'DELETE' });
      toastSuccess('Rule deleted');
      void loadData();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="page-container" style={{ maxWidth: 1180, margin: '0 auto', padding: '24px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
            <Bot size={24} /> Keyword Auto-Reply
          </h1>
          <p style={{ margin: '4px 0 0', opacity: 0.75, fontSize: 14 }}>
            Automatically respond to incoming WhatsApp keywords per session or across all connected numbers
          </p>
        </div>
        <button className="btn-primary" onClick={() => setShowBuilder(v => !v)}>
          <Plus size={18} /> {showBuilder ? 'Close Rule Builder' : 'New Auto-Reply'}
        </button>
      </div>

      {showBuilder && (
        <div
          style={{
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            padding: 20,
            marginBottom: 24,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: 20,
          }}
        >
          {/* Left: Trigger Setup */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>1. Trigger Condition</h3>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Rule Name</label>
              <input
                type="text"
                placeholder="e.g. Price List Inquiry"
                value={name}
                onChange={e => setName(e.target.value)}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                Target WhatsApp Session(s)
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={selectedSessionIds.length === 0 ? 'btn-primary' : 'btn-secondary'}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setSelectedSessionIds([])}
                >
                  All Sessions
                </button>
                {sessions.map(s => {
                  const active = selectedSessionIds.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={active ? 'btn-primary' : 'btn-secondary'}
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() => toggleSessionSelection(s.id)}
                    >
                      <Smartphone size={12} /> {formatSessionLabel(s.id)}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
                {selectedSessionIds.length === 0
                  ? 'Applies to all connected WhatsApp sessions.'
                  : `Active on ${selectedSessionIds.length} selected session(s).`}
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Match Type</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(
                  [
                    ['contains', 'Contains'],
                    ['exact', 'Exact Match'],
                    ['starts_with', 'Starts With'],
                    ['regex', 'Regex'],
                    ['fallback', 'Fallback (Any)'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={matchType === val ? 'btn-primary' : 'btn-secondary'}
                    style={{ padding: '6px 10px', fontSize: 12 }}
                    onClick={() => setMatchType(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {matchType !== 'fallback' && (
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  {matchType === 'regex' ? 'Regular Expression' : 'Trigger Keywords (comma-separated)'}
                </label>
                <input
                  type="text"
                  placeholder={matchType === 'regex' ? '^(price|cost|how much)\\b' : 'price, pricing, how much, catalogue'}
                  value={keywords}
                  onChange={e => setKeywords(e.target.value)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Chat Scope</label>
                <select
                  value={targetScope}
                  onChange={e => setTargetScope(e.target.value as 'private' | 'group' | 'all')}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                >
                  <option value="private">Private Chats Only</option>
                  <option value="group">Groups Only</option>
                  <option value="all">Private & Groups</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Cooldown (minutes)</label>
                <input
                  type="number"
                  min={0}
                  value={cooldownMin}
                  onChange={e => setCooldownMin(Number(e.target.value))}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 12, opacity: 0.8, marginBottom: 4 }}>
                Priority (lower number matches first)
              </label>
              <input
                type="number"
                min={1}
                value={priority}
                onChange={e => setPriority(Number(e.target.value))}
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
              />
            </div>
          </div>

          {/* Right: Automated Response */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>2. Automated Response</h3>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Response Type</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(['text', 'image', 'video', 'document'] as const).map(t => (
                  <button
                    key={t}
                    type="button"
                    className={replyType === t ? 'btn-primary' : 'btn-secondary'}
                    style={{ textTransform: 'capitalize', padding: '6px 12px', fontSize: 13 }}
                    onClick={() => setReplyType(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {replyType !== 'text' && (
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Public Media URL</label>
                <input
                  type="url"
                  placeholder="https://example.com/pricelist.pdf"
                  value={mediaUrl}
                  onChange={e => setMediaUrl(e.target.value)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
            )}

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  {replyType === 'document' ? 'Document Filename' : 'Reply Message / Caption'}
                </label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ padding: '2px 8px', fontSize: 12 }}
                    onClick={() => setReplyBody(b => `${b} {{name}}`.trim())}
                  >
                    + {'{{name}}'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ padding: '2px 8px', fontSize: 12 }}
                    onClick={() => setReplyBody(b => `{Hi|Hello|Hey} {{name}}, ${b}`.trim())}
                  >
                    <Sparkles size={12} /> + Spintax
                  </button>
                </div>
              </div>
              <textarea
                rows={5}
                placeholder="{Hi|Hello} {{name}}! Thanks for reaching out. Here is our price list..."
                value={replyBody}
                onChange={e => setReplyBody(e.target.value)}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', resize: 'vertical' }}
              />
            </div>

            <button
              className="btn-primary"
              disabled={saving}
              onClick={handleCreate}
              style={{ marginTop: 'auto', justifyContent: 'center', padding: '11px 16px' }}
            >
              <Bot size={18} /> {saving ? 'Saving...' : 'Save & Activate Rule'}
            </button>
          </div>
        </div>
      )}

      {/* Active Rules List */}
      {loading ? (
        <div style={{ padding: 40, textAlign: 'center', opacity: 0.7 }}>Loading auto-reply rules...</div>
      ) : rules.length === 0 ? (
        <div
          style={{
            padding: 48,
            textAlign: 'center',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            marginBottom: 24,
          }}
        >
          <Bot size={40} style={{ opacity: 0.4, marginBottom: 12 }} />
          <h3 style={{ margin: '0 0 6px' }}>No auto-reply rules yet</h3>
          <p style={{ margin: 0, opacity: 0.7, fontSize: 14 }}>
            Click <strong>New Auto-Reply</strong> to respond automatically when contacts message keywords like <code>price</code>, <code>info</code>, or <code>yes</code>.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 28 }}>
          {rules.map(r => {
            const targetSessions = Array.isArray(r.session_ids) ? r.session_ids : [];
            return (
              <div
                key={r.id}
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: 12,
                  padding: 16,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  opacity: r.is_active ? 1 : 0.6,
                }}
              >
                <div style={{ flex: 1, minWidth: 240 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 16 }}>{r.name}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: r.is_active ? 'rgba(34,197,94,0.15)' : 'rgba(148,163,184,0.2)',
                      }}
                    >
                      {r.is_active ? 'ACTIVE' : 'PAUSED'}
                    </span>
                    <span style={{ fontSize: 12, opacity: 0.75 }}>
                      [{r.match_type}] {r.match_type === 'fallback' ? 'Any unmatched message' : `"${r.keywords}"`}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, marginTop: 6, opacity: 0.85 }}>
                    Reply ({r.reply_type}): <em>{r.reply_body || r.media_url}</em>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                    <span>
                      <Smartphone size={12} style={{ verticalAlign: 'middle' }} /> Sessions:{' '}
                      <strong>
                        {targetSessions.length === 0
                          ? 'All Sessions'
                          : targetSessions.map(formatSessionLabel).join(', ')}
                      </strong>
                    </span>
                    <span>Scope: {r.target_scope}</span>
                    <span><Clock size={12} style={{ verticalAlign: 'middle' }} /> Cooldown: {r.cooldown_min}m</span>
                    <span><CheckCircle2 size={12} style={{ verticalAlign: 'middle' }} /> Triggered: <strong>{r.hit_count}</strong></span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn-secondary" style={{ padding: '6px 10px', fontSize: 12 }} onClick={() => handleToggle(r.id)}>
                    <Power size={14} /> {r.is_active ? 'Disable' : 'Enable'}
                  </button>
                  <button className="btn-secondary" style={{ padding: '6px 10px', fontSize: 12 }} onClick={() => handleDelete(r.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Recent Auto-Reply Activity Log */}
      {logs.length > 0 && (
        <div
          style={{
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            padding: 18,
          }}
        >
          <h3 style={{ margin: '0 0 12px', fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
            <MessageCircleReply size={18} /> Recent Auto-Replies ({logs.length})
          </h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>
                  <th style={{ padding: 8 }}>Time</th>
                  <th style={{ padding: 8 }}>Session</th>
                  <th style={{ padding: 8 }}>Sender</th>
                  <th style={{ padding: 8 }}>Incoming</th>
                  <th style={{ padding: 8 }}>Rule</th>
                  <th style={{ padding: 8 }}>Reply Sent</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: 8, whiteSpace: 'nowrap', opacity: 0.7 }}>
                      {new Date(l.created_at).toLocaleTimeString()}
                    </td>
                    <td style={{ padding: 8, fontSize: 12, opacity: 0.8 }}>
                      {l.session_id ? formatSessionLabel(l.session_id) : '—'}
                    </td>
                    <td style={{ padding: 8 }}>{l.sender_name || l.chat_id}</td>
                    <td style={{ padding: 8 }}>{l.incoming_text}</td>
                    <td style={{ padding: 8, fontWeight: 600 }}>{l.rule_name}</td>
                    <td style={{ padding: 8, opacity: 0.85 }}>{l.reply_sent}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
