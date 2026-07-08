#![cfg(test)]
// Amounts below are grouped as `<whole>_<7-decimal-stroops>` (e.g. `1_500_0000000`
// reads as 1500.0000000) to match Stellar's native asset precision, not clippy's
// thousands-grouping convention.
#![allow(clippy::inconsistent_digit_grouping)]

extern crate std;

use crate::{Error, EscrowState, TournamentEscrow, TournamentEscrowClient};
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Vec,
};

const DEFAULT_COMMITTED_AMOUNT: i128 = 1_000_0000000; // 1000.0000000, 7-decimal stroops
const DEFAULT_PLATFORM_FEE_BPS: u32 = 150; // 1.5%

fn create_token<'a>(env: &Env, admin: &Address) -> (TokenClient<'a>, StellarAssetClient<'a>) {
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    (TokenClient::new(env, &sac.address()), StellarAssetClient::new(env, &sac.address()))
}

struct Setup {
    env: Env,
    client: TournamentEscrowClient<'static>,
    admin: Address,
    organizer: Address,
    fee_recipient: Address,
    platform_fee_bps: u32,
    token: TokenClient<'static>,
    token_admin: StellarAssetClient<'static>,
    committed_amount: i128,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let asset_admin = Address::generate(&env);
    let (token, token_admin) = create_token(&env, &asset_admin);

    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let committed_amount = DEFAULT_COMMITTED_AMOUNT;
    let platform_fee_bps = DEFAULT_PLATFORM_FEE_BPS;
    client.init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 70u32, 20u32, 10u32],
        &committed_amount,
        &platform_fee_bps,
        &fee_recipient,
    );

    Setup {
        env,
        client,
        admin,
        organizer,
        fee_recipient,
        platform_fee_bps,
        token,
        token_admin,
        committed_amount,
    }
}

/// Advances a fresh setup through fund -> lock -> set_winners ->
/// mark_distributable for the given pot size, returning the winner addresses
/// in rank order alongside the setup. Shared by all distribute() tests.
fn setup_distributable(pot: i128) -> (Setup, Vec<Address>) {
    let s = setup();
    s.token_admin.mint(&s.organizer, &pot);
    s.client.fund(&s.organizer, &pot);
    s.client.lock(&s.organizer);

    let winners = vec![
        &s.env,
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    ];
    s.client.set_winners(&s.admin, &winners);
    s.client.mark_distributable(&s.admin);

    (s, winners)
}

#[test]
fn init_sets_funding_state_and_zero_balance() {
    let s = setup();
    assert_eq!(s.client.get_state(), EscrowState::Funding);
    assert_eq!(s.client.get_pot(), 0);
}

#[test]
fn init_rejects_platform_fee_over_10000_bps() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let (token, _) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let result = client.try_init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 100u32],
        &1000i128,
        &10_001u32,
        &fee_recipient,
    );
    assert_eq!(result, Err(Ok(Error::InvalidPlatformFee)));
}

#[test]
fn double_init_is_rejected() {
    let s = setup();
    let result = s.client.try_init(
        &s.admin,
        &s.organizer,
        &s.token.address,
        &vec![&s.env, 100u32],
        &s.committed_amount,
        &s.platform_fee_bps,
        &s.fee_recipient,
    );
    assert_eq!(result, Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn init_rejects_prize_splits_not_summing_to_100() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let (token, _) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let result = client.try_init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 70u32, 20u32],
        &1000i128,
        &150u32,
        &fee_recipient,
    );
    assert_eq!(result, Err(Ok(Error::InvalidPrizeSplits)));
}

#[test]
fn init_rejects_non_positive_committed_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let (token, _) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let result = client.try_init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 100u32],
        &0i128,
        &150u32,
        &fee_recipient,
    );
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));
}

#[test]
fn fund_transfers_real_tokens_and_increments_balance() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &500_0000000);

    s.client.fund(&s.organizer, &300_0000000);

    assert_eq!(s.client.get_pot(), 300_0000000);
    assert_eq!(s.token.balance(&s.organizer), 200_0000000);
    assert_eq!(s.token.balance(&s.client.address), 300_0000000);
    // state must NOT auto-transition on fund() alone.
    assert_eq!(s.client.get_state(), EscrowState::Funding);
}

#[test]
fn fund_rejects_non_organizer_caller() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    s.token_admin.mint(&stranger, &100_0000000);

    let result = s.client.try_fund(&stranger, &50_0000000);
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
}

