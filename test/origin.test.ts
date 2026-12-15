import { describe, expect, it } from 'vitest';
import { isApiOrigin, isRealtimeEndpoint, isValidConnectOrigin, isValidOrigin } from '../src/origin';

describe('isValidOrigin', () => {
  it.each(['https://shop.example', 'https://shop.example:8443', 'https://xn--bcher-kva.example', 'http://localhost:5174', 'http://127.0.0.1:5174', 'http://[::1]:5174', 'http://widget.platform.localhost', 'https://203.0.113.7'])(
    'accepts %s',
    (origin) => expect(isValidOrigin(origin)).toBe(true),
  );

  it.each([
    'https://*.shop.example',
    'https://shop.example/',
    'https://shop.example/path',
    'https://SHOP.example',
    'http://shop.example',
    'javascript:alert(1)',
    'null',
    '',
    "https://shop.example 'unsafe-inline'",
    'https://user@shop.example',
  ])('rejects %s', (origin) => expect(isValidOrigin(origin)).toBe(false));

  it('rejects non-strings', () => expect(isValidOrigin(undefined)).toBe(false));
});

describe('the connection origins of core mode', () => {
  it.each(['https://api.example', 'https://api.example:8443', 'wss://realtime.example', 'http://localhost:8080', 'ws://127.0.0.1:8000', 'http://api.platform.localhost', 'ws://realtime.platform.localhost:8000'])(
    'accepts %s as a connect origin',
    (origin) => expect(isValidConnectOrigin(origin)).toBe(true),
  );

  it.each([
    'http://api.example',
    'ws://realtime.example',
    'https://*.example',
    'https://api.example/',
    'https://api.example/path',
    'wss://realtime.example/connection/websocket',
    'ftp://api.example',
    'https://user@api.example',
    'https://API.example',
    'http://evil-localhost',
    'http://localhost.evil.example',
    '',
  ])('rejects %s as a connect origin', (origin) => expect(isValidConnectOrigin(origin)).toBe(false));

  it('the API origin is http(s) only', () => {
    expect(isApiOrigin('http://api.platform.localhost')).toBe(true);
    expect(isApiOrigin('https://api.example')).toBe(true);
    expect(isApiOrigin('wss://realtime.example')).toBe(false);
    expect(isApiOrigin(undefined)).toBe(false);
  });

  it.each(['wss://realtime.example/connection/websocket', 'wss://realtime.example', 'ws://realtime.platform.localhost/connection/websocket', 'ws://localhost:8000/x?y=1'])(
    'accepts the realtime endpoint %s',
    (endpoint) => expect(isRealtimeEndpoint(endpoint)).toBe(true),
  );

  it.each([
    'ws://realtime.example/connection/websocket',
    'https://realtime.example/connection/websocket',
    'javascript:alert(1)',
    'wss://user:pass@realtime.example',
    'wss://realtime.example/#frag',
    'wss://*.example',
    'wss://' + 'a'.repeat(3000),
    '',
    'not a url',
  ])('rejects the realtime endpoint %s', (endpoint) => expect(isRealtimeEndpoint(endpoint)).toBe(false));

  it('rejects non-strings', () => expect(isRealtimeEndpoint(42)).toBe(false));
});
