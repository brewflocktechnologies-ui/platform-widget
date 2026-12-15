import { describe, expect, it } from 'vitest';
import { isValidOrigin } from '../src/origin';

describe('isValidOrigin', () => {
  it.each(['https://shop.example', 'https://shop.example:8443', 'https://xn--bcher-kva.example', 'http://localhost:5174', 'http://127.0.0.1:5174', 'http://[::1]:5174', 'https://203.0.113.7'])(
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
