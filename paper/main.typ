// SafeVaultQ: technical paper. Every figure is measured by us (program/tests, sdk/test) or attributed to its source.
// Build: paper/build.sh → app/public/papers/safevaultq-technical-paper-v1.pdf

#let ink = rgb("#101214")
#let muted = rgb("#5a6068")
#let rule = rgb("#d5d8dc")
#let acid = rgb("#c6f432")
#let acidInk = rgb("#4d6b00")
#let soft = rgb("#f3f4f5")

#set document(
  title: "SafeVaultQ: a two-key SOL vault with hash-based post-quantum signatures",
  author: "SafeVaultQ team",
  date: datetime(year: 2026, month: 12, day: 6),
  keywords: ("post-quantum", "XMSS", "Solana", "hash-based signatures", "vault"),
)
#set page(
  paper: "a4",
  margin: (x: 2.2cm, top: 2.4cm, bottom: 2.4cm),
  numbering: "1",
  header: context {
    if counter(page).get().first() > 1 [
      #set text(8pt, fill: muted)
      SafeVaultQ technical paper, v1.4 #h(1fr) December 2026
      #v(-4pt)
      #line(length: 100%, stroke: 0.4pt + rule)
    ]
  },
  footer: context [
    #set text(8pt, fill: muted)
    #h(1fr) #counter(page).display("1 / 1", both: true)
  ],
)
#set text(font: "Libertinus Serif", size: 10.5pt, fill: ink, lang: "en", hyphenate: true)
#set par(justify: true, leading: 0.62em, spacing: 1.05em)
#show raw: set text(font: "DejaVu Sans Mono", size: 8.4pt)
#show raw.where(block: true): it => block(fill: soft, inset: 9pt, radius: 1pt, width: 100%, it)
#set heading(numbering: "1.1")
#show heading.where(level: 1): it => {
  v(1.1em)
  set text(13pt, weight: "bold")
  it
  v(0.35em)
}
#show heading.where(level: 2): it => {
  v(0.6em)
  set text(11pt, weight: "bold")
  it
  v(0.15em)
}
#show link: it => text(fill: rgb("#1f4f8a"), it)
#set table(stroke: (x, y) => (top: if y == 0 { 0.8pt + ink } else if y == 1 { 0.5pt + ink } else { 0.3pt + rule }, bottom: 0.3pt + rule), inset: (x: 5pt, y: 4.5pt))
#set table(align: left)
#show table: set text(8.8pt)
#show table: set par(justify: false)
#show figure.caption: it => {
  set text(9pt)
  set par(justify: true)
  [*#it.supplement #context it.counter.display(it.numbering).* #it.body]
}
#show figure: set block(spacing: 1.4em)
#set figure(gap: 0.8em)
#show figure.where(kind: table): set figure.caption(position: top)

#let note(body) = block(breakable: false, fill: soft, stroke: (left: 2.5pt + acidInk), inset: (x: 10pt, y: 8pt), width: 100%, text(9.5pt, body))

// ---------------------------------------------------------------- title block
#block(width: 100%)[
  #box(fill: acid, inset: (x: 5pt, y: 2.5pt), text(8pt, weight: "bold", tracking: 0.08em, fill: ink)[TECHNICAL PAPER · V1.4])
  #h(6pt) #text(8.5pt, fill: muted)[6 December 2026 · Live on Solana mainnet]
  #v(14pt)
  #text(21pt, weight: "bold")[SafeVaultQ: a two-key SOL vault with \ hash-based post-quantum signatures]
  #v(6pt)
  #text(12pt, fill: muted)[Design, research method and evaluation of a non-custodial vault on Solana]
  #v(10pt)
  #text(10pt)[SafeVaultQ team · #link("https://safevaultq.com")[safevaultq.com]]
]
#v(8pt)
#line(length: 100%, stroke: 0.5pt + rule)

#block(inset: (x: 18pt))[
  #set par(justify: true)
  #text(10pt)[
    *Abstract.* Every Solana account is controlled by an Ed25519 key, and every Solana address is that key's public half. A cryptographically relevant quantum computer running Shor's algorithm could derive the private key from the address, so funds would be exposed on the day such a machine exists, whatever their owner does then. We present SafeVaultQ, a non-custodial vault program in which every outflow of SOL requires two signatures: the owner's Ed25519 wallet signature and a stateful hash-based signature (a DKKW25 generalized XMSS tree of 256 Winternitz one-time keys over Keccak-256) derived from a separate 24-word phrase. Because XMSS signatures are 1,037 bytes and the most used Solana wallets cannot yet sign the larger version 1 transactions, we split each protected action into two version 0 transactions joined by a write-once, content-addressed buffer account. We describe the threat model, the method we followed (a written decision log, falsifiable spikes, independent adversarial reviews, mutation testing and randomized invariants), the design of the signed message, leaf management, native staking and an optional rescue phrase that can move a vault to a new wallet after a seven-day delay the owner can cancel, and our measurements: about 36,300 compute units per XMSS verification, 45,391 for a complete withdrawal, 82 program tests with 26 of 27 disabled security checks caught in the core program and 47 of 47 in the rescue paths, and an end-to-end run on devnet with a production wallet. We also state what the design does not protect. The program is live on Solana mainnet, with a deposit cap of 100 SOL per vault and its upgrade authority held by a 2-of-3 multisig with a seven-day time lock.
  ]
]

