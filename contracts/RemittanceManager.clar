;; RemittanceManager.clar
;; Core contract for managing remittances with optional donations.
;; Expanded for sophistication: includes history tracking, admin controls, pausing, fees, multiple donations, events.

;; Traits (assuming defined elsewhere, but for completeness)
(define-trait charity-registry-trait
  (
    (is-approved (principal) (response bool uint))
    (get-charity (principal) (response {name: (string-ascii 50), description: (string-ascii 200), wallet: principal, approved: bool} uint))
  )
)

(define-trait remittance-token-trait
  (
    (transfer (uint principal principal (optional (buff 34))) (response bool uint))
    (get-balance (principal) (response uint uint))
  )
)

(define-trait donation-vault-trait
  (
    (deposit (principal uint) (response bool uint))
  )
)

(define-trait transparency-logger-trait
  (
    (log-event (principal principal uint uint principal) (response uint uint))
  )
)

;; Constants
(define-constant ERR-INVALID-PERCENTAGE (err u400))
(define-constant ERR-TRANSFER-FAILED (err u401))
(define-constant ERR-NOT-APPROVED-CHARITY (err u402))
(define-constant ERR-INSUFFICIENT-BALANCE (err u403))
(define-constant ERR-PAUSED (err u404))
(define-constant ERR-NOT-ADMIN (err u405))
(define-constant ERR-INVALID-FEE (err u406))
(define-constant ERR-NO-DONATIONS (err u407))
(define-constant ERR-INVALID-RECIPIENT (err u408))
(define-constant ERR-LOGGING-FAILED (err u409))
(define-constant ERR-ALREADY-INITIALIZED (err u410))
(define-constant ERR-INVALID-AMOUNT (err u411))
(define-constant ERR-MAX-DONATIONS-EXCEEDED (err u412))

(define-constant MAX-DONATION-SPLITS u5) ;; Max charities per remittance
(define-constant MAX-FEE-PERCENT u10) ;; Max admin fee 10%

;; Data Variables
(define-data-var admin principal tx-sender)
(define-data-var paused bool false)
(define-data-var admin-fee-percent uint u1) ;; 1% default fee
(define-data-var total-remittances uint u0)
(define-data-var total-donations uint u0)
(define-data-var contract-initialized bool false)

;; Data Maps
(define-map remittance-history
  { remittance-id: uint }
  {
    sender: principal,
    recipient: principal,
    amount: uint,
    fee: uint,
    donations: (list 5 {charity: principal, amount: uint}),
    timestamp: uint,
    status: (string-ascii 20)
  }
)

(define-map user-remittances
  { user: principal }
  { count: uint, ids: (list 100 uint) } ;; Limited to 100 for gas
)

;; Private Functions
(define-private (calculate-fee (amount uint))
  (/ (* amount (var-get admin-fee-percent)) u100)
)

(define-private (validate-donations (donations (list 5 {charity: principal, percent: uint})) (registry <charity-registry-trait>))
  (fold validate-donation-entry donations (ok u0))
)

(define-private (validate-donation-entry (entry {charity: principal, percent: uint}) (acc (response uint uint)))
  (match acc
    total-percent
    (let ((charity (get charity entry))
          (percent (get percent entry)))
      (asserts! (and (> percent u0) (<= percent u100)) ERR-INVALID-PERCENTAGE)
      (asserts! (unwrap! (contract-call? registry is-approved charity) ERR-NOT-APPROVED-CHARITY) ERR-NOT-APPROVED-CHARITY)
      (ok (+ total-percent percent))
    )
    error error
  )
)

(define-private (process-donations (donations (list 5 {charity: principal, percent: uint})) (total-amount uint) (vault <donation-vault-trait>))
  (fold process-donation-entry donations (ok (list )))
)

(define-private (process-donation-entry (entry {charity: principal, percent: uint}) (acc (response (list 5 {charity: principal, amount: uint}) uint)))
  (match acc
    donation-list
    (let ((charity (get charity entry))
          (percent (get percent entry))
          (donation-amount (/ (* total-amount percent) u100)))
      (if (> donation-amount u0)
        (try! (contract-call? vault deposit charity donation-amount))
        (ok true)
      )
      (ok (append donation-list {charity: charity, amount: donation-amount}))
    )
    error error
  )
)

;; Public Functions
(define-public (initialize-contract (initial-admin principal) (initial-fee uint))
  (begin
    (asserts! (not (var-get contract-initialized)) ERR-ALREADY-INITIALIZED)
    (asserts! (<= initial-fee MAX-FEE-PERCENT) ERR-INVALID-FEE)
    (var-set admin initial-admin)
    (var-set admin-fee-percent initial-fee)
    (var-set contract-initialized true)
    (ok true)
  )
)

