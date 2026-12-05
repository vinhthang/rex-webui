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
      url: 'ws://127.0.0.1:8767/api/hosts/arm10/control',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });

    const connectP = client.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    await vi.waitFor(() => expect(ws.sent).toHaveLength(1));

    const hello = JSON.parse(ws.sent[0]);
    expect(hello).toMatchObject({ type: 'hello', api_revision: 31 });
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
      url: 'ws://127.0.0.1:8767/api/hosts/arm10/control',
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
});