#v(4pt)
#note[
  *Status.* Live on Solana mainnet since 6 December 2026, as a beta capped at 100 SOL per vault. Program `BRACSSyp8qeN9znkE9TFXv99urTbzpcUxbV3CKbpj31L`; upgrade authority and administration held by the Squads multisig `DLGg9s5r7hZjthDbjprz6rTZU5LSAUhtfzJujFnir19o`. Figures in this paper were measured by us between 5 and 6 December 2026 unless a source is given.
]

// ---------------------------------------------------------------- 1
= Introduction

Public-key signatures protect almost every digital asset today, and most of them rely on the hardness of the discrete logarithm problem on elliptic curves. Shor's algorithm @shor1997 solves that problem in polynomial time on a large, fault-tolerant quantum computer. Detailed resource estimates for breaking 256-bit elliptic curves have been published @roetteler2017, estimates for RSA-2048 dropped below one million noisy qubits in 2025 @gidney2025, and hardware groups now report error correction below threshold @willow2024. Nobody can date the arrival of a cryptographically relevant quantum computer (CRQC), and reasonable analysts disagree @a16z @helius. Standards bodies have nonetheless scheduled the deprecation of classical signatures @nistir8547.

Blockchains are more exposed than most systems for two reasons. First, the exposure is retroactive: a signature or a public key published today stays public forever. Second, on Solana the address _is_ the Ed25519 public key, so every account is in the "long exposure" situation that Bitcoin proposals try to avoid @bip360 @chaincode2025. Network-level migrations are under discussion @solanapq @helius, but they protect the chain's own keys first, and they require each holder to act.

*Problem.* We wanted a way for an ordinary SOL holder to put funds behind a lock that a CRQC cannot open, today, without waiting for a protocol upgrade, without giving custody to anyone, and with a user experience close to a normal wallet.

*Contributions.* This paper makes five contributions.
+ A design in which every outflow requires both an Ed25519 signature and a hash-based post-quantum signature, with keys derived from a separate 24-word phrase that the wallet never sees (@design).
+ A two-transaction flow that fits a 1,037-byte XMSS signature into standard Solana transactions signed by existing wallets, through a write-once, content-addressed buffer (@flow).
+ A signed message and a leaf-management scheme that make replays, leaf reuse and cross-network confusion fail on-chain (@message, @leaves).
+ Non-custodial native staking from the vault, where the post-quantum signature also guards delegation (@staking).
+ A documented research method, with measurements, review findings and their fixes (@method, @security, @evaluation), and an explicit list of what the design does not protect (@limits).

// ---------------------------------------------------------------- 2
= Background

== Ed25519 on Solana
Solana transactions are signed with Ed25519. A program can check that an account signed the transaction (`is_signer`), and wallets expose only this signature scheme. Transactions in the legacy and version 0 formats are limited to 1,232 bytes. A version 1 format allowing 4,096 bytes is active on mainnet, but at the time of writing Phantom and Ledger cannot sign it @phantom407 @ledger248. Programs pay for computation in compute units (CU), with a default budget of 200,000 CU per instruction and a maximum of 1.4 million per transaction.

== Hash-based signatures
A Winternitz one-time signature (WOTS) reveals intermediate values of hash chains. Its security rests only on properties of the hash function, which quantum computers are not known to break: Grover's algorithm @grover1996 speeds up generic search quadratically but does not recover a secret from a public value the way Shor's algorithm does. The cost is statefulness: a one-time key that signs two different messages lets anyone forge @solanawinternitz. XMSS @rfc8391 authenticates many one-time keys under one public key with a Merkle tree. Stateless SPHINCS+ has been standardized as SLH-DSA @fips205, at the cost of much larger signatures.

The library we use, `solana-xmss` @solanaxmss, implements the generalized XMSS of Drake, Khovratovich, Kudinov and Wagner (DKKW25) @dkkw25 with 256 "target-sum" Winternitz leaves over Keccak-256, verified on-chain with Solana's `sol_keccak256` syscall. Its parameters target 128-bit classical and 64-bit quantum security, according to the library's own parameter test. It is not the XMSS profile of RFC 8391.

*Security level.* "64-bit quantum" is the Grover-adjusted way of stating NIST security category 1, defined as at least as hard to break as a key search on AES-128. It is the category of Falcon-512, ML-DSA-44 and SLH-DSA-128, the smallest parameter sets of the standardized schemes. Higher categories exist for every family, at the cost of larger signatures and more computation; we discuss this trade-off in @limits.

== Prior Solana work
A first "Winternitz vault" @winternitzvault showed that a Solana program can verify a hash-based signature. Its v0.1 primitive lacked a checksum, so a published signature could be reworked to sign another message @winternitzflaw; this was fixed in later versions. A Squads contributor tested Falcon-512 multisig voting on mainnet @squadsfalcon. We are not aware of a deployed vault that combines a many-time hash-based key, dual signatures and native staking on Solana.

// ---------------------------------------------------------------- 3
= Threat model <threat>

We consider seven adversaries, and every code review in the project was written against this list:
+ a quantum attacker who knows every Ed25519 private key whose public key is on-chain;
+ a classical thief who holds the owner's Ed25519 key (malware, drainer, leaked seed);
+ a user who sends forged accounts or data to the program;
+ the slot leader or an RPC node, which see a transaction before it lands;
+ a compromised front end, CDN or npm dependency;
+ a compromised administrator, including ourselves;
+ a griefer who gains nothing but wants to block funds or reduce yield.

