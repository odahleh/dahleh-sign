---
name: send-for-signature
description: Send a document for electronic signature with Dahleh-Sign and follow it up. Use when the user wants someone to sign a contract, agreement, form, power of attorney or any other document, asks for a signing link or a WhatsApp message to a signer, or asks whether a document has been signed.
---

# Sending a document for signature with Dahleh-Sign

Dahleh-Sign gives every signer a personal link. The signer opens it on their phone (usually from
WhatsApp), reviews the document, signs, and receives the sealed PDF with a signature certificate.
Use the `dahleh-sign` connector tools. If they are not available, tell the user to connect
Dahleh-Sign under Customize > Connectors and sign in; do not ask them for a password or key.

## Before sending, make sure you know

1. **The document.** A PDF or image the user gave you (pass it as `file_base64`), text you drafted
   and the user approved (pass it as `text`), or a saved template (`list_templates`, then `template_id`).
2. **Each signer's name** and, if the user has them, a **phone number** or **email**. A phone number
   lets Dahleh-Sign build a WhatsApp link that opens the chat with the message already written.
3. **Each signer's language**: `en`, `he` or `ar`. The invitation message and the signing page use
   it. Ask if it is not obvious; do not guess from a name.

Ask only for what is missing. Do not ask about options the user did not raise.

## Sending

Call `send_document_for_signature` once, with all signers.

- **Where signatures go.** With no `fields`, a signature page with a signature and date line per
  signer is added at the end, which suits most documents. If the document already has signature
  lines, anchor fields to the text printed there, for example
  `{ "type": "signature", "signer": 0, "anchor": "Tenant signature:", "placement": "below" }`.
- **Order.** By default everyone can sign at once. When the user wants a sequence (for example
  client first, then the lawyer), list the signers in that order and pass
  `"signing_order": "sequential"`.
- **Identity checks**, only when the user asks for them: `"require_id": true` asks the signer for
  their 9-digit ID number; `"auth_method": "access_code"` with an `access_code` you tell the user to
  pass on separately; `"auth_method": "email_otp"` sends a one-time code to the signer's email.
- **Email.** Nothing is sent to anyone unless `send_email` is true and the signer has an email.

## After sending, give the user

- For each signer: the **signing link**, and the **WhatsApp link** when there is one. Say plainly
  that the user still has to send it, unless email delivery was requested. Never say a document
  "was sent to" someone when you only created a link.
- The ready-made invitation **message** in the signer's language, if the user wants to paste it
  somewhere themselves.
- The document id is for your own follow-up; mention it only if useful.

## Following up

- "Did they sign?" → `get_document`. Report each signer's status in plain words: not opened yet,
  opened, signed, declined. When everyone has signed, offer the download link for the sealed PDF.
- "What is still waiting?" → `list_documents` with `status: "pending"`.
- A signer lost their link → `get_document` returns fresh links for signers who have not signed.
- Cancelling → `void_document` stops the links and cannot be undone. Confirm with the user first.

## What these signatures are

Dahleh-Sign records consent, time, device and identity checks, and seals the final PDF so any later
change is detectable. That is an electronic signature (and, with the checks above, a stronger
evidence trail) under the Electronic Signature Law, 5761-2001. It is not a "certified" electronic
signature issued by a licensed certification authority, and some documents by law need a
handwritten or certified signature or a notary. If the user asks whether a specific document can be
signed this way, say that it depends on the document type and that it is their professional call.
