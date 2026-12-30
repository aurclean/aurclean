import { loadConfig } from "./config.mjs";
import { createGateway } from "./server.mjs";

let gateway;
try {
  gateway = await createGateway(loadConfig());
} catch (error) {
  console.error(`WhatsApp gateway did not start: ${error.message}`);
  process.exit(1);
}
console.log(`WhatsApp gateway listening on port ${gateway.port}`);

let closing = false;
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    console.log("Closing sessions (logins are kept)…");
    await Promise.race([gateway.close(), new Promise((resolve) => setTimeout(resolve, 20_000))]).catch(() => {});
    process.exit(0);
  });
}
