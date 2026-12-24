import { assert, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { allStrings } from './linear.test-support.js';
import {
  CreateQRInputSchema,
  CreateQrToolInputSchema,
  escapeMecard,
  generateQrId,
  InvalidQRRowSchema,
  isInvalidQRRow,
  isVcardWebsite,
  MAX_QR_PAYLOAD_LENGTH,
  normalizeQrId,
  normalizeQrIdInput,
  parseStoredQR,
  QR_ID_REGEX,
  QR_LOGO_MAX_BYTES,
  QR_PAYLOAD_SCHEMAS,
  QR_TEXT_MALFORMED_MESSAGE,
  QR_TYPES,
  QR_VCARD_BIDI_MESSAGE,
  QR_VCARD_WEBSITE_MESSAGE,
  QRCodeSchema,
  QRDesignSchema,
  QRLinkedRouteInputSchema,
  QRLinkedRouteSchema,
  QRListQuerySchema,
  type QRType,
  QRTypeSchema,
  qrIssueMessage,
  qrMatchesListFilters,
  STORED_QR_PAYLOAD_SCHEMAS,
  StoredQRCodeSchema,
  serializePayload,
  serializeVcard,
  TextPayloadSchema,
  UpdateQRInputSchema,
  UpdateQrToolInputSchema,
  UrlPayloadSchema,
  VCARD_ADDRESS_FIELDS,
  VCARD_ADDRESS_PARTS,
  VCARD_PHONE_FIELDS,
  VcardPayloadSchema,
  WifiPayloadSchema,
} from './qr.js';
import { routeKeyBytes } from './schemas.js';

/** Build a base64 data URI whose decoded size is exactly `bytes`. */
function logoDataUri(bytes: number, mime = 'image/png'): string {
  return `data:${mime};base64,${Buffer.from('x'.repeat(bytes)).toString('base64')}`;
}

describe('qr contract', () => {
  describe('QR_TYPES / QRTypeSchema', () => {
    it('covers exactly the four MVP types', () => {
      expect(QR_TYPES).toEqual(['url', 'text', 'vcard', 'wifi']);
    });

    it('rejects unknown types', () => {
      expect(QRTypeSchema.safeParse('calendar').success).toBe(false);
      expect(QRTypeSchema.safeParse('URL').success).toBe(false);
    });
  });

  describe('UrlPayloadSchema', () => {
    it('accepts any scheme-bearing URI', () => {
      for (const url of [
        'https://example.com',
        'mailto:hello@example.com',
        'tel:+6512345678',
        'sms:+6512345678',
        'geo:1.28,103.85',
        'bitcoin:bc1qexample',
      ]) {
        expect(UrlPayloadSchema.safeParse({ url }).success).toBe(true);
      }
    });

    it('rejects scheme-less and malformed values', () => {
      expect(UrlPayloadSchema.safeParse({ url: 'example.com/path' }).success).toBe(false);
      expect(UrlPayloadSchema.safeParse({ url: '//example.com' }).success).toBe(false);
      expect(UrlPayloadSchema.safeParse({ url: '1http://x' }).success).toBe(false);
      expect(UrlPayloadSchema.safeParse({ url: '' }).success).toBe(false);
    });

    it('enforces the 1024-char cap', () => {
      expect(
        UrlPayloadSchema.safeParse({ url: `https://x.example/${'a'.repeat(1006)}` }).success,
      ).toBe(true);
      expect(
        UrlPayloadSchema.safeParse({ url: `https://x.example/${'a'.repeat(1007)}` }).success,
      ).toBe(false);
    });
  });

  describe('TextPayloadSchema', () => {
    it('accepts 1..800 chars and rejects outside the bounds', () => {
      expect(TextPayloadSchema.safeParse({ text: 'hello' }).success).toBe(true);
      expect(TextPayloadSchema.safeParse({ text: 'a'.repeat(800) }).success).toBe(true);
      expect(TextPayloadSchema.safeParse({ text: '' }).success).toBe(false);
      expect(TextPayloadSchema.safeParse({ text: 'a'.repeat(801) }).success).toBe(false);
    });
  });

  describe('WifiPayloadSchema', () => {
    it('applies auth + hidden defaults', () => {
      const result = WifiPayloadSchema.safeParse({ ssid: 'Office', password: 'secret' });
      expect(result.success).toBe(true);
      assert(result.success);
      expect(result.data.auth).toBe('WPA');
      expect(result.data.hidden).toBe(false);
    });

    it('requires a password unless auth is nopass', () => {
      expect(WifiPayloadSchema.safeParse({ ssid: 'Office' }).success).toBe(false);
      expect(WifiPayloadSchema.safeParse({ ssid: 'Office', auth: 'WEP' }).success).toBe(false);
      expect(WifiPayloadSchema.safeParse({ ssid: 'Office', auth: 'nopass' }).success).toBe(true);
    });

    it('enforces ssid and password caps', () => {
      expect(WifiPayloadSchema.safeParse({ ssid: '', password: 'p' }).success).toBe(false);
      expect(WifiPayloadSchema.safeParse({ ssid: 's'.repeat(65), password: 'p' }).success).toBe(
        false,
      );
      expect(
        WifiPayloadSchema.safeParse({ ssid: 'Office', password: 'p'.repeat(129) }).success,
      ).toBe(false);
    });

    it('rejects unknown auth values (WPA3 is deliberately NOT a token — T:WPA covers it)', () => {
      expect(
        WifiPayloadSchema.safeParse({ ssid: 'Office', auth: 'WPA3', password: 'p' }).success,
      ).toBe(false);
      expect(
        WifiPayloadSchema.safeParse({ ssid: 'Office', auth: 'SAE', password: 'p' }).success,
      ).toBe(false);
    });

    // Enterprise (WPA2-EAP) refinements.

    it('WPA2-EAP requires eapMethod + identity', () => {
      expect(
        WifiPayloadSchema.safeParse({ ssid: 'Corp', auth: 'WPA2-EAP', password: 'p' }).success,
      ).toBe(false);
      expect(
        WifiPayloadSchema.safeParse({
          ssid: 'Corp',
          auth: 'WPA2-EAP',
          eapMethod: 'PEAP',
          password: 'p',
        }).success,
      ).toBe(false);
      expect(
        WifiPayloadSchema.safeParse({
          ssid: 'Corp',
          auth: 'WPA2-EAP',
          eapMethod: 'PEAP',
          phase2: 'MSCHAPV2',
          identity: 'user@example.com',
          password: 'p',
        }).success,
      ).toBe(true);
    });

    it('WPA2-EAP password is required for PEAP/TTLS/PWD but optional for TLS (cert-based)', () => {
      expect(
        WifiPayloadSchema.safeParse({
          ssid: 'Corp',
          auth: 'WPA2-EAP',
          eapMethod: 'PEAP',
          identity: 'user@example.com',
        }).success,
      ).toBe(false);
      expect(
        WifiPayloadSchema.safeParse({
          ssid: 'Corp',
          auth: 'WPA2-EAP',
          eapMethod: 'TLS',
          identity: 'device01',
        }).success,
      ).toBe(true);
    });

    it('enterprise-only fields are rejected on personal/open auth (no silent identity drop)', () => {
      expect(
        WifiPayloadSchema.safeParse({
          ssid: 'Office',
          auth: 'WPA',
          password: 'p',
          identity: 'user@example.com',
        }).success,
      ).toBe(false);
      expect(
        WifiPayloadSchema.safeParse({
          ssid: 'Open',
          auth: 'nopass',
          eapMethod: 'PEAP',
        }).success,
      ).toBe(false);
    });

    it('existing personal payload shapes parse unchanged (back-compat lock)', () => {
      const legacy = WifiPayloadSchema.safeParse({
        ssid: 'Office',
        auth: 'WPA',
        password: 'secret',
        hidden: true,
      });
      expect(legacy.success).toBe(true);
      assert(legacy.success);
      expect(legacy.data).toEqual({
        ssid: 'Office',
        auth: 'WPA',
        password: 'secret',
        hidden: true,
      });
    });
  });

  describe('VcardPayloadSchema', () => {
    it('requires a filled name field; all other fields optional', () => {
      expect(VcardPayloadSchema.safeParse({ name: 'Jane Doe' }).success).toBe(true);
      expect(VcardPayloadSchema.safeParse({ firstName: 'Jane' }).success).toBe(true);
      expect(VcardPayloadSchema.safeParse({ surname: 'Doe' }).success).toBe(true);
      expect(VcardPayloadSchema.safeParse({ displayName: 'Jane D.' }).success).toBe(true);
      expect(VcardPayloadSchema.safeParse({}).success).toBe(false);
      expect(VcardPayloadSchema.safeParse({ name: '' }).success).toBe(false);
      // A write needs a FILLED name: blank text is no name
      expect(VcardPayloadSchema.safeParse({ name: ' ' }).success).toBe(false);
      expect(VcardPayloadSchema.safeParse({ firstName: ' ', org: 'Example' }).success).toBe(false);
    });

    it('enforces the 128-char cap on every field and at most 3 phones', () => {
      expect(VcardPayloadSchema.safeParse({ name: 'n'.repeat(129) }).success).toBe(false);
      expect(VcardPayloadSchema.safeParse({ name: 'x', phone: 'p'.repeat(129) }).success).toBe(
        false,
      );
      for (const key of ['firstName', 'surname', 'displayName', 'org', 'title', 'email', 'url']) {
        expect(
          VcardPayloadSchema.safeParse({ firstName: 'A', [key]: 'x'.repeat(129) }).success,
        ).toBe(false);
        expect(
          VcardPayloadSchema.safeParse({ firstName: 'A', [key]: 'x'.repeat(128) }).success,
        ).toBe(true);
      }
      expect(
        VcardPayloadSchema.safeParse({ firstName: 'A', address: { city: 'c'.repeat(129) } })
          .success,
      ).toBe(false);
      expect(
        VcardPayloadSchema.safeParse({
          firstName: 'A',
          phones: [{ number: '1'.repeat(129), type: 'work' }],
        }).success,
      ).toBe(false);
      const phone = { number: '+1 555 0100', type: 'cell' };
      expect(
        VcardPayloadSchema.safeParse({ firstName: 'A', phones: [phone, phone, phone] }).success,
      ).toBe(true);
      expect(
        VcardPayloadSchema.safeParse({ firstName: 'A', phones: [phone, phone, phone, phone] })
          .success,
      ).toBe(false);
      expect(
        VcardPayloadSchema.safeParse({
          name: 'Jane',
          phone: '+1 555 0100',
          email: 'user@example.com',
          org: 'Example Co',
          title: 'CEO',
          url: 'https://example.com',
        }).success,
      ).toBe(true);
    });

    it('refuses an unknown phone type and unknown keys in a phone or the address', () => {
      expect(
        VcardPayloadSchema.safeParse({
          firstName: 'A',
          phones: [{ number: '+1 555 0100', type: 'home' }],
        }).success,
      ).toBe(false);
      expect(
        VcardPayloadSchema.safeParse({
          firstName: 'A',
          phones: [{ number: '+1 555 0100', type: 'work', ext: '1' }],
        }).success,
      ).toBe(false);
      expect(
        VcardPayloadSchema.safeParse({ firstName: 'A', address: { planet: 'Earth' } }).success,
      ).toBe(false);
    });

    it('refuses a legacy field beside the field that replaces it', () => {
      const name = VcardPayloadSchema.safeParse({ name: 'Jane', firstName: 'Jane' });
      expect(name.error?.issues.map(issue => issue.path)).toEqual([['name']]);
      const phone = VcardPayloadSchema.safeParse({
        name: 'Jane',
        phone: '+1 555 0100',
        phones: [{ number: '+1 555 0199', type: 'work' }],
      });
      expect(phone.error?.issues.map(issue => issue.path)).toEqual([['phone']]);
      // A blank legacy field is not a conflict
      expect(VcardPayloadSchema.safeParse({ name: ' ', firstName: 'Jane' }).success).toBe(true);
      expect(
        VcardPayloadSchema.safeParse({
          firstName: 'Jane',
          phone: '',
          phones: [{ number: '+1 555 0199', type: 'work' }],
        }).success,
      ).toBe(true);
    });

    it('refuses a website holding a line break or control character', () => {
      for (const url of ['https://a.example\nB', 'https://a.example\u0000']) {
        const result = VcardPayloadSchema.safeParse({ firstName: 'A', url });
        expect(result.error?.issues.map(issue => issue.path)).toEqual([['url']]);
      }
    });
  });

  describe('QRDesignSchema', () => {
    it('parses {} to the canonical defaults', () => {
      expect(QRDesignSchema.parse({})).toEqual({
        fg: '#000000',
        bg: '#ffffff',
        size: 512,
        margin: 4,
        errorCorrection: 'M',
      });
    });

    it('rejects non-6-digit-hex colors', () => {
      expect(QRDesignSchema.safeParse({ fg: '#fff' }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ fg: 'red' }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ bg: '#GGGGGG' }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ fg: '#AbCdEf' }).success).toBe(true);
    });

    it('bounds size and margin as integers', () => {
      expect(QRDesignSchema.safeParse({ size: 127 }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ size: 2049 }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ size: 512.5 }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ margin: -1 }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ margin: 17 }).success).toBe(false);
      expect(QRDesignSchema.safeParse({ size: 128, margin: 0 }).success).toBe(true);
      expect(QRDesignSchema.safeParse({ size: 2048, margin: 16 }).success).toBe(true);
    });

    it('rejects unknown error-correction levels', () => {
      expect(QRDesignSchema.safeParse({ errorCorrection: 'X' }).success).toBe(false);
    });

    it('accepts only png/jpeg/svg+xml base64 data URIs for the logo', () => {
      expect(QRDesignSchema.safeParse({ logoDataUri: logoDataUri(64) }).success).toBe(true);
      expect(QRDesignSchema.safeParse({ logoDataUri: logoDataUri(64, 'image/jpeg') }).success).toBe(
        true,
      );
      expect(
        QRDesignSchema.safeParse({ logoDataUri: logoDataUri(64, 'image/svg+xml') }).success,
      ).toBe(true);
      expect(QRDesignSchema.safeParse({ logoDataUri: logoDataUri(64, 'image/gif') }).success).toBe(
        false,
      );
      expect(
        QRDesignSchema.safeParse({ logoDataUri: 'https://example.com/logo.png' }).success,
      ).toBe(false);
    });

    it('enforces the 100 KB decoded logo cap at the exact boundary', () => {
      expect(
        QRDesignSchema.safeParse({ logoDataUri: logoDataUri(QR_LOGO_MAX_BYTES) }).success,
      ).toBe(true);
      expect(
        QRDesignSchema.safeParse({ logoDataUri: logoDataUri(QR_LOGO_MAX_BYTES + 1) }).success,
      ).toBe(false);
    });
  });

  describe('QRCodeSchema', () => {
    const base = {
      id: 'abc123',
      domain: 'links.example.com',
      design: QRDesignSchema.parse({}),
      createdAt: 1000,
      updatedAt: 1000,
      createdBy: 'user@example.com',
    };

    it('accepts a valid record of each type', () => {
      expect(
        QRCodeSchema.safeParse({
          ...base,
          type: 'url',
          payload: { url: 'https://target.example.com' },
        }).success,
      ).toBe(true);
      expect(
        QRCodeSchema.safeParse({ ...base, type: 'text', payload: { text: 'hi' } }).success,
      ).toBe(true);
      expect(
        QRCodeSchema.safeParse({
          ...base,
          type: 'wifi',
          payload: { ssid: 'Office', auth: 'WPA', password: 'p', hidden: false },
        }).success,
      ).toBe(true);
      expect(
        QRCodeSchema.safeParse({ ...base, type: 'vcard', payload: { name: 'Jane' } }).success,
      ).toBe(true);
    });

    it('rejects a payload that does not match the declared type', () => {
      expect(
        QRCodeSchema.safeParse({
          ...base,
          type: 'text',
          payload: { url: 'https://target.example.com' },
        }).success,
      ).toBe(false);
      expect(
        QRCodeSchema.safeParse({ ...base, type: 'url', payload: { text: 'hi' } }).success,
      ).toBe(false);
    });

    it('allows linkedRoute only on url-type records', () => {
      const linkedRoute = { domain: 'links.example.com', path: '/github' };
      expect(
        QRCodeSchema.safeParse({
          ...base,
          type: 'url',
          payload: { url: 'https://target.example.com' },
          linkedRoute,
        }).success,
      ).toBe(true);
      expect(
        QRCodeSchema.safeParse({ ...base, type: 'text', payload: { text: 'hi' }, linkedRoute })
          .success,
      ).toBe(false);
      expect(
        QRCodeSchema.safeParse({ ...base, type: 'vcard', payload: { name: 'H' }, linkedRoute })
          .success,
      ).toBe(false);
    });

    it('enforces description and tags caps', () => {
      const url = { ...base, type: 'url', payload: { url: 'https://target.example.com' } };
      expect(QRCodeSchema.safeParse({ ...url, description: 'l'.repeat(100) }).success).toBe(true);
      expect(QRCodeSchema.safeParse({ ...url, description: 'l'.repeat(101) }).success).toBe(false);
      expect(QRCodeSchema.safeParse({ ...url, tags: Array(10).fill('t') }).success).toBe(true);
      expect(QRCodeSchema.safeParse({ ...url, tags: Array(11).fill('t') }).success).toBe(false);
      expect(QRCodeSchema.safeParse({ ...url, tags: ['t'.repeat(31)] }).success).toBe(false);
    });
  });

  describe('CreateQRInputSchema', () => {
    it('accepts a minimal variant of each type', () => {
      expect(
        CreateQRInputSchema.safeParse({
          type: 'url',
          payload: { url: 'https://target.example.com' },
        }).success,
      ).toBe(true);
      expect(CreateQRInputSchema.safeParse({ type: 'text', payload: { text: 'hi' } }).success).toBe(
        true,
      );
      expect(
        CreateQRInputSchema.safeParse({ type: 'vcard', payload: { name: 'Jane' } }).success,
      ).toBe(true);
      expect(
        CreateQRInputSchema.safeParse({ type: 'wifi', payload: { ssid: 'Office', password: 'p' } })
          .success,
      ).toBe(true);
    });

    it('rejects an unknown type and a mismatched payload', () => {
      expect(
        CreateQRInputSchema.safeParse({ type: 'calendar', payload: { text: 'x' } }).success,
      ).toBe(false);
      expect(CreateQRInputSchema.safeParse({ type: 'url', payload: { text: 'hi' } }).success).toBe(
        false,
      );
    });

    it('enforces the wifi password requirement through the union', () => {
      expect(
        CreateQRInputSchema.safeParse({ type: 'wifi', payload: { ssid: 'Office' } }).success,
      ).toBe(false);
      expect(
        CreateQRInputSchema.safeParse({ type: 'wifi', payload: { ssid: 'Office', auth: 'nopass' } })
          .success,
      ).toBe(true);
    });

    it('validates the custom id slug against QR_ID_REGEX bounds', () => {
      const valid = { type: 'text', payload: { text: 'hi' } };
      expect(CreateQRInputSchema.safeParse({ ...valid, id: 'abc' }).success).toBe(true);
      expect(CreateQRInputSchema.safeParse({ ...valid, id: 'my-qr-1' }).success).toBe(true);
      expect(CreateQRInputSchema.safeParse({ ...valid, id: `a${'b'.repeat(31)}` }).success).toBe(
        true,
      );
      expect(CreateQRInputSchema.safeParse({ ...valid, id: 'ab' }).success).toBe(false);
      expect(CreateQRInputSchema.safeParse({ ...valid, id: `a${'b'.repeat(32)}` }).success).toBe(
        false,
      );
      expect(CreateQRInputSchema.safeParse({ ...valid, id: 'Abc' }).success).toBe(false);
      expect(CreateQRInputSchema.safeParse({ ...valid, id: '-abc' }).success).toBe(false);
      expect(CreateQRInputSchema.safeParse({ ...valid, id: 'a_bc' }).success).toBe(false);
    });

    it('carries linkedRoute on the url variant', () => {
      const result = CreateQRInputSchema.safeParse({
        type: 'url',
        payload: { url: 'https://target.example.com' },
        linkedRoute: { domain: 'links.example.com', path: '/github' },
      });
      expect(result.success).toBe(true);
      assert(result.success && result.data.type === 'url');
      expect(result.data.linkedRoute).toEqual({ domain: 'links.example.com', path: '/github' });
    });

    it('applies design sub-defaults when design is partially provided', () => {
      const result = CreateQRInputSchema.safeParse({
        type: 'text',
        payload: { text: 'hi' },
        design: { fg: '#ff0000' },
      });
      expect(result.success).toBe(true);
      assert(result.success);
      expect(result.data.design).toEqual({
        fg: '#ff0000',
        bg: '#ffffff',
        size: 512,
        margin: 4,
        errorCorrection: 'M',
      });
    });
  });

  describe('UpdateQRInputSchema', () => {
    it('accepts an empty patch and injects NO defaults (omitted = unchanged)', () => {
      const result = UpdateQRInputSchema.safeParse({});
      expect(result.success).toBe(true);
      assert(result.success);
      expect(result.data).toEqual({});
    });

    it('accepts single-field patches', () => {
      expect(UpdateQRInputSchema.safeParse({ description: 'New description' }).success).toBe(true);
      expect(UpdateQRInputSchema.safeParse({ tags: ['a', 'b'] }).success).toBe(true);
      expect(UpdateQRInputSchema.safeParse({ payload: { text: 'hi' } }).success).toBe(true);
      expect(UpdateQRInputSchema.safeParse({ design: { fg: '#ff0000' } }).success).toBe(true);
    });

    it('accepts linkedRoute: null to clear the link', () => {
      const result = UpdateQRInputSchema.safeParse({ linkedRoute: null });
      expect(result.success).toBe(true);
      assert(result.success);
      expect(result.data.linkedRoute).toBeNull();
    });

    it('accepts any record-shaped payload at the wire (handler validates per type)', () => {
      // The wire schema is transport-loose — the strict union was
      // first-match-wins with key-stripping, which made vcards carrying a
      // scheme-bearing website `url` uneditable. Per-type validation is the
      // handler's job (QR_PAYLOAD_SCHEMAS[existing.type]); integration tests
      // cover the rejection path.
      expect(UpdateQRInputSchema.safeParse({ payload: { url: 'no-scheme' } }).success).toBe(true);
      expect(
        UpdateQRInputSchema.safeParse({
          payload: { name: 'Alice', url: 'https://alice.example.com' },
        }).success,
      ).toBe(true);
      expect(UpdateQRInputSchema.safeParse({ payload: 'not-an-object' }).success).toBe(false);
    });

    it('strict payload schemas reject unknown keys instead of stripping them', () => {
      expect(
        UrlPayloadSchema.safeParse({ url: 'https://target.example.com', name: 'stray' }).success,
      ).toBe(false);
      expect(
        VcardPayloadSchema.safeParse({ name: 'Alice', url: 'https://alice.example.com' }).success,
      ).toBe(true);
    });
  });

  describe('QRListQuerySchema', () => {
    it('coerces string offset/limit and defaults offset to 0', () => {
      const result = QRListQuerySchema.safeParse({ offset: '5', limit: '10' });
      expect(result.success).toBe(true);
      assert(result.success);
      expect(result.data.offset).toBe(5);
      expect(result.data.limit).toBe(10);
      const defaults = QRListQuerySchema.parse({});
      expect(defaults.offset).toBe(0);
      expect(defaults.limit).toBeUndefined();
    });

    it('bounds limit and rejects invalid type filters', () => {
      expect(QRListQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
      expect(QRListQuerySchema.safeParse({ limit: '1001' }).success).toBe(false);
      expect(QRListQuerySchema.safeParse({ offset: '-1' }).success).toBe(false);
      expect(QRListQuerySchema.safeParse({ type: 'wifi' }).success).toBe(true);
      expect(QRListQuerySchema.safeParse({ type: 'calendar' }).success).toBe(false);
    });
  });

  describe('escapeMecard', () => {
    it('escapes backslash, semicolon, comma, colon, and double-quote', () => {
      expect(escapeMecard('a\\b;c,d:e"f')).toBe('a\\\\b\\;c\\,d\\:e\\"f');
    });

    it('leaves plain text untouched', () => {
      expect(escapeMecard('Jane Doe +65')).toBe('Jane Doe +65');
    });
  });

  describe('serializePayload', () => {
    it('refuses a type outside the QR type list instead of returning nothing', () => {
      expect(() => serializePayload('bogus' as never, {} as never)).toThrow(
        'Unsupported QR type: bogus',
      );
    });

    it('returns url and text verbatim (no escaping)', () => {
      expect(serializePayload('url', { url: 'https://x.example/?a=1;b=2' })).toBe(
        'https://x.example/?a=1;b=2',
      );
      expect(serializePayload('text', { text: 'plain; text: here' })).toBe('plain; text: here');
    });

    it('serializes wifi with escaping, and omits P: when nopass and H: when not hidden', () => {
      expect(
        serializePayload('wifi', {
          ssid: 'Guest;Net:2,4',
          auth: 'WPA',
          password: 'p,w:d',
          hidden: false,
        }),
      ).toBe('WIFI:T:WPA;S:Guest\\;Net\\:2\\,4;P:p\\,w\\:d;;');
      expect(serializePayload('wifi', { ssid: 'Open', auth: 'nopass', hidden: false })).toBe(
        'WIFI:T:nopass;S:Open;;',
      );
      expect(
        serializePayload('wifi', { ssid: 'Cloak', auth: 'WEP', password: 'k', hidden: true }),
      ).toBe('WIFI:T:WEP;S:Cloak;P:k;H:true;;');
    });

    it('serializes enterprise (WPA2-EAP) wifi with the ZXing E:/PH2:/A:/I: fields', () => {
      expect(
        serializePayload('wifi', {
          ssid: 'Corp',
          auth: 'WPA2-EAP',
          eapMethod: 'PEAP',
          phase2: 'MSCHAPV2',
          anonymousIdentity: 'anon@example.com',
          identity: 'ada;lovelace@example.com',
          password: 'p:w',
          hidden: false,
        }),
      ).toBe(
        'WIFI:T:WPA2-EAP;S:Corp;E:PEAP;PH2:MSCHAPV2;A:anon@example.com;I:ada\\;lovelace@example.com;P:p\\:w;;',
      );
      // TLS (certificate-based): password omitted entirely when absent.
      expect(
        serializePayload('wifi', {
          ssid: 'CorpTLS',
          auth: 'WPA2-EAP',
          eapMethod: 'TLS',
          identity: 'device01',
          hidden: true,
        }),
      ).toBe('WIFI:T:WPA2-EAP;S:CorpTLS;E:TLS;I:device01;H:true;;');
    });

    it('worst-case enterprise wifi payload stays under MAX_QR_PAYLOAD_LENGTH', () => {
      // Escaping doubles each ';' — maxed identity fields of pure semicolons.
      const serialized = serializePayload('wifi', {
        ssid: ';'.repeat(64),
        auth: 'WPA2-EAP',
        eapMethod: 'PEAP',
        phase2: 'MSCHAPV2',
        anonymousIdentity: ';'.repeat(128),
        identity: ';'.repeat(128),
        password: ';'.repeat(128),
        hidden: true,
      });
      expect(serialized.length).toBeLessThanOrEqual(MAX_QR_PAYLOAD_LENGTH);
    });

    it('serializes vcard as vCard 3.0 (serializeVcard), never MECARD', () => {
      expect(serializePayload('vcard', { name: 'Jane Doe' })).toBe(
        'BEGIN:VCARD\r\nVERSION:3.0\r\nN:;Jane Doe;;;\r\nFN:Jane Doe\r\nEND:VCARD',
      );
      // The website is never escaped: MECARD's `\:` broke links on phones
      expect(
        serializePayload('vcard', { firstName: 'Jane', url: 'https://example.com' }),
      ).toContain('\r\nURL:https://example.com\r\n');
    });

    it('can exceed MAX_QR_PAYLOAD_LENGTH for a maxed-out vcard (handler guard)', () => {
      // Escaping doubles each ';': five maxed 128-char text fields and the
      // address serialize to well over 1 KB.
      const serialized = serializePayload('vcard', {
        firstName: ';'.repeat(128),
        surname: ';'.repeat(128),
        org: ';'.repeat(128),
        title: ';'.repeat(128),
        address: { street: ';'.repeat(128) },
      });
      expect(MAX_QR_PAYLOAD_LENGTH).toBe(1024);
      expect(new TextEncoder().encode(serialized).length).toBeGreaterThan(MAX_QR_PAYLOAD_LENGTH);
    });
  });

  describe('generateQrId', () => {
    it('produces 12-char lowercase hex ids matching QR_ID_REGEX', () => {
      for (let i = 0; i < 20; i++) {
        const id = generateQrId();
        expect(id).toMatch(/^[0-9a-f]{12}$/);
        expect(id).toMatch(QR_ID_REGEX);
      }
    });

    it('produces distinct ids across calls', () => {
      const ids = new Set(Array.from({ length: 50 }, () => generateQrId()));
      expect(ids.size).toBe(50);
    });
  });

  // v1.39.0: the trailing-hyphen trim is a linear scan, not `/-+$/`
  describe('normalizeQrId trailing trim', () => {
    it('equals its regex form on every short string', () => {
      for (const value of allStrings(['-', 'a', ' ', 'B', '.'], 6)) {
        expect(normalizeQrId(value)).toBe(normalizeQrIdInput(value).replace(/-+$/, ''));
      }
    });
  });

  describe('normalizeQrId', () => {
    it('lowercases and kebab-cases free text', () => {
      expect(normalizeQrId('Office WiFi')).toBe('office-wifi');
      expect(normalizeQrId('KL Office — Guest Network')).toBe('kl-office-guest-network');
      expect(normalizeQrId('already-fine')).toBe('already-fine');
    });

    it('collapses runs and trims leading/trailing separators', () => {
      // The regex demands an alphanumeric FIRST char and no trailing hyphen,
      // so both ends must be stripped — not just collapsed.
      expect(normalizeQrId('  --Hello!!  ')).toBe('hello');
      expect(normalizeQrId('a///b___c')).toBe('a-b-c');
      expect(normalizeQrId('-leading')).toBe('leading');
      expect(normalizeQrId('trailing-')).toBe('trailing');
    });

    it('caps at the 32-char ceiling without leaving a trailing hyphen', () => {
      const out = normalizeQrId('a'.repeat(40));
      expect(out).toHaveLength(32);
      // Truncation can land mid-separator; the trailing trim runs after it.
      const cut = normalizeQrId(`${'b'.repeat(31)} tail`);
      expect(cut.endsWith('-')).toBe(false);
      expect(cut.length).toBeLessThanOrEqual(32);
    });

    it('output always satisfies QR_ID_REGEX once it clears the 3-char floor', () => {
      const samples = [
        'Office WiFi',
        'KL Office — Guest Network',
        '  --Hello!!  ',
        'a///b___c',
        'MiXeD CaSe 123',
        'x'.repeat(40),
        'Ærø & Co.',
      ];
      for (const sample of samples) {
        const out = normalizeQrId(sample);
        // Every sample here carries enough alphanumerics to clear the floor,
        // asserted rather than assumed so the regex check can't pass vacuously.
        expect(out.length).toBeGreaterThanOrEqual(3);
        expect(out).toMatch(QR_ID_REGEX);
      }
    });

    it('returns empty for input with nothing usable, rather than inventing an id', () => {
      expect(normalizeQrId('')).toBe('');
      expect(normalizeQrId('!!!')).toBe('');
      expect(normalizeQrId('   ')).toBe('');
    });

    it('is idempotent — re-normalising a normalised id is a no-op', () => {
      for (const sample of ['Office WiFi', '  --Hello!!  ', 'x'.repeat(40)]) {
        const once = normalizeQrId(sample);
        expect(normalizeQrId(once)).toBe(once);
      }
    });
  });
});

