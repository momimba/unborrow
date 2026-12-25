extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use rand::rngs::OsRng;
use soroban_sdk::{
    events::Event,
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, EnvTestConfig, Events as _, Ledger,
    },
    xdr::{
        self, SorobanAuthorizationEntry as Auth, SorobanAuthorizedInvocation as Invocation,
        WriteXdr,
    },
    Bytes, Error, IntoVal, TryFromVal, Val,
};
use std::rc::Rc;

const DEBT_INDEX: u32 = 1; // Deliberately different from the public pool.
const SHARES: i128 = 987;
const DUE: i128 = 1_003;
const CAP: i128 = 1_100;
const PAYOUT: i128 = 2_500;
const AVAILABLE: i128 = 5_000;
const FUNDS: i128 = 10_000;

// These two contracts model only the relevant pool and token behavior. Auth is
// enforced by the Soroban host, including the nested token transfer.
mod asset {
    use super::*;

    #[contract]
    pub struct Asset;

    #[contractimpl]
    impl Asset {
        pub fn balance(env: Env, id: Address) -> i128 {
            env.storage().instance().get(&id).unwrap_or(0)
        }

        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            let store = env.storage().instance();
            // The surcharge simulates a token debiting more than its transfer
            // argument. Even a matching authorization must not defeat the cap.
            let extra: i128 = store.get(&(symbol_short!("fee"), &from)).unwrap_or(0);
            let start = Self::balance(env.clone(), from.clone());
            assert!(amount >= 0 && start >= amount + extra);
            store.set(&from, &(start - amount - extra));
            store.set(&to, &(Self::balance(env.clone(), to.clone()) + amount));
        }
    }
}

mod blend {
    use super::*;

    #[contract]
    pub struct PoolFixture;

    #[contractimpl]
    impl PoolFixture {
        pub fn get_reserve_list(env: Env) -> Vec<Address> {
            env.storage()
                .instance()
                .get(&symbol_short!("reserves"))
                .unwrap()
        }

        pub fn get_positions(env: Env, user: Address) -> Positions {
            env.storage().instance().get(&user).unwrap()
        }

        pub fn submit(
            env: Env,
            from: Address,
            spender: Address,
            to: Address,
            requests: Vec<Request>,
        ) -> Positions {
            spender.require_auth();
            from.require_auth();
            assert_eq!(to, spender);
            assert_eq!(requests.len(), 2);
            let repay = requests.get(0).unwrap();
            let withdraw = requests.get(1).unwrap();
            assert_eq!(repay.request_type, 5);
            assert_eq!(withdraw.request_type, 3);
            let assets = Self::get_reserve_list(env.clone());
            assert_eq!(repay.address, assets.get(DEBT_INDEX).unwrap());
            assert_eq!(withdraw.address, assets.get(0).unwrap());
            let pool = env.current_contract_address();
            let debt = asset::AssetClient::new(&env, &repay.address);
            let collateral = asset::AssetClient::new(&env, &withdraw.address);
            debt.transfer(&spender, &pool, &repay.amount);
            let mut p = Self::get_positions(env.clone(), from.clone());
            let store = env.storage().instance();
            let due: i128 = store.get(&symbol_short!("due")).unwrap_or(DUE);
            if repay.amount >= due {
                p.liabilities.remove(DEBT_INDEX);
                if repay.amount > due {
                    debt.transfer(&pool, &to, &(repay.amount - due));
                }
            } else {
                p.liabilities.set(DEBT_INDEX, 1);
            }
            let available = p.collateral.get(0).unwrap();
            let paid = withdraw.amount.min(available);
            collateral.transfer(&pool, &to, &paid);
            p.collateral.set(0, available - paid);
            store.set(&from, &p);
            if store.has(&symbol_short!("badread")) {
                p.liabilities.remove(DEBT_INDEX);
            }
            p
        }
    }
}

#[contracttype]
#[derive(Clone)]
struct Ed25519Signature {
    public_key: BytesN<32>,
    signature: BytesN<64>,
}

struct Party {
    address: Address,
    key: SigningKey,
}

