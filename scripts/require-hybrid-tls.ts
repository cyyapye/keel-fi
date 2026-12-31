// Load before the first connection, including in Wrangler child processes.
// Constrain the handshake itself so even request headers stay off classical TLS.
import tls from "node:tls";

tls.DEFAULT_MIN_VERSION = "TLSv1.3";
tls.DEFAULT_ECDH_CURVE = "X25519MLKEM768";
tls.createSecureContext({
  minVersion: tls.DEFAULT_MIN_VERSION,
  ecdhCurve: tls.DEFAULT_ECDH_CURVE,
});
