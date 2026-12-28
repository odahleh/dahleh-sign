# Dahleh-Sign

Document signing for teams that work over WhatsApp. Upload a PDF, mark where each person signs, and
send every signer a personal link by WhatsApp, SMS, email or any other channel. Signers read and sign
on their phone in English, Hebrew or Arabic. The finished PDF carries a signature certificate and a
digital seal.

The organisation name that signers see is set at first run.

## What it does

- **Send by link.** Each signer gets a personal signing link with a ready-made WhatsApp button
  (`wa.me`, no WhatsApp Business account needed), plus copy-link, SMS and email. Email is optional.
- **Three languages.** Invitation messages, the signing page, emails and the signature certificate in
  English, Hebrew and Arabic, chosen per signer, with right-to-left layout and correct mixed-direction
  text inside the PDF.
- **Templates and fields.** Signature, initials, name, text, date, ID number, phone, checkbox,
  dropdown and photo fields; several signers per document; signing in any order or one after another.
- **Public links.** One link that anyone can open to sign their own copy (consent forms, waivers).
- **Identity checks.** Personal link, access code, one-time code by email, 9-digit ID number with
  check-digit validation.
- **Evidence.** Consent, timestamps, IP address, device, a per-signer device-key signature over the
  document hash, a full event log, and a PAdES-style digital seal on the final file. Anyone can check
  a file on the public verification page.
- **Operations.** Expiry dates, decline, void, reminders, activity timeline, team users, webhooks.
- **For software and AI agents.** REST API, an MCP server, OpenAPI document and `llms.txt`.

## Run it locally

Needs Node 22.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173 and create the first account. Without `DATABASE_URL` the app keeps its data
in an embedded Postgres under `./data`.

## Configuration

| Variable | Purpose |
| --- | --- |
| `BASE_URL` | Public https address. Signing links and QR codes use it. |
| `APP_SECRET` | Long random string that encrypts the seal key and mail password in the database. Generate once with `openssl rand -hex 32` and never change it. |
| `DATABASE_URL` | Postgres connection string. Empty means the embedded database under `DATA_DIR`. |
| `DATABASE_SSL` | `true` when the database requires TLS, `no-verify` for a self-signed certificate. |
| `SMTP_URL`, `SMTP_FROM` | Optional outgoing mail, e.g. `smtps://user:pass@smtp.example.com:465`. Can also be set in the app under Settings > Email. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional Google sign-in for staff accounts. See below. |
| `TRUST_PROXY` | Number of reverse proxies in front of the app. Defaults to 1 in production. |
| `MAX_UPLOAD_MB` | Largest upload. Default 25. |
| `PORT`, `DATA_DIR` | Listening port (default 3000) and embedded-database folder. |

Documents and signed files are stored in the database, so the app itself is stateless: back up the
database and keep `APP_SECRET`, and you have everything.

## Deploy

The app is one container plus one Postgres database. Serve it over HTTPS in production: browsers only allow the
device-key signature on a secure page. Railway, Render and the compose file below all take care of that.

### Railway

1. Push this repository to GitHub.
2. In Railway choose **New Project > Deploy from GitHub repo** and select the repository. Railway
   builds the `Dockerfile`; `railway.json` sets the health check and restart policy.
3. In the same project choose **Create > Database > PostgreSQL**.
4. Open the app service, go to **Variables**, and add:
   - `DATABASE_URL` with the value `${{Postgres.DATABASE_URL}}`. The word before the dot must be the
     exact name of the database service as shown in the project (`Postgres` by default); with any
     other name the value resolves to nothing and the app will not start.
   - `APP_SECRET` with a long random string (`openssl rand -hex 32`)
5. Under **Settings > Networking** choose **Generate Domain**. You get a free address ending in
   `.up.railway.app` with HTTPS, and signing links use it automatically.
6. Open that address and create the first account.

