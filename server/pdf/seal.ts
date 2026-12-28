/**
 * The organisation's sealing certificate and the PAdES-style signature applied to completed documents.
 * The seal makes any later modification of the file detectable. By default a self-signed certificate
 * is generated; an organisation can upload its own PKCS#12 (for instance one issued by a certification
 * authority registered under the Electronic Signature Law).
 */
import crypto from 'node:crypto';
import forge from 'node-forge';
import { PDFDocument } from 'pdf-lib';
import { SignPdf } from '@signpdf/signpdf';
import { P12Signer } from '@signpdf/signer-p12';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import { getSealedJson, setSealedJson } from '../settings';
import { randomToken } from '../crypto';

interface StoredSeal { p12: string; passphrase: string; source: 'generated' | 'uploaded' }

export interface SealInfo {
  subject: string;
  issuer: string;
  self_signed: boolean;
  not_before: string;
  not_after: string;
  fingerprint_sha256: string;
  source: 'generated' | 'uploaded';
}

function generateP12(commonName: string, passphrase: string): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = forge.pki.privateKeyFromPem(privateKey.export({ type: 'pkcs1', format: 'pem' }) as string);
  const publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
  cert.serialNumber = '00' + crypto.randomBytes(12).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
  const attrs = [
    { name: 'commonName', value: `${commonName} Document Seal`.slice(0, 64) },
    { name: 'organizationName', value: commonName.slice(0, 64) },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(key, forge.md.sha256.create());
  const asn1 = forge.pkcs12.toPkcs12Asn1(key, [cert], passphrase, { algorithm: '3des' });
  return forge.util.encode64(forge.asn1.toDer(asn1).getBytes());
}

function readCert(p12b64: string, passphrase: string): forge.pki.Certificate {
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(p12b64)), passphrase);
  const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? [];
  const plainKeyBags = p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [];
  if (!keyBags.length && !plainKeyBags.length) throw new Error('The certificate file contains no private key');
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const certs = certBags.map((b) => b.cert).filter((c): c is forge.pki.Certificate => !!c);
  if (!certs.length) throw new Error('The certificate file contains no certificate');
  // The signer's certificate is the one that is not the issuer of another certificate in the bag.
  return certs.find((c) => !certs.some((o) => o !== c && o.issuer.hash === c.subject.hash)) ?? certs[0];
}

function describe(cert: forge.pki.Certificate, source: StoredSeal['source']): SealInfo {
  const name = (n: forge.pki.Certificate['subject']) =>
    n.attributes.map((a) => `${a.shortName ?? a.name}=${a.value}`).join(', ');
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  return {
    subject: name(cert.subject),
    issuer: name(cert.issuer),
    self_signed: cert.subject.hash === cert.issuer.hash,
    not_before: cert.validity.notBefore.toISOString(),
    not_after: cert.validity.notAfter.toISOString(),
    fingerprint_sha256: crypto.createHash('sha256').update(Buffer.from(der, 'binary')).digest('hex'),
    source,
  };
}

let pending: Promise<StoredSeal> | null = null;

async function loadSeal(orgName: string): Promise<StoredSeal> {
  const existing = await getSealedJson<StoredSeal>('seal');
  if (existing) return existing;
  // Serialise generation so two concurrent completions do not create two certificates.
  pending ??= (async () => {
    const passphrase = randomToken(18);
    const seal: StoredSeal = { p12: generateP12(orgName || 'Dahleh-Sign', passphrase), passphrase, source: 'generated' };
    await setSealedJson('seal', seal);
    return seal;
  })().finally(() => { pending = null; });
  return pending;
}

export async function getSealInfo(orgName: string): Promise<SealInfo> {
  const seal = await loadSeal(orgName);
  return describe(readCert(seal.p12, seal.passphrase), seal.source);
}

export async function uploadSeal(p12: Buffer, passphrase: string): Promise<SealInfo> {
  const b64 = p12.toString('base64');
  let cert: forge.pki.Certificate;
  try {
    cert = readCert(b64, passphrase);
  } catch (e: any) {
    throw new Error(/mac|password|pkcs#?12/i.test(String(e?.message)) ? 'Wrong password or not a PKCS#12 file' : e.message);
  }
  if (cert.validity.notAfter.getTime() < Date.now()) throw new Error('This certificate has expired');
  await setSealedJson('seal', { p12: b64, passphrase, source: 'uploaded' } satisfies StoredSeal);
  return describe(cert, 'uploaded');
}

export async function regenerateSeal(orgName: string): Promise<SealInfo> {
  const passphrase = randomToken(18);
  const seal: StoredSeal = { p12: generateP12(orgName || 'Dahleh-Sign', passphrase), passphrase, source: 'generated' };
  await setSealedJson('seal', seal);
  return describe(readCert(seal.p12, seal.passphrase), 'generated');
}

export async function sealPdf(doc: PDFDocument, o: { orgName: string; reason: string; contact?: string }): Promise<Buffer> {
  const seal = await loadSeal(o.orgName);
  pdflibAddPlaceholder({
    pdfDoc: doc,
    reason: o.reason,
    contactInfo: o.contact ?? '',
    name: o.orgName,
    location: '',
    signatureLength: 12000,
  });
  const unsigned = Buffer.from(await doc.save({ useObjectStreams: false }));
  const signer = new P12Signer(Buffer.from(seal.p12, 'base64'), { passphrase: seal.passphrase });
  return new SignPdf().sign(unsigned, signer);
}
