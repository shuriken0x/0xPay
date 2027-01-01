/** Ties a queue name to its payload type. `__payload` exists only for the compiler. */
export type Queue<T> = { readonly name: string; readonly __payload?: T }

export const defineQueue = <T>(name: string): Queue<T> => ({ name })