describe('logoDataUri attribute-breakout hardening', () => {
  const base = { fg: '#000000', bg: '#ffffff', size: 512, margin: 4, errorCorrection: 'H' };

  it('rejects data URIs whose body contains quote characters', () => {
    const crafted = `data:image/png;base64,AAAA" onload="alert(1)`;
    expect(QRDesignSchema.safeParse({ ...base, logoDataUri: crafted }).success).toBe(false);
  });

  it('rejects data URIs with angle brackets or spaces in the body', () => {
    expect(
      QRDesignSchema.safeParse({ ...base, logoDataUri: 'data:image/png;base64,<svg>' }).success,
    ).toBe(false);
    expect(
      QRDesignSchema.safeParse({ ...base, logoDataUri: 'data:image/png;base64,AA AA' }).success,
    ).toBe(false);
  });

  it('accepts a well-formed padded base64 body', () => {
    expect(
      QRDesignSchema.safeParse({ ...base, logoDataUri: 'data:image/png;base64,iVBORw0KGgo=' })
        .success,
    ).toBe(true);
  });

  describe('normalizeQrIdInput (typing-friendly controlled-input variant)', () => {
    it('preserves a trailing hyphen while typing (the controlled-input hyphen-eating fix)', () => {
      // Keystroke sequence 'office' -> '-' -> 'w': the input normaliser must
      // keep the trailing hyphen so the next character lands after it.
      expect(normalizeQrIdInput('office-')).toBe('office-');
      expect(normalizeQrIdInput('office-w')).toBe('office-w');
    });

    it('still collapses separator runs, strips leading separators, lowercases, and caps', () => {
      expect(normalizeQrIdInput('office--')).toBe('office-');
      expect(normalizeQrIdInput('-office')).toBe('office');
      expect(normalizeQrIdInput('Office WiFi ')).toBe('office-wifi-');
      expect(normalizeQrIdInput('x'.repeat(40)).length).toBe(32);
    });

    it('normalizeQrId is exactly the input variant plus the trailing trim', () => {
      for (const raw of ['office-', 'Office WiFi ', '-a-', 'a--b--', 'x'.repeat(40)]) {
        expect(normalizeQrId(raw)).toBe(normalizeQrIdInput(raw).replace(/-+$/, ''));
      }
    });
  });
});

