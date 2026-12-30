/** The real gateway process, with the socket replaced and waiting times shortened. */
import { loadConfig } from "../../whatsapp-gateway/src/config.mjs";
import { createGateway } from "../../whatsapp-gateway/src/server.mjs";

const gateway = await createGateway({
  ...loadConfig(),
  socketModule: new URL(`./fake-wa-socket.mjs?port=${process.env.SIM_PORT}`, import.meta.url).href,
  leaseSeconds: 6, tendMs: 1000, silentMs: 4000, pollMs: 200, sendIntervalMs: 50, reconnectBaseMs: 500, retrySeconds: [1, 1, 1],
});
console.log("listening");
process.on("SIGTERM", async () => { await gateway.close(); process.exit(0); });
