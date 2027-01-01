export function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function pgIdentifierQuote(ident: string): string {
  return `"${ident.replaceAll('"', '""')}"`
}