describe('qrMatchesListFilters', () => {
  const qr = { id: 'Spring-Launch', type: 'url', tags: ['print'], description: 'Brochure cover' };

  it('passes everything with no filters', () => {
    expect(qrMatchesListFilters(qr, {})).toBe(true);
    expect(qrMatchesListFilters({ id: 'x', type: 'text' }, { search: '' })).toBe(true);
  });

  it('matches type exactly and tags by membership', () => {
    expect(qrMatchesListFilters(qr, { type: 'url', tag: 'print' })).toBe(true);
    expect(qrMatchesListFilters(qr, { type: 'text' })).toBe(false);
    expect(qrMatchesListFilters(qr, { tag: 'web' })).toBe(false);
    expect(qrMatchesListFilters({ id: 'x', type: 'url' }, { tag: 'print' })).toBe(false);
  });

  it('searches the description and the id, case-insensitively', () => {
    expect(qrMatchesListFilters(qr, { search: 'BROCHURE' })).toBe(true);
    expect(qrMatchesListFilters(qr, { search: 'spring-l' })).toBe(true);
    expect(qrMatchesListFilters(qr, { search: 'print' })).toBe(false);
    expect(qrMatchesListFilters({ id: 'abc', type: 'url' }, { search: 'b' })).toBe(true);
  });

  it('ignores separators and word order with the shared matcher (v1.38.0)', () => {
    expect(qrMatchesListFilters(qr, { search: 'launch spring' })).toBe(true);
    expect(qrMatchesListFilters(qr, { search: 'Spring_Launch' })).toBe(true);
    expect(qrMatchesListFilters(qr, { search: 'cover brochure' })).toBe(true);
    // Words never combine across the description and the id
    expect(qrMatchesListFilters(qr, { search: 'spring cover' })).toBe(false);
  });

  it("finds a contact card by the person's name, words in any order (v1.42.0)", () => {
    const card = {
      id: 'card-1',
      type: 'vcard',
      payload: { firstName: 'Jane', surname: 'Doe', org: 'Example Widgets' },
    };
    expect(qrMatchesListFilters(card, { search: 'jane doe' })).toBe(true);
    expect(qrMatchesListFilters(card, { search: 'doe jane' })).toBe(true);
    expect(qrMatchesListFilters(card, { search: 'janedoe' })).toBe(true);
    // The company is not a searched field
    expect(qrMatchesListFilters(card, { search: 'widgets' })).toBe(false);
  });

  it('builds no search fields when there is no search', () => {
    const read: PropertyKey[] = [];
    const payload = new Proxy(
      { firstName: 'Jane', surname: 'Doe' },
      {
        get(target, key, receiver) {
          read.push(key);
          return Reflect.get(target, key, receiver) as unknown;
        },
      },
    );
    const card = { id: 'card-1', type: 'vcard', payload };
    for (const search of [undefined, null, '', '   ']) {
      expect(qrMatchesListFilters(card, { search })).toBe(true);
    }
    expect(read).toEqual([]);
    expect(qrMatchesListFilters(card, { search: 'jane' })).toBe(true);
    expect(read).not.toEqual([]);
  });
});

