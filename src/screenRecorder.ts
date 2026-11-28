/**
 * Screen recording, in the main window's page.
 *
 * The shell (electron/main.cjs) picks the screen and says start; this page
 * records it with the browser's own MediaRecorder and hands the finished file
 * back to be saved under Videos\Sakhi Recordings. No model, no upload: the
 * video goes from the screen to a file on this computer and nowhere else.
 */
export function installScreenRecorder(): () => void {
  const api = (window as any).sakhi;
  if (!api?.onRecordStart) return () => {};
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let chunks: Blob[] = [];

  const finish = async () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    const blob = new Blob(chunks, { type: 'video/webm' });
    chunks = [];
    recorder = null;
    if (!blob.size) { api.recordingFailed('Nothing was recorded.'); return; }
    await api.saveRecording(new Uint8Array(await blob.arrayBuffer()));
  };

  const offStart = api.onRecordStart(async ({ sourceId }: { sourceId: string }) => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxFrameRate: 30 } } as unknown as MediaTrackConstraints,
      });
      const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
      chunks = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => { void finish(); };
      /* The capture ending on its own (display change, lock) saves what there is. */
      stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (recorder?.state === 'recording') recorder.stop(); });
      recorder.start(1000);
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null; recorder = null;
      api.recordingFailed((e as Error).message || 'The screen could not be recorded.');
    }
  });
  const offStop = api.onRecordStop(() => {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    else api.recordingFailed('No recording was running.');
  });
  return () => { offStart?.(); offStop?.(); };
}
