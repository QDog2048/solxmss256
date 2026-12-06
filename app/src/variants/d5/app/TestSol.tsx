/**
 * Devnet beta: how to get test SOL. Shown only on devnet, where it is needed:
 * vault picker and creation fee when the wallet does not have enough, and the "Test SOL" button in the top bar.
 * The faucet is an external link (nothing is loaded from a third party in the page).
 */
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { buttonVariants } from "../ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { Button } from "../ui/button.tsx";
import { CopyButton, Tag } from "./parts.tsx";
import { cn } from "cn";

export const IS_DEVNET =
  ((import.meta.env.PUBLIC_QV_CLUSTER as string | undefined) ?? "localnet") ===
  "devnet";
const FAUCET = "https://faucet.solana.com/";

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.5rem_1fr] gap-x-2">
      <span className="pt-px font-mono text-[12px] text-muted-foreground tabular-nums">
        {String(n).padStart(2, "0")}
      </span>
      <div className="min-w-0">{children}</div>
    </li>
  );
}

/** The three steps to get test SOL. `framed`: inside a frame (app flow); otherwise bare (popover). */
export function TestSol({
  owner,
  framed = true,
  className,
}: {
  owner: string;
  framed?: boolean;
  className?: string;
}) {
  return (
    <section
      aria-label="Get test SOL"
      className={cn(
        "flex flex-col gap-4 text-sm",
        framed && "border border-border bg-background/60 p-4 md:p-5",
        className,
      )}
    >
      <div className="flex flex-col gap-1.5">
        <Tag className="text-acid">[ devnet · test SOL ]</Tag>
        <p className="text-muted-foreground">
          This beta runs on Solana devnet. Its SOL is free and has no value.
        </p>
      </div>
      <ol className="flex flex-col gap-3">
        <Step n={1}>
          Switch your wallet to devnet.{" "}
          <span className="text-muted-foreground">
            In Phantom: Settings, Developer settings, Testnet mode.
          </span>
        </Step>
        <Step n={2}>
          <span>Copy your wallet address.</span>
          <span className="mt-1.5 flex items-center justify-between gap-2 border border-border px-2.5 py-1.5">
            <span className="font-mono text-[12px] break-all">{owner}</span>
            <CopyButton value={owner} label="Copy wallet address" />
          </span>
        </Step>
        <Step n={3}>
          Paste it in the Solana faucet.{" "}
          <span className="text-muted-foreground">
            Ask for 2 SOL if you want to try staking: a stake needs 1 SOL.
          </span>
        </Step>
      </ol>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a
          href={FAUCET}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonVariants({ size: "lg" }), "gap-1.5")}
        >
          Open the faucet
          <ArrowUpRight className="size-4" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
        <span className="text-[13px] text-muted-foreground">
          Your balance here updates within 15 seconds.
        </span>
      </div>
    </section>
  );
}

/** "Test SOL" button in the top bar (devnet, wallet connected). */
export function TestSolButton({ owner, low }: { owner: string; low: boolean }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            className={cn(
              "h-11 gap-2 px-3 max-sm:hidden",
              low && "border-acid/60 text-acid",
            )}
          >
            {low && (
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-acid"
              />
            )}
            Test SOL
          </Button>
        }
      />
      <PopoverContent align="end" className="w-[22rem] rounded-sm p-4 md:p-5">
        <TestSol owner={owner} framed={false} />
      </PopoverContent>
    </Popover>
  );
}
