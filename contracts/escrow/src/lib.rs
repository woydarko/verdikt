#![no_std]
//! TournamentEscrow — Soroban escrow contract for Verdikt tournament prize pools.
//!
//! State machine (PRD Section 8.1): Funding -> Locked -> (DisputeHold <-> Locked)
//! -> Distributable -> Settled, with an alternate Funding/Locked -> Refunded
//! path for cancellation. VK-6 implements init, fund, deposit_entry, and the
//! Funding -> Locked transition (lock). VK-7 implements set_winners,
//! mark_distributable, and distribute. VK-8 implements set_dispute_hold (the
//! Locked <-> DisputeHold toggle) and cancellation.
//!
//! Cancellation is pull-based, not batch-push: refund() (organizer/admin) only
//! opens the claim window (Funding/Locked -> Refunded, no transfers); each
//! contributor then withdraws their own share via claim_refund(), which pays
//! out exactly what the contract already recorded for that caller — no
//! caller-supplied amount or destination, applied uniformly including to the
//! organizer's own fund() contribution, no special-cased path. This replaced
//! an earlier batch design (refund() iterating every contributor and
//! transferring to each in one call) after empirical testing showed that
//! design exceeds Soroban's default resource budget somewhere between 28 and
//! 32 contributors — i.e. it could not safely support PRD 5.3's largest
//! bracket size. Pull-based per-contributor claims stay well under 1M CPU
//! instructions regardless of tournament size (see
//! `claim_refund_cost_stays_small_regardless_of_total_contributor_count` in
//! test.rs — multiple orders of magnitude of headroom below the old design's
//! failure point), removing the ceiling as a practical concern rather than
//! working around it with a batch cursor (which would have added new
//! resumability state and invariants to prove, right after two real bugs
//! surfaced in existing state during the same review).
//!
//! Funding -> Locked is an explicit, organizer/admin-gated transition via
//! lock() only. fund()/deposit_entry() never transition state themselves, even
//! after balance reaches committed_amount — this keeps registration/top-up
//! flexible until the organizer (or admin) explicitly closes funding. Deposits
//! past committed_amount are accepted: committed_amount is a minimum guarantee
//! threshold gating lock(), not a hard cap on the pot.
//!
//! distribute() therefore computes every payout from the *actual* balance at
//! distribution time, not from committed_amount — splits are percentages of
//! whatever the final pot turned out to be, so no surplus from top-ups or
//! over-collected entry fees is ever left stranded in the contract.
//!
//! platform_fee_bps and fee_recipient are fixed at init() and immutable for
//! the life of the instance — NOT caller-supplied arguments to distribute(),
//! even though distribute() is permissionless once Distributable. This is a
//! deliberate deviation from an earlier PRD draft, which had them as
//! distribute() parameters: since that would let any caller (the function is
//! intentionally permissionless) redirect the platform fee to their own
//! address or zero it out, they were moved to init() instead, where only the
//! admin sets them and they can never change afterward. Because destination
//! and amounts are fully determined before distribute() is ever callable,
//! permissionless execution is safe — a caller can only trigger a transfer
//! whose outcome was already fixed, never redirect it.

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

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WinnersSet {
    pub winners: Vec<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Distributed {
    pub payouts: Vec<i128>,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeHoldSet {
    pub flag: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refunded {
    #[topic]
    pub triggered_by: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefundClaimed {
    #[topic]
    pub payee: Address,
    pub amount: i128,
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
    InvalidPlatformFee = 9,
    InvalidWinners = 10,
    WinnersNotSet = 11,
    DisputeHoldActive = 12,
    NotInDisputeHold = 13,
    NothingToClaim = 14,
}

/// Contribution(Address) entries live in *persistent* storage, not instance
/// storage, deliberately. Soroban bundles all instance-storage keys into a
/// single ledger entry, so any instance-storage access pays a cost
/// proportional to the *entire* instance blob's size — with one
/// Contribution key per contributor in instance storage, even a single
/// claim_refund() call (which only touches its own caller's key) was still
/// measurably more expensive as other, unrelated contributors accumulated,
/// which would have quietly reintroduced a growing cost even after the
/// batch-vs-pull redesign. Persistent storage prices each key
/// independently, which cut that growth by roughly 2.7x in testing (see
/// `claim_refund_cost_stays_small_regardless_of_total_contributor_count` in
/// test.rs for the measured numbers and an honest note on a smaller residual
/// that wasn't fully root-caused) — claim_refund() stays multiple orders of
/// magnitude below the old batch design's failure point regardless of
/// tournament size, which is the property that actually matters here.
/// Threshold/extend-to values below are conservative placeholders; real TTL
/// tuning against actual on-chain rent economics is a VK-10 (deploy)
/// concern, not this fix's.
const CONTRIBUTION_TTL_THRESHOLD: u32 = 100;
const CONTRIBUTION_TTL_EXTEND_TO: u32 = 535_679; // ~31 days at 5s/ledger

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
    PlatformFeeBps,
    FeeRecipient,
    Winners,
}

#[contract]
pub struct TournamentEscrow;

#[contractimpl]
impl TournamentEscrow {
    /// Initialize a new escrow instance. Called by the deploying party (the
    /// backend's authorized admin key) immediately after contract deploy.
    /// Guards against double-init. Sets state -> Funding.
    #[allow(clippy::too_many_arguments)]
    pub fn init(
        env: Env,
        admin: Address,
        organizer: Address,
        asset: Address,
        prize_splits: Vec<u32>,
        committed_amount: i128,
        platform_fee_bps: u32,
        fee_recipient: Address,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::AlreadyInitialized);
        }

        admin.require_auth();

        if prize_splits.is_empty() {
            return Err(Error::InvalidPrizeSplits);
        }
        let sum: u32 = prize_splits
            .iter()
            .try_fold(0u32, |acc, pct| acc.checked_add(pct).ok_or(Error::Overflow))?;
        if sum != 100 {
            return Err(Error::InvalidPrizeSplits);
        }

        if committed_amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        // 10_000 bps == 100%. Platform fee is expected to be single-digit
        // percent (PRD Section 1.4: "1-3% of the pot") but the hard ceiling
        // is 100% to guard against a fat-fingered init() draining the pot
        // entirely into "fee".
        if platform_fee_bps > 10_000 {
            return Err(Error::InvalidPlatformFee);
        }

        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::Organizer, &organizer);
        storage.set(&DataKey::Asset, &asset);
        storage.set(&DataKey::PrizeSplits, &prize_splits);
        storage.set(&DataKey::CommittedAmount, &committed_amount);
        storage.set(&DataKey::Balance, &0i128);
        storage.set(&DataKey::State, &EscrowState::Funding);
        storage.set(&DataKey::PlatformFeeBps, &platform_fee_bps);
        storage.set(&DataKey::FeeRecipient, &fee_recipient);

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

    /// Toggle the dispute guard. Admin-only. flag=true transitions
    /// Locked -> DisputeHold (rejects if not currently Locked — a second
    /// concurrent dispute doesn't need a second hold, the guard is already
    /// up); flag=false transitions DisputeHold -> Locked (rejects if not
    /// currently on hold). While on hold, mark_distributable() (and
    /// therefore distribute()) is blocked — see DisputeHoldActive.
    pub fn set_dispute_hold(env: Env, caller: Address, flag: bool) -> Result<(), Error> {
        caller.require_auth();

        let admin = Self::require_admin(&env)?;
        if caller != admin {
            return Err(Error::Unauthorized);
        }

        let current = Self::current_state(&env)?;
        if flag {
            if current != EscrowState::Locked {
                return Err(Error::InvalidStateTransition);
            }
            env.storage().instance().set(&DataKey::State, &EscrowState::DisputeHold);
        } else {
            if current != EscrowState::DisputeHold {
                return Err(Error::NotInDisputeHold);
            }
            env.storage().instance().set(&DataKey::State, &EscrowState::Locked);
        }

        DisputeHoldSet { flag }.publish(&env);

        Ok(())
    }

    /// Pre-start cancellation trigger. Callable by the organizer or admin
    /// while the escrow is still Funding or Locked (PRD 8.1's alternate
    /// path) — not once a dispute hold, distribution, or an earlier
    /// cancellation has happened. Moves NO funds itself: it only opens the
    /// claim window (state -> Refunded). Each contributor withdraws their
    /// own share afterward via claim_refund().
    pub fn refund(env: Env, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        let organizer = Self::require_organizer(&env)?;
        let admin = Self::require_admin(&env)?;
        if caller != organizer && caller != admin {
            return Err(Error::Unauthorized);
        }

        let current = Self::current_state(&env)?;
        if current != EscrowState::Funding && current != EscrowState::Locked {
            return Err(Error::InvalidStateTransition);
        }

        env.storage().instance().set(&DataKey::State, &EscrowState::Refunded);

        Refunded { triggered_by: caller }.publish(&env);

        Ok(())
    }

    /// Self-service withdrawal of the caller's own contribution, once
    /// refund() has opened the claim window (state == Refunded). No
    /// caller-supplied amount or destination — the same zero-ambiguous-input
    /// property that makes distribute() safe to leave permissionless: the
    /// contract pays out exactly what its own storage already recorded for
    /// `caller`, nothing else. Applies uniformly to the organizer's own
    /// fund() contribution too — no special-cased path. A second claim from
    /// the same address, or a claim from an address that never contributed,
    /// is rejected with NothingToClaim (the first successful claim zeroes
    /// that address's recorded contribution, which doubles as the
    /// already-claimed marker).
    pub fn claim_refund(env: Env, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        Self::require_state(&env, EscrowState::Refunded)?;

        let key = DataKey::Contribution(caller.clone());
        let amount: i128 = env.storage().persistent().get(&key).unwrap_or(0i128);
        if amount <= 0 {
            return Err(Error::NothingToClaim);
        }

        // Checks-effects-interactions: zero this contributor's ledger entry
        // and decrement the pot before the transfer.
        env.storage().persistent().set(&key, &0i128);
        env.storage().persistent().extend_ttl(
            &key,
            CONTRIBUTION_TTL_THRESHOLD,
            CONTRIBUTION_TTL_EXTEND_TO,
        );
        let balance = Self::balance(&env);
        let new_balance = balance.checked_sub(amount).ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::Balance, &new_balance);

        let asset: Address =
            env.storage().instance().get(&DataKey::Asset).ok_or(Error::NotInitialized)?;
        let token_client = token::Client::new(&env, &asset);
        let contract_address = env.current_contract_address();
        token_client.transfer(&contract_address, &caller, &amount);

        RefundClaimed { payee: caller, amount }.publish(&env);

        Ok(())
    }

    /// Record final per-rank winners. Admin-only bookkeeping — does not move
    /// funds or transition state. Allowed in Locked or DisputeHold (recording
    /// who won is independent of whether a dispute on some other match is
    /// still blocking final distribution); rejected in any other state.
    /// winners.len() must equal the prize_splits length recorded at init().
    pub fn set_winners(env: Env, caller: Address, winners: Vec<Address>) -> Result<(), Error> {
        caller.require_auth();

        let admin = Self::require_admin(&env)?;
        if caller != admin {
            return Err(Error::Unauthorized);
        }

        let current = Self::current_state(&env)?;
        if current != EscrowState::Locked && current != EscrowState::DisputeHold {
            return Err(Error::InvalidStateTransition);
        }

        let prize_splits: Vec<u32> =
            env.storage().instance().get(&DataKey::PrizeSplits).ok_or(Error::NotInitialized)?;
        if winners.is_empty() || winners.len() != prize_splits.len() {
            return Err(Error::InvalidWinners);
        }

        env.storage().instance().set(&DataKey::Winners, &winners);

        WinnersSet { winners }.publish(&env);

        Ok(())
    }

    /// Admin-only. Preconditions: state == Locked (not DisputeHold — see
    /// set_dispute_hold in VK-8), winners already recorded. Transitions
    /// Locked -> Distributable.
    pub fn mark_distributable(env: Env, caller: Address) -> Result<(), Error> {
        caller.require_auth();

        let admin = Self::require_admin(&env)?;
        if caller != admin {
            return Err(Error::Unauthorized);
        }

        let current = Self::current_state(&env)?;
        if current == EscrowState::DisputeHold {
            return Err(Error::DisputeHoldActive);
        }
        if current != EscrowState::Locked {
            return Err(Error::InvalidStateTransition);
        }

        if !env.storage().instance().has(&DataKey::Winners) {
            return Err(Error::WinnersNotSet);
        }

        env.storage().instance().set(&DataKey::State, &EscrowState::Distributable);

        Ok(())
    }

    /// Permissionless once Distributable — no require_auth, by design (see
    /// module docs). Computes each rank's payout from the *actual* balance at
    /// distribution time (not committed_amount), transfers to recorded
    /// winners and the platform fee (fixed at init()) to fee_recipient, then
    /// transitions to Settled. A second call after Settled reverts with
    /// InvalidStateTransition rather than double-paying (idempotent).
    pub fn distribute(env: Env) -> Result<(), Error> {
        Self::require_state(&env, EscrowState::Distributable)?;

        let storage = env.storage().instance();
        let balance = Self::balance(&env);
        let platform_fee_bps: u32 =
            storage.get(&DataKey::PlatformFeeBps).ok_or(Error::NotInitialized)?;
        let fee_recipient: Address =
            storage.get(&DataKey::FeeRecipient).ok_or(Error::NotInitialized)?;
        let prize_splits: Vec<u32> =
            storage.get(&DataKey::PrizeSplits).ok_or(Error::NotInitialized)?;
        let winners: Vec<Address> = storage.get(&DataKey::Winners).ok_or(Error::WinnersNotSet)?;
        let asset: Address = storage.get(&DataKey::Asset).ok_or(Error::NotInitialized)?;

        let fee = balance
            .checked_mul(platform_fee_bps as i128)
            .ok_or(Error::Overflow)?
            .checked_div(10_000)
            .ok_or(Error::Overflow)?;
        let remaining = balance.checked_sub(fee).ok_or(Error::Overflow)?;

        let mut payouts: Vec<i128> = Vec::new(&env);
        let mut paid_out: i128 = 0;
        for pct in prize_splits.iter() {
            let payout = remaining
                .checked_mul(pct as i128)
                .ok_or(Error::Overflow)?
                .checked_div(100)
                .ok_or(Error::Overflow)?;
            payouts.push_back(payout);
            paid_out = paid_out.checked_add(payout).ok_or(Error::Overflow)?;
        }

        // Integer-division dust (from the percentage splits not dividing
        // remaining evenly) goes to rank 1, per PRD 4.1.1's rounding/dust
        // mitigation: "assign remainder (dust) to a defined rank (e.g. 1st)
        // so sum(payouts)+fee == pot exactly."
        let dust = remaining.checked_sub(paid_out).ok_or(Error::Overflow)?;
        let first = payouts.get(0).ok_or(Error::InvalidWinners)?;
        payouts.set(0, first.checked_add(dust).ok_or(Error::Overflow)?);

        // Checks-effects-interactions: settle state and zero the internal
        // ledger before any transfer, per PRD 4.1.1 — so even though
        // Soroban's execution model doesn't allow classic EVM-style
        // reentrancy, the escrow can never be observed in Distributable
        // state with funds already partially paid out, and get_pot() can
        // never report a stale nonzero balance after settlement (mirrors
        // refund()'s same zero-out step).
        env.storage().instance().set(&DataKey::State, &EscrowState::Settled);
        env.storage().instance().set(&DataKey::Balance, &0i128);

        let token_client = token::Client::new(&env, &asset);
        let contract_address = env.current_contract_address();
        for (winner, payout) in winners.iter().zip(payouts.iter()) {
            if payout > 0 {
                token_client.transfer(&contract_address, &winner, &payout);
            }
        }
        if fee > 0 {
            token_client.transfer(&contract_address, &fee_recipient, &fee);
        }

        Distributed { payouts, fee }.publish(&env);

        Ok(())
    }

    pub fn get_winners(env: Env) -> Result<Vec<Address>, Error> {
        env.storage().instance().get(&DataKey::Winners).ok_or(Error::WinnersNotSet)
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
        let current = Self::current_state(env)?;
        if current != expected {
            return Err(Error::InvalidStateTransition);
        }
        Ok(())
    }

    fn current_state(env: &Env) -> Result<EscrowState, Error> {
        env.storage().instance().get(&DataKey::State).ok_or(Error::NotInitialized)
    }

    /// Transfers `amount` of the escrow's asset from `from` into this
    /// contract, then updates balance and this contributor's own running
    /// total using checked arithmetic. That per-address total (keyed by
    /// `Contribution(from)`) is all claim_refund() needs later — there is no
    /// separate list of contributors to maintain or bound, since refund is
    /// pull-based (each address claims its own entry) rather than a batch
    /// loop over everyone. Checks-effects-interactions: the transfer happens
    /// before the storage writes because it is the only fallible external
    /// call and we want it to revert the whole transaction on failure before
    /// any state is persisted — the storage writes that follow are local
    /// effects, not further external calls, so there is no reentrancy
    /// exposure from ordering them after.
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
        let prior: i128 = env.storage().persistent().get(&key).unwrap_or(0i128);
        let new_contribution = prior.checked_add(amount).ok_or(Error::Overflow)?;
        env.storage().persistent().set(&key, &new_contribution);
        env.storage().persistent().extend_ttl(
            &key,
            CONTRIBUTION_TTL_THRESHOLD,
            CONTRIBUTION_TTL_EXTEND_TO,
        );

        Ok(())
    }
}

#[cfg(test)]
mod test;
