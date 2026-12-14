import origin from "./origin.json" with { type: "json" };

export const programId = "HeDayQVgn2JVE6abC2JWBjMB2R82gUYG2iwBu3xHVr1m";
export { origin };
export const rpId = new URL(origin).hostname;
export const port = Number(new URL(origin).port);
export const rpcPort = 17899;
export const rpcUrl = `http://127.0.0.1:${rpcPort}`;
