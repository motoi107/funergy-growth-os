import { runtimeLoader, serveHandler } from "./core.mjs";
// As with device-login/index.ts, only the private deployment supplies the verified mark signer and validator.
// Without them every sign-in answers not_ready (503).
Deno.serve(serveHandler(runtimeLoader((name: string) => Deno.env.get(name), null, null)));
