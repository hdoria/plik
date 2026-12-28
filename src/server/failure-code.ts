// The code of what failed, for the server's log. Of an error the log says only
// its kind and this: its own words can carry an address, a credential or what
// somebody wrote.
import { codeOf } from "../core/postgres/installation";

// Why a certificate isn't accepted, in the names Node has for it
// (X509Pointer::ErrorCode and checkServerIdentity, in its source) that are too
// long for `codeOf`, but for those of the lists of revoked ones, which this
// server doesn't read. Each by its name: a key can be as long as these, in the
// same letters, so a higher limit would let one through.
const CERTIFICATE: ReadonlySet<string> = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERR_TLS_CERT_ALTNAME_FORMAT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

// TLS that didn't start, such as `https` at a port that speaks only `http`. Node
// writes ERR_SSL_ and a reason from OpenSSL's own table, never the other side's
// words. The table has hundreds, and changes with the version: "wrong version
// number", "ssl/tls alert handshake failure".
const TLS = /^ERR_SSL_(?:SSL\/TLS_)?[A-Z0-9_]{1,40}$/u;

const isLongCode = (code: unknown): code is string =>
  typeof code === "string" && (CERTIFICATE.has(code) || TLS.test(code));

export function failureCode(error: unknown): string | undefined {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  return codeOf(error) ?? (isLongCode(code) ? code : undefined);
}
