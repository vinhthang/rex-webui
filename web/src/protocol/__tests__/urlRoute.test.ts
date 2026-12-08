import { describe, expect, it } from 'vitest';
import { formatRouteHash, parseRouteHash } from '../urlRoute';

describe('session URLs', () => {
  it.each([
    ['', null, null, false],
    ['#terminal', null, null, true],
    ['#terminal?host=host-arm&session=study', 'host-arm', 'study', true],
    ['#host=host-x64&session=icy-terrace', 'host-x64', 'icy-terrace', true],
    ['#host=lab%2Beast&session=ssh%3A%20hello%20%26%20world', 'lab+east', 'ssh: hello & world', true],
  ] as const)('parses %s', (hash, hostId, session, mobileTerminal) => {
    expect(parseRouteHash(hash)).toEqual({ hostId, session, mobileTerminal });
  });

  it.each([
    ['mobile-home', 'host-arm', 'study', ''],
    ['mobile-terminal', null, null, '#terminal'],
    ['mobile-terminal', 'host-arm', null, '#terminal'],
    ['mobile-terminal', 'host-arm', 'study', '#terminal?host=host-arm&session=study'],
    ['desktop', 'host-x64', 'icy-terrace', '#host=host-x64&session=icy-terrace'],
    ['desktop', null, null, ''],
    ['desktop', 'lab+east', 'ssh: hello & world', '#host=lab%2Beast&session=ssh%3A%20hello%20%26%20world'],
  ] as const)('formats %s for %s / %s', (screen, hostId, session, hash) => {
    expect(formatRouteHash(screen, { hostId, session })).toBe(hash);
  });
});