*Goals.* No lamport may leave a vault without a valid post-quantum signature from its owner, except back into the vault (stake collection) or to the treasury as a fee the owner signed for. A signature must be valid for exactly one action on one vault on one network. Funds must never be frozen by a third party.

*Non-goals.* We do not protect Solana's consensus, validators or the owner's wallet outside the vault, which remain classical. We cannot protect against bugs in our program or in the post-quantum library, against the loss of the phrase or the wallet, or against a phishing site that obtains the phrase. @limits returns to these limits.

// ---------------------------------------------------------------- 4
= Research method <method>

We wrote five rules before any code and applied them to every change.

+ *Check before deciding.* Each decision of code or architecture answers three questions in writing: can it open a vulnerability, is it feasible, and what does it imply for security, cost, user experience, legal status and reversibility.
+ *Log every decision.* A decision log records context, options, risks, the choice and who validated it. It holds 41 entries at the time of writing; product-level choices were validated by the project owner, never defaulted.
+ *Trust no library unread.* We read `solana-xmss` and `solana-winternitz` in full, rebuilt their npm packages from source and compared them byte for byte (identical), and pinned exact versions.
+ *Measure, do not copy.* Every size and CU figure in this paper was measured by us in the Solana virtual machine or on devnet, not taken from a README.
+ *Nothing reaches mainnet* without a deposit cap and an upgrade authority under multisig with a time lock.

== Feasibility study and candidate schemes
We first compared the post-quantum signature schemes that can be verified by a Solana program (@schemes). Lattice schemes reuse keys freely but cost five to seven times more computation, and the available Falcon implementation follows Round 3 rather than the coming FN-DSA standard. Plain Winternitz is the cheapest but one-time: a transaction that fails to land pushes the user to sign again with the same key, which enables forgery. XMSS keeps hash-only assumptions and allows 256 signatures per key for 188 more bytes and about 1,700 more CU.

*Why not a stateless scheme.* Statelessness removes the leaf bookkeeping, and we considered it seriously. SLH-DSA, the standardized stateless hash-based scheme, produces signatures of 7,856 bytes at its smallest category 1 parameter set and 17,088 bytes for the fast variant @fips205: neither fits in a version 1 transaction of 4,096 bytes, so it would need more buffer transactions, not fewer. Lattice schemes are stateless and smaller, but cost five to seven times more computation and rest on younger assumptions. The binding constraint is not Solana's transaction limit, which already allows 4,096 bytes, but wallet support: as long as Phantom and Ledger sign only version 0 transactions, any scheme whose signature exceeds about 900 bytes needs a buffer.