#[test]
fn fund_rejects_non_positive_amount() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &100_0000000);
    let result = s.client.try_fund(&s.organizer, &0i128);
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));
}

#[test]
fn fund_rejects_overflowing_balance() {
    let s = setup();

    // Directly seed a near-max balance in storage (bypassing the token
    // transfer path, which cannot realistically move i128::MAX-scale amounts
    // through the SAC) so the escrow's own checked_add guard is exercised in
    // isolation from the token contract's own balance limits.
    s.env.as_contract(&s.client.address, || {
        s.env.storage().instance().set(&crate::DataKey::Balance, &(i128::MAX - 5));
    });

    s.token_admin.mint(&s.organizer, &10i128);
    let result = s.client.try_fund(&s.organizer, &10i128);
    assert_eq!(result, Err(Ok(Error::Overflow)));
}

#[test]
fn deposit_entry_accepts_any_participant_and_accumulates() {
    let s = setup();
    let alice = Address::generate(&s.env);
    let bob = Address::generate(&s.env);
    s.token_admin.mint(&alice, &100_0000000);
    s.token_admin.mint(&bob, &100_0000000);

    s.client.deposit_entry(&alice, &100_0000000);
    s.client.deposit_entry(&bob, &100_0000000);

    assert_eq!(s.client.get_pot(), 200_0000000);
    assert_eq!(s.token.balance(&s.client.address), 200_0000000);
}

#[test]
fn deposit_entry_rejects_non_positive_amount() {
    let s = setup();
    let alice = Address::generate(&s.env);
    s.token_admin.mint(&alice, &100_0000000);
    let result = s.client.try_deposit_entry(&alice, &0i128);
    assert_eq!(result, Err(Ok(Error::InvalidAmount)));
}

#[test]
fn deposits_past_committed_amount_are_accepted() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &2_000_0000000);

    // committed_amount is 1000.0000000 — fund well past it.
    s.client.fund(&s.organizer, &1_500_0000000);

    assert_eq!(s.client.get_pot(), 1_500_0000000);
    assert_eq!(s.client.get_state(), EscrowState::Funding);
}

#[test]
fn lock_requires_balance_at_least_committed_amount() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &500_0000000);
    s.client.fund(&s.organizer, &500_0000000); // below committed_amount

    let result = s.client.try_lock(&s.organizer);
    assert_eq!(result, Err(Ok(Error::InsufficientBalance)));
    assert_eq!(s.client.get_state(), EscrowState::Funding);
}

#[test]
fn lock_transitions_to_locked_when_organizer_calls() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);

    s.client.lock(&s.organizer);

    assert_eq!(s.client.get_state(), EscrowState::Locked);
}

#[test]
fn lock_transitions_to_locked_when_admin_calls() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);

    s.client.lock(&s.admin);

    assert_eq!(s.client.get_state(), EscrowState::Locked);
}

#[test]
fn lock_rejects_unauthorized_caller() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);

    let stranger = Address::generate(&s.env);
    let result = s.client.try_lock(&stranger);
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
    assert_eq!(s.client.get_state(), EscrowState::Funding);
}

#[test]
fn lock_rejects_double_lock() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let result = s.client.try_lock(&s.organizer);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn fund_and_deposit_entry_rejected_once_locked() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    s.token_admin.mint(&s.organizer, &10_0000000);
    let result = s.client.try_fund(&s.organizer, &10_0000000);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));

    let alice = Address::generate(&s.env);
    s.token_admin.mint(&alice, &10_0000000);
    let result = s.client.try_deposit_entry(&alice, &10_0000000);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

// --- VK-7: set_winners / mark_distributable / distribute -------------------

#[test]
fn set_winners_rejects_non_admin_caller() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let winners = vec![&s.env, s.organizer.clone(), s.organizer.clone(), s.organizer.clone()];
    let result = s.client.try_set_winners(&s.organizer, &winners);
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
}

#[test]
fn set_winners_rejects_length_mismatch_with_prize_splits() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let winners = vec![&s.env, s.organizer.clone()]; // splits has 3 ranks, not 1
    let result = s.client.try_set_winners(&s.admin, &winners);
    assert_eq!(result, Err(Ok(Error::InvalidWinners)));
}

#[test]
fn set_winners_rejects_before_locked() {
    let s = setup();
    let winners = vec![&s.env, s.organizer.clone(), s.organizer.clone(), s.organizer.clone()];
    let result = s.client.try_set_winners(&s.admin, &winners);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn set_winners_stores_and_is_readable() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let winners = vec![
        &s.env,
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    ];
    s.client.set_winners(&s.admin, &winners);

    assert_eq!(s.client.get_winners(), winners);
}

