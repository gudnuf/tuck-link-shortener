// Types for fake-wallet.mjs, for the E2E specs that drive it.
export interface FakeWallet {
  url: string;
  requests: { method: string; path: string; body: { order_id: string } | null }[];
  claimStates: Map<string, "spent" | "expired">;
  offline: boolean;
  settleLater(orderId: string): unknown;
  stop(): Promise<void>;
}
export function startFakeWallet(secret: string): Promise<FakeWallet>;