describe('parseStoredQR and StoredQRCodeSchema (v1.38.0)', () => {
  const stored = {
    id: 'legacy-code',
    domain: 'example.com',
    type: 'wifi',
    payload: { ssid: 'Office', password: 'pw', legacySecret: 'junk' },
    design: { fg: '#112233', size: null, junk: 'x' },
    description: 'd'.repeat(120),
    tags: Array.from({ length: 12 }, (_, i) => `t${i}`),
    linkedRoute: null,
    legacySecret: 'junk',
    createdAt: 1,
    updatedAt: 2,
    createdBy: 'test',
  };

  it('accepts a record over today’s write limits, which QRCodeSchema refuses', () => {
    expect(
      QRCodeSchema.safeParse({ ...stored, payload: { ssid: 'Office', password: 'pw' } }).success,
    ).toBe(false);
    expect(parseStoredQR(stored)?.description).toHaveLength(120);
    expect(StoredQRCodeSchema.parse(stored).tags).toHaveLength(12);
  });

  it('keeps only the fields a record defines, and fills defaults', () => {
    expect(parseStoredQR(stored)).toEqual({
      id: 'legacy-code',
      domain: 'example.com',
      type: 'wifi',
      payload: { ssid: 'Office', password: 'pw', auth: 'WPA' },
      design: { ...QRDesignSchema.parse({}), fg: '#112233' },
      description: 'd'.repeat(120),
      tags: stored.tags,
      createdAt: 1,
      updatedAt: 2,
      createdBy: 'test',
    });
  });

  it('accepts every record the write schema produces, unchanged', () => {
    const record = QRCodeSchema.parse({
      id: 'card',
      domain: 'example.com',
      type: 'vcard',
      payload: { name: 'A', phone: '1', email: 'a@example.com', org: 'O', title: 'T', url: 'u' },
      design: QRDesignSchema.parse({ logoAspectRatio: 2 }),
      linkedRoute: undefined,
      tags: ['a'],
      createdAt: 1,
      updatedAt: 1,
      createdBy: 'x',
    });
    expect(parseStoredQR(JSON.parse(JSON.stringify(record)))).toEqual(record);
  });

  it('refuses a value that is not a QR record with one fixed message', () => {
    for (const bad of [
      null,
      [],
      { ...stored, type: 'pdf' },
      { ...stored, payload: { password: 'pw' } },
    ]) {
      expect(parseStoredQR(bad)).toBeNull();
      const result = StoredQRCodeSchema.safeParse(bad);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe('Not a QR code record');
    }
  });

  describe('formats are checked as on write; only length and count caps are not', () => {
    const url = {
      id: 'url-code',
      domain: 'example.com',
      type: 'url',
      payload: { url: 'https://example.com/a' },
      createdAt: 1,
      updatedAt: 2,
      createdBy: 'test',
    };
    const at = (overrides: Record<string, unknown>) => ({ ...url, ...overrides });

    it.each([
      ['a quote and an angle bracket in the background', { design: { bg: '#fff"><x' } }],
      ['markup in the foreground', { design: { fg: '<script>' } }],
      ['a logo with markup', { design: { logoDataUri: 'data:image/png;base64,AA"><x' } }],
      ['a logo that is not a data URI', { design: { logoDataUri: 'https://example.com/a.png' } }],
      ['error correction Z', { design: { errorCorrection: 'Z' } }],
      ['a negative size', { design: { size: -5 } }],
      ['a size past 2048', { design: { size: 99999 } }],
      ['a margin past 16', { design: { margin: 99 } }],
      ['a logo aspect ratio past 12', { design: { logoAspectRatio: 50 } }],
      ['a URL without a scheme', { payload: { url: 'example.com/x' } }],
      ['an empty URL', { payload: { url: '' } }],
      [
        'a linked route on a text code',
        {
          type: 'text',
          payload: { text: 'x' },
          linkedRoute: { domain: 'example.com', path: '/x' },
        },
      ],
      [
        'a linked route path without a slash',
        { linkedRoute: { domain: 'example.com', path: 'x' } },
      ],
      ['an unknown Wi-Fi auth', { type: 'wifi', payload: { ssid: 'S', auth: 'XYZ' } }],
      [
        'an unknown EAP method',
        {
          type: 'wifi',
          payload: { ssid: 'S', auth: 'WPA2-EAP', eapMethod: 'FOO', identity: 'i', password: 'p' },
        },
      ],
      ['a password-protected network without a password', { type: 'wifi', payload: { ssid: 'S' } }],
      ['a missing createdBy', { createdBy: undefined }],
      ['a createdBy that is not text', { createdBy: 7 }],
      ['an empty id', { id: '' }],
      ['an empty domain', { domain: '' }],
      ['a createdAt that is not a number', { createdAt: '1' }],
      ['tags that are not a list', { tags: 'a,b' }],
    ])('refuses %s', (_label, overrides) => {
      expect(parseStoredQR(at(overrides))).toBeNull();
    });

    it('accepts a record over every length and count cap', () => {
      for (const overrides of [
        { payload: { url: `https://example.com/${'p'.repeat(3000)}` } },
        { type: 'text', payload: { text: 't'.repeat(5000) } },
        {
          type: 'wifi',
          payload: { ssid: 's'.repeat(100), auth: 'WPA', password: 'p'.repeat(300) },
        },
        { type: 'vcard', payload: { name: 'n'.repeat(500), org: 'o'.repeat(500) } },
        { tags: Array.from({ length: 30 }, (_, i) => `tag-${'x'.repeat(40)}-${i}`) },
        { description: 'd'.repeat(500) },
        { design: { logoDataUri: logoDataUri(QR_LOGO_MAX_BYTES + 1) } },
      ]) {
        expect(parseStoredQR(at(overrides))).not.toBeNull();
      }
    });

    it('accepts a valid record of each shape unchanged', () => {
      const linked = at({ linkedRoute: { domain: 'retired.example', path: '/x' } });
      expect(parseStoredQR(linked)?.linkedRoute).toEqual({ domain: 'retired.example', path: '/x' });
      expect(
        parseStoredQR(at({ type: 'wifi', payload: { ssid: 'S', auth: 'nopass' } }))?.payload,
      ).toEqual({ ssid: 'S', auth: 'nopass' });
    });
  });
});

