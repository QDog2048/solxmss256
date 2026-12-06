/**
 * Indexable content of the scanner page (served in the Astro HTML). Facts taken from the engine (`app/scan/src/*.ts`)
 * and its documentation, rewritten to the project's copy rules. No dates or roadmap: nothing unverifiable.
 * The visible FAQ and the FAQPage JSON-LD come from the same array.
 */

export const CHAINS = [
  {
    id: "bitcoin",
    name: "Bitcoin",
    title: "Hidden until the first spend",
    viz: "bitcoin",
    alt: "A key folded inside a hash box opens up into a full key once the address spends.",
    points: [
      "Legacy (1…), P2SH (3…) and native SegWit (bc1q…) addresses only show a hash of the key or script.",
      "The first spend publishes the key. Coins left on the address, or sent to it later, sit behind a public key.",
      "Taproot addresses (bc1p…) contain the key itself, so it is public from the start.",
      "The oldest coins were paid straight to a public key (P2PK), like the genesis block reward.",
    ],
  },
  {
    id: "evm",
    name: "Ethereum and EVM",
    title: "One signature exposes every chain",
    viz: "evm",
    alt: "One key linked to six chains: a single signature exposes it on all of them.",
    points: [
      "The address is a hash of the key, but anyone can recover the key from a signed transaction.",
      "The same key controls the address on every EVM chain. The scan reads Ethereum, Base, Arbitrum, Optimism, Polygon and BNB Chain.",
      "Contracts have no key of their own. A Safe that has executed transactions has published its owners’ keys.",
      "An account delegated with EIP-7702 keeps its original key in control.",
    ],
  },
  {
    id: "solana",
    name: "Solana",
    title: "The address is the key",
    viz: "solana",
    alt: "A Solana address and its public key drawn as the same pattern of points.",
    points: [
      "A Solana wallet address is its Ed25519 public key, so every wallet is exposed from day one.",
      "Program derived addresses (PDAs) sit off the curve: no private key exists for them.",
      "An account owned by a program depends on that program and on the keys that can upgrade it.",
      "A SafeVaultQ vault needs a post-quantum signature for every withdrawal, on top of the owner’s wallet.",
    ],
  },
] as const;

export const GRADES = [
  { g: "A", tone: "acid", label: "Key hidden or protected", text: "Only a hash of the key is public, or the SOL sits in a SafeVaultQ vault." },
  { g: "B", tone: "plain", label: "Key exposed, empty", text: "The key is public, but less than $1 sits on the address." },
  { g: "F", tone: "danger", label: "Key exposed, funds at stake", text: "The key is public and the address holds $1 or more, or tokens without a price." },
  { g: "—", tone: "plain", label: "No private key", text: "A program derived address, a burn address or a closed vault. Nobody can sign for it." },
  { g: "?", tone: "plain", label: "Depends", text: "A contract or a program account. The keys that control it carry the risk." },
] as const;

export const LIMITS = [
  { title: "Signatures made off-chain", text: "Wallet logins, permits, signed messages and extended public keys (xpubs) shared with apps reveal a key without a trace on-chain." },
  { title: "Keys used elsewhere", text: "The same key behind another address, or on a chain the scan does not read, stays invisible here." },
  { title: "Prices", text: "They come from CoinGecko, can be a few minutes old and are indicative. Only native coins, USDC and USDT get a price; other tokens are counted." },
  { title: "Networks that do not answer", text: "The result names them and may be incomplete. Scan again a minute later." },
  { title: "Timing", text: "No quantum computer known today can derive a key this way, and nobody can say when one will. An exposed key stays public for good." },
] as const;

export const SCANNER_FAQ: { q: string; a: string }[] = [
  {
    q: "Is my crypto wallet safe from quantum computers?",
    a: "It depends on whether its public key is already on-chain. A large enough quantum computer running Shor’s algorithm could derive a private key from its public key. While only a hash of the key is public, it has nothing to work from. Paste your address above to see which case yours is.",
  },
  {
    q: "What does an exposed public key mean?",
    a: "Anyone can read the key that controls your funds on the blockchain. Today nobody can turn it into the private key. A large enough quantum computer could, and the key stays public for good, so the funds on it stay exposed until you move them.",
  },
  {
    q: "Why is every Solana wallet exposed?",
    a: "On Solana, the wallet address is the Ed25519 public key itself. There is no hash in between, so a wallet is exposed from the moment it exists, even before its first transaction.",
  },
  {
    q: "Does SafeVaultQ protect Bitcoin or Ethereum?",
    a: "No. SafeVaultQ protects SOL today, in a vault that needs your wallet and a post-quantum signature for every withdrawal. For Bitcoin and EVM addresses, the scanner gives advice only.",
  },
  {
    q: "What happens to the address I scan?",
    a: "Your browser sends it once to our scan service, which reads public blockchain data and sends back the result. Your IP address is not passed on to the data providers, and the address is not stored. A shared link keeps the address after the # sign, which browsers never send to a server. The scanner never asks for a key or a recovery phrase: anyone who does wants your funds.",
  },
  {
    q: "When could a quantum computer break wallet keys?",
    a: "Nobody knows. No quantum computer known today can do it, and estimates of when one could keep changing. An exposed key cannot be hidden again, so moving funds early costs little.",
  },
];
