import { useState, useEffect, useCallback } from 'react';
import {
  UserPlus,
  Save,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  Smartphone,
  Send,
  Contact,
} from 'lucide-react';
import { useToastActions } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';

interface FollowUpRule {
  id: string;
  keywords: string;
  match_type: 'contains' | 'exact' | 'starts_with';
  reply_body: string;
  tag_custom1: string;
}

interface AutoSaverConfig {
  is_active: boolean;
  session_ids?: string[];
  target_list_id: string | null;
  name_template: string;
  prefix: string;
  suffix: string;
  default_name: string;
  counter_next: number;
  counter_pad: number;
  trigger_mode: 'all' | 'keyword';
  start_keywords: string;
  start_message: string;
  send_vcard: boolean;
  vcard_name: string;
  vcard_phone: string;
  follow_up_rules: FollowUpRule[];
  saved_count: number;
}

interface SavedLead {
  id: string;
  phone: string;
  wa_name: string;
  saved_name: string;
  counter_num: number;
  wa_synced: boolean;
  sync_error: string;
  tag: string;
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

const FORMAT_PRESETS = [
  { label: 'Prefix + Count + Name (AB1 Temitope)', tpl: '{{prefix}}{{counter}} {{name}}' },
  { label: 'Name + Prefix + Count (Temitope AB1)', tpl: '{{name}} {{prefix}}{{counter}}' },
  { label: 'Prefix - Name - Count (AB - Temitope - 1)', tpl: '{{prefix}} - {{name}} - {{counter}}' },
  { label: 'Prefix + Count Only (AB1)', tpl: '{{prefix}}{{counter}}' },
  { label: 'Name + Suffix (Temitope VIP)', tpl: '{{name}} {{suffix}}' },
];

function computePreview(cfg: AutoSaverConfig, sampleWaName: string, offset = 0): string {
  const counter = (Number(cfg.counter_next) || 1) + offset;
  const pad = Math.max(0, Math.min(6, Number(cfg.counter_pad) || 0));
  const counterStr = pad > 0 ? String(counter).padStart(pad, '0') : String(counter);
  const baseName = sampleWaName.trim() || cfg.default_name || 'Customer';

  const vars: Record<string, string> = {
    prefix: (cfg.prefix || '').trim(),
    suffix: (cfg.suffix || '').trim(),
    counter: counterStr,
    name: baseName,
    phone: '2348100151048',
  };

  return (cfg.name_template || '{{prefix}}{{counter}} {{name}}')
    .replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_, k) => vars[k.toLowerCase()] ?? '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function AutoSaver() {
  const { success: toastSuccess, error: toastError } = useToastActions();
  const { data: sessions = [] } = useSessionsQuery(30_000);
  const [testSessionId, setTestSessionId] = useState<string>('');
  const [cfg, setCfg] = useState<AutoSaverConfig | null>(null);
  const [leads, setLeads] = useState<SavedLead[]>([]);
  const [lists, setLists] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Live preview sample & quick test save
  const [sampleName, setSampleName] = useState('Temitope');
  const [testPhone, setTestPhone] = useState('');
  const [testName, setTestName] = useState('');
  const [testingSave, setTestingSave] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const data = await apiFetch<{
        config: AutoSaverConfig;
        leads: SavedLead[];
        lists: Array<{ id: string; name: string }>;
      }>('/autosaver');
      setCfg({
        ...data.config,
        session_ids: Array.isArray(data.config.session_ids) ? data.config.session_ids : [],
        follow_up_rules: Array.isArray(data.config.follow_up_rules) ? data.config.follow_up_rules : [],
      });
      setLeads(data.leads || []);
      setLists(data.lists || []);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to load Auto-Saver');
    } finally {
      setLoading(false);
    }
  }, [toastError]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveConfig = async (overrideActive?: boolean) => {
    if (!cfg) return;
    setSaving(true);
    try {
      const payload = overrideActive !== undefined ? { ...cfg, is_active: overrideActive } : cfg;
      const res = await apiFetch<{ config: AutoSaverConfig }>('/autosaver', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setCfg({
        ...res.config,
        session_ids: Array.isArray(res.config.session_ids) ? res.config.session_ids : [],
        follow_up_rules: Array.isArray(res.config.follow_up_rules) ? res.config.follow_up_rules : [],
      });
      toastSuccess(overrideActive !== undefined
        ? (overrideActive ? 'Contact Auto-Saver activated!' : 'Contact Auto-Saver paused')
        : 'Auto-Saver settings saved');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleTestSave = async () => {
    if (!testPhone.trim()) return toastError('Enter a phone number to test');
    setTestingSave(true);
    try {
      const res = await apiFetch<{ savedName: string }>('/autosaver/test-save', {
        method: 'POST',
        body: JSON.stringify({ phone: testPhone, name: testName, sessionId: testSessionId || undefined }),
      });
      toastSuccess(`Saved to WhatsApp phonebook as "${res.savedName}"`);
      setTestPhone('');
      setTestName('');
      await loadData();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Test save failed');
    } finally {
      setTestingSave(false);
    }
  };

  const addFollowUpRule = () => {
    if (!cfg) return;
    setCfg({
      ...cfg,
      follow_up_rules: [
        ...cfg.follow_up_rules,
        {
          id: crypto.randomUUID(),
          keywords: 'done, saved, 1',
          match_type: 'contains',
          reply_body: 'Awesome {{name}}! You are now locked in for our exclusive updates.',
          tag_custom1: 'Saved Back',
        },
      ],
    });
  };

  if (loading || !cfg) {
    return <div style={{ padding: 40, textAlign: 'center', opacity: 0.7 }}>Loading Contact Auto-Saver...</div>;
  }

  const preview1 = computePreview(cfg, sampleName, 0);
  const preview2 = computePreview(cfg, 'Adebola', 1);
  const previewNoName = computePreview(cfg, '', 2);

  return (
    <div className="page-container" style={{ maxWidth: 1220, margin: '0 auto', padding: '24px 20px' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
            <UserPlus size={24} /> WhatsApp Contact Auto-Saver
          </h1>
          <p style={{ margin: '4px 0 0', opacity: 0.75, fontSize: 14 }}>
            Automatically save new incoming leads straight to your WhatsApp phonebook with numbered prefixes, start messages & trigger funnels
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button
            type="button"
            className={cfg.is_active ? 'btn-primary' : 'btn-secondary'}
            onClick={() => void handleSaveConfig(!cfg.is_active)}
          >
            {cfg.is_active ? '● Auto-Saver ON' : '○ Auto-Saver OFF'}
          </button>
          <button type="button" className="btn-primary" disabled={saving} onClick={() => void handleSaveConfig()}>
            <Save size={16} /> {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </div>

      {/* Main 2-Column Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20, marginBottom: 24 }}>
        {/* Left: Naming Rules + Live Phonebook Preview */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Live WhatsApp Phonebook Preview Card */}
          <div
            style={{
              background: 'linear-gradient(135deg, rgba(34,197,94,0.12), rgba(16,185,129,0.04))',
              border: '1px solid rgba(34,197,94,0.35)',
              borderRadius: 14,
              padding: 18,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Smartphone size={15} /> Live WhatsApp Phonebook Preview
              </span>
              <span style={{ fontSize: 12, opacity: 0.8 }}>{cfg.saved_count} saved so far</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                { label: 'Next Lead (With WA Name)', name: preview1, sub: '+234 810 015 1048' },
                { label: '2nd Lead (With WA Name)', name: preview2, sub: '+234 802 334 9910' },
                { label: 'Lead Without Public Name', name: previewNoName, sub: '+234 705 269 0477' },
              ].map((item, i) => (
                <div
                  key={i}
                  style={{
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: '50%',
                      background: 'rgba(34,197,94,0.18)',
                      color: '#22c55e',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: 14,
                      flexShrink: 0,
                    }}
                  >
                    {item.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {item.name}
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.65 }}>{item.sub} • {item.label}</div>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, opacity: 0.75 }}>Test Sample Name:</span>
              <input
                type="text"
                value={sampleName}
                onChange={e => setSampleName(e.target.value)}
                placeholder="Temitope"
                style={{ flex: 1, padding: '5px 10px', borderRadius: 7, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
              />
            </div>
          </div>

          {/* Naming Format Builder */}
          <div
            style={{
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: 12,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <h3 style={{ margin: 0, fontSize: 16 }}>1. Active WhatsApp Session(s) & Naming Format</h3>

            <div>
              <label style={{ display: 'block', fontSize: 12, opacity: 0.8, marginBottom: 4 }}>
                Capture New Leads From Session(s)
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={(cfg.session_ids || []).length === 0 ? 'btn-primary' : 'btn-secondary'}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setCfg({ ...cfg, session_ids: [] })}
                >
                  All Sessions
                </button>
                {sessions.map(s => {
                  const current = cfg.session_ids || [];
                  const active = current.includes(s.id);
                  const shortId = s.id.replace(/^[a-z0-9]+_/i, '');
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={active ? 'btn-primary' : 'btn-secondary'}
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() =>
                        setCfg({
                          ...cfg,
                          session_ids: active ? current.filter(x => x !== s.id) : [...current, s.id],
                        })
                      }
                    >
                      <Smartphone size={12} /> {shortId}{s.phone ? ` (+${s.phone})` : ''}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>
                {(cfg.session_ids || []).length === 0
                  ? 'Auto-saving incoming contacts on all connected sessions.'
                  : `Auto-saving restricted to ${(cfg.session_ids || []).length} selected session(s).`}
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 12, opacity: 0.8, marginBottom: 4 }}>Quick Format Presets</label>
              <select
                value={FORMAT_PRESETS.some(p => p.tpl === cfg.name_template) ? cfg.name_template : ''}
                onChange={e => e.target.value && setCfg({ ...cfg, name_template: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
              >
                <option value="">Custom Format Template...</option>
                {FORMAT_PRESETS.map(p => (
                  <option key={p.tpl} value={p.tpl}>{p.label}</option>
                ))}
              </select>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <label style={{ fontSize: 12, opacity: 0.8 }}>Custom Template</label>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {['{{prefix}}', '{{counter}}', '{{name}}', '{{suffix}}'].map(tag => (
                    <button
                      key={tag}
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '2px 6px', fontSize: 11 }}
                      onClick={() => setCfg({ ...cfg, name_template: `${cfg.name_template} ${tag}`.trim() })}
                    >
                      +{tag}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="text"
                value={cfg.name_template}
                onChange={e => setCfg({ ...cfg, name_template: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontFamily: 'monospace', fontSize: 13 }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Business Prefix</label>
                <input
                  type="text"
                  placeholder="e.g. AB"
                  value={cfg.prefix}
                  onChange={e => setCfg({ ...cfg, prefix: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Business Suffix</label>
                <input
                  type="text"
                  placeholder="e.g. VIP"
                  value={cfg.suffix}
                  onChange={e => setCfg({ ...cfg, suffix: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Next Counter Number</label>
                <input
                  type="number"
                  min={1}
                  value={cfg.counter_next}
                  onChange={e => setCfg({ ...cfg, counter_next: Number(e.target.value) })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Zero Padding (0 = AB1, 3 = AB001)</label>
                <input
                  type="number"
                  min={0}
                  max={6}
                  value={cfg.counter_pad}
                  onChange={e => setCfg({ ...cfg, counter_pad: Number(e.target.value) })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Fallback Name (if hidden)</label>
                <input
                  type="text"
                  value={cfg.default_name}
                  onChange={e => setCfg({ ...cfg, default_name: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Also Mirror to Contact List</label>
                <select
                  value={cfg.target_list_id || ''}
                  onChange={e => setCfg({ ...cfg, target_list_id: e.target.value || null })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
                >
                  <option value="">None (WhatsApp Phonebook Only)</option>
                  {lists.map(l => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Start Message, vCard & Trigger Responses */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div
            style={{
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: 12,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <h3 style={{ margin: 0, fontSize: 16 }}>2. Trigger & Start Message</h3>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>When to Save Contact</label>
                <select
                  value={cfg.trigger_mode}
                  onChange={e => setCfg({ ...cfg, trigger_mode: e.target.value as 'all' | 'keyword' })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
                >
                  <option value="all">Any First Message (All New Chats)</option>
                  <option value="keyword">Specific Start Keywords Only</option>
                </select>
              </div>

              {cfg.trigger_mode === 'keyword' && (
                <div>
                  <label style={{ display: 'block', fontSize: 12, opacity: 0.8 }}>Start Keywords (comma-separated)</label>
                  <input
                    type="text"
                    placeholder="hi, hello, save, menu"
                    value={cfg.start_keywords}
                    onChange={e => setCfg({ ...cfg, start_keywords: e.target.value })}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
                  />
                </div>
              )}
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <label style={{ fontSize: 12, opacity: 0.8 }}>Welcome / Start Message (leave empty to save silently)</label>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ padding: '2px 6px', fontSize: 11 }}
                    onClick={() => setCfg({ ...cfg, start_message: `${cfg.start_message} {{saved_name}}`.trim() })}
                  >
                    +{'{{saved_name}}'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ padding: '2px 6px', fontSize: 11 }}
                    onClick={() => setCfg({ ...cfg, start_message: `${cfg.start_message} {{name}}`.trim() })}
                  >
                    +{'{{name}}'}
                  </button>
                </div>
              </div>
              <textarea
                rows={3}
                value={cfg.start_message}
                onChange={e => setCfg({ ...cfg, start_message: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
              />
            </div>

            {/* Business vCard Option */}
            <div style={{ padding: 12, borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--bg-primary)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={cfg.send_vcard}
                  onChange={e => setCfg({ ...cfg, send_vcard: e.target.checked })}
                />
                <Contact size={15} /> Also Send Our Business Contact Card (vCard) so they save us back
              </label>

              {cfg.send_vcard && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
                  <input
                    type="text"
                    placeholder="Business Name (e.g. Abrocodes)"
                    value={cfg.vcard_name}
                    onChange={e => setCfg({ ...cfg, vcard_name: e.target.value })}
                    style={{ padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'inherit', fontSize: 13 }}
                  />
                  <input
                    type="text"
                    placeholder="Your Phone (e.g. 2348012345678)"
                    value={cfg.vcard_phone}
                    onChange={e => setCfg({ ...cfg, vcard_phone: e.target.value })}
                    style={{ padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'inherit', fontSize: 13 }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* 3. Follow-Up Trigger Responses */}
          <div
            style={{
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: 12,
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>3. Follow-Up Trigger Responses</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.7 }}>
                  Trigger replies & tag saved contacts when they reply (e.g. "DONE", "1", "PRICE")
                </p>
              </div>
              <button type="button" className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={addFollowUpRule}>
                <Plus size={14} /> Add Trigger
              </button>
            </div>

            {cfg.follow_up_rules.length === 0 ? (
              <div style={{ padding: 14, textAlign: 'center', fontSize: 12, opacity: 0.65, border: '1px dashed var(--border-color)', borderRadius: 8 }}>
                No follow-up triggers added yet.
              </div>
            ) : (
              cfg.follow_up_rules.map((rule, idx) => (
                <div
                  key={rule.id || idx}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="text"
                      placeholder="Keywords (e.g. done, saved, 1)"
                      value={rule.keywords}
                      onChange={e => {
                        const next = [...cfg.follow_up_rules];
                        next[idx] = { ...rule, keywords: e.target.value };
                        setCfg({ ...cfg, follow_up_rules: next });
                      }}
                      style={{ flex: 1, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'inherit', fontSize: 12 }}
                    />
                    <input
                      type="text"
                      placeholder="Tag (optional)"
                      value={rule.tag_custom1}
                      onChange={e => {
                        const next = [...cfg.follow_up_rules];
                        next[idx] = { ...rule, tag_custom1: e.target.value };
                        setCfg({ ...cfg, follow_up_rules: next });
                      }}
                      style={{ width: 120, padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'inherit', fontSize: 12 }}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '4px 7px' }}
                      onClick={() =>
                        setCfg({
                          ...cfg,
                          follow_up_rules: cfg.follow_up_rules.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    placeholder="Reply message..."
                    value={rule.reply_body}
                    onChange={e => {
                      const next = [...cfg.follow_up_rules];
                      next[idx] = { ...rule, reply_body: e.target.value };
                      setCfg({ ...cfg, follow_up_rules: next });
                    }}
                    style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'inherit', fontSize: 12 }}
                  />
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Quick Direct Phonebook Test Bar + Saved Contacts History */}
      <div
        style={{
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border-color)',
          borderRadius: 12,
          padding: 18,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={17} /> Auto-Saved WhatsApp Phonebook Contacts ({leads.length})
          </h3>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <select
              value={testSessionId}
              onChange={e => setTestSessionId(e.target.value)}
              aria-label="Target session for test save"
              style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
            >
              <option value="">Latest Session</option>
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.id.replace(/^[a-z0-9]+_/i, '')}{s.phone ? ` (+${s.phone})` : ''}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Test Phone (234810...)"
              value={testPhone}
              onChange={e => setTestPhone(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
            />
            <input
              type="text"
              placeholder="Name (optional)"
              value={testName}
              onChange={e => setTestName(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
            />
            <button type="button" className="btn-primary" style={{ padding: '6px 12px', fontSize: 13 }} disabled={testingSave} onClick={() => void handleTestSave()}>
              <Send size={14} /> {testingSave ? 'Saving...' : 'Test Save to WA'}
            </button>
          </div>
        </div>

        {leads.length === 0 ? (
          <div style={{ padding: 30, textAlign: 'center', opacity: 0.7, fontSize: 13 }}>
            No contacts auto-saved yet. Turn Auto-Saver ON or use "Test Save to WA" above.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>
                  <th style={{ padding: 8 }}>#</th>
                  <th style={{ padding: 8 }}>Saved Phonebook Name</th>
                  <th style={{ padding: 8 }}>Phone</th>
                  <th style={{ padding: 8 }}>Original WA Name</th>
                  <th style={{ padding: 8 }}>Tag</th>
                  <th style={{ padding: 8 }}>WA Phonebook Sync</th>
                  <th style={{ padding: 8 }}>Saved At</th>
                </tr>
              </thead>
              <tbody>
                {leads.map(l => (
                  <tr key={l.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: 8, opacity: 0.7 }}>#{l.counter_num}</td>
                    <td style={{ padding: 8, fontWeight: 700 }}>{l.saved_name}</td>
                    <td style={{ padding: 8, fontFamily: 'monospace' }}>{l.phone}</td>
                    <td style={{ padding: 8, opacity: 0.85 }}>{l.wa_name || '—'}</td>
                    <td style={{ padding: 8 }}>{l.tag || '—'}</td>
                    <td style={{ padding: 8 }}>
                      {l.wa_synced ? (
                        <span style={{ color: '#22c55e', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                          <CheckCircle2 size={14} /> Saved in WA
                        </span>
                      ) : (
                        <span style={{ color: '#ef4444', display: 'inline-flex', alignItems: 'center', gap: 4 }} title={l.sync_error}>
                          <AlertCircle size={14} /> Failed
                        </span>
                      )}
                    </td>
                    <td style={{ padding: 8, opacity: 0.7 }}>{new Date(l.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
