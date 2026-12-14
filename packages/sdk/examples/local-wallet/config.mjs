import localOrigin from "./origin.json" with { type: "json" };

export const rpcPort = 17899;
export const port = Number(new URL(localOrigin).port);
export const localDeployment = {
  cluster: "localnet",
  origin: localOrigin,
  rpId: new URL(localOrigin).hostname,
  programId: "HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m",
  rpcUrl: `http://127.0.0.1:${rpcPort}`,
  wsUrl: `ws://127.0.0.1:${rpcPort + 1}`,
};

// The local server embeds only these public deployment settings in the bundle.
const deployment = typeof SOLQKIT_DEMO_DEPLOYMENT === "undefined" ? localDeployment : SOLQKIT_DEMO_DEPLOYMENT;
export const { cluster, origin, rpId, programId, rpcUrl, wsUrl } = deployment;
