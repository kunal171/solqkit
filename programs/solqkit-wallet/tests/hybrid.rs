//! Runs the standalone program in LiteSVM with real P-256 and Falcon proofs.

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{instruction::Instruction, program_pack::Pack, system_program},
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use anchor_spl::token::spl_token::state::{Account as TokenState, AccountState, Mint};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use falcon_rust::falcon512;
use litesvm::LiteSVM;
use openssl::{
    bn::BigNumContext,
    ec::{EcGroup, EcKey, PointConversionForm},
    nid::Nid,
    pkey::Private,
};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_secp256r1_program::{new_secp256r1_instruction_with_signature, sign_message};
use solana_sha256_hasher::hash;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use solqkit_wallet::{wallet_seed, PasskeyApproval, Wallet, WEBAUTHN_ORIGIN, WEBAUTHN_RP_ID};

const IX_SYSVAR: Pubkey = solana_instructions_sysvar::ID;
const TOKEN: Pubkey = anchor_spl::token::ID;
const WALLET: Pubkey = solqkit_wallet::ID;

fn pda(program: &Pubkey, seeds: &[&[u8]]) -> (Pubkey, u8) {
    Pubkey::find_program_address(seeds, program)
}

fn instruction(
    program: Pubkey,
    accounts: impl ToAccountMetas,
    data: impl InstructionData,
) -> Instruction {
    Instruction::new_with_bytes(program, &data.data(), accounts.to_account_metas(None))
}

/// Keeps the wallet credential and the transaction fee payer independent.
struct Fixture {
    svm: LiteSVM,
    payer: Keypair,
    authenticator: EcKey<Private>,
    public_key: [u8; 33],
    salt: [u8; 32],
    wallet: Pubkey,
    authority: Pubkey,
    mint: Pubkey,
    wallet_token: Pubkey,
    destination: Pubkey,
}

