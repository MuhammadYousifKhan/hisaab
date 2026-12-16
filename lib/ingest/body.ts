/** Bound bytes while streaming; Content-Length is not trusted. */
export async function boundedJson(request: Request, max = 1_048_576): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > max) throw new Error('Body exceeds 1 MiB');
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing body');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new Error('Body exceeds 1 MiB'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