#figure(
  table(
    columns: (auto, auto, auto, auto, 1fr),
    align: (left, right, right, left, left),
    table.header[Scheme][Signature][Verify (CU)][Key reuse][Decision],
    [Winternitz 0.3.0], [849 B], [≈34,800], [once], [rejected alone: retry after a failed transaction forges],
    [XMSS (DKKW25) 0.1.0], [1,037 B], [≈36,300#super[a]], [256 leaves], [*selected*],
    [Falcon-512], [666 B + 897 B key], [≈175,000], [unlimited], [Round 3, not FN-DSA; constant-time signing is hard to implement @cloudflarepq],
    [ML-DSA], [2,420 B], [≈261,000#super[b]], [unlimited], [too costly for the gain],
    [SLH-DSA-128s / 128f], [7,856 / 17,088 B], [not measured], [unlimited], [larger than a 4,096-byte version 1 transaction],
  ),
  caption: [Candidate signature schemes for on-chain verification. #super[a]Measured by us; the README states about 36,500. #super[b]With a prepared key, whose preparation costs about 1.09 M CU. Other figures from the libraries' documentation, 5 December 2026.],
) <schemes>

== Falsifiable spikes
Before writing the program, we turned each uncertainty into a spike with a yes/no outcome and kept the code disposable (@spikes). One spike failed: Phantom's extension could not sign version 1 transactions ("Reached end of buffer unexpectedly"), and neither could Ledger. Rather than wait, we redesigned the flow around version 0 transactions (@flow).

#figure(
  table(
    columns: (auto, 1fr, 1fr),
    table.header[Spike][Question][Outcome],
    [S1], [Derive an XMSS key deterministically from 24 words?], [Yes, through `SecretKey.fromSecrets` fed by SHAKE256; same seed gives the same key.],
    [S2], [Sign in a browser?], [Yes, pure TypeScript: key derivation ≈355 ms, signature ≈1 ms in Chrome, 64 KB bundle.],
    [S1×S2], [Do browser signatures pass the on-chain verifier?], [Yes, in the Solana VM: 36,293 to 36,305 CU; invalid signatures rejected at 1,272 CU.],
    [S3], [Do wallets sign version 1 transactions?], [*No* for Phantom and Ledger; Backpack yes. Worked around (@flow).],
    [S4], [Size and CU of the chosen flow?], [Two version 0 transactions suffice (@flow).],
    [S6], [Is a toolchain upgrade needed?], [No.],
    [S7], [Upgrade authority under post-quantum multisig with time lock?], [Multisig and time lock available; post-quantum signers only demonstrated.],
  ),
  placement: auto,
  caption: [Phase 0 spikes, 5 December 2026.],
) <spikes>

== Reviews, mutation testing and invariants
Each phase ended with an adversarial review performed without access to the authors' notes and reasoning, reading only the code against the threat model of @threat. Findings, fixes and accepted risks are in @findings.

To check that the tests actually test something, we ran mutation testing by hand: we disabled each security check of the program one at a time and verified that at least one test failed. Finally, the invariants of @invariants run as reproducible randomized sequences that mix legitimate actions with attacks.

== Phases
The work followed phases with written exit criteria: decisions and spikes; program core; staking; SDK and front end; hardening; devnet beta; capped mainnet. All are complete: the capped mainnet beta opened on 6 December 2026 (@mainnet).

// ---------------------------------------------------------------- 5
= Design <design>

== Accounts and keys
The program is written with Pinocchio @pinocchio, without a framework, so every owner, signer, PDA, discriminator and duplicate-account check is explicit and has a negative test. It uses four kinds of accounts:

- `Config` (PDA `["config"]`): current fees, deposit cap, admin and treasury destination.
- `Vault` (PDA `["vault", owner, vault_id]`, 448 bytes): the creator's Ed25519 address, the wallet currently in control (the same until a rescue), the 41-byte XMSS public key and its key index, the next acceptable leaf, the action counter (nonce), up to 8 stake slots with their capital, and the optional rescue key with at most one pending request (@rescue).
- Signature buffer (PDA `["pqsig", vault, nonce, keccak(head)]`): the head of a pending post-quantum signature.
- Rescue buffer (PDA `["pqrec", vault, nonce, keccak(head), payer]`): the same for rescue messages, written by any payer (@rescue).
- Stake accounts (PDA `["stake", vault, generation]`): native stake accounts whose staker and withdrawer authority is the vault.

The 24-word phrase is a BIP39 mnemonic @bip39 with 256 bits of entropy, generated in the browser with `crypto.getRandomValues` and never transmitted. The XMSS secrets are derived from the 64-byte BIP39 seed with SHAKE256 @fips202 under a domain separator, as in @derivation. Binding the network's genesis hash and the vault address was a correction found during design: an earlier derivation depended only on a vault index, so the same words used on devnet and mainnet, or with two wallets, would have produced the same key and signed leaf 0 twice.

#figure(
  ```
  secrets = SHAKE256( "QVAULT/xmss-keygen/v2" ‖ genesis_hash[32] ‖ vault_address[32]
                      ‖ key_index[u32] ‖ bip39_seed[64] )
  salt    = SHAKE256( "QVAULT/xmss-salt/v2"   ‖ genesis_hash ‖ vault_address ‖ key_index
                      ‖ leaf ‖ digest ‖ bip39_seed ‖ counter )
  ```,
  caption: [Key and salt derivation. All inputs have a fixed size. The vault address already commits to the program, the owner and the vault index.],
  kind: image,
) <derivation>

== The signed message <message>
The program never accepts a digest from the client. It rebuilds the message from the instruction's arguments and verifies the XMSS signature against it (@digest). Without this rule, any valid signature over anything would pass, and the library's own example takes the digest as input. All fields have a fixed size, so no two different actions can encode to the same bytes.

#figure(
  table(
    columns: (auto, auto, 1fr),
    align: (left, right, left),
    table.header[Field][Bytes][Purpose],
    [`"QVAULT-v1"`], [9], [domain separation from any other use of the key],
    [program id], [32], [binds the deployment],
    [genesis hash], [32], [prevents devnet to mainnet replay; fixed at compile time per network],
    [vault address], [32], [binds the vault],
    [action tag], [1], [create, withdraw, stake, deactivate, rotate, close, set rescue key, start rescue, cancel rescue],
    [nonce], [8], [must equal the vault's counter, which increments before any transfer],
    [expiry slot], [8], [refused after this slot; the client sets current slot + 9,000 (≈1 hour)],
    [max fee (bps)], [2], [refused if the live fee is higher],
    [parameters], [0 to 73], [withdraw: amount and destination; stake: slot, amount, vote account; rotate or set rescue: a key; start rescue: new wallet and new key],
  ),
  caption: [Signed digest: `keccak256` of the concatenation of these fields.],
) <digest>

There is deliberately no blockhash in the message. A transaction that expires can be sent again with exactly the same post-quantum signature, and the expiry slot bounds how long a signed message stays usable.

== Two transactions, one wallet approval <flow>
A 1,037-byte signature does not fit with its accounts in a 1,232-byte version 0 transaction. Each protected action is therefore split in two transactions, approved together in a single wallet window (`signAllTransactions`), as in @flowfig.

#figure(
  {
    set text(8.5pt)
    set par(justify: false, leading: 0.5em)
    let cell(title, body, fill: white) = rect(width: 100%, inset: 7pt, radius: 1pt, stroke: 0.6pt + ink, fill: fill)[*#title* \ #body]
    let arrow = align(center + horizon, text(13pt, fill: muted)[→])
    grid(
      columns: (1fr, 14pt, 1fr, 14pt, 1fr, 14pt, 1fr),
      cell([Browser tab], [Rebuild the digest; sign it with the next XMSS leaf (1,037 B)]),
      arrow,
      cell([Wallet], [One approval for both transactions, Ed25519]),
      arrow,
      cell([Tx 1: write], [Create a buffer whose address is derived from vault, nonce and a hash of its content; store the first 800 B. Written once, never modified.], fill: soft),
      arrow,
      cell([Tx 2: execute], [Append the last 237 B in memory; check Ed25519 signer, XMSS signature, leaf, nonce, expiry, fee; increment nonce; transfer; close the buffer.], fill: soft),
    )
  },
  caption: [Flow of a protected action. Measured sizes: write transaction 1,121 B, execution 674 to 848 B (1,133 B with a priority fee instruction). The 800-byte split keeps about 100 bytes free for instructions that some wallets add before signing.],
  kind: image,
) <flowfig>