impl Party {
    fn new(env: &Env) -> Self {
        let key = SigningKey::generate(&mut OsRng);
        let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
            key.verifying_key().to_bytes(),
        )));
        let address = Address::try_from_val(env, &xdr::ScAddress::Account(id.clone())).unwrap();
        let k = xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
            account_id: id.clone(),
        });
        let data = xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: id,
            thresholds: xdr::Thresholds([1; 4]),
            ..Default::default()
        });
        let v = xdr::LedgerEntry {
            data,
            ..Default::default()
        };
        env.host()
            .add_ledger_entry(&Rc::new(k), &Rc::new(v), None)
            .unwrap();
        Self { address, key }
    }

    fn sign(&self, env: &Env, root: Invocation, signature_expiration_ledger: u32) -> Auth {
        let address = xdr::ScAddress::from(&self.address);
        let nonce = rand::random::<i64>() & i64::MAX;
        let preimage = xdr::HashIdPreimage::SorobanAuthorizationWithAddress(
            xdr::HashIdPreimageSorobanAuthorizationWithAddress {
                network_id: xdr::Hash(env.ledger().network_id().to_array()),
                nonce,
                signature_expiration_ledger,
                address: address.clone(),
                invocation: root.clone(),
            },
        );
        let encoded = preimage.to_xdr(xdr::Limits::none()).unwrap();
        let digest = env.crypto().sha256(&Bytes::from_slice(env, &encoded));
        let sig = Ed25519Signature {
            public_key: BytesN::from_array(env, &self.key.verifying_key().to_bytes()),
            signature: BytesN::from_array(env, &self.key.sign(&digest.to_array()).to_bytes()),
        };
        Auth {
            root_invocation: root,
            credentials: xdr::SorobanCredentials::AddressV2(xdr::SorobanAddressCredentials {
                address,
                nonce,
                signature_expiration_ledger,
                signature: vec![env, sig].into(),
            }),
        }
    }
}

fn call(
    contract: &Address,
    name: &str,
    args: Vec<Val>,
    children: std::vec::Vec<Invocation>,
) -> Invocation {
    Invocation {
        function: xdr::SorobanAuthorizedFunction::ContractFn(xdr::InvokeContractArgs {
            contract_address: contract.into(),
            function_name: xdr::StringM::try_from(name).unwrap().into(),
            args: args.into(),
        }),
        sub_invocations: children.try_into().unwrap(),
    }
}

struct Fixture {
    env: Env,
    id: Address,
    q: Quote,
    borrower: Party,
    dealer: Party,
}

