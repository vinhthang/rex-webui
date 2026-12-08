export interface RouteTarget {
  hostId: string | null;
  session: string | null;
}

export function parseRouteHash(hash: string): RouteTarget & { mobileTerminal: boolean } {
  const fragment = hash.replace(/^#/, '');
  const terminal = fragment === 'terminal' || fragment.startsWith('terminal?');
  const params = new URLSearchParams(terminal ? fragment.slice('terminal'.length) : fragment);
  const hostId = params.get('host') || null;
  const session = params.get('session') || null;
  return { hostId, session, mobileTerminal: terminal || Boolean(hostId && session) };
}

export function formatRouteHash(screen: 'mobile-home' | 'mobile-terminal' | 'desktop', { hostId, session }: RouteTarget): string {
  if (screen === 'mobile-home') return '';
  if (screen === 'mobile-terminal' && (!hostId || !session)) return '#terminal';
  const params = [
    hostId && `host=${encodeURIComponent(hostId)}`,
    session && `session=${encodeURIComponent(session)}`,
  ].filter(Boolean).join('&');
  if (screen === 'mobile-terminal') return `#terminal?${params}`;
  return params ? `#${params}` : '';
}
