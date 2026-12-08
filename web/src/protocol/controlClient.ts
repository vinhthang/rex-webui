import type {
  ClientKeyPayload,
  ListDirResult,
  ProgramResumeRecord,
  SessionSummary,
  SessionView,
  TerminalPortsResult,
  TerminalProcessResult,
} from './types';

export interface ControlClientOptions {
  url: string;
  WebSocketCtor?: typeof WebSocket;
  onEvent?: (eventType: string, payload: any, seq: number) => void;
  onConnectionState?: (state: 'connecting' | 'open' | 'reconnecting' | 'closed', reason?: string) => void;
  onReconnect?: () => void;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

interface PendingReq {
  resolve: (result: any) => void;
  reject: (err: Error) => void;
}

export class RexControlClient {
  private readonly url: string;
  private readonly WebSocketCtor: typeof WebSocket;
  private readonly onEvent?: ControlClientOptions['onEvent'];
  private readonly onConnectionState?: ControlClientOptions['onConnectionState'];
  private readonly onReconnect?: ControlClientOptions['onReconnect'];
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private ws: WebSocket | null = null;
  private pending = new Map<string, PendingReq>();
  private reqCounter = 0;
  private reconnectToken: string | undefined;
  private hadWelcome = false;
  private hasAttemptedConnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUs = false;
  private welcomePromise: Promise<void> | null = null;
  private welcomeReject: ((err: Error) => void) | null = null;
  private lastVisibilityProbeAt = 0;
  private probeTimer: number | undefined;
  public clientId: string | null = null;
  public lastSeq = 0;

  constructor(opts: ControlClientOptions) {
    this.url = opts.url;
    this.WebSocketCtor = opts.WebSocketCtor ?? WebSocket;
    this.onEvent = opts.onEvent;
    this.onConnectionState = opts.onConnectionState;
    this.onReconnect = opts.onReconnect;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? 250;
    this.reconnectMaxMs = opts.reconnectMaxMs ?? 10000;
  }