impl Fixture {
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.ledger().set_sequence_number(1_000);
        let borrower = Party::new(&env);
        let dealer = Party::new(&env);
        let debt = env.register(asset::Asset, ());
        let collateral = env.register(asset::Asset, ());
        let pool = env.register(blend::PoolFixture, ());
        env.as_contract(&pool, || {
            env.storage().instance().set(
                &symbol_short!("reserves"),
                &vec![&env, collateral.clone(), debt.clone()],
            );
            env.storage().instance().set(
                &borrower.address,
                &Positions {
                    liabilities: Map::from_array(&env, [(DEBT_INDEX, SHARES)]),
                    collateral: Map::from_array(&env, [(0_u32, AVAILABLE)]),
                    supply: Map::new(&env),
                },
            );
        });
        env.as_contract(&debt, || {
            env.storage().instance().set(&dealer.address, &FUNDS)
        });
        env.as_contract(&collateral, || {
            env.storage().instance().set(&pool, &AVAILABLE)
        });
        let id = env.register(CloseQuoteGuard, (&pool, &debt, &collateral));
        let q = Quote {
            pool,
            borrower: borrower.address.clone(),
            dealer: dealer.address.clone(),
            debt_asset: debt,
            collateral_asset: collateral,
            expected_debt_shares: SHARES,
            max_repay_amount: CAP,
            agreed_collateral_payout: PAYOUT,
            expiry_ledger: 1_100,
            nonce: 23,
        };
        Self {
            env,
            id,
            q,
            borrower,
            dealer,
        }
    }

    fn guard(&self) -> CloseQuoteGuardClient<'_> {
        CloseQuoteGuardClient::new(&self.env, &self.id)
    }

    fn signed_close(&self, party: &Party, include_transfer: bool) -> Auth {
        let q = &self.q;
        let e = &self.env;
        let requests = vec![
            e,
            Request {
                address: q.debt_asset.clone(),
                amount: q.max_repay_amount,
                request_type: REPAY,
            },
            Request {
                address: q.collateral_asset.clone(),
                amount: q.agreed_collateral_payout,
                request_type: WITHDRAW_COLLATERAL,
            },
        ];
        let mut children = std::vec![];
        if include_transfer {
            children.push(call(
                &q.debt_asset,
                "transfer",
                (&q.dealer, &q.pool, q.max_repay_amount).into_val(e),
                std::vec![],
            ));
        }
        let submit = call(
            &q.pool,
            "submit",
            (&q.borrower, &q.dealer, &q.dealer, requests).into_val(e),
            children,
        );
        party.sign(
            e,
            call(
                &self.id,
                "execute_close",
                (q,).into_val(e),
                std::vec![submit],
            ),
            q.expiry_ledger,
        )
    }

    fn signatures(&self) -> [Auth; 2] {
        [
            self.signed_close(&self.borrower, false),
            self.signed_close(&self.dealer, true),
        ]
    }

    fn cancel_auth(&self, party: &Party) -> Auth {
        party.sign(
            &self.env,
            call(
                &self.id,
                "cancel_quote",
                (&self.q,).into_val(&self.env),
                std::vec![],
            ),
            self.q.expiry_ledger,
        )
    }

    fn state(&self) -> (Positions, [i128; 6]) {
        let q = &self.q;
        let pos = PoolClient::new(&self.env, &q.pool).get_positions(&q.borrower);
        let debt = TokenClient::new(&self.env, &q.debt_asset);
        let collateral = TokenClient::new(&self.env, &q.collateral_asset);
        (
            pos,
            [
                debt.balance(&q.dealer),
                collateral.balance(&q.dealer),
                debt.balance(&q.pool),
                collateral.balance(&q.pool),
                debt.balance(&q.borrower),
                collateral.balance(&q.borrower),
            ],
        )
    }

    fn assert_reverted(&self, expected: GuardError) {
        let before = self.state();
        let result = self
            .guard()
            .set_auths(&self.signatures())
            .try_execute_close(&self.q);
        assert_eq!(result, Err(Ok(expected)));
        assert!(self.env.events().all().events().is_empty());
        assert_eq!(before, self.state());
        assert_eq!(
            self.guard().quote_status(&self.guard().quote_hash(&self.q)),
            QuoteStatus::Open
        );
    }

    fn assert_auth_rejected(&self, function: &str, auths: &[Auth]) {
        let before = self.state();
        self.env.set_auths(auths);
        // A guest try_call intentionally masks all recoverable host failures
        // as Context/InvalidAction. Invoke the host directly to assert Auth.
        let result = self
            .env
            .host()
            .invoke_function(xdr::HostFunction::InvokeContract(xdr::InvokeContractArgs {
                contract_address: (&self.id).into(),
                function_name: xdr::StringM::try_from(function).unwrap().into(),
                args: Vec::<Val>::from_array(&self.env, [self.q.into_val(&self.env)]).into(),
            }));
        let auth_error =
            Error::from_type_and_code(xdr::ScErrorType::Auth, xdr::ScErrorCode::InvalidAction);
        assert_eq!(result.unwrap_err().error, auth_error);
        assert!(self.env.events().all().events().is_empty());
        assert_eq!(before, self.state());
        assert_eq!(
            self.guard().quote_status(&self.guard().quote_hash(&self.q)),
            QuoteStatus::Open
        );
    }

    fn assert_ttls(&self, key: &BytesN<32>) {
        self.env.as_contract(&self.id, || {
            let store = self.env.storage();
            assert_eq!(store.persistent().get_ttl(key), store.max_ttl());
            assert_eq!(store.instance().get_ttl(), store.max_ttl());
        });
    }
}

