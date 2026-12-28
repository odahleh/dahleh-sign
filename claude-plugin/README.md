# Dahleh-Sign plugin for Claude

Lets Claude send documents for electronic signature through your Dahleh-Sign site and tell you who
has signed. It contains two things:

- a **connector** to the Dahleh-Sign site, so Claude can create signing links, check status and
  fetch signed PDFs on your behalf;
- a **skill** that teaches Claude how to do this well: which details to ask for, how to choose the
  signer's language (English, Hebrew or Arabic), and what to hand back to you.

## Using it

1. Add the plugin in Claude under Customize > Plugins.
2. The first time Claude uses it, you are asked to connect Dahleh-Sign. Sign in with your
   Dahleh-Sign account and press Allow. No key or password is given to Claude.
3. Ask, for example: "Send this lease to Ahmad Mansour for signature, in Arabic, his number is
   054-1234567."

You can disconnect Claude at any time in Dahleh-Sign under Settings > API & agents.

## What Claude can do once connected

| Tool | What it does | Changes anything? |
| --- | --- | --- |
| `send_document_for_signature` | Creates a signing request and returns a personal link, a WhatsApp link and an invitation message per signer | Yes |
| `get_document` | Shows the status of a document and of each signer, and a download link for the signed PDF | No |
| `list_documents` | Lists recent signing requests | No |
| `list_templates` | Lists saved templates | No |
| `void_document` | Cancels a document that is still waiting for signatures | Yes |

## Sign-in and data

- Claude connects with OAuth 2.1 (PKCE). You approve the connection on the Dahleh-Sign site while
  signed in to your own account; Claude never sees your password.
- Claude acts as the account that approved it and can reach only what that account can: its
  documents, templates and signing status.
- Documents you ask Claude to send are uploaded to the Dahleh-Sign site and stored there. Nothing
  is delivered to a signer unless you ask for email delivery; otherwise Claude hands you the link.
- Access tokens last one hour and are renewed automatically. Disconnecting in Dahleh-Sign under
  Settings > API & agents ends access immediately.
- Privacy policy: https://dahleh-sign-production.up.railway.app/privacy

## Support

Questions and problems: https://github.com/odahleh/dahleh-sign/issues

## Another Dahleh-Sign site

The connector address is in `.mcp.json`. If your site lives at a different address, change the
`url` there to `https://YOUR-DOMAIN/mcp`.

## Licence

The files in this folder are released under the MIT licence (see `LICENSE`). The licence covers this
plugin only, not the Dahleh-Sign application.
