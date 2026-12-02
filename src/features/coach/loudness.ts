// Live loudness of an audio stream, for drawing who is talking.

const samples = new Uint8Array(256)

export function listenTo(context: AudioContext, stream: MediaStream): AnalyserNode {
  const meter = context.createAnalyser()
  meter.fftSize = samples.length
  context.createMediaStreamSource(stream).connect(meter)
  return meter
}

/** How loud the stream is right now, from 0 to 1. */
export function loudness(meter: AnalyserNode): number {
  meter.getByteTimeDomainData(samples)
  let sum = 0
  for (const sample of samples) sum += ((sample - 128) / 128) ** 2
  // Speech sits around a quarter of full scale, so stretch it to fill the range.
  return Math.min(1, Math.sqrt(sum / samples.length) * 4)
}