#[test]
fn excess_refunded_exact_payout_zero_debt_and_structured_event() {
    let f = Fixture::new();
    let guard = f.guard();
    let hash = guard.quote_hash(&f.q);
    assert_eq!(guard.quote_status(&hash), QuoteStatus::Open);
    assert_eq!(guard.config().debt_index, DEBT_INDEX);
    let auths = f.signatures();
    f.env.ledger().set_sequence_number(1_005);
    assert_eq!(guard.set_auths(&auths).execute_close(&f.q), hash);
    let event = QuoteSettled {
        quote_hash: hash.clone(),
        pool: f.q.pool.clone(),
        borrower: f.q.borrower.clone(),
        dealer: f.q.dealer.clone(),
        exact_debt_spent: DUE,
        exact_collateral_payout: PAYOUT,
        ledger: 1_005,
    };
    assert_eq!(
        f.env.events().all(),
        std::vec![Event::to_xdr(&event, &f.env, &f.id)]
    );
    let (pos, balances) = f.state();
    assert!(pos.liabilities.is_empty());
    assert_eq!(pos.collateral.get(0), Some(AVAILABLE - PAYOUT));
    assert_eq!(
        balances,
        [FUNDS - DUE, PAYOUT, DUE, AVAILABLE - PAYOUT, 0, 0]
    );
    assert_eq!(guard.quote_status(&hash), QuoteStatus::Settled);
    f.assert_ttls(&hash);
}

#[test]
fn exact_cap_at_expiry_ledger_is_valid() {
    let mut f = Fixture::new();
    f.q.max_repay_amount = DUE;
    f.env.ledger().set_sequence_number(f.q.expiry_ledger);
    f.guard().set_auths(&f.signatures()).execute_close(&f.q);
    assert_eq!(f.state().1[0], FUNDS - DUE);
}

#[test]
fn immutable_pins_checked_by_execute_and_cancel() {
    let f = Fixture::new();
    let guard = f.guard();
    let config = guard.config();
    assert_eq!(config.pool, f.q.pool);
    assert_eq!(config.debt_asset, f.q.debt_asset);
    assert_eq!(config.collateral_asset, f.q.collateral_asset);
    for failure in [
        GuardError::WrongPool,
        GuardError::WrongDebtAsset,
        GuardError::WrongCollateralAsset,
    ] {
        let mut q = f.q.clone();
        let other = Address::generate(&f.env);
        match failure {
            GuardError::WrongPool => q.pool = other,
            GuardError::WrongDebtAsset => q.debt_asset = other,
            _ => q.collateral_asset = other,
        }
        assert_eq!(guard.try_execute_close(&q), Err(Ok(failure)));
        assert_eq!(guard.try_cancel_quote(&q), Err(Ok(failure)));
        assert_eq!(guard.quote_status(&guard.quote_hash(&q)), QuoteStatus::Open);
    }
    assert_eq!(guard.config(), config);
}

#[test]
fn invalid_constructor_pair_is_rejected() {
    let f = Fixture::new();
    for (debt, collateral) in [
        (f.q.debt_asset.clone(), f.q.debt_asset.clone()),
        (Address::generate(&f.env), f.q.collateral_asset.clone()),
        (f.q.debt_asset.clone(), Address::generate(&f.env)),
    ] {
        let result = f.env.as_contract(&f.id, || {
            CloseQuoteGuard::__constructor(f.env.clone(), f.q.pool.clone(), debt, collateral)
        });
        assert_eq!(result, Err(GuardError::InvalidConfiguration));
    }
}

#[test]
fn nonpositive_terms_and_same_party_are_rejected() {
    let f = Fixture::new();
    let guard = f.guard();
    for index in 0..7 {
        let mut q = f.q.clone();
        match index {
            0 => q.expected_debt_shares = 0,
            1 => q.max_repay_amount = 0,
            2 => q.agreed_collateral_payout = 0,
            3 => q.expected_debt_shares = -1,
            4 => q.max_repay_amount = -1,
            5 => q.agreed_collateral_payout = -1,
            _ => q.dealer = q.borrower.clone(),
        }
        assert_eq!(
            guard.try_execute_close(&q),
            Err(Ok(GuardError::InvalidTerms))
        );
        assert_eq!(
            guard.try_cancel_quote(&q),
            Err(Ok(GuardError::InvalidTerms))
        );
    }
}

#[test]
fn missing_borrower_auth() {
    let f = Fixture::new();
    f.assert_auth_rejected("execute_close", &[f.signed_close(&f.dealer, true)]);
}

#[test]
fn missing_dealer_auth() {
    let f = Fixture::new();
    f.assert_auth_rejected("execute_close", &[f.signed_close(&f.borrower, false)]);
}

