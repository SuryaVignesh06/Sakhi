/** Process errors must never expose the command or its base64 form data in chat. */
export function nativeFormFailure(error: unknown): Error {
  const failure = error as { killed?: boolean; code?: string; stderr?: string; name?: string };
  if (failure.name === 'AbortError') return error as Error;
  if (failure.killed || failure.code === 'ETIMEDOUT') {
    return new Error('Windows accessibility timed out while inspecting this application. Bring the target window into view and retry. Inaccessible controls require image support in your selected model.');
  }
  if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return new Error('This application exposes more accessibility data than the reader can handle. Use screenshot grounding with an image-capable selected model, or bring a smaller section into view.');
  }
  if (/access.*denied|unauthorized|permission/i.test(failure.stderr || '') || failure.code === 'EACCES') {
    return new Error('Windows denied access to this application. Open it without administrator privileges and retry, or complete the protected step yourself.');
  }
  return new Error('The Windows reader could not inspect this application. Bring the target window into view and retry; inaccessible controls require image support in your selected model.');
}
