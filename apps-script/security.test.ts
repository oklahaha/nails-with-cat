/// <reference types="node" />
import { describe, expect, it, jest } from '@jest/globals';
import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createContext, runInContext } from 'vm';

function fixture() {
  const props: Record<string, string> = {
    ALLOWED_EMAILS: 'operator@example.test', GOOGLE_CLIENT_IDS: 'client-id', AUTH_GENERATION: '1',
  };
  const claims = { email: 'operator@example.test', sub: 'dummy-subject', aud: 'client-id',
    iss: 'https://accounts.google.com', email_verified: 'true', exp: Date.now() / 1000 + 3600 };
  const fetch = jest.fn(() => ({ getResponseCode: () => 200,
    getContentText: () => JSON.stringify(claims) }));
  // Set to make PropertiesService reads fail, as its quota or an outage can
  const failing = { key: (_key: string) => false, all: false };
  const unavailable = () => { throw new Error('Service unavailable: properties'); };
  const context = createContext({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key: string) => (failing.key(key) ? unavailable() : props[key] ?? null),
      setProperty: (key: string, value: string) => { props[key] = value; },
      deleteProperty: (key: string) => { delete props[key]; },
      getProperties: () => (failing.all ? unavailable() : { ...props }),
    }) },
    Utilities: { getUuid: randomUUID, DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (_algorithm: string, value: string) => createHash('sha256').update(value).digest(),
      base64EncodeWebSafe: (value: Uint8Array) => Buffer.from(value).toString('base64url') },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    UrlFetchApp: { fetch }, console,
  });
  runInContext(readFileSync(join(__dirname, 'Code.gs'), 'utf8'), context);
  // Apps Script globals are exercised through its native script interface.
  const call = (expression: string) => runInContext(expression, context);
  return { props, claims, fetch, context, call, failing };
}

/** A stored session for the operator, still good unless `fields` say otherwise. */
function session(fields: object = {}) {
  return JSON.stringify({ email: 'operator@example.test', expiresAt: Date.now() + 864e5, generation: '1', ...fields });
}

