/**
 * A dictionary lookup bound to one language and namespace. The guest page gets it from the
 * server, the cabinet preview builds it in the browser, so shared components take it as a prop.
 */
export type Translate = (key: string, values?: Record<string, string | number>) => string;
