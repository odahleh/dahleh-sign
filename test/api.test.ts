import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { initDb, db } from '../server/db';
import { createApp } from '../server/app';
import { mailOutbox } from '../server/notify';
import { resetRateLimits } from '../server/http';
import { canonicalValues, isValidIdNumber, normalizePhone } from '../shared/util';
import { sampleContract, sampleSignature } from './fixtures';

let server: Server;
let base = '';
let cookie = '';
let apiKey = '';
const mails: any[] = [];

async function api(path: string, opts: { method?: string; body?: any; form?: FormData; headers?: Record<string, string>; raw?: boolean } = {}) {
  const headers: Record<string, string> = { 'x-dahleh-sign': '1', ...(cookie ? { cookie } : {}), ...opts.headers };
  let body: any;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers['content-type'] = 'application/json'; }
  const res = await fetch(base + path, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (opts.raw) return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()), headers: res.headers } as any;
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null } as any;
}

before(async () => {
  // TEST_REAL_DB=1 with DATABASE_URL pointing at an empty database runs the suite against real Postgres.
  await initDb({ memory: process.env.TEST_REAL_DB !== '1' });
  mailOutbox.capture = mails;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close(); });

test('utilities', () => {
  assert.equal(isValidIdNumber('123456782'), true);
  assert.equal(isValidIdNumber('123456789'), false);
  assert.equal(normalizePhone('054-123 4567'), '972541234567');
  assert.equal(normalizePhone('+1 (415) 555-0100'), '14155550100');
  assert.equal(normalizePhone('00972541234567'), '972541234567');
});

test('first-run setup, login and CSRF protection', async () => {
  assert.equal((await api('/api/bootstrap')).json.needs_setup, true);
  assert.equal((await api('/api/templates')).status, 401);
  const setup = await api('/api/setup', { body: { name: 'Site Owner', email: 'Owner@Example.com', password: 'correct horse', org_name: 'Carmel Properties', locale: 'he' } });
  assert.equal(setup.status, 200);
  assert.equal((await api('/api/setup', { body: { name: 'X', email: 'x@example.com', password: 'password1', org_name: 'X' } })).status, 409);
  const boot = (await api('/api/bootstrap')).json;
  assert.equal(boot.user.email, 'owner@example.com');
  assert.equal(boot.org_name, 'Carmel Properties');
  // A cross-site form post cannot add the custom header.
  const noHeader = await fetch(base + '/api/api-keys', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(noHeader.status, 403);
  cookie = '';
  assert.equal((await api('/api/login', { body: { email: 'owner@example.com', password: 'wrong' } })).status, 401);
  assert.equal((await api('/api/login', { body: { email: 'owner@example.com', password: 'correct horse' } })).status, 200);
});

let templateId = '';
test('template upload and field layout', async () => {
  const form = new FormData();
  form.append('file', new Blob([await sampleContract({ rotateSecondPage: true }) as BlobPart], { type: 'application/pdf' }), 'הסכם שכירות.pdf');
  const created = await api('/api/templates', { form });
  assert.equal(created.status, 201);
  assert.equal(created.json.name, 'הסכם שכירות');
  assert.equal(created.json.pages.length, 2);
  assert.ok(created.json.pages[1].width > created.json.pages[1].height, 'rotated page is stored upright');
  templateId = created.json.id;
  const fields = [
    { id: 'name', type: 'name', role: 'r1', page: 0, x: 0.25, y: 0.31, w: 0.3, h: 0.028, required: true },
    { id: 'tz', type: 'id_number', role: 'r1', page: 0, x: 0.25, y: 0.36, w: 0.3, h: 0.028, required: true },
    { id: 'ok', type: 'checkbox', role: 'r1', page: 0, x: 0.1, y: 0.41, w: 0.025, h: 0.018, required: true },
    { id: 'sig1', type: 'signature', role: 'r1', page: 1, x: 0.1, y: 0.3, w: 0.25, h: 0.1, required: true },
    { id: 'sig2', type: 'signature', role: 'r2', page: 1, x: 0.5, y: 0.3, w: 0.25, h: 0.1, required: true },
    { id: 'note', type: 'text', role: 'r2', page: 1, x: 0.5, y: 0.5, w: 0.3, h: 0.05, required: false },
  ];
  const bad = await api(`/api/templates/${templateId}`, { method: 'PUT', body: { fields } });
  assert.equal(bad.status, 400, 'fields may not point at a missing role');
  const saved = await api(`/api/templates/${templateId}`, { method: 'PUT', body: { roles: [{ id: 'r1', name: 'שוכר' }, { id: 'r2', name: 'משכיר' }], fields } });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.fields.length, 6);
  const share = await api(`/api/templates/${templateId}`, { method: 'PUT', body: { share_enabled: true } });
  assert.equal(share.status, 400, 'public link needs a single-signer template');
  const notPdf = new FormData();
  notPdf.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt');
  assert.equal((await api('/api/templates', { form: notPdf })).status, 400);
});