To use your own domain later (for example `sign.yourfirm.com`), add it under **Settings > Networking >
Custom Domain**, create the DNS record Railway shows you at your domain registrar, and set the
`BASE_URL` variable to the new address so signing links use it.

Pick a European region under **Settings > Deploy** for both the app and the database, and turn on
database backups if your plan offers them: every signed document lives in the database.

### Render

`render.yaml` is a blueprint for the same setup on Render: choose **New > Blueprint**, select the
repository, and it creates the web service and a Postgres database in Frankfurt and generates
`APP_SECRET`.

### Any server with Docker

```bash
cp .env.example .env
```

Fill in `DOMAIN`, `BASE_URL`, `APP_SECRET` and `POSTGRES_PASSWORD`, point the domain's DNS at the
server, then:

```bash
docker compose up -d
```

Caddy obtains the HTTPS certificate automatically.

### Elsewhere

The `Dockerfile` runs on Fly.io, Google Cloud Run and similar platforms unchanged: give it
`DATABASE_URL`, `APP_SECRET` and `BASE_URL`, and use `/healthz` as the health check.

### Email

Any SMTP provider works (Amazon SES, Brevo, Mailgun, Postmark, Google Workspace and others). Enter
the server details under **Settings > Email** and use the test button there, or set `SMTP_URL` and
`SMTP_FROM`. With email configured the app can send invitations, one-time codes, and the signed PDF to
every party when a document completes. For good deliverability, send from a domain with SPF and DKIM
records set up at your mail provider.

### Sign in with Google

Optional. Staff can sign in with their Google account instead of a password.

