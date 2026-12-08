import { describe, expect, it, vi } from 'vitest';
import { RexControlClient } from '../controlClient';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  readyState = 1;
  url: string;
  protocols?: string | string[];

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string) {
    this.sent.push(data);
  }
  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  emitServer(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

describe('RexControlClient', () => {
  it('completes api_revision 31 hello/welcome and calls session.new_split + session.resize_pane with exact schema', async () => {
    FakeWebSocket.instances = [];
    const client = new RexControlClient({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });

    const connectP = client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    await vi.waitFor(() => expect(ws.sent).toHaveLength(1));

    const hello = JSON.parse(ws.sent[0]);
    expect(hello).toMatchObject({ type: 'hello', api_revision: 31, client: { version: '0.6.0' } });
    expect(ws.protocols).toBe('rex.control.v1');

    ws.emitServer({
      type: 'welcome',
      api_revision: 31,
      client: { resumed: false, reconnect_token: 'tok-1' },
      limits: { max_message_bytes: 1048576 },
    });
    await connectP;

    const splitP = client.newSplit('session:1', 'block:1', 'horizontal', 'after');
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    const splitReq = JSON.parse(ws.sent[1]);
    expect(splitReq.method).toBe('session.new_split');
    expect(splitReq.payload).toMatchObject({
      session_id: 'session:1',
      anchor_id: 'block:1',
      direction: 'horizontal',
      side: 'after',
      focus: true,
    });
    ws.emitServer({
      type: 'response',
      id: splitReq.id,
      seq: 0,
      payload: { anchor_id: 'block:1', block_ids: ['block:2'], split_ids: ['split:1'], revision: 2 },
    });
    const splitRes = await splitP;
    expect(splitRes.block_ids).toEqual(['block:2']);

    const resizeP = client.resizePane('session:1', 'horizontal', 'block:1', 'block:2', 0.6);
    await vi.waitFor(() => expect(ws.sent).toHaveLength(3));
    const resizeReq = JSON.parse(ws.sent[2]);
    expect(resizeReq.method).toBe('session.resize_pane');
    expect(resizeReq.payload).toEqual({
      session_id: 'session:1',
      direction: 'horizontal',
      before_block_id: 'block:1',
      after_block_id: 'block:2',
      ratio: 0.6,
    });
    ws.emitServer({ type: 'response', id: resizeReq.id, seq: 1, payload: { revision: 3 } });
    await resizeP;
    client.close();
  });

  it('unwraps api_revision 31 session.bootstrap (attach_all + selected_session.view) and session.attach, and surfaces RPC errors', async () => {
    FakeWebSocket.instances = [];
    const client = new RexControlClient({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });

    const connectP = client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    await vi.waitFor(() => expect(ws.sent).toHaveLength(1));
    ws.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: false, reconnect_token: 't' } });
    await connectP;

    const bootP = client.bootstrap();
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    const bootReq = JSON.parse(ws.sent[1]);
    ws.emitServer({
      type: 'response',
      id: bootReq.id,
      seq: 0,
      payload: {
        client_id: 'client:abc',
        attach_all: { sessions: [{ session_id: 'session:1', label: 'main' }] },
        selected_session: {
          session: { session_id: 'session:1', label: 'main' },
          view: { revision: 4, session_id: 'session:1', active_window_id: 'win:1', windows: [] },
        },
      },
    });
    const boot = await bootP;
    expect(client.clientId).toBe('client:abc');
    expect(boot.attach_all.sessions).toEqual([{ session_id: 'session:1', label: 'main' }]);
    expect(boot.selected_session?.view.session_id).toBe('session:1');

    const attachP = client.attachSession('session:2');
    await vi.waitFor(() => expect(ws.sent).toHaveLength(3));
    const attachReq = JSON.parse(ws.sent[2]);
    ws.emitServer({
      type: 'response',
      id: attachReq.id,
      seq: 1,
      payload: {
        client_id: 'client:abc',
        view: { revision: 2, session_id: 'session:2', active_window_id: 'win:2', windows: [] },
      },
    });
    const attachedView = await attachP;
    expect(attachedView.session_id).toBe('session:2');
    expect(attachedView.revision).toBe(2);

    const errP = client.getView('session:missing');
    await vi.waitFor(() => expect(ws.sent).toHaveLength(4));
    const errReq = JSON.parse(ws.sent[3]);
    ws.emitServer({
      type: 'response',
      id: errReq.id,
      seq: 2,
      error: { code: 'session_not_found', message: 'missing', status: 404 },
    });
    await expect(errP).rejects.toThrow('session_not_found: missing');
    client.close();
  });

  it('calls window/layer stash, rename, undo_close, and terminal metadata RPCs', async () => {
    FakeWebSocket.instances = [];
    const client = new RexControlClient({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });
    const connectP = client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    await vi.waitFor(() => expect(ws.sent).toHaveLength(1));
    ws.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: false, reconnect_token: 't' } });
    await connectP;

    const checks: Array<{ call: () => Promise<unknown>; method: string; expectedPayload: Record<string, unknown>; reply: Record<string, unknown>; expectedResult?: unknown }> = [
      {
        call: () => client.floatBlock('session:1', 'block:1'),
        method: 'session.float_block',
        expectedPayload: { session_id: 'session:1', block_id: 'block:1', bounds: [0.12, 0.12, 0.76, 0.72] },
        reply: { layer_id: 'layer:f1', revision: 2 },
      },
      {
        call: () => client.setLayerState('session:1', 'layer:f1', 'minimized', false),
        method: 'session.set_layer_state',
        expectedPayload: { session_id: 'session:1', layer_id: 'layer:f1', state: 'minimized', focus: false },
        reply: { revision: 3 },
      },
      {
        call: () => client.setBlockLabel('session:1', 'block:1', 'api'),
        method: 'session.set_block_label',
        expectedPayload: { session_id: 'session:1', block_id: 'block:1', label: 'api' },
        reply: { revision: 4 },
      },
      {
        call: () => client.setWindowLabel('session:1', 'win:1', 'prod'),
        method: 'session.set_window_label',
        expectedPayload: { session_id: 'session:1', window_id: 'win:1', label: 'prod' },
        reply: { revision: 5 },
      },
      {
        call: () => client.undoClose(),
        method: 'client.undo_close',
        expectedPayload: {},
        reply: { session_id: 'session:1' },
      },
      {
        call: () => client.terminalProcess('session:1', 'block:1'),
        method: 'com.superlogical.terminal.process',
        expectedPayload: { session_id: 'session:1', block_id: 'block:1', args: {} },
        reply: { foreground: { pid: 10, name: 'bash' }, home: '/home/dev' },
      },
      {
        call: () => client.terminalPorts('session:1', 'block:1'),
        method: 'com.superlogical.terminal.ports',
        expectedPayload: { session_id: 'session:1', block_id: 'block:1', args: {} },
        reply: { status: 'ok', ports: [{ port: 8767, protocol: 'tcp' }] },
      },
      {
        call: () => client.terminalFormatVt('session:1', 'block:1'),
        method: 'com.superlogical.terminal.format',
        expectedPayload: {
          session_id: 'session:1',
          block_id: 'block:1',
          args: {
            format: 'vt',
            extra_cursor: true,
            extra_modes: true,
            extra_palette: true,
            extra_style: true,
            extra_scrolling_region: true,
            extra_hyperlink: true,
            extra_kitty_keyboard: true,
            max_bytes: 983040,
          },
        },
        reply: { content: 'vt-data', eof: true },
        expectedResult: 'vt-data',
      },
      {
        call: () => client.terminalFormatText('session:1', 'block:1'),
        method: 'com.superlogical.terminal.format',
        expectedPayload: {
          session_id: 'session:1',
          block_id: 'block:1',
          args: { format: 'text', trim: true, unwrap: true, max_bytes: 983040 },
        },
        reply: { content: 'line one\nline two', eof: true },
        expectedResult: 'line one\nline two',
      },
      {
        call: () => client.programResumeRecords('session:1', 'block:1'),
        method: 'com.superlogical.terminal.program_resume_records',
        expectedPayload: { session_id: 'session:1', block_id: 'block:1', args: {} },
        reply: { records: [{ program: 'agy', chosen: true, trusted: true, command: ['agy', '-c'] }] },
      },
    ];

    for (let i = 0; i < checks.length; i++) {
      const c = checks[i];
      const promise = c.call();
      await vi.waitFor(() => expect(ws.sent).toHaveLength(2 + i));
      const req = JSON.parse(ws.sent[1 + i]);
      expect(req.method).toBe(c.method);
      expect(req.payload).toEqual(c.expectedPayload);
      ws.emitServer({ type: 'response', id: req.id, seq: 1 + i, payload: c.reply });
      await expect(promise).resolves.toEqual(c.expectedResult ?? c.reply);
    }

    client.close();
  });

  it('rejects in-flight RPCs, settles pending connect(), and emits closed when close() is called', async () => {
    FakeWebSocket.instances = [];
    const states: string[] = [];
    const client = new RexControlClient({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      onConnectionState: (st) => states.push(st),
    });

    // Case 1: close while connect() is awaiting welcome
    const connectP = client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    client.close();
    await expect(connectP).rejects.toThrow(/closed/i);
    expect(states[states.length - 1]).toBe('closed');

    // Case 2: close while an RPC is in-flight
    const states2: string[] = [];
    const client2 = new RexControlClient({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      onConnectionState: (st) => states2.push(st),
    });
    const connectP2 = client2.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const ws2 = FakeWebSocket.instances[1];
    await vi.waitFor(() => expect(ws2.sent).toHaveLength(1));
    ws2.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: false } });
    await connectP2;

    const inflight = client2.listSessions();
    await vi.waitFor(() => expect(ws2.sent).toHaveLength(2));
    client2.close();
    await expect(inflight).rejects.toThrow(/closed/i);
    expect(states2[states2.length - 1]).toBe('closed');
  });

  it('schedules exponential-backoff reconnect after unexpected socket close, stops probe while disconnected, and invokes onReconnect', async () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const states: string[] = [];
      let reconnectCount = 0;
      const clearSpy = vi.spyOn(window, 'clearInterval');

      const client = new RexControlClient({
        url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
        WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
        onConnectionState: (st) => states.push(st),
        onReconnect: () => {
          reconnectCount++;
        },
        reconnectBaseMs: 250,
        reconnectMaxMs: 1000,
      });

      const p1 = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeWebSocket.instances).toHaveLength(1);
      const ws1 = FakeWebSocket.instances[0];
      ws1.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: false, reconnect_token: 'tok-r1' } });
      await p1;
      expect(reconnectCount).toBe(0);

      // Unexpected close triggers 'reconnecting', stops probe interval, and schedules 250ms retry
      ws1.close(1006, 'network drop');
      expect(clearSpy).toHaveBeenCalled();
      expect(states[states.length - 1]).toBe('reconnecting');
      expect(FakeWebSocket.instances).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(200);
      expect(FakeWebSocket.instances).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(60);
      expect(FakeWebSocket.instances).toHaveLength(2);
      const ws2 = FakeWebSocket.instances[1];
      const hello2 = JSON.parse(ws2.sent[0]);
      expect(hello2.reconnect_token).toBe('tok-r1');

      // Fail second handshake -> next backoff doubles to 500ms
      ws2.close(1006, 'still down');
      await vi.advanceTimersByTimeAsync(450);
      expect(FakeWebSocket.instances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(60);
      expect(FakeWebSocket.instances).toHaveLength(3);

      const ws3 = FakeWebSocket.instances[2];
      ws3.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: true, reconnect_token: 'tok-r2' } });
      expect(reconnectCount).toBe(1);
      expect(states[states.length - 1]).toBe('open');

      // Calling close() during pending backoff cancels any future reconnect
      ws3.close(1006, 'drop again');
      client.close();
      await vi.advanceTimersByTimeAsync(5000);
      expect(FakeWebSocket.instances).toHaveLength(3);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('continues blob_read pagination when server assigns blob id 0', async () => {
    FakeWebSocket.instances = [];
    const client = new RexControlClient({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });
    const connectP = client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    await vi.waitFor(() => expect(ws.sent).toHaveLength(1));
    ws.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: false } });
    await connectP;

    const fmtP = client.terminalFormatText('session:1', 'block:1');
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    const req1 = JSON.parse(ws.sent[1]);
    ws.emitServer({ type: 'response', id: req1.id, seq: 1, payload: { content: 'part1-', id: 0, eof: false } });

    await vi.waitFor(() => expect(ws.sent).toHaveLength(3));
    const req2 = JSON.parse(ws.sent[2]);
    expect(req2.method).toBe('com.superlogical.terminal.blob_read');
    ws.emitServer({ type: 'response', id: req2.id, seq: 2, payload: { content: 'part2-', id: 0, eof: false } });

    await vi.waitFor(() => expect(ws.sent).toHaveLength(4));
    const req3 = JSON.parse(ws.sent[3]);
    expect(req3.method).toBe('com.superlogical.terminal.blob_read');
    ws.emitServer({ type: 'response', id: req3.id, seq: 3, payload: { content: 'part3', id: 0, eof: true } });

    await expect(fmtP).resolves.toBe('part1-part2-part3');
    client.close();
  });

  it('invokes onReconnect when initial connect() fails before welcome and a retry receives welcome', async () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const states: string[] = [];
      let reconnectCount = 0;

      const client = new RexControlClient({
        url: 'ws://127.0.0.1:8767/api/hosts/host-arm/control',
        WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
        onConnectionState: (st) => states.push(st),
        onReconnect: () => {
          reconnectCount++;
        },
        reconnectBaseMs: 250,
        reconnectMaxMs: 1000,
      });

      const p1 = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeWebSocket.instances).toHaveLength(1);
      const ws1 = FakeWebSocket.instances[0];
      ws1.close(1006, 'boot down');
      await expect(p1).rejects.toThrow(/before welcome/i);
      expect(states[states.length - 1]).toBe('reconnecting');

      await vi.advanceTimersByTimeAsync(260);
      expect(FakeWebSocket.instances).toHaveLength(2);
      const ws2 = FakeWebSocket.instances[1];
      ws2.emitServer({ type: 'welcome', api_revision: 31, client: { resumed: false, reconnect_token: 'tok-init' } });

      expect(reconnectCount).toBe(1);
      expect(states[states.length - 1]).toBe('open');
      client.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
