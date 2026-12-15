import { PublicKey } from "@solana/web3.js";

export const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const localProgram = "HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m";

export function demoDeployment(env: NodeJS.ProcessEnv) {
  const cluster = env.SOLQKIT_CLUSTER ?? "localnet";
  if (cluster !== "localnet" && cluster !== "devnet") {
    throw new Error("Select LocalNet or Devnet");
  }
  const origin = env.SOLQKIT_ORIGIN ?? "http://localhost:4173";
  const url = new URL(origin);
  const programId = new PublicKey(env.SOLQKIT_PROGRAM_ID ?? localProgram).toBase58();
  if (url.origin !== origin ||
    (cluster === "localnet" && url.hostname !== "localhost") ||
    (cluster === "devnet" && (url.protocol !== "https:" || url.hostname === "localhost" || programId === localProgram))) {
    throw new Error("Configure the program and the canonical WebAuthn origin for this cluster");
  }
  return {
    cluster,
    origin,
    rpId: url.hostname,
    programId,
    rpcUrl: cluster === "devnet" ? "https://api.devnet.solana.com" : "http://127.0.0.1:17899",
    wsUrl: cluster === "devnet" ? "wss://api.devnet.solana.com" : "ws://127.0.0.1:17900",
  };
}

export type DemoDeployment = ReturnType<typeof demoDeployment>;
