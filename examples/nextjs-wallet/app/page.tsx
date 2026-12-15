import { demoDeployment } from "../lib/deployment";
import { SponsoredEnrollment } from "./sponsored-enrollment";
import { WalletDemo } from "./wallet-demo";

export default function Home() {
  const deployment = demoDeployment(process.env);
  const sponsored = process.env.SOLQKIT_SPONSORED_DEMO === "true";
  const sponsorEndpoint = `${process.env.SOLQKIT_BASE_PATH || ""}/api/sponsor`;
  return (
    <>
      <header>
        <a href="https://github.com/kunal171/solqkit">SolQKit</a>
        <span>{deployment.cluster === "devnet" ? "Solana Devnet" : "Solana LocalNet"}</span>
      </header>
      <h1>Passkey wallet starter</h1>
      {sponsored ? (
        <>
          <p>Create a test wallet with a passkey and check the enrollment receipt.</p>
          <SponsoredEnrollment deployment={deployment} endpoint={sponsorEndpoint} />
        </>
      ) : (
        <>
          <p>Create a test wallet, review a token withdrawal, and approve it with your passkey.</p>
          <WalletDemo deployment={deployment} />
        </>
      )}
    </>
  );
}
