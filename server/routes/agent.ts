import { Router, type Request, type Response } from 'express';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config';
import { db } from '../db';
import { sha256Hex } from '../crypto';
import { requireAuth, userForBearer, type User } from '../auth';
import { resourceMetadataUrl } from '../oauth';
import { HttpError, bad, baseUrlOf, parse } from '../http';
import { getSettings } from '../settings';
import {
  checkSignedDownload, documentFile, documentView, listDocuments, listInput, listTemplates, sendDocument, sendInput, toolSchema, tools, voidDocument,
} from '../agent';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });

// ---------- REST: /api/v1 ----------

export const v1 = Router();

// Signed links work without credentials; anything else falls through to the authenticated route.
v1.get('/documents/:id/download', async (req, res, next) => {
  if (!req.query.signature) return next();
  if (!(await checkSignedDownload(req.params.id, req.query.expires, req.query.signature))) throw new HttpError(403, 'link_expired', 'This download link is invalid or has expired');
  await sendFile(req, res);
});

v1.use(requireAuth);

async function sendFile(req: Request, res: Response) {
  const file = await documentFile(String(req.params.id), baseUrlOf(req));
  res.type('application/pdf').set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${file.name}.pdf`)}`).send(file.data);
}

v1.post('/documents', upload.single('file'), async (req, res) => {
  // JSON body, or multipart with the file in "file" and the remaining options as JSON in "payload".
  let body = req.body;
  if (req.is('multipart/form-data')) {
    try { body = req.body?.payload ? JSON.parse(req.body.payload) : {}; } catch { throw bad('invalid_json', 'The "payload" part must be JSON'); }
  }
  const input = parse(sendInput, body);
  const uploaded = req.file ? { buffer: req.file.buffer, filename: Buffer.from(req.file.originalname, 'latin1').toString('utf8') } : undefined;
  res.status(201).json(await sendDocument(input, req.user!, req, uploaded));
});

v1.get('/documents', async (req, res) => {
  const input = parse(listInput.extend({ limit: z.coerce.number().int().min(1).max(100).default(20) }), req.query);
  res.json(await listDocuments(input, baseUrlOf(req)));
});

v1.get('/documents/:id', async (req, res) => {
  res.json(await documentView(req.params.id, baseUrlOf(req)));
});

v1.get('/documents/:id/download', sendFile);

v1.post('/documents/:id/void', async (req, res) => {
  res.json(await voidDocument(req.params.id, req.user!, req));
});

v1.get('/templates', async (_req, res) => {
  res.json(await listTemplates());
});

// ---------- MCP (Streamable HTTP, stateless) ----------

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

function explain(e: any): string {
  if (e instanceof HttpError) return e.message && e.message !== e.code ? e.message : e.code;
  console.error('[mcp] tool failed', e);
  return 'Internal error';
}