const sign = (slug: string, path = '', opts: any = {}) => api(`/api/sign/${slug}${path}`, opts);

test('two-party sequential signing with access code, then sealed PDF and verification', async () => {
  const created = await api('/api/submissions', {
    body: {
      template_id: templateId, signing_order: 'sequential', locale: 'he',
      signers: [
        { role_id: 'r1', name: 'דוד כהן', phone: '054-1234567', locale: 'he', auth_method: 'access_code', access_code: '4321', require_id: true },
        { role_id: 'r2', name: 'Sami Haddad', email: 'sami@example.com', locale: 'ar' },
      ],
    },
  });
  assert.equal(created.status, 201);
  const sub = created.json;
  const [s1, s2] = sub.submitters;
  assert.match(s1.share.whatsapp_url, /^https:\/\/wa\.me\/972541234567\?text=/);
  assert.match(decodeURIComponent(s1.share.whatsapp_url), /שלום דוד כהן, Carmel Properties שלח\/ה אליך את "הסכם שכירות" לחתימה/);
  assert.match(s2.share.message, /مرحبا Sami Haddad/);
  assert.match(s2.share.whatsapp_url, /^https:\/\/wa\.me\/\?text=/, 'without a phone the sender picks the chat');
  const slug1 = s1.share.link.split('/s/')[1], slug2 = s2.share.link.split('/s/')[1];

  await api(`/api/submitters/${s1.id}/sent`, { body: { channel: 'whatsapp' } });

  // Second signer must wait for the first.
  assert.equal((await sign(slug2)).json.state, 'waiting');

  // First signer: locked until the access code is entered.
  let view = (await sign(slug1)).json;
  assert.equal(view.state, 'locked');
  assert.equal(view.fields.length, 0);
  assert.equal(view.signer, null, 'no personal details before the identity check');
  assert.equal((await sign(slug1, '/document', { raw: true })).status, 403);
  const wrong = await sign(slug1, '/unlock', { body: { code: '0000' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.attempts_left, 9);
  const unlock = (await sign(slug1, '/unlock', { body: { code: '4321' } })).json.token;
  const h = { 'x-unlock': unlock };
  view = (await sign(slug1, '', { headers: h })).json;
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.fields.map((f: any) => f.id), ['name', 'tz', 'ok', 'sig1']);
  const pdf = await sign(slug1, '/document', { raw: true, headers: h });
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');

  const sig = await sampleSignature();
  const values = { name: 'דוד כהן', tz: '123456782', ok: true, sig1: sig };
  const invalid = await sign(slug1, '/complete', { headers: h, body: { values: { ...values, tz: '111111111' }, consent: true, id_number: '123456782' } });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.json.fields.tz, 'err.id_number');
  assert.equal((await sign(slug1, '/complete', { headers: h, body: { values, consent: false, id_number: '123456782' } })).status, 400, 'consent is mandatory');
  assert.equal((await sign(slug1, '/complete', { headers: h, body: { values, consent: true, id_number: '12345' } })).status, 422);

  // Device signature: a key pair created on the signer's device signs the document and value hashes.
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const payload = JSON.stringify({
    v: 1, submitter_id: view.signer.id, document_sha256: view.document.sha256,
    values_sha256: crypto.createHash('sha256').update(canonicalValues(values)).digest('hex'), signed_at: new Date().toISOString(),
  });
  const device = {
    alg: 'ECDSA-P256-SHA256', public_key: await crypto.subtle.exportKey('jwk', keys.publicKey), payload,
    signature: Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, Buffer.from(payload))).toString('base64'),
  };
  const tampered = await sign(slug1, '/complete', { headers: h, body: { values: { ...values, name: 'Someone Else' }, consent: true, id_number: '123456782', device_signature: device } });
  assert.equal(tampered.json.error, 'invalid_device_signature', 'signature does not cover changed values');
  const done1 = await sign(slug1, '/complete', { headers: h, body: { values, consent: true, id_number: '123456782', device_signature: device } });
  assert.equal(done1.status, 200);
  assert.equal(done1.json.submission_completed, false);
  assert.equal((await sign(slug1, '/complete', { headers: h, body: { values, consent: true, id_number: '123456782' } })).status, 409, 'cannot sign twice');

  // The second signer was emailed automatically when their turn came.
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(mails.some((m) => m.to === 'sami@example.com' && m.locale === 'ar' && m.button.url.endsWith(slug2)));

  view = (await sign(slug2)).json;
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.fields.map((f: any) => f.id), ['sig2', 'note']);
  const done2 = await sign(slug2, '/complete', { body: { values: { sig2: sig, note: 'تمت الموافقة' }, consent: true } });
  assert.equal(done2.json.submission_completed, true);

  const detail = (await api(`/api/submissions/${sub.id}`)).json;
  assert.equal(detail.status, 'completed');
  assert.ok(detail.final_sha256);
  for (const type of ['created', 'sent', 'failed_code', 'verified', 'opened', 'completed', 'sealed']) assert.ok(detail.events.some((e: any) => e.type === type), `event ${type}`);

  const final = await api(`/api/submissions/${sub.id}/download`, { raw: true });
  const hash = crypto.createHash('sha256').update(final.buffer).digest('hex');
  assert.equal(hash, detail.final_sha256);
  assert.ok(final.buffer.includes('/ByteRange'), 'final PDF carries a digital signature');
  const signerCopy = await sign(slug2, '/download', { raw: true });
  assert.equal(crypto.createHash('sha256').update(signerCopy.buffer).digest('hex'), hash, 'signer receives the identical sealed file');

  const verified = (await api('/api/verify', { body: { sha256: hash } })).json;
  assert.equal(verified.match, true);
  assert.equal(verified.document.signers.length, 2);
  assert.notEqual(verified.document.signers[0].name, 'דוד כהן', 'names are masked on the public page');
  const changed = Buffer.from(final.buffer); changed[changed.length - 20] ^= 1;
  assert.equal((await api('/api/verify', { body: { sha256: crypto.createHash('sha256').update(changed).digest('hex') } })).json.match, false);
  assert.ok(mails.some((m) => m.attachments?.length && m.to === 'sami@example.com'), 'completed copy is emailed');
});

