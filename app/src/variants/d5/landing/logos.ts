/**
 * Logos of compatible wallets, redrawn as simplified monochrome SVG (not the official files).
 * They indicate compatibility through Wallet Standard, not a partnership.
 */
const svg = (body: string) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${body}</svg>`;
export const WALLETS: { name: string; svg: string }[] = [
  {
    name: "Solana",
    svg: svg('<path d="M6.2 5h14.3l-2.7 3H3.5zM3.5 10.5h14.3l2.7 3H6.2zM6.2 16h14.3l-2.7 3H3.5z"/>'),
  },
  {
    name: "Phantom",
    svg: svg('<path d="M12 3.5c-4.7 0-8.5 3.8-8.5 8.6v7.2c0 .9 1 1.3 1.6.7l1.4-1.4 1.6 1.6c.4.4 1 .4 1.4 0L11 18.6l1.6 1.6c.4.4 1 .4 1.4 0l1.6-1.6 1.6 1.6c.4.4 1 .4 1.4 0l.4-.4c.6-.6 1-1.4 1-2.3v-5.4c0-4.8-3.8-8.6-8.4-8.6zm-2.6 6.3a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6zm5.2 0a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6z"/>'),
  },
  {
    name: "Solflare",
    svg: svg('<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2.2a6.8 6.8 0 0 1 6.6 5.2c-2.2-1.5-5.6-1.7-8.4-.5-2.4 1-4.2 3-4.8 5.3A6.8 6.8 0 0 1 12 5.2zm-3.9 12.1c.3-1.8 1.7-3.4 3.6-4.2 2.3-1 5.1-.7 6.9.7a6.8 6.8 0 0 1-10.5 3.5z"/>'),
  },
  {
    name: "Backpack",
    svg: svg('<path d="M9.5 3h5a1.5 1.5 0 0 1 1.5 1.5V6h.5A3.5 3.5 0 0 1 20 9.5V19a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9.5A3.5 3.5 0 0 1 7.5 6H8V4.5A1.5 1.5 0 0 1 9.5 3zm.5 2v1h4V5zm-3 8v2h10v-2z"/>'),
  },
];
