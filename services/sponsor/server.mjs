import { loadSponsorConfig } from "./config.mjs";
import { createEnrollmentService } from "./enrollment.mjs";
import { sponsorHttpServer } from "./http.mjs";
import { openReceipts } from "./receipts.mjs";
import { createWithdrawalService } from "./withdrawal.mjs";

process.umask(0o077);
const config = await loadSponsorConfig(process.env);
const receipts = openReceipts(config.dbPath, config.scope);
const server = sponsorHttpServer(
  createEnrollmentService(config, receipts), config.apps, createWithdrawalService(config, receipts),
);

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(config.port, "127.0.0.1", resolve);
}).catch((error) => {
  receipts.close();
  throw error;
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => receipts.close()));
}
console.log(`SolQKit ${config.cluster} sponsor listening on 127.0.0.1:${config.port}`);
