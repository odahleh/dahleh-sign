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

## Another Dahleh-Sign site

The connector address is in `.mcp.json`. If your site lives at a different address, change the
`url` there to `https://YOUR-DOMAIN/mcp`.

## Licence

The files in this folder are released under the MIT licence (see `LICENSE`). The licence covers this
plugin only, not the Dahleh-Sign application.