impl Fixture {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let artifact = std::env::var_os("SOLQKIT_SBF")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../target/deploy/solqkit_wallet.so")
            });
        svm.add_program_from_file(WALLET, &artifact)
            .unwrap_or_else(|error| panic!("build {} first: {error:?}", artifact.display()));
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();
        let authenticator =
            EcKey::generate(&EcGroup::from_curve_name(Nid::X9_62_PRIME256V1).unwrap()).unwrap();
        let public_key: [u8; 33] = authenticator
            .public_key()
            .to_bytes(
                authenticator.group(),
                PointConversionForm::COMPRESSED,
                &mut BigNumContext::new().unwrap(),
            )
            .unwrap()
            .try_into()
            .unwrap();
        let salt = [37; 32];
        let wallet = pda(&WALLET, &[b"wallet", &wallet_seed(&salt, &public_key)]).0;
        let authority = pda(&WALLET, &[b"authority", wallet.as_ref()]).0;
        svm.airdrop(&authority, 2_000_000_000).unwrap();
        let mint = Pubkey::new_unique();
        let mut mint_data = vec![0; Mint::LEN];
        Mint::pack(
            Mint {
                mint_authority: Some(payer.pubkey()).into(),
                supply: 20_000_000,
                decimals: 6,
                is_initialized: true,
                freeze_authority: None.into(),
            },
            &mut mint_data,
        )
        .unwrap();
        store_account(&mut svm, mint, TOKEN, mint_data);
        let wallet_token = Pubkey::new_unique();
        let destination = Pubkey::new_unique();
        store_token(&mut svm, wallet_token, mint, authority, 20_000_000);
        store_token(&mut svm, destination, mint, payer.pubkey(), 0);
        Self {
            svm,
            payer,
            authenticator,
            public_key,
            salt,
            wallet,
            authority,
            mint,
            wallet_token,
            destination,
        }
    }

    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn submit(&mut self, instructions: &[Instruction]) {
        let result = self.run(instructions);
        assert!(result.is_ok(), "{result:#?}");
    }

    fn reject(&mut self, instructions: &[Instruction], error: &str) {
        let failure = self.run(instructions).expect_err("unexpected success");
        assert!(format!("{failure:?}").contains(error), "{failure:#?}");
    }

    fn run(
        &mut self,
        instructions: &[Instruction],
    ) -> Result<litesvm::types::TransactionMetadata, Box<litesvm::types::FailedTransactionMetadata>>
    {
        self.svm.expire_blockhash();
        let message = Message::new_with_blockhash(
            instructions,
            Some(&self.payer.pubkey()),
            &self.svm.latest_blockhash(),
        );
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[&self.payer])
            .unwrap();
        // LiteSVM bypasses the network, so explicitly check the legacy limit.
        let size = wincode::serialize(&tx).unwrap().len();
        assert!(size <= 1_232, "transaction is {size} bytes");
        self.svm.send_transaction(tx).map_err(Box::new)
    }

    /// Signs the exact byte sequence that a browser authenticator would sign.
    fn assertion(
        &self,
        nonce: u64,
        action: u8,
        payload: [u8; 32],
        origin: &str,
    ) -> (Instruction, PasskeyApproval) {
        let expires_at = self.now() + 60;
        let digest = solqkit_wallet::challenge(&self.wallet, nonce, expires_at, action, &payload);
        let client_data_json = format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"{origin}","crossOrigin":false}}"#,
            URL_SAFE_NO_PAD.encode(digest),
        )
        .into_bytes();
        let mut authenticator_data = [0; 37];
        authenticator_data[..32].copy_from_slice(hash(WEBAUTHN_RP_ID.as_bytes()).as_ref());
        authenticator_data[32] = 0x05; // UP and UV, with no assertion extensions.
        let signed = [
            authenticator_data.as_slice(),
            hash(&client_data_json).as_ref(),
        ]
        .concat();
        let signature =
            sign_message(&signed, &self.authenticator.private_key_to_der().unwrap()).unwrap();
        (
            new_secp256r1_instruction_with_signature(&signed, &signature, &self.public_key),
            PasskeyApproval {
                expires_at,
                client_data_json,
                authenticator_data,
            },
        )
    }

    fn approve(&self, nonce: u64, action: u8, payload: [u8; 32]) -> (Instruction, PasskeyApproval) {
        self.assertion(nonce, action, payload, WEBAUTHN_ORIGIN)
    }

    fn enrollment(&self, proof: PasskeyApproval) -> Instruction {
        instruction(
            WALLET,
            solqkit_wallet::accounts::InitializeWallet {
                payer: self.payer.pubkey(),
                wallet: self.wallet,
                instructions: IX_SYSVAR,
                system_program: system_program::ID,
            },
            solqkit_wallet::instruction::InitializeWallet {
                salt: self.salt,
                key: self.public_key,
                approval: proof,
            },
        )
    }

    fn manage(&self) -> solqkit_wallet::accounts::ManageWallet {
        solqkit_wallet::accounts::ManageWallet {
            wallet: self.wallet,
            instructions: IX_SYSVAR,
        }
    }

    fn withdraw(&self, source: Pubkey, amount: u64, approval: PasskeyApproval) -> Instruction {
        instruction(
            WALLET,
            solqkit_wallet::accounts::WithdrawSplTokens {
                manage: self.manage(),
                authority: self.authority,
                mint: self.mint,
                source,
                destination: self.destination,
                token_program: TOKEN,
            },
            solqkit_wallet::instruction::WithdrawSplTokens { amount, approval },
        )
    }

    fn read<T: AccountDeserialize>(&self, address: Pubkey) -> T {
        T::try_deserialize(&mut self.svm.get_account(&address).unwrap().data.as_slice()).unwrap()
    }

    fn tokens(&self, key: Pubkey) -> u64 {
        TokenState::unpack(&self.svm.get_account(&key).unwrap().data)
            .unwrap()
            .amount
    }
}

