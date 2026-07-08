#![no_std]
//! TournamentEscrow — Soroban escrow contract for Verdikt tournament prize pools.
//!
//! State machine (PRD Section 8.1): Funding -> Locked -> (DisputeHold <-> Locked)
//! -> Distributable -> Settled, with an alternate Funding/Locked -> Refunding ->
//! Refunded path for cancellation. This module (VK-6) implements init, fund,
//! deposit_entry, and the Funding -> Locked transition (lock). Dispute hold,
//! winners, distribution, and refund land in VK-7/VK-8.
//!
//! Funding -> Locked is an explicit, organizer/admin-gated transition via
//! lock() only. fund()/deposit_entry() never transition state themselves, even
//! after balance reaches committed_amount — this keeps registration/top-up
//! flexible until the organizer (or admin) explicitly closes funding. Deposits
//! past committed_amount are accepted: committed_amount is a minimum guarantee
//! threshold gating lock(), not a hard cap on the pot.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, Vec,
};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowInitialized {
    #[topic]
    pub organizer: Address,
    pub asset: Address,
    pub committed_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Funded {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryDeposited {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Locked {
    pub balance: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidPrizeSplits = 3,
    InvalidAmount = 4,
    Unauthorized = 5,
    InvalidStateTransition = 6,
    InsufficientBalance = 7,
    Overflow = 8,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum EscrowState {
    Funding,
    Locked,
    DisputeHold,
    Distributable,
    Settled,
    Refunding,
    Refunded,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Organizer,
    Asset,
    PrizeSplits,
    CommittedAmount,
    Balance,
    State,
    Contribution(Address),
}

#[contract]
pub struct TournamentEscrow;

#[contractimpl]
impl TournamentEscrow {
    /// Initialize a new escrow instance. Called by the deploying party (the
    /// backend's authorized admin key) immediately after contract deploy.
    /// Guards against double-init. Sets state -> Funding.
    pub fn init(
        env: Env,
        admin: Address,
        organizer: Address,
        asset: Address,
        prize_splits: Vec<u32>,
        committed_amount: i128,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::AlreadyInitialized);
        }

        admin.require_auth();

        let sum: u32 = prize_splits
            .iter()
            .try_fold(0u32, |acc, pct| acc.checked_add(pct).ok_or(Error::Overflow))?;
        if sum != 100 || prize_splits.is_empty() {
            return Err(Error::InvalidPrizeSplits);
        }

        if committed_amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::Organizer, &organizer);
        storage.set(&DataKey::Asset, &asset);
        storage.set(&DataKey::PrizeSplits, &prize_splits);
        storage.set(&DataKey::CommittedAmount, &committed_amount);
        storage.set(&DataKey::Balance, &0i128);
        storage.set(&DataKey::State, &EscrowState::Funding);

        EscrowInitialized { organizer, asset, committed_amount }.publish(&env);

        Ok(())
    }

    /// Organizer deposits into the pot (organizer-funded tournaments, and
    /// optional top-ups on entry-fee tournaments). Increments balance only —
    /// does not transition state. See lock().
    pub fn fund(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();

        let organizer = Self::require_organizer(&env)?;
        if from != organizer {
            return Err(Error::Unauthorized);
        }

        Self::require_state(&env, EscrowState::Funding)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        Self::receive_deposit(&env, &from, amount)?;

        let new_balance = Self::balance(&env);
        Funded { from, amount, new_balance }.publish(&env);

        Ok(())
    }

    /// Entry-fee contribution from a participant. Any address may call this —
    /// participant identity/eligibility is enforced off-chain (VK-13). Records
    /// the contributor and amount so refund() can return it exactly.
    pub fn deposit_entry(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();

        Self::require_state(&env, EscrowState::Funding)?;

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        Self::receive_deposit(&env, &from, amount)?;

        let new_balance = Self::balance(&env);
        EntryDeposited { from, amount, new_balance }.publish(&env);

        Ok(())
    }

    /// Close funding and transition Funding -> Locked. Callable by the
    /// organizer or admin. Reverts if balance has not reached
    /// committed_amount, or if the escrow is not currently in Funding state.
    pub fn lock(env: Env, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        let organizer = Self::require_organizer(&env)?;
        let admin = Self::require_admin(&env)?;
        if caller != organizer && caller != admin {
            return Err(Error::Unauthorized);
        }

        Self::require_state(&env, EscrowState::Funding)?;

        let balance = Self::balance(&env);
        let committed_amount = Self::committed_amount(&env)?;
        if balance < committed_amount {
            return Err(Error::InsufficientBalance);
        }

        env.storage().instance().set(&DataKey::State, &EscrowState::Locked);

        Locked { balance }.publish(&env);

        Ok(())
    }

    pub fn get_state(env: Env) -> Result<EscrowState, Error> {
        env.storage().instance().get(&DataKey::State).ok_or(Error::NotInitialized)
    }

    pub fn get_pot(env: Env) -> Result<i128, Error> {
        if !env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::NotInitialized);
        }
        Ok(Self::balance(&env))
    }

    // --- internal helpers -------------------------------------------------

    fn require_admin(env: &Env) -> Result<Address, Error> {
        env.storage().instance().get(&DataKey::Admin).ok_or(Error::NotInitialized)
    }

    fn require_organizer(env: &Env) -> Result<Address, Error> {
        env.storage().instance().get(&DataKey::Organizer).ok_or(Error::NotInitialized)
    }

    fn committed_amount(env: &Env) -> Result<i128, Error> {
        env.storage().instance().get(&DataKey::CommittedAmount).ok_or(Error::NotInitialized)
    }

    fn balance(env: &Env) -> i128 {
        env.storage().instance().get(&DataKey::Balance).unwrap_or(0i128)
    }

    fn require_state(env: &Env, expected: EscrowState) -> Result<(), Error> {
        let current: EscrowState =
            env.storage().instance().get(&DataKey::State).ok_or(Error::NotInitialized)?;
        if current != expected {
            return Err(Error::InvalidStateTransition);
        }
        Ok(())
    }

    /// Transfers `amount` of the escrow's asset from `from` into this
    /// contract, then updates balance and per-contributor totals using
    /// checked arithmetic. Checks-effects-interactions: the token transfer
    /// (interaction) happens first here deliberately because it is the only
    /// fallible external call and we want it to revert the whole transaction
    /// on failure before any state is persisted; the balance/contribution
    /// writes that follow are local storage effects, not further external
    /// calls, so there is no reentrancy exposure from ordering them after.
    fn receive_deposit(env: &Env, from: &Address, amount: i128) -> Result<(), Error> {
        let asset: Address =
            env.storage().instance().get(&DataKey::Asset).ok_or(Error::NotInitialized)?;

        let token_client = token::Client::new(env, &asset);
        let contract_address = env.current_contract_address();
        token_client.transfer(from, &contract_address, &amount);

        let balance = Self::balance(env);
        let new_balance = balance.checked_add(amount).ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::Balance, &new_balance);

        let key = DataKey::Contribution(from.clone());
        let prior: i128 = env.storage().instance().get(&key).unwrap_or(0i128);
        let new_contribution = prior.checked_add(amount).ok_or(Error::Overflow)?;
        env.storage().instance().set(&key, &new_contribution);

        Ok(())
    }
}

#[cfg(test)]
mod test;
