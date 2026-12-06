import { formatBps, useConfig } from "@/core";

/** Withdrawal fee read from the on-chain config; until it is read, the default value served in the HTML. */
export default function FeeStat({ fallback }: { fallback: string }) {
  const { config } = useConfig();
  return <>{config ? formatBps(config.withdrawFeeBps) : fallback}</>;
}
