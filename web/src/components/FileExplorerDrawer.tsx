import { useEffect, useRef, useState } from 'react';
import { Download, FileText, Folder, RefreshCw, Upload, X } from 'lucide-react';
import type { RexControlClient } from '../protocol/controlClient';
import { downloadRexFile, uploadRexFileBatch } from '../protocol/bytesTransfer';
import type { ListDirResult } from '../protocol/types';

export interface FileExplorerDrawerProps {
  open: boolean;
  hostId: string | null;
  sessionId: string | null;
  blockId: string | null;
  control: RexControlClient | null;
  onClose: () => void;
}

export function FileExplorerDrawer({
  open,
  hostId,
  sessionId,
  blockId,
  control,
  onClose,
}: FileExplorerDrawerProps) {
  const [cwd, setCwd] = useState('');
  const [listing, setListing] = useState<ListDirResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadDir = async (targetPath: string) => {
    if (!control || !sessionId || !blockId) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await control.listDir(sessionId, blockId, targetPath);
      if (seq !== reqSeqRef.current) return;
      setListing(res);
      setCwd(res.path);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError((err as Error).message);
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    reqSeqRef.current++;
    setListing(null);
    setCwd('');
    setError(null);
    setStatusMsg(null);
  }, [hostId, sessionId]);

  useEffect(() => {
    if (open && control && sessionId && blockId) {
      void loadDir('');
    }
  }, [open, hostId, sessionId, blockId, control]);

  if (!open) return null;

  const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
  const dataWsUrl = `${wsBase}/api/hosts/${encodeURIComponent(hostId || '')}/data`;

  const handleDownload = async (name: string) => {
    if (!control || !sessionId || !blockId || !listing) return;
    setError(null);
    setStatusMsg(`Downloading ${name}...`);
    try {
      const ref = `download:${crypto.randomUUID()}`;
      const fullPath = listing.path === '/' ? `/${name}` : `${listing.path}/${name}`;
      const meta = await control.downloadBegin(sessionId, blockId, ref, fullPath);
      const blob = await downloadRexFile({ wsUrl: dataWsUrl, ticket: meta.ticket });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = meta.name || name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatusMsg(`Downloaded ${name} (${blob.size} B)`);
    } catch (err) {
      setError((err as Error).message);
      setStatusMsg(null);
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !control || !sessionId || !blockId) return;
    setError(null);
    setStatusMsg(`Uploading ${files.length} file(s)...`);
    try {
      const batch = crypto.randomUUID();
      const items: Array<{ file: File; ticket: string }> = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const res = await control.uploadBegin(sessionId, blockId, {
          ref: `upload:${crypto.randomUUID()}`,
          name: file.name,
          size: file.size,
          batch,
          index: i,
          count: files.length,
        });
        items.push({ file, ticket: res.ticket });
      }
      await uploadRexFileBatch({ wsUrl: dataWsUrl, files: items });
      setStatusMsg(`Uploaded ${files.length} file(s); path pasted into terminal`);
    } catch (err) {
      setError((err as Error).message);
      setStatusMsg(null);
    }
  };

  const entries = (listing?.entries ?? []).slice().sort((a, b) => {
    const aDir = a.file ? 1 : 0;
    const bDir = b.file ? 1 : 0;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.localeCompare(b.name);
  });

  const goParent = () => {
    if (!listing?.path || listing.path === '/') return;
    const parts = listing.path.split('/').filter(Boolean);
    parts.pop();
    void loadDir('/' + parts.join('/'));
  };

  return (
    <aside className="drawer" data-testid="file-explorer-drawer" aria-label="Remote File Explorer">
      <header className="drawer-header">
        <div className="drawer-title">
          <Folder size={16} />
          <span>Remote Files ({hostId})</span>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close files">
          <X size={16} />
        </button>
      </header>
      <div className="drawer-toolbar">
        <form
          className="path-form"
          onSubmit={(e) => {
            e.preventDefault();
            void loadDir(cwd);
          }}
        >
          <input
            type="text"
            aria-label="Remote directory path"
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            className="path-input"
          />
          <button type="submit" className="btn-sm">
            Go
          </button>
        </form>
        <div className="drawer-subactions">
          <button type="button" className="btn-sm" onClick={goParent}>
            Up
          </button>
          <button type="button" className="btn-sm" onClick={() => void loadDir(cwd)}>
            <RefreshCw size={12} /> Refresh
          </button>
          <label className="btn-sm btn-primary upload-label">
            <Upload size={12} /> Upload
            <input type="file" multiple hidden onChange={(e) => void handleUploadFiles(e.target.files)} />
          </label>
        </div>
      </div>
      <div className="drawer-body">
        {loading && <div className="status-banner">Loading directory...</div>}
        {error && <div className="error-banner">{error}</div>}
        {statusMsg && <div className="status-banner">{statusMsg}</div>}
        {entries.map((entry) => {
          const isFile = Boolean(entry.file);
          return (
            <div key={entry.name} className="file-row">
              <button
                type="button"
                className="file-name-btn"
                onClick={() => {
                  if (!isFile && listing) {
                    const next = listing.path === '/' ? `/${entry.name}` : `${listing.path}/${entry.name}`;
                    void loadDir(next);
                  }
                }}
              >
                {isFile ? <FileText size={14} /> : <Folder size={14} className="folder-ico" />}
                <span>{entry.name}</span>
              </button>
              {isFile && (
                <button
                  type="button"
                  className="btn-sm"
                  title={`Download ${entry.name}`}
                  onClick={() => void handleDownload(entry.name)}
                >
                  <Download size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
