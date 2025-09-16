# # CharityLinkedRemittances

## Overview

CharityLinkedRemittances is a Web3 project built on the Stacks blockchain using Clarity smart contracts. It enables users to send remittances (financial transfers) with an optional donation component, where a percentage of the transfer can be directed to registered charities. All transactions and donations are recorded transparently on the blockchain, ensuring accountability and trust. This solves real-world problems in global remittances, which exceed $500 billion annually, by integrating charitable giving with transparency to combat issues like fraud, lack of donor confidence, and inefficient fund distribution in charitable organizations. By leveraging blockchain, donors can track exactly how their contributions are used, fostering greater participation in philanthropy during everyday financial transfers.

The project uses STX as the base currency for simplicity, but includes a custom fungible token for remittance representation. It involves 6 smart contracts for modularity, security, and extensibility.

## Features

- **Optional Donations**: Users can specify a donation percentage (0-100%) during remittances, automatically splitting funds.
- **Charity Registry**: Admins or governance approve charities to receive donations.
- **Transparent Tracking**: All donations and withdrawals are logged on-chain for public verification.
- **Secure Transfers**: Uses escrow-like mechanics for safe remittances.
- **Governance**: Token holders can vote on adding/removing charities.
- **Real-World Impact**: Addresses trust deficits in charities and enhances remittance efficiency in developing economies.

## Installation and Setup

1. Install Clarinet: `cargo install clarinet`.
2. Create a new project: `clarinet new charity-linked-remittances`.
3. Add the contracts below to the `contracts` folder.
4. Test with `clarinet test`.
5. Deploy to Stacks testnet using Clarinet or Hiro tools.

## Smart Contracts

Below are the 6 Clarity smart contracts. Each is self-contained with comments for clarity.

### 1. RemittanceToken.clar (SIP-010 Fungible Token for Remittances)

This contract defines a fungible token (RTK) used for remittances, implementing the SIP-010 standard.

```clarity
;; RemittanceToken.clar
;; A SIP-010 compliant fungible token for remittances.

(define-constant contract-owner tx-sender)
(define-constant err-owner-only (err u100))
(define-constant err-insufficient-balance (err u101))
(define-constant err-invalid-sender (err u102))

(define-fungible-token remittance-token u1000000000000) ;; Max supply: 1 trillion

(define-public (transfer (amount uint) (sender principal) (recipient principal) (memo (optional (buff 34))))
  (begin
    (asserts! (is-eq tx-sender sender) err-invalid-sender)
    (try! (ft-transfer? remittance-token amount sender recipient))
    (ok true)
  )
)

(define-public (get-name)
  (ok "Remittance Token")
)

(define-public (get-symbol)
  (ok "RTK")
)

(define-public (get-decimals)
  (ok u6)
)

(define-public (get-balance (account principal))
  (ok (ft-get-balance remittance-token account))
)

(define-public (get-total-supply)
  (ok (ft-get-supply remittance-token))
)

(define-public (get-token-uri)
  (ok none)
)

(define-public (mint (amount uint) (recipient principal))
  (begin
    (asserts! (is-eq tx-sender contract-owner) err-owner-only)
    (ft-mint? remittance-token amount recipient)
  )
)
```

### 2. CharityRegistry.clar (Registry for Approved Charities)

This contract manages a registry of approved charities, including their details.

```clarity
;; CharityRegistry.clar
;; Registry for approved charities.

(define-constant err-not-admin (err u200))
(define-constant err-charity-exists (err u201))
(define-constant err-charity-not-found (err u202))

(define-data-var admin principal tx-sender)

(define-map charities principal 
  { name: (string-ascii 50), 
    description: (string-ascii 200), 
    wallet: principal,
    approved: bool })

(define-public (add-charity (charity-principal principal) (name (string-ascii 50)) (desc (string-ascii 200)))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) err-not-admin)
    (asserts! (is-none (map-get? charities charity-principal)) err-charity-exists)
    (map-set charities charity-principal {name: name, description: desc, wallet: charity-principal, approved: true})
    (ok true)
  )
)

(define-public (remove-charity (charity-principal principal))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) err-not-admin)
    (asserts! (is-some (map-get? charities charity-principal)) err-charity-not-found)
    (map-delete charities charity-principal)
    (ok true)
  )
)

(define-read-only (get-charity (charity-principal principal))
  (map-get? charities charity-principal)
)

(define-read-only (is-approved (charity-principal principal))
  (match (map-get? charities charity-principal)
    details (get approved details)
    false
  )
)
```

### 3. DonationVault.clar (Vault for Holding Donations)

This contract holds donations in vaults for each charity, allowing withdrawal by the charity wallet.

```clarity
;; DonationVault.clar
;; Vaults to hold donations per charity.

(define-constant err-not-charity (err u300))
(define-constant err-no-funds (err u301))

(define-map vaults principal uint)

(define-public (deposit (charity principal) (amount uint))
  (begin
    (try! (stx-transfer? amount tx-sender (as-contract tx-sender)))
    (map-set vaults charity (+ (default-to u0 (map-get? vaults charity)) amount))
    (ok true)
  )
)

(define-public (withdraw (amount uint))
  (let ((balance (default-to u0 (map-get? vaults tx-sender))))
    (asserts! (> balance u0) err-no-funds)
    (asserts! (<= amount balance) err-no-funds)
    (as-contract (try! (stx-transfer? amount tx-sender tx-sender)))
    (map-set vaults tx-sender (- balance amount))
    (ok true)
  )
)

(define-read-only (get-vault-balance (charity principal))
  (ok (default-to u0 (map-get? vaults charity)))
)
```