  async connect(): Promise<void> {
    if (this.welcomePromise) return this.welcomePromise;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const isRetryOrSubsequent = this.hasAttemptedConnect;
    this.hasAttemptedConnect = true;
    this.closedByUs = false;
    this.onConnectionState?.(this.reconnectToken ? 'reconnecting' : 'connecting');

    this.welcomePromise = new Promise<void>((resolve, reject) => {
      const ws = new this.WebSocketCtor(this.url, 'rex.control.v1');
      this.ws = ws;
      let welcomed = false;
      this.welcomeReject = (err: Error) => {
        if (!welcomed) {
          welcomed = true;
          reject(err);
        }
      };

      ws.onopen = () => {
        if (this.ws !== ws) return;
        const hello: Record<string, unknown> = {
          type: 'hello',
          api_revision: 31,
          api_min_revision: 24,
          client: {
            kind: 'app',
            platform: 'web',
            name: 'rex-webui',
            version: '0.5.0',
          },
        };
        if (this.reconnectToken) {
          hello.reconnect_token = this.reconnectToken;
        }
        ws.send(JSON.stringify(hello));
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws || typeof ev.data !== 'string') return;
        let msg: any;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === 'welcome') {
          const shouldNotifyReconnect = this.hadWelcome || isRetryOrSubsequent;
          this.hadWelcome = true;
          this.reconnectAttempts = 0;
          this.reconnectToken = msg.client?.reconnect_token || this.reconnectToken;
          this.clientId = msg.client?.client_id ?? this.clientId;
          this.lastSeq = 0;
          welcomed = true;
          this.welcomeReject = null;
          this.onConnectionState?.('open');
          this.startVisibilityProbe();
          resolve();
          if (shouldNotifyReconnect) {
            this.onReconnect?.();
          }
          return;
        }
        if (msg.type === 'response') {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (typeof msg.seq === 'number' && msg.seq > this.lastSeq) {
            this.lastSeq = msg.seq;
          }
          if (msg.error) {
            p.reject(new Error(`${msg.error?.code || 'rpc_error'}: ${msg.error?.message || 'request failed'}`));
          } else {
            p.resolve(msg.payload);
          }
          return;
        }
        if (msg.type === 'event') {
          const seq = typeof msg.seq === 'number' ? msg.seq : 0;
          if (seq > this.lastSeq) this.lastSeq = seq;
          this.onEvent?.(msg.payload?.type, msg.payload?.payload, seq);
        }
      };

      ws.onerror = () => {
        if (this.closedByUs) return;
        if (!welcomed) {
          this.welcomePromise = null;
          this.welcomeReject = null;
          reject(new Error('control websocket handshake failed'));
        }
      };

      ws.onclose = (ev) => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.welcomePromise = null;
        this.welcomeReject = null;
        this.stopVisibilityProbe();
        for (const p of this.pending.values()) {
          p.reject(new Error(`control websocket closed (${ev.code})`));
        }
        this.pending.clear();
        if (!welcomed && !this.closedByUs) {
          reject(new Error(`control websocket closed before welcome (${ev.code})`));
        } else if (!welcomed && this.closedByUs) {
          reject(new Error('control client closed'));
        }
        if (this.closedByUs) {
          this.onConnectionState?.('closed', ev.reason);
        } else {
          this.onConnectionState?.('reconnecting', ev.reason || `code ${ev.code}`);
          this.scheduleReconnect();
        }
      };
    });

    return this.welcomePromise;
  }

  private scheduleReconnect(): void {
    if (this.closedByUs || this.reconnectBaseMs <= 0 || this.reconnectTimer) return;
    const delayMs = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * Math.pow(2, this.reconnectAttempts++));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closedByUs) return;
      void this.connect().catch(() => {
        // Reconnect failure triggers onclose/onerror and schedules next backoff step
      });
    }, delayMs);
  }

  close(): void {
    this.closedByUs = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopVisibilityProbe();
    const ws = this.ws;
    this.ws = null;
    this.welcomePromise = null;
    const wReject = this.welcomeReject;
    this.welcomeReject = null;
    for (const p of this.pending.values()) {
      p.reject(new Error('control client closed'));
    }
    this.pending.clear();
    if (wReject) {
      wReject(new Error('control client closed'));
    }
    if (ws) {
      ws.close(1000, 'client closed');
    }
    this.onConnectionState?.('closed', 'client closed');
  }

  async call<T = any>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
    if (!this.ws || this.ws.readyState !== 1) {
      await this.connect();
    }
    const ws = this.ws;
    if (!ws) throw new Error('control connection unavailable');
    const id = `r${++this.reqCounter}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ type: 'request', id, method, payload }));
    });
  }

  async bootstrap(): Promise<{
    client_id: string;
    attach_all: { sessions: SessionSummary[] };
    selected_session?: { session: SessionSummary; view: SessionView } | null;
  }> {
    const res = await this.call<{
      client_id: string;
      attach_all?: { sessions?: SessionSummary[] };
      selected_session?: { session: SessionSummary; view: SessionView } | null;
    }>('session.bootstrap', { event_scope: 'all' });
    if (res.client_id) {
      this.clientId = res.client_id;
    }
    return {
      client_id: res.client_id,
      attach_all: { sessions: res.attach_all?.sessions ?? [] },
      selected_session: res.selected_session ?? null,
    };
  }

  listSessions(): Promise<{ sessions: SessionSummary[] }> {
    return this.call('session.list', {});
  }

  async attachSession(sessionId: string): Promise<SessionView> {
    const res = await this.call<{ client_id?: string; view?: SessionView } & SessionView>('session.attach', {
      session_id: sessionId,
    });
    if (res.client_id) {
      this.clientId = res.client_id;
    }
    return res.view ?? res;
  }

  getView(sessionId: string): Promise<SessionView> {
    return this.call('session.view', { session_id: sessionId });
  }

  createSession(label?: string): Promise<{ session_id: string }> {
    return this.call('session.create', {
      ...(label ? { label } : {}),
      initial_windows: [{ layout: { block: { flavor: 'com.superlogical.terminal.shell' } } }],
    });
  }

  newWindow(sessionId: string, windowLabel?: string): Promise<{ window_id: string; block_ids: string[] }> {
    return this.call('session.new_window', {
      session_id: sessionId,
      ...(windowLabel ? { window_label: windowLabel } : {}),
      layout: { block: { flavor: 'com.superlogical.terminal.shell' } },
      focus: true,
    });
  }

  newSplit(
    sessionId: string,
    anchorId: string,
    direction: 'horizontal' | 'vertical',
    side: 'before' | 'after' = 'after',
  ): Promise<{ anchor_id: string; block_ids: string[]; split_ids: string[]; revision: number }> {
    return this.call('session.new_split', {
      session_id: sessionId,
      anchor_id: anchorId,
      direction,
      side,
      layout: { block: { flavor: 'com.superlogical.terminal.shell' } },
      focus: true,
    });
  }

  newLayer(sessionId: string, bounds: [number, number, number, number] = [0.12, 0.12, 0.76, 0.72]): Promise<{ layer_id: string; block_ids: string[] }> {
    return this.call('session.new_layer', {
      session_id: sessionId,
      bounds,
      layout: { block: { flavor: 'com.superlogical.terminal.shell', label: 'float' } },
      focus: true,
    });
  }

  resizePane(
    sessionId: string,
    direction: 'horizontal' | 'vertical',
    beforeBlockId: string,
    afterBlockId: string,
    ratio: number,
  ): Promise<{ revision: number }> {
    return this.call('session.resize_pane', {
      session_id: sessionId,
      direction,
      before_block_id: beforeBlockId,
      after_block_id: afterBlockId,
      ratio: Math.min(0.9, Math.max(0.1, ratio)),
    });
  }

  zoomBlock(sessionId: string, blockId: string): Promise<{ block_id: string; zoomed: boolean }> {
    return this.call('session.zoom_block', { session_id: sessionId, block_id: blockId });
  }

  focusBlock(sessionId: string, blockId: string): Promise<{ revision: number }> {
    return this.call('session.focus_block', { session_id: sessionId, block_id: blockId });
  }

  focusWindow(sessionId: string, windowId: string): Promise<{ revision: number }> {
    return this.call('session.focus_window', { session_id: sessionId, window_id: windowId });
  }

  closeBlock(sessionId: string, blockId: string): Promise<{ block_id: string }> {
    return this.call('block.close', { session_id: sessionId, block_id: blockId });
  }

  closeWindow(sessionId: string, windowId: string): Promise<{ revision: number }> {
    return this.call('session.close_window', { session_id: sessionId, window_id: windowId });
  }

  setWindowLabel(sessionId: string, windowId: string, label: string): Promise<{ revision: number }> {
    return this.call('session.set_window_label', { session_id: sessionId, window_id: windowId, label });
  }

  setBlockLabel(sessionId: string, blockId: string, label: string): Promise<{ revision: number }> {
    return this.call('session.set_block_label', { session_id: sessionId, block_id: blockId, label });
  }

  floatBlock(
    sessionId: string,
    blockId: string,
    bounds: [number, number, number, number] = [0.12, 0.12, 0.76, 0.72],
  ): Promise<{ layer_id: string | null; revision: number }> {
    return this.call('session.float_block', { session_id: sessionId, block_id: blockId, bounds });
  }

  setLayerState(
    sessionId: string,
    layerId: string,
    state: 'minimized' | 'normal',
    focus = false,
  ): Promise<{ revision: number }> {
    return this.call('session.set_layer_state', { session_id: sessionId, layer_id: layerId, state, focus });
  }

  moveBlock(
    sessionId: string,
    blockId: string,
    anchorBlockId: string,
    direction: 'horizontal' | 'vertical' = 'horizontal',
    side: 'before' | 'after' = 'after',
  ): Promise<{ revision: number }> {
    return this.call('session.move_block', {
      session_id: sessionId,
      block_id: blockId,
      anchor_block_id: anchorBlockId,
      direction,
      side,
    });
  }

  undoClose(): Promise<{ session_id?: string; window_id?: string; block_id?: string }> {
    return this.call('client.undo_close', {});
  }

  destroySession(sessionId: string): Promise<Record<string, unknown>> {
    return this.call('session.destroy', { session_id: sessionId });
  }

  ownBlocks(sessionId: string, blockIds: string[]): Promise<unknown> {
    return this.call('session.own_block', { session_id: sessionId, block_ids: blockIds, mode: 'take' });
  }

  disownBlocks(sessionId: string, blockIds: string[]): Promise<unknown> {
    return this.call('session.disown_block', { session_id: sessionId, block_ids: blockIds });
  }

  dataConnect(sessionId: string, blockId: string, dataRefId = 'terminal', subprotocol = 'rex.data.terminal.v1'): Promise<{ ticket: string; expires_in_ms: number }> {
    return this.call('data.connect', {
      session_id: sessionId,
      block_id: blockId,
      data_ref_id: dataRefId,
      subprotocol,
    });
  }

  terminalWrite(sessionId: string, blockId: string, data: string): Promise<{ bytes_written: number }> {
    return this.call('com.superlogical.terminal.write', {
      session_id: sessionId,
      block_id: blockId,
      args: { data },
    });
  }

  terminalResize(
    sessionId: string,
    blockId: string,
    columns: number,
    rows: number,
    cellWidthPx?: number,
    cellHeightPx?: number,
  ): Promise<unknown> {
    const args: Record<string, unknown> = { columns, rows };
    if (cellWidthPx && cellHeightPx) {
      args.cell_width_px = cellWidthPx;
      args.cell_height_px = cellHeightPx;
    }
    return this.call('com.superlogical.terminal.resize', {
      session_id: sessionId,
      block_id: blockId,
      args,
    });
  }

  private async readFormattedTerminal(
    sessionId: string,
    blockId: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const first = await this.call<{ content: string; id?: number; eof?: boolean }>('com.superlogical.terminal.format', {
      session_id: sessionId,
      block_id: blockId,
      args,
    });
    let combined = first.content || '';
    let id = first.id;
    let eof = Boolean(first.eof);
    let offset = new TextEncoder().encode(combined).length;
    while (id !== undefined && !eof) {
      const chunk = await this.call<{ content: string; id?: number; eof?: boolean }>('com.superlogical.terminal.blob_read', {
        session_id: sessionId,
        block_id: blockId,
        args: { id, offset, max_bytes: 983040 },
      });
      if (chunk.content) {
        combined += chunk.content;
        offset += new TextEncoder().encode(chunk.content).length;
      }
      eof = Boolean(chunk.eof);
      if (chunk.id === undefined || chunk.id === null || eof || !chunk.content) break;
      id = chunk.id;
    }
    return combined;
  }

  terminalFormatVt(sessionId: string, blockId: string): Promise<string> {
    return this.readFormattedTerminal(sessionId, blockId, {
      format: 'vt',
      extra_cursor: true,
      extra_modes: true,
      extra_palette: true,
      extra_style: true,
      extra_scrolling_region: true,
      extra_hyperlink: true,
      extra_kitty_keyboard: true,
      max_bytes: 983040,
    });
  }

  terminalFormatText(sessionId: string, blockId: string): Promise<string> {
    return this.readFormattedTerminal(sessionId, blockId, {
      format: 'text',
      trim: true,
      unwrap: true,
      max_bytes: 983040,
    });
  }

  sendClientKey(sessionId: string, blockId: string, key: ClientKeyPayload): Promise<{ handled: boolean }> {
    return this.call('client.key', { session_id: sessionId, block_id: blockId, key });
  }

  sendPaste(sessionId: string, blockId: string, text: string): Promise<unknown> {
    return this.call('block.event', {
      session_id: sessionId,
      block_id: blockId,
      event: { type: 'paste', payload: { text } },
    });
  }

  listDir(sessionId: string, blockId: string, path = ''): Promise<ListDirResult> {
    return this.call('com.superlogical.terminal.list_dir', {
      session_id: sessionId,
      block_id: blockId,
      args: { path, files: true },
    });
  }

  downloadBegin(sessionId: string, blockId: string, ref: string, path: string): Promise<{ ticket: string; name: string; size: number; path: string }> {
    return this.call('com.superlogical.terminal.download_begin', {
      session_id: sessionId,
      block_id: blockId,
      args: { ref, path },
    });
  }

  uploadBegin(
    sessionId: string,
    blockId: string,
    params: { ref: string; name: string; size: number; batch?: string; index?: number; count?: number },
  ): Promise<{ ticket: string; expires_in_ms: number }> {
    return this.call('com.superlogical.terminal.upload_begin', {
      session_id: sessionId,
      block_id: blockId,
      args: params,
    });
  }

  programStatus(sessionId: string, blockId: string): Promise<{ records: Array<any> }> {
    return this.call('com.superlogical.terminal.program_status', {
      session_id: sessionId,
      block_id: blockId,
      args: {},
    });
  }

  terminalProcess(sessionId: string, blockId: string): Promise<TerminalProcessResult> {
    return this.call('com.superlogical.terminal.process', {
      session_id: sessionId,
      block_id: blockId,
      args: {},
    });
  }

  terminalPorts(sessionId: string, blockId: string): Promise<TerminalPortsResult> {
    return this.call('com.superlogical.terminal.ports', {
      session_id: sessionId,
      block_id: blockId,
      args: {},
    });
  }

  programResumeRecords(sessionId: string, blockId: string): Promise<{ records: ProgramResumeRecord[] }> {
    return this.call('com.superlogical.terminal.program_resume_records', {
      session_id: sessionId,
      block_id: blockId,
      args: {},
    });
  }

  private onVisChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      const now = Date.now();
      if (now - this.lastVisibilityProbeAt > 2000) {
        this.lastVisibilityProbeAt = now;
        void this.probe(4000);
      }
    }
  };

  async probe(timeoutMs: number): Promise<void> {
    if (!this.ws || this.ws.readyState !== 1) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.listSessions(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('probe timeout')), timeoutMs);
        }),
      ]);
    } catch {
      this.ws?.close(4001, 'probe timeout');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private startVisibilityProbe(): void {
    this.stopVisibilityProbe();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisChange);
    }
    if (typeof window !== 'undefined') {
      this.probeTimer = window.setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          void this.probe(5000);
        }
      }, 30000);
    }
  }

  private stopVisibilityProbe(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisChange);
    }
    if (this.probeTimer !== undefined && typeof window !== 'undefined') {
      window.clearInterval(this.probeTimer);
      this.probeTimer = undefined;
    }
  }
}
