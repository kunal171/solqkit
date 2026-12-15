import { readFile } from "node:fs/promises";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const publicGenesisPrefixes = [devnetGenesis, "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z"];

function positiveInt(value, field, max) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error(`${field} must be an integer between 1 and ${max}.`);
  }
  return number;
}

/** Load one wallet deployment and keep app credentials and the payer server-side. */
export async function loadSponsorConfig(env) {
  const cluster = env.SOLQKIT_SPONSOR_CLUSTER ?? "localnet";
  const local = cluster === "localnet";
  if (!local && cluster !== "devnet") throw new Error("Select LocalNet or Devnet sponsorship.");
  const rpc = new URL(env.SOLQKIT_SPONSOR_RPC ?? (local ? "http://127.0.0.1:17899" : "https://api.devnet.solana.com"));
  const origin = new URL(env.SOLQKIT_SPONSOR_ORIGIN ?? "http://localhost:4173");
  if (rpc.username || rpc.password || rpc.hash ||
    (local ? rpc.protocol !== "http:" || rpc.hostname !== "127.0.0.1" : rpc.protocol !== "https:") ||
    (local ? origin.hostname !== "localhost" : origin.protocol !== "https:" || origin.hostname === "localhost") ||
    origin.origin !== (env.SOLQKIT_SPONSOR_ORIGIN ?? "http://localhost:4173")) {
    throw new Error("Use a canonical wallet origin and a compatible test-cluster RPC URL.");
  }
  const programId = new PublicKey(env.SOLQKIT_SPONSOR_PROGRAM_ID ?? "");
  if (programId.equals(PublicKey.default)) throw new Error("Set the standalone wallet program ID.");
  const rawKey = JSON.parse(await readFile(env.SOLQKIT_SPONSOR_KEYPAIR, "utf8"));
  if (!Array.isArray(rawKey) || rawKey.length !== 64 ||
    rawKey.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new Error("Sponsor keypair must be a 64-byte Solana keypair file.");
  }
  const payer = Keypair.fromSecretKey(Uint8Array.from(rawKey));
  const records = JSON.parse(await readFile(env.SOLQKIT_SPONSOR_APPS, "utf8"));
  if (!Array.isArray(records) || !records.length) throw new Error("Configure at least one sponsor app.");
  const ids = new Set();
  const apps = new Map();
  for (const { id, tokenSha256, dailyLimit } of records) {
    if (typeof id !== "string" || !/^[a-z0-9-]{1,48}$/.test(id) || ids.has(id) ||
      typeof tokenSha256 !== "string" || !/^[a-f0-9]{64}$/.test(tokenSha256) || apps.has(tokenSha256)) {
      throw new Error("App IDs and SHA-256 token hashes must be valid and unique.");
    }
    ids.add(id);
    apps.set(tokenSha256, { id, dailyLimit: positiveInt(dailyLimit, "App dailyLimit", 10000) });
  }
  const dailyLimit = positiveInt(env.SOLQKIT_SPONSOR_DAILY_LIMIT, "SOLQKIT_SPONSOR_DAILY_LIMIT", 10000);
  const port = positiveInt(env.SOLQKIT_SPONSOR_PORT ?? 4180, "SOLQKIT_SPONSOR_PORT", 65535);
  const dbPath = env.SOLQKIT_SPONSOR_DB;
  if (!dbPath || dbPath === ":memory:") throw new Error("Set a persistent sponsor database path.");
  const connection = new Connection(rpc.href, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) }),
  });
  const [genesis, program] = await Promise.all([
    connection.getGenesisHash(),
    connection.getAccountInfo(programId),
  ]);
  if ((local ? publicGenesisPrefixes.some((prefix) => genesis.startsWith(prefix)) : genesis !== devnetGenesis) ||
    !program?.executable) {
    throw new Error("The wallet program or RPC cluster does not match sponsorship configuration.");
  }
  // A receipt store belongs to one network, program, WebAuthn origin, and payer.
  const scope = JSON.stringify([genesis, programId.toBase58(), origin.origin, payer.publicKey.toBase58()]);
  return { cluster, programId, origin: origin.origin, rpId: origin.hostname, payer, connection, apps, dailyLimit, port, dbPath, scope };
}
