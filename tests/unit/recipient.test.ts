import { describe, expect, it } from 'vitest';
import { normalizeRecipientJid, ValidationError } from '@featherwa/shared';

describe('normalizeRecipientJid', () => {
  it('normalizes phone numbers and JIDs with or without leading +', () => {
    expect(normalizeRecipientJid('+15551234567')).toBe('15551234567@s.whatsapp.net');
    expect(normalizeRecipientJid('15551234567')).toBe('15551234567@s.whatsapp.net');
    expect(normalizeRecipientJid('+1 555-123-4567')).toBe('15551234567@s.whatsapp.net');
    expect(normalizeRecipientJid('+15551234567@s.whatsapp.net')).toBe('15551234567@s.whatsapp.net');
    expect(normalizeRecipientJid('15551234567@s.whatsapp.net')).toBe('15551234567@s.whatsapp.net');
    expect(normalizeRecipientJid('+15551234567@c.us')).toBe('15551234567@s.whatsapp.net');
  });

  it('preserves valid LID and group JIDs', () => {
    expect(normalizeRecipientJid('98765432109876@lid')).toBe('98765432109876@lid');
    expect(normalizeRecipientJid('120363000000000000@g.us')).toBe('120363000000000000@g.us');
    expect(normalizeRecipientJid('15551234567-1610000000@g.us')).toBe(
      '15551234567-1610000000@g.us',
    );
  });

  it('rejects invalid recipient identifiers', () => {
    expect(() => normalizeRecipientJid('')).toThrow(ValidationError);
    expect(() => normalizeRecipientJid('123')).toThrow(ValidationError);
    expect(() => normalizeRecipientJid('abc@s.whatsapp.net')).toThrow(ValidationError);
    expect(() => normalizeRecipientJid('15551234567@invalid.domain')).toThrow(ValidationError);
    expect(() => normalizeRecipientJid('a@b@s.whatsapp.net')).toThrow(ValidationError);
  });
});
