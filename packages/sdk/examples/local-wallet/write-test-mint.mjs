import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { getMintEncoder } from "@solana-program/token";
import { fixtureMintAuthority, referenceMint, tokenDecimals } from "./test-mint.mjs";

/** Preload a LocalNet mirror of the mint for a market review of the same address. */
export async function writeTestMint(output) {
  const data = getMintEncoder().encode({
    mintAuthority: fixtureMintAuthority().publicKey.toBase58(),
    supply: 0n,
    decimals: tokenDecimals,
    isInitialized: true,
    freezeAuthority: null,
  });
  await writeFile(output, JSON.stringify({
    pubkey: referenceMint.toBase58(),
    account: {
      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      lamports: 2_000_000,
      data: [Buffer.from(data).toString("base64"), "base64"],
      executable: false,
      rentEpoch: 0,
    },
  }), { flag: "wx" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Specify an output path for the LocalNet mint fixture");
  await writeTestMint(process.argv[2]);
}
