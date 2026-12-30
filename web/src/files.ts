// Bytes and files, as the browser moves them.

/** At most this many bytes go into one `String.fromCharCode` call, whose arguments engines limit. */
const CHUNK = 0x8000;

/** `bytes` as base64 text. */
export function toBase64(bytes: Uint8Array): string {
  const chunks = Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) => String.fromCharCode(...bytes.subarray(i * CHUNK, (i + 1) * CHUNK)));
  return btoa(chunks.join(''));
}

/** The bytes of base64 `text`, blanks around it aside; throws on any other text. */
export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0));
}

/** Fetches `url`; throws when it cannot be reached or the server answers with an error. */
export async function fetched(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return response;
}

/** Offers `content` as a file download named `name`, of MIME type `type`. */
export function download(content: string | Uint8Array<ArrayBuffer>, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

/** The file name of a path, either kind of slash. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** The folder of a file's path, either kind of slash; null for a name alone. */
export function folderOf(path: string | null): string | null {
  const cut = path ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : -1;
  return cut > 0 ? path!.slice(0, cut) : cut === 0 ? path!.slice(0, 1) : null;
}

/** File name `name` with `extension` in place of its own, if it has one. */
export function withExtension(name: string, extension: string): string {
  return `${name.replace(/\.[^.]*$/, '')}.${extension}`;
}