Two properties of the buffer matter. Its address commits to a hash of its content and it can only be created, never written again, so a third party can at most create a buffer identical to ours, and sending transaction 1 again has no effect. The execution instruction re-hashes the content against the address before use. A first version of this flow let the owner's Ed25519 key overwrite or close a pending buffer; since that key is exactly what a quantum attacker recovers, it could freeze funds indefinitely. The internal review found this (H-1) and the content-addressed, write-once design replaced it, for about 600 extra CU.

If transaction 2 fails, the user sees "It stopped halfway" and can resend it: signing is deterministic (@derivation), so the retry carries the same signature and spends no new leaf.

== Leaf management <leaves>
XMSS is stateful: the program must refuse any leaf it has already accepted. We store the next acceptable leaf and require strictly increasing leaves, which is simpler than a bitmap and cannot be rolled back. The 256 leaves are budgeted as in @leafbar: ordinary actions must use a leaf below 248, and the last 8 are reserved for key rotation, so a vault can never be locked by an exhausted tree. Rotation is signed by both the old and the new key in separate buffers, which also proves possession of the new key. Vault creation consumes leaf 0 as a proof of possession, so a client bug cannot register a key that nobody can use.

#figure(
  {
    let w = 100% / 256
    set text(7.5pt)
    box(width: 100%, height: 16pt, {
      place(left, rect(width: 229 * w, height: 16pt, fill: rgb("#c9ced4"), stroke: none))
      place(left, dx: 229 * w, rect(width: 19 * w, height: 16pt, fill: rgb("#e7c96b"), stroke: none))
      place(left, dx: 248 * w, rect(width: 8 * w, height: 16pt, fill: acidInk, stroke: none))
    })
    v(2pt)
    grid(columns: (1fr, auto), align: (left, right),
      [#box(width: 7pt, height: 7pt, fill: rgb("#c9ced4")) 0–228 ordinary actions #h(10pt) #box(width: 7pt, height: 7pt, fill: rgb("#e7c96b")) 229–247 ordinary, renew prompt shown], [#box(width: 7pt, height: 7pt, fill: acidInk) 248–255 reserved for rotation])
  },
  caption: [Budget of one XMSS key. The app asks the user to renew when fewer than 20 ordinary signatures remain; renewing keeps the same 24 words and moves the vault to key index + 1.],
  kind: image,
) <leafbar>

On the client, a leaf guard is the only path to signing. It reserves a leaf in IndexedDB with strict durability _before_ signing, re-signs a reserved leaf only for the same digest, and picks a new leaf as the maximum of the on-chain leaf, the last local leaf plus one, and the highest leaf seen in the vault's on-chain buffers plus one. A device without local state (a restore from the phrase) skips 16 leaves. Signing salts are derived from the phrase instead of drawn at random, which makes a retry byte-identical; this follows the reasoning of deterministic nonces in RFC 6979 @rfc6979. The DKKW25 analysis assumes random salts; @leafsafety explains why random salts would be worse in our setting.

== Why a leaf cannot sign twice <leafsafety>
A one-time key is broken only when two signatures of _different_ messages under the same leaf become public. On-chain acceptance is not the danger: the program accepts each leaf at most once because leaves must strictly increase. The danger is publication. A signature becomes public in exactly two places, the buffer of transaction 1 and the execution of transaction 2, and we handle each case:

+ *Same message, sent again.* Salts are derived deterministically from the phrase, the leaf and the digest, so a retry produces the same bytes. Nothing new is revealed.
+ *Different message after transaction 1 landed but transaction 2 did not.* Every buffer stores its leaf in clear in its first 4 bytes. Before signing, the client reads the vault's buffers on-chain and moves past the highest leaf it finds. It trusts only buffers its own wallet could have written: rescue buffers paid by someone else are ignored, and the program refuses any buffer whose leaf field lies outside the tree.
+ *Lost local state* (new device, cleared browser, restore from the phrase). The client cannot know about a signature that was prepared but never published, so it skips 16 leaves in addition to the two checks above.

With random salts, case 1 would become dangerous: a device that lost its state and retried the same message would produce a second, different signature on the same leaf, which is exactly the forgery condition. Deterministic signing is what makes retries safe. The remaining case, two devices without shared state each abandoning more than 16 signed messages for the same key, is listed in @limits. Even then, a forged post-quantum signature would not be enough today, because every outflow also requires the owner's Ed25519 signature.

== Staking <staking>
The owner can delegate SOL from the vault to any vote account, which is part of the signed message; the native stake program checks that it is a real vote account. Stake and deactivation require both signatures, otherwise anyone could redirect or stop the yield. Collection (`reclaim_stake`) is permissionless: it can only send funds back into the vault, and it charges the commission on everything above the recorded capital, floored at zero.

An independent review of staking found that a third party could make a stake slot unusable forever by sending rent to the address just emptied by a collection (M-1). Each stake now uses a fresh address derived from a counter that only increases, so a squatted address blocks nothing. A vault holds at most 8 stakes.

== Rescue phrase <rescue>
Losing either factor used to lock a vault for good. Version 1.2 adds an optional rescue phrase: a second 24-word phrase from which a separate XMSS key is derived, under its own domain separators (`QVAULT/xmss-recovery/v1` and its salt counterpart) and bound to the network and the vault like the main key. The owner registers it with both signatures, and the rescue key signs the same message to prove it is usable. A rescue has three steps.

+ *Start.* The holder of the rescue phrase signs a message naming a new wallet and a new main key. The new wallet must sign the transaction and the new key must sign the same digest, so a request cannot name a wallet or a key that nobody holds. The program records the request with an unlock time seven days ahead, read from the cluster clock.
+ *Cancel.* Until the request is finished, the current main XMSS key alone cancels it, from any fee payer. We deliberately do not require the wallet: an attacker who has broken Ed25519 must not be able to block a cancellation, and the rescue key must not be able to bypass it. Cancelling also removes the rescue key, which may have leaked; the owner registers a new one afterwards. A cancellation may use the eight leaves reserved for rotation, so an owner who has spent the ordinary leaves can still cancel.
+ *Finish.* After the unlock time, anyone can finish the request. The wallet in control, the main key, its leaf counter and its index take the values of the request, and the old factors stop working. The vault keeps its address, so its stake accounts remain valid.

While a request is pending, the owner keeps every action except key rotation and changes to the rescue key, which would otherwise race the request. The new main key comes from a fresh phrase generated during the rescue, never from the rescue phrase itself.

Rescue messages need buffers too, but they are written by a payer that is not the vault's wallet. Rescue buffers therefore live in a separate address space that any payer can write, derived from the content and from the payer, and they return rent only to that payer. Leaf bookkeeping follows the rule of @leafsafety: rescue keys share one counter that never decreases, so a key registered a second time cannot sign a leaf twice, and the leaf that a cancelled request published for its new key is remembered with that key, so the key can never sign it again.

An independent review of the first implementation found five issues, all fixed before deployment (R-1 to R-5 in @findings). The most serious let a stranger make the owner's client refuse to sign, cancellation included, with a buffer whose leaf field pointed past the tree. The design leaves one risk to the owner, listed in @limits: no one notifies them of a request.

== Fees and governance
Fees have current values and hard caps compiled into the program (@fees). Each signed message also carries the highest fee the user accepts. The commission rate is fixed per stake when it is created and can be lowered but not raised. Withdrawal fees are rounded down, in the user's favor.

#figure(
  table(
    columns: (1fr, auto, auto),
    align: (left, right, right),
    table.header[Fee][Current (mainnet config)][Hard cap in code],
    [Vault creation], [0.1 SOL], [0.5 SOL],
    [Withdrawal], [0.2% (20 bps)], [1% (100 bps)],
    [Commission on staking rewards], [10% (1,000 bps)], [20% (2,000 bps)],
    [Deposit cap per vault (beta)], [100 SOL], [admin setting],
  ),
  caption: [Fees and caps, read from the mainnet configuration account on 6 December 2026 (identical on devnet).],
) <fees>

