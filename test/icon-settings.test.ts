import { describe, expect, it } from 'vitest';
import { iconNames } from '@brewflocktechnologies-ui/lit-components';
import { CHAT_DEFAULTS, ICON_NAMES, iconOverridesOf, iconSettingKey, readChat } from '../src/config';

describe('icon settings', () => {
  it('cover every icon of the component registry', () => {
    expect([...ICON_NAMES].sort()).toEqual([...iconNames].sort());
  });

  it('are empty by default and named data-icon-<icon>', () => {
    expect(CHAT_DEFAULTS[iconSettingKey('chevron-down')]).toBe('');
    expect(iconSettingKey('chevron-down')).toBe('iconChevronDown');
    expect(iconOverridesOf(readChat({}))).toEqual({});
  });

  it('take a registry name or an https image, trimmed', () => {
    const chat = readChat({ iconClose: ' x ', iconSend: 'https://cdn.example.com/send.svg', iconBell: 'http://localhost:5000/b.png' });
    expect(iconOverridesOf(chat)).toEqual({ bell: 'http://localhost:5000/b.png', close: 'x', send: 'https://cdn.example.com/send.svg' });
  });

  it('reject an address that is not https, or an over-long value', () => {
    expect(() => readChat({ iconClose: 'http://example.com/x.svg' })).toThrow(/data-icon-close/);
    expect(() => readChat({ iconClose: 'javascript:alert(1)' })).toThrow(/data-icon-close/);
    expect(() => readChat({ iconInfo: `https://e.com/${'a'.repeat(2100)}` })).toThrow(/data-icon-info/);
  });
});