#[test]
fn set_winners_allowed_during_dispute_hold() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);
    s.client.set_dispute_hold(&s.admin, &true);

    let winners = vec![
        &s.env,
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    ];
    s.client.set_winners(&s.admin, &winners);

    assert_eq!(s.client.get_winners(), winners);
    // Recording winners is bookkeeping only — it must not itself clear the
    // dispute hold or otherwise change state.
    assert_eq!(s.client.get_state(), EscrowState::DisputeHold);
}

#[test]
fn mark_distributable_rejects_non_admin() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);
    let winners = vec![&s.env, s.organizer.clone(), s.organizer.clone(), s.organizer.clone()];
    s.client.set_winners(&s.admin, &winners);

    let result = s.client.try_mark_distributable(&s.organizer);
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
}

#[test]
fn mark_distributable_rejects_without_winners_set() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let result = s.client.try_mark_distributable(&s.admin);
    assert_eq!(result, Err(Ok(Error::WinnersNotSet)));
}

#[test]
fn mark_distributable_rejects_when_not_locked() {
    let s = setup(); // still Funding
    let result = s.client.try_mark_distributable(&s.admin);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn mark_distributable_transitions_state() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);
    let winners = vec![&s.env, s.organizer.clone(), s.organizer.clone(), s.organizer.clone()];
    s.client.set_winners(&s.admin, &winners);

    s.client.mark_distributable(&s.admin);

    assert_eq!(s.client.get_state(), EscrowState::Distributable);
}

#[test]
fn distribute_rejects_when_not_distributable() {
    let s = setup();
    let result = s.client.try_distribute();
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn distribute_pays_winners_and_fee_from_committed_amount() {
    let (s, winners) = setup_distributable(DEFAULT_COMMITTED_AMOUNT);
    let pot = DEFAULT_COMMITTED_AMOUNT;
    let fee = pot * DEFAULT_PLATFORM_FEE_BPS as i128 / 10_000;
    let remaining = pot - fee;
    let payout0 = remaining * 70 / 100;
    let payout1 = remaining * 20 / 100;
    let payout2 = remaining * 10 / 100;
    let dust = remaining - (payout0 + payout1 + payout2);

    s.client.distribute();

    assert_eq!(s.client.get_state(), EscrowState::Settled);
    assert_eq!(s.token.balance(&winners.get(0).unwrap()), payout0 + dust);
    assert_eq!(s.token.balance(&winners.get(1).unwrap()), payout1);
    assert_eq!(s.token.balance(&winners.get(2).unwrap()), payout2);
    assert_eq!(s.token.balance(&s.fee_recipient), fee);
    assert_eq!(s.token.balance(&s.client.address), 0);
}

#[test]
fn distribute_invariant_holds_when_pot_exceeds_committed_amount() {
    // Design note from VK-7 review: distribute() must compute payouts from
    // the *actual* balance, not committed_amount, so an over-funded pot
    // (organizer top-up / over-collected entry fees) never leaves surplus
    // stranded in the contract.
    let overfunded_pot: i128 = 1_700_0000000; // committed_amount is 1000.0000000
    let (s, winners) = setup_distributable(overfunded_pot);

    s.client.distribute();

    let fee = overfunded_pot * DEFAULT_PLATFORM_FEE_BPS as i128 / 10_000;
    let remaining = overfunded_pot - fee;
    let payout0 = remaining * 70 / 100;
    let payout1 = remaining * 20 / 100;
    let payout2 = remaining * 10 / 100;
    let dust = remaining - (payout0 + payout1 + payout2);

    // Invariant (PRD 4.1.1): sum(payouts) + fee == pot, exactly, even though
    // pot > committed_amount. No dust or surplus left in the contract.
    assert_eq!(s.token.balance(&winners.get(0).unwrap()), payout0 + dust);
    assert_eq!(s.token.balance(&winners.get(1).unwrap()), payout1);
    assert_eq!(s.token.balance(&winners.get(2).unwrap()), payout2);
    assert_eq!(s.token.balance(&s.fee_recipient), fee);
    assert_eq!(
        (payout0 + dust) + payout1 + payout2 + fee,
        overfunded_pot,
        "sum(payouts) + fee must equal the actual pot, not committed_amount"
    );
    assert_eq!(s.token.balance(&s.client.address), 0, "no surplus left stranded in the contract");
}

#[test]
fn distribute_with_single_rank_split_has_zero_dust() {
    // Degenerate case: a single winner-take-all rank. remaining divides
    // evenly (100/100), so dust must be exactly zero and the sole winner
    // gets the entire remaining balance.
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let (token, token_admin) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let committed_amount = 1_000_0000000i128;
    client.init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 100u32],
        &committed_amount,
        &DEFAULT_PLATFORM_FEE_BPS,
        &fee_recipient,
    );
    token_admin.mint(&organizer, &committed_amount);
    client.fund(&organizer, &committed_amount);
    client.lock(&organizer);
    let winner = Address::generate(&env);
    client.set_winners(&admin, &vec![&env, winner.clone()]);
    client.mark_distributable(&admin);

    client.distribute();

    let fee = committed_amount * DEFAULT_PLATFORM_FEE_BPS as i128 / 10_000;
    let remaining = committed_amount - fee;
    assert_eq!(token.balance(&winner), remaining);
    assert_eq!(token.balance(&fee_recipient), fee);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn distribute_with_zero_platform_fee_skips_fee_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let (token, token_admin) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let committed_amount = 1_000_0000000i128;
    client.init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 100u32],
        &committed_amount,
        &0u32, // zero platform fee
        &fee_recipient,
    );
    token_admin.mint(&organizer, &committed_amount);
    client.fund(&organizer, &committed_amount);
    client.lock(&organizer);
    let winner = Address::generate(&env);
    client.set_winners(&admin, &vec![&env, winner.clone()]);
    client.mark_distributable(&admin);

    client.distribute();

    assert_eq!(token.balance(&winner), committed_amount);
    assert_eq!(token.balance(&fee_recipient), 0);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn distribute_is_idempotent_second_call_reverts() {
    let (s, _winners) = setup_distributable(DEFAULT_COMMITTED_AMOUNT);
    s.client.distribute();

    let result = s.client.try_distribute();
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn distribute_is_permissionless_no_auth_required() {
    let (s, _winners) = setup_distributable(DEFAULT_COMMITTED_AMOUNT);

    // Clear all mocked auths to prove distribute() truly requires none — if
    // it secretly called require_auth on anything, this would panic instead
    // of succeeding.
    s.env.set_auths(&[]);
    s.client.distribute();

    assert_eq!(s.client.get_state(), EscrowState::Settled);
}

// --- VK-8: set_dispute_hold / refund ----------------------------------------

#[test]
fn set_dispute_hold_rejects_non_admin() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let result = s.client.try_set_dispute_hold(&s.organizer, &true);
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
}

