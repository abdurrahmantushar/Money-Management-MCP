export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (
    resolved.url
      .replace(/\\/g, "/")
      .endsWith("/dist/database/prisma.js")
  ) {
    return {
      url: new URL("./prisma-stub.mjs", import.meta.url).href,
      shortCircuit: true,
    };
  }
  return resolved;
}
