// The caller validates the length. User text is always a literal, never a MongoDB pattern.
export function literalPattern(value: string) {
  return { $regex: value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
}
