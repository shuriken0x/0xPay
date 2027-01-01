/**
 * What a value looks like after `JSON.stringify` and `JSON.parse`: `Date` and `bigint` become strings.
 * Use it for response types in the client API. Type-only file, nothing to bundle.
 */
export type Serialized<T> = T extends Date | bigint
  ? string
  : T extends readonly (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T
