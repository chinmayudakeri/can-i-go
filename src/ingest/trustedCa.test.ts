import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { describe, expect, it } from "vitest";
import { TRUSTED_CA } from "./trustedCa";

describe("TRUSTED_CA", () => {
  const extra = TRUSTED_CA.slice(tls.rootCertificates.length).map((pem) => new X509Certificate(pem));

  it("keeps Node's bundled roots", () => {
    expect(TRUSTED_CA.slice(0, tls.rootCertificates.length)).toEqual(tls.rootCertificates);
  });

  it("adds only Let's Encrypt's cross-signed Gen Y certificates, never a new root", () => {
    expect(extra.map((c) => [c.subject.match(/CN=(.*)/)?.[1], c.issuer.match(/CN=(.*)/)?.[1]])).toEqual([
      ["Root YE", "ISRG Root X2"],
      ["Root YR", "ISRG Root X1"],
    ]);
    for (const cert of extra) {
      expect(cert.subject).not.toBe(cert.issuer);
      const issuer = tls.rootCertificates.map((pem) => new X509Certificate(pem)).find((root) => root.subject === cert.issuer);
      expect(issuer, `${cert.issuer} must be a bundled root`).toBeDefined();
      expect(cert.verify(issuer!.publicKey)).toBe(true);
    }
  });
});