test('decline, void, expiry and lock-out', async () => {
  const one = [{ id: 's', type: 'signature', role: 'r1', page: 0, x: 0.1, y: 0.8, w: 0.3, h: 0.08, required: true }];
  const form = new FormData();
  form.append('file', new Blob([await sampleContract() as BlobPart], { type: 'application/pdf' }), 'nda.pdf');
  const t = (await api('/api/templates', { form })).json;
  await api(`/api/templates/${t.id}`, { method: 'PUT', body: { fields: one } });
  const make = async (signer: any = {}) => {
    const r = await api('/api/submissions', { body: { template_id: t.id, signers: [{ role_id: 'r1', name: 'Dana', locale: 'en', ...signer }] } });
    return { id: r.json.id, slug: r.json.submitters[0].share.link.split('/s/')[1] };
  };
  const a = await make();
  assert.equal((await sign(a.slug, '/decline', { body: { reason: 'Wrong address' } })).json.state, 'declined');
  assert.equal((await api(`/api/submissions/${a.id}`)).json.status, 'declined');
  assert.equal((await sign(a.slug)).json.state, 'declined');

  const b = await make();
  assert.equal((await api(`/api/submissions/${b.id}/void`, { method: 'POST' })).json.status, 'voided');
  assert.equal((await sign(b.slug)).json.state, 'voided');
  assert.equal((await sign(b.slug, '/complete', { body: { values: {}, consent: true } })).status, 409);

  const c = await make();
  await db.query("update submissions set expires_at = now() - interval '1 minute' where id=$1", [c.id]);
  assert.equal((await sign(c.slug)).json.state, 'expired');

  const d = await make({ auth_method: 'access_code', access_code: 'secret' });
  let last: any;
  for (let i = 0; i < 10; i++) last = await sign(d.slug, '/unlock', { body: { code: 'nope' } });
  assert.equal(last.status, 423);
  assert.equal((await sign(d.slug, '/unlock', { body: { code: 'secret' } })).status, 423, 'correct code is refused after lock-out');
  resetRateLimits();

  // One-time code by email.
  const e = await make({ auth_method: 'email_otp', email: 'dana@example.com', locale: 'he' });
  assert.equal((await sign(e.slug)).json.email_hint, 'd***a@e***.com');
  assert.equal((await sign(e.slug, '/otp', { method: 'POST', body: {} })).status, 200);
  const code = mails.filter((m) => m.code).at(-1).code;
  assert.match(code, /^\d{6}$/);
  const token = (await sign(e.slug, '/unlock', { body: { code } })).json.token;
  assert.equal((await sign(e.slug, '', { headers: { 'x-unlock': token } })).json.state, 'ready');
});

