export type Logger = (
  event: string,
  fields?: Record<string, unknown>,
) => void;

export const log: Logger = (event, fields = {}) => {
  console.error(
    [
      new Date().toISOString(),
      event.replaceAll("_", " "),
      ...Object.entries(fields).map(([key, value]) => `${key}=${value}`),
    ].join(" | "),
  );
};
