// Both selections are sets. A newer preview is still the same user request.
export function creationAttempt() {
  const ids = new Map<string, string>();
  return (fields: object) => {
    const content = JSON.stringify(
      Object.entries(fields)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [
          key,
          (key === 'blocks' || key === 'contactIds') && Array.isArray(value)
            ? [...value].sort()
            : value,
        ]),
    );
    let id = ids.get(content);
    if (!id) {
      id = crypto.randomUUID();
      ids.set(content, id);
    }
    return id;
  };
}
