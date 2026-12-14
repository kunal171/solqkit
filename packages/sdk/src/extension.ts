import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type {
  StandardConnectFeature,
  StandardDisconnectFeature,
  StandardEventsFeature,
  StandardEventsListeners,
} from "@wallet-standard/features";
import { registerWallet } from "@wallet-standard/wallet";

/** The extension owns the connection policy. The page receives public accounts. */
export interface ExtensionConnection {
  accounts(): Promise<readonly WalletAccount[]>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onAccountsChanged(listener: () => void): void;
}

/** The exact legacy SPL transfer shown by the SolQKit wallet before signing. */
export type ExtensionWithdrawal = {
  chain: string;
  wallet: string;
  mint: string;
  source: string;
  recipient: string;
  destination: string;
  /** Positive integer in the mint's smallest units, encoded as a decimal string. */
  amount: string;
};

/** A SolQKit action, exposed separately from standard Solana signing features. */
export type SolQKitWithdrawalFeature = {
  "solqkit:withdraw": {
    version: "1.0.0";
    withdraw(input: ExtensionWithdrawal): Promise<{ signature: string }>;
  };
};

export type SolQKitExtensionWallet = Wallet & {
  readonly features: StandardConnectFeature & StandardDisconnectFeature & StandardEventsFeature
    & Partial<SolQKitWithdrawalFeature>;
};

/** Registers a wallet and its optional SolQKit withdrawal feature. */
export function registerExtensionWallet(
  metadata: Pick<Wallet, "name" | "icon" | "chains">,
  connection: ExtensionConnection,
  withdrawal?: SolQKitWithdrawalFeature["solqkit:withdraw"],
): SolQKitExtensionWallet {
  let accounts: readonly WalletAccount[] = [];
  let latestRead = Promise.resolve(accounts);
  const listeners = new Set<StandardEventsListeners["change"]>();

  function publish(next: readonly WalletAccount[]) {
    if (next.length === accounts.length && next.every((account, index) => {
      const previous = accounts[index];
      return account.address === previous.address
        && account.chains.join() === previous.chains.join()
        && account.features.join() === previous.features.join()
        && account.label === previous.label
        && account.icon === previous.icon
        && account.publicKey.length === previous.publicKey.length
        && account.publicKey.every((byte, index) => byte === previous.publicKey[index]);
    })) return;
    accounts = next;
    for (const listener of listeners) listener({ accounts });
  }

  function refresh(): Promise<readonly WalletAccount[]> {
    const read: Promise<readonly WalletAccount[]> = Promise.resolve().then(() => connection.accounts()).then(
      (current) => {
        // A newer snapshot may have started while connection was resolving.
        if (read !== latestRead) return latestRead;
        publish(current);
        return accounts;
      },
      (error: unknown) => {
        if (read !== latestRead) return latestRead;
        publish([]);
        throw error;
      },
    );
    latestRead = read;
    return read;
  }

  const wallet: SolQKitExtensionWallet = {
    ...metadata,
    version: "1.0.0",
    get accounts() { return accounts; },
    features: {
      ...(withdrawal ? { "solqkit:withdraw": withdrawal } : {}),
      "standard:connect": {
        version: "1.0.0",
        async connect({ silent } = {}) {
          if (!silent) await connection.connect();
          return { accounts: await refresh() };
        },
      },
      "standard:disconnect": {
        version: "1.0.0",
        async disconnect() {
          await connection.disconnect();
          latestRead = Promise.resolve([]);
          publish([]);
        },
      },
      "standard:events": {
        version: "1.0.0",
        on(_event, listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      },
    },
  };
  const update = () => { void refresh().catch(() => {}); };
  connection.onAccountsChanged(update);
  registerWallet(wallet);
  update();
  return wallet;
}