test('public template link: each visitor signs their own copy', async () => {
  const form = new FormData();
  form.append('file', new Blob([await sampleContract() as BlobPart], { type: 'application/pdf' }), 'waiver.pdf');
  const t = (await api('/api/templates', { form })).json;
  const saved = await api(`/api/templates/${t.id}`, { method: 'PUT', body: { share_enabled: true, fields: [{ id: 's', type: 'signature', role: 'r1', page: 0, x: 0.1, y: 0.8, w: 0.3, h: 0.08, required: true }] } });
  const slug = saved.json.share_url.split('/t/')[1];
  cookie = '';
  assert.equal((await api(`/api/share/${slug}`)).json.name, 'waiver');
  const started = await api(`/api/share/${slug}`, { body: { name: 'سارة خليل', phone: '0501234567', locale: 'ar' } });
  assert.equal(started.status, 201);
  const view = (await sign(started.json.slug)).json;
  assert.equal(view.state, 'ready');
  assert.equal(view.locale, 'ar');
  const done = await sign(started.json.slug, '/complete', { body: { values: { s: await sampleSignature() }, consent: true } });
  assert.equal(done.json.submission_completed, true);
  await api('/api/login', { body: { email: 'owner@example.com', password: 'correct horse' } });
});

test('agent API: one call from document to signing links', async () => {
  apiKey = (await api('/api/api-keys', { body: { name: 'agent' } })).json.token;
  const auth = { authorization: `Bearer ${apiKey}` };
  const saved = cookie; cookie = '';
  assert.equal((await api('/api/v1/documents')).status, 401);

  // Plain text in Hebrew; no fields, so a signature page is appended.
  const text = await api('/api/v1/documents', {
    headers: auth,
    body: { text: '# הסכם שירות\n\nהצדדים מסכימים לתנאים המפורטים במסמך זה.', signers: [{ name: 'דנה לוי', phone: '0541234567', locale: 'he' }, { name: 'Sam Lee', email: 'sam@example.com', locale: 'en' }] },
  });
  assert.equal(text.status, 201);
  assert.equal(text.json.name, 'הסכם שירות');
  assert.equal(text.json.signers.length, 2);
  assert.match(text.json.signers[0].whatsapp_url, /wa\.me\/972541234567/);
  assert.match(text.json.signers[1].message, /^Hello Sam Lee/);
  const slug = text.json.signers[0].signing_url.split('/s/')[1];
  const view = (await sign(slug)).json;
  assert.deepEqual(view.fields.map((f: any) => f.type), ['signature', 'date']);
  assert.equal(view.document.pages.length, 2);

  // PDF upload with fields anchored to text in the document (multipart, as curl would send it).
  const form = new FormData();
  form.append('file', new Blob([await sampleContract() as BlobPart], { type: 'application/pdf' }), 'lease.pdf');
  form.append('payload', JSON.stringify({
    signers: [{ name: 'Tenant T', role: 'Tenant' }, { name: 'Landlord L', role: 'Landlord' }],
    fields: [
      { type: 'signature', signer: 0, anchor: 'Tenant signature:', placement: 'below' },
      { type: 'signature', signer: 1, anchor: 'landlord SIGNATURE:', placement: 'below' },
      { type: 'date', signer: 0, anchor: 'Date:', placement: 'right' },
      { type: 'name', signer: 0, page: 1, x: 0.25, y: 0.31 },
    ],
  }));
  const anchored = await api('/api/v1/documents', { headers: auth, form });
  assert.equal(anchored.status, 201);
  assert.equal(anchored.json.name, 'lease');
  const tenant = (await sign(anchored.json.signers[0].signing_url.split('/s/')[1])).json;
  const sigField = tenant.fields.find((f: any) => f.type === 'signature');
  assert.equal(sigField.page, 1);
  assert.ok(Math.abs(sigField.x - 60 / 595.28) < 0.01 && sigField.y > (841.89 - 640) / 841.89, 'signature sits below its anchor');
  const dateField = tenant.fields.find((f: any) => f.type === 'date');
  assert.ok(dateField.x > 60 / 595.28 + 0.03, 'date sits to the right of "Date:"');

  const missing = await api('/api/v1/documents', { headers: auth, body: { text: 'Hello', signers: [{ name: 'A' }], fields: [{ type: 'signature', anchor: 'no such text' }] } });
  assert.equal(missing.status, 422);
  assert.equal(missing.json.error, 'anchor_not_found');

  // Saved template by id; signers matched to roles by name.
  const viaTemplate = await api('/api/v1/documents', { headers: auth, body: { template_id: templateId, signers: [{ name: 'L', role: 'משכיר' }, { name: 'T', role: 'שוכר' }] } });
  assert.equal(viaTemplate.status, 201);
  assert.deepEqual(viaTemplate.json.signers.map((s: any) => [s.name, s.role]), [['T', 'שוכר'], ['L', 'משכיר']]);

  // Status and the unauthenticated, time-limited download link.
  const status = (await api(`/api/v1/documents/${text.json.id}`, { headers: auth })).json;
  assert.equal(status.status, 'pending');
  assert.equal(status.signers[0].status, 'opened');
  const dl = await fetch(status.download_url);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.equal((await fetch(status.download_url.replace(/signature=.{6}/, 'signature=000000'))).status, 403);
  assert.equal((await api(`/api/v1/documents/${text.json.id}/void`, { method: 'POST', headers: auth })).json.status, 'voided');

  const spec = (await api('/api/openapi.json')).json;
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.components.schemas.SendDocument.properties.signers);
  assert.match(await (await fetch(base + '/llms.txt')).text(), /send_document_for_signature/);
  cookie = saved;
});