There is no pause function: nobody can freeze withdrawals, including us. The administrator can only change fees within the caps, set the beta deposit cap and collect the treasury. On mainnet, a Squads v4 multisig @squadsv4 holds the upgrade authority, the administrator role and the treasury destination: 2 of 3 signers, each on a Ledger hardware wallet, must approve, and a 7-day time lock then applies, so a pending upgrade or fee change is public for a week before it can run. The multisig has no configuration authority: changing its members or threshold also takes a vote and the same delay. The upgrade authority will be removed before the deposit cap is lifted. On devnet, one test key holds it.

// ---------------------------------------------------------------- 6
= Security analysis <security>

== Invariants
The program is tested against six invariants (@invariants). Invariants 1, 3, 5 and 6 run in randomized sequences over four seeds of 1,500 steps each, about 1,300 legitimate actions and 4,000 attacks with several key rotations. Invariant 2 runs over multiple simulated epochs against the real stake program binary: about 200 stakes, 180 collections with the commission exact to the lamport, and 290 premature collections refused without effect.

#figure(
  table(
    columns: (auto, 1fr),
    table.header[\#][Invariant],
    [1], [No lamport leaves a vault without a valid post-quantum signature, except back to the vault (collection) or to the treasury as a signed fee.],
    [2], [Vault balance + stake balances + fees taken = deposits + rewards, to the lamport.],
    [3], [The vault's nonce and next leaf only increase.],
    [4], [Fees taken never exceed the hard caps.],
    [5], [A vault never drops below rent exemption.],
    [6], [A valid signature is accepted at most once.],
  ),
  caption: [Program invariants.],
) <invariants>

== Review findings
@findings lists every finding of the three internal reviews and what we did with it.

#figure(
  table(
    columns: (auto, auto, 1fr, auto),
    table.header[Id][Severity][Finding][Outcome],
    [H-1], [High], [The owner's Ed25519 key could overwrite or close a pending signature buffer between the two transactions, freezing funds.], [Fixed],
    [M-1], [Medium], [A holder of the Ed25519 key can create vaults in the victim's name with their own post-quantum key.], [Client side: only vaults whose key matches the user's phrase are shown],
    [M-2], [Medium], [No proof of key possession at creation or rotation; a client bug could lock funds forever.], [Fixed],
    [L-1], [Low], [A signed message cannot be cancelled before its expiry once transaction 1 is public.], [Short expiry; cancel action under study],
    [S-M-1], [Medium], [Staking: a third party could squat an emptied stake address and block the slot.], [Fixed],
    [S-L-1], [Low], [Commission also applies to MEV tips and donations received by the stake account.], [Accepted and documented],
    [S-L-2], [Low], [Collect then re-stake the same slot in one transaction failed.], [Fixed],
    [I-1], [Info], [The upgrade authority has de facto custody of every vault.], [Multisig, delay, then freeze],
    [R-1], [High], [Anyone could write a rescue buffer whose leaf field exceeded the tree; clients then skipped every leaf and could no longer sign, cancellation included.], [Fixed: refused on-chain, clients trust only their own buffers],
    [R-2], [Medium], [Copying the head of the owner's cancellation into a buffer first made the cancellation fail.], [Fixed: the payer is part of the buffer address],
    [R-3], [Medium], [One hostile request could raise the minimum leaf of every future key and freeze rotation.], [Fixed: the minimum applies to one key only],
    [R-4], [Medium], [After a cancellation, the owner and a thief of the rescue phrase raced at every new request.], [Fixed: cancelling removes the rescue key],
    [R-5], [Low], [A rescue key registered again restarted its leaf counter.], [Fixed: one counter that never decreases],
  ),
  placement: auto,
  caption: [Findings of the internal reviews of 5 and 6 December 2026 (program core, staking, rescue phrase).],
) <findings>

Beyond the findings, the reviewers examined and judged safe: type confusion, duplicate (aliased) accounts, resurrection of a buffer in the same transaction, pre-funding of PDAs, ProgramData parsing, digest ambiguity, arithmetic, fees and rent, and every direct instruction of the stake program on our accounts (Authorize, Split, Merge, Withdraw, SetLockup), which all require the vault's signature.

Three constraints imposed by security deserve mention. A Solana program cannot read the genesis hash, so each build requires exactly one of the `mainnet`, `devnet` or `localnet` features and fails otherwise. `init_config` requires the upgrade authority's signature, which prevents front-running at deployment. Account creation completes rent and uses `Allocate` and `Assign` when an attacker pre-funds a future address.

// ---------------------------------------------------------------- 7
= Implementation and evaluation <evaluation>

== Stack
The on-chain program is about 2,000 lines of Rust on Pinocchio 0.12.0, with `solana-xmss` 0.1.0 and `solana-winternitz` 0.3.0 pinned to exact versions, built for SBPF v3 (83,432 bytes deployed). The TypeScript SDK uses `@solana/kit`, `@noble/hashes` and `@scure/bip39` and re-checks every account returned by the RPC (owner, size, type, version, PDA address) and the network's genesis hash. The front end is a static Astro site with a strict Content Security Policy (no `unsafe-inline` scripts, only the network's RPC endpoint reachable) and no third-party script.

== Cost
#figure(
  table(
    columns: (1fr, auto),
    align: (left, right),
    table.header[Operation][Compute units],
    [XMSS verification alone], [36,293 – 36,305],
    [Invalid signature rejected], [1,272],
    [`withdraw` (complete instruction)], [45,391],
    [`create_vault` (with proof of possession)], [47,109],
    [`rotate_key` (two verifications)], [80,995],
  ),
  caption: [Compute units measured in the Solana VM (Mollusk) and confirmed on devnet (a withdrawal measured 45,395 CU).],
) <cu>

