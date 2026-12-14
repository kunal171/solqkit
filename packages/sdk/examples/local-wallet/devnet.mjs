import { Connection, PublicKey } from "@solana/web3.js";
import { localDeployment } from "./config.mjs";

const devnetRpc = "https://api.devnet.solana.com";
const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** Loads an explicit Devnet deployment without accepting an arbitrary RPC cluster. */
export function demoDeployment(env) {
  if (!env.SOLQKIT_DEMO_CLUSTER || env.SOLQKIT_DEMO_CLUSTER === "localnet") return localDeployment;
  if (env.SOLQKIT_DEMO_CLUSTER !== "devnet") throw new Error("The wallet demo supports LocalNet and Devnet");

  const programId = env.SOLQKIT_PROGRAM_ID;
  const origin = env.SOLQKIT_ORIGIN;
  const rpId = env.SOLQKIT_RP_ID;
  if (!programId || !origin || !rpId) throw new Error("Set SOLQKIT_PROGRAM_ID, SOLQKIT_ORIGIN and SOLQKIT_RP_ID for Devnet");
  if (programId === localDeployment.programId || programId === PublicKey.default.toBase58()
    || new PublicKey(programId).toBase58() !== programId) throw new Error("Use a separate program ID for the Devnet demo");
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.hostname === "localhost"
    || !/^[a-z0-9.-]+$/.test(rpId) || (url.hostname !== rpId && !url.hostname.endsWith("." + rpId))) {
    throw new Error("Use the demo's canonical HTTPS origin and its WebAuthn RP ID");
  }
  return { cluster: "devnet", origin, rpId, programId, rpcUrl: devnetRpc, wsUrl: "wss://api.devnet.solana.com" };
}

/** Checks the cluster and program account without sending a transaction. */
export async function checkDevnet(deployment, connection = new Connection(devnetRpc, "confirmed")) {
  const [genesis, program] = await Promise.all([
    connection.getGenesisHash(),
    connection.getAccountInfo(new PublicKey(deployment.programId), "confirmed"),
  ]);
  if (genesis !== devnetGenesis) throw new Error("The configured RPC is not Solana Devnet");
  if (!program?.executable) throw new Error("Deploy this standalone SolQKit program to Devnet before opening the demo");
}