describe('linked route domain: enumerated on input, tolerant when stored', () => {
  it('accepts a supported domain on input and rejects any other', () => {
    expect(QRLinkedRouteInputSchema.safeParse({ domain: 'example.com', path: '/x' }).success).toBe(
      true,
    );
    for (const domain of ['evil.test', 'bifrost-dev.example.com', '', 'EXAMPLE.COM']) {
      expect(QRLinkedRouteInputSchema.safeParse({ domain, path: '/x' }).success).toBe(false);
    }
  });

  it('enforces the enum on the create and update bodies and the MCP tool inputs', () => {
    const linkedRoute = { domain: 'evil.test', path: '/x' };
    expect(
      CreateQRInputSchema.safeParse({
        type: 'url',
        payload: { url: 'https://example.com' },
        linkedRoute,
      }).success,
    ).toBe(false);
    expect(UpdateQRInputSchema.safeParse({ linkedRoute }).success).toBe(false);
    expect(UpdateQRInputSchema.safeParse({ linkedRoute: null }).success).toBe(true);
    expect(
      CreateQrToolInputSchema.safeParse({
        domain: 'example.com',
        type: 'url',
        payload: { url: 'https://example.com' },
        linkedRoute,
      }).success,
    ).toBe(false);
    expect(
      UpdateQrToolInputSchema.safeParse({ id: 'x', domain: 'example.com', linkedRoute }).success,
    ).toBe(false);
    expect(
      UpdateQrToolInputSchema.safeParse({
        id: 'x',
        domain: 'example.com',
        linkedRoute: { domain: 'example.com', path: '/x' },
      }).success,
    ).toBe(true);
  });

  it('keeps reading a stored record whose linked domain has since been retired', () => {
    const stored = {
      id: 'old-code',
      domain: 'retired.example',
      type: 'url',
      payload: { url: 'https://example.com' },
      design: QRDesignSchema.parse({}),
      linkedRoute: { domain: 'retired.example', path: '/old' },
      createdAt: 1,
      updatedAt: 1,
      createdBy: 'test',
    };
    expect(QRLinkedRouteSchema.safeParse(stored.linkedRoute).success).toBe(true);
    expect(QRCodeSchema.safeParse(stored).success).toBe(true);
  });
});