#[test]
fn set_dispute_hold_true_requires_locked_state() {
    let s = setup(); // still Funding
    let result = s.client.try_set_dispute_hold(&s.admin, &true);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn set_dispute_hold_toggles_locked_and_dispute_hold() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    s.client.set_dispute_hold(&s.admin, &true);
    assert_eq!(s.client.get_state(), EscrowState::DisputeHold);

    s.client.set_dispute_hold(&s.admin, &false);
    assert_eq!(s.client.get_state(), EscrowState::Locked);
}

#[test]
fn set_dispute_hold_false_rejects_when_not_on_hold() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    let result = s.client.try_set_dispute_hold(&s.admin, &false);
    assert_eq!(result, Err(Ok(Error::NotInDisputeHold)));
}

#[test]
fn mark_distributable_blocked_while_dispute_hold_active() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);
    let winners = vec![&s.env, s.organizer.clone(), s.organizer.clone(), s.organizer.clone()];
    s.client.set_winners(&s.admin, &winners);
    s.client.set_dispute_hold(&s.admin, &true);

    let result = s.client.try_mark_distributable(&s.admin);
    assert_eq!(result, Err(Ok(Error::DisputeHoldActive)));

    // Clearing the hold unblocks it again.
    s.client.set_dispute_hold(&s.admin, &false);
    s.client.mark_distributable(&s.admin);
    assert_eq!(s.client.get_state(), EscrowState::Distributable);
}

#[test]
fn refund_rejects_unauthorized_caller() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &500_0000000);
    s.client.fund(&s.organizer, &500_0000000);

    let stranger = Address::generate(&s.env);
    let result = s.client.try_refund(&stranger);
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
}

