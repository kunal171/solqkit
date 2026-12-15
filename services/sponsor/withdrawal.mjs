import { PublicKey, Transaction } from "@solana/web3.js";
import { SPL_TOKEN_PROGRAM_ID, solqkitProgram, splWithdrawalInstructions, splWithdrawalPayload, WalletActions } from "solqkit";
import { readAssertion, verifyAssertion } from "./approval.mjs";
import { SponsorError } from "./errors.mjs";
import { clockTimestamp, sponsorTransactions } from "./transactions.mjs";

const associatedProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const intentFields = ["wallet", "mint", "recipient", "amount"];
const u64Max = (1n << 64n) - 1n;

function address(value) {
  if (typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) {
    try {
      const key = new PublicKey(value);
      if (key.toBase58() === value && !key.equals(PublicKey.default)) return key;
    } catch {
      // Invalid addresses get one consistent input error.
    }
  }
  throw new SponsorError(400, "Enter valid Solana addresses.");
}

function associated(owner, mint) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), SPL_TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()], associatedProgram)[0];
}

function tokenAccount(record, owner, mint) {
  const parsed = record?.data?.parsed;
  const info = parsed?.info;
  if (!record?.owner.equals(SPL_TOKEN_PROGRAM_ID) || parsed?.type !== "account" || info.state !== "initialized" ||
    info.owner !== owner.toBase58() || info.mint !== mint.toBase58()) return null;
  return info.tokenAmount;
}

function toAtoms(amount, decimals) {
  if (typeof amount !== "string" || !/^\d{1,20}(\.\d{1,255})?$/.test(amount)) {
    throw new SponsorError(400, "Enter a decimal token amount.");
  }
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > decimals) throw new SponsorError(400, "The amount has too many decimal places for this mint.");
  const atoms = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (atoms <= 0n || atoms > u64Max) throw new SponsorError(400, "Enter a positive token amount within the SPL limit.");
  return atoms;
}

/** Build a fee-only transfer between existing canonical SPL token accounts. */
export function createWithdrawalService(config, receipts) {
  const { connection, programId, payer } = config;
  const program = solqkitProgram(connection, programId);
  const transactions = sponsorTransactions(config, receipts, "withdrawal");

  async function prepare(input) {
    const wallet = address(input.wallet);
    const mint = address(input.mint);
    const recipient = address(input.recipient);
    const [authority] = PublicKey.findProgramAddressSync([Buffer.from("authority"), wallet.toBuffer()], programId);
    const source = associated(authority, mint);
    const destination = associated(recipient, mint);
    if (source.equals(destination)) throw new SponsorError(400, "Choose a recipient other than the source wallet.");
    const [walletAccount, { value: [sourceRecord, destinationRecord] }] = await Promise.all([
      connection.getAccountInfo(wallet, "confirmed"),
      connection.getMultipleParsedAccounts([source, destination], { commitment: "confirmed" }),
    ]);
    if (!walletAccount?.owner.equals(programId)) throw new SponsorError(400, "Enroll this SolQKit wallet before withdrawing.");
    const state = program.coder.accounts.decode("wallet", walletAccount.data);
    if (!state.falconKey.equals(PublicKey.default)) {
      throw new SponsorError(409, "This wallet requires Falcon approval. Use a hybrid-capable wallet to withdraw.");
    }
    const balance = tokenAccount(sourceRecord, authority, mint);
    const destinationBalance = tokenAccount(destinationRecord, recipient, mint);
    if (!balance || !destinationBalance || balance.decimals !== destinationBalance.decimals) {
      throw new SponsorError(400, "Fund the wallet and create the recipient's token account for this mint first.");
    }
    const amountAtoms = toAtoms(input.amount, balance.decimals);
    if (amountAtoms > BigInt(balance.amount)) throw new SponsorError(400, "The wallet has insufficient tokens.");
    const nonce = state.nonce.toString();
    const transfer = {
      mint: mint.toBase58(), source: source.toBase58(), destination: destination.toBase58(),
      recipient: recipient.toBase58(), amount: input.amount, amountAtoms: amountAtoms.toString(), decimals: balance.decimals,
    };
    return { wallet, authority, mint, source, destination, recipient, nonce, amountAtoms, transfer, key: Buffer.from(state.passkey) };
  }

  return {
    lookup: transactions.lookup,
    async options(input) {
      if (!input || Object.keys(input).some((field) => !intentFields.includes(field))) {
        throw new SponsorError(400, "Invalid withdrawal request.");
      }
      const [prepared, timestamp] = await Promise.all([prepare(input), clockTimestamp(connection)]);
      return {
        cluster: config.cluster, programId: programId.toBase58(), origin: config.origin, rpId: config.rpId,
        wallet: prepared.wallet.toBase58(), authority: prepared.authority.toBase58(),
        nonce: prepared.nonce, expiresAt: timestamp + 90, transfer: prepared.transfer,
      };
    },
    async submit(app, id, request) {
      const input = readAssertion(request, [...intentFields, "nonce"]);
      const previous = await transactions.retry(app, id, input.fingerprint);
      if (previous) return previous;
      let prepared;
      let timestamp;
      try {
        [prepared, timestamp] = await Promise.all([prepare(request), clockTimestamp(connection)]);
      } catch (error) {
        const concurrent = await transactions.retry(app, id, input.fingerprint);
        if (concurrent) return concurrent;
        throw error;
      }
      const { wallet, authority, mint, source, destination, recipient, amountAtoms, transfer, nonce, key } = prepared;
      if (request.nonce !== nonce) {
        const concurrent = await transactions.retry(app, id, input.fingerprint);
        if (concurrent) return concurrent;
        throw new SponsorError(409, "The wallet nonce changed. Review the withdrawal again.");
      }
      const payload = await splWithdrawalPayload(source, mint, destination, recipient, amountAtoms);
      const proof = await verifyAssertion(input, config, key, {
        program: programId, wallet, nonce: BigInt(nonce), expiresAt: BigInt(input.expiresAt),
        action: WalletActions.withdrawSplTokens, payload,
      }, timestamp);
      const { context, value: recent } = await connection.getLatestBlockhashAndContext("confirmed");
      const instructions = await splWithdrawalInstructions(program, { wallet, mint, source, destination }, amountAtoms, proof);
      // The sponsor is only the transaction fee payer. The wallet PDA signs the SPL CPI.
      const transaction = new Transaction({ feePayer: payer.publicKey, ...recent }).add(...instructions);
      return transactions.submit(app, {
        transaction, signers: [], context, recent,
        row: {
          id, fingerprint: input.fingerprint, wallet: wallet.toBase58(),
          authority: authority.toBase58(), nonce, intent: JSON.stringify(transfer),
        },
      });
    },
  };
}
