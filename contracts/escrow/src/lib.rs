#![no_std]
//! TournamentEscrow contract skeleton (monorepo scaffold, VK-1).
//! State machine, init/funding/distribution logic implemented starting VK-6.

use soroban_sdk::{contract, contractimpl, Env};

#[contract]
pub struct TournamentEscrow;

#[contractimpl]
impl TournamentEscrow {
    /// Placeholder to smoke-test the wasm32 build; replaced by init() in VK-6.
    pub fn version(_env: Env) -> u32 {
        1
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::Env;

    #[test]
    fn version_returns_one() {
        let env = Env::default();
        let id = env.register(TournamentEscrow, ());
        let client = TournamentEscrowClient::new(&env, &id);
        assert_eq!(client.version(), 1);
    }
}