Every protected action stays well below the default 200,000 CU budget. In the browser, deriving a key takes about 355 ms and a signature about 1 ms. A vault account is 448 bytes; its rent exemption is about 0.0029 SOL on mainnet at today's rate.

== Tests
- *Program:* 82 tests run against the compiled binary in the Solana VM, including one attack per item of a 14-point review checklist, the randomized invariants above, 16 staking tests against the real stake program and 22 tests of the rescue phrase, among them the seven days counted on the cluster clock and one attack per review finding R-1 to R-5.
- *Mutation testing:* of 27 security checks disabled one at a time in the core, 26 made at least one test fail; the 27th (pre-funding by a non-system account) is enforced by the system program itself. Staking: 11 of 11 checks detected. Deposit cap: 5 of 5. Rescue phrase: 47 of 47.
- *SDK:* 16 end-to-end tests in LiteSVM, including the deposit cap and a complete rescue.
- *Front end:* the full flow, XMSS signatures included, runs in Chromium against a local validator, with zero CSP violation in the production build. A second script drives two wallets through a rescue request and its cancellation.

== Devnet run
On 5 December 2026 we ran the full flow on devnet with the Phantom extension and the production build (@devnet). On 6 December 2026, after deploying the rescue phrase, we repeated the flow through the SDK with a test wallet and added a rescue: a second wallet opened a request, whose unlock time read 168 hours ahead on the cluster clock, and the owner's 24 words alone cancelled it, leaving no buffer behind.

