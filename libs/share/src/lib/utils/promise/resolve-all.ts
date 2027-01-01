type PromiseMap = Record<string, Promise<unknown>>

// Resolve the type of every key separately (not as a union)
type Resolved<T extends PromiseMap> = { [K in keyof T]: Awaited<T[K]> }

export async function resolveAll<T extends PromiseMap>(obj: T): Promise<Resolved<T>> {
  const entries = Object.entries(obj) as [keyof T, T[keyof T]][]
  const values = await Promise.all(entries.map(([, p]) => p))

  return entries.reduce((acc, [key], i) => {
    acc[key] = values[i] as Resolved<T>[keyof T]
    return acc
  }, {} as Resolved<T>)
}