(define-public (send-remittance 
  (recipient principal) 
  (amount uint) 
  (donations (list 5 {charity: principal, percent: uint})) 
  (registry <charity-registry-trait>) 
  (token <remittance-token-trait>)
  (vault <donation-vault-trait>)
  (logger <transparency-logger-trait>))
  (begin
    (asserts! (not (var-get paused)) ERR-PAUSED)
    (asserts! (> amount u0) ERR-INVALID-AMOUNT)
    (asserts! (not (is-eq recipient tx-sender)) ERR-INVALID-RECIPIENT)
    (asserts! (<= (len donations) MAX-DONATION-SPLITS) ERR-MAX-DONATIONS-EXCEEDED)
    
    (let ((sender-balance (unwrap! (contract-call? token get-balance tx-sender) ERR-INSUFFICIENT-BALANCE)))
      (asserts! (>= sender-balance amount) ERR-INSUFFICIENT-BALANCE)
      
      (let ((total-donation-percent (unwrap! (validate-donations donations registry) ERR-NOT-APPROVED-CHARITY)))
        (asserts! (<= total-donation-percent u100) ERR-INVALID-PERCENTAGE)
        
        (let ((fee (calculate-fee amount))
              (net-amount (- amount fee))
              (donation-total (/ (* net-amount total-donation-percent) u100))
              (remit-amount (- net-amount donation-total))
              (remittance-id (+ (var-get total-remittances) u1)))
          
          ;; Transfer fee to admin
          (try! (contract-call? token transfer fee tx-sender (var-get admin) none))
          
          ;; Transfer remittance
          (try! (contract-call? token transfer remit-amount tx-sender recipient none))
          
          ;; Process donations
          (let ((processed-donations (unwrap! (process-donations donations donation-total vault) ERR-TRANSFER-FAILED)))
            
            ;; Log event
            (let ((log-id (unwrap! (contract-call? logger log-event tx-sender recipient amount donation-total (unwrap-panic (element-at? (map get charity processed-donations) u0))) ERR-LOGGING-FAILED)))
              (print { event: "remittance-sent", id: remittance-id, log-id: log-id })
            )
            
            ;; Update history
            (map-set remittance-history {remittance-id: remittance-id}
              {
                sender: tx-sender,
                recipient: recipient,
                amount: amount,
                fee: fee,
                donations: processed-donations,
                timestamp: block-height,
                status: "completed"
              }
            )
            
            ;; Update user remittances
            (let ((user-data (default-to {count: u0, ids: (list)} (map-get? user-remittances {user: tx-sender}))))
              (map-set user-remittances {user: tx-sender}
                {count: (+ (get count user-data) u1), ids: (unwrap-panic (as-max-len? (append (get ids user-data) remittance-id) u100))}
              )
            )
            
            (var-set total-remittances remittance-id)
            (var-set total-donations (+ (var-get total-donations) donation-total))
            (ok remittance-id)
          )
        )
      )
    )
  )
)

(define-public (pause-contract)
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) ERR-NOT-ADMIN)
    (var-set paused true)
    (ok true)
  )
)

(define-public (unpause-contract)
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) ERR-NOT-ADMIN)
    (var-set paused false)
    (ok true)
  )
)

(define-public (set-admin-fee (new-fee uint))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) ERR-NOT-ADMIN)
    (asserts! (<= new-fee MAX-FEE-PERCENT) ERR-INVALID-FEE)
    (var-set admin-fee-percent new-fee)
    (ok true)
  )
)

(define-public (transfer-admin (new-admin principal))
  (begin
    (asserts! (is-eq tx-sender (var-get admin)) ERR-NOT-ADMIN)
    (var-set admin new-admin)
    (ok true)
  )
)

;; Read-Only Functions
(define-read-only (get-remittance-details (remittance-id uint))
  (map-get? remittance-history {remittance-id: remittance-id})
)

(define-read-only (get-user-remittances (user principal))
  (map-get? user-remittances {user: user})
)

(define-read-only (get-total-remittances)
  (ok (var-get total-remittances))
)

(define-read-only (get-total-donations)
  (ok (var-get total-donations))
)

(define-read-only (get-admin)
  (ok (var-get admin))
)

(define-read-only (get-admin-fee-percent)
  (ok (var-get admin-fee-percent))
)

(define-read-only (is-paused)
  (ok (var-get paused))
)