test('MCP endpoint works with the official client', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  assert.equal((await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);

  for (const url of [`${base}/mcp`, `${base}/mcp/${apiKey}`]) {
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), url.endsWith('/mcp') ? { requestInit: { headers: { authorization: `Bearer ${apiKey}` } } } : undefined);
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['send_document_for_signature', 'get_document', 'list_documents', 'list_templates', 'void_document']);
    assert.equal((tools[0].inputSchema as any).required.join(), 'signers');
    const sent: any = await client.callTool({
      name: 'send_document_for_signature',
      arguments: { name: 'عقد عمل', text: '# عقد عمل\n\nيوافق الطرفان على الشروط.', signers: [{ name: 'محمد', phone: '+972501112233', locale: 'ar' }] },
    });
    assert.ok(!sent.isError, JSON.stringify(sent.content));
    assert.match(sent.structuredContent.signers[0].whatsapp_url, /wa\.me\/972501112233/);
    assert.match(sent.structuredContent.signers[0].message, /مرحبا محمد/);
    const got: any = await client.callTool({ name: 'get_document', arguments: { id: sent.structuredContent.id } });
    assert.equal(JSON.parse(got.content[0].text).status, 'pending');
    const invalid: any = await client.callTool({ name: 'send_document_for_signature', arguments: { signers: [] } });
    assert.equal(invalid.isError, true);
    const listed: any = await client.callTool({ name: 'list_documents', arguments: { status: 'pending', limit: 3 } });
    assert.ok(listed.structuredContent.documents.length >= 1);
    await client.close();
  }
});

test('settings: secrets are not echoed, certificate info is available', async () => {
  const s = (await api('/api/settings', { method: 'PUT', body: { smtp: { host: 'smtp.example.com', port: 587, secure: false, user: 'u', pass: 'p4ss', from: 'sign@example.com' }, country_code: '972' } })).json;
  assert.equal(s.smtp.pass, '');
  assert.equal(s.smtp.has_pass, true);
  assert.equal(s.seal.self_signed, true);
  assert.match(s.seal.subject, /Carmel Properties Document Seal/);
  const kept = (await api('/api/settings', { method: 'PUT', body: { smtp: { host: 'smtp.example.com', port: 465, secure: true, user: 'u', from: 'sign@example.com' } } })).json;
  assert.equal(kept.smtp.has_pass, true, 'empty password keeps the stored one');
});

