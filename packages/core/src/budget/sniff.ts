/**
 * The type of an uploaded contract, read from its bytes: the name and the declared type of a
 * file are whatever the sender says they are.
 */

export type ContractType = 'pdf' | 'jpg' | 'png' | 'docx';

export const CONTRACT_MIME: Record<ContractType, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const startsWith = (data: Uint8Array, signature: readonly number[]) =>
  data.length >= signature.length && signature.every((byte, i) => data[i] === byte);

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPG = [0xff, 0xd8, 0xff];
const ZIP = [0x50, 0x4b, 0x03, 0x04];

/** Entry names from the central directory of a zip file; nothing is unpacked. */
function zipEntries(data: Uint8Array): Set<string> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const names = new Set<string>();
  // The end record sits at the very end, followed by a comment of at most 65535 bytes.
  let end = data.length - 22;
  while (end >= 0 && data.length - end < 66_000 && view.getUint32(end, true) !== 0x06054b50) {
    end -= 1;
  }
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) return names;
  const count = Math.min(view.getUint16(end + 10, true), 5000);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > data.length || view.getUint32(at, true) !== 0x02014b50) break;
    const length = view.getUint16(at + 28, true);
    names.add(decoder.decode(data.subarray(at + 46, at + 46 + length)));
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return names;
}

export function sniffContract(data: Uint8Array): ContractType | null {
  if (startsWith(data, PDF)) return 'pdf';
  if (startsWith(data, PNG)) return 'png';
  if (startsWith(data, JPG)) return 'jpg';
  if (startsWith(data, ZIP)) {
    const entries = zipEntries(data);
    // A macro-enabled document is a different, unwanted type.
    const macros = [...entries].some((name) => name.toLowerCase().endsWith('vbaproject.bin'));
    if (!macros && entries.has('[Content_Types].xml') && entries.has('word/document.xml')) {
      return 'docx';
    }
  }
  return null;
}
