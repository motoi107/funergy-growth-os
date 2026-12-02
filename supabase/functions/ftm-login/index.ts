import { createHandler, runtimeDeps } from "./core.mjs";
// As with device-login/index.ts, only the private deployment supplies the verified mark signer and validator.
Deno.serve(createHandler(runtimeDeps((name: string) => Deno.env.get(name), null, null)));
