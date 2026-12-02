// Worker-safe PCM decoding. Web Audio's AudioBuffer doesn't exist inside Web Workers,
// so workers read raw AudioSamples and copy them out as Float32 planes.
import { AudioSampleSink, type InputAudioTrack } from 'mediabunny';

export interface PcmChunk {
  c0: Float32Array;
  c1: Float32Array; // same as c0 for mono
  sampleRate: number;
  timestamp: number;
}

export async function* pcmChunks(track: InputAudioTrack, start?: number, end?: number): AsyncGenerator<PcmChunk> {
  const sink = new AudioSampleSink(track);
  for await (const s of sink.samples(start, end)) {
    try {
      const n = s.numberOfFrames;
      const c0 = new Float32Array(n);
      s.copyTo(c0, { planeIndex: 0, format: 'f32-planar' });
      let c1 = c0;
      if (s.numberOfChannels > 1) {
        c1 = new Float32Array(n);
        s.copyTo(c1, { planeIndex: 1, format: 'f32-planar' });
      }
      yield { c0, c1, sampleRate: s.sampleRate, timestamp: s.timestamp };
    } finally {
      s.close();
    }
  }
}
