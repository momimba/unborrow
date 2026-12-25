#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    symbol_short, token::TokenClient, vec, xdr::ToXdr, Address, BytesN, Env, Map, Vec,
};

const REPAY: u32 = 5;
const WITHDRAW_COLLATERAL: u32 = 3;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub pool: Address,
    pub borrower: Address,
    pub dealer: Address,
    pub debt_asset: Address,
    pub collateral_asset: Address,
    pub expected_debt_shares: i128,
    pub max_repay_amount: i128,
    pub agreed_collateral_payout: i128,
    pub expiry_ledger: u32,
    pub nonce: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub pool: Address,
    pub debt_asset: Address,
    pub collateral_asset: Address,
    pub debt_index: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QuoteStatus {
    Open,
    Settled,
    Cancelled,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum GuardError {
    InvalidConfiguration = 1,
    WrongPool = 2,
    WrongDebtAsset = 3,
    WrongCollateralAsset = 4,
    InvalidTerms = 5,
    Expired = 6,
    AlreadySettled = 7,
    Cancelled = 8,
    DebtSharesMismatch = 9,
    ResidualDebt = 10,
    WrongPayout = 11,
    InvalidSpend = 12,
}

#[contractevent(topics = ["QuoteSettled"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuoteSettled {
    #[topic]
    pub quote_hash: BytesN<32>,
    pub pool: Address,
    pub borrower: Address,
    pub dealer: Address,
    pub exact_debt_spent: i128,
    pub exact_collateral_payout: i128,
    pub ledger: u32,
}

#[contractevent(topics = ["QuoteCancelled"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuoteCancelled {
    #[topic]
    pub quote_hash: BytesN<32>,
    pub pool: Address,
    pub borrower: Address,
    pub dealer: Address,
    pub ledger: u32,
}

// Blend V2 wire types. Reserve indices are determined by the pool, not the pair.
#[contracttype]
#[derive(Clone)]
pub struct Request {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Positions {
    pub collateral: Map<u32, i128>,
    pub liabilities: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contractclient(name = "PoolClient")]
pub trait Pool {
    fn get_reserve_list(env: Env) -> Vec<Address>;
    fn get_positions(env: Env, address: Address) -> Positions;
    fn submit(
        env: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions;
}

#[contract]
pub struct CloseQuoteGuard;

fn digest(env: &Env, quote: &Quote) -> BytesN<32> {
    let encoded = (env.current_contract_address(), quote.clone()).to_xdr(env);
    env.crypto().sha256(&encoded).into()
}

fn status(env: &Env, hash: &BytesN<32>) -> QuoteStatus {
    env.storage()
        .persistent()
        .get(hash)
        .unwrap_or(QuoteStatus::Open)
}

fn validate(env: &Env, q: &Quote) -> Result<(BytesN<32>, u32), GuardError> {
    let config = CloseQuoteGuard::config(env.clone());
    if q.pool != config.pool {
        return Err(GuardError::WrongPool);
    }
    if q.debt_asset != config.debt_asset {
        return Err(GuardError::WrongDebtAsset);
    }
    if q.collateral_asset != config.collateral_asset {
        return Err(GuardError::WrongCollateralAsset);
    }
    if q.borrower == q.dealer
        || q.expected_debt_shares <= 0
        || q.max_repay_amount <= 0
        || q.agreed_collateral_payout <= 0
    {
        return Err(GuardError::InvalidTerms);
    }
    let hash = digest(env, q);
    match status(env, &hash) {
        QuoteStatus::Open => Ok((hash, config.debt_index)),
        QuoteStatus::Settled => Err(GuardError::AlreadySettled),
        QuoteStatus::Cancelled => Err(GuardError::Cancelled),
    }
}

fn record(env: &Env, hash: &BytesN<32>, next: QuoteStatus) {
    // Persistent keys survive archival. Extending both the terminal record and
    // the instance keeps long-lived quotes protected without a maintenance key.
    let ttl = env.storage().max_ttl();
    let persistent = env.storage().persistent();
    persistent.set(hash, &next);
    persistent.extend_ttl(hash, ttl, ttl);
    env.storage().instance().extend_ttl(ttl, ttl);
}

#[contractimpl]
impl CloseQuoteGuard {
    pub fn __constructor(
        env: Env,
        pool: Address,
        debt_asset: Address,
        collateral_asset: Address,
    ) -> Result<(), GuardError> {
        if debt_asset == collateral_asset || pool == debt_asset || pool == collateral_asset {
            return Err(GuardError::InvalidConfiguration);
        }
        let reserves = PoolClient::new(&env, &pool).get_reserve_list();
        let debt_index = reserves
            .first_index_of(debt_asset.clone())
            .ok_or(GuardError::InvalidConfiguration)?;
        if !reserves.contains(collateral_asset.clone()) {
            return Err(GuardError::InvalidConfiguration);
        }
        let config = Config {
            pool,
            debt_asset,
            collateral_asset,
            debt_index,
        };
        env.storage()
            .instance()
            .set(&symbol_short!("CONFIG"), &config);
        let ttl = env.storage().max_ttl();
        env.storage().instance().extend_ttl(ttl, ttl);
        Ok(())
    }

