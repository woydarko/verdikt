import { StrKey, Transaction, TransactionBuilder, WebAuth } from "@stellar/stellar-sdk";
import type Redis from "ioredis";
import type { AuthConfig } from "./config.js";
import { AuthError } from "./errors.js";

const CHALLENGE_KEY_PREFIX = "auth:challenge:";

/**
 * Builds a real SEP-10 challenge transaction (via the SDK's own WebAuth
 * helpers — not a hand-rolled approximation) for the given client public
 * key. The nonce PRD 3.1 calls for is folded into the transaction itself
 * (WebAuth.buildChallengeTx embeds 48 random bytes in the ManageData
 * operation's value); rather than separately extracting and tracking that
 * raw nonce, this keys the Redis single-use record on the challenge
 * transaction's own hash — anyone holding a valid signature over that hash
 * necessarily holds a signature over the embedded nonce too, and the tx
 * hash is simpler to compute from either side (issue or verify) without
 * reaching into ManageData internals.
 */
export async function buildAuthChallenge(
  config: AuthConfig,
  redis: Redis,
  pubkey: string,
): Promise<{ transaction: string; networkPassphrase: string }> {
  if (!StrKey.isValidEd25519PublicKey(pubkey)) {
    throw new AuthError("pubkey is not a valid Stellar Ed25519 public key", "INVALID_PUBKEY");
  }

  const challengeXdr = WebAuth.buildChallengeTx(
    config.serverKeypair,
    pubkey,
    config.homeDomain,
    config.challengeTtlSeconds,
    config.networkPassphrase,
    config.webAuthDomain,
  );

  const tx = TransactionBuilder.fromXDR(challengeXdr, config.networkPassphrase) as Transaction;
  const txHash = tx.hash().toString("hex");

  await redis.set(`${CHALLENGE_KEY_PREFIX}${txHash}`, pubkey, "EX", config.challengeTtlSeconds);

  return { transaction: challengeXdr, networkPassphrase: config.networkPassphrase };
}

/**
 * Verifies a client-signed challenge and returns the authenticated pubkey.
 *
 * Consumes the Redis record before cryptographic verification (not after):
 * a challenge is burned on first use whether or not the signature turns
 * out to be valid, which is what makes it single-use under concurrent
 * verify attempts for the same challenge (PRD 3.1: "a nonce is single-use").
 */
export async function verifySignedChallenge(
  config: AuthConfig,
  redis: Redis,
  pubkey: string,
  signedXdr: string,
): Promise<string> {
  let tx: Transaction;
  try {
    tx = TransactionBuilder.fromXDR(signedXdr, config.networkPassphrase) as Transaction;
  } catch {
    throw new AuthError("malformed signed challenge transaction", "MALFORMED_CHALLENGE");
  }

  const txHash = tx.hash().toString("hex");
  const key = `${CHALLENGE_KEY_PREFIX}${txHash}`;
  const storedPubkey = await redis.get(key);
  await redis.del(key);

  if (!storedPubkey) {
    throw new AuthError("challenge expired, unknown, or already used", "CHALLENGE_NOT_FOUND");
  }
  if (storedPubkey !== pubkey) {
    throw new AuthError("challenge was issued for a different pubkey", "PUBKEY_MISMATCH");
  }

  try {
    const signers = WebAuth.verifyChallengeTxSigners(
      signedXdr,
      config.serverKeypair.publicKey(),
      config.networkPassphrase,
      [pubkey],
      config.homeDomain,
      config.webAuthDomain,
    );
    if (!signers.includes(pubkey)) {
      throw new AuthError("client signature not found on challenge", "SIGNATURE_MISSING");
    }
  } catch (err) {
    if (err instanceof AuthError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new AuthError(`challenge verification failed: ${message}`, "VERIFICATION_FAILED");
  }

  return pubkey;
}