### 4. RemittanceManager.clar (Core Remittance with Donation Logic)

This contract handles the remittance transfer with optional donation splitting.

```clarity
;; RemittanceManager.clar
;; Manages remittances with optional donations.

(use-trait charity-registry .CharityRegistry)
(use-trait remittance-token .RemittanceToken)

(define-constant err-invalid-percentage (err u400))
(define-constant err-transfer-failed (err u401))

(define-public (send-remittance (recipient principal) (amount uint) (donation-percent uint) (charity principal) (registry <charity-registry>))
  (begin
    (asserts! (and (>= donation-percent u0) (<= donation-percent u100)) err-invalid-percentage)
    (asserts! (contract-call? registry is-approved charity) err-not-charity)
    (let ((donation-amount (/ (* amount donation-percent) u100))
          (remit-amount (- amount donation-amount)))
      (try! (contract-call? .RemittanceToken transfer remit-amount tx-sender recipient none))
      (if (> donation-amount u0)
        (try! (contract-call? .DonationVault deposit charity donation-amount))
        (ok true)
      )
      (ok true)
    )
  )
)
```

### 5. TransparencyLogger.clar (Logging for Transparency)

This contract logs all events for public querying.

```clarity
;; TransparencyLogger.clar
;; Logs remittances and donations for transparency.

(define-map logs uint {sender: principal, recipient: principal, amount: uint, donation: uint, charity: principal, timestamp: uint})

(define-data-var log-counter uint u0)

(define-public (log-event (sender principal) (recipient principal) (amount uint) (donation uint) (charity principal))
  (let ((id (var-get log-counter)))
    (map-set logs id {sender: sender, recipient: recipient, amount: amount, donation: donation, charity: charity, timestamp: block-height})
    (var-set log-counter (+ id u1))
    (ok id)
  )
)

(define-read-only (get-log (id uint))
  (map-get? logs id)
)
```

### 6. Governance.clar (Governance for Charity Management)

This contract allows RTK holders to vote on charity additions/removals.

```clarity
;; Governance.clar
;; Simple governance for managing charities.

(use-trait remittance-token .RemittanceToken)
(use-trait charity-registry .CharityRegistry)

(define-constant err-not-enough-tokens (err u500))
(define-constant min-vote-threshold u1000) ;; Min tokens to vote

(define-map proposals uint {proposer: principal, action: (string-ascii 10), target: principal, votes-for: uint, votes-against: uint, active: bool})

(define-data-var proposal-counter uint u0)

(define-public (propose (action (string-ascii 10)) (target principal) (token <remittance-token>))
  (begin
    (asserts! (>= (contract-call? token get-balance tx-sender) min-vote-threshold) err-not-enough-tokens)
    (let ((id (var-get proposal-counter)))
      (map-set proposals id {proposer: tx-sender, action: action, target: target, votes-for: u0, votes-against: u0, active: true})
      (var-set proposal-counter (+ id u1))
      (ok id)
    )
  )
)

(define-public (vote (proposal-id uint) (vote-for bool))
  (let ((proposal (unwrap! (map-get? proposals proposal-id) err-proposal-not-found)))
    (asserts! (get active proposal) err-proposal-inactive)
    (let ((tokens (contract-call? .RemittanceToken get-balance tx-sender)))
      (asserts! (> tokens u0) err-not-enough-tokens)
      (if vote-for
        (map-set proposals proposal-id (merge proposal {votes-for: (+ (get votes-for proposal) tokens)}))
        (map-set proposals proposal-id (merge proposal {votes-against: (+ (get votes-against proposal) tokens)}))
      )
      (ok true)
    )
  )
)

(define-public (execute-proposal (proposal-id uint) (registry <charity-registry>))
  (let ((proposal (unwrap! (map-get? proposals proposal-id) err-proposal-not-found)))
    (asserts! (get active proposal) err-proposal-inactive)
    (asserts! (> (get votes-for proposal) (get votes-against proposal)) err-not-approved)
    (map-set proposals proposal-id (merge proposal {active: false}))
    (if (is-eq (get action proposal) "add")
      (contract-call? registry add-charity (get target proposal) "New Charity" "Description")
      (if (is-eq (get action proposal) "remove")
        (contract-call? registry remove-charity (get target proposal))
        (err u501)
      )
    )
  )
)
```

## Usage Example

1. Deploy all contracts.
2. Mint RTK tokens to users.
3. Add charities via Governance or admin.
4. Users call `send-remittance` in RemittanceManager, specifying donation % and charity.
5. Logs are created in TransparencyLogger.
6. Charities withdraw from DonationVault.

## Contributing

Fork the repo, add improvements, and submit a PR.

## License

MIT License.