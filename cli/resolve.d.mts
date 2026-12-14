// Types for cli/resolve.mjs (module hooks for Node's module.registerHooks), for the type check.
export function resolve(specifier: string, context: unknown, next: (specifier: string, context: unknown) => unknown): unknown
export function load(url: string, context: unknown, next: (url: string, context: unknown) => unknown): unknown