#[test]
fn missing_nested_token_auth() {
    let f = Fixture::new();
    f.assert_auth_rejected(
        "execute_close",
        &[
            f.signed_close(&f.borrower, false),
            f.signed_close(&f.dealer, false),
        ],
    );
}

#[test]
fn both_signatures_bind_the_whole_quote() {
    let mut f = Fixture::new();
    let [old_b, old_d] = f.signatures();
    f.q.nonce += 1;
    let [new_b, new_d] = f.signatures();
    f.assert_auth_rejected("execute_close", &[old_b, new_d]);
    f.assert_auth_rejected("execute_close", &[new_b, old_d]);
}

#[test]
fn dealer_authorization_binds_signer_borrower_payout_and_cap() {
    let mut f = Fixture::new();
    let original = f.q.clone();
    let stranger = Party::new(&f.env);
    let borrower = f.signed_close(&f.borrower, false);
    f.assert_auth_rejected(
        "execute_close",
        &[borrower.clone(), f.signed_close(&stranger, true)],
    );
    for i in 0..3 {
        match i {
            0 => f.q.borrower = stranger.address.clone(),
            1 => f.q.agreed_collateral_payout += 1,
            _ => f.q.max_repay_amount += 1,
        }
        let other = f.signed_close(&f.dealer, true);
        f.q = original.clone();
        f.assert_auth_rejected("execute_close", &[borrower.clone(), other]);
    }
}

#[test]
fn second_funded_dealer_cannot_withdraw_after_a_competing_close() {
    let mut f = Fixture::new();
    let second = Party::new(&f.env);
    f.env.as_contract(&f.q.debt_asset, || {
        f.env.storage().instance().set(&second.address, &FUNDS);
    });
    let first_quote = f.q.clone();
    f.q.dealer = second.address.clone();
    f.q.agreed_collateral_payout += 10;
    f.q.nonce += 1;
    let second_quote = f.q.clone();
    let offer = f.signed_close(&second, true);
    f.q = first_quote.clone();
    f.guard().set_auths(&f.signatures()).execute_close(&f.q);
    let settled = f.state();
    assert!(settled.0.liabilities.is_empty());

    f.q = second_quote;
    let before = f.state();
    assert_eq!(before.1, [FUNDS, 0, DUE, AVAILABLE - PAYOUT, 0, 0]);
    // Even a fresh borrower authorization cannot spend the original second offer.
    let borrower = f.signed_close(&f.borrower, false);
    assert_eq!(
        f.guard()
            .set_auths(&[borrower, offer])
            .try_execute_close(&f.q),
        Err(Ok(GuardError::DebtSharesMismatch))
    );
    assert_eq!(f.state(), before);
    assert_eq!(
        f.guard().quote_status(&f.guard().quote_hash(&f.q)),
        QuoteStatus::Open
    );
    f.q = first_quote;
    assert_eq!(f.state(), settled);
}

#[test]
fn expired_one_ledger_past_deadline() {
    let f = Fixture::new();
    f.env.ledger().set_sequence_number(f.q.expiry_ledger + 1);
    f.assert_reverted(GuardError::Expired);
}

#[test]
fn short_lived_signed_quote_expires_without_charging_either_party() {
    let mut f = Fixture::new();
    f.q.expiry_ledger = f.env.ledger().sequence() + 1;
    let before = f.state();
    let signed = f.signatures();
    f.env.ledger().set_sequence_number(f.q.expiry_ledger + 1);
    assert_eq!(
        f.guard().set_auths(&signed).try_execute_close(&f.q),
        Err(Ok(GuardError::Expired))
    );
    assert_eq!(f.state(), before);
    assert!(f.env.events().all().events().is_empty());
}

#[test]
fn only_dealer_can_cancel() {
    let f = Fixture::new();
    f.assert_auth_rejected("cancel_quote", &[f.cancel_auth(&f.borrower)]);
    f.assert_auth_rejected("cancel_quote", &[]);
}