// v1.37.2: a linked route path is measured as the route key lookups build,
// after the same normalisation (decoded, collapsed, lower-cased)
function link(path: string): boolean {
  return QRLinkedRouteInputSchema.safeParse({ domain: 'example.com', path }).success;
}

describe('QRLinkedRouteInputSchema key limit', () => {
  it('accepts an encoded alias whose normalised key fits, however long it is raw', () => {
    const path = `/${'%61'.repeat(170)}`;
    expect(path.length).toBe(511);
    expect(routeKeyBytes('example.com', path)).toBe(183);
    expect(link(path)).toBe(true);
    // Upper-case and doubled slashes normalise away too
    expect(link(`//${'A'.repeat(495)}`)).toBe(true);
  });

  it('refuses a path whose key grows past 512 bytes once lower-cased', () => {
    // 'İ' is two UTF-8 bytes; lower-cased it becomes three
    const path = `/${'İ'.repeat(249)}`;
    expect(new TextEncoder().encode(`example.com:${path}`).byteLength).toBeLessThanOrEqual(512);
    expect(routeKeyBytes('example.com', path)).toBeGreaterThan(512);
    expect(link(path)).toBe(false);
  });

  it('accepts exactly 512 bytes and refuses 513', () => {
    const fits = `/${'a'.repeat(512 - 'example.com:/'.length)}`;
    expect(routeKeyBytes('example.com', fits)).toBe(512);
    expect(link(fits)).toBe(true);
    expect(link(`${fits}b`)).toBe(false);
  });
});