async function handleRpc(msg: any, user: User, req: Request): Promise<object | null> {
  const isRequest = msg && typeof msg === 'object' && 'id' in msg && typeof msg.method === 'string';
  if (!isRequest) return null; // notifications and stray responses need no reply
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize': {
      const settings = await getSettings();
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'dahleh-sign', title: `${settings.org_name} e-signatures`, version: '1.0.0' },
        instructions:
          'Electronic signatures by shareable link. Call send_document_for_signature with a document and the signers; it returns a personal ' +
          'signing link, a WhatsApp link and an invitation message per signer (English, Hebrew or Arabic). Give those to the user or deliver ' +
          'them yourself, then call get_document to follow progress and to get the signed PDF.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: tools.map((t) => ({
          name: t.name, title: t.title, description: t.description, inputSchema: toolSchema(t.schema),
          // Connector directories expect every tool to be marked either read-only or as one that changes things,
          // so apps know when to ask the person first. Sending a document reaches people outside the account.
          annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !t.readOnly, openWorldHint: !t.readOnly },
        })),
      });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${msg.params?.name}`);
      const parsed = tool.schema.safeParse(msg.params?.arguments ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return reply({ isError: true, content: [{ type: 'text', text: `Invalid arguments: ${issue.path.join('.') || 'input'}: ${issue.message}` }] });
      }
      try {
        const result = await tool.run(parsed.data, user, req);
        return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result });
      } catch (e) {
        return reply({ isError: true, content: [{ type: 'text', text: explain(e) }] });
      }
    }
    case 'resources/list':
      return reply({ resources: [] });
    case 'resources/templates/list':
      return reply({ resourceTemplates: [] });
    case 'prompts/list':
      return reply({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export const mcp = Router();
mcp.use(express.json({ limit: '45mb' }));

/**
 * The credential travels in the Authorization header: an API key, or the access token an app received
 * when a person approved its connection. An API key may also sit in the URL for clients that cannot
 * set headers. A request without a valid credential is told where to find the sign-in description.
 */
async function mcpEndpoint(req: Request, res: Response) {
  const key = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1] ?? (req.params.key as string | undefined);
  const user = key ? await userForBearer(key) : null;
  if (!user) {
    res.status(401).set('www-authenticate', `Bearer realm="dahleh-sign", resource_metadata="${resourceMetadataUrl(baseUrlOf(req))}"`)
      .json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sign in is required. Connect through your app, or send an API key from Settings > API & agents.' } });
    return;
  }
  if (req.method !== 'POST') {
    // No server-initiated stream and no sessions: only POST is meaningful.
    res.status(405).set('allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' } });
    return;
  }
  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const messages = Array.isArray(body) ? body : [body];
  const replies = (await Promise.all(messages.map((m) => handleRpc(m, user, req)))).filter(Boolean);
  if (!replies.length) { res.status(202).end(); return; }
  res.json(Array.isArray(body) ? replies : replies[0]);
}

mcp.all('/mcp', mcpEndpoint);
mcp.all('/mcp/:key', mcpEndpoint);

// ---------- machine-readable documentation ----------

function openapi(baseUrl: string) {
  const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
  const doc = { $ref: '#/components/schemas/Document' };
  const idParam = [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }];
  return {
    openapi: '3.1.0',
    info: {
      title: 'Dahleh-Sign e-signature API',
      version: '1.0.0',
      description: 'Send documents for electronic signature by shareable link (WhatsApp, SMS, email) in English, Hebrew and Arabic. Authenticate with an API key: `Authorization: Bearer ds_...`.',
    },
    servers: [{ url: baseUrl }],
    security: [{ apiKey: [] }],
    paths: {
      '/api/v1/documents': {
        post: {
          operationId: 'sendDocumentForSignature',
          summary: 'Send a document for signature and get the signing links',
          description: tools[0].description + ' Send JSON, or multipart/form-data with the file in "file" and the other options as a JSON string in "payload".',
          requestBody: { required: true, ...json({ $ref: '#/components/schemas/SendDocument' }) },
          responses: { '201': { description: 'Created', ...json(doc) }, '400': { description: 'Invalid input' }, '422': { description: 'Anchor text not found' } },
        },
        get: {
          operationId: 'listDocuments',
          summary: 'List documents',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'completed', 'declined', 'voided', 'expired'] } },
            { name: 'search', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
          ],
          responses: { '200': { description: 'OK' } },
        },
      },
      '/api/v1/documents/{id}': {
        get: { operationId: 'getDocument', summary: 'Status, signer progress and share links', parameters: idParam, responses: { '200': { description: 'OK', ...json(doc) } } },
      },
      '/api/v1/documents/{id}/download': {
        get: { operationId: 'downloadDocument', summary: 'Download the PDF (sealed once completed)', parameters: idParam, responses: { '200': { description: 'PDF', content: { 'application/pdf': {} } } } },
      },
      '/api/v1/documents/{id}/void': {
        post: { operationId: 'voidDocument', summary: 'Cancel a pending document', parameters: idParam, responses: { '200': { description: 'OK', ...json(doc) } } },
      },
      '/api/v1/templates': {
        get: { operationId: 'listTemplates', summary: 'List saved templates', responses: { '200': { description: 'OK' } } },
      },
    },
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer' } },
      schemas: {
        SendDocument: toolSchema(sendInput),
        Document: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'completed', 'declined', 'voided', 'expired'] },
            manage_url: { type: 'string' },
            download_url: { type: 'string', description: 'Time-limited link to the PDF; needs no authentication.' },
            signers: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'sent', 'opened', 'completed', 'declined'] },
                  signing_url: { type: 'string', description: 'Personal signing link. Present while the signer has not signed.' },
                  message: { type: 'string', description: 'Invitation text in the signer language, including the link.' },
                  whatsapp_url: { type: 'string', description: 'Opens WhatsApp with the message prefilled (to the signer phone when known).' },
                  sms_url: { type: ['string', 'null'] },
                  mailto_url: { type: ['string', 'null'] },
                },
              },
            },
          },
        },
      },
    },
  };
}

function llmsTxt(baseUrl: string, org: string) {
  return `# ${org} e-signatures (Dahleh-Sign)

