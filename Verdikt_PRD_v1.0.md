# Verdikt — Product Requirements Document

**Fair verdicts, locked prizes.**  
*AI-Moderated, Escrow-Secured Esports Tournaments on Stellar*

Version 1.0 · APAC Stellar Hackathon 2026 · Network: Stellar (Testnet)  
Track: Local Finance & Real-World Access · Audience: Coding agent (Claude Code) + engineering team

---

## Table of Contents

- [0. Hackathon Submission Context](#0-hackathon-submission-context)
- [1. Overview & Vision](#1-overview-vision)
  - [1.1 Product Description](#11-product-description)
  - [1.2 Value Proposition](#12-value-proposition)
  - [1.3 Target Users](#13-target-users)
  - [1.4 Business Goals & Success Metrics](#14-business-goals-success-metrics)
  - [1.5 Scope Boundaries (Hackathon MVP)](#15-scope-boundaries-hackathon-mvp)
- [2. Tech Stack](#2-tech-stack)
  - [2.1 Recommended Stack Summary](#21-recommended-stack-summary)
  - [2.2 Key Technology Decisions Explained](#22-key-technology-decisions-explained)
    - [2.2.1 Why Soroban escrow (not just claimable balances)](#221-why-soroban-escrow-not-just-claimable-balances)
    - [2.2.2 Why non-custodial wallets](#222-why-non-custodial-wallets)
    - [2.2.3 Why the AI runs server-side only](#223-why-the-ai-runs-server-side-only)
- [3. Application Flow](#3-application-flow)
  - [3.1 Onboarding & Authentication](#31-onboarding-authentication)
  - [3.2 Create Tournament & Fund Escrow](#32-create-tournament-fund-escrow)
  - [3.3 Join Tournament](#33-join-tournament)
  - [3.4 Bracket Generation & Match Progression](#34-bracket-generation-match-progression)
  - [3.5 Dispute & AI Moderation](#35-dispute-ai-moderation)
  - [3.6 Prize Distribution](#36-prize-distribution)
  - [3.7 Cancellation / Refund (pre-start)](#37-cancellation-refund-pre-start)
- [4. Security Architecture (Priority)](#4-security-architecture-priority)
  - [4.1 Smart Contract Security](#41-smart-contract-security)
    - [4.1.1 Common Vulnerabilities & Mitigations](#411-common-vulnerabilities-mitigations)
    - [4.1.2 Pre-Deployment Audit Checklist](#412-pre-deployment-audit-checklist)
  - [4.2 Private Key & Wallet Management](#42-private-key-wallet-management)
  - [4.3 Transaction Signing & Validation](#43-transaction-signing-validation)
  - [4.4 API Security](#44-api-security)
  - [4.5 Data Encryption](#45-data-encryption)
  - [4.6 Input Validation & Sanitization for On-Chain Interactions](#46-input-validation-sanitization-for-on-chain-interactions)
  - [4.7 Anti-Fraud & Anomaly Detection](#47-anti-fraud-anomaly-detection)
  - [4.8 Incident Response Plan](#48-incident-response-plan)
  - [4.9 Dependency & Supply-Chain Security](#49-dependency-supply-chain-security)
- [5. Screen List & UI Elements](#5-screen-list-ui-elements)
  - [5.1 Landing / Discover (/)](#51-landing-discover-)
  - [5.2 Wallet Connect Modal ((modal))](#52-wallet-connect-modal-modal)
  - [5.3 Create Tournament (/create)](#53-create-tournament-create)
  - [5.4 Tournament Detail (/t/:id)](#54-tournament-detail-tid)
  - [5.5 Bracket View (/t/:id (Bracket tab))](#55-bracket-view-tid-bracket-tab)
  - [5.6 Match Detail (drawer/modal) (/t/:id/m/:matchId)](#56-match-detail-drawermodal-tidmmatchid)
  - [5.7 Report Result Modal ((modal))](#57-report-result-modal-modal)
  - [5.8 Dispute Center (/t/:id (Disputes tab))](#58-dispute-center-tid-disputes-tab)
  - [5.9 File Dispute Form (modal) ((modal))](#59-file-dispute-form-modal-modal)
  - [5.10 Distribution / Payout ((modal or Tournament action))](#510-distribution-payout-modal-or-tournament-action)
  - [5.11 My Tournaments / Profile (/me)](#511-my-tournaments-profile-me)
  - [5.12 Admin Dashboard (/admin)](#512-admin-dashboard-admin)
- [6. Database Schema](#6-database-schema)
  - [6.1 On-Chain vs Off-Chain Data Policy](#61-on-chain-vs-off-chain-data-policy)
  - [6.2 Tables](#62-tables)
  - [6.3 Relationships & Indexing](#63-relationships-indexing)
- [7. API List](#7-api-list)
  - [7.1 Authentication](#71-authentication)
  - [7.2 Tournaments](#72-tournaments)
  - [7.3 Participation](#73-participation)
  - [7.4 Bracket & Matches](#74-bracket-matches)
  - [7.5 Disputes & AI](#75-disputes-ai)
  - [7.6 Distribution & Admin](#76-distribution-admin)
  - [7.7 Standard Response & Error Envelope](#77-standard-response-error-envelope)
- [8. Smart Contract Specs (Soroban Escrow)](#8-smart-contract-specs-soroban-escrow)
  - [8.1 State Machine](#81-state-machine)
  - [8.2 Functions](#82-functions)
  - [8.3 Events](#83-events)
  - [8.4 Access Control](#84-access-control)
  - [8.5 Upgrade Strategy](#85-upgrade-strategy)
- [9. Error Handling & Edge Cases](#9-error-handling-edge-cases)
  - [9.1 Blockchain-Specific Cases](#91-blockchain-specific-cases)
  - [9.2 Application Edge Cases](#92-application-edge-cases)
- [10. Testing Strategy](#10-testing-strategy)
  - [10.1 Test Layers](#101-test-layers)
  - [10.2 Definition of Done (per feature)](#102-definition-of-done-per-feature)
- [11. Deployment & Infrastructure](#11-deployment-infrastructure)
  - [11.1 Environments](#111-environments)
  - [11.2 CI/CD Pipeline (GitHub Actions)](#112-cicd-pipeline-github-actions)
  - [11.3 RPC / Node Infrastructure](#113-rpc-node-infrastructure)
  - [11.4 Monitoring & Observability](#114-monitoring-observability)
- [12. Task Breakdown for Linear](#12-task-breakdown-for-linear)
  - [12.1 Priority & Complexity Legend](#121-priority-complexity-legend)
  - [12.2 Task List](#122-task-list)
  - [12.3 Suggested Milestone Grouping](#123-suggested-milestone-grouping)
  - [12.4 Critical Path](#124-critical-path)

---

# 0. Hackathon Submission Context

This section captures the exact framing submitted to the APAC Stellar
Hackathon organizers (Rise In × Stellar). It exists so a coding agent
(or any new contributor) has the canonical, official description of
the project as registered with the hackathon, in addition to the
detailed engineering sections that follow. If any wording elsewhere in
this document ever seems to drift from this section, this section is
the source of truth for external-facing framing (pitch, submission
forms, judging materials); the later technical sections are the
source of truth for implementation detail.

## 0.1 Idea Submission Form Answers

**Project Name:** Verdikt

**Problem Statement:** Community and semi-pro esports tournaments
commonly face two trust problems: organizers hold the entire prize
pool, so participants have no guarantee the money actually exists and
will be paid out, and when a match result is disputed, the decision
rests entirely on the organizer, who may be biased or unresponsive.

**Proposed Solution:** Verdikt is a tournament management platform
that locks the prize pool (from the organizer and/or participant entry
fees) into a Stellar smart-contract escrow the moment a tournament is
created, so the organizer cannot withdraw or run off with the funds.
When a match result is disputed, an AI agent reviews the submitted
evidence (score screenshots, both parties' claims) and produces a
reasoned recommended verdict as a neutral first layer of arbitration.
Once the tournament ends, prizes are automatically distributed to
winners' wallets on-chain and are publicly verifiable on Stellar
Expert.

**Target Users / Audience:** Community tournament organizers, gaming
cafes, university esports clubs, and small-to-mid esports
organizations across Southeast Asia running recurring tournaments; and
competitive players joining prize-based tournaments who need assurance
that the prize pool is real and will be paid out fairly.

**Team Member Names & Roles:** *(fill in with actual team roster before
final submission — not yet finalized as of this document version)*

**Country:** Indonesia

**Expected Stellar Integration:** Verdikt uses a Soroban smart contract
as the escrow to lock the prize pool, manage the tournament's state
machine (funding, locked, dispute-hold, distributable, settled), and
automatically distribute prizes atomically to multiple winners at
once. Non-custodial wallets (Freighter/LOBSTR/Albedo) are used for
transaction signing by organizers and participants. Stellar's 3-5
second transaction finality and sub-cent fees make small-to-mid-value
prize pools and automated multi-winner distribution economically
viable.

**Hackathon Track:** Local Finance & Real World Access ($20,000 prize
pool for this track; 1st $8,000 / 2nd $6,000 / 3rd $3,000 x2 teams).
The other two tracks at this hackathon — DeFi & Ecosystem
Composability, and Payment Consumer Applications — are not the primary
target track for Verdikt, though the escrow/composability angle could
be cross-referenced if judges ask.

## 0.2 One-Paragraph Pitch (for forms / decks)

Verdikt is an esports tournament platform that combines an AI dispute
moderator with an on-chain escrow-secured prize pool on Stellar — think
Challonge, but with AI and blockchain. Unlike ordinary tournament
tools, the moment a tournament is created, the prize pool (from the
organizer and/or participant entry fees) is locked in a smart contract
so the organizer cannot run off with the funds; when a match result is
disputed, an AI agent reviews the submitted evidence and issues a
reasoned recommended verdict as a neutral layer of arbitration; and
once the tournament ends, prizes are automatically distributed to
winners' wallets on-chain and are publicly verifiable on Stellar
Expert — with a business model built on a small platform fee taken
from each prize pool at distribution.

## 0.3 The Financial Problem, Explicitly

Judges and reviewers will ask "what financial problem does this
actually solve?" — the answer has two distinct layers, and both should
be kept intact in any pitch or documentation derived from this PRD:

**Core problem — custody risk (money held by one unaccountable
party).** In community and semi-pro tournaments, the prize pool
(whether from a sponsor or from participant entry fees) simply sits in
the organizer's bank account or wallet until the tournament ends.
Nothing forces that money to actually reach the winner. This is
structurally the same failure mode as "crowdfunding money that
disappears" or an "arisan whose organizer runs off with the pot" — the
difference here is that the victims are players who paid an entry fee
or won a match but were never paid. Verdikt removes this by locking
funds in an on-chain escrow from the start, so the organizer is
technically incapable of withdrawing them. This is a financial
guarantee, not a promise.

**Second problem — the party who decides outcomes is the same party
who controls the money.** Because the organizer both reports who won
and holds the funds, there is a built-in conflict of interest, and no
neutral party exists when a result is disputed. Verdikt separates
these two roles: the AI acts as an independent evidence reviewer, and
the smart contract — not a manual transfer button in the organizer's
hands — is what actually executes fund movement.

**Reference one-liner (English):** "Verdikt solves the financial trust
gap in prize-based competitions: the risk that prize money is not
actually secured, and that the party who reports results is the same
party who controls the funds, by moving custody to an on-chain escrow
and result disputes to a neutral AI reviewer."

**Reference one-liner (Indonesian):** "Verdikt menyelesaikan masalah
kepercayaan finansial pada kompetisi berhadiah, yaitu risiko bahwa uang
hadiah tidak benar-benar terjamin, dan pihak yang melaporkan hasil
adalah pihak yang sama yang menguasai dana, dengan memindahkan
penguasaan dana ke escrow on-chain dan sengketa hasil ke AI yang
netral."

## 0.4 Naming Note

The name "Verdikt" is a deliberate stylization of "verdict" — it
signals the product's core differentiator (a fair, evidence-based
ruling on disputed outcomes) rather than just "tournament bracket
tool." Suggested tagline: "Fair verdicts, locked prizes." Any
marketing copy, README, or landing page generated by a coding agent
should stay consistent with this naming rationale rather than
inventing a different meaning for the name.

---

# 1. Overview & Vision

## 1.1 Product Description

Verdikt is a tournament management platform for competitive gaming
(esports) that combines an AI-assisted dispute moderator with on-chain,
escrow-secured prize pools on the Stellar network. In one sentence: it
is "Challonge with AI and blockchain." Organizers create tournaments and
brackets the same way they do on existing tournament tools, but with two
capabilities those tools lack: (1) the prize pool is locked in a Stellar
smart-contract escrow the moment the tournament funds, so no organizer
can run off with the money and every participant can verify the pot is
real before playing; and (2) when a match result is disputed, an AI
agent reviews the submitted evidence and produces a reasoned
recommendation, giving players a neutral first layer of arbitration
instead of leaving the outcome solely in the organizer's hands.

The platform intentionally scopes the AI to a judgment task (dispute
moderation) rather than a mechanical one (bracket generation), because
bracket math is a deterministic algorithm that does not require AI,
whereas weighing conflicting evidence does. This keeps the "AI agent"
label honest and defensible under technical scrutiny.

## 1.2 Value Proposition

Verdikt solves two problems that existing tournament platforms leave
open:

- **Prize-pool trust.** On community and semi-pro tournaments, the
  organizer typically holds the prize money and the entry fees.
  Participants must trust that the money exists and will be paid out
  fairly. Verdikt removes this trust requirement by locking funds in an
  on-chain escrow that the organizer cannot withdraw once the tournament
  starts; payout is triggered automatically and verifiably to the
  winner's wallet.

- **Neutral dispute resolution.** When players disagree on a result,
  existing tools route the decision back to the organizer, who may be
  biased or unavailable. Verdikt inserts an AI moderator that reads
  submitted evidence (screenshots, score reports), compares the
  competing claims, and issues a recommended verdict with a written
  rationale before funds are released.

The blockchain is not decorative: the escrow guarantee is the reason a
participant can stake an entry fee into a shared pot with strangers and
an organizer they do not know. The atomic, low-fee, fast-finality
properties of Stellar make micro-value prize pools and automated
multi-winner distribution economically viable, which is the core
justification for building on Stellar specifically.

## 1.3 Target Users

| **Persona**           | **Description**                                                                                      | **Primary Need**                                                                             |
|-----------------------|------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------|
| Tournament Organizer  | Community leaders, gaming cafes, university clubs, small esports orgs running recurring tournaments. | Easy setup; a way to hold prize money that participants trust; less manual dispute handling. |
| Participant / Player  | Competitive players joining tournaments for prizes, ranking, or fun.                                 | Confidence the pot is real and payout is fair; a neutral channel when a result is contested. |
| Spectator / Community | Followers of a tournament or team.                                                                   | Transparent, verifiable brackets and results.                                                |
| Platform Admin        | Verdikt operations (hackathon: the team itself).                                                     | Monitoring, escalation handling, fraud/anomaly oversight.                                    |

## 1.4 Business Goals & Success Metrics

- **Hackathon goal:** demonstrate a live, working end-to-end flow on
  Stellar Testnet — create tournament, lock escrow, run matches, resolve
  one disputed match via AI, and auto-distribute prizes on-chain with
  the transaction visible on a block explorer.

- **Product-market goal:** become the default prize-secured tournament
  tool for community esports in Southeast Asia.

- **Revenue model:** a small platform fee taken from each prize pool at
  distribution (e.g., 1–3% of the pot), and/or a flat organizer fee for
  premium features. A single escrow mechanism supports both
  organizer-funded pots and entry-fee-funded pots; the fee is applied
  identically.

- **Sustainability path:** post-hackathon, apply to the Stellar
  Community Fund (SCF) for up to USD 150k in XLM to fund the transition
  from validated prototype to mainnet launch.

**Key metrics:** tournaments created, total value locked in escrow
(TVL), successful auto-payouts, dispute-resolution time, and share of
disputes resolved by AI without human escalation.

## 1.5 Scope Boundaries (Hackathon MVP)

To avoid over-scoping, the following are explicitly IN scope for the
MVP, and everything else is roadmap:

- Create tournament + lock prize pool in on-chain escrow
  (organizer-funded and/or entry-fee-funded).

- Single-elimination bracket generation and match progression.

- Organizer-reported match results with a dispute window.

- AI dispute moderation (evidence review + recommended verdict) for a
  contested match.

- Automatic on-chain prize distribution to winner(s), verifiable on
  Stellar Expert.

**Out of scope (roadmap):** automated cheat detection, game-API result
ingestion, multiple bracket formats (double-elim, round-robin, Swiss),
mainnet + fiat cash-out/anchors, native mobile apps, full KYC, a
non-admin-dependent timeout/escalation mechanism for an escrow stuck in
DisputeHold (accepted residual risk for MVP/Testnet — see Section 4.1.1
and 4.8), a slot-reservation fix for the ENTRY_FEE join-capacity race
at confirm time (accepted residual risk for MVP/Testnet — see Section
3.3), prize ranks beyond 2nd place (accepted limitation for MVP — see
Section 3.6), real object storage for evidence with signed/expiring
URLs (accepted limitation for MVP — evidence is URL-only, see Section
4.5), and the admin dashboard's anomaly/fraud flags list + platform
metrics panel (accepted limitation for MVP — VK-23 anti-fraud was never
built so there is no flag data source, and the metrics panel was
deprioritized below the admin dashboard's two real-data features; see
Section 5.12). These are named in the roadmap section, not built for
MVP.

# 2. Tech Stack

The stack is chosen to maximize depth of Stellar usage (a graded
criterion), keep the MVP realistically buildable in a hackathon window,
and remain approachable for a coding agent. Testnet is used throughout;
no mainnet keys or funds are involved in the MVP.

## 2.1 Recommended Stack Summary

| **Layer**          | **Technology**                              | **Rationale**                                                                                         |
|--------------------|---------------------------------------------|-------------------------------------------------------------------------------------------------------|
| Frontend           | React 18 + TypeScript + Vite                | Fast dev server; large ecosystem; type safety reduces agent ambiguity.                                |
| UI / Styling       | TailwindCSS + shadcn/ui                     | Utility-first styling; accessible prebuilt components speed up screen work.                           |
| Client state       | Zustand + TanStack Query                    | Zustand for wallet/session; TanStack Query for server-state caching and invalidation.                 |
| Wallet integration | Stellar Wallets Kit                         | Single integration supporting Freighter, LOBSTR, Albedo, xBull; non-custodial signing in the browser. |
| Backend runtime    | Node.js 20 LTS + TypeScript                 | Shared language with frontend; mature Stellar JS SDK.                                                 |
| Backend framework  | Fastify                                     | High throughput; native schema validation (JSON Schema) that doubles as input validation.             |
| ORM / DB access    | Prisma                                      | Type-safe queries; migrations; readable schema the agent can extend.                                  |
| Primary database   | PostgreSQL 16                               | ACID; relational integrity for tournaments, matches, disputes; JSONB for flexible fields.             |
| Cache / queue      | Redis 7                                     | Rate-limit counters, session/nonce store, background job queue (BullMQ).                              |
| Blockchain         | Stellar (Testnet)                           | Purpose-built for payments; 3–5s finality; sub-cent fees; native multi-asset support.                 |
| Smart contract     | Soroban (Rust)                              | Stellar-native smart-contract platform; enables a real escrow contract (deep Stellar usage).          |
| Contract SDK       | @stellar/stellar-sdk (JS) + Stellar CLI     | JS SDK for building/submitting transactions and reading contract state; CLI for build/deploy.         |
| RPC / data         | Soroban RPC + Horizon (Testnet)             | Soroban RPC for contract calls & simulation; Horizon for account/payment queries and streaming.       |
| Indexer            | Custom event ingester (Node worker)         | Subscribes to RPC/Horizon, mirrors contract events into Postgres for fast reads.                      |
| AI layer           | OpenRouter API, GLM 5.2 model (server-side) | Dispute evidence review + reasoned verdict generation; called only from backend. Originally spec'd as Anthropic Claude API; swapped mid-build (VK-17) — see 2.2.3. |
| Auth               | Wallet-based (SEP-10-style challenge) + JWT | Users authenticate by signing a challenge with their Stellar key; JWT for session.                    |
| Infra / deploy     | Docker + Docker Compose; GitHub Actions     | Reproducible local + CI; containerized services.                                                      |
| Observability      | Pino logs + Sentry                          | Structured logging; error tracking across services and contract calls.                                |

## 2.2 Key Technology Decisions Explained

### 2.2.1 Why Soroban escrow (not just claimable balances)

Stellar offers several ways to hold funds conditionally. For Verdikt the
escrow must support: a pot funded from multiple sources (organizer +
many entry fees), a state machine (funding → locked → distributable →
settled), multi-winner splits, a dispute-hold state, and an admin-refund
path if a tournament is cancelled before it starts. A Soroban contract
expresses this logic natively and demonstrates deep Stellar usage.
Claimable balances alone cannot model multi-source funding plus
multi-winner conditional release cleanly, and multisig would push trust
back onto signers. The contract is the correct primitive; see Section 8.

### 2.2.2 Why non-custodial wallets

Verdikt never takes custody of user secret keys. Organizers and players
sign transactions in their own browser wallet via Stellar Wallets Kit.
The backend only builds unsigned transactions and submits signed ones;
it never sees a secret key. This removes the single largest security
liability (key custody) and is the correct default for a trust-centric
product.

### 2.2.3 Why the AI runs server-side only

The dispute-moderation model is called exclusively from the backend.
Evidence is fetched, normalized, and passed to the model with a strict
system prompt; the model returns a structured recommendation (winner,
confidence, rationale). Running server-side keeps the API key secret,
allows input sanitization before the model call, and lets the
recommendation be logged immutably for auditability. The AI never holds
signing authority — it recommends; the contract, gated by the dispute
state, executes.

**Provider swap (VK-17, 2026-07-10):** this section originally specified
the Anthropic Claude API. Mid-build, the provider was changed to
OpenRouter (`https://openrouter.ai/api/v1`) calling the `z-ai/glm-5.2`
model, using the OpenAI-compatible `openai` SDK instead of
`@anthropic-ai/sdk`. The server-side-only guarantee, the sanitize-before-
prompt step, and the immutable-logging behavior described above are
unchanged — only the model provider and client library differ. The
OpenRouter API key now in `services/api/.env` was supplied directly by
the project owner into the Claude Code session that performed this
swap (confirmed 2026-07-10) — not sourced from or exposed to any other
party.

# 3. Application Flow

Flows are described end-to-end and separated per feature. Pseudocode
blocks use a simple arrow notation. On-chain steps are marked \[CHAIN\];
AI steps are marked \[AI\]; off-chain steps are unmarked.

## 3.1 Onboarding & Authentication

Authentication is wallet-based. There are no passwords.

**Flow:**

- User clicks "Connect Wallet" → Stellar Wallets Kit modal → user
  selects Freighter/LOBSTR/Albedo.

- Frontend requests a challenge: GET /auth/challenge?pubkey=G... →
  backend returns a signed challenge transaction (SEP-10-style) with a
  nonce and short expiry.

- User signs the challenge in their wallet (no funds moved).
  \[CHAIN-signature only\]

- Frontend submits signature: POST /auth/verify → backend verifies
  signature against pubkey and nonce → issues JWT (15 min) + refresh
  token.

- On first login, backend creates a users row keyed by the public key.
  Profile fields (display name) are optional and off-chain.

Edge handling: expired/replayed nonces are rejected; a nonce is
single-use (stored in Redis, deleted on verify).

## 3.2 Create Tournament & Fund Escrow

**Actor: Organizer.**

- Organizer fills the Create Tournament form: title, game, max
  participants (power of two for single-elim MVP, e.g., 8/16/32), start
  time, prize model.

- Prize model = one of: ORGANIZER_FUNDED (organizer deposits the whole
  pot) or ENTRY_FEE (each participant pays a fixed fee that accrues into
  the pot; organizer may optionally add a top-up).

- Organizer defines prize split (e.g., 1st 70% / 2nd 20% / 3rd 10%).
  Splits must sum to 100%.

- Backend creates a tournaments row (status = DRAFT) and calls the
  escrow contract to initialize a new escrow instance. \[CHAIN\]

- Backend returns an unsigned funding transaction to the organizer (for
  ORGANIZER_FUNDED) → organizer signs → funds move into escrow.
  \[CHAIN\]

- Escrow state → FUNDING (accepts entry fees) or LOCKED (fully funded).
  Tournament status → OPEN. The pot is now visible and verifiable
  on-chain.

Invariant: an organizer cannot set the tournament to IN_PROGRESS unless
the escrow holds at least the committed prize amount. The UI shows a
live "Pot verified on-chain" badge with the contract address.

## 3.3 Join Tournament

**Actor: Player.**

- Player opens an OPEN tournament → clicks Join.

- If ENTRY_FEE: backend returns an unsigned payment-into-escrow
  transaction → player signs → fee enters the pot. \[CHAIN\]
  Registration is confirmed only after the payment settles.

- If ORGANIZER_FUNDED: player is registered directly (no payment).

- Backend inserts a participants row (status = REGISTERED). When
  capacity is reached or the organizer closes registration, status →
  IN_PROGRESS and the bracket is generated.

**Known accepted residual risk (MVP/Testnet):** for ENTRY_FEE
tournaments, the join-capacity check runs when the unsigned payment tx
is issued but is not re-checked when the signed tx is confirmed — by
that point the player's fee has already moved on-chain into the pot
(over-funding is allowed by design; see Section 8.1), so rejecting
registration at confirm time would strand a paid entry fee with no
registered slot and no refund path. A rare race between two players'
join/confirm calls near the last open slot can therefore register one
participant over `max_participants`; money safety is unaffected, only
bracket size. Accepted for MVP because demo/test traffic doesn't
realistically hit this window; a proper fix (e.g. a reservation/hold on
the last slot) is roadmap, not MVP — see Section 1.5.

## 3.4 Bracket Generation & Match Progression

- On IN_PROGRESS, backend seeds participants (random or by seed) into a
  single-elimination bracket → creates matches rows for round 1.
  (Deterministic algorithm, not AI.)

- Each match has two participants, a status (PENDING → REPORTED →
  CONFIRMED / DISPUTED → RESOLVED), and a winner field.

- Organizer reports a result: POST /matches/:id/report { winnerId,
  score, evidenceUrl? } → match status → REPORTED → a dispute window
  opens (e.g., 30 minutes, configurable).

- If no dispute is filed before the window closes, match → CONFIRMED,
  winner advances, next-round match is created (or, if final, tournament
  → COMPLETED).

## 3.5 Dispute & AI Moderation

**Actor: Player (disputing) + AI moderator.**

- Within the dispute window, a participant files a dispute: POST
  /matches/:id/dispute { reason, evidenceUrls\[\] } → match status →
  DISPUTED → escrow for that tournament is flagged so no payout can
  occur while any match is DISPUTED. \[CHAIN state guard\]

- Backend gathers both sides' claims and evidence, sanitizes inputs, and
  calls the AI moderator. \[AI\]

- AI returns a structured verdict: { recommendedWinnerId, confidence,
  rationale, needsHumanReview: bool }. The rationale and inputs are
  stored immutably in disputes / dispute_events.

- If confidence ≥ threshold and needsHumanReview = false → verdict is
  applied automatically after a short review window: match → RESOLVED,
  winner set. Otherwise → escalated to a human Platform Admin who
  confirms or overrides.

- Once resolved and no other match is DISPUTED, escrow guard clears.
  \[CHAIN state guard\]

Design note: the AI recommends; it never holds signing keys. Final
on-chain payout is gated by the contract's state machine, not by the
model.

## 3.6 Prize Distribution

- When the final match is CONFIRMED/RESOLVED and no disputes remain,
  tournament → COMPLETED and escrow → DISTRIBUTABLE.

- Backend builds the distribution transaction: for each prize rank,
  transfer the split amount (minus platform fee) to the corresponding
  winner's wallet, in a single atomic contract invocation. \[CHAIN\]

- Distribution can be triggered by the organizer (signing) or, if the
  contract is designed for permissionless settlement, by anyone once
  state = DISTRIBUTABLE. MVP: organizer-triggered with a visible
  "Distribute Prizes" action; the contract enforces that amounts and
  recipients match the recorded winners and splits.

- On success, escrow → SETTLED; each payout's transaction hash is stored
  and shown with a Stellar Expert link. \[CHAIN\]

This is the demo climax: prizes leave escrow and land in winners'
wallets with on-chain proof.

**Known accepted limitation (MVP):** `prizeSplits` is capped at 2 ranks
(1st = the final match's winner, 2nd = the final match's loser/runner-up).
A single-elimination bracket without a dedicated 3rd-place playoff match
has no deterministic way to rank participants eliminated in earlier
rounds relative to one another (e.g., both semifinal losers are, by
bracket structure alone, tied) — assigning them a rank without either
inventing an undocumented tie-break rule or adding a real 3rd-place match
would risk paying the wrong wallet, which this project treats as a
fund-safety question rather than a UX detail. VK-12's create-tournament
validation rejects `prizeSplits.length > 2`; VK-19's distribution logic
only ever needs to handle rank 1 and rank 2. Support for 3rd place and
beyond is roadmap — see Section 1.5 — gated on adding either a 3rd-place
match to bracket generation (Section 3.4) or a defined tie-break rule.

## 3.7 Cancellation / Refund (pre-start)

- If the organizer cancels before IN_PROGRESS, escrow → REFUNDED,
  opening a claim window. \[CHAIN\] Refund is claim-based, not automatic:
  each entry-fee payer and the organizer (if they used fund()) each
  submit their own claim transaction to withdraw their own
  contribution — the cancel action itself moves no funds. (Deliberate
  design: a single call paying every contributor was found to exceed
  Soroban's resource budget above ~28-32 contributors, which would not
  have safely supported this PRD's largest bracket size of 32; see
  Section 8.2.) The UI surfaces a "claim your refund" action per
  affected user rather than a single all-at-once "refunded" state.

- After IN_PROGRESS begins, cancellation follows a defined policy (e.g.,
  admin-only, documented in roadmap) to prevent abuse.

# 4. Security Architecture (Priority)

Because Verdikt custodies real value in escrow and moves funds based on
recorded outcomes, security is the highest-priority concern. This
section is prescriptive: treat each checklist item as a requirement, not
a suggestion.

## 4.1 Smart Contract Security

The escrow contract is the crown jewel. A bug here means lost funds.
Follow this checklist.

### 4.1.1 Common Vulnerabilities & Mitigations

| **Vulnerability**                   | **Relevance to Verdikt**                                                                            | **Mitigation**                                                                                                                                                                                                   |
|-------------------------------------|-----------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Reentrancy                          | Multi-transfer distribution could re-enter if it calls out and re-reads state.                      | Apply checks-effects-interactions: update escrow state to SETTLED before performing transfers; avoid callbacks into untrusted code; Soroban's model limits reentrancy but the ordering discipline still applies. |
| Integer overflow / underflow        | Pot math, fee math, split percentages.                                                              | Use checked arithmetic (i128) and explicit overflow checks; assert splits sum to 100%; reject amounts that overflow the pot.                                                                                     |
| Unauthorized access                 | Only organizer/admin may fund, cancel, or trigger distribution; only contract logic may move funds. | Enforce require_auth on the caller for privileged functions; store admin & organizer addresses at init; every state transition checks the caller.                                                                |
| Front-running / result manipulation | An actor could try to trigger distribution before disputes settle.                                  | Contract refuses distribution unless state = DISTRIBUTABLE and dispute_guard = false; the guard is set by authorized backend/admin only.                                                                         |
| Rounding / dust leakage             | Percentage splits may not divide evenly.                                                            | Compute integer splits deterministically; assign remainder (dust) to a defined rank (e.g., 1st) so sum(payouts)+fee == pot exactly.                                                                              |
| Griefing via stuck state            | A never-resolved dispute could lock funds forever.                                                  | admin can clear a dispute hold unilaterally at any time (`set_dispute_hold(false)`), and can always cancel from Funding/Locked via `refund()`. **Known accepted residual risk (MVP/Testnet):** there is no independent, non-admin ledger-time-based timeout — if the admin key is lost or unavailable while a hold is active, funds cannot be recovered (`refund()`/`claim_refund()` are not reachable from DisputeHold). Accepted for this phase because the admin key is the team's own hackathon/operator key, not exposed to a large user base, and because adding a timeout mechanism means new state and new invariants to prove exactly when the contract has already produced two real bugs from similar additions — see Section 4.8 and the post-hackathon roadmap (VK-41, timeout/escalation mechanism) for the proper fix. |
| Fake winners / amount mismatch      | Distribution to wrong recipient or wrong amount.                                                    | Contract validates that recipients and amounts equal the recorded winners and committed splits; reject otherwise.                                                                                                |
| Uninitialized / double-init         | Re-initializing an escrow could reset ownership.                                                    | init() is idempotent-guarded: reverts if already initialized.                                                                                                                                                    |

### 4.1.2 Pre-Deployment Audit Checklist

- All privileged functions call require_auth and verify the expected
  role.

- State machine transitions are exhaustively enumerated; illegal
  transitions revert.

- Arithmetic uses checked i128; unit tests cover overflow and zero/edge
  amounts.

- sum(prize splits) == 100%; sum(payouts) + platform_fee == pot
  (invariant test).

- Distribution is idempotent: a second call after SETTLED reverts (no
  double payout).

- Refund path (claim-based — see Section 8.2) returns exactly what each
  payer contributed; each contributor claims their own share
  individually rather than the contract paying everyone in one batch.

- No unbounded loops that could exceed resource limits with large
  participant counts. (This is why refund is claim-based rather than a
  single call that pays every contributor: an earlier batch design was
  empirically measured to exceed Soroban's default resource budget
  around 28-32 contributors — see Section 8.2.)

- Events are emitted for every state change (funding, lock,
  dispute-hold, distribute, refund-opened, refund-claimed).

- Contract deployed to Testnet and exercised by the integration test
  harness before demo.

- Manual review against Stellar/Soroban security guidelines; optional
  automated linting.

## 4.2 Private Key & Wallet Management

- **Non-custodial by default.** Verdikt never stores user secret keys.
  All user signing happens in the user's own wallet extension via
  Stellar Wallets Kit.

- **Backend service key.** The backend holds a single Stellar key only
  for non-value operations it must sign (e.g., generating SEP-10
  challenges, deploying/administering the contract in dev). This key is
  stored in a secrets manager (or environment secret in CI), never in
  source, never in logs. In production it should live in a KMS/Vault;
  MVP may use an environment secret with restricted access.

- **No plaintext secrets.** Secret keys, JWT secrets, and API keys are
  never committed. .env is gitignored; .env.example lists names only.

- **Least privilege.** The backend service key is not the escrow fund
  owner; it cannot unilaterally move user funds. Fund movement is gated
  by contract state and, for privileged actions, by the
  organizer/admin's own signature.

## 4.3 Transaction Signing & Validation

- Backend builds unsigned transactions; the user signs client-side. The
  backend re-validates every signed transaction before submission:
  correct source account, expected operations only, amount within
  bounds, correct contract address, valid time bounds.

- Simulate Soroban invocations (RPC simulate) before submitting to catch
  failures and estimate resource fees.

- Reject transactions whose operations do not match the intended action
  (defense against a tampered client).

- Use fresh sequence numbers and strict time bounds to prevent replay;
  store submitted tx hashes to detect duplicates.

## 4.4 API Security

| **Control**      | **Requirement**                                                                                                                                                                       |
|------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Authentication   | Wallet-signature (SEP-10-style) challenge → JWT (RS256, 15-min expiry) + refresh token. All non-public endpoints require a valid JWT.                                                 |
| Authorization    | Role checks per endpoint: organizer-only, participant-only, admin-only. A user may only act on tournaments/matches they belong to. Server-side enforcement (never trust client role). |
| Rate limiting    | Per-IP and per-wallet limits via Redis. Sensitive endpoints (auth, dispute, distribute) get stricter limits (see Section 7). Return 429 with Retry-After.                             |
| Input validation | Fastify JSON-Schema validation on every request body/params/query; reject unknown fields; validate Stellar public keys, amounts (positive, within pot), enums, and lengths.           |
| Output encoding  | All user-supplied strings (display names, dispute reasons) are escaped on render; no raw HTML injection.                                                                              |
| CORS             | Locked to known frontend origins; credentials only where required.                                                                                                                    |
| Idempotency      | State-changing on-chain actions accept an idempotency key to prevent double submission on retries.                                                                                    |
| Audit logging    | Every privileged/on-chain action is logged with actor, timestamp, tx hash, and result.                                                                                                |

## 4.5 Data Encryption

- In transit: TLS 1.2+ for all client–server and server–RPC traffic.
  HSTS enabled in production.

- At rest: database encryption (managed Postgres encryption or
  disk-level). Secrets in a secrets manager, encrypted.

- Sensitive fields (refresh tokens) are stored hashed, not plaintext.
  Evidence files stored in object storage with access controls and
  signed, expiring URLs.

  **Known accepted limitation (MVP, VK-34):** no storage provider was
  ever named in this PRD, and provisioning one (S3/R2/Supabase, a real
  cloud account + bucket + credentials) this close to the hackathon
  deadline was judged not worth the setup risk versus the time
  available. Evidence submission (`Match.evidenceUrl`,
  `Dispute.evidenceUrls`) is URL-only for MVP — a participant pastes a
  link to evidence hosted elsewhere (a screenshot host, Drive, imgur,
  etc.) rather than uploading through Verdikt directly. Real file
  upload with signed/expiring URLs and content-hash integrity checks
  (this section's original intent) is roadmap, gated on choosing a
  storage provider — see Section 1.5.

## 4.6 Input Validation & Sanitization for On-Chain Interactions

- Validate and canonicalize every Stellar address (StrKey) before use;
  reject malformed keys.

- Clamp and type-check all amounts; verify amount ≤ available pot and \>
  0 before building any transfer.

- Whitelist the exact contract functions the backend may call; never
  pass raw user input as a function selector or argument without schema
  validation.

- Sanitize AI-moderation inputs: strip control characters, cap length,
  and treat all evidence text as untrusted (the model prompt instructs
  it to ignore embedded instructions).

## 4.7 Anti-Fraud & Anomaly Detection

- Velocity checks: unusual rates of tournament creation, joins, or
  disputes per wallet trigger review.

- Collusion signals: repeated organizer–winner pairings, self-play
  patterns (same funding source on both sides of a match), and abnormal
  dispute-win rates are flagged.

- Evidence integrity: **stale under the VK-34 URL-only descope (see 4.5)**
  — Verdikt never receives the evidence file itself, only a URL string
  pointing elsewhere, so there is no file to hash server-side. Flag
  reused evidence by hashing the *URL string* (or noting exact URL
  reuse across disputes) rather than file content; verifying the
  linked file hasn't been altered at its source is out of scope until
  real upload (roadmap, Section 1.5) exists.

- AI-verdict monitoring: track AI confidence distribution and
  human-override rate to detect drift or gaming.

- All flags surface to the Admin dashboard; high-severity flags can
  pause distribution pending review.

## 4.8 Incident Response Plan

- Detect: alerts from Sentry (errors), anomaly flags, and
  failed-transaction spikes route to an on-call channel.

- Contain: an admin "pause distributions" switch halts all payouts
  platform-wide; affected escrows are frozen in their current state
  (funds remain locked, not lost).

- Investigate: use immutable audit logs + on-chain history to
  reconstruct events.

- Remediate: for contract-level issues, follow the upgrade/migration
  strategy (Section 8); for off-chain issues, patch and redeploy.

- Communicate: notify affected organizers/players; publish a
  post-incident summary.

- Because escrow is non-custodial of keys and funds are governed by
  contract state, the worst-case off-chain compromise cannot directly
  drain user funds without the contract's state guards being satisfied.

- **Known accepted residual risk (MVP/Testnet):** if the admin key is
  lost or becomes unavailable while an escrow is in DisputeHold, there
  is currently no path to recover those funds — `set_dispute_hold`
  (clear) is admin-only and there is no independent, ledger-time-based
  timeout that lets anyone force a resolution. This is accepted for
  the hackathon/MVP phase because the admin key is the team's own
  operator key (not exposed to end users), and is tracked as a
  post-hackathon roadmap item (a proper timeout/escalation mechanism)
  rather than built now — see Section 4.1.1's "Griefing via stuck
  state" row.

## 4.9 Dependency & Supply-Chain Security

- Pin dependency versions; commit lockfiles. Enable automated dependency
  scanning (e.g., npm audit / Dependabot / cargo audit).

- Vet new dependencies for maintenance status and provenance; minimize
  transitive bloat.

- CI runs security lint + audit on every PR; block merges on
  high-severity advisories.

- Verify integrity of the Stellar SDK and Soroban tooling from official
  sources; avoid unofficial mirrors.

- Restrict CI secrets to protected branches; never expose secrets to
  fork PRs.

# 5. Screen List & UI Elements

Each screen lists purpose, key UI elements (including loading and error
states), data displayed, and navigation. Every data-loading screen must
implement three states: loading (skeleton/spinner), error (message +
retry), and empty (guidance).

## 5.1 Landing / Discover (/)

**Purpose:** Public entry point; browse open tournaments and understand
the value prop.

**UI elements & states:** Hero with one-line value prop; "Connect
Wallet" button; tournament list/grid with filters (game, status, prize
model); each card shows title, game, pot size, participant count, status
badge, and a "Pot verified on-chain" indicator.

**Data displayed:** List of tournaments (title, game, pot, capacity,
status). Loading skeleton cards; empty state ("No open tournaments");
error with retry.

**Navigation:** Card → Tournament Detail; Connect Wallet → auth modal;
Create → Create Tournament (if connected).

## 5.2 Wallet Connect Modal ((modal))

**Purpose:** Authenticate via wallet signature.

**UI elements & states:** Wallet选择 list
(Freighter/LOBSTR/Albedo/xBull); connecting spinner; error state
("Signature rejected / wallet not found"); success auto-close.

**Data displayed:** Available wallets; connection status.

**Navigation:** On success → returns to prior screen with session
active.

## 5.3 Create Tournament (/create)

**Purpose:** Organizer configures and funds a tournament.

**UI elements & states:** Form fields: title (text), game (select), max
participants (select 8/16/32), start time (datetime), prize model
(radio: Organizer-funded / Entry-fee), entry fee amount (conditional),
prize split editor (rows summing to 100%), asset (USDC/XLM testnet).
Primary button "Create & Fund"; validation errors inline; funding step
shows an unsigned-tx review + "Sign in Wallet" state; submitting
spinner; success → confirmation with contract address.

**Data displayed:** Live computed pot preview; split total (must equal
100%); estimated fees.

**Navigation:** Success → Tournament Detail (as organizer).

## 5.4 Tournament Detail (/t/:id)

**Purpose:** Central hub for a tournament: pot, participants, bracket,
actions.

**UI elements & states:** Header with title, game, status badge, pot
amount + "verified on-chain" link to explorer, contract address
(copyable). Tabs: Overview, Bracket, Participants, Disputes. Context
actions by role: Join (player), Close Registration / Report Result /
Distribute Prizes (organizer). Loading skeleton; error/retry; empty
participant/bracket states.

**Data displayed:** Tournament metadata; escrow state & pot (from
indexer/chain); participant list; bracket; dispute list.

**Navigation:** Join → payment flow; Bracket tab → Bracket view; Report
→ Report Result modal; Distribute → Distribution flow.

## 5.5 Bracket View (/t/:id (Bracket tab))

**Purpose:** Visualize single-elim bracket and match states.

**UI elements & states:** Bracket tree with match nodes (two
participants, score, status color: pending/reported/disputed/resolved).
Click a match → Match Detail drawer. Round labels. Loading skeleton;
empty ("Bracket not generated yet").

**Data displayed:** Matches by round; participants; winners; per-match
status.

**Navigation:** Match node → Match Detail.

## 5.6 Match Detail (drawer/modal) (/t/:id/m/:matchId)

**Purpose:** View/act on a single match.

**UI elements & states:** Participant names; current score/result;
status; evidence link (if any); dispute-window countdown (if REPORTED);
actions: Report Result (organizer), File Dispute (participant, within
window); loading/submitting states; error messages (e.g., "Dispute
window closed").

**Data displayed:** Match state; reported result; evidence; countdown
timer.

**Navigation:** File Dispute → Dispute form; Report → Report modal.

## 5.7 Report Result Modal ((modal))

**Purpose:** Organizer records a match outcome.

**UI elements & states:** Winner selector (the two participants); score
inputs; optional evidence URL/upload; confirm button; validation;
submitting spinner; success closes and opens dispute window.

**Data displayed:** The two participants; entered score.

**Navigation:** Success → Match Detail (REPORTED).

## 5.8 Dispute Center (/t/:id (Disputes tab))

**Purpose:** Track disputes and AI verdicts for a tournament.

**UI elements & states:** List of disputes with status (open /
AI-reviewed / escalated / resolved); each shows the match, the claim, AI
recommendation + confidence + rationale (read-only), and final outcome.
Admin-only controls to confirm/override an escalated verdict.
Loading/empty/error states.

**Data displayed:** Disputes; AI verdicts (recommendedWinner,
confidence, rationale); resolution status.

**Navigation:** Dispute item → Match Detail; escalated item → Admin
review action.

## 5.9 File Dispute Form (modal) ((modal))

**Purpose:** Participant contests a reported result.

**UI elements & states:** Reason (textarea, length-capped, sanitized);
evidence upload (images) / URLs; submit; validation; submitting state;
success → match → DISPUTED and escrow guard engaged.

**Data displayed:** The disputed match; evidence being attached.

**Navigation:** Success → Dispute Center.

## 5.10 Distribution / Payout ((modal or Tournament action))

**Purpose:** Organizer triggers on-chain prize payout.

**UI elements & states:** Payout summary table (rank, winner, gross
split, platform fee, net payout); "Distribute Prizes" button;
unsigned-tx review; "Sign in Wallet"; submitting spinner; success shows
per-payout tx hashes with Stellar Expert links; error/retry (e.g.,
"disputes still open").

**Data displayed:** Winners & computed payouts; fee; escrow state; tx
hashes.

**Navigation:** Success → Tournament Detail (COMPLETED/SETTLED).

## 5.11 My Tournaments / Profile (/me)

**Purpose:** Personal dashboard of created/joined tournaments and
wallet.

**UI elements & states:** Connected wallet address + balance; tabs:
Organized, Joined; lists with status; empty/loading/error states.

**Data displayed:** User's tournaments; wallet balance (from Horizon).

**Navigation:** Item → Tournament Detail.

## 5.12 Admin Dashboard (/admin)

**Purpose:** Platform oversight: escalations, controls.

**UI elements & states:** Escalated disputes queue; global "Pause
distributions" switch. Admin-role gated. Loading/error states.

**Data displayed:** Escalations; platform pause state.

**Known scope cut (MVP, VK-33, 2026-07-10):** the anomaly/fraud flags
list and the metrics panel (TVL, tournaments, payout success rate, AI
override rate) originally spec'd above were cut for MVP. The flags list
has no real data behind it — VK-23 (anti-fraud) was explicitly deferred
and never built, so there is no velocity-check, collusion-signal, or
any other flag data anywhere in the schema; shipping the UI would mean
either a permanently-empty panel or scope-creeping into VK-23's actual
detection logic this close to the deadline. The metrics panel was
deprioritized below the two real-data features (escalation queue,
pause switch) by explicit project-owner call. Both are roadmap items —
see Section 1.5.

**Navigation:** Escalation → Match/Dispute review; flag → detail.

# 6. Database Schema

PostgreSQL via Prisma. The database is an off-chain mirror and
system-of-record for application data; authoritative fund state lives
on-chain and is referenced by contract address and tx hashes. On-chain
vs off-chain split is called out per table.

## 6.1 On-Chain vs Off-Chain Data Policy

- **On-chain (source of truth for value):** escrow balance, escrow state
  machine, funding contributions, and distribution transfers — all in
  the Soroban contract, referenced here by escrow_contract_id and tx
  hashes.

- **Off-chain (application data):** users, tournament metadata,
  participants, bracket/matches, disputes, AI verdicts, evidence
  pointers, audit logs. Off-chain records store the on-chain references
  so the UI can render fast without querying the chain on every read.

## 6.2 Tables

**users**

| **Field**          | **Type**           | **Notes / Constraint**                                             |
|--------------------|--------------------|--------------------------------------------------------------------|
| id                 | UUID PK            | gen_random_uuid()                                                  |
| stellar_public_key | VARCHAR(56) UNIQUE | StrKey G-address; primary identity                                 |
| display_name       | VARCHAR(60) NULL   | optional, sanitized                                                |
| role               | ENUM               | user \| organizer \| admin (default user; organizer is contextual) |
| created_at         | TIMESTAMPTZ        | default now()                                                      |
| updated_at         | TIMESTAMPTZ        | default now()                                                      |

**tournaments**

| **Field**               | **Type**           | **Notes / Constraint**                         |
|-------------------------|--------------------|------------------------------------------------|
| id                      | UUID PK            |                                                |
| organizer_id            | UUID FK → users.id | creator                                        |
| title                   | VARCHAR(120)       | required                                       |
| game                    | VARCHAR(60)        | required                                       |
| max_participants        | INT                | power of two (8/16/32) for MVP                 |
| prize_model             | ENUM               | organizer_funded \| entry_fee                  |
| entry_fee_amount        | NUMERIC(20,7) NULL | required if entry_fee                          |
| asset_code              | VARCHAR(12)        | USDC \| XLM (testnet)                          |
| prize_splits            | JSONB              | e.g., \[{rank:1,pct:70},...\] sum=100          |
| escrow_contract_id      | VARCHAR(56) NULL   | Soroban contract address for this escrow       |
| status                  | ENUM               | draft\|open\|in_progress\|completed\|cancelled |
| start_time              | TIMESTAMPTZ NULL   |                                                |
| dispute_window_secs     | INT                | default 1800                                   |
| created_at / updated_at | TIMESTAMPTZ        |                                                |

**participants**

| **Field**     | **Type**                 | **Notes / Constraint**                   |
|---------------|--------------------------|------------------------------------------|
| id            | UUID PK                  |                                          |
| tournament_id | UUID FK → tournaments.id | cascade on delete                        |
| user_id       | UUID FK → users.id       |                                          |
| seed          | INT NULL                 | bracket seeding                          |
| entry_tx_hash | VARCHAR(64) NULL         | entry-fee payment into escrow (if any)   |
| status        | ENUM                     | registered\|eliminated\|winner           |
| created_at    | TIMESTAMPTZ              |                                          |
| — unique      | (tournament_id, user_id) | one registration per user per tournament |

**matches**

| **Field**               | **Type**                       | **Notes / Constraint**                           |
|-------------------------|--------------------------------|--------------------------------------------------|
| id                      | UUID PK                        |                                                  |
| tournament_id           | UUID FK                        |                                                  |
| round                   | INT                            | 1 = first round                                  |
| slot                    | INT                            | position within round                            |
| participant_a_id        | UUID FK → participants.id NULL | null until seeded/advanced                       |
| participant_b_id        | UUID FK → participants.id NULL |                                                  |
| reported_winner_id      | UUID NULL                      | organizer-reported                               |
| confirmed_winner_id     | UUID NULL                      | after window/dispute                             |
| score                   | VARCHAR(20) NULL               | e.g., 2-1                                        |
| evidence_url            | TEXT NULL                      | optional                                         |
| status                  | ENUM                           | pending\|reported\|disputed\|resolved\|confirmed |
| reported_at             | TIMESTAMPTZ NULL               | starts dispute window                            |
| next_match_id           | UUID FK → matches.id NULL      | where winner advances                            |
| created_at / updated_at | TIMESTAMPTZ                    |                                                  |

**disputes**

| **Field**                | **Type**             | **Notes / Constraint**                 |
|--------------------------|----------------------|----------------------------------------|
| id                       | UUID PK              |                                        |
| match_id                 | UUID FK → matches.id |                                        |
| filed_by                 | UUID FK → users.id   | the disputing participant              |
| reason                   | TEXT                 | sanitized, length-capped               |
| evidence_urls            | JSONB                | array of object-storage pointers       |
| ai_recommended_winner_id | UUID NULL            | from moderator                         |
| ai_confidence            | NUMERIC(4,3) NULL    | 0.000–1.000                            |
| ai_rationale             | TEXT NULL            | stored immutably                       |
| needs_human_review       | BOOLEAN              | default false                          |
| status                   | ENUM                 | open\|ai_reviewed\|escalated\|resolved |
| resolved_by              | UUID NULL            | admin id if escalated                  |
| created_at / resolved_at | TIMESTAMPTZ          |                                        |

**escrow_events (indexer mirror)**

| **Field**                 | **Type**           | **Notes / Constraint**                                            |
|---------------------------|--------------------|-------------------------------------------------------------------|
| id                        | UUID PK            |                                                                   |
| tournament_id             | UUID FK            |                                                                   |
| escrow_contract_id        | VARCHAR(56)        |                                                                   |
| event_type                | ENUM               | init\|fund\|entry\|lock\|dispute_hold\|distribute\|refund\|settle |
| amount                    | NUMERIC(20,7) NULL |                                                                   |
| from_address / to_address | VARCHAR(56) NULL   |                                                                   |
| tx_hash                   | VARCHAR(64)        | indexed                                                           |
| ledger                    | BIGINT             |                                                                   |
| created_at                | TIMESTAMPTZ        |                                                                   |

**audit_logs**

| **Field**               | **Type**       | **Notes / Constraint**             |
|-------------------------|----------------|------------------------------------|
| id                      | UUID PK        |                                    |
| actor_id                | UUID NULL      | user/admin/system                  |
| action                  | VARCHAR(60)    | e.g., distribute_prizes            |
| target_type / target_id | VARCHAR / UUID | polymorphic reference              |
| metadata                | JSONB          | context (amounts, tx hash, result) |
| created_at              | TIMESTAMPTZ    | indexed                            |

## 6.3 Relationships & Indexing

- users 1—N tournaments (organizer); users 1—N participants; tournaments
  1—N participants/matches/disputes.

- matches self-reference via next_match_id to model bracket progression.

- Indexes: tournaments(status), participants(tournament_id),
  matches(tournament_id, round), disputes(status),
  escrow_events(tx_hash), escrow_events(tournament_id),
  audit_logs(created_at).

- Unique constraints: users(stellar_public_key),
  participants(tournament_id, user_id).

# 7. API List

REST API served by Fastify at /api/v1. Auth column: None (public), JWT
(valid access token), or Role (JWT + role). Chain column indicates
whether the endpoint builds/reads on-chain data. Rate limits are
per-wallet unless noted.

## 7.1 Authentication

| **Method** | **Path & Description**                            | **Request**                 | **Auth / Rate**      | **Chain**      |
|------------|---------------------------------------------------|-----------------------------|----------------------|----------------|
| GET        | /auth/challenge — get a challenge tx to sign      | query: pubkey               | None / 10 per min    | Signature only |
| POST       | /auth/verify — verify signed challenge, issue JWT | body: { pubkey, signedXDR } | None / 10 per min    | No             |
| POST       | /auth/refresh — refresh access token              | body: { refreshToken }      | Refresh / 20 per min | No             |

## 7.2 Tournaments

| **Method** | **Path & Description**                                        | **Request**                                                                                                           | **Auth / Rate**                   | **Chain**              |
|------------|---------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------|-----------------------------------|------------------------|
| GET        | /tournaments — list/browse (filters)                          | query: status, game, page                                                                                             | None / 60 per min                 | Read (pot via indexer) |
| GET        | /tournaments/:id — detail                                     | params: id                                                                                                            | None / 60 per min                 | Read                   |
| POST       | /tournaments — create (returns unsigned funding tx)           | body: { title, game, maxParticipants, prizeModel, entryFeeAmount?, asset, prizeSplits, startTime, disputeWindowSecs } | JWT / 10 per min                  | On-chain (init escrow) |
| POST       | /tournaments/:id/fund/confirm — submit signed funding tx      | body: { signedXDR, idempotencyKey }                                                                                   | Role: organizer / 10 per min      | On-chain               |
| POST       | /tournaments/:id/close-registration — lock & generate bracket | params: id                                                                                                            | Role: organizer / 10 per min      | On-chain (lock)        |
| POST       | /tournaments/:id/cancel — open refund claim window (pre-start), triggers contract refund() only; moves no funds | params: id | Role: organizer/admin / 5 per min | On-chain (refund trigger) |
| POST       | /tournaments/:id/claim-refund — build unsigned claim_refund() tx for the calling user's own contribution | params: id | JWT / 10 per min | On-chain (claim) |
| POST       | /tournaments/:id/claim-refund/confirm — submit signed claim_refund() tx | body: { signedXDR, idempotencyKey } | JWT / 10 per min | On-chain |

## 7.3 Participation

| **Method** | **Path & Description**                                                     | **Request**                         | **Auth / Rate**   | **Chain**              |
|------------|----------------------------------------------------------------------------|-------------------------------------|-------------------|------------------------|
| POST       | /tournaments/:id/join — join (returns unsigned entry-fee tx if applicable) | params: id                          | JWT / 20 per min  | On-chain (entry) or No |
| POST       | /tournaments/:id/join/confirm — submit signed entry-fee tx                 | body: { signedXDR, idempotencyKey } | JWT / 20 per min  | On-chain               |
| GET        | /tournaments/:id/participants — list                                       | params: id                          | None / 60 per min | No                     |
| GET        | /me/tournaments — my organized/joined                                      | query: role                         | JWT / 60 per min  | No                     |

## 7.4 Bracket & Matches

| **Method** | **Path & Description**                                                | **Request**                             | **Auth / Rate**                     | **Chain**                |
|------------|-----------------------------------------------------------------------|-----------------------------------------|-------------------------------------|--------------------------|
| GET        | /tournaments/:id/bracket — full bracket                               | params: id                              | None / 60 per min                   | No                       |
| GET        | /matches/:id — match detail                                           | params: id                              | None / 60 per min                   | No                       |
| POST       | /matches/:id/report — organizer reports result (opens dispute window) | body: { winnerId, score, evidenceUrl? } | Role: organizer / 20 per min        | No                       |
| POST       | /matches/:id/confirm — finalize after window (system/organizer)       | params: id                              | Role: organizer/system / 20 per min | On-chain state (advance) |

## 7.5 Disputes & AI

| **Method** | **Path & Description**                                           | **Request**                        | **Auth / Rate**                | **Chain**                    |
|------------|------------------------------------------------------------------|------------------------------------|--------------------------------|------------------------------|
| POST       | /matches/:id/dispute — file dispute (engages escrow guard)       | body: { reason, evidenceUrls\[\] } | Role: participant / 5 per min  | On-chain guard               |
| POST       | /disputes/:id/evaluate — run AI moderation (system-triggered)    | params: id                         | Role: system/admin / 5 per min | No (AI)                      |
| GET        | /disputes/:id — dispute + AI verdict                             | params: id                         | JWT / 60 per min               | No                           |
| POST       | /disputes/:id/resolve — admin confirm/override escalated verdict | body: { winnerId, note }           | Role: admin / 10 per min       | On-chain state (clear guard) |

## 7.6 Distribution & Admin

| **Method** | **Path & Description**                                        | **Request**                         | **Auth / Rate**             | **Chain**               |
|------------|---------------------------------------------------------------|-------------------------------------|-----------------------------|-------------------------|
| POST       | /tournaments/:id/distribute — build unsigned payout tx        | params: id                          | Role: organizer / 5 per min | On-chain                |
| POST       | /tournaments/:id/distribute/confirm — submit signed payout tx | body: { signedXDR, idempotencyKey } | Role: organizer / 5 per min | On-chain                |
| GET        | /tournaments/:id/escrow — escrow state & events               | params: id                          | None / 60 per min           | Read                    |
| GET        | /admin/flags — anomaly/fraud flags                            | query: severity                     | Role: admin / 60 per min    | No                      |
| POST       | /admin/pause-distributions — global halt switch               | body: { enabled }                   | Role: admin / 5 per min     | On-chain guard (global) |
| GET        | /admin/metrics — platform metrics                             | —                                   | Role: admin / 60 per min    | Read                    |

## 7.7 Standard Response & Error Envelope

Success: { "data": \<payload\>, "meta": { ... } }. Error: { "error": {
"code": "STRING_CODE", "message": "human readable", "details": { ... } }
}. On-chain endpoints returning an unsigned transaction use: { "data": {
"unsignedXDR": "...", "network": "testnet", "summary": { operations,
amounts, contract } } } so the client can display exactly what will be
signed.

# 8. Smart Contract Specs (Soroban Escrow)

A single Soroban contract type, TournamentEscrow, is instantiated per
tournament (or a factory manages instances). Written in Rust with the
Soroban SDK. All monetary values are i128 in stroops/asset base units.
All privileged functions call require_auth.

## 8.1 State Machine

Uninitialized → Funding → Locked → (DisputeHold ↔ Locked) →
Distributable → Settled. Alternate: Funding/Locked → Refunded
(cancellation — see refund()/claim_refund() in Section 8.2; the
transition is direct, with no separate observable Refunding
sub-state, since opening the claim window moves no funds and there is
nothing to be "in progress"). Illegal transitions revert.

## 8.2 Functions

| **Function**                                                  | **Access**                                  | **Description**                                                                                                                                       |
|---------------------------------------------------------------|---------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------|
| init(admin, organizer, asset, prize_splits, committed_amount, platform_fee_bps, fee_recipient) | deployer/factory | Initialize escrow; store roles, asset, splits, and platform fee config; guard against double-init; state → Funding. platform_fee_bps and fee_recipient are fixed here and immutable for the lifetime of the instance (see distribute()) — matches the immutable-per-tournament-instance principle in Section 8.5. |
| fund(from, amount)                                            | organizer                                   | Organizer deposits into pot (organizer_funded); increments balance only; does not transition state — see lock(). Deposits past committed_amount are accepted (committed_amount is a minimum threshold, not a cap). |
| deposit_entry(from, amount)                                   | any participant                             | Entry-fee contribution; records contributor & amount (for refunds); increments balance.                                                               |
| lock()                                                        | organizer/admin                             | Close funding; require balance ≥ committed; state → Locked.                                                                                           |
| set_dispute_hold(flag)                                        | admin/authorized backend                    | Set/clear global dispute guard; while true, distribution is blocked.                                                                                  |
| set_winners(winners\[\])                                      | admin/authorized backend                    | Record final winners per rank after results are confirmed; validated against splits length.                                                           |
| mark_distributable()                                          | admin/authorized backend                    | Preconditions: Locked, no dispute hold, winners set → state Distributable.                                                                            |
| distribute()                                                  | organizer/permissionless-when-distributable | Atomically transfer each rank's split (minus fee) to recorded winners and the platform fee (bps + recipient fixed at init(), not caller-supplied — see init()) to the recipient; checks-effects-interactions; state → Settled; idempotent. Safe to leave permissionless: destination and amounts are already fixed by init()/set_winners() before this is callable, so no caller can redirect funds. |
| refund()                                                      | organizer/admin                             | Pre-start cancellation **trigger only** — moves no funds. Opens the claim window: Funding/Locked → Refunded. |
| claim_refund()                                                | any contributor, self-service               | Callable once Refunded. Pays the caller exactly their own recorded contribution (organizer's own fund() deposit included, no special-cased path) — no caller-supplied amount or destination, same zero-ambiguous-input property as distribute(). A second claim, or a claim from a non-contributor, reverts (NothingToClaim). **Deliberate deviation from an earlier design:** refund() originally paid every contributor in one batch call; empirical testing found that loop exceeds Soroban's default resource budget around 28-32 contributors (per-transfer authorization overhead, not the arithmetic), which could not safely support this PRD's largest bracket size (32, Section 5.3). Replaced with this pull-based claim per contributor, which costs the same regardless of tournament size. |
| get_state() / get_pot() / get_winners()                       | view                                        | Read-only accessors for the indexer/UI.                                                                                                               |

## 8.3 Events

- EscrowInitialized(escrow_id, organizer, asset, committed)

- Funded(from, amount, new_balance)

- EntryDeposited(from, amount, new_balance)

- Locked(balance)

- DisputeHoldSet(flag)

- WinnersSet(winners)

- Distributed(payouts\[\], fee)

- Refunded(triggered_by) — cancellation opened, no amounts yet (see
  claim-based model in Section 8.2)

- RefundClaimed(payee, amount) — emitted once per individual claim

The indexer subscribes to these events and mirrors them into
escrow_events for fast UI reads and audit.

## 8.4 Access Control

- admin and organizer addresses are fixed at init. Privileged functions
  verify the caller via require_auth and role check.

- Fund movement functions (distribute, refund) are gated by state and
  guards, not by a single unchecked signer.

- The backend's authorized-actions (set_dispute_hold, set_winners,
  mark_distributable) use a dedicated authorized key with narrowly
  scoped rights — it cannot move funds arbitrarily.

## 8.5 Upgrade Strategy

MVP: deploy immutable per-tournament escrow instances (simplest, safest
reasoning about funds). For platform evolution, use a factory +
versioned contract WASM so new tournaments use new logic while existing
escrows remain immutable and independently settleable. Avoid mutable
proxy patterns over live escrows holding funds; prefer new instances
over upgrading contracts that already custody value. Any migration is
forward-only (new tournaments), never rewriting a funded escrow's logic.

# 9. Error Handling & Edge Cases

Blockchain interactions fail in ways web apps do not. Every on-chain
action must be designed as "submit, then confirm by observation" — never
assume success from a returned promise.

## 9.1 Blockchain-Specific Cases

| **Case**                               | **Handling**                                                                                                                                                                                                                                   |
|----------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Failed transaction (contract revert)   | Simulate before submit to catch most failures early. On revert, parse the contract error, map to a user-friendly message, keep off-chain state unchanged, and let the user retry. Never advance app state until the tx is confirmed on-ledger. |
| Network congestion / slow finality     | Show a pending state with the tx hash; poll RPC/Horizon for confirmation with backoff; set sensible time bounds; if it times out, surface "still pending" with an explorer link rather than a false failure.                                   |
| Wallet disconnection mid-flow          | Detect disconnect; pause the flow; preserve the unsigned tx and form state; prompt reconnect; resume without data loss.                                                                                                                        |
| Insufficient fee / resources (Soroban) | Estimate resource fees via simulation; if the account can't cover fees, show a clear message and (testnet) offer a Friendbot top-up link; never submit a tx that will fail for fees.                                                           |
| Double submission / retries            | Idempotency keys on confirm endpoints; store submitted tx hashes; a duplicate confirm returns the original result instead of re-submitting.                                                                                                    |
| Reorg / transient RPC inconsistency    | Treat the indexer as eventually consistent; reconcile against on-chain reads before irreversible UI claims; the contract state is the tiebreaker.                                                                                              |
| Signed-tx tampering                    | Backend re-validates operations/amounts/contract in the signed XDR before submission; reject mismatches.                                                                                                                                       |

## 9.2 Application Edge Cases

- Prize splits not summing to 100% → reject at creation with inline
  error.

- Fewer participants than bracket size at start → award byes
  deterministically or block start per organizer choice.

- Dispute filed at the last second of the window → window is
  server-authoritative; late filings after close are rejected.

- Multiple disputes open simultaneously → escrow stays held until all
  are resolved; distribution blocked.

- AI low confidence or conflicting evidence → needs_human_review = true
  → escalate to admin; never auto-pay on low confidence.

- Organizer abandons after start → admin escalation path can
  force-resolve and distribute per recorded results.

- Tie/no-show → defined rules (walkover to present player; admin ruling
  for genuine ties).

- Winner wallet inactive/unfunded on Stellar → payout to a claimable
  balance or require account existence; surface guidance.

# 10. Testing Strategy

Testing prioritizes the contract (where money lives) and the on-chain
integration path. Coverage targets are minimums, not ceilings.

## 10.1 Test Layers

| **Layer**                 | **Tooling**                                                | **What to Test / Target**                                                                                                                                                                                                     |
|---------------------------|------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Smart contract unit       | Soroban test framework (cargo test, soroban-sdk testutils) | State transitions; access control; arithmetic/overflow; split invariants (sum=100%, payouts+fee=pot); double-init & double-distribute reverts; refund correctness. Target ≥ 90% of contract logic; 100% of fund-moving paths. |
| Backend unit              | Vitest/Jest                                                | Business logic: bracket generation, dispute state machine, split math, validation, auth. Target ≥ 80%.                                                                                                                        |
| Integration (API + chain) | Supertest + Stellar Testnet + Friendbot                    | End-to-end API flows against a real deployed contract on Testnet: create→fund→join→report→dispute→AI→distribute. Verify on-chain state after each step. Happy path + key error paths.                                         |
| AI moderation             | Deterministic fixtures + mocked model                      | Given fixed evidence sets, assert the pipeline produces a structured verdict, honors the confidence threshold, and escalates correctly. Prompt-injection inputs are neutralized.                                              |
| Frontend E2E              | Playwright                                                 | Organizer and player journeys against staging: connect wallet (mocked signer), create, join, report, dispute, distribute; loading/error states render.                                                                        |
| Load (optional MVP)       | k6                                                         | Read endpoints under moderate load; indexer keeps up with event volume.                                                                                                                                                       |

## 10.2 Definition of Done (per feature)

- Unit + integration tests pass in CI; coverage thresholds met.

- On-chain paths verified against Testnet with real tx hashes.

- Security checklist items relevant to the feature are satisfied.

- Error/edge states implemented and demoable.

# 11. Deployment & Infrastructure

## 11.1 Environments

| **Environment**             | **Purpose**                        | **Chain / Config**                                                                                                       |
|-----------------------------|------------------------------------|--------------------------------------------------------------------------------------------------------------------------|
| Local (dev)                 | Development on a laptop            | Stellar Testnet + local Postgres/Redis via Docker Compose; Friendbot for funding; contract deployed to Testnet from CLI. |
| Staging                     | Integration + E2E + demo rehearsal | Stellar Testnet; managed Postgres/Redis; deployed via CI on merge to develop.                                            |
| Production (post-hackathon) | Public launch                      | Mainnet (future); managed infra; secrets in KMS/Vault; manual approval gate. Out of MVP scope.                           |

## 11.2 CI/CD Pipeline (GitHub Actions)

- PR checks: lint (ESLint/Prettier, rustfmt/clippy), typecheck (tsc),
  unit tests (backend + contract), dependency audit.

- Contract build & deploy: on merge to develop, build WASM, run contract
  tests, deploy to Testnet, record contract IDs to config/secrets.

- Service build: Docker multi-stage images pushed to registry, tagged by
  commit SHA.

- Staging deploy: auto-deploy services; run integration + E2E smoke
  tests against Testnet.

- Gates: block merge on failing tests, coverage drop, or high-severity
  advisories.

## 11.3 RPC / Node Infrastructure

- Soroban RPC (Testnet) for contract simulate/submit and event polling;
  Horizon (Testnet) for account/payment queries and streaming.

- Use a reputable RPC provider or SDF public Testnet endpoints for MVP;
  add a fallback endpoint for resilience.

- The indexer worker polls/streams events with checkpointing (last
  processed ledger) so it can resume after restarts.

## 11.4 Monitoring & Observability

- Structured logs (Pino) shipped to a log store; correlation IDs across
  request → tx.

- Sentry for error tracking (frontend + backend + worker).

- Metrics: TVL, tx success/failure rate, dispute resolution time, AI
  override rate, indexer lag.

- Alerts: failed-distribution spike, indexer lag threshold, RPC error
  rate, anomaly-flag surge.

# 12. Task Breakdown for Linear

The following tasks convert this PRD into an importable backlog. Each
task has a title, a description with technical context, priority,
label(s), complexity (S/M/L/XL), and dependencies (referenced by task
ID). IDs (VK-1 … VK-40) are stable references for dependency links; they
are not Linear identifiers (Linear assigns its own). Suggested
milestones: M0 Foundation, M1 Contract, M2 Core Flow, M3 AI & Disputes,
M4 Distribution, M5 Hardening & Demo.

## 12.1 Priority & Complexity Legend

- Priority: Urgent (blocks demo), High (core MVP), Medium (important),
  Low (nice-to-have/roadmap).

- Complexity: S (≤half day), M (~1–2 days), L (~3–5 days), XL (\>1 week
  / needs breakdown).

- Labels: infra, backend, frontend, smart-contract, security, ai,
  testing, design.

## 12.2 Task List

| **ID** | **Title**                                  | **Description (technical context)**                                                                                                                                                         | **Prio / Label**                 | **Cplx** | **Deps**    |
|--------|--------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------|----------|-------------|
| VK-1   | Repo & monorepo scaffold                   | Init monorepo (pnpm workspaces): apps/web, services/api, services/indexer, contracts/escrow, packages/shared. ESLint/Prettier/tsconfig presets; rustfmt/clippy for contract.                | Urgent / infra                   | M        | —           |
| VK-2   | Docker Compose dev env                     | Postgres 16 + Redis 7 + service containers; .env.example; Makefile/scripts for up/down, migrate, seed.                                                                                      | Urgent / infra                   | M        | VK-1        |
| VK-3   | CI pipeline (GitHub Actions)               | PR checks: lint, typecheck, unit tests (backend+contract), dependency audit. Build/deploy contract to Testnet on develop.                                                                   | High / infra                     | M        | VK-1        |
| VK-4   | Prisma schema + migrations                 | Implement all tables from Section 6 (users, tournaments, participants, matches, disputes, escrow_events, audit_logs) with indexes & constraints.                                            | Urgent / backend                 | L        | VK-2        |
| VK-5   | Wallet auth (SEP-10-style) + JWT           | GET /auth/challenge, POST /auth/verify, POST /auth/refresh. Nonce in Redis (single-use); RS256 JWT 15-min; refresh tokens hashed.                                                           | Urgent / backend,security        | L        | VK-4        |
| VK-6   | Escrow contract: init & funding            | Soroban Rust: init() with double-init guard; fund(); deposit_entry() recording contributors; state Funding→Locked; events. require_auth on privileged fns.                                  | Urgent / smart-contract,security | XL       | VK-1        |
| VK-7   | Escrow contract: winners & distribution    | set_winners(); mark_distributable() preconditions; distribute() atomic multi-payout minus fee; checks-effects-interactions; idempotent; dust to rank 1.                                     | Urgent / smart-contract,security | XL       | VK-6        |
| VK-8   | Escrow contract: dispute hold & refund     | set_dispute_hold(flag) guard blocking distribution; refund() opens a claim window (Funding/Locked→Refunded, no transfers); claim_refund() lets each contributor pull their own exact contribution. |    High / smart-contract,security   | L        | VK-6        |
| VK-9   | Contract unit tests (≥90%)                 | cargo test: state machine, access control, overflow/i128, split invariants (sum=100, payouts+fee=pot), double-distribute revert, refund correctness.                                        | Urgent / smart-contract,testing  | L        | VK-7,VK-8   |
| VK-10  | Contract deploy scripts + config           | Stellar CLI build/deploy to Testnet; save contract IDs; factory or per-tournament instance pattern; wire IDs into api/indexer config.                                                       | High / smart-contract,infra      | M        | VK-7        |
| VK-11  | Stellar tx service (build/validate/submit) | Shared module: build unsigned XDR, simulate Soroban calls, re-validate signed XDR (ops/amounts/contract/timebounds), submit, poll confirmation.                                             | Urgent / backend,security        | L        | VK-6        |
| VK-12  | Tournaments API (create/fund/list/detail)  | POST /tournaments (init escrow, return unsigned funding tx), /fund/confirm, GET list/detail. Enforce splits sum=100, pot invariants.                                                        | Urgent / backend                 | L        | VK-4,VK-11  |
| VK-13  | Participation API (join/confirm)           | POST /join (return entry-fee tx if applicable), /join/confirm; unique (tournament,user); registration only after settle.                                                                    | High / backend                   | M        | VK-12       |
| VK-14  | Bracket generation service                 | On close-registration: seed participants into single-elim bracket; create matches rows with next_match_id links. Deterministic (not AI).                                                    | High / backend                   | M        | VK-13       |
| VK-15  | Match report/confirm API + dispute window  | POST /matches/:id/report (opens window), /confirm after window; advance winner; finalize tournament on final.                                                                               | High / backend                   | M        | VK-14       |
| VK-16  | Dispute API + escrow guard                 | POST /matches/:id/dispute engages set_dispute_hold(true) on-chain; blocks distribution; store reason/evidence.                                                                              | High / backend,smart-contract    | M        | VK-15,VK-8  |
| VK-17  | AI moderation pipeline                     | POST /disputes/:id/evaluate: gather+sanitize evidence, call the AI provider (OpenRouter/GLM 5.2, see 2.2.3) with strict system prompt, parse structured verdict {winner,confidence,rationale,needsHumanReview}, store immutably. | High / ai,backend,security       | L        | VK-16       |
| VK-18  | Dispute resolution & escalation            | Auto-apply verdict if confidence≥threshold & !needsHumanReview after review window; else escalate. POST /disputes/:id/resolve (admin) clears guard.                                         | High / backend                   | M        | VK-17       |
| VK-19  | Distribution API                           | POST /distribute (build payout tx via contract), /distribute/confirm; preconditions: completed, no dispute hold, winners set; store per-payout tx hashes.                                   | Urgent / backend,smart-contract  | L        | VK-7,VK-15  |
| VK-20  | Cancellation/refund API                    | POST /tournaments/:id/cancel pre-start → contract refund() (trigger only, moves no funds); POST /tournaments/:id/claim-refund(/confirm) → each contributor's own claim_refund() (see Section 7.2/8.2); policy guard post-start (admin-only).                                                                                           | Medium / backend,smart-contract  | M        | VK-8,VK-12  |
| VK-21  | Indexer worker                             | Subscribe to contract events (RPC/Horizon) with ledger checkpointing; mirror into escrow_events; expose escrow state to API/UI.                                                             | High / backend,infra             | L        | VK-10       |
| VK-22  | API security hardening                     | Fastify JSON-schema validation everywhere; per-wallet/IP rate limits (Redis) per Section 7; role authorization middleware; idempotency keys; audit logging.                                 | Urgent / security,backend        | L        | VK-12       |
| VK-23  | Anti-fraud & anomaly flags                 | Velocity checks, collusion signals (same funding source both sides), evidence-hash reuse, AI override-rate monitor; surface to admin.                                                       | Medium / security,backend        | L        | VK-18,VK-21 |
| VK-24  | Frontend scaffold + design system          | Vite+React+TS, Tailwind+shadcn/ui, routing, Zustand+TanStack Query, wallet provider (Stellar Wallets Kit). Navy/gold theme; gavel/seal iconography.                                         | Urgent / frontend,design         | M        | VK-1        |
| VK-25  | Wallet connect + auth UI                   | Connect modal (Freighter/LOBSTR/Albedo); challenge sign flow; session handling; connect/disconnect edge states.                                                                             | Urgent / frontend                | M        | VK-24,VK-5  |
| VK-26  | Landing / Discover screen                  | Tournament grid with filters; pot & status badges; loading/empty/error states.                                                                                                              | High / frontend                  | M        | VK-24,VK-12 |
| VK-27  | Create Tournament screen                   | Form + split editor (sum=100 live), prize model conditional fields, unsigned-tx review + sign, success with contract address.                                                               | High / frontend                  | L        | VK-25,VK-12 |
| VK-28  | Tournament Detail + tabs                   | Header with on-chain pot badge + explorer link; tabs Overview/Bracket/Participants/Disputes; role-based actions.                                                                            | High / frontend                  | L        | VK-26,VK-21 |
| VK-29  | Bracket + Match Detail UI                  | Bracket tree with status colors; match drawer; dispute-window countdown; report/dispute actions.                                                                                            | High / frontend                  | L        | VK-28,VK-15 |
| VK-30  | Dispute center + file-dispute UI           | Dispute list with AI verdict (confidence+rationale, read-only); file-dispute modal with evidence upload; admin confirm/override.                                                            | High / frontend,ai               | M        | VK-29,VK-18 |
| VK-31  | Distribution/payout UI                     | Payout summary (rank/winner/gross/fee/net); distribute action + sign; success with tx hashes + explorer links.                                                                              | Urgent / frontend                | M        | VK-28,VK-19 |
| VK-32  | My Tournaments / Profile                   | Organized/joined tabs; wallet balance from Horizon; states.                                                                                                                                 | Medium / frontend                | S        | VK-26       |
| VK-33  | Admin dashboard                            | Flags list; escalated-dispute queue; global pause-distributions switch; metrics.                                                                                                            | Medium / frontend,security       | M        | VK-23,VK-31 |
| VK-34  | Object storage for evidence                | Signed, expiring URLs; store hashes; access controls; content-type/size limits.                                                                                                             | Medium / infra,security          | M        | VK-16       |
| VK-35  | Integration tests (API+chain)              | Supertest against Testnet: create→fund→join→report→dispute→AI→distribute; assert on-chain state each step; error paths.                                                                     | High / testing                   | L        | VK-19,VK-21 |
| VK-36  | AI moderation tests                        | Fixture evidence sets; assert structured verdict, threshold behavior, escalation, prompt-injection neutralization.                                                                          | Medium / testing,ai              | M        | VK-17       |
| VK-37  | Frontend E2E (Playwright)                  | Organizer + player journeys with mocked signer; loading/error states.                                                                                                                       | Medium / testing,frontend        | M        | VK-31       |
| VK-38  | Observability & alerts                     | Pino structured logs + correlation IDs; Sentry; metrics (TVL, tx success, dispute time, indexer lag); alerts.                                                                               | Medium / infra                   | M        | VK-21,VK-22 |
| VK-39  | Security review pass                       | Run pre-deployment audit checklist (4.1.2); dependency audit; secrets scan; validate signed-tx re-validation; document incident-response switch.                                            | Urgent / security                | L        | VK-35       |
| VK-40  | Demo script + seed data                    | Seed a Testnet tournament; rehearse 2–3 min flow: create→fund (pot on explorer)→matches→one dispute (AI verdict)→auto-distribute (tx on explorer).                                          | Urgent / testing,design          | M        | VK-31,VK-30 |

## 12.3 Suggested Milestone Grouping

- M0 Foundation: VK-1, VK-2, VK-3, VK-4, VK-24.

- M1 Contract: VK-6, VK-7, VK-8, VK-9, VK-10, VK-11.

- M2 Core Flow: VK-5, VK-12, VK-13, VK-14, VK-15, VK-21, VK-25, VK-26,
  VK-27, VK-28, VK-29.

- M3 AI & Disputes: VK-16, VK-17, VK-18, VK-30, VK-34, VK-36.

- M4 Distribution: VK-19, VK-20, VK-31.

- M5 Hardening & Demo: VK-22, VK-23, VK-33, VK-35, VK-37, VK-38, VK-39,
  VK-40.

## 12.4 Critical Path

The demo-critical path runs: VK-1 → VK-6 → VK-7 → VK-11 → VK-12 → VK-13
→ VK-14 → VK-15 → VK-16 → VK-17 → VK-18 → VK-19 → VK-31 → VK-40.
Contract work (VK-6/7) is the longest pole; start it on day one in
parallel with the frontend scaffold (VK-24).
