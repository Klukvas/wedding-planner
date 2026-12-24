import { ApiError, readReply } from '../../lib/api/error';

export const fileNameFrom = (disposition: string | null, fallback: string): string =>
  /filename="([^"]+)"/.exec(disposition ?? '')?.[1] ?? fallback;

export function formatSize(bytes: number, locale: string): string {
  const [value, unit] =
    bytes < 1_048_576 ? [bytes / 1024, 'kilobyte'] : [bytes / 1_048_576, 'megabyte'];
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit,
    maximumFractionDigits: value < 10 ? 1 : 0,
  }).format(value);
}

/**
 * Fetched rather than linked, so a refusal is a sentence on this page and not a page of JSON,
 * and so that a large archive can say how far it is. Returns the name of the saved file.
 */
export async function downloadFile(
  path: string,
  fallback: string,
  onProgress?: (received: number) => void,
): Promise<string> {
  let response: Response;
  let blob: Blob;
  try {
    response = await fetch(`/api/v1${path}`, { credentials: 'same-origin' });
    if (!response.ok) await readReply(response);
    if (response.body && onProgress) {
      const reader = response.body.getReader();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        received += value.byteLength;
        onProgress(received);
      }
      blob = new Blob(parts, { type: response.headers.get('content-type') ?? '' });
    } else {
      blob = await response.blob();
    }
  } catch (error) {
    // A cut transfer is a lost connection too, not a half file saved as a whole one.
    if (error instanceof ApiError) throw error;
    throw new ApiError('network', 0);
  }
  const name = fileNameFrom(response.headers.get('content-disposition'), fallback);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return name;
}