describe('unreadable QR listing rows are told apart by shape (v1.38.0)', () => {
  it('only the key and the flag, nothing else, is an unreadable row', () => {
    const row = { domain: 'links.example.com', id: 'gone', invalid: true };
    expect(isInvalidQRRow(row)).toBe(true);
    expect(InvalidQRRowSchema.parse(row)).toEqual(row);
    const readable = { ...row, type: 'text', payload: { text: 'x' } };
    expect(isInvalidQRRow(readable)).toBe(false);
    expect(InvalidQRRowSchema.safeParse(readable).success).toBe(false);
  });
});

const HIGH_SURROGATE = '\ud83d';
const LOW_SURROGATE = '\ude00';
/** Every text-bearing payload field of every type, each holding `bad`. */
const surrogateCases = (
  bad: string,
): Array<[QRType, Record<string, unknown>, Array<string | number>]> => [
  ['url', { url: `https://example.com/${bad}` }, ['url']],
  ['text', { text: `a${bad}b` }, ['text']],
  ['wifi', { ssid: `Net${bad}`, password: 'secret' }, ['ssid']],
  ['wifi', { ssid: 'Net', password: `p${bad}` }, ['password']],
  ['wifi', { ssid: 'Net', auth: 'WPA2-EAP', eapMethod: 'TLS', identity: `i${bad}` }, ['identity']],
  [
    'wifi',
    {
      ssid: 'Net',
      auth: 'WPA2-EAP',
      eapMethod: 'TLS',
      identity: 'i',
      anonymousIdentity: `a${bad}`,
    },
    ['anonymousIdentity'],
  ],
  ['vcard', { firstName: `A${bad}` }, ['firstName']],
  ['vcard', { firstName: 'A', surname: `S${bad}` }, ['surname']],
  ['vcard', { firstName: 'A', displayName: `D${bad}` }, ['displayName']],
  ['vcard', { name: `N${bad}` }, ['name']],
  ['vcard', { firstName: 'A', org: `O${bad}` }, ['org']],
  ['vcard', { firstName: 'A', title: `T${bad}` }, ['title']],
  ['vcard', { name: 'A', phone: `+1${bad}` }, ['phone']],
  ['vcard', { firstName: 'A', email: `a${bad}@example.com` }, ['email']],
  ['vcard', { firstName: 'A', url: `example.com/${bad}` }, ['url']],
  [
    'vcard',
    { firstName: 'A', phones: [{ number: `+1${bad}`, type: 'work' }] },
    ['phones', 0, 'number'],
  ],
  ...VCARD_ADDRESS_PARTS.map((part): [QRType, Record<string, unknown>, Array<string | number>] => [
    'vcard',
    { firstName: 'A', address: { [part]: `x${bad}` } },
    ['address', part],
  ]),
];

describe('unpaired surrogates in payload text (v1.42.1)', () => {
  it.each([
    ['a lone high surrogate', HIGH_SURROGATE],
    ['a lone low surrogate', LOW_SURROGATE],
    ['a reversed pair', LOW_SURROGATE + HIGH_SURROGATE],
    ['a high surrogate at the end', `x${HIGH_SURROGATE}`],
  ])('a write refuses %s in every text field, with one fixed message', (_label, bad) => {
    for (const [type, payload, path] of surrogateCases(bad)) {
      const result = QR_PAYLOAD_SCHEMAS[type].safeParse(payload);
      expect(result.success).toBe(false);
      expect(result.error?.issues).toContainEqual(
        expect.objectContaining({ path, message: QR_TEXT_MALFORMED_MESSAGE }),
      );
      // The create schema (the Worker's and the dashboard's) refuses it too
      expect(CreateQRInputSchema.safeParse({ type, payload }).success).toBe(false);
    }
  });

  it('accepts a well-formed pair (an emoji) in every text field', () => {
    for (const [type, payload] of surrogateCases(HIGH_SURROGATE + LOW_SURROGATE)) {
      expect(QR_PAYLOAD_SCHEMAS[type].safeParse(payload).success).toBe(true);
    }
  });

  it('a stored record holding one still reads (read never refuses)', () => {
    for (const [type, payload] of surrogateCases(HIGH_SURROGATE)) {
      expect(STORED_QR_PAYLOAD_SCHEMAS[type].safeParse(payload).success).toBe(true);
      const record = {
        id: 'stored',
        domain: 'example.com',
        type,
        payload,
        design: QRDesignSchema.parse({}),
        createdAt: 1,
        updatedAt: 1,
        createdBy: 'test',
      };
      expect(parseStoredQR(record)).not.toBeNull();
    }
  });
});

describe('qrIssueMessage (v1.42.1)', () => {
  it('names the field of an unpaired-surrogate refusal, from names and indexes only', () => {
    const nested = VcardPayloadSchema.safeParse({
      firstName: 'A',
      phones: [{ number: '+1\ud83d', type: 'work' }],
    });
    const nestedIssue = nested.error?.issues[0];
    assert(nestedIssue);
    expect(qrIssueMessage(nestedIssue)).toBe(
      `${QR_TEXT_MALFORMED_MESSAGE} (field: phones.0.number)`,
    );
    // A create's leading `payload` is dropped, so create and update read alike
    const created = CreateQRInputSchema.safeParse({
      type: 'vcard',
      payload: { firstName: 'A', address: { city: 'K\ude00' } },
    });
    const createdIssue = created.error?.issues[0];
    assert(createdIssue);
    expect(qrIssueMessage(createdIssue)).toBe(`${QR_TEXT_MALFORMED_MESSAGE} (field: address.city)`);
    expect(qrIssueMessage(createdIssue)).not.toContain('K');
  });

  it('leaves every other issue as it is', () => {
    expect(qrIssueMessage({ message: 'URL must be x', path: ['payload', 'url'] })).toBe(
      'URL must be x',
    );
    expect(qrIssueMessage({ message: QR_TEXT_MALFORMED_MESSAGE, path: [] })).toBe(
      QR_TEXT_MALFORMED_MESSAGE,
    );
  });
});

/**
 * Every string field of a schema, as issue paths, read from the schema itself:
 * through optionals, defaults and arrays (index 0) into nested objects. A test
 * that lists fields by hand would not notice a new one.
 */
function stringLeaves(schema: z.ZodType): Array<Array<string | number>> {
  const leaves: Array<Array<string | number>> = [];
  const visit = (node: z.ZodType, at: Array<string | number>): void => {
    if (node instanceof z.ZodString) leaves.push(at);
    else if (node instanceof z.ZodOptional || node instanceof z.ZodDefault) {
      visit(node.def.innerType as z.ZodType, at);
    } else if (node instanceof z.ZodArray) visit(node.element as z.ZodType, [...at, 0]);
    else if (node instanceof z.ZodObject) {
      for (const [key, child] of Object.entries(node.shape)) {
        visit(child as z.ZodType, [...at, key]);
      }
    }
  };
  visit(schema, []);
  return leaves;
}

