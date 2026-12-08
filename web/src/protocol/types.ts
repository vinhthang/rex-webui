export interface HostSummary {
  id: string;
  label: string;
  arch?: string;
  os?: string;
  status: 'online' | 'degraded' | 'connecting';
  api_revision?: number;
  last_error?: string;
  last_seen_at?: string;
  session_count: number;
  sessions: SessionSummary[];
}

export interface SessionSummary {
  session_id: string;
  label: string;
}

export interface AttentionItem {
  key: string;
  host_id: string;
  host_label: string;
  session_id: string;
  block_id: string;
  state: 'idle' | 'working' | 'done' | 'blocked' | 'error' | string;
  kind?: string;
  app?: string;
  title?: string;
  msg?: string;
  updated_at?: string;
}

export interface FleetSnapshot {
  hosts: HostSummary[];
  attention: AttentionItem[];
}

export interface BlockSummary {
  block_id: string;
  label?: string;
  creator_name?: string;
  flavor?: string;
  host_id?: string;
  owner?: string | null;
}

export interface SplitNode {
  split_id: string;
  direction: 'horizontal' | 'vertical';
  ratio: number;
  before: LayoutNode;
  after: LayoutNode;
}

export interface LayoutNode {
  rect: [number, number, number, number];
  block_id?: string | null;
  split?: SplitNode | null;
}

export interface LayerView {
  layer_id: string;
  kind: 'tiled' | 'floating';
  bounds: [number, number, number, number];
  state?: 'minimized' | 'normal';
  layout: LayoutNode | null;
  blocks: BlockSummary[] | null;
}

export interface WindowView {
  window_id: string;
  label?: string;
  focused_block_id?: string | null;
  zoomed_block_id?: string | null;
  tiled_zoomed_block_id?: string | null;
  layers: LayerView[] | null;
}

export interface SessionView {
  revision: number;
  session_id: string;
  label?: string;
  active_window_id?: string | null;
  windows: WindowView[] | null;
}

export interface DirEntry {
  name: string;
  symlink?: boolean;
  file?: boolean | { size?: number; mtime?: string | number };
}

export interface ListDirResult {
  path: string;
  home: string;
  status: 'ok' | 'missing' | 'not_dir' | 'denied';
  entries: DirEntry[] | null;
  truncated: boolean;
}

export interface ClientKeyPayload {
  key: string;
  mods: string;
  consumed_mods: string;
  text: string;
  unshifted_codepoint: number;
  composing: boolean;
  action: 'press' | 'release' | 'repeat';
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cwd?: string;
  argv0?: string;
  path?: string;
  user?: string;
}

export interface TerminalProcessResult {
  foreground?: ProcessInfo | null;
  child?: ProcessInfo | null;
  home?: string;
  last_exit?: { exit_code: number } | null;
}

export interface PortEntry {
  port: number;
  address?: string;
  protocol?: string;
  pid?: number;
}

export interface TerminalPortsResult {
  status: string;
  ports: PortEntry[] | null;
}

export interface ProgramResumeRecord {
  program?: string;
  chosen?: boolean;
  trusted?: boolean;
  command?: string[];
  cwd?: string;
}

export interface PaneMetadata {
  foregroundName?: string;
  cwd?: string;
  home?: string;
  title?: string;
  ports: PortEntry[];
  resumeRecords: ProgramResumeRecord[];
}

export interface DiagnosticEvent {
  seq: number;
  at: string;
  eventType: string;
  summary: string;
}