test('Google sign-in: only people with an account get in', async () => {
  const { config } = await import('../server/config');
  const { google } = await import('../server/google');
  const realExchange = google.exchange;
  // Each request keeps its own cookie jar so the browser round trip can be followed step by step.
  const get = (path: string, jar = '') => fetch(base + path, { redirect: 'manual', headers: jar ? { cookie: jar } : {} });
  const jarOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).join('; ');

  assert.equal((await get('/api/auth/google')).status, 404, 'off until a client id and secret are configured');
  assert.equal((await api('/api/bootstrap')).json.google_enabled, false);
  assert.equal((await api('/api/users', { body: { name: 'No Password', email: 'nopw@example.com' } })).status, 400, 'a password is required while Google sign-in is off');

  config.googleClientId = 'client-id.apps.googleusercontent.com';
  config.googleClientSecret = 'client-secret';
  try {
    assert.equal((await api('/api/bootstrap')).json.google_enabled, true);
    const start = await get('/api/auth/google');
    assert.equal(start.status, 302);
    const to = new URL(start.headers.get('location')!);
    assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(to.searchParams.get('client_id'), config.googleClientId);
    assert.equal(to.searchParams.get('redirect_uri'), `${base}/api/auth/google/callback`);
    assert.equal(to.searchParams.get('scope'), 'openid email profile');
    const state = to.searchParams.get('state')!, nonce = to.searchParams.get('nonce')!;
    const oauthJar = jarOf(start);
    assert.match(oauthJar, /^dahleh_sign_oauth=/);

    let profile = { email: 'stranger@example.com', email_verified: true, name: 'Stranger' };
    let seen: { code: string; redirectUri: string; nonce: string } | null = null;
    google.exchange = async (code, redirectUri, n) => { seen = { code, redirectUri, nonce: n }; return profile; };
    const callback = (s: string, jar: string) => get(`/api/auth/google/callback?code=abc&state=${encodeURIComponent(s)}`, jar);

    // A response that does not belong to this browser is refused before Google is even asked.
    assert.equal((await callback('forged', oauthJar)).headers.get('location'), '/?auth_error=google_failed');
    assert.equal((await callback(state, '')).headers.get('location'), '/?auth_error=google_failed');
    assert.equal(seen, null);

    // A Google address nobody added cannot get in, and no account is created for it.
    assert.equal((await callback(state, oauthJar)).headers.get('location'), '/?auth_error=google_no_account');
    assert.deepEqual(seen, { code: 'abc', redirectUri: `${base}/api/auth/google/callback`, nonce });
    assert.equal((await db.query("select count(*)::int as n from users where email='stranger@example.com'"))[0].n, 0);

    // An unverified address is refused even when an account with that address exists.
    profile = { email: 'owner@example.com', email_verified: false, name: 'Owner' };
    assert.equal((await callback(state, oauthJar)).headers.get('location'), '/?auth_error=google_unverified');

    // A team member added without a password signs in with Google and can then set a password.
    assert.equal((await api('/api/users', { body: { name: 'Lina Team', email: 'Lina@Example.com' } })).status, 201);
    assert.equal((await api('/api/login', { body: { email: 'lina@example.com', password: '' } })).status, 401, 'an empty password never works');
    profile = { email: 'lina@example.com', email_verified: true, name: 'Lina' };
    const ok = await callback(state, oauthJar);
    assert.equal(ok.headers.get('location'), '/');
    const session = jarOf(ok);
    assert.match(session, /dahleh_sign_session=/);
    const me = await (await fetch(`${base}/api/bootstrap`, { headers: { cookie: session } })).json();
    assert.equal(me.user.email, 'lina@example.com');
    assert.equal(me.user.has_password, false);
    const setPw = await fetch(`${base}/api/me`, { method: 'PUT', headers: { cookie: session, 'x-dahleh-sign': '1', 'content-type': 'application/json' }, body: JSON.stringify({ new_password: 'a-new-password' }) });
    assert.equal(setPw.status, 200);
    assert.equal((await (await fetch(`${base}/api/bootstrap`, { headers: { cookie: session } })).json()).user.has_password, true);
    const again = await fetch(`${base}/api/me`, { method: 'PUT', headers: { cookie: session, 'x-dahleh-sign': '1', 'content-type': 'application/json' }, body: JSON.stringify({ new_password: 'another-password' }) });
    assert.equal(again.status, 400, 'once a password exists, changing it needs the current one');

    // A cancelled or failed exchange ends on the login page with a message, not an error page.
    google.exchange = async () => { throw new Error('exchange refused'); };
    assert.equal((await callback(state, oauthJar)).headers.get('location'), '/?auth_error=google_failed');
  } finally {
    google.exchange = realExchange;
    config.googleClientId = ''; config.googleClientSecret = '';
  }
});