describe('the payload write rules cover every field', () => {
  it('the surrogate cases above name every string field of every write payload schema', () => {
    const listed = new Set(
      surrogateCases('x').map(([type, , path]) => `${type}:${JSON.stringify(path)}`),
    );
    const leaves = QR_TYPES.flatMap(type =>
      stringLeaves(QR_PAYLOAD_SCHEMAS[type]).map(path => `${type}:${JSON.stringify(path)}`),
    );
    expect(leaves.length).toBeGreaterThan(20);
    expect(leaves.filter(leaf => !listed.has(leaf))).toEqual([]);
  });

  it('refuses an unpaired surrogate in every string of a payload, each at its own field', () => {
    // The rule is the payload's own, not a length-cap helper's, so every
    // string is checked and each refusal names its own field
    const result = VcardPayloadSchema.safeParse({
      firstName: 'A',
      phones: [{ number: '+1 555', type: 'work' }],
      address: { city: `K${HIGH_SURROGATE}`, country: `M${LOW_SURROGATE}` },
    });
    expect(result.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ['address', 'city'], message: QR_TEXT_MALFORMED_MESSAGE }),
        expect.objectContaining({
          path: ['address', 'country'],
          message: QR_TEXT_MALFORMED_MESSAGE,
        }),
      ]),
    );
    // One issue per string, never two for one field
    const once = TextPayloadSchema.safeParse({ text: `a${HIGH_SURROGATE}` });
    expect(once.error?.issues).toEqual([
      expect.objectContaining({ path: ['text'], message: QR_TEXT_MALFORMED_MESSAGE }),
    ]);
  });

  it('refuses a control character in every contact-card text field, read from the schema', () => {
    for (const path of stringLeaves(VcardPayloadSchema)) {
      const [first] = path;
      if (first === 'url') continue; // the website has its own rule
      const card: Record<string, unknown> =
        first === 'name' || first === 'phone' ? { name: 'A' } : { firstName: 'A' };
      if (first === 'phones') card['phones'] = [{ number: '+1\u00075', type: 'work' }];
      else if (first === 'address') card['address'] = { [String(path[1])]: 'x\u0007y' };
      else card[String(first)] = 'B\u0007C';
      const result = VcardPayloadSchema.safeParse(card);
      expect(result.error?.issues.map(issue => issue.path)).toContainEqual(path);
      // A stored card holding one still reads
      expect({ path, stored: STORED_QR_PAYLOAD_SCHEMAS.vcard.safeParse(card).success }).toEqual({
        path,
        stored: true,
      });
    }
  });

  it('builds the address from VCARD_ADDRESS_PARTS, in that order', () => {
    expect(Object.keys(VcardPayloadSchema.shape.address.unwrap().shape)).toEqual([
      ...VCARD_ADDRESS_PARTS,
    ]);
  });
});

describe('the stored reader keeps the fields the schemas define', () => {
  it('takes the phone and address fields from the contact-card schema', () => {
    expect(VCARD_PHONE_FIELDS).toEqual(
      Object.keys(VcardPayloadSchema.shape.phones.unwrap().element.shape),
    );
    expect(VCARD_PHONE_FIELDS).toEqual(['number', 'type']);
    expect(VCARD_ADDRESS_FIELDS).toEqual([...VCARD_ADDRESS_PARTS]);
  });

  it('keeps every top-level field the record schema defines', () => {
    const record = parseStoredQR({
      id: 'linked',
      domain: 'example.com',
      type: 'url',
      description: 'd',
      tags: ['t'],
      payload: { url: 'https://example.com/x' },
      design: QRDesignSchema.parse({}),
      linkedRoute: { domain: 'example.com', path: '/x' },
      createdAt: 1,
      updatedAt: 2,
      createdBy: 'test',
      unknownField: 'dropped',
    });
    assert(record !== null);
    const fields = Object.keys(QRCodeSchema.shape);
    expect(new Set(Object.keys(record))).toEqual(new Set(fields));
    expect(Object.keys(record)).toHaveLength(fields.length);
  });
});

describe('plain text payload line breaks (v1.47.0)', () => {
  it('a multi-line text is accepted and encoded exactly as typed', () => {
    const text = 'Line one\nLine two\r\nLine three\n\n  indented';
    const parsed = TextPayloadSchema.safeParse({ text });
    assert(parsed.success);
    expect(serializePayload('text', parsed.data)).toBe(text);
  });
});

describe('hidden text-direction characters in a contact card', () => {
  const RLO = '\u202e';

  it('are refused in every text field on write, on that field, and still read when stored', () => {
    const leaves = stringLeaves(VcardPayloadSchema);
    expect(leaves).toContainEqual(['url']);
    for (const path of leaves) {
      const [first] = path;
      const card: Record<string, unknown> =
        first === 'name' || first === 'phone' ? { name: 'A' } : { firstName: 'A' };
      if (first === 'phones') card['phones'] = [{ number: `+1${RLO}555`, type: 'work' }];
      else if (first === 'address') card['address'] = { [String(path[1])]: `x${RLO}y` };
      else card[String(first)] = `b${RLO}c`;
      const result = VcardPayloadSchema.safeParse(card);
      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path, message: QR_VCARD_BIDI_MESSAGE }),
      ]);
      expect(qrIssueMessage(result.error!.issues[0]!)).toBe(
        `${QR_VCARD_BIDI_MESSAGE} (field: ${path.join('.')})`,
      );
      expect(STORED_QR_PAYLOAD_SCHEMAS.vcard.safeParse(card).success).toBe(true);
    }
  });

  it('are encoded as before for a stored card', () => {
    expect(serializeVcard({ firstName: `A${RLO}B` })).toContain(`FN:A${RLO}B`);
  });

  it('stay accepted outside contact cards', () => {
    expect(TextPayloadSchema.safeParse({ text: `A${RLO}B` }).success).toBe(true);
  });
});

describe('a contact card website is a web address', () => {
  const web = [
    'https://example.com',
    'HTTP://example.com/a?b=c#d',
    ' https://example.com ',
    'example.com',
    'www.example.com/team',
    '//example.com',
    'example.com:8443',
    'example.com:8443/a:b',
    '192.0.2.1:8080',
    'example.com/go?to=mailto:a@example.com',
    'münchen.example:443/x',
    '例え.jp/会社',
    'example.com/our team',
    'example.com?ref=card#top',
    'localhost',
    '',
    '  ',
  ];
  const other = [
    'javascript:alert(1)',
    'javascript://example.com/%0aalert(1)',
    ' JavaScript:alert(1)',
    'data:text/html,x',
    'mailto:person@example.com',
    'tel:+15550100',
    'tel:12345',
    'ftp://example.com',
    'file:///etc/hosts',
    'intent://scan/#Intent;end',
    'com.example.app:open',
    'com.example.app:123456',
    // No `//`: encoded as https://https:example.com, which opens nothing
    'https:example.com',
    'https:/example.com',
    // No host, or not one a phone could open
    'https://',
    'https:///example.com',
    '//',
    '/path',
    '///example.com',
    '?ref=card',
    'javascript :alert(1)',
    'example com',
    'example.com:99999',
    'https://example.com:99999',
    'https://%',
  ];

  it.each(web)('accepts %j, encoded as http or https', url => {
    expect(isVcardWebsite(url)).toBe(true);
    expect(VcardPayloadSchema.safeParse({ firstName: 'A', url }).success).toBe(true);
    const line = serializeVcard({ firstName: 'A', url }).match(/^URL:(.*)$/m)?.[1];
    expect(line ?? '').toMatch(url.trim() === '' ? /^$/ : /^https?:\/\/[^/]/i);
  });

  it.each(other)('refuses %j on write, on the website, and still reads it when stored', url => {
    const result = VcardPayloadSchema.safeParse({ firstName: 'A', url });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ['url'], message: QR_VCARD_WEBSITE_MESSAGE }),
    ]);
    expect(STORED_QR_PAYLOAD_SCHEMAS.vcard.safeParse({ firstName: 'A', url }).success).toBe(true);
  });

  it('keeps any scheme for a URL code', () => {
    expect(UrlPayloadSchema.safeParse({ url: 'mailto:person@example.com' }).success).toBe(true);
  });
});