    pub fn config(env: Env) -> Config {
        env.storage()
            .instance()
            .get(&symbol_short!("CONFIG"))
            .unwrap()
    }

    pub fn quote_hash(env: Env, quote: Quote) -> BytesN<32> {
        digest(&env, &quote)
    }

    pub fn quote_status(env: Env, quote_hash: BytesN<32>) -> QuoteStatus {
        status(&env, &quote_hash)
    }

    pub fn cancel_quote(env: Env, quote: Quote) -> Result<BytesN<32>, GuardError> {
        let (hash, _) = validate(&env, &quote)?;
        quote.dealer.require_auth();
        record(&env, &hash, QuoteStatus::Cancelled);
        QuoteCancelled {
            quote_hash: hash.clone(),
            pool: quote.pool,
            borrower: quote.borrower,
            dealer: quote.dealer,
            ledger: env.ledger().sequence(),
        }
        .publish(&env);
        Ok(hash)
    }

    pub fn execute_close(env: Env, quote: Quote) -> Result<BytesN<32>, GuardError> {
        let (hash, index) = validate(&env, &quote)?;
        if env.ledger().sequence() > quote.expiry_ledger {
            return Err(GuardError::Expired);
        }

        // require_auth binds each party to this function's entire Quote and
        // their exact nested submit and transfer authorizations.
        quote.borrower.require_auth();
        quote.dealer.require_auth();

        let pool = PoolClient::new(&env, &quote.pool);
        let before = pool.get_positions(&quote.borrower);
        if before.liabilities.get(index) != Some(quote.expected_debt_shares) {
            return Err(GuardError::DebtSharesMismatch);
        }

        let debt = TokenClient::new(&env, &quote.debt_asset);
        let collateral = TokenClient::new(&env, &quote.collateral_asset);
        let debt_before = debt.balance(&quote.dealer);
        let collateral_before = collateral.balance(&quote.dealer);
        let requests = vec![
            &env,
            Request {
                address: quote.debt_asset.clone(),
                amount: quote.max_repay_amount,
                request_type: REPAY,
            },
            Request {
                address: quote.collateral_asset.clone(),
                amount: quote.agreed_collateral_payout,
                request_type: WITHDRAW_COLLATERAL,
            },
        ];

        // Blend sends unused repayment to "to". The same dealer must therefore
        // be both spender and recipient. No token passes through this contract.
        let result = pool.submit(&quote.borrower, &quote.dealer, &quote.dealer, &requests);
        if result.liabilities.get(index).unwrap_or(0) != 0
            || pool
                .get_positions(&quote.borrower)
                .liabilities
                .get(index)
                .unwrap_or(0)
                != 0
        {
            return Err(GuardError::ResidualDebt);
        }
        let payout = collateral
            .balance(&quote.dealer)
            .checked_sub(collateral_before)
            .ok_or(GuardError::WrongPayout)?;
        if payout != quote.agreed_collateral_payout {
            return Err(GuardError::WrongPayout);
        }
        let paid = debt_before
            .checked_sub(debt.balance(&quote.dealer))
            .ok_or(GuardError::InvalidSpend)?;
        if paid <= 0 || paid > quote.max_repay_amount {
            return Err(GuardError::InvalidSpend);
        }

        record(&env, &hash, QuoteStatus::Settled);
        QuoteSettled {
            quote_hash: hash.clone(),
            pool: quote.pool,
            borrower: quote.borrower,
            dealer: quote.dealer,
            exact_debt_spent: paid,
            exact_collateral_payout: payout,
            ledger: env.ledger().sequence(),
        }
        .publish(&env);
        Ok(hash)
    }
}

#[cfg(test)]
mod tests;