test('privacy policy: public page data and its settings', async () => {
  const anonymous = await fetch(`${base}/api/site`);
  assert.equal(anonymous.status, 200, 'readable without signing in');
  const before = await anonymous.json();
  assert.deepEqual(Object.keys(before).sort(), ['contact_email', 'default_locale', 'org_name', 'privacy_text'], 'nothing else is exposed');
  assert.equal(before.org_name, 'Carmel Properties');
  assert.equal(before.contact_email, '');

  assert.equal((await api('/api/settings', { method: 'PUT', body: { contact_email: 'not-an-email' } })).status, 400);
  const saved = (await api('/api/settings', { method: 'PUT', body: { contact_email: 'Privacy@Example.com', privacy_text: '  Our own policy.\nSecond line.  ' } })).json;
  assert.equal(saved.contact_email, 'privacy@example.com');
  const after = await (await fetch(`${base}/api/site`)).json();
  assert.equal(after.contact_email, 'privacy@example.com');
  assert.equal(after.privacy_text, 'Our own policy.\nSecond line.');

  // The page itself is served to anyone, like every other page of the app.
  const page = await fetch(`${base}/privacy`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  await api('/api/settings', { method: 'PUT', body: { privacy_text: '' } });
});

test('an app connects by sign-in (OAuth) instead of an API key', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { UnauthorizedError } = await import('@modelcontextprotocol/sdk/client/auth.js');
  const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const form = (body: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });

  // Without credentials the endpoint says where sign-in is described, and the descriptions agree with each other.
  const bare = await fetch(`${base}/mcp`, json({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.equal(bare.status, 401);
  const metaUrl = /resource_metadata="([^"]+)"/.exec(bare.headers.get('www-authenticate') ?? '')?.[1];
  assert.equal(metaUrl, `${base}/.well-known/oauth-protected-resource/mcp`);
  const resource = await (await fetch(metaUrl!)).json();
  assert.equal(resource.resource, `${base}/mcp`);
  assert.deepEqual(await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json(), resource);
  const server = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(server.issuer, resource.authorization_servers[0]);
  assert.equal(server.registration_endpoint, `${base}/register`);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  const unknown = await fetch(`${base}/.well-known/openid-configuration`);
  assert.equal(unknown.status, 404);
  assert.match(unknown.headers.get('content-type') ?? '', /json/, 'not the web app page');

  // An app may only send people back to a secure address or to their own computer.
  for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'data:text/html,x']) {
    assert.equal((await fetch(`${base}/register`, json({ redirect_uris: [bad], client_name: 'Bad' }))).status, 400, bad);
  }

  // The official client library drives discovery, registration and the PKCE exchange.
  const store: { client?: any; tokens?: any; verifier?: string; authUrl?: URL } = {};
  const authProvider: any = {
    redirectUrl: 'https://claude.ai/api/mcp/auth_callback',
    clientMetadata: { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    clientInformation: () => store.client,
    saveClientInformation: (c: any) => { store.client = c; },
    tokens: () => store.tokens,
    saveTokens: (t: any) => { store.tokens = t; },
    redirectToAuthorization: (url: URL) => { store.authUrl = url; },
    saveCodeVerifier: (v: string) => { store.verifier = v; },
    codeVerifier: () => store.verifier,
    state: () => 'state-123',
  };
  const first = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider });
  await assert.rejects(new Client({ name: 'test', version: '1' }).connect(first), UnauthorizedError);
  assert.ok(store.authUrl, 'the client was sent to the approval page');
  assert.equal(store.authUrl!.origin + store.authUrl!.pathname, `${base}/authorize`);

  // The browser lands on the approval screen, which only a signed-in person can answer.
  const landing = await fetch(store.authUrl!, { redirect: 'manual' });
  assert.equal(landing.status, 302);
  const requestId = /^\/connect\?request=([A-Za-z0-9_-]+)$/.exec(landing.headers.get('location') ?? '')?.[1];
  assert.ok(requestId, landing.headers.get('location') ?? '');
  const saved = cookie;
  cookie = '';
  assert.equal((await api(`/api/oauth/requests/${requestId}/approve`, { method: 'POST', body: {} })).status, 401, 'not signed in');
  assert.equal((await api(`/api/oauth/requests/${requestId}/approve`, { method: 'POST', body: {}, headers: { authorization: `Bearer ${apiKey}` } })).status, 403, 'a key cannot approve');
  cookie = saved;
  assert.deepEqual((await api(`/api/oauth/requests/${requestId}`)).json, { client_name: 'Claude', redirect_host: 'claude.ai', local: false });
  assert.equal((await api('/api/oauth/requests/AAAAAAAAAAAAAAAAAAAAAAAA')).status, 404);

  const approved = await api(`/api/oauth/requests/${requestId}/approve`, { method: 'POST', body: {} });
  assert.equal(approved.status, 200);
  const back = new URL(approved.json.redirect);
  assert.equal(back.origin + back.pathname, 'https://claude.ai/api/mcp/auth_callback');
  assert.equal(back.searchParams.get('state'), 'state-123');
  const code = back.searchParams.get('code')!;
  assert.equal((await api(`/api/oauth/requests/${requestId}/approve`, { method: 'POST', body: {} })).status, 404, 'an approval works once');

  // A stolen code is useless without the secret the app kept to itself.
  const stolen = await fetch(`${base}/token`, form({ grant_type: 'authorization_code', code, client_id: store.client.client_id, code_verifier: 'x'.repeat(43) }));
  assert.equal(stolen.status, 400);
  assert.equal((await stolen.json()).error, 'invalid_grant');

  await first.finishAuth(code);
  assert.match(store.tokens.access_token, /^dsa_/);
  const replay = await fetch(`${base}/token`, form({ grant_type: 'authorization_code', code, client_id: store.client.client_id, code_verifier: store.verifier! }));
  assert.equal((await replay.json()).error, 'invalid_grant', 'a code works once');

  // Connected: the app acts as the person who approved it.
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider }));
  const offered = (await client.listTools()).tools;
  assert.ok(offered.some((t) => t.name === 'send_document_for_signature'));
  for (const t of offered) {
    assert.ok(t.title && t.name.length <= 64, t.name);
    assert.ok(t.annotations?.readOnlyHint === true || t.annotations?.destructiveHint === true, `${t.name} is marked read-only or as changing things`);
    assert.notEqual(t.annotations?.readOnlyHint, t.annotations?.destructiveHint, t.name);
  }
  assert.deepEqual(offered.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort(), ['get_document', 'list_documents', 'list_templates']);
  const listed: any = await client.callTool({ name: 'list_documents', arguments: { limit: 1 } });
  assert.ok(!listed.isError, JSON.stringify(listed.content));
  await client.close();

  // Tokens are renewed with a refresh token that is replaced on each use.
  const oldAccess = store.tokens.access_token, oldRefresh = store.tokens.refresh_token;
  const renewed = await (await fetch(`${base}/token`, form({ grant_type: 'refresh_token', refresh_token: oldRefresh, client_id: store.client.client_id }))).json();
  assert.match(renewed.access_token, /^dsa_/);
  assert.notEqual(renewed.refresh_token, oldRefresh);
  assert.equal((await (await fetch(`${base}/token`, form({ grant_type: 'refresh_token', refresh_token: oldRefresh, client_id: store.client.client_id }))).json()).error, 'invalid_grant');
  const call = (token: string) => fetch(`${base}/mcp`, { ...json({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
  assert.equal((await call(renewed.access_token)).status, 200);
  assert.equal((await call(renewed.refresh_token)).status, 401, 'a refresh token is not an access credential');
  await db.query("update oauth_tokens set expires_at = now() - interval '1 minute' where token_hash=$1", [crypto.createHash('sha256').update(oldAccess).digest('hex')]);
  assert.equal((await call(oldAccess)).status, 401, 'access tokens expire');

  // The person sees the connection in Settings and can end it there.
  const connections = (await api('/api/settings')).json.connections;
  assert.equal(connections.length, 1);
  assert.equal(connections[0].client_name, 'Claude');
  assert.equal(connections[0].redirect_host, 'claude.ai');
  assert.equal((await api(`/api/oauth/connections/${connections[0].id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(renewed.access_token)).status, 401);
  assert.equal((await (await fetch(`${base}/token`, form({ grant_type: 'refresh_token', refresh_token: renewed.refresh_token, client_id: store.client.client_id }))).json()).error, 'invalid_grant');

  // Declining sends the app a clear refusal; an address the app never registered is rejected outright.
  const again = new URL(store.authUrl!);
  const second = await fetch(again, { redirect: 'manual' });
  const secondId = /request=([A-Za-z0-9_-]+)$/.exec(second.headers.get('location') ?? '')![1];
  const denied = new URL((await api(`/api/oauth/requests/${secondId}/deny`, { method: 'POST', body: {} })).json.redirect);
  assert.equal(denied.searchParams.get('error'), 'access_denied');
  assert.equal(denied.searchParams.get('code'), null);
  again.searchParams.set('redirect_uri', 'https://evil.example/cb');
  assert.equal((await fetch(again, { redirect: 'manual' })).status, 400);
  assert.equal((await api('/api/settings')).json.connections.length, 0);
});