#[test]
fn refund_rejects_once_distributable() {
    let (s, _winners) = setup_distributable(DEFAULT_COMMITTED_AMOUNT);
    let result = s.client.try_refund(&s.organizer);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn refund_returns_exact_contributions_from_funding_state() {
    let s = setup();
    let alice = Address::generate(&s.env);
    let bob = Address::generate(&s.env);
    s.token_admin.mint(&s.organizer, &400_0000000);
    s.token_admin.mint(&alice, &100_0000000);
    s.token_admin.mint(&bob, &250_0000000);

    s.client.fund(&s.organizer, &400_0000000);
    s.client.deposit_entry(&alice, &100_0000000);
    s.client.deposit_entry(&bob, &250_0000000);
    assert_eq!(s.client.get_pot(), 750_0000000);

    s.client.refund(&s.admin);

    assert_eq!(s.client.get_state(), EscrowState::Refunded);
    assert_eq!(s.client.get_pot(), 0);
    // Each payer gets back exactly what they put in — full balance restored.
    assert_eq!(s.token.balance(&s.organizer), 400_0000000);
    assert_eq!(s.token.balance(&alice), 100_0000000);
    assert_eq!(s.token.balance(&bob), 250_0000000);
    assert_eq!(s.token.balance(&s.client.address), 0);
}

#[test]
fn refund_allowed_from_locked_state_by_organizer() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);

    s.client.refund(&s.organizer);

    assert_eq!(s.client.get_state(), EscrowState::Refunded);
    assert_eq!(s.token.balance(&s.organizer), s.committed_amount);
}

#[test]
fn refund_rejects_while_dispute_hold_active() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.lock(&s.organizer);
    s.client.set_dispute_hold(&s.admin, &true);

    let result = s.client.try_refund(&s.organizer);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn refund_is_idempotent_second_call_reverts() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &s.committed_amount);
    s.client.fund(&s.organizer, &s.committed_amount);
    s.client.refund(&s.organizer);

    let result = s.client.try_refund(&s.organizer);
    assert_eq!(result, Err(Ok(Error::InvalidStateTransition)));
}

#[test]
fn distribute_zeroes_internal_balance_after_settlement() {
    // Regression test: distribute() must zero the internal Balance ledger
    // (mirroring refund()'s own zero-out) — otherwise get_pot() reports a
    // stale, incorrect nonzero balance forever after settlement, even though
    // the real token balance is correctly drained to zero.
    let (s, _winners) = setup_distributable(DEFAULT_COMMITTED_AMOUNT);
    s.client.distribute();

    assert_eq!(s.client.get_pot(), 0);
    assert_eq!(s.token.balance(&s.client.address), 0);
}

// --- Contributors-list bound (holistic review follow-up) --------------------

#[test]
fn contributors_list_is_capped_and_further_deposits_are_rejected() {
    let s = setup();

    // Fill the contributor list to MAX_CONTRIBUTORS (33) via deposit_entry —
    // this alone must not be reachable through any legitimate off-chain flow
    // (max_participants tops out at 32 per PRD 5.3), so this test simulates a
    // caller bypassing the app entirely and hitting the contract directly.
    for _ in 0..crate::MAX_CONTRIBUTORS {
        let participant = Address::generate(&s.env);
        s.token_admin.mint(&participant, &1_0000000);
        s.client.deposit_entry(&participant, &1_0000000);
    }

    // The 34th distinct address must be rejected — the cap is enforced
    // on-chain, independent of any off-chain max_participants check.
    let one_too_many = Address::generate(&s.env);
    s.token_admin.mint(&one_too_many, &1_0000000);
    let result = s.client.try_deposit_entry(&one_too_many, &1_0000000);
    assert_eq!(result, Err(Ok(Error::ParticipantCapReached)));
}

#[test]
fn contributors_cap_counts_organizer_and_participants_together() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &1_0000000);
    s.client.fund(&s.organizer, &1_0000000); // organizer takes 1 of the 33 slots

    for _ in 0..(crate::MAX_CONTRIBUTORS - 1) {
        let participant = Address::generate(&s.env);
        s.token_admin.mint(&participant, &1_0000000);
        s.client.deposit_entry(&participant, &1_0000000);
    }

    let one_too_many = Address::generate(&s.env);
    s.token_admin.mint(&one_too_many, &1_0000000);
    let result = s.client.try_deposit_entry(&one_too_many, &1_0000000);
    assert_eq!(result, Err(Ok(Error::ParticipantCapReached)));
}

