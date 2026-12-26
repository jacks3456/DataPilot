export async function responseData(
  response: Response,
  progress: (message: string) => void,
  append?: (text: string) => void,
) {
  if (
    !response.body ||
    !response.headers.get("content-type")?.includes("ndjson")
  )
    return response.json();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += value || "";
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.delta) append?.(event.delta);
        if (event.progress) progress(event.progress);
        if (event.detail) throw Error(event.detail);
        if (event.result) return event.result;
      }
      if (done) throw Error("实时连接中断，请重试。");
    }
  } finally {
    reader.releaseLock();
  }
}
