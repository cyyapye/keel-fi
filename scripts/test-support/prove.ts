type Owner =
  | { readonly task: { readonly meta: object } }
  | { annotations: { type: string; description?: string }[] };

// Use a synchronous assertion on the actual observation. No second network,
// browser or database action, and no exception from setup counts as a kill.
export function prove<T>(
  owner: Owner,
  failure: string,
  reason: string,
  observed: T,
  broken: NoInfer<T>,
  check: (value: T) => void,
) {
  if (
    failure.trim() === reason.trim() ||
    [failure, reason].some((text) => text.trim().length < 12)
  )
    throw new Error("Name the failure and why this layer is needed");
  if (Object.is(observed, broken)) throw new Error("Identical control");
  if (check(observed) !== undefined)
    throw new Error("Expected a synchronous assertion");
  try {
    check(broken);
  } catch (error) {
    if (!(
      error instanceof Error &&
      error.name === "AssertionError" &&
      "actual" in error &&
      "expected" in error &&
      Object.is(error.actual, broken) &&
      !Object.is(error.actual, error.expected)
    ))
      throw error;
    const description = JSON.stringify([failure.trim(), reason.trim()]);
    if ("task" in owner)
      Object.assign(owner.task.meta, { keelControl: description });
    else owner.annotations.push({ type: "keel-control", description });
    return;
  }
  throw new Error("Surviving counterexample: " + failure);
}
