#![cfg(test)]
// Amounts below are grouped as `<whole>_<7-decimal-stroops>` (e.g. `1_500_0000000`
// reads as 1500.0000000) to match Stellar's native asset precision, not clippy's
// thousands-grouping convention.
#![allow(clippy::inconsistent_digit_grouping)]

use crate::{Error, EscrowState, TournamentEscrow, TournamentEscrowClient};
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env,
};

fn create_token<'a>(env: &Env, admin: &Address) -> (TokenClient<'a>, StellarAssetClient<'a>) {
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    (TokenClient::new(env, &sac.address()), StellarAssetClient::new(env, &sac.address()))
}

struct Setup {
    env: Env,
    client: TournamentEscrowClient<'static>,
    admin: Address,
    organizer: Address,
    token: TokenClient<'static>,
    token_admin: StellarAssetClient<'static>,
    committed_amount: i128,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let asset_admin = Address::generate(&env);
    let (token, token_admin) = create_token(&env, &asset_admin);

    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let committed_amount: i128 = 1_000_0000000; // 1000.0000000 in 7-decimal stroops
    client.init(
        &admin,
        &organizer,
        &token.address,
        &vec![&env, 70u32, 20u32, 10u32],
        &committed_amount,
    );

    Setup { env, client, admin, organizer, token, token_admin, committed_amount }
}

#[test]
fn init_sets_funding_state_and_zero_balance() {
    let s = setup();
    assert_eq!(s.client.get_state(), EscrowState::Funding);
    assert_eq!(s.client.get_pot(), 0);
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
    );
    assert_eq!(result, Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn init_rejects_prize_splits_not_summing_to_100() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let (token, _) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let result =
        client.try_init(&admin, &organizer, &token.address, &vec![&env, 70u32, 20u32], &1000i128);
    assert_eq!(result, Err(Ok(Error::InvalidPrizeSplits)));
}

#[test]
fn init_rejects_non_positive_committed_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let organizer = Address::generate(&env);
    let (token, _) = create_token(&env, &Address::generate(&env));
    let contract_id = env.register(TournamentEscrow, ());
    let client = TournamentEscrowClient::new(&env, &contract_id);

    let result = client.try_init(&admin, &organizer, &token.address, &vec![&env, 100u32], &0i128);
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