fn store_account(svm: &mut LiteSVM, key: Pubkey, owner: Pubkey, data: Vec<u8>) {
    svm.set_account(
        key,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn store_token(svm: &mut LiteSVM, key: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) {
    let mut data = vec![0; TokenState::LEN];
    TokenState::pack(
        TokenState {
            mint,
            owner,
            amount,
            state: AccountState::Initialized,
            delegate: None.into(),
            is_native: None.into(),
            delegated_amount: 0,
            close_authority: None.into(),
        },
        &mut data,
    )
    .unwrap();
    store_account(svm, key, TOKEN, data);
}

#[test]
fn passkey_enrollment_requires_the_bound_origin_and_precompile() {
    let mut f = Fixture::new();
    let seed = wallet_seed(&f.salt, &f.public_key);
    let (verify, proof) = f.assertion(0, solqkit_wallet::ENROLL, seed, "https://wrong.example");
    f.reject(&[verify, f.enrollment(proof)], "InvalidAssertion");
    let (verify, proof) = f.approve(0, solqkit_wallet::ENROLL, seed);
    let enroll = f.enrollment(proof);
    f.reject(std::slice::from_ref(&enroll), "MissingPrecompile");
    assert!(f.svm.get_account(&f.wallet).is_none());
    f.submit(&[verify, enroll]);
    assert_eq!(f.read::<Wallet>(f.wallet).nonce, 1);
}

/// Uses an independent Rust Falcon signer for the exact staged digest.
struct FalconSigner {
    wire: [u8; solqkit_wallet::FALCON_KEY_BYTES],
    secret: falcon512::SecretKey,
    address: Pubkey,
}
impl FalconSigner {
    fn new() -> Self {
        let mut seed = [0; 32];
        openssl::rand::rand_bytes(&mut seed).unwrap();
        let (secret, public) = falcon512::keygen(seed);
        let wire: [u8; solqkit_wallet::FALCON_KEY_BYTES] = public.to_bytes().try_into().unwrap();
        Self {
            wire,
            secret,
            address: pda(&WALLET, &[b"falcon-key", hash(&wire).as_ref()]).0,
        }
    }

    fn register(&self, f: &Fixture) -> Instruction {
        instruction(
            WALLET,
            solqkit_wallet::accounts::RegisterFalconKey {
                payer: f.payer.pubkey(),
                key: self.address,
                system_program: system_program::ID,
            },
            solqkit_wallet::instruction::RegisterFalconKey {
                digest: hash(&self.wire).to_bytes(),
                wire: self.wire,
            },
        )
    }

    fn stage(
        &self,
        f: &Fixture,
        nonce: u64,
        action: u8,
        payload: [u8; 32],
        expires_at: i64,
    ) -> Instruction {
        let challenge = solqkit_wallet::challenge(&f.wallet, nonce, expires_at, action, &payload);
        let message = solqkit_wallet::falcon_message(&self.address, &challenge);
        let mut signature: [u8; solqkit_wallet::FALCON_SIGNATURE_BYTES] =
            falcon512::sign(&message, &self.secret)
                .to_bytes()
                .try_into()
                .unwrap();
        // The reference serializes its compression selector in a different
        // header. The nonce and compressed payload use the same wire encoding.
        assert_eq!(signature[0], 0x59);
        signature[0] = 0x39;
        instruction(
            WALLET,
            solqkit_wallet::accounts::StageFalconApproval {
                wallet: f.wallet,
                key: self.address,
            },
            solqkit_wallet::instruction::StageFalconApproval {
                action,
                payload,
                expires_at,
                signature,
            },
        )
    }
}

/// Requests enough compute for the Falcon verifier and the staging instruction.
fn falcon_budget() -> Instruction {
    const LIMIT: u32 = 1_000_000;
    // Compute Budget SetComputeUnitLimit uses discriminator 2 and a u32 limit.
    Instruction::new_with_bytes(
        anchor_lang::prelude::pubkey!("ComputeBudget111111111111111111111111111111"),
        &[&[2][..], &LIMIT.to_le_bytes()].concat(),
        vec![],
    )
}

#[test]
fn hybrid_wallet_withdraws_only_the_exact_dual_approved_transfer() {
    let mut f = Fixture::new();
    let (verify, approval) = f.approve(
        0,
        solqkit_wallet::ENROLL,
        wallet_seed(&f.salt, &f.public_key),
    );
    f.submit(&[verify, f.enrollment(approval)]);

    let signer = FalconSigner::new();
    let unrelated = FalconSigner::new();
    f.submit(&[signer.register(&f)]);
    f.submit(&[unrelated.register(&f)]);
    let key = signer.address;
    let (verify, approval) = f.approve(1, solqkit_wallet::SELECT_FALCON, key.to_bytes());
    f.submit(&[
        verify,
        instruction(
            WALLET,
            solqkit_wallet::accounts::SelectFalconKey {
                manage: f.manage(),
                key,
            },
            solqkit_wallet::instruction::SelectFalconKey { approval },
        ),
    ]);

    let (verify, approval) = f.approve(2, solqkit_wallet::ENABLE_FALCON, key.to_bytes());
    let enable = instruction(
        WALLET,
        f.manage(),
        solqkit_wallet::instruction::EnableFalcon {
            key,
            approval: approval.clone(),
        },
    );
    f.reject(&[verify.clone(), enable.clone()], "MissingFalconApproval");
    let injected = unrelated.stage(
        &f,
        2,
        solqkit_wallet::ENABLE_FALCON,
        unrelated.address.to_bytes(),
        approval.expires_at,
    );
    f.reject(&[falcon_budget(), injected], "InvalidFalconKey");
    let proof = signer.stage(
        &f,
        2,
        solqkit_wallet::ENABLE_FALCON,
        key.to_bytes(),
        approval.expires_at,
    );
    let mut tampered = proof.clone();
    // The last 666 bytes are the signature. Modifying its header must fail.
    let sig_offset = tampered.data.len() - solqkit_wallet::FALCON_SIGNATURE_BYTES;
    tampered.data[sig_offset] ^= 1;
    f.reject(&[falcon_budget(), tampered], "InvalidFalconProof");
    let metrics = f.run(&[falcon_budget(), proof]).expect("Falcon SBF proof");
    assert!(metrics.compute_units_consumed < 1_000_000, "{metrics:?}");
    println!("Falcon stage uses {} CU", metrics.compute_units_consumed);
    f.reject(std::slice::from_ref(&enable), "MissingPrecompile");
    f.submit(&[verify, enable]);
    assert_eq!(f.read::<Wallet>(f.wallet).falcon_key, key);

    let amount = 2_000_000;
    let action = solqkit_wallet::WITHDRAW_SPL_TOKENS;
    let payload = solqkit_wallet::spl_withdrawal_payload(
        &f.wallet_token,
        &f.mint,
        &f.destination,
        &f.payer.pubkey(),
        amount,
    );
    let (verify, approval) = f.approve(3, action, payload);
    let withdrawal = f.withdraw(f.wallet_token, amount, approval.clone());
    f.reject(
        &[verify.clone(), withdrawal.clone()],
        "MissingFalconApproval",
    );

    // A valid Falcon proof for another amount cannot authorize the transfer.
    let different_payload = solqkit_wallet::spl_withdrawal_payload(
        &f.wallet_token,
        &f.mint,
        &f.destination,
        &f.payer.pubkey(),
        amount + 1,
    );
    let wrong = signer.stage(&f, 3, action, different_payload, approval.expires_at);
    f.submit(&[falcon_budget(), wrong]);
    f.reject(
        &[verify.clone(), withdrawal.clone()],
        "MissingFalconApproval",
    );

    let correct = signer.stage(&f, 3, action, payload, approval.expires_at);
    f.submit(&[falcon_budget(), correct.clone()]);
    let other_source = Pubkey::new_unique();
    store_token(&mut f.svm, other_source, f.mint, f.authority, amount);
    let swapped = f.withdraw(other_source, amount, approval);
    f.reject(&[verify.clone(), swapped], "InvalidAssertion");
    f.reject(std::slice::from_ref(&withdrawal), "MissingPrecompile");
    assert_eq!(f.read::<Wallet>(f.wallet).nonce, 3);
    assert_eq!(f.tokens(f.destination), 0);
    f.submit(&[verify.clone(), withdrawal.clone()]);
    f.reject(&[verify, withdrawal], "InvalidAssertion");
    f.reject(&[falcon_budget(), correct], "InvalidFalconProof");
    assert_eq!(f.tokens(f.destination), amount);
    assert_eq!(f.tokens(f.wallet_token), 20_000_000 - amount);
    assert_eq!(f.tokens(other_source), amount);
    assert_eq!(f.read::<Wallet>(f.wallet).nonce, 4);
}