#figure(
  table(
    columns: (auto, 1fr),
    table.header[Step][Observed on-chain],
    [Create vault (2 tx)], [0.1 SOL fee to the treasury; proof of possession consumed leaf 0],
    [Deposit 2 SOL], [Withdrawable exactly 2 SOL],
    [Withdraw 1 SOL (2 tx, one wallet window)], [0.998 SOL received, 0.002 SOL fee, buffer closed and rent returned, 45,395 CU],
    [Stake, unstake, collect], [Full capital returned, no commission (no reward yet)],
    [New stake], [Fresh stake address (generation 1)],
    [Wrong phrase after lock], [Signature refused],
  ),
  placement: auto,
  caption: [End-to-end run on devnet. Two display issues found here (a false failure after an RPC rate limit, and a stake deactivated in its own epoch shown as cooling down) were fixed in the app.],
) <devnet>

== Mainnet deployment <mainnet>
We deployed to mainnet on 6 December 2026 in five steps, each scripted, each checking the on-chain state before acting and refusing to run twice: create the multisig; deploy the program with a temporary key; initialize the configuration, which must be signed by the upgrade authority, with the multisig as administrator and treasury destination; fund the signers; hand the upgrade authority to the multisig and send the remaining SOL to it. The program has no instruction to change its administrator, so the multisig had to be set at initialization.

Before touching mainnet, we ran the same script on a local validator into which the Squads program and its configuration account were cloned from mainnet. There we checked that one approval is refused, that two approvals are refused until the time lock has passed, that both a program upgrade and a change of the deposit cap then execute, and that the temporary key can no longer do either. On mainnet, we compared the deployed program with our build: the first 83,432 bytes are identical and the rest is the zero padding we reserved for future upgrades.

// ---------------------------------------------------------------- 8
= Limitations and open questions <limits>

- *Solana itself remains classical.* Validators, consensus and the owner's wallet outside the vault use Ed25519. The vault cannot protect against a chain-level failure.
- *Program and library risk.* A bug in our program could lose funds, and `solana-xmss` is young code. The dual signature means that a bug in the post-quantum code alone cannot open a vault today. The 100 SOL cap per vault bounds the loss during the beta.
- *The upgrade authority.* Until it is removed, whoever controls it can replace the program. On mainnet, the 7-day delay only helps if someone watches the chain; we plan automated alerts. The Squads signers use Ledger hardware wallets, but their keys are themselves Ed25519.
- *Recovery depends on attention.* Without a rescue phrase, losing either the wallet or the phrase still locks the vault for good. With one, a thief of the rescue phrase takes the vault if the owner does not open the app within seven days: the app has no accounts and no email, so nothing else warns the owner. The delay is measured on the cluster clock, which can drift slightly from real time. A phishing site that obtains the main phrase and the wallet can still take everything.
- *Deterministic salts* depart from the random salts assumed by the DKKW25 analysis (@leaves). The pseudorandom-function argument is standard, but the combined construction has no dedicated proof.
- *Two devices without shared state* that each abandon more than 16 signed messages for the same key could, in theory, reuse a leaf. We consider this unlikely.
- *SOL only.* Tokens sent to a vault address stay there.
- *Wallet support.* We tested Phantom on devnet; Solflare and Backpack remain to be tested with the current interface.

// ---------------------------------------------------------------- 9
= Related work

Bitcoin's BIP 360 removes the key-path spend from Taproot-like outputs to resist long-exposure attacks @bip360, and Chaincode Labs surveys migration paths and the scope of vulnerable funds @chaincode2025. Buterin describes an emergency hard fork that would let Ethereum users recover funds with a STARK proof of seed knowledge @buterin2024. DKKW25 designs hash-based multi-signatures for Ethereum's consensus @dkkw25, the construction our library adapts. On Solana, the Winternitz vault @winternitzvault demonstrated on-chain hash-based verification with one-time keys, and Falcon-512 multisig voting has been tested on mainnet @squadsfalcon. Outside blockchains, the web is migrating key agreement first and signatures later @cloudflarepq. Our work differs by targeting individual SOL holders now, with a many-time key, dual signatures, deterministic retries and staking.

// ---------------------------------------------------------------- 10
= Conclusion

A SOL holder can already put funds behind a lock that rests on hash functions alone, without custody and with a single wallet approval per action. The main obstacles were practical rather than cryptographic: transaction size, wallet support for larger transactions, and the statefulness of hash-based keys in a browser. A write-once, content-addressed buffer, a strictly increasing leaf counter, deterministic signing and a separate 24-word phrase address them. The method mattered as much as the design: the most serious defect (H-1) was a design flaw, found by an adversarial review and fixed before any deployment. The vault now runs on mainnet with a deposit cap and a time-locked multisig. The source code is public under the Apache 2.0 license, with a build that reproduces the deployed program byte for byte. The next steps are more wallet tests and removing the upgrade authority.

#v(6pt)
#note[
  *Availability.* Mainnet program: `BRACSSyp8qeN9znkE9TFXv99urTbzpcUxbV3CKbpj31L`. Multisig: `DLGg9s5r7hZjthDbjprz6rTZU5LSAUhtfzJujFnir19o`. Devnet program (beta reset on 6 December 2026): `3L51qyATEjN2oQUYHMiVXz4SQRPNzeuXVMMNMzEua6pR`. Documentation: #link("https://safevaultq.com/docs")[safevaultq.com/docs]. Hashes of every site file: #link("https://safevaultq.com/SHA256SUMS")[safevaultq.com/SHA256SUMS]. Source code (Apache 2.0, reproducible build of the deployed program): #link("https://github.com/QDog2048/solxmss256")[github.com/QDog2048/solxmss256].
]

#v(4pt)
#set text(9pt)
#bibliography("refs.yml", title: "References", style: "ieee")
