/// <reference types="astro/client" />
interface ImportMetaEnv {
  readonly PUBLIC_QV_CLUSTER?: "mainnet" | "devnet" | "localnet";
  /** Squads multisig holding the upgrade authority and the admin role (mainnet). */
  readonly PUBLIC_QV_MULTISIG?: string;
  readonly PUBLIC_QV_PROGRAM_ID?: string;
  readonly PUBLIC_QV_RPC?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
