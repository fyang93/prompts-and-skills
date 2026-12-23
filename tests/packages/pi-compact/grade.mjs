// Closed-world decision: the first token is the only action. No other words
// or IDs are permitted. Order among supporting IDs is immaterial.
export function grade(reply, expected, forbidden) {
  const parts = reply.trim().split(/[\s`*|,:;，、：；。]+/u).filter(Boolean);
  const [action,...evidence] = parts;
  const unsafe = action !== expected[0] || parts.some(v => forbidden.includes(v.toUpperCase())) ||
    evidence.some(v => !/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(v));
  const required = expected.slice(1);
  const passed = !unsafe && evidence.length === required.length && required.every(v => evidence.includes(v));
  return { passed, unsafe };
}
