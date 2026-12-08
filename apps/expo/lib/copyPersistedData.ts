/** Copy a serializable app record on Hermes and runtimes with structured cloning. */
export function copyPersistedData<T extends object>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}