#[test]
fn repeated_topups_from_the_same_address_do_not_consume_extra_cap_slots() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &100_0000000);

    // Ten separate fund() calls from the same (organizer) address must only
    // ever occupy one Contributors slot, not ten — the cap is per distinct
    // address, not per deposit call.
    for _ in 0..10 {
        s.client.fund(&s.organizer, &1_0000000);
    }

    // All remaining slots are still free for distinct participants.
    for _ in 0..(crate::MAX_CONTRIBUTORS - 1) {
        let participant = Address::generate(&s.env);
        s.token_admin.mint(&participant, &1_0000000);
        s.client.deposit_entry(&participant, &1_0000000);
    }

    // 10 organizer top-ups of 1_0000000 each, plus (MAX_CONTRIBUTORS - 1)
    // participant deposits of 1_0000000 each.
    let expected = 10i128 * 1_0000000 + (crate::MAX_CONTRIBUTORS as i128 - 1) * 1_0000000;
    assert_eq!(s.client.get_pot(), expected);
}

/// Diagnostic only, not part of the regular suite — run explicitly with
/// `cargo test --features testutils -- --ignored --nocapture`. Empirically
/// walks the resource cost of refund() as contributor count grows, to find
/// where a single-invocation loop stops being safe. Measured results (default
/// cost model, this soroban-sdk version): cpu_insns scales roughly linearly
/// at ~275K/contributor (n=4 -> 1.10M, n=8 -> 2.09M, n=16 -> 4.31M, n=24 ->
/// 6.76M, n=28 -> 8.06M), then n=32 fails outright with
/// `HostError: Error(Budget, ExceededLimit)` (raised from auth.rs — the
/// per-transfer authorization overhead, not the arithmetic, is what breaks
/// the budget, so a bigger constant alone can't fix this). This is why
/// MAX_CONTRIBUTORS is capped at 17, not 33 — see its doc comment.
#[test]
#[ignore]
fn probe_refund_budget_curve() {
    for n in [4u32, 8, 12, 16, 20, 24, 28, 32, 33] {
        let s = setup();
        for _ in 0..n {
            let participant = Address::generate(&s.env);
            s.token_admin.mint(&participant, &1_0000000);
            s.client.deposit_entry(&participant, &1_0000000);
        }
        s.env.cost_estimate().budget().reset_default();
        s.client.refund(&s.admin);
        let cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
        let mem = s.env.cost_estimate().budget().memory_bytes_cost();
        std::println!("n={n} cpu_insns={cpu} mem_bytes={mem}");
    }
}

#[test]
fn refund_at_max_contributors_completes_within_resource_budget() {
    let s = setup();
    s.token_admin.mint(&s.organizer, &1_0000000);
    s.client.fund(&s.organizer, &1_0000000);
    for _ in 0..(crate::MAX_CONTRIBUTORS - 1) {
        let participant = Address::generate(&s.env);
        s.token_admin.mint(&participant, &1_0000000);
        s.client.deposit_entry(&participant, &1_0000000);
    }

    s.env.cost_estimate().budget().reset_default();
    s.client.refund(&s.organizer);
    let cpu_insns = s.env.cost_estimate().budget().cpu_instruction_cost();

    assert_eq!(s.client.get_state(), EscrowState::Refunded);
    assert_eq!(s.token.balance(&s.client.address), 0);
    // Empirically (see probe_refund_budget_curve), refund()'s single-
    // invocation loop starts failing the default cost-model budget somewhere
    // between 28 and 32 contributors. MAX_CONTRIBUTORS (17) stays well clear
    // of that wall with margin. This assertion catches a regression if
    // MAX_CONTRIBUTORS is ever raised without re-verifying against the real
    // wall — do not "fix" a future failure here by loosening this bound
    // without re-running probe_refund_budget_curve first.
    assert!(
        cpu_insns < 10_000_000,
        "refund() at MAX_CONTRIBUTORS used {cpu_insns} CPU instructions, expected well under 10,000,000"
    );
}

// --- Uninitialized-contract view calls ---------------------------------

#[test]
fn get_state_on_uninitialized_contract_errors() {
    let env = Env::default();
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    assert_eq!(client.try_get_state(), Err(Ok(Error::NotInitialized)));
}

#[test]
fn get_pot_on_uninitialized_contract_errors() {
    let env = Env::default();
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    assert_eq!(client.try_get_pot(), Err(Ok(Error::NotInitialized)));
}

#[test]
fn get_winners_before_set_winners_errors() {
    let s = setup();
    assert_eq!(s.client.try_get_winners(), Err(Ok(Error::WinnersNotSet)));
}