> Send documents for legally recognised electronic signature by shareable link. Signers open the link on their phone
> (typically from WhatsApp), review, sign and receive the sealed PDF. Messages and the signing page are available in
> English, Hebrew and Arabic.

## Connect an agent

- Claude and other apps with connectors: add ${baseUrl}/mcp as a custom connector and sign in when asked. No key is needed.
- MCP (Streamable HTTP) with a key: ${baseUrl}/mcp with header \`Authorization: Bearer <API key>\`
- MCP for clients that cannot send headers: ${baseUrl}/mcp/<API key>
- REST: ${baseUrl}/api/v1 with the same Authorization header
- OpenAPI description: ${baseUrl}/api/openapi.json
- API keys are created in the web app under Settings > API & agents.

## The one call most agents need

POST ${baseUrl}/api/v1/documents (MCP tool: send_document_for_signature)

    {
      "name": "Lease agreement",
      "file_base64": "<PDF, PNG or JPEG as base64>",
      "signers": [{ "name": "Ahmad Mansour", "phone": "054-1234567", "locale": "ar" }]
    }

Instead of file_base64 you may pass "text" (plain text, rendered to PDF) or "template_id". With curl you can upload the
file directly: -F file=@lease.pdf -F 'payload={"signers":[{"name":"Ahmad Mansour","phone":"054-1234567","locale":"ar"}]}'

The response lists, per signer: signing_url, message (ready to send, in the signer language), whatsapp_url, sms_url and
mailto_url. Nothing is sent automatically unless "send_email": true. Give the link to the user, or open whatsapp_url.

## Placing fields

- Omit "fields": a signature page (signature + date per signer) is appended. Works for any document.
- Anchor to text in the document: { "type": "signature", "signer": 0, "anchor": "Tenant signature:", "placement": "below" }
- Exact position: { "type": "signature", "signer": 0, "page": -1, "x": 0.1, "y": 0.8 } (fractions of the page, origin top-left)
- Field types: signature, initials, name, text, date, id_number (9-digit ID number, check digit validated), phone, checkbox, select, image.

## Following up

- GET ${baseUrl}/api/v1/documents/{id} (MCP: get_document): status per signer, fresh links, and download_url.
- Document status: pending, completed, declined, voided, expired. Signer status: pending, sent, opened, completed, declined.
- download_url returns the signed PDF with its signature certificate once status is "completed".
- Optional identity checks per signer: "auth_method": "access_code" (+ "access_code"), "email_otp", and "require_id": true.
`;
}

export const docs = Router();
docs.get('/api/openapi.json', (req, res) => { res.json(openapi(baseUrlOf(req))); });
docs.get('/llms.txt', async (req, res) => { res.type('text/plain; charset=utf-8').send(llmsTxt(baseUrlOf(req), (await getSettings()).org_name)); });
