function parserFor(path: string) {
  if (/\.(?:[cm]?ts|tsx)$/i.test(path)) return 'babel-ts'
  if (/\.(?:[cm]?js|jsx)$/i.test(path)) return 'babel'
  if (/\.json$/i.test(path)) return 'json'
  if (/\.css$/i.test(path)) return 'css'
  if (/\.html?$/i.test(path)) return 'html'
}

export function canFormat(path: string): boolean {
  return Boolean(parserFor(path))
}

export async function formatSource(path: string, source: string): Promise<string> {
  const parser = parserFor(path)
  if (!parser) return source
  const html = parser === 'html'
  const script = html ? /<script\b/i.test(source) : parser !== 'css'
  const style = html ? /<style\b|\bstyle\s*=/i.test(source) : parser === 'css'
  const [{ format }, ...plugins] = await Promise.all([
    import('prettier/standalone'),
    ...(html ? [import('prettier/plugins/html')] : []),
    ...(style ? [import('prettier/plugins/postcss')] : []),
    ...(script ? [import('prettier/plugins/babel'), import('prettier/plugins/estree')] : []),
  ] as const)
  try {
    // Prettier also accepts JSON extensions such as trailing commas.
    if (parser === 'json') JSON.parse(source)
    return await format(source, { filepath: path, parser, plugins })
  } catch {
    return source
  }
}
