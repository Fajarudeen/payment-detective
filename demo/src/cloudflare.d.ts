// The few Cloudflare types the Worker uses.
declare module 'cloudflare:workers' {
  export interface Storage { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }
  export class DurableObject<Env> { constructor(state: { storage: Storage }, env: Env); protected ctx: { storage: Storage }; protected env: Env }
}