#[test]
fn dealer_cancellation_is_terminal_even_for_prior_signatures() {
    let f = Fixture::new();
    let before = f.state();
    let guard = f.guard();
    let signed = f.signatures();
    let hash = guard.quote_hash(&f.q);
    f.env.ledger().set_sequence_number(1_010);
    assert_eq!(
        guard
            .set_auths(&[f.cancel_auth(&f.dealer)])
            .cancel_quote(&f.q),
        hash
    );
    let event = QuoteCancelled {
        quote_hash: hash.clone(),
        pool: f.q.pool.clone(),
        borrower: f.q.borrower.clone(),
        dealer: f.q.dealer.clone(),
        ledger: 1_010,
    };
    assert_eq!(
        f.env.events().all(),
        std::vec![Event::to_xdr(&event, &f.env, &f.id)]
    );
    assert_eq!(guard.quote_status(&hash), QuoteStatus::Cancelled);
    f.assert_ttls(&hash);
    assert_eq!(
        guard.set_auths(&signed).try_execute_close(&f.q),
        Err(Ok(GuardError::Cancelled))
    );
    assert_eq!(guard.try_cancel_quote(&f.q), Err(Ok(GuardError::Cancelled)));
    assert_eq!(f.state(), before);
}

#[test]
fn settled_quote_rejects_replay_and_cancel_with_fresh_auth() {
    let f = Fixture::new();
    let guard = f.guard();
    let hash = guard.set_auths(&f.signatures()).execute_close(&f.q);
    let after = f.state();
    assert_eq!(
        guard.set_auths(&f.signatures()).try_execute_close(&f.q),
        Err(Ok(GuardError::AlreadySettled))
    );
    assert_eq!(
        guard
            .set_auths(&[f.cancel_auth(&f.dealer)])
            .try_cancel_quote(&f.q),
        Err(Ok(GuardError::AlreadySettled))
    );
    assert_eq!(guard.quote_status(&hash), QuoteStatus::Settled);
    assert_eq!(after, f.state());
}

#[test]
fn debt_shares_must_match_exactly() {
    let mut f = Fixture::new();
    f.q.expected_debt_shares += 1;
    f.assert_reverted(GuardError::DebtSharesMismatch);
}

#[test]
fn one_raw_share_of_dust_rolls_back() {
    let mut f = Fixture::new();
    f.q.max_repay_amount = DUE - 1;
    f.assert_reverted(GuardError::ResidualDebt);
}

#[test]
fn checks_actual_position_even_if_pool_returns_zero() {
    let mut f = Fixture::new();
    f.q.max_repay_amount = DUE - 1;
    f.env.as_contract(&f.q.pool, || {
        f.env
            .storage()
            .instance()
            .set(&symbol_short!("badread"), &true)
    });
    f.assert_reverted(GuardError::ResidualDebt);
}

#[test]
fn trimmed_payout_rolls_back_every_balance_and_share() {
    let mut f = Fixture::new();
    f.q.agreed_collateral_payout = AVAILABLE + 1;
    f.assert_reverted(GuardError::WrongPayout);
}

#[test]
fn net_spend_one_unit_above_cap_rolls_back() {
    let f = Fixture::new();
    f.env.as_contract(&f.q.debt_asset, || {
        f.env
            .storage()
            .instance()
            .set(&(symbol_short!("fee"), &f.q.dealer), &(CAP - DUE + 1));
    });
    f.assert_reverted(GuardError::InvalidSpend);
}

#[test]
fn zero_net_spend_rolls_back() {
    let f = Fixture::new();
    f.env.as_contract(&f.q.pool, || {
        f.env
            .storage()
            .instance()
            .set(&symbol_short!("due"), &0_i128)
    });
    f.assert_reverted(GuardError::InvalidSpend);
}

#[test]
fn hash_binds_contract_address_and_nonce() {
    let f = Fixture::new();
    let hash = f.guard().quote_hash(&f.q);
    let other = f.env.register(
        CloseQuoteGuard,
        (&f.q.pool, &f.q.debt_asset, &f.q.collateral_asset),
    );
    assert_ne!(
        hash,
        CloseQuoteGuardClient::new(&f.env, &other).quote_hash(&f.q)
    );
    let mut copy = f.q.clone();
    copy.nonce += 1;
    assert_ne!(hash, f.guard().quote_hash(&copy));
    assert_eq!(hash, f.guard().quote_hash(&f.q));
}