1. In the [Google Cloud Console](https://console.cloud.google.com/) create or pick a project, then
   open **APIs & Services > OAuth consent screen** and fill in the app name and your email. Choose
   **External** unless everyone is in one Google Workspace, and publish the app (or add your team as
   test users). Only the basic scopes are used (email, profile, openid), so no Google review is needed.
2. Open **APIs & Services > Credentials > Create credentials > OAuth client ID**, type
   **Web application**, and add this under **Authorized redirect URIs**:
   `https://YOUR-DOMAIN/api/auth/google/callback`
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server to the values Google shows, and
   redeploy. A **Continue with Google** button appears on the sign-in page.

If Google asks for a privacy policy link, use `https://YOUR-DOMAIN/privacy` (see below).

Who can sign in: only people who already have an account, matched by their Google email address.
Add colleagues under **Settings > Team**; with Google sign-in on, their password can be left empty.
The one exception is a brand-new installation, where the first account can be created with Google.
If you change the site's address later, add the new redirect address in the Google console too.

### Privacy policy page

Every installation has a public privacy policy at `/privacy`, in English, Hebrew and Arabic, linked
from the sign-in and signing pages. It describes what the software actually collects. Under
**Settings > General > Privacy policy** you can add a contact email and, if you prefer, replace the
built-in text with your own. The built-in text is a starting point, not legal advice.

## Connect an AI agent

**Claude (and other apps with connectors):** no key needed. In Claude open **Customize >
Connectors**, add a custom connector with the address `https://YOUR-DOMAIN/mcp`, and press Connect.
You are sent to your site to sign in and press **Allow**; Claude then acts as your account. The
connection is listed under **Settings > API & agents**, where you can disconnect it. This is the MCP
authorization flow (OAuth 2.1 with PKCE and dynamic client registration), so the site must be on
https. Claude Code: `claude mcp add --transport http dahleh-sign https://YOUR-DOMAIN/mcp`, then
`/mcp` to sign in.

**Claude plugin:** the `claude-plugin/` folder is a ready plugin that bundles this connector with
instructions that teach Claude how to send documents for signature. Change the address in
`claude-plugin/.mcp.json` to your own site, zip the folder, and upload it in Claude under
**Customize > Plugins**. The plugin folder alone is MIT-licensed; that licence does not
extend to the rest of this repository.

**With a key instead:** create a key under **Settings > API & agents**. The same page shows these
commands with your address and key filled in.

**MCP** (Claude Code shown; any MCP client that supports HTTP works):

```bash
claude mcp add --transport http dahleh-sign https://YOUR-DOMAIN/mcp --header "Authorization: Bearer ds_YOUR_KEY"
```

For apps that cannot send headers (for example a custom connector that only takes a URL), use
`https://YOUR-DOMAIN/mcp/ds_YOUR_KEY` and treat the whole address as a secret.

Tools: `send_document_for_signature`, `get_document`, `list_documents`, `list_templates`,
`void_document`. One call to `send_document_for_signature` takes a document (base64 PDF/image, plain
text, or a template id) and the signers, and returns for each signer the signing link, a WhatsApp
link and the localized message.

**REST:**

```bash
curl -X POST https://YOUR-DOMAIN/api/v1/documents \
  -H "Authorization: Bearer ds_YOUR_KEY" \
  -F file=@contract.pdf \
  -F 'payload={"signers":[{"name":"Ahmad Mansour","phone":"054-1234567","locale":"ar"}]}'
```

Fields can be placed by anchor text, so an agent does not need coordinates:

```json
{
  "text": "# Service agreement\n\nThe parties agree to the terms.\n\nClient signature:",
  "signers": [{ "name": "Ahmad Mansour", "phone": "+972527654321", "locale": "ar" }],
  "fields": [{ "type": "signature", "signer": 0, "anchor": "Client signature:", "placement": "right" }]
}
```

Without `fields`, a signature page with a signature and date line per signer is appended.
Reference: `/llms.txt` (written for agents) and `/api/openapi.json`.

**Webhooks:** set an address under Settings > API & agents to receive a POST for created, opened,
signed, declined and completed events, signed with `X-Dahleh-Sign-Signature` (HMAC-SHA256 of the body).

## Legal basis

General information, not legal advice.

The system is built around the Electronic Signature Law, 5761-2001, which describes three levels:

1. **Electronic signature.** Since the 2018 amendment it can satisfy a signature requirement in most
   agreements, provided it is reliable enough for its purpose. Every document signed here is at least
   this, and the attached certificate is the evidence of who signed, how they were identified, their
   explicit consent, and when and from where they signed.
2. **Secure electronic signature.** The law asks for a signature that is unique to the signer,
   identifies them, is created by means under their sole control, and reveals later changes. The
   system records the matching properties: a key generated on the signer's device signs the document
   hash, identity checks tie the signature to the person, and the final PDF is sealed. Whether that
   meets the legal definition in a given dispute is for a court to decide. Use the access code,
   emailed code and ID number options for documents that matter.
3. **Certified electronic signature.** Requires a personal certificate from a certification authority
   registered with the Ministry of Justice, normally on a smart card or token. Some court and
   government filings demand it. **This system does not provide it** and no software can on its own.

Some documents have their own formal requirements (wills, certain real-estate and court documents).
Ask a lawyer when in doubt.

The seal certificate is created by the system on first use. Under **Settings > Legal & seal** you can
upload your organisation's own certificate (PKCS#12) so PDF readers show your organisation as the
sealer.

## Not included

- Sending through the WhatsApp Business API or an SMS gateway (links open the sender's own WhatsApp
  or SMS app with the message filled in).
- Bulk send from a spreadsheet, automatic scheduled reminders, payment collection.
- Trusted timestamps (RFC 3161) and long-term validation data in the seal.
- File storage outside the database (S3 and similar).

## Development

```bash
npm test
```

Runs the API, PDF, agent, MCP and translation tests against an in-memory database. To run them against
real Postgres, set `DATABASE_URL` to an empty database and `TEST_REAL_DB=1`.

```bash
npm run build && npm run e2e
```

Drives a real browser through setup, sending, signing on a phone-sized screen in Hebrew and Arabic,
and verification. Needs Playwright with Chromium installed separately.

Layout: `server/` (Express API, PDF rendering and sealing, agent endpoints), `src/` (React client),
`shared/` (types, validation and translations used by both), `test/`.
