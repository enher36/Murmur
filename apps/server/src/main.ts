import { bootstrap } from "./index.js";
import { createHttpServer } from "./http/server.js";
const app = await bootstrap(undefined, ({ accounts, sources }) => {
  if (accounts.needsSetup() && !sources.list().length)
    sources.create({ kind: "asmrone", name: "ASMR.one", root: "", delivery: "proxy",
      config: { autoScrape: true, autoSubtitles: true, maxWorks: 20 } });
});
const { server, close } = createHttpServer(app);
server.listen(app.config.port, app.config.host, () => console.log("Murmur listening", server.address()));
let closing = false;
function shutdown() {
  if (!closing) {
    closing = true;
    void close().catch(() => {
      process.exitCode = 1;
    });
  }
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
