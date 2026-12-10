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
  Info,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useToastActions } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';
import { contactListsApi, type ContactList, type ContactItem } from '../services/api';
import './Contacts.css';

export function Contacts() {
  useDocumentTitle('Contact Lists');
  const { success: toastSuccess, error: toastError } = useToastActions();
  const { data: sessions = [] } = useSessionsQuery(30_000);
  const [syncSessionId, setSyncSessionId] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [lists, setLists] = useState<ContactList[]>([]);
  const [selectedListId, setSelectedListId] = useState<string>('');
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [loadingLists, setLoadingLists] = useState(true);
  const [loadingContacts, setLoadingContacts] = useState(false);

  // New list inline bar
  const [showNewList, setShowNewList] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [newListDesc, setNewListDesc] = useState('');
  const [creatingList, setCreatingList] = useState(false);

  // Import panel
  const [showImport, setShowImport] = useState(false);
  const [rawText, setRawText] = useState('');
  const [importing, setImporting] = useState(false);
  const [syncingChats, setSyncingChats] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Filter
  const [search, setSearch] = useState('');

  const loadLists = useCallback(
    async (keepId?: string) => {
      try {
        const data = await contactListsApi.list();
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
    },
    [toastError],
  );

  const loadContacts = useCallback(
    async (listId: string) => {
      if (!listId) {
        setContacts([]);
        return;
      }
      setLoadingContacts(true);
      try {
        const data = await contactListsApi.getContacts(listId);
        setContacts(data.contacts || []);
      } catch (err) {
        toastError(err instanceof Error ? err.message : 'Failed to load contacts');
      } finally {
        setLoadingContacts(false);
      }
    },
    [toastError],
  );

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
      const created = await contactListsApi.createList({ name: newListName, description: newListDesc });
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
      await contactListsApi.deleteList(id);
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
      const res = await contactListsApi.importContacts(selectedListId, rawText);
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
      const res = await contactListsApi.syncChats(selectedListId, syncSessionId || undefined);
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
      await contactListsApi.deleteContact(contactId);
      setContacts(prev => prev.filter(c => c.id !== contactId));
      setLists(prev =>
        prev.map(l => (l.id === selectedListId ? { ...l, contact_count: Math.max(0, l.contact_count - 1) } : l)),
      );
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to remove contact');
    }
  };

  const handleExportCsv = async (list: ContactList) => {
    setExporting(true);
    try {
      const blob = await contactListsApi.exportCsv(list.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${list.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'contacts'}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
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
    <div className="contacts-page">
      <PageHeader
        title="Contact Lists & Spreadsheet Import"
        subtitle="Group customers into lists, import contacts from Excel/Google Sheets, or pull contacts directly from your WhatsApp chats."
        actions={
          <div className="contacts-header-actions">
            <button type="button" className="btn-secondary" onClick={() => setShowNewList(v => !v)}>
              <FolderPlus size={17} aria-hidden="true" />
              <span>New List</span>
            </button>
            {selectedListId && (
              <>
                <select
                  value={syncSessionId}
                  onChange={e => setSyncSessionId(e.target.value)}
                  aria-label="Target WhatsApp session for sync"
                  className="contacts-session-select"
                >
                  <option value="">All Lines</option>
                  {sessions.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.id.replace(/^[a-z0-9]+_/i, '')}
                      {s.phone ? ` (+${s.phone})` : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={syncingChats}
                  onClick={() => void handleSyncChats()}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  <span>{syncingChats ? 'Syncing...' : 'Sync WA Contacts'}</span>
                </button>
                <button type="button" className="btn-primary" onClick={() => setShowImport(v => !v)}>
                  <Upload size={17} aria-hidden="true" />
                  <span>{showImport ? 'Close Importer' : 'Import CSV / Paste'}</span>
                </button>
              </>
            )}
          </div>
        }
      />

      <div className="contacts-explainer" role="note">
        <Info size={16} aria-hidden="true" />
        <span>
          <strong>Two easy ways to add customers:</strong> Create a list, then either click{' '}
          <strong>Sync WA Contacts</strong> to pull people from your connected WhatsApp chats or{' '}
          <strong>Import CSV / Paste</strong> to upload numbers from Excel or Google Sheets.
        </span>
      </div>

      {/* Create List Bar */}
      {showNewList && (
        <div className="contacts-newlist-bar">
          <input
            type="text"
            placeholder="List Name (e.g. VIP Customers, Weekend Buyers)"
            value={newListName}
            onChange={e => setNewListName(e.target.value)}
          />
          <input
            type="text"
            placeholder="Short note or description (optional)"
            value={newListDesc}
            onChange={e => setNewListDesc(e.target.value)}
          />
          <button
            type="button"
            className="btn-primary"
            disabled={creatingList}
            onClick={() => void handleCreateList()}
          >
            <Plus size={16} aria-hidden="true" />
            <span>{creatingList ? 'Creating...' : 'Create List'}</span>
          </button>
        </div>
      )}

      {/* List Selector & Main Content */}
      {loadingLists ? (
        <div className="contacts-state-box">Loading contact lists...</div>
      ) : lists.length === 0 ? (
        <div className="contacts-empty-box">
          <Users size={40} aria-hidden="true" />
          <h3>No contact lists yet</h3>
          <p>
            Create your first customer list to import spreadsheets or pull contacts straight from your WhatsApp chats.
          </p>
          <button type="button" className="btn-primary" onClick={() => setShowNewList(true)}>
            <FolderPlus size={17} aria-hidden="true" />
            <span>Create First List</span>
          </button>
        </div>
      ) : (
        <>
          <div className="contacts-list-tabs" role="tablist" aria-label="Contact lists">
            {lists.map(l => {
              const active = l.id === selectedListId;
              return (
                <div key={l.id} className={`contacts-list-chip ${active ? 'is-active' : ''}`}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="contacts-list-select"
                    onClick={() => setSelectedListId(l.id)}
                  >
                    <strong>{l.name}</strong>
                    <span>{l.contact_count} contact(s)</span>
                  </button>
                  <button
                    type="button"
                    title={`Delete ${l.name}`}
                    aria-label={`Delete ${l.name}`}
                    className="btn-secondary btn-xxs"
                    onClick={() => void handleDeleteList(l.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* CSV / Paste Importer Panel */}
          {showImport && activeList && (
            <section className="contacts-card contacts-import-card">
              <div className="contacts-import-head">
                <div>
                  <h3>Import into “{activeList.name}”</h3>
                  <p>
                    Paste phone numbers (one per line) or upload a CSV file with columns{' '}
                    <code>phone, name, custom1, custom2</code>. Duplicates are merged automatically.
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
                  <button type="button" className="btn-secondary" onClick={() => fileInputRef.current?.click()}>
                    <FileSpreadsheet size={16} aria-hidden="true" />
                    <span>Choose .CSV / .TXT File</span>
                  </button>
                </div>
              </div>

              <textarea
                rows={6}
                aria-label="Contacts CSV or phone numbers"
                placeholder={'phone,name,custom1,custom2\n2348012345678,Temitope,VIP,Lagos\n2348098765432,Adebola,Wholesale,Abuja'}
                value={rawText}
                onChange={e => setRawText(e.target.value)}
              />

              <div className="contacts-import-actions">
                <button type="button" className="btn-secondary" onClick={() => setShowImport(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={importing}
                  onClick={() => void handleImportText()}
                >
                  <Upload size={16} aria-hidden="true" />
                  <span>{importing ? 'Importing...' : 'Import Contacts'}</span>
                </button>
              </div>
            </section>
          )}

          {/* Active List Toolbar & Contacts Table */}
          {activeList && (
            <section className="contacts-card">
              <div className="contacts-toolbar">
                <div className="contacts-search-box">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="text"
                    aria-label="Search contacts"
                    placeholder="Search phone, name, or tag..."
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                  />
                </div>

                <button
                  type="button"
                  className="btn-secondary"
                  disabled={exporting || contacts.length === 0}
                  onClick={() => void handleExportCsv(activeList)}
                >
                  <Download size={15} aria-hidden="true" />
                  <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
                </button>
              </div>

              {loadingContacts ? (
                <div className="contacts-state-box">Loading contacts...</div>
              ) : filteredContacts.length === 0 ? (
                <div className="contacts-empty-inline">
                  {contacts.length === 0
                    ? 'This list is empty. Click “Import CSV / Paste” or “Sync WA Contacts” above.'
                    : 'No contacts match your search.'}
                </div>
              ) : (
                <div className="contacts-table-wrap">
                  <table className="contacts-table">
                    <thead>
                      <tr>
                        <th>Phone</th>
                        <th>
                          Name (<code>{'{{name}}'}</code>)
                        </th>
                        <th>
                          Tag / Note 1 (<code>{'{{custom1}}'}</code>)
                        </th>
                        <th>
                          Tag / Note 2 (<code>{'{{custom2}}'}</code>)
                        </th>
                        <th className="end-col">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredContacts.map(c => (
                        <tr key={c.id}>
                          <td className="mono">{c.phone}</td>
                          <td className="strong-cell">{c.name || '—'}</td>
                          <td>{c.custom1 || '—'}</td>
                          <td>{c.custom2 || '—'}</td>
                          <td className="end-col">
                            <button
                              type="button"
                              className="btn-secondary btn-xxs"
                              aria-label={`Remove ${c.name || c.phone}`}
                              onClick={() => void handleDeleteContact(c.id)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
