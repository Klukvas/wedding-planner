export const parseTags = (value: string) =>
  [
    ...new Set(
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ].map((tag) => tag.slice(0, 40));
