/** Header anchor links (and mobile menu): section id, label. */
export const NAV = [
  { id: "how", label: "How it works" },
  { id: "scenarios", label: "Scenarios" },
  { id: "faq", label: "FAQ" },
] as const;

/** Header "Tools" menu (and Tools section of the mobile menu). */
export const TOOLS = [
  { href: "/tools/quantum-scanner", label: "Quantum scanner", text: "See if a wallet’s public key is already on-chain." },
] as const;

/** d5 FAQ questions: served in the HTML (accordion) and in the FAQPage JSON-LD. */
export const FAQ: { q: string; a: string }[] = [
  {
    q: "What does the vault not protect?",
    a: "SOL left in your wallet, outside the vault. A fake site that asks for your 24 words, or malware on the computer where you type them: either can get both keys. Solana itself, which still runs on Ed25519. And bugs: our program and the XMSS library it uses are not audited.",
  },
  {
    q: "Does it stop wallet drainers?",
    a: "For SOL inside the vault, yes. A drainer gets your wallet to sign, but every withdrawal, stake and unstake also needs a signature from your 24 words, which your wallet never sees. Only type them in the SafeVaultQ app at safevaultq.com, never on another site.",
  },
  {
    q: "Why a separate phrase instead of my wallet?",
    a: "If your wallet key leaks or gets broken, a key derived from the same secret falls with it. The vault key comes from 24 words your wallet never sees.",
  },
  {
    q: "What happens after 248 withdrawals?",
    a: "Each key has 256 one-time leaves. 248 sign ordinary actions and 8 stay in reserve to rotate to a fresh key. The app asks you to rotate when fewer than 20 remain.",
  },
  {
    q: "What does it cost?",
    a: "A one-time fee to create a vault, a fee taken from each withdrawal, and a commission on staking rewards only, MEV tips included. Your capital is never charged commission. The app reads the exact values on-chain and shows them before you sign.",
  },
  {
    q: "Can anyone recover my funds?",
    a: "We cannot: nobody holds a copy of your phrase, including us. You can set up an optional rescue phrase from the vault settings. It moves the vault to a new wallet after 7 days, and your 24 words can cancel it during that time.",
  },
  {
    q: "Where is my phrase kept while I use the app?",
    a: "Only in this tab’s memory. It clears when you lock, close the tab or stay idle for 15 minutes. Nothing is written to disk or sent anywhere.",
  },
  {
    q: "Which wallets work?",
    a: "Solana wallets that support Wallet Standard and versioned transactions, such as Phantom, Solflare and Backpack. One wallet window approves both transactions of an action.",
  },
];
