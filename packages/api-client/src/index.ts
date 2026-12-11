import type { AppType } from "@repo/api/app"
import type { InferRequestType, InferResponseType } from "hono/client"
import { hc } from "hono/client"

export type { InferResponseType, InferRequestType }

// Written as a reference to the API's type, not inferred from a client
// value: an inferred client type is written out in full in the declaration
// file, and the API outgrew what the compiler will write (TS7056, a million
// characters). Consumers work the client's type out from `AppType` instead.
export type Client = ReturnType<typeof hc<AppType>>

export const honoClient = (...args: Parameters<typeof hc>): Client =>
  hc<AppType>(...args)
