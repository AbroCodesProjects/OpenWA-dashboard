import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Users,
  Plus,
  Trash2,
  Upload,
  Download,
  RefreshCw,
  Search,
  FolderPlus,
  FileSpreadsheet,
} from 'lucide-react';
import { useToastActions } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';

interface ContactList {
  id: string;
  name: string;
  description: string;
  contact_count: number;
  created_at: string;
}

interface ContactItem {
  id: string;
  phone: string;
  name: string;
  custom1: string;
  custom2: string;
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

export function Contacts() {
  const { success: toastSuccess, error: toastError } = useToastActions();
  const { data: sessions = [] } = useSessionsQuery(30_000);
  const [syncSessionId, setSyncSessionId] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [lists, setLists] = useState<ContactList[]>([]);
  const [selectedListId, setSelectedListId] = useState<string>('');
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [loadingLists, setLoadingLists] = useState(true);
  const [loadingContacts, setLoadingContacts] = useState(false);

  // New list modal/inline form
  const [showNewList, setShowNewList] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [newListDesc, setNewListDesc] = useState('');
  const [creatingList, setCreatingList] = useState(false);

  // Import panel
  const [showImport, setShowImport] = useState(false);
  const [rawText, setRawText] = useState('');
  const [importing, setImporting] = useState(false);
  const [syncingChats, setSyncingChats] = useState(false);

  // Filter
  const [search, setSearch] = useState('');

  const loadLists = useCallback(async (keepId?: string) => {
    try {
      const data = await apiFetch<{ lists: ContactList[] }>('/contacts/lists');
      const fetched = data.lists || [];
      setLists(fetched);
      setSelectedListId(prev => {
        const target = keepId || prev;
        if (target && fetched.some(l => l.id === target)) return target;
        return fetched[0]?.id || '';
      });
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to load contact lists');
    } finally {
      setLoadingLists(false);
    }
  }, [toastError]);

  const loadContacts = useCallback(async (listId: string) => {
    if (!listId) {
      setContacts([]);
      return;
    }
    setLoadingContacts(true);
    try {
      const data = await apiFetch<{ contacts: ContactItem[] }>(`/contacts/lists/${listId}`);
      setContacts(data.contacts || []);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to load contacts');
    } finally {
      setLoadingContacts(false);
    }
  }, [toastError]);

  useEffect(() => {
    void loadLists();
  }, [loadLists]);

  useEffect(() => {
    void loadContacts(selectedListId);
  }, [selectedListId, loadContacts]);

  const handleCreateList = async () => {
    if (!newListName.trim()) return toastError('Enter a list name');
    setCreatingList(true);
    try {
      const created = await apiFetch<ContactList>('/contacts/lists', {
        method: 'POST',
        body: JSON.stringify({ name: newListName, description: newListDesc }),
      });
      toastSuccess(`List "${created.name}" created`);
      setNewListName('');
      setNewListDesc('');
      setShowNewList(false);
      await loadLists(created.id);
      setShowImport(true);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to create list');
    } finally {
      setCreatingList(false);
    }
  };

  const handleDeleteList = async (id: string) => {
    try {
      await apiFetch(`/contacts/lists/${id}`, { method: 'DELETE' });
      toastSuccess('List deleted');
      await loadLists();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleImportText = async () => {
    if (!selectedListId) return toastError('Select or create a contact list first');
    if (!rawText.trim()) return toastError('Paste contacts or upload a CSV file');
    setImporting(true);
    try {
      const res = await apiFetch<{ saved: number; skipped: number }>(
        `/contacts/lists/${selectedListId}/import`,
        {
          method: 'POST',
          body: JSON.stringify({ rawText }),
        },
      );
      toastSuccess(`Imported ${res.saved} contact(s)${res.skipped ? ` (${res.skipped} invalid skipped)` : ''}`);
      setRawText('');
      setShowImport(false);
      await Promise.all([loadLists(selectedListId), loadContacts(selectedListId)]);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const handleCsvUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      setRawText(text);
      setShowImport(true);
      toastSuccess(`Loaded "${file.name}" — click Import Contacts to save`);
    };
    reader.onerror = () => toastError('Could not read file');
    reader.readAsText(file);
  };

  const handleSyncChats = async () => {
    if (!selectedListId) return toastError('Create or select a list first');
    setSyncingChats(true);
    try {
      const res = await apiFetch<{ saved: number; skipped: number }>(
        `/contacts/lists/${selectedListId}/sync-chats`,
        {
          method: 'POST',
          body: JSON.stringify({ sessionId: syncSessionId || undefined }),
        },
      );
      toastSuccess(`Synced ${res.saved} contact(s) from WhatsApp chats`);
      await Promise.all([loadLists(selectedListId), loadContacts(selectedListId)]);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncingChats(false);
    }
  };

  const handleDeleteContact = async (contactId: string) => {
    try {
      await apiFetch(`/contacts/items/${contactId}`, { method: 'DELETE' });
      setContacts(prev => prev.filter(c => c.id !== contactId));
      setLists(prev =>
        prev.map(l => (l.id === selectedListId ? { ...l, contact_count: Math.max(0, l.contact_count - 1) } : l)),
      );
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to remove contact');
    }
  };

  const activeList = lists.find(l => l.id === selectedListId);
  const filteredContacts = contacts.filter(c => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      c.phone.includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.custom1.toLowerCase().includes(q) ||
      c.custom2.toLowerCase().includes(q)
    );
  });

  return (
    <div className="page-container" style={{ maxWidth: 1220, margin: '0 auto', padding: '24px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
            <Users size={24} /> Contact Lists & CSV Import
          </h1>
          <p style={{ margin: '4px 0 0', opacity: 0.75, fontSize: 14 }}>
            Segment audiences with custom fields, import CSV/TXT spreadsheets, and sync contacts from specific WhatsApp sessions
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn-secondary" onClick={() => setShowNewList(v => !v)}>
            <FolderPlus size={17} /> New List
          </button>
          {selectedListId && (
            <>
              <select
                value={syncSessionId}
                onChange={e => setSyncSessionId(e.target.value)}
                aria-label="Target WhatsApp session for sync"
                style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'inherit', fontSize: 13 }}
              >
                <option value="">All Sessions</option>
                {sessions.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.id.replace(/^[a-z0-9]+_/i, '')}{s.phone ? ` (+${s.phone})` : ''}
                  </option>
                ))}
              </select>
              <button className="btn-secondary" disabled={syncingChats} onClick={handleSyncChats}>
                <RefreshCw size={16} /> {syncingChats ? 'Syncing...' : 'Sync WA Contacts'}
              </button>
              <button className="btn-primary" onClick={() => setShowImport(v => !v)}>
                <Upload size={17} /> {showImport ? 'Close Importer' : 'Import CSV / Paste'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Create List Bar */}
      {showNewList && (
        <div
          style={{
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            padding: 16,
            marginBottom: 20,
            display: 'flex',
            gap: 10,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            placeholder="List Name (e.g. VIP Customers, Lagos Leads)"
            value={newListName}
            onChange={e => setNewListName(e.target.value)}
            style={{ flex: '1 1 220px', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
          />
          <input
            type="text"
            placeholder="Description (optional)"
            value={newListDesc}
            onChange={e => setNewListDesc(e.target.value)}
            style={{ flex: '1 1 220px', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit' }}
          />
          <button className="btn-primary" disabled={creatingList} onClick={handleCreateList}>
            <Plus size={16} /> {creatingList ? 'Creating...' : 'Create List'}
          </button>
        </div>
      )}

      {/* List Selector Pills */}
      {loadingLists ? (
        <div style={{ padding: 30, textAlign: 'center', opacity: 0.7 }}>Loading contact lists...</div>
      ) : lists.length === 0 ? (
        <div
          style={{
            padding: 48,
            textAlign: 'center',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: 12,
          }}
        >
          <Users size={40} style={{ opacity: 0.4, marginBottom: 12 }} />
          <h3 style={{ margin: '0 0 6px' }}>No contact lists yet</h3>
          <p style={{ margin: '0 0 16px', opacity: 0.7, fontSize: 14 }}>
            Create your first contact list to import CSV spreadsheets or sync contacts from WhatsApp.
          </p>
          <button className="btn-primary" onClick={() => setShowNewList(true)}>
            <FolderPlus size={17} /> Create First List
          </button>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 20 }}>
            {lists.map(l => {
              const active = l.id === selectedListId;
              return (
                <div
                  key={l.id}
                  onClick={() => setSelectedListId(l.id)}
                  style={{
                    cursor: 'pointer',
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: active ? '2px solid var(--accent-color, #22c55e)' : '1px solid var(--border-color)',
                    background: 'var(--bg-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{l.name}</div>
                    <div style={{ fontSize: 12, opacity: 0.7 }}>{l.contact_count} contact(s)</div>
                  </div>
                  <button
                    type="button"
                    title="Delete list"
                    className="btn-secondary"
                    style={{ padding: '4px 6px' }}
                    onClick={e => {
                      e.stopPropagation();
                      void handleDeleteList(l.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })}
          </div>

          {/* CSV / Paste Importer Panel */}
          {showImport && activeList && (
            <div
              style={{
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-color)',
                borderRadius: 12,
                padding: 20,
                marginBottom: 22,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16 }}>Import into "{activeList.name}"</h3>
                  <p style={{ margin: '2px 0 0', fontSize: 12, opacity: 0.75 }}>
                    Supports CSV headers (<code>phone, name, custom1, custom2</code>) or raw lines. Duplicates are merged automatically.
                  </p>
                </div>
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.txt,text/csv,text/plain"
                    style={{ display: 'none' }}
                    onChange={e => handleCsvUpload(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <FileSpreadsheet size={16} /> Choose .CSV / .TXT File
                  </button>
                </div>
              </div>

              <textarea
                rows={6}
                placeholder={'phone,name,custom1,custom2\n2348012345678,Temitope,VIP,Lagos\n2348098765432,Adebola,Wholesale,Abuja'}
                value={rawText}
                onChange={e => setRawText(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontFamily: 'monospace', fontSize: 13 }}
              />

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button className="btn-secondary" onClick={() => setShowImport(false)}>
                  Cancel
                </button>
                <button className="btn-primary" disabled={importing} onClick={handleImportText}>
                  <Upload size={16} /> {importing ? 'Importing...' : 'Import Contacts'}
                </button>
              </div>
            </div>
          )}

          {/* Active List Toolbar & Contacts Table */}
          {activeList && (
            <div
              style={{
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-color)',
                borderRadius: 12,
                padding: 18,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 360 }}>
                  <Search size={15} style={{ position: 'absolute', left: 10, top: 11, opacity: 0.5 }} />
                  <input
                    type="text"
                    placeholder="Search phone, name, or custom field..."
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px 8px 32px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-primary)', color: 'inherit', fontSize: 13 }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <a
                    href={`/api/contacts/lists/${activeList.id}/export.csv`}
                    className="btn-secondary"
                    style={{ textDecoration: 'none', fontSize: 13, padding: '7px 12px' }}
                  >
                    <Download size={15} /> Export CSV
                  </a>
                </div>
              </div>

              {loadingContacts ? (
                <div style={{ padding: 30, textAlign: 'center', opacity: 0.7 }}>Loading contacts...</div>
              ) : filteredContacts.length === 0 ? (
                <div style={{ padding: 36, textAlign: 'center', opacity: 0.7, fontSize: 14 }}>
                  {contacts.length === 0
                    ? 'This list is empty. Click "Import CSV / Paste" or "Sync WA Chats" above.'
                    : 'No contacts match your search.'}
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>
                        <th style={{ padding: 8 }}>Phone</th>
                        <th style={{ padding: 8 }}>Name (<code>{'{{name}}'}</code>)</th>
                        <th style={{ padding: 8 }}>Custom 1 (<code>{'{{custom1}}'}</code>)</th>
                        <th style={{ padding: 8 }}>Custom 2 (<code>{'{{custom2}}'}</code>)</th>
                        <th style={{ padding: 8, textAlign: 'right' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredContacts.map(c => (
                        <tr key={c.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                          <td style={{ padding: 8, fontFamily: 'monospace' }}>{c.phone}</td>
                          <td style={{ padding: 8, fontWeight: 600 }}>{c.name || '—'}</td>
                          <td style={{ padding: 8, opacity: 0.85 }}>{c.custom1 || '—'}</td>
                          <td style={{ padding: 8, opacity: 0.85 }}>{c.custom2 || '—'}</td>
                          <td style={{ padding: 8, textAlign: 'right' }}>
                            <button
                              className="btn-secondary"
                              style={{ padding: '4px 8px' }}
                              onClick={() => handleDeleteContact(c.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
