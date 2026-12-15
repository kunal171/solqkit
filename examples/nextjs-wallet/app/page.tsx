import { demoDeployment } from "../lib/deployment";
import { WalletDemo } from "./wallet-demo";

export default function Home() {
  const deployment = demoDeployment(process.env);
  return (
    <>
      <header>
        <a href="https://github.com/kunal171/solqkit">SolQKit</a>
        <span>{deployment.cluster === "devnet" ? "Solana Devnet" : "Solana LocalNet"}</span>
      </header>
      <h1>Passkey wallet starter</h1>
      <p>Create a test wallet, review a token withdrawal, and approve it with your passkey.</p>
      <WalletDemo deployment={deployment} />
    </>
  );
}
