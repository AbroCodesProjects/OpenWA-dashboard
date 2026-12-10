import { useState, useEffect, useCallback } from 'react';
import {
  Save,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  Smartphone,
  Send,
  Contact,
  Info,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useToastActions } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';
import { autoSaverApi, type AutoSaverConfig, type SavedLead } from '../services/api';
import './AutoSaver.css';

const FORMAT_PRESETS = [
  { label: 'Prefix + Count + Name (AB1 Temitope)', tpl: '{{prefix}}{{counter}} {{name}}' },
  { label: 'Name + Prefix + Count (Temitope AB1)', tpl: '{{name}} {{prefix}}{{counter}}' },
  { label: 'Prefix - Name - Count (AB - Temitope - 1)', tpl: '{{prefix}} - {{name}} - {{counter}}' },
  { label: 'Prefix + Count Only (AB1)', tpl: '{{prefix}}{{counter}}' },
  { label: 'Name + Suffix (Temitope VIP)', tpl: '{{name}} {{suffix}}' },
];

const TEMPLATE_TOKENS = [
  { label: '+ Prefix', token: '{{prefix}}' },
  { label: '+ Number', token: '{{counter}}' },
  { label: '+ Name', token: '{{name}}' },
  { label: '+ Label', token: '{{suffix}}' },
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
  useDocumentTitle('Contact Auto-Saver');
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
      const data = await autoSaverApi.get();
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
      const res = await autoSaverApi.update(payload);
      setCfg({
        ...res.config,
        session_ids: Array.isArray(res.config.session_ids) ? res.config.session_ids : [],
        follow_up_rules: Array.isArray(res.config.follow_up_rules) ? res.config.follow_up_rules : [],
      });
      toastSuccess(
        overrideActive !== undefined
          ? overrideActive
            ? 'Contact Auto-Saver activated!'
            : 'Contact Auto-Saver paused'
          : 'Auto-Saver settings saved',
      );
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
      const res = await autoSaverApi.testSave({
        phone: testPhone,
        name: testName,
        sessionId: testSessionId || undefined,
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
    return (
      <div className="autosaver-page">
        <div className="autosaver-loading">Loading Contact Auto-Saver...</div>
      </div>
    );
  }

  const preview1 = computePreview(cfg, sampleName, 0);
  const preview2 = computePreview(cfg, 'Adebola', 1);
  const previewNoName = computePreview(cfg, '', 2);

  return (
    <div className="autosaver-page">
      <PageHeader
        title="WhatsApp Contact Auto-Saver"
        subtitle="Save every new lead into your WhatsApp phonebook automatically with numbered names, greetings, and your business card."
        actions={
          <div className="autosaver-header-actions">
            <button
              type="button"
              className={cfg.is_active ? 'btn-primary' : 'btn-secondary'}
              onClick={() => void handleSaveConfig(!cfg.is_active)}
            >
              {cfg.is_active ? 'Auto-Saver: ON' : 'Auto-Saver: OFF'}
            </button>
            <button type="button" className="btn-primary" disabled={saving} onClick={() => void handleSaveConfig()}>
              <Save size={16} aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>
        }
      />

      <div className="autosaver-explainer" role="note">
        <Info size={16} aria-hidden="true" />
        <span>
          <strong>How it works:</strong> When a new person messages your WhatsApp, WhatsMefy saves their number using your
          chosen format (like <code>AB1 Sarah</code>) and can send back your welcome message + business card so they save
          your number too.
        </span>
      </div>

      {/* Main 2-Column Grid */}
      <div className="autosaver-grid">
        {/* Left: Live Phonebook Preview & Naming Rules */}
        <div className="autosaver-col">
          <section className="autosaver-preview-card" aria-label="Live phonebook preview">
            <div className="autosaver-preview-head">
              <span className="autosaver-preview-title">
                <Smartphone size={15} aria-hidden="true" />
                <span>Live WhatsApp Phonebook Preview</span>
              </span>
              <span className="autosaver-preview-count">{cfg.saved_count} saved so far</span>
            </div>

            <div className="autosaver-preview-list">
              {[
                { label: 'Next Lead (Has WA Name)', name: preview1, sub: '+234 810 015 1048' },
                { label: '2nd Lead (Has WA Name)', name: preview2, sub: '+234 802 334 9910' },
                { label: 'Lead Without Public Name', name: previewNoName, sub: '+234 705 269 0477' },
              ].map((item, i) => (
                <div key={i} className="autosaver-preview-item">
                  <div className="autosaver-preview-avatar" aria-hidden="true">
                    {item.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="autosaver-preview-copy">
                    <div className="autosaver-preview-name">{item.name}</div>
                    <div className="autosaver-preview-sub">
                      {item.sub} · {item.label}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="autosaver-preview-test">
              <label htmlFor="as-sample-name">Preview with name:</label>
              <input
                id="as-sample-name"
                type="text"
                value={sampleName}
                onChange={e => setSampleName(e.target.value)}
                placeholder="Temitope"
              />
            </div>
          </section>

          <section className="autosaver-card">
            <h3>1. Choose WhatsApp Lines &amp; Naming Style</h3>

            <div className="autosaver-field">
              <span className="autosaver-label">Save new leads from which WhatsApp line(s)?</span>
              <div className="autosaver-chip-row">
                <button
                  type="button"
                  className={(cfg.session_ids || []).length === 0 ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'}
                  onClick={() => setCfg({ ...cfg, session_ids: [] })}
                >
                  All Lines
                </button>
                {sessions.map(s => {
                  const current = cfg.session_ids || [];
                  const active = current.includes(s.id);
                  const shortId = s.id.replace(/^[a-z0-9]+_/i, '');
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={active ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'}
                      onClick={() =>
                        setCfg({
                          ...cfg,
                          session_ids: active ? current.filter(x => x !== s.id) : [...current, s.id],
                        })
                      }
                    >
                      <Smartphone size={12} aria-hidden="true" /> {shortId}
                      {s.phone ? ` (+${s.phone})` : ''}
                    </button>
                  );
                })}
              </div>
              <p className="autosaver-hint">
                {(cfg.session_ids || []).length === 0
                  ? 'Saving incoming contacts across all connected lines.'
                  : `Saving restricted to ${(cfg.session_ids || []).length} selected line(s).`}
              </p>
            </div>

            <div className="autosaver-field">
              <label htmlFor="as-format-preset">Quick Format Style</label>
              <select
                id="as-format-preset"
                value={FORMAT_PRESETS.some(p => p.tpl === cfg.name_template) ? cfg.name_template : ''}
                onChange={e => e.target.value && setCfg({ ...cfg, name_template: e.target.value })}
              >
                <option value="">Custom Format Template...</option>
                {FORMAT_PRESETS.map(p => (
                  <option key={p.tpl} value={p.tpl}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="autosaver-field">
              <div className="autosaver-label-row">
                <label htmlFor="as-custom-template">Contact Name Formula</label>
                <div className="autosaver-chip-row">
                  {TEMPLATE_TOKENS.map(item => (
                    <button
                      key={item.token}
                      type="button"
                      className="btn-secondary btn-xxs"
                      onClick={() => setCfg({ ...cfg, name_template: `${cfg.name_template} ${item.token}`.trim() })}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                id="as-custom-template"
                type="text"
                className="mono-input"
                value={cfg.name_template}
                onChange={e => setCfg({ ...cfg, name_template: e.target.value })}
              />
            </div>

            <div className="autosaver-two-col">
              <div className="autosaver-field">
                <label htmlFor="as-prefix">Prefix (before number)</label>
                <input
                  id="as-prefix"
                  type="text"
                  placeholder="e.g. AB"
                  value={cfg.prefix}
                  onChange={e => setCfg({ ...cfg, prefix: e.target.value })}
                />
              </div>
              <div className="autosaver-field">
                <label htmlFor="as-suffix">Label / Suffix</label>
                <input
                  id="as-suffix"
                  type="text"
                  placeholder="e.g. VIP"
                  value={cfg.suffix}
                  onChange={e => setCfg({ ...cfg, suffix: e.target.value })}
                />
              </div>
              <div className="autosaver-field">
                <label htmlFor="as-counter">Next Lead Number</label>
                <input
                  id="as-counter"
                  type="number"
                  min={1}
                  value={cfg.counter_next}
                  onChange={e => setCfg({ ...cfg, counter_next: Number(e.target.value) })}
                />
              </div>
              <div className="autosaver-field">
                <label htmlFor="as-pad">Number Digits (0 = 1, 3 = 001)</label>
                <input
                  id="as-pad"
                  type="number"
                  min={0}
                  max={6}
                  value={cfg.counter_pad}
                  onChange={e => setCfg({ ...cfg, counter_pad: Number(e.target.value) })}
                />
              </div>
              <div className="autosaver-field">
                <label htmlFor="as-default-name">Fallback Name (when hidden)</label>
                <input
                  id="as-default-name"
                  type="text"
                  value={cfg.default_name}
                  onChange={e => setCfg({ ...cfg, default_name: e.target.value })}
                />
              </div>
              <div className="autosaver-field">
                <label htmlFor="as-target-list">Also Copy into Contact List</label>
                <select
                  id="as-target-list"
                  value={cfg.target_list_id || ''}
                  onChange={e => setCfg({ ...cfg, target_list_id: e.target.value || null })}
                >
                  <option value="">None (WhatsApp Phonebook Only)</option>
                  {lists.map(l => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>
        </div>

        {/* Right: Start Message, vCard & Trigger Responses */}
        <div className="autosaver-col">
          <section className="autosaver-card">
            <h3>2. Welcome Message &amp; Business Card</h3>

            <div className="autosaver-two-col">
              <div className="autosaver-field">
                <label htmlFor="as-trigger-mode">When to Save Contact</label>
                <select
                  id="as-trigger-mode"
                  value={cfg.trigger_mode}
                  onChange={e => setCfg({ ...cfg, trigger_mode: e.target.value as 'all' | 'keyword' })}
                >
                  <option value="all">Every First Message (All New Chats)</option>
                  <option value="keyword">Only When Specific Keywords Are Used</option>
                </select>
              </div>

              {cfg.trigger_mode === 'keyword' && (
                <div className="autosaver-field">
                  <label htmlFor="as-start-keywords">Trigger Words (comma-separated)</label>
                  <input
                    id="as-start-keywords"
                    type="text"
                    placeholder="hi, hello, save, menu"
                    value={cfg.start_keywords}
                    onChange={e => setCfg({ ...cfg, start_keywords: e.target.value })}
                  />
                </div>
              )}
            </div>

            <div className="autosaver-field">
              <div className="autosaver-label-row">
                <label htmlFor="as-start-message">Welcome Message (leave blank to save silently)</label>
                <div className="autosaver-chip-row">
                  <button
                    type="button"
                    className="btn-secondary btn-xxs"
                    onClick={() => setCfg({ ...cfg, start_message: `${cfg.start_message} {{saved_name}}`.trim() })}
                  >
                    + Saved Name
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-xxs"
                    onClick={() => setCfg({ ...cfg, start_message: `${cfg.start_message} {{name}}`.trim() })}
                  >
                    + WA Name
                  </button>
                </div>
              </div>
              <textarea
                id="as-start-message"
                rows={3}
                placeholder="Hi {{name}}! I have saved your contact as {{saved_name}}. Save mine back so you never miss our status updates!"
                value={cfg.start_message}
                onChange={e => setCfg({ ...cfg, start_message: e.target.value })}
              />
            </div>

            <div className="autosaver-vcard-box">
              <label className="autosaver-vcard-toggle">
                <input
                  type="checkbox"
                  checked={cfg.send_vcard}
                  onChange={e => setCfg({ ...cfg, send_vcard: e.target.checked })}
                />
                <Contact size={15} aria-hidden="true" />
                <span>Also attach my Business Contact Card (vCard) so leads can save me in 1 tap</span>
              </label>

              {cfg.send_vcard && (
                <div className="autosaver-two-col autosaver-vcard-inputs">
                  <input
                    type="text"
                    aria-label="Business Name on vCard"
                    placeholder="Business Name (e.g. Bloom Studio)"
                    value={cfg.vcard_name}
                    onChange={e => setCfg({ ...cfg, vcard_name: e.target.value })}
                  />
                  <input
                    type="text"
                    aria-label="Phone Number on vCard"
                    placeholder="Your Phone (e.g. 2348012345678)"
                    value={cfg.vcard_phone}
                    onChange={e => setCfg({ ...cfg, vcard_phone: e.target.value })}
                  />
                </div>
              )}
            </div>
          </section>

          <section className="autosaver-card">
            <div className="autosaver-label-row">
              <div>
                <h3>3. Follow-Up Reply Triggers</h3>
                <p className="autosaver-hint">
                  Automatically reply and tag a saved lead when they write words like “DONE” or “SAVED”.
                </p>
              </div>
              <button type="button" className="btn-secondary btn-xs" onClick={addFollowUpRule}>
                <Plus size={14} aria-hidden="true" />
                <span>Add Trigger</span>
              </button>
            </div>

            {cfg.follow_up_rules.length === 0 ? (
              <div className="autosaver-dashed-empty">No follow-up triggers added yet.</div>
            ) : (
              cfg.follow_up_rules.map((rule, idx) => (
                <div key={rule.id || idx} className="autosaver-followup-item">
                  <div className="autosaver-followup-top">
                    <input
                      type="text"
                      aria-label="Follow-up keywords"
                      placeholder="Keywords (e.g. done, saved, 1)"
                      value={rule.keywords}
                      onChange={e => {
                        const next = [...cfg.follow_up_rules];
                        next[idx] = { ...rule, keywords: e.target.value };
                        setCfg({ ...cfg, follow_up_rules: next });
                      }}
                    />
                    <input
                      type="text"
                      className="autosaver-tag-input"
                      aria-label="Contact tag"
                      placeholder="Tag (optional)"
                      value={rule.tag_custom1}
                      onChange={e => {
                        const next = [...cfg.follow_up_rules];
                        next[idx] = { ...rule, tag_custom1: e.target.value };
                        setCfg({ ...cfg, follow_up_rules: next });
                      }}
                    />
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      aria-label="Remove follow-up trigger"
                      onClick={() =>
                        setCfg({
                          ...cfg,
                          follow_up_rules: cfg.follow_up_rules.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    aria-label="Follow-up reply message"
                    placeholder="Reply message..."
                    value={rule.reply_body}
                    onChange={e => {
                      const next = [...cfg.follow_up_rules];
                      next[idx] = { ...rule, reply_body: e.target.value };
                      setCfg({ ...cfg, follow_up_rules: next });
                    }}
                  />
                </div>
              ))
            )}
          </section>
        </div>
      </div>

      {/* Quick Test Save + Saved Leads History */}
      <section className="autosaver-card">
        <div className="autosaver-history-head">
          <h3>
            <Sparkles size={17} aria-hidden="true" />
            <span>Auto-Saved Phonebook Leads ({leads.length})</span>
          </h3>

          <div className="autosaver-test-bar">
            <select
              value={testSessionId}
              onChange={e => setTestSessionId(e.target.value)}
              aria-label="Target session for test save"
            >
              <option value="">Latest Connected Line</option>
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.id.replace(/^[a-z0-9]+_/i, '')}
                  {s.phone ? ` (+${s.phone})` : ''}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Test Phone (234810...)"
              value={testPhone}
              onChange={e => setTestPhone(e.target.value)}
            />
            <input
              type="text"
              placeholder="Name (optional)"
              value={testName}
              onChange={e => setTestName(e.target.value)}
            />
            <button
              type="button"
              className="btn-primary btn-xs"
              disabled={testingSave}
              onClick={() => void handleTestSave()}
            >
              <Send size={14} aria-hidden="true" />
              <span>{testingSave ? 'Saving...' : 'Test Save to WA'}</span>
            </button>
          </div>
        </div>

        {leads.length === 0 ? (
          <div className="autosaver-dashed-empty">
            No contacts auto-saved yet. Turn Auto-Saver ON or try a test save above.
          </div>
        ) : (
          <div className="autosaver-table-wrap">
            <table className="autosaver-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Saved Phonebook Name</th>
                  <th>Phone</th>
                  <th>Original WA Name</th>
                  <th>Tag</th>
                  <th>WhatsApp Sync</th>
                  <th>Saved At</th>
                </tr>
              </thead>
              <tbody>
                {leads.map(l => (
                  <tr key={l.id}>
                    <td className="muted">#{l.counter_num}</td>
                    <td className="strong-cell">{l.saved_name}</td>
                    <td className="mono">{l.phone}</td>
                    <td>{l.wa_name || '—'}</td>
                    <td>{l.tag || '—'}</td>
                    <td>
                      {l.wa_synced ? (
                        <span className="sync-ok">
                          <CheckCircle2 size={14} aria-hidden="true" /> Saved in WA
                        </span>
                      ) : (
                        <span className="sync-err" title={l.sync_error}>
                          <AlertCircle size={14} aria-hidden="true" /> Failed
                        </span>
                      )}
                    </td>
                    <td className="muted">{new Date(l.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
