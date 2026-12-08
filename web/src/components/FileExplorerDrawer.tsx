import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardPaste, Download, Eye, FileText, Folder, RefreshCw, Upload, X } from 'lucide-react';
import type { RexControlClient } from '../protocol/controlClient';
import { downloadRexFile, readBlobBytes, uploadRexFileBatch } from '../protocol/bytesTransfer';
import { cleanPasteText } from '../protocol/keyMapper';
import type { ListDirResult } from '../protocol/types';

export interface FileExplorerDrawerProps {
  open: boolean;
  hostId: string | null;
  sessionId: string | null;
  blockId: string | null;
  initialCwd?: string;
  control: RexControlClient | null;
  onClose: () => void;
}

const PREVIEW_MAX_BYTES = 256 * 1024;
const PREVIEW_TOO_LARGE = 'File too large to preview (256 KB limit).';

type FilePreview = { name: string } & (
  | { kind: 'loading' }
  | { kind: 'text'; text: string }
  | { kind: 'binary' }
  | { kind: 'error'; message: string }
);

function joinPath(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : dir + '/' + name;
}

function formatFileSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return bytes.toFixed(unit ? 1 : 0) + ' ' + units[unit];
}

function decodePreview(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function FileExplorerDrawer({
  open,
  hostId,
  sessionId,
  blockId,
  initialCwd,
  control,
  onClose,
}: FileExplorerDrawerProps) {
  const [cwd, setCwd] = useState('');
  const [listing, setListing] = useState<ListDirResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showDotfiles, setShowDotfiles] = useState(false);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const reqSeqRef = useRef(0);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previewRequestRef = useRef<AbortController | null>(null);
  const initialCwdRef = useRef(initialCwd);
  initialCwdRef.current = initialCwd;

  const clearPreview = useCallback(() => {
    previewRequestRef.current?.abort();
    previewRequestRef.current = null;
    setPreview(null);
  }, []);

  const loadDir = useCallback(async (targetPath: string) => {
    if (!control || !sessionId || !blockId) return;
    clearPreview();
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
  }, [blockId, clearPreview, control, sessionId]);

  useEffect(() => {
    setListing(null);
    setCwd('');
    setError(null);
    setStatusMsg(null);
    setLoading(false);
    clearPreview();
    if (open) void loadDir(initialCwdRef.current ?? '');
    return () => {
      reqSeqRef.current++;
      previewRequestRef.current?.abort();
    };
  }, [open, hostId, loadDir, clearPreview]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      if (preview) clearPreview();
      else onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, preview, clearPreview]);

  if (!open) return null;

  const wsBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
  const dataWsUrl = `${wsBase}/api/hosts/${encodeURIComponent(hostId || '')}/data`;

  const insertPath = async (name: string) => {
    if (!control || !sessionId || !blockId || !listing) return;
    const path = joinPath(listing.path, name);
    setError(null);
    try {
      if (path !== cleanPasteText(path)) throw new Error('Path contains characters that cannot be pasted safely.');
      await control.sendPaste(sessionId, blockId, "'" + path.replace(/'/g, "'\\''") + "'");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const previewFile = async (name: string, size: number | undefined) => {
    if (!control || !sessionId || !blockId || !listing || loading) return;
    clearPreview();
    if (size !== undefined && size > PREVIEW_MAX_BYTES) {
      setPreview({ name, kind: 'error', message: PREVIEW_TOO_LARGE });
      return;
    }
    const request = new AbortController();
    const { signal } = request;
    previewRequestRef.current = request;
    setPreview({ name, kind: 'loading' });
    try {
      const path = joinPath(listing.path, name);
      const meta = await control.downloadBegin(sessionId, blockId, 'download:' + crypto.randomUUID(), path);
      if (signal.aborted) return;
      if (meta.size > PREVIEW_MAX_BYTES) {
        setPreview({ name, kind: 'error', message: PREVIEW_TOO_LARGE });
        return;
      }
      const blob = await downloadRexFile({ wsUrl: dataWsUrl, ticket: meta.ticket, maxBytes: PREVIEW_MAX_BYTES, signal });
      if (signal.aborted) return;
      const text = decodePreview(await readBlobBytes(blob));
      if (!signal.aborted) {
        setPreview(text === null ? { name, kind: 'binary' } : { name, kind: 'text', text });
      }
    } catch (err) {
      if (!signal.aborted) {
        setPreview({ name, kind: 'error', message: err instanceof RangeError ? PREVIEW_TOO_LARGE : (err as Error).message });
      }
    } finally {
      if (previewRequestRef.current === request) previewRequestRef.current = null;
    }
  };

  const handleDownload = async (name: string) => {
    if (!control || !sessionId || !blockId || !listing) return;
    setError(null);
    setStatusMsg(`Downloading ${name}...`);
    try {
      const ref = `download:${crypto.randomUUID()}`;
      const fullPath = joinPath(listing.path, name);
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

  const entries = (listing?.entries ?? []).filter((entry) => showDotfiles || !entry.name.startsWith('.')).sort((a, b) => {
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
        <button ref={closeButtonRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close files">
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
        <div className="drawer-subactions file-toolbar-actions">
          <button type="button" className="btn-sm" onClick={goParent}>
            Up
          </button>
          <button type="button" className="btn-sm" onClick={() => void loadDir(cwd)}>
            <RefreshCw size={12} /> Refresh
          </button>
          {initialCwd && (
            <button type="button" className="btn-sm" disabled={initialCwd === listing?.path} onClick={() => void loadDir(initialCwd)}>
              Pane CWD
            </button>
          )}
          <button
            type="button"
            className="btn-sm"
            aria-pressed={showDotfiles}
            data-testid="files-toggle-dotfiles"
            onClick={() => setShowDotfiles((show) => !show)}
          >
            Dotfiles
          </button>
          <label className="btn-sm btn-primary upload-label">
            <Upload size={12} /> Upload
            <input type="file" multiple hidden onChange={(e) => void handleUploadFiles(e.target.files)} />
          </label>
        </div>
      </div>
      <div className="drawer-body">
        {preview && (
          <section className="file-preview-panel" data-testid="file-preview-panel" aria-label={'Preview ' + preview.name}>
            <div className="file-preview-header">
              <strong>{preview.name}</strong>
              <button type="button" className="icon-btn" onClick={clearPreview} aria-label="Close preview">
                <X size={14} />
              </button>
            </div>
            {preview.kind === 'loading' && <p role="status">Loading preview…</p>}
            {preview.kind === 'text' && (preview.text ? <pre>{preview.text}</pre> : <p>Empty file.</p>)}
            {preview.kind === 'binary' && <p>Binary file — download to view</p>}
            {preview.kind === 'error' && <p role="status">{preview.message}</p>}
          </section>
        )}
        {loading && <div className="status-banner">Loading directory...</div>}
        {error && <div className="error-banner">{error}</div>}
        {statusMsg && <div className="status-banner">{statusMsg}</div>}
        {entries.map((entry) => {
          const isFile = Boolean(entry.file);
          const size = typeof entry.file === 'object' ? entry.file?.size : undefined;
          return (
            <div key={entry.name} className="file-row">
              <button
                type="button"
                className="file-name-btn"
                onClick={() => {
                  if (!isFile && listing) {
                    void loadDir(joinPath(listing.path, entry.name));
                  }
                }}
              >
                {isFile ? <FileText size={14} /> : <Folder size={14} className="folder-ico" />}
                <span>{entry.name}</span>
              </button>
              {size !== undefined && <span className="file-size">{formatFileSize(size)}</span>}
              <button
                type="button"
                className="icon-btn"
                aria-label={'Insert path ' + entry.name}
                title={'Insert path ' + entry.name}
                onClick={() => void insertPath(entry.name)}
              >
                <ClipboardPaste size={13} />
              </button>
              {isFile && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Preview ' + entry.name}
                  title={'Preview ' + entry.name}
                  disabled={loading}
                  onClick={() => void previewFile(entry.name, size)}
                >
                  <Eye size={13} />
                </button>
              )}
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