describe('server authentication and push revocation', () => {
  it('rejects the bundled legacy token and refuses login without server configuration', () => {
    const f = fixture(); f.props.API_TOKEN = 'old-shared-token';
    expect(() => f.call("checkToken_('old-shared-token')")).toThrow('Unauthorized');
    delete f.props.GOOGLE_CLIENT_IDS;
    expect(() => f.call("createSession_('dummy-id-token')")).toThrow('Unauthorized');
  });

  it.each(['aud', 'iss', 'email', 'email_verified', 'exp'] as const)('rejects invalid %s', (claim) => {
    const f = fixture();
    Object.assign(f.claims, { [claim]: claim === 'exp' ? 0 : 'invalid' });
    expect(() => f.call("createSession_('dummy-id-token')")).toThrow('Unauthorized');
  });

  it('slides a session forward on use instead of expiring it', () => {
    const f = fixture();
    f.call("var issued = createSession_('dummy-id-token').session");
    const key = Object.keys(f.props).find((k) => k.startsWith('SESSION:'))!;
    const day = 24 * 60 * 60 * 1000;
    const stale = { ...JSON.parse(f.props[key]), expiresAt: Date.now() + 10 * day };
    f.props[key] = JSON.stringify(stale);
    f.call('checkToken_(issued.token)');
    expect(JSON.parse(f.props[key]).expiresAt).toBeGreaterThan(Date.now() + 89 * day);
    f.props[key] = JSON.stringify({ ...stale, expiresAt: Date.now() - 1 });
    expect(() => f.call('checkToken_(issued.token)')).toThrow('Unauthorized');
  });

  it('issues opaque sessions and rechecks revocation on each request', () => {
    const f = fixture();
    f.call("var issued = createSession_('dummy-id-token').session");
    expect(f.call('issued.token')).toMatch(/^[a-f0-9]{64}$/);
    expect(f.call('checkToken_(issued.token).email')).toBe('operator@example.test');
    expect(Object.values(f.props).some((v) => v.includes(f.call('issued.token')))).toBe(false);
    f.props.ALLOWED_EMAILS = '';
    expect(() => f.call('checkToken_(issued.token)')).toThrow('Unauthorized');
    f.props.ALLOWED_EMAILS = 'operator@example.test'; f.props.AUTH_GENERATION = '2';
    expect(() => f.call('checkToken_(issued.token)')).toThrow('Unauthorized');
  });

  it('ignores legacy, signed-out and generation-revoked push recipients', () => {
    const f = fixture();
    f.call("var issued = createSession_('dummy-id-token').session");
    f.call("registerPushToken_({pushToken:'ExponentPushToken[dummy]'}, checkToken_(issued.token))");
    f.fetch.mockClear();
    f.call("sendChangePush_('dummy', 'dummy', {}, '')");
    expect(f.fetch).toHaveBeenCalledTimes(1);
    f.call('PropertiesService.getScriptProperties().deleteProperty(sessionKey_(issued.token))');
    f.fetch.mockClear(); f.call("sendChangePush_('dummy', 'dummy', {}, '')");
    expect(f.fetch).not.toHaveBeenCalled();
    f.props.PUSH_TOKENS = JSON.stringify({ 'ExponentPushToken[legacy]': {} });
    f.call("sendChangePush_('dummy', 'dummy', {}, '')");
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

describe('PropertiesService failures', () => {
  it('reads as an ordinary error, not Unauthorized, so the app doesn’t sign out', () => {
    const f = fixture();
    f.call("var issued = createSession_('dummy-id-token').session");
    f.failing.key = (key) => key.startsWith('SESSION:');
    expect(() => f.call('checkToken_(issued.token)')).toThrow('Service unavailable');
    // A corrupt session is no session
    f.failing.key = () => false;
    const key = Object.keys(f.props).find((k) => k.startsWith('SESSION:'))!;
    f.props[key] = '{';
    expect(() => f.call('checkToken_(issued.token)')).toThrow('Unauthorized');
  });

  it('cleans up at sign-in from one read, deleting only the sessions found stale', () => {
    const f = fixture();
    Object.assign(f.props, {
      'SESSION:live': session(),
      'SESSION:expired': session({ expiresAt: Date.now() - 1 }),
      'SESSION:revoked': session({ generation: '0' }),
      'SESSION:removed': session({ email: 'removed@example.test' }),
      'SESSION:corrupt': '{',
    });
    // A re-read of each session that failed once counted as signed out
    f.failing.key = (key) => key.startsWith('SESSION:');
    f.call("createSession_('dummy-id-token')");
    const sessions = Object.keys(f.props).filter((k) => k.startsWith('SESSION:'));
    expect(sessions).toHaveLength(2);
    expect(sessions).toContain('SESSION:live');

    // Nothing read, nothing deleted
    f.failing.all = true;
    expect(() => f.call("createSession_('dummy-id-token')")).toThrow('Service unavailable');
    expect(Object.keys(f.props).filter((k) => k.startsWith('SESSION:'))).toEqual(sessions);
  });

  it('prunes push tokens only for sessions read and found stale', () => {
    const f = fixture();
    f.call("var issued = createSession_('dummy-id-token').session; var principal = checkToken_(issued.token)");
    f.props['SESSION:expired'] = session({ expiresAt: Date.now() - 1 });
    f.props.PUSH_TOKENS = JSON.stringify({
      'ExponentPushToken[live]': { sessionKey: f.call('principal.key') },
      'ExponentPushToken[expired]': { sessionKey: 'SESSION:expired' },
      'ExponentPushToken[signedOut]': { sessionKey: 'SESSION:gone' },
      'ExponentPushToken[legacy]': {},
    });
    f.failing.key = (key) => key.startsWith('SESSION:');
    f.call("registerPushToken_({ pushToken: 'ExponentPushToken[new]' }, principal)");
    expect(Object.keys(JSON.parse(f.props.PUSH_TOKENS)).sort()).toEqual([
      'ExponentPushToken[live]',
      'ExponentPushToken[new]',
    ]);

    const before = f.props.PUSH_TOKENS;
    f.failing.all = true;
    expect(() => f.call("registerPushToken_({ pushToken: 'ExponentPushToken[other]' }, principal)")).toThrow(
      'Service unavailable'
    );
    expect(f.props.PUSH_TOKENS).toBe(before);
  });

  it('pushes to the phones judged from one read, though reading a session alone would fail', () => {
    const f = fixture();
    f.call("var issued = createSession_('dummy-id-token').session");
    f.call("registerPushToken_({ pushToken: 'ExponentPushToken[live]' }, checkToken_(issued.token))");
    f.failing.key = (key) => key.startsWith('SESSION:');
    f.fetch.mockClear();
    f.call("sendChangePush_('dummy', 'dummy', {}, '')");
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('spreadsheet write guards', () => {
  it('neutralizes formula-like service, hand/foot, complex design and status at update sinks', () => {
    const f = fixture();
    const writes: unknown[] = [];
    Object.assign(f.context, {
      openSpreadsheet_: () => ({}), readCustomers_: () => ({ byName: {}, byId: {} }),
      getSheet_: () => ({ getRange: () => ({ getValues: () => [], getDisplayValues: () => [], getFormulas: () => [[]],
        setValue: (value: unknown) => writes.push(value) }) }),
      findAppointmentRow_: () => ({ rowIndex: 2, headers: f.call('Object.values(COL)') }),
      toRows_: () => [{ values: { '預約ID': 'dummy' }, display: {} }],
      photoTab_: () => ({}),
      photoPricePlan_: () => ({ writes: [], paths: [], quotes: [] }),
      writePhotoPrices_: () => {},
      SpreadsheetApp: { flush: () => {} },
    });
    f.call(`updateAppointment_('dummy', { customerName: 'Dummy', date: '2026-11-09',
      time: '12:00', service: '=AuditOnly!A1', handOrFoot: '=AuditOnly!A1',
      complexDesign: '=AuditOnly!A1', status: '=AuditOnly!A1' })`);
    expect(writes.filter((value) => value === "'=AuditOnly!A1")).toHaveLength(4);
    expect(writes).not.toContain('=AuditOnly!A1');
  });

  it('keeps any typed text as typed (a 備注 of 1/2 is no date), and blank cells blank', () => {
    const f = fixture();
    expect(f.call("plainText_('1/2')")).toBe("'1/2");
    expect(f.call("plainText_('')")).toBe('');
  });
});

describe('newCustomerId_', () => {
  it('never gives a deleted customer\'s number to someone else', () => {
    const f = fixture();
    expect(f.call("newCustomerId_(['1', '2', '3'])")).toBe('4');
    // 4 was deleted before the next add
    expect(f.call("newCustomerId_(['1', '2', '3'])")).toBe('5');
  });

  it('skips the number of a customer deleted before any add since deploying', () => {
    const f = fixture();
    // What deleteCustomer_ does with customer 3 before removing the row
    f.call("rememberCustomerId_('3')");
    expect(f.call("newCustomerId_(['1', '2'])")).toBe('4');
  });

  it('never draws a retired number as a random ID', () => {
    const f = fixture();
    f.props.LAST_CUSTOMER_ID = '99999999';
    // The first 8 draws give '88888888' (all digits, retired), then 'ffffffff'
    f.call('var draws = 0; Math.random = function () { return draws++ < 8 ? 0.5 : 0.95; };');
    expect(f.call("newCustomerId_(['abcdef12'])")).toBe('ffffffff');
  });

  it('redraws a random ID Sheets would read as a number', () => {
    const f = fixture();
    // '183144e0' first, which Sheets would keep as 183144, then 'ffffffff'
    f.call("var draws = '183144e0'.split('').map(function (c) { return ('0123456789abcdef'.indexOf(c) + 0.5) / 16; });");
    f.call('Math.random = function () { return draws.length ? draws.shift() : 0.99; };');
    expect(f.call("newCustomerId_(['abcdef12'])")).toBe('ffffffff');
  });
});
