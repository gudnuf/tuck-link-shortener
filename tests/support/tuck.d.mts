// Types for tuck.mjs, so the strict TypeScript E2E specs can import it.
export interface Tuck {
  origin: string;
  port: number;
  stateDir: string;
  stop(): Promise<void>;
  log(): string;
}
export const ROOT: string;
export function freePort(lo?: number, hi?: number): Promise<number>;
export function tempState(label?: string): string;
export function removeState(dir: string): void;
export function startTuck(options?: { stateDir?: string; port?: number; readyTimeoutMs?: number }): Promise<Tuck>;
