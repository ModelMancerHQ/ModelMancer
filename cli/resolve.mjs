// Module hooks for Node (module.registerHooks, synchronous, in this thread): the engine's imports
// name modules without an extension ('./models'), as Claude Code's plugin loader expects. Resolve
// those to the .ts file next to them, and load .ts files as TypeScript modules (Node strips the
// types).

export function resolve(specifier, context, next) {
  try {
    return next(specifier, context)
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.\.?\//.test(specifier) || /\.[cm]?[jt]s$/.test(specifier)) throw err
    return next(`${specifier}.ts`, context)
  }
}

export function load(url, context, next) {
  if (url.startsWith('file:') && url.endsWith('.ts')) return next(url, { ...context, format: 'module-typescript' })
  return next(url, context)
}